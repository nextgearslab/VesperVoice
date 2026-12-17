import {
  computeRmsLevel,
  float32ToPcm16Base64,
  OUTPUT_SAMPLE_RATE,
  pcm16Base64ToFloat32,
  TARGET_INPUT_SAMPLE_RATE,
} from '../utils/audioCodec';
import { buildMicTrackConstraints, formatMicError } from '../utils/audioDevices';
import {
  clampScreenAudioVolume,
  DEFAULT_SCREEN_AUDIO_VOLUME,
  isAnyOutgoingAudioActive,
  resolveEffectiveScreenAudioGain,
} from '../utils/screenAudio';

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
  private micGainNode: GainNode | null = null;
  private mixBusGain: GainNode | null = null;
  private screenSourceNode: MediaStreamAudioSourceNode | null = null;
  private screenGainNode: GainNode | null = null;
  private inputAnalyser: AnalyserNode | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private scriptNode: ScriptProcessorNode | null = null;
  private silentSinkGain: GainNode | null = null;
  private workletUrl: string | null = null;

  private playbackGain: GainNode | null = null;
  private outputAnalyser: AnalyserNode | null = null;
  private activeSources = new Set<AudioBufferSourceNode>();
  private nextStartTime = 0;
  private isMuted = false;
  private isScreenAudioMuted = false;
  private screenAudioVolume = DEFAULT_SCREEN_AUDIO_VOLUME;
  private outputVolume = 1;
  private isModelSpeaking = false;
  private meterRafId: number | null = null;
  private lastMeterEmitTime = 0;
  private callbacks: VoiceAudioCallbacks;

  constructor(callbacks: VoiceAudioCallbacks) {
    this.callbacks = callbacks;
  }

  setOutputVolume(volume: number): void {
    const clamped = Number.isFinite(volume) ? Math.max(0, Math.min(1, volume)) : 1;
    this.outputVolume = clamped;
    if (this.playbackGain && this.outputCtx) {
      const now = this.outputCtx.currentTime;
      this.playbackGain.gain.cancelScheduledValues(now);
      this.playbackGain.gain.setTargetAtTime(clamped, now, 0.015);
    }
  }

  private applyMicGain(): void {
    if (!this.micGainNode || !this.inputCtx) return;
    const target = this.isMuted ? 0 : 1;
    const now = this.inputCtx.currentTime;
    this.micGainNode.gain.cancelScheduledValues(now);
    this.micGainNode.gain.setTargetAtTime(target, now, 0.015);
  }

  private applyScreenGain(): void {
    if (!this.screenGainNode || !this.inputCtx) return;
    const target = resolveEffectiveScreenAudioGain({
      hasAudioTrack: Boolean(this.screenSourceNode),
      isMuted: this.isScreenAudioMuted,
      volume: this.screenAudioVolume,
    });
    const now = this.inputCtx.currentTime;
    this.screenGainNode.gain.cancelScheduledValues(now);
    this.screenGainNode.gain.setTargetAtTime(target, now, 0.015);
  }

  setMuted(muted: boolean): void {
    this.isMuted = muted;
    this.applyMicGain();
    if (muted) {
      this.callbacks.onUserLevel(0, false);
    }
  }

  setScreenAudioMuted(muted: boolean): void {
    this.isScreenAudioMuted = muted;
    this.applyScreenGain();
  }

  setScreenAudioVolume(volume: number): void {
    this.screenAudioVolume = clampScreenAudioVolume(volume, DEFAULT_SCREEN_AUDIO_VOLUME);
    this.applyScreenGain();
  }

  /**
   * Mixes an optional screen-share audio track cleanly into the mono capture bus
   * before 16kHz PCM encoding. Never loops back to local speakers and never calls
   * `track.stop()` (ScreenWatchController owns display track lifecycle).
   */
  attachScreenAudioTrack(track: MediaStreamTrack | null): boolean {
    this.detachScreenAudio();

    if (!track || track.readyState !== 'live' || !this.inputCtx || !this.mixBusGain) {
      return false;
    }

    if (this.inputCtx.state === 'suspended') {
      void this.inputCtx.resume().catch(() => {});
    }

    const audioOnlyStream = new MediaStream([track]);
    const screenSource = this.inputCtx.createMediaStreamSource(audioOnlyStream);
    const screenGain = this.inputCtx.createGain();
    screenGain.gain.value = resolveEffectiveScreenAudioGain({
      hasAudioTrack: true,
      isMuted: this.isScreenAudioMuted,
      volume: this.screenAudioVolume,
    });

    screenSource.connect(screenGain);
    screenGain.connect(this.mixBusGain);

    this.screenSourceNode = screenSource;
    this.screenGainNode = screenGain;
    return true;
  }

  detachScreenAudio(): void {
    if (this.screenSourceNode) {
      try {
        this.screenSourceNode.disconnect();
      } catch {
        // Ignore disconnect errors
      }
      this.screenSourceNode = null;
    }
    if (this.screenGainNode) {
      try {
        this.screenGainNode.disconnect();
      } catch {
        // Ignore disconnect errors
      }
      this.screenGainNode = null;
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

  async start(deviceId?: string, options?: VoiceAudioStartOptions): Promise<{ micLabel: string }> {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error(
        'Microphone capture is not supported in this browser context. Ensure you are on HTTPS or localhost.'
      );
    }

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: buildMicTrackConstraints(deviceId),
        video: false,
      });
    } catch (err) {
      throw new Error(formatMicError(err));
    }
    this.mediaStream = stream;
    const activeTrack = stream.getAudioTracks()[0];
    const micLabel = activeTrack?.label?.trim() || '';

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

    const outputAnalyser = outputCtx.createAnalyser();
    outputAnalyser.fftSize = 256;
    outputAnalyser.smoothingTimeConstant = 0.25;
    const playbackGain = outputCtx.createGain();
    playbackGain.gain.value = this.outputVolume;

    // Measure real-time playback RMS before volume gain so bar tracks real audio even at low volume
    outputAnalyser.connect(playbackGain);
    playbackGain.connect(outputCtx.destination);
    this.playbackGain = playbackGain;
    this.outputAnalyser = outputAnalyser;

    const source = inputCtx.createMediaStreamSource(stream);
    this.sourceNode = source;

    // Dedicated mic-only AnalyserNode (pre-mix) so background screen audio never triggers mic speaking ring
    const inputAnalyser = inputCtx.createAnalyser();
    inputAnalyser.fftSize = 256;
    inputAnalyser.smoothingTimeConstant = 0.65;
    source.connect(inputAnalyser);
    this.inputAnalyser = inputAnalyser;

    // Independent mic gain + mono summing bus so optional screen audio mixes cleanly before 16kHz PCM encoding
    const micGain = inputCtx.createGain();
    micGain.gain.value = this.isMuted ? 0 : 1;
    this.micGainNode = micGain;

    const mixBus = inputCtx.createGain();
    mixBus.gain.value = 1;
    mixBus.channelCount = 1;
    mixBus.channelCountMode = 'explicit';
    mixBus.channelInterpretation = 'speakers';
    this.mixBusGain = mixBus;

    source.connect(micGain);
    micGain.connect(mixBus);

    // Zero-gain sink so AudioWorklet / ScriptProcessor pulls audio without loopback echo
    const silentSink = inputCtx.createGain();
    silentSink.gain.value = 0;
    silentSink.connect(inputCtx.destination);
    this.silentSinkGain = silentSink;

    const handleCaptureSamples = (samples: Float32Array) => {
      if (
        !isAnyOutgoingAudioActive({
          isMicMuted: this.isMuted,
          hasScreenAudioTrack: Boolean(this.screenSourceNode),
          isScreenAudioMuted: this.isScreenAudioMuted,
          screenAudioVolume: this.screenAudioVolume,
        })
      ) {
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
            handleCaptureSamples(event.data);
          }
        };
        mixBus.connect(workletNode);
        workletNode.connect(silentSink);
        this.workletNode = workletNode;
      } catch {
        this.attachScriptProcessorFallback(
          inputCtx,
          mixBus,
          silentSink,
          handleCaptureSamples,
          workletBufferSize
        );
      }
    } else {
      this.attachScriptProcessorFallback(
        inputCtx,
        mixBus,
        silentSink,
        handleCaptureSamples,
        workletBufferSize
      );
    }

    this.startMeterLoop();
    return { micLabel };
  }

  private attachScriptProcessorFallback(
    ctx: AudioContext,
    source: AudioNode,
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
    source.connect(processor);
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
    source.connect(analyser);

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
    this.detachScreenAudio();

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
    if (this.micGainNode) {
      this.micGainNode.disconnect();
      this.micGainNode = null;
    }
    if (this.mixBusGain) {
      this.mixBusGain.disconnect();
      this.mixBusGain = null;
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
