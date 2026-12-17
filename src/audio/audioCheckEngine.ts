import { computeRmsLevel } from '../utils/audioCodec';
import { buildMicTrackConstraints, formatMicError } from '../utils/audioDevices';

export interface MicTestStartOptions {
  deviceId?: string;
  loopback: boolean;
  onLevel: (level: number) => void;
}

/**
 * Lightweight Web Audio controller for Settings -> Audio Check:
 * - Captures the chosen mic for a live volume meter bar
 * - Optional "Hear myself" loopback via GainNode
 * - 1-second gentle speaker/headphone test tone
 * - Cleanly releases all MediaStreamTracks & AudioContexts on stop
 */
export class AudioCheckEngine {
  private micCtx: AudioContext | null = null;
  private micStream: MediaStream | null = null;
  private micSource: MediaStreamAudioSourceNode | null = null;
  private micAnalyser: AnalyserNode | null = null;
  private loopbackGain: GainNode | null = null;
  private meterRafId: number | null = null;
  private onLevelCb: ((level: number) => void) | null = null;

  private toneCtx: AudioContext | null = null;
  private toneTimeoutId: number | null = null;

  async startMicTest(options: MicTestStartOptions): Promise<void> {
    this.stopMicTest();

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('Microphone capture is not supported in this browser context.');
    }

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: buildMicTrackConstraints(options.deviceId),
        video: false,
      });
    } catch (err) {
      throw new Error(formatMicError(err));
    }

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AudioCtx();
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }

    const source = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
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

    const buffer = new Float32Array(analyser.fftSize);
    const tick = () => {
      if (!this.micAnalyser || !this.onLevelCb) return;
      this.micAnalyser.getFloatTimeDomainData(buffer);
      this.onLevelCb(computeRmsLevel(buffer));
      this.meterRafId = window.requestAnimationFrame(tick);
    };
    this.meterRafId = window.requestAnimationFrame(tick);
  }

  setLoopback(enabled: boolean): void {
    if (!this.loopbackGain || !this.micCtx) return;
    const now = this.micCtx.currentTime;
    this.loopbackGain.gain.cancelScheduledValues(now);
    this.loopbackGain.gain.setTargetAtTime(enabled ? 0.85 : 0, now, 0.015);
  }

  stopMicTest(): void {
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

  stopAll(): void {
    this.stopMicTest();
    this.stopSpeakerTestTone();
  }
}
