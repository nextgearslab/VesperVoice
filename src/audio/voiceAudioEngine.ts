import {
  computeRmsLevel,
  float32ToPcm16Base64,
  OUTPUT_SAMPLE_RATE,
  pcm16Base64ToFloat32,
  TARGET_INPUT_SAMPLE_RATE,
} from '../utils/audioCodec';
import { formatMicError } from '../utils/audioDevices';
import {
  buildMicAudioConstraints,
  readMicTrackSettings,
  sanitizeMicProcessingSettings,
} from '../utils/micAudioSettings';
import type {
  AppliedMicTrackSettings,
  MicProcessingSettings,
} from '../utils/micAudioSettings';
import { AI_VOLUME_DEFAULT, AI_VOLUME_MAX, AI_VOLUME_MIN } from '../utils/settingsStorage';
import { DEFAULT_VOICE_FX, resolveVoiceFx } from '../utils/voiceFx';
import type { VoiceFxConfig } from '../utils/voiceFx';
import { VoiceFxChain } from './voiceFxChain';

const WORKLET_PROCESSOR_NAME = 'vesper-pcm-capture-processor';

const WORKLET_CODE = `
class VesperPcmCaptureProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const rawSize = options && options.processorOptions && options.processorOptions.bufferSize;
    const size = typeof rawSize === 'number' && rawSize >= 256 ? Math.round(rawSize) : 2048;
    this._buffer = new Float32Array(size);
    this._offset = 0;
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || !input[0]) return true;
    const channel = input[0];
    let idx = 0;
    while (idx < channel.length) {
      const space = this._buffer.length - this._offset;
      const toCopy = Math.min(space, channel.length - idx);
      this._buffer.set(channel.subarray(idx, idx + toCopy), this._offset);
      this._offset += toCopy;
      idx += toCopy;
      if (this._offset >= this._buffer.length) {
        const chunk = this._buffer.slice(0);
        this.port.postMessage(chunk, [chunk.buffer]);
        this._offset = 0;
      }
    }
    return true;
  }
}
registerProcessor('${WORKLET_PROCESSOR_NAME}', VesperPcmCaptureProcessor);
`;

export interface VoiceAudioCallbacks {
  onMicPcmBase64: (base64Pcm16k: string) => void;
  onUserLevel: (level: number, isClipping: boolean) => void;
  onModelLevel: (level: number) => void;
  onModelSpeakingChange: (speaking: boolean) => void;
}

export interface VoiceAudioStartOptions {
  /**
   * Optional target capture chunk duration in milliseconds (e.g. 60ms = 960 samples at 16kHz).
   * When omitted, uses the default 2048-sample worklet buffer (Live 1 default).
   */
  targetChunkMs?: number;
  /** Per-browser mic processing flags (defaults to browser defaults when omitted). */
  micProcessing?: MicProcessingSettings;
}

export interface VoiceAudioReplaceMicOptions {
  /** Per-browser mic processing flags (defaults to browser defaults when omitted). */
  micProcessing?: MicProcessingSettings;
}

export interface VoiceAudioMicBinding {
  micLabel: string;
  deviceId: string;
  track: MediaStreamTrack | null;
  requestedProcessing: MicProcessingSettings;
  appliedSettings: AppliedMicTrackSettings;
}

/**
 * Manages full-duplex Web Audio API capture (16kHz PCM via AudioWorklet) and
 * gapless 24kHz PCM playback with instant barge-in interruption stopping,
 * plus dedicated Web Audio AnalyserNodes for both mic input and AI voice output.
 */
export class VoiceAudioEngine {
  private inputCtx: AudioContext | null = null;
  private outputCtx: AudioContext | null = null;
  private mediaStream: MediaStream | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private inputAnalyser: AnalyserNode | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private scriptNode: ScriptProcessorNode | null = null;
  private silentSinkGain: GainNode | null = null;
  private workletUrl: string | null = null;

  private fxChain: VoiceFxChain | null = null;
  private voiceFx: VoiceFxConfig = { ...DEFAULT_VOICE_FX };
  private playbackGain: GainNode | null = null;
  private outputAnalyser: AnalyserNode | null = null;
  private activeSources = new Set<AudioBufferSourceNode>();
  private nextStartTime = 0;
  private isMuted = false;
  private outputVolume = 1;
  private isModelSpeaking = false;
  private meterRafId: number | null = null;
  private lastMeterEmitTime = 0;
  private callbacks: VoiceAudioCallbacks;

  constructor(callbacks: VoiceAudioCallbacks) {
    this.callbacks = callbacks;
  }

  setOutputVolume(volume: number): void {
    const clamped = Number.isFinite(volume)
      ? Math.max(AI_VOLUME_MIN, Math.min(AI_VOLUME_MAX, volume))
      : AI_VOLUME_DEFAULT;
    this.outputVolume = clamped;
    if (this.playbackGain && this.outputCtx) {
      const now = this.outputCtx.currentTime;
      this.playbackGain.gain.cancelScheduledValues(now);
      this.playbackGain.gain.setTargetAtTime(clamped, now, 0.015);
    }
  }

  setVoiceFx(fx: VoiceFxConfig): void {
    const next = resolveVoiceFx(fx);
    this.voiceFx = next;
    this.fxChain?.update(next);
  }

  setMuted(muted: boolean): void {
    this.isMuted = muted;
    if (muted) {
      this.lastEmittedUserLevel = 0;
      this.lastEmittedUserClipping = false;
      this.callbacks.onUserLevel(0, false);
    }
  }

  resumeOutputContext(): void {
    if (this.outputCtx && this.outputCtx.state === 'suspended') {
      void this.outputCtx.resume().catch(() => {});
    }
  }

  getInputAnalyser(): AnalyserNode | null {
    return this.inputAnalyser;
  }

  getOutputAnalyser(): AnalyserNode | null {
    return this.outputAnalyser;
  }

  getActiveMicTrack(): MediaStreamTrack | null {
    return this.mediaStream?.getAudioTracks()[0] ?? null;
  }

  private connectSourceToInputGraph(source: MediaStreamAudioSourceNode): void {
    if (this.inputAnalyser) {
      source.connect(this.inputAnalyser);
    }
    if (this.workletNode) {
      source.connect(this.workletNode);
    } else if (this.scriptNode) {
      source.connect(this.scriptNode);
    }
  }

  async start(deviceId?: string, options?: VoiceAudioStartOptions): Promise<VoiceAudioMicBinding> {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error(
        'Microphone capture is not supported in this browser context. Ensure you are on HTTPS or localhost.'
      );
    }

    const requestedProcessing = sanitizeMicProcessingSettings(options?.micProcessing);
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: buildMicAudioConstraints(requestedProcessing, { deviceId }),
        video: false,
      });
    } catch (err) {
      throw new Error(formatMicError(err));
    }
    this.mediaStream = stream;
    const activeTrack = stream.getAudioTracks()[0] ?? null;
    const micLabel = activeTrack?.label?.trim() || '';
    const appliedSettings = readMicTrackSettings(activeTrack);
    const activeDeviceId = appliedSettings.deviceId || '';

    // Input AudioContext targeting 16kHz (resampler guarantees 16kHz even if browser overrides)
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const inputCtx = new AudioCtx({ sampleRate: TARGET_INPUT_SAMPLE_RATE });
    if (inputCtx.state === 'suspended') {
      await inputCtx.resume();
    }
    this.inputCtx = inputCtx;

    // Output AudioContext targeting 24kHz for native Gemini Live PCM output
    const outputCtx = new AudioCtx({ sampleRate: OUTPUT_SAMPLE_RATE });
    if (outputCtx.state === 'suspended') {
      await outputCtx.resume();
    }
    this.outputCtx = outputCtx;

    const fxChain = new VoiceFxChain(outputCtx, this.voiceFx);
    const outputAnalyser = outputCtx.createAnalyser();
    outputAnalyser.fftSize = 256;
    outputAnalyser.smoothingTimeConstant = 0.25;
    const playbackGain = outputCtx.createGain();
    playbackGain.gain.value = this.outputVolume;

    // Route PCM through zero-latency Voice FX chain, then measure real-time post-FX RMS before volume gain
    fxChain.output.connect(outputAnalyser);
    outputAnalyser.connect(playbackGain);
    playbackGain.connect(outputCtx.destination);
    this.fxChain = fxChain;
    this.playbackGain = playbackGain;
    this.outputAnalyser = outputAnalyser;

    const source = inputCtx.createMediaStreamSource(stream);
    this.sourceNode = source;

    // Dedicated mic AnalyserNode for smooth real-time loudness & clipping detection
    const inputAnalyser = inputCtx.createAnalyser();
    inputAnalyser.fftSize = 256;
    inputAnalyser.smoothingTimeConstant = 0.65;
    this.inputAnalyser = inputAnalyser;

    // Zero-gain sink so AudioWorklet / ScriptProcessor pulls audio without mic loopback echo
    const silentSink = inputCtx.createGain();
    silentSink.gain.value = 0;
    silentSink.connect(inputCtx.destination);
    this.silentSinkGain = silentSink;

    const handleMicSamples = (samples: Float32Array) => {
      if (this.isMuted) {
        return;
      }
      const base64 = float32ToPcm16Base64(
        samples,
        inputCtx.sampleRate,
        TARGET_INPUT_SAMPLE_RATE
      );
      this.callbacks.onMicPcmBase64(base64);
    };

    // Compute worklet capture chunk size: default 2048 (Live 1 untouched), or exact ms chunk (e.g. 60ms for Duplex 1)
    const targetChunkMs = options?.targetChunkMs;
    const workletBufferSize =
      typeof targetChunkMs === 'number' && Number.isFinite(targetChunkMs) && targetChunkMs >= 20 && targetChunkMs <= 120
        ? Math.max(256, Math.round((inputCtx.sampleRate * targetChunkMs) / 1000))
        : 2048;

    if (inputCtx.audioWorklet) {
      try {
        const blob = new Blob([WORKLET_CODE], { type: 'application/javascript' });
        const url = URL.createObjectURL(blob);
        this.workletUrl = url;
        await inputCtx.audioWorklet.addModule(url);
        const workletNode = new AudioWorkletNode(inputCtx, WORKLET_PROCESSOR_NAME, {
          processorOptions: { bufferSize: workletBufferSize },
        });
        workletNode.port.onmessage = (event: MessageEvent<Float32Array>) => {
          if (event.data instanceof Float32Array) {
            handleMicSamples(event.data);
          }
        };
        workletNode.connect(silentSink);
        this.workletNode = workletNode;
      } catch {
        this.attachScriptProcessorFallback(
          inputCtx,
          silentSink,
          handleMicSamples,
          workletBufferSize
        );
      }
    } else {
      this.attachScriptProcessorFallback(
        inputCtx,
        silentSink,
        handleMicSamples,
        workletBufferSize
      );
    }

    this.connectSourceToInputGraph(source);
    this.startMeterLoop();
    return {
      micLabel,
      deviceId: activeDeviceId,
      track: activeTrack,
      requestedProcessing,
      appliedSettings,
    };
  }

  /**
   * Hot-swaps the microphone MediaStream and MediaStreamAudioSourceNode in-place inside
   * the existing AudioContext graph (same analyser + worklet/script processor -> silent sink)
   * without tearing down playback, mute state, or the live WebSocket session.
   */
  async replaceMicInput(
    deviceId?: string,
    options?: VoiceAudioReplaceMicOptions
  ): Promise<VoiceAudioMicBinding> {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error(
        'Microphone capture is not supported in this browser context. Ensure you are on HTTPS or localhost.'
      );
    }
    if (!this.inputCtx) {
      throw new Error('Voice audio engine is not active.');
    }

    const requestedProcessing = sanitizeMicProcessingSettings(options?.micProcessing);
    let nextStream: MediaStream;
    try {
      nextStream = await navigator.mediaDevices.getUserMedia({
        audio: buildMicAudioConstraints(requestedProcessing, { deviceId }),
        video: false,
      });
    } catch (err) {
      throw new Error(formatMicError(err));
    }

    // If the call ended while waiting for getUserMedia, release the new tracks cleanly
    const inputCtx = this.inputCtx;
    if (!inputCtx) {
      for (const track of nextStream.getTracks()) {
        track.stop();
      }
      throw new Error('Voice call ended before microphone could reconnect.');
    }

    const previousSource = this.sourceNode;
    const previousStream = this.mediaStream;

    if (previousSource) {
      try {
        previousSource.disconnect();
      } catch {
        // Ignore already-disconnected source node
      }
      this.sourceNode = null;
    }

    if (previousStream) {
      for (const track of previousStream.getTracks()) {
        try {
          track.stop();
        } catch {
          // Ignore already-stopped tracks
        }
      }
    }

    this.mediaStream = nextStream;
    const nextSource = inputCtx.createMediaStreamSource(nextStream);
    this.sourceNode = nextSource;
    this.connectSourceToInputGraph(nextSource);

    if (inputCtx.state === 'suspended') {
      await inputCtx.resume().catch(() => {});
    }
    this.resumeOutputContext();

    const activeTrack = nextStream.getAudioTracks()[0] ?? null;
    const micLabel = activeTrack?.label?.trim() || '';
    const appliedSettings = readMicTrackSettings(activeTrack);
    const activeDeviceId = appliedSettings.deviceId || '';

    return {
      micLabel,
      deviceId: activeDeviceId,
      track: activeTrack,
      requestedProcessing,
      appliedSettings,
    };
  }

  private attachScriptProcessorFallback(
    ctx: AudioContext,
    sink: GainNode,
    onSamples: (samples: Float32Array) => void,
    desiredBufferSize = 2048
  ): void {
    // ScriptProcessorNode requires power-of-two buffer size in [256, 16384]
    let powerOfTwo = 1024;
    if (desiredBufferSize >= 2048) {
      powerOfTwo = 2048;
    } else if (desiredBufferSize <= 512) {
      powerOfTwo = 512;
    }
    const processor = ctx.createScriptProcessor(powerOfTwo, 1, 1);
    processor.onaudioprocess = (event) => {
      const channel = event.inputBuffer.getChannelData(0);
      onSamples(new Float32Array(channel));
    };
    processor.connect(sink);
    this.scriptNode = processor;
  }

  /**
   * Queues a PCM16 base64 chunk for gapless Web Audio playback (defaults to 24kHz).
   */
  enqueueModelAudio(base64Pcm: string, sampleRate: number = OUTPUT_SAMPLE_RATE): void {
    const ctx = this.outputCtx;
    const analyser = this.outputAnalyser;
    if (!ctx || !analyser) return;

    if (ctx.state === 'suspended') {
      void ctx.resume();
    }

    const float32 = pcm16Base64ToFloat32(base64Pcm);
    if (float32.length === 0) return;

    const safeSampleRate =
      Number.isFinite(sampleRate) && sampleRate >= 8000 && sampleRate <= 96000
        ? Math.round(sampleRate)
        : OUTPUT_SAMPLE_RATE;

    const buffer = ctx.createBuffer(1, float32.length, safeSampleRate);
    buffer.copyToChannel(float32, 0);

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(this.fxChain ? this.fxChain.input : analyser);

    const now = ctx.currentTime;
    // Schedule seamlessly back-to-back while queued; add 20ms safety lead only when starting from silence
    const startAt = this.nextStartTime >= now ? this.nextStartTime : now + 0.02;
    this.nextStartTime = startAt + buffer.duration;

    this.activeSources.add(source);
    if (!this.isModelSpeaking) {
      this.isModelSpeaking = true;
      this.callbacks.onModelSpeakingChange(true);
    }

    source.onended = () => {
      this.activeSources.delete(source);
      source.disconnect();
      if (this.activeSources.size === 0) {
        this.isModelSpeaking = false;
        this.lastEmittedModelLevel = 0;
        this.callbacks.onModelSpeakingChange(false);
        this.callbacks.onModelLevel(0);
      }
    };

    source.start(startAt);
  }

  /**
   * Immediately halts all queued and currently playing model audio on user barge-in.
   */
  interruptPlayback(): void {
    const ctx = this.outputCtx;
    const gain = this.playbackGain;

    for (const source of this.activeSources) {
      source.onended = null;
      try {
        source.stop(0);
      } catch {
        // Ignore already-stopped nodes
      }
      try {
        source.disconnect();
      } catch {
        // Ignore disconnect errors
      }
    }
    this.activeSources.clear();
    this.nextStartTime = 0;

    if (ctx && gain) {
      // Quick gain reset avoids audible click on abrupt stop while preserving AI volume
      const now = ctx.currentTime;
      gain.gain.cancelScheduledValues(now);
      gain.gain.setValueAtTime(0, now);
      gain.gain.linearRampToValueAtTime(this.outputVolume, now + 0.015);
    }

    if (this.isModelSpeaking) {
      this.isModelSpeaking = false;
      this.callbacks.onModelSpeakingChange(false);
    }
    this.lastEmittedModelLevel = 0;
    this.callbacks.onModelLevel(0);
  }

  private lastEmittedUserLevel = -1;
  private lastEmittedUserClipping = false;
  private lastEmittedModelLevel = -1;

  private startMeterLoop(): void {
    const inputAnalyser = this.inputAnalyser;
    const outputAnalyser = this.outputAnalyser;
    if (!inputAnalyser && !outputAnalyser) return;

    const inputData = inputAnalyser ? new Float32Array(inputAnalyser.fftSize) : null;
    const outputData = outputAnalyser ? new Float32Array(outputAnalyser.fftSize) : null;

    const tick = (now: number) => {
      if (!this.inputAnalyser && !this.outputAnalyser) return;

      if (now - this.lastMeterEmitTime >= 50) {
        this.lastMeterEmitTime = now;

        // Always-live local mic loudness meter (runs independently of AI speaking/stalled state)
        if (this.inputAnalyser && inputData) {
          let nextLevel = 0;
          let nextClipping = false;
          if (!this.isMuted) {
            if (this.inputCtx && this.inputCtx.state === 'suspended') {
              void this.inputCtx.resume().catch(() => {});
            }
            this.inputAnalyser.getFloatTimeDomainData(inputData);
            nextLevel = Math.round(computeRmsLevel(inputData) * 100) / 100;
            let peak = 0;
            for (let i = 0; i < inputData.length; i += 1) {
              const abs = Math.abs(inputData[i]);
              if (abs > peak) peak = abs;
            }
            nextClipping = peak >= 0.96;
          }
          if (
            Math.abs(nextLevel - this.lastEmittedUserLevel) >= 0.01 ||
            nextClipping !== this.lastEmittedUserClipping ||
            (nextLevel === 0 && this.lastEmittedUserLevel !== 0)
          ) {
            this.lastEmittedUserLevel = nextLevel;
            this.lastEmittedUserClipping = nextClipping;
            this.callbacks.onUserLevel(nextLevel, nextClipping);
          }
        }

        // Strict real-time playback RMS meter: decays to 0 immediately when silent or no active audio
        if (this.outputAnalyser && outputData) {
          let nextModelLevel = 0;
          if (this.activeSources.size > 0) {
            this.outputAnalyser.getFloatTimeDomainData(outputData);
            const rawRms = computeRmsLevel(outputData);
            nextModelLevel = rawRms < 0.012 ? 0 : Math.round(rawRms * 100) / 100;
          }
          if (
            Math.abs(nextModelLevel - this.lastEmittedModelLevel) >= 0.01 ||
            (nextModelLevel === 0 && this.lastEmittedModelLevel !== 0)
          ) {
            this.lastEmittedModelLevel = nextModelLevel;
            this.callbacks.onModelLevel(nextModelLevel);
          }
        }
      }

      this.meterRafId = window.requestAnimationFrame(tick);
    };

    this.meterRafId = window.requestAnimationFrame(tick);
  }

  stop(): void {
    if (this.meterRafId !== null) {
      window.cancelAnimationFrame(this.meterRafId);
      this.meterRafId = null;
    }

    this.interruptPlayback();

    if (this.workletNode) {
      this.workletNode.port.onmessage = null;
      this.workletNode.disconnect();
      this.workletNode = null;
    }
    if (this.scriptNode) {
      this.scriptNode.onaudioprocess = null;
      this.scriptNode.disconnect();
      this.scriptNode = null;
    }
    if (this.inputAnalyser) {
      this.inputAnalyser.disconnect();
      this.inputAnalyser = null;
    }
    if (this.sourceNode) {
      this.sourceNode.disconnect();
      this.sourceNode = null;
    }
    if (this.silentSinkGain) {
      this.silentSinkGain.disconnect();
      this.silentSinkGain = null;
    }
    if (this.workletUrl) {
      URL.revokeObjectURL(this.workletUrl);
      this.workletUrl = null;
    }
    if (this.mediaStream) {
      for (const track of this.mediaStream.getTracks()) {
        track.stop();
      }
      this.mediaStream = null;
    }
    if (this.fxChain) {
      this.fxChain.dispose();
      this.fxChain = null;
    }
    if (this.playbackGain) {
      this.playbackGain.disconnect();
      this.playbackGain = null;
    }
    if (this.outputAnalyser) {
      this.outputAnalyser.disconnect();
      this.outputAnalyser = null;
    }
    if (this.inputCtx) {
      void this.inputCtx.close();
      this.inputCtx = null;
    }
    if (this.outputCtx) {
      void this.outputCtx.close();
      this.outputCtx = null;
    }

    this.callbacks.onUserLevel(0, false);
    this.callbacks.onModelLevel(0);
    this.callbacks.onModelSpeakingChange(false);
  }
}
