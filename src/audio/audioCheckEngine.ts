import { computeRmsLevel } from '../utils/audioCodec';
import { formatMicError } from '../utils/audioDevices';
import {
  buildMicAudioConstraints,
  measureByteTimeDomainLevels,
  measureFloatTimeDomainLevels,
  readMicTrackSettings,
  sanitizeMicProcessingSettings,
} from '../utils/micAudioSettings';
import type {
  ActiveMicCaptureSnapshot,
  MicMeterSample,
  MicProcessingSettings,
} from '../utils/micAudioSettings';
import {
  MIC_TEST_MAX_DURATION_MS,
  pickSupportedRecorderMimeType,
} from '../utils/micTest';

function readAnalyserSample(
  analyser: AnalyserNode,
  floatBuffer: Float32Array<ArrayBuffer>,
  byteBuffer: Uint8Array<ArrayBuffer>
): MicMeterSample {
  if (typeof analyser.getFloatTimeDomainData === 'function') {
    analyser.getFloatTimeDomainData(floatBuffer);
    return measureFloatTimeDomainLevels(floatBuffer);
  }
  analyser.getByteTimeDomainData(byteBuffer);
  return measureByteTimeDomainLevels(byteBuffer);
}

export interface MicTestStartOptions {
  deviceId?: string;
  micProcessing?: MicProcessingSettings;
  loopback: boolean;
  onLevel: (level: number) => void;
  onMeter?: (sample: MicMeterSample) => void;
}

export interface MicRecordingStartOptions {
  deviceId?: string;
  micProcessing?: MicProcessingSettings;
  maxDurationMs?: number;
  onLevel: (level: number) => void;
  onMeter?: (sample: MicMeterSample) => void;
  onElapsed: (elapsedMs: number) => void;
  onAutoStopped: (clip: { blob: Blob; mimeType: string; durationMs: number }) => void;
  onError: (message: string) => void;
}

export interface RecordedMicClip {
  blob: Blob;
  mimeType: string;
  durationMs: number;
}

/**
 * Lightweight Web Audio controller for Settings -> Audio Check:
 * - Captures the chosen mic for a live volume meter bar
 * - Optional "Hear myself" loopback via GainNode
 * - 1-second gentle speaker/headphone test tone
 * - Cleanly releases all MediaStreamTracks & AudioContexts on stop
 */
export class AudioCheckEngine {
  private micGeneration = 0;
  private micCtx: AudioContext | null = null;
  private micStream: MediaStream | null = null;
  private micSource: MediaStreamAudioSourceNode | null = null;
  private micAnalyser: AnalyserNode | null = null;
  private loopbackGain: GainNode | null = null;
  private meterRafId: number | null = null;
  private onLevelCb: ((level: number) => void) | null = null;

  private toneCtx: AudioContext | null = null;
  private toneTimeoutId: number | null = null;

  // Record & Playback Mic Test state
  private recGeneration = 0;
  private recCtx: AudioContext | null = null;
  private recStream: MediaStream | null = null;
  private recSource: MediaStreamAudioSourceNode | null = null;
  private recAnalyser: AnalyserNode | null = null;
  private recMeterRafId: number | null = null;
  private recElapsedIntervalId: number | null = null;
  private recAutoStopTimeoutId: number | null = null;
  private recRecorder: MediaRecorder | null = null;
  private recChunks: BlobPart[] = [];
  private recStartedAtMs = 0;
  private recMimeType = '';
  private recMaxDurationMs = MIC_TEST_MAX_DURATION_MS;
  private recOnLevelCb: ((level: number) => void) | null = null;
  private recStopResolver: ((clip: RecordedMicClip | null) => void) | null = null;
  private recCancelled = false;

  async startMicTest(options: MicTestStartOptions): Promise<ActiveMicCaptureSnapshot | null> {
    this.stopMicTest();

    const gen = ++this.micGeneration;

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('Microphone capture is not supported in this browser context.');
    }

    const requested = sanitizeMicProcessingSettings(options.micProcessing);
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: buildMicAudioConstraints(requested, { deviceId: options.deviceId }),
        video: false,
      });
    } catch (err) {
      throw new Error(formatMicError(err), { cause: err });
    }

    // If stopped or superseded while waiting for permission/device, release tracks immediately
    if (gen !== this.micGeneration) {
      for (const track of stream.getTracks()) {
        track.stop();
      }
      return null;
    }

    const applied = readMicTrackSettings(stream.getAudioTracks()[0] ?? null);

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AudioCtx();
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }

    if (gen !== this.micGeneration) {
      for (const track of stream.getTracks()) {
        track.stop();
      }
      void ctx.close().catch(() => {});
      return null;
    }

    const source = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    analyser.smoothingTimeConstant = 0.65;

    const loopbackGain = ctx.createGain();
    loopbackGain.gain.value = options.loopback ? 0.85 : 0;

    source.connect(analyser);
    analyser.connect(loopbackGain);
    loopbackGain.connect(ctx.destination);

    this.micCtx = ctx;
    this.micStream = stream;
    this.micSource = source;
    this.micAnalyser = analyser;
    this.loopbackGain = loopbackGain;
    this.onLevelCb = options.onLevel;

    const floatBuffer = new Float32Array(new ArrayBuffer(analyser.fftSize * 4));
    const byteBuffer = new Uint8Array(new ArrayBuffer(analyser.fftSize));
    const tick = () => {
      if (gen !== this.micGeneration || !this.micAnalyser || !this.onLevelCb) return;
      if (options.onMeter) {
        const sample = readAnalyserSample(this.micAnalyser, floatBuffer, byteBuffer);
        options.onMeter(sample);
        this.onLevelCb(Math.max(0, Math.min(1, sample.rms * 4.5)));
      } else {
        this.micAnalyser.getFloatTimeDomainData(floatBuffer);
        this.onLevelCb(computeRmsLevel(floatBuffer));
      }
      this.meterRafId = window.requestAnimationFrame(tick);
    };
    this.meterRafId = window.requestAnimationFrame(tick);
    return { requested, applied };
  }

  setLoopback(enabled: boolean): void {
    if (!this.loopbackGain || !this.micCtx) return;
    const now = this.micCtx.currentTime;
    this.loopbackGain.gain.cancelScheduledValues(now);
    this.loopbackGain.gain.setTargetAtTime(enabled ? 0.85 : 0, now, 0.015);
  }

  stopMicTest(): void {
    this.micGeneration += 1;
    if (this.meterRafId !== null) {
      window.cancelAnimationFrame(this.meterRafId);
      this.meterRafId = null;
    }
    if (this.micSource) {
      try {
        this.micSource.disconnect();
      } catch {
        // Ignore disconnect error
      }
      this.micSource = null;
    }
    if (this.micAnalyser) {
      try {
        this.micAnalyser.disconnect();
      } catch {
        // Ignore disconnect error
      }
      this.micAnalyser = null;
    }
    if (this.loopbackGain) {
      try {
        this.loopbackGain.disconnect();
      } catch {
        // Ignore disconnect error
      }
      this.loopbackGain = null;
    }
    if (this.micStream) {
      for (const track of this.micStream.getTracks()) {
        track.stop();
      }
      this.micStream = null;
    }
    if (this.micCtx) {
      void this.micCtx.close();
      this.micCtx = null;
    }
    if (this.onLevelCb) {
      this.onLevelCb(0);
      this.onLevelCb = null;
    }
  }

  /**
   * Plays a gentle 1-second test tone to verify speaker/headphone output.
   */
  async playSpeakerTestTone(onEnded?: () => void): Promise<void> {
    this.stopSpeakerTestTone();

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AudioCtx();
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }
    this.toneCtx = ctx;

    const now = ctx.currentTime;
    const durationSec = 1.0;

    const oscPrimary = ctx.createOscillator();
    const oscHarmonic = ctx.createOscillator();
    const masterGain = ctx.createGain();

    // Soft, pleasant 440Hz + 554.37Hz major-third chime that isn't harsh on headphones
    oscPrimary.type = 'sine';
    oscPrimary.frequency.setValueAtTime(440, now);
    oscHarmonic.type = 'sine';
    oscHarmonic.frequency.setValueAtTime(554.37, now);

    const harmonicGain = ctx.createGain();
    harmonicGain.gain.value = 0.35;

    masterGain.gain.setValueAtTime(0.0001, now);
    masterGain.gain.linearRampToValueAtTime(0.16, now + 0.03);
    masterGain.gain.setValueAtTime(0.16, now + durationSec - 0.14);
    masterGain.gain.exponentialRampToValueAtTime(0.0001, now + durationSec);

    oscPrimary.connect(masterGain);
    oscHarmonic.connect(harmonicGain);
    harmonicGain.connect(masterGain);
    masterGain.connect(ctx.destination);

    oscPrimary.start(now);
    oscHarmonic.start(now);
    oscPrimary.stop(now + durationSec + 0.02);
    oscHarmonic.stop(now + durationSec + 0.02);

    this.toneTimeoutId = window.setTimeout(() => {
      this.stopSpeakerTestTone();
      onEnded?.();
    }, 1050);
  }

  stopSpeakerTestTone(): void {
    if (this.toneTimeoutId !== null) {
      window.clearTimeout(this.toneTimeoutId);
      this.toneTimeoutId = null;
    }
    if (this.toneCtx) {
      void this.toneCtx.close();
      this.toneCtx = null;
    }
  }

  private teardownMicRecordingResources(): void {
    if (this.recMeterRafId !== null) {
      window.cancelAnimationFrame(this.recMeterRafId);
      this.recMeterRafId = null;
    }
    if (this.recElapsedIntervalId !== null) {
      window.clearInterval(this.recElapsedIntervalId);
      this.recElapsedIntervalId = null;
    }
    if (this.recAutoStopTimeoutId !== null) {
      window.clearTimeout(this.recAutoStopTimeoutId);
      this.recAutoStopTimeoutId = null;
    }
    if (this.recSource) {
      try {
        this.recSource.disconnect();
      } catch {
        // Ignore disconnect error
      }
      this.recSource = null;
    }
    if (this.recAnalyser) {
      try {
        this.recAnalyser.disconnect();
      } catch {
        // Ignore disconnect error
      }
      this.recAnalyser = null;
    }
    if (this.recStream) {
      for (const track of this.recStream.getTracks()) {
        try {
          track.stop();
        } catch {
          // Ignore track stop error
        }
      }
      this.recStream = null;
    }
    if (this.recCtx) {
      void this.recCtx.close().catch(() => {});
      this.recCtx = null;
    }
    if (this.recOnLevelCb) {
      this.recOnLevelCb(0);
      this.recOnLevelCb = null;
    }
  }

  /**
   * Captures up to `maxDurationMs` (default 10s) of audio from the chosen mic
   * with a live AnalyserNode RMS meter and safe MediaRecorder MIME fallback.
   */
  async startMicRecording(
    options: MicRecordingStartOptions
  ): Promise<ActiveMicCaptureSnapshot | null> {
    this.stopMicTest();
    this.cancelMicRecording();

    const gen = ++this.recGeneration;
    this.recCancelled = false;

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('Microphone recording is not supported in this browser context.');
    }
    if (typeof MediaRecorder === 'undefined') {
      throw new Error('Audio recording (MediaRecorder) is not supported in this browser.');
    }

    const requested = sanitizeMicProcessingSettings(options.micProcessing);
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: buildMicAudioConstraints(requested, { deviceId: options.deviceId }),
        video: false,
      });
    } catch (err) {
      throw new Error(formatMicError(err), { cause: err });
    }

    // If cancelled or superseded while waiting for permission, stop tracks immediately
    if (gen !== this.recGeneration) {
      for (const track of stream.getTracks()) {
        track.stop();
      }
      return null;
    }

    const applied = readMicTrackSettings(stream.getAudioTracks()[0] ?? null);

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    let ctx: AudioContext;
    let recorder: MediaRecorder;
    const preferredMime = pickSupportedRecorderMimeType();

    try {
      ctx = new AudioCtx();
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }
      if (gen !== this.recGeneration) {
        for (const track of stream.getTracks()) track.stop();
        void ctx.close().catch(() => {});
        return null;
      }

      recorder = preferredMime
        ? new MediaRecorder(stream, { mimeType: preferredMime })
        : new MediaRecorder(stream);
    } catch (err) {
      for (const track of stream.getTracks()) {
        track.stop();
      }
      throw new Error(
        err instanceof Error ? err.message : 'Could not initialize microphone recorder.'
      );
    }

    const source = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    analyser.smoothingTimeConstant = 0.65;
    source.connect(analyser);

    this.recStream = stream;
    this.recCtx = ctx;
    this.recSource = source;
    this.recAnalyser = analyser;
    this.recRecorder = recorder;
    this.recChunks = [];
    this.recMimeType = recorder.mimeType || preferredMime || 'audio/webm';
    this.recMaxDurationMs = Math.max(
      1000,
      Math.min(MIC_TEST_MAX_DURATION_MS, options.maxDurationMs ?? MIC_TEST_MAX_DURATION_MS)
    );
    this.recStartedAtMs = Date.now();
    this.recOnLevelCb = options.onLevel;

    recorder.ondataavailable = (event) => {
      if (gen !== this.recGeneration || this.recCancelled) return;
      if (event.data && event.data.size > 0) {
        this.recChunks.push(event.data);
      }
    };

    recorder.onerror = () => {
      if (gen !== this.recGeneration || this.recCancelled) return;
      const resolver = this.recStopResolver;
      this.recStopResolver = null;
      this.recRecorder = null;
      this.recChunks = [];
      this.teardownMicRecordingResources();
      if (resolver) {
        resolver(null);
      }
      options.onError('Microphone recording encountered an unexpected error.');
    };

    recorder.onstop = () => {
      const durationMs = Math.min(
        this.recMaxDurationMs,
        Math.max(0, Date.now() - this.recStartedAtMs)
      );
      const chunks = this.recChunks;
      const mimeType = recorder.mimeType || this.recMimeType || 'audio/webm';
      const resolver = this.recStopResolver;
      const wasCancelled = this.recCancelled || gen !== this.recGeneration;

      this.recRecorder = null;
      this.recChunks = [];
      this.recStopResolver = null;
      this.teardownMicRecordingResources();

      if (wasCancelled) {
        resolver?.(null);
        return;
      }

      const blob = new Blob(chunks, { type: mimeType });
      if (blob.size === 0) {
        resolver?.(null);
        options.onError('No audio was captured. Check your microphone and try again.');
        return;
      }

      const clip: RecordedMicClip = { blob, mimeType, durationMs };
      if (resolver) {
        resolver(clip);
      } else {
        options.onAutoStopped(clip);
      }
    };

    // Start live RMS/peak meter loop
    const floatBuffer = new Float32Array(new ArrayBuffer(analyser.fftSize * 4));
    const byteBuffer = new Uint8Array(new ArrayBuffer(analyser.fftSize));
    const tick = () => {
      if (gen !== this.recGeneration || !this.recAnalyser || !this.recOnLevelCb) return;
      if (options.onMeter) {
        const sample = readAnalyserSample(this.recAnalyser, floatBuffer, byteBuffer);
        options.onMeter(sample);
        this.recOnLevelCb(Math.max(0, Math.min(1, sample.rms * 4.5)));
      } else {
        this.recAnalyser.getFloatTimeDomainData(floatBuffer);
        this.recOnLevelCb(computeRmsLevel(floatBuffer));
      }
      this.recMeterRafId = window.requestAnimationFrame(tick);
    };
    this.recMeterRafId = window.requestAnimationFrame(tick);

    options.onElapsed(0);
    this.recElapsedIntervalId = window.setInterval(() => {
      if (gen !== this.recGeneration) return;
      const elapsed = Math.min(this.recMaxDurationMs, Date.now() - this.recStartedAtMs);
      options.onElapsed(elapsed);
    }, 100);

    this.recAutoStopTimeoutId = window.setTimeout(() => {
      if (gen !== this.recGeneration || !this.recRecorder) return;
      if (this.recRecorder.state === 'recording') {
        try {
          options.onElapsed(this.recMaxDurationMs);
          this.recRecorder.stop();
        } catch {
          // Ignore stop errors during auto-stop
        }
      }
    }, this.recMaxDurationMs);

    recorder.start();
    return { requested, applied };
  }

  /**
   * Stops an active recording and resolves with the captured audio Blob clip.
   */
  stopMicRecording(): Promise<RecordedMicClip | null> {
    const recorder = this.recRecorder;
    if (!recorder || recorder.state === 'inactive') {
      this.teardownMicRecordingResources();
      return Promise.resolve(null);
    }

    if (this.recAutoStopTimeoutId !== null) {
      window.clearTimeout(this.recAutoStopTimeoutId);
      this.recAutoStopTimeoutId = null;
    }

    return new Promise<RecordedMicClip | null>((resolve) => {
      this.recStopResolver = resolve;
      try {
        recorder.stop();
      } catch {
        this.recStopResolver = null;
        this.recRecorder = null;
        this.recChunks = [];
        this.teardownMicRecordingResources();
        resolve(null);
      }
    });
  }

  /**
   * Immediately cancels any in-flight or active recording and discards buffered audio.
   */
  cancelMicRecording(): void {
    this.recGeneration += 1;
    this.recCancelled = true;
    const recorder = this.recRecorder;
    const resolver = this.recStopResolver;
    this.recRecorder = null;
    this.recStopResolver = null;
    this.recChunks = [];

    if (recorder && recorder.state !== 'inactive') {
      try {
        recorder.ondataavailable = null;
        recorder.onstop = null;
        recorder.onerror = null;
        recorder.stop();
      } catch {
        // Ignore stop errors on cancel
      }
    }

    this.teardownMicRecordingResources();
    resolver?.(null);
  }

  stopAll(): void {
    this.stopMicTest();
    this.cancelMicRecording();
    this.stopSpeakerTestTone();
  }
}
