import {
  DEFAULT_VOICE_FX,
  computeVoiceFxDspParams,
  createAnalogPreampCurve,
  sanitizeVoiceFx,
  VOICE_FX_TIME_CONSTANT_SEC,
} from '../utils/voiceFx';
import type { VoiceFxConfig } from '../utils/voiceFx';

const cachedRoomIrBySampleRate = new Map<number, AudioBuffer>();

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state += 0x6d2b79f5;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Generates and caches a subtle stereo early-reflection small-room impulse response
 * (~0.26s, pre-delay gap, damped highs, deterministic RMS normalization).
 * Zero external audio files required.
 */
function getOrCreateRoomImpulseResponse(ctx: AudioContext): AudioBuffer {
  const sampleRate = Math.max(8000, Math.round(ctx.sampleRate || 24_000));
  const cached = cachedRoomIrBySampleRate.get(sampleRate);
  if (cached) return cached;

  const durationSec = 0.26;
  const length = Math.max(64, Math.round(sampleRate * durationSec));
  const buffer = ctx.createBuffer(2, length, sampleRate);
  const rand = mulberry32(0x56455350); // "VESP"

  // Short ~8ms pre-delay prevents metallic comb filtering right against the dry voice
  const preDelaySamples = Math.round(sampleRate * 0.008);

  const earlyReflectionMs: readonly [number, number][] = [
    [9.5, 0.52],
    [13.2, -0.44],
    [18.7, 0.36],
    [24.1, -0.31],
    [31.8, 0.27],
    [39.5, -0.22],
    [48.3, 0.19],
    [59.0, -0.15],
    [71.4, 0.12],
  ];

  let energySum = 0;
  for (let ch = 0; ch < 2; ch += 1) {
    const data = buffer.getChannelData(ch);

    // Decorrelated discrete early reflections (subtle desk/wall bounce)
    for (let i = 0; i < earlyReflectionMs.length; i += 1) {
      const [baseMs, amp] = earlyReflectionMs[i];
      const offsetMs = ch === 0 ? baseMs : baseMs + 1.8 + (i % 3) * 0.9;
      const idx = Math.round((offsetMs / 1000) * sampleRate);
      if (idx >= 0 && idx < length) {
        data[idx] += amp * (ch === 0 ? 1 : -0.92);
      }
    }

    // Damped diffuse tail (1-pole LPF softens highs over decay time)
    let lpState = 0;
    const tailLen = Math.max(1, length - preDelaySamples);
    for (let i = preDelaySamples; i < length; i += 1) {
      const t = (i - preDelaySamples) / tailLen;
      const env = Math.pow(1 - t, 3.2) * Math.exp(-t * 3.8);
      const noise = (rand() * 2 - 1) * env * 0.28;
      // Progressively darker damping toward the end of the tail
      const dampCoeff = 0.22 + (1 - t) * 0.26;
      lpState += dampCoeff * (noise - lpState);
      data[i] += lpState;
    }

    for (let i = 0; i < length; i += 1) {
      energySum += data[i] * data[i];
    }
  }

  // Normalize deterministically for ConvolverNode with `normalize = false`
  const rms = Math.sqrt(energySum / Math.max(1, length * 2));
  const targetRms = 0.085;
  if (rms > 1e-6) {
    const scale = targetRms / rms;
    for (let ch = 0; ch < 2; ch += 1) {
      const data = buffer.getChannelData(ch);
      for (let i = 0; i < length; i += 1) {
        data[i] *= scale;
      }
    }
  }

  cachedRoomIrBySampleRate.set(sampleRate, buffer);
  return buffer;
}

/**
 * Click-free AudioParam smoothing helper.
 * Prefers `cancelAndHoldAtTime(now)` (Chrome/Edge) so rapid slider drags continue smoothly
 * from the in-flight ramp instead of snapping back for one render quantum.
 */
function smoothSetParam(
  param: AudioParam,
  target: number,
  now: number,
  timeConstant = VOICE_FX_TIME_CONSTANT_SEC
): void {
  const holdFn = (param as AudioParam & { cancelAndHoldAtTime?: (t: number) => AudioParam })
    .cancelAndHoldAtTime;
  if (typeof holdFn === 'function') {
    try {
      holdFn.call(param, now);
    } catch {
      param.cancelScheduledValues(now);
    }
  } else {
    param.cancelScheduledValues(now);
  }
  param.setTargetAtTime(target, now, timeConstant);
}

/**
 * Always-connected, zero-latency Web Audio API voice mastering chain:
 * - True click-free dry/wet bypass crossfade (never disconnects/recreates nodes mid-word)
 * - Sub-rumble HPF, warmth low-shelf, 2x-oversampled analog preamp WaveShaper
 * - Decoupled 4.1kHz de-harsh peaking + 8.5kHz air shelf (Nyquist-clamped)
 * - Mic character curve (Clean / Broadcast / Headset)
 * - Soft-knee vocal DynamicsCompressor + loudness-matched makeup gain
 * - Subtle stereo early-reflection small-room parallel convolver
 */
export class VoiceFxChain {
  private ctx: AudioContext;
  readonly input: GainNode;
  readonly output: GainNode;

  private dryGain: GainNode;
  private wetGain: GainNode;
  private wetSum: GainNode;

  private subHpf: BiquadFilterNode;
  private warmthShelf: BiquadFilterNode;
  private analogPreamp: WaveShaperNode;
  private deHarshPeak: BiquadFilterNode;
  private airShelf: BiquadFilterNode;
  private charHpf: BiquadFilterNode;
  private charMid: BiquadFilterNode;
  private charLpf: BiquadFilterNode;
  private compressor: DynamicsCompressorNode;
  private makeupGain: GainNode;

  private roomSendGain: GainNode;
  private convolver: ConvolverNode;
  private roomDampLpf: BiquadFilterNode;

  private lastAnalogStep = -1;
  private disposed = false;

  constructor(ctx: AudioContext, initialFx: VoiceFxConfig = DEFAULT_VOICE_FX) {
    this.ctx = ctx;

    this.input = ctx.createGain();
    this.input.gain.value = 1;
    this.output = ctx.createGain();
    this.output.gain.value = 1;

    this.dryGain = ctx.createGain();
    this.wetGain = ctx.createGain();
    this.wetSum = ctx.createGain();
    this.wetSum.gain.value = 1;

    this.subHpf = ctx.createBiquadFilter();
    this.subHpf.type = 'highpass';
    this.subHpf.Q.value = 0.707;

    this.warmthShelf = ctx.createBiquadFilter();
    this.warmthShelf.type = 'lowshelf';

    this.analogPreamp = ctx.createWaveShaper();
    this.analogPreamp.oversample = '2x';

    this.deHarshPeak = ctx.createBiquadFilter();
    this.deHarshPeak.type = 'peaking';

    this.airShelf = ctx.createBiquadFilter();
    this.airShelf.type = 'highshelf';

    this.charHpf = ctx.createBiquadFilter();
    this.charHpf.type = 'highpass';
    this.charHpf.Q.value = 0.707;

    this.charMid = ctx.createBiquadFilter();
    this.charMid.type = 'peaking';

    this.charLpf = ctx.createBiquadFilter();
    this.charLpf.type = 'lowpass';
    this.charLpf.Q.value = 0.707;

    this.compressor = ctx.createDynamicsCompressor();
    this.makeupGain = ctx.createGain();

    this.roomSendGain = ctx.createGain();
    this.convolver = ctx.createConvolver();
    // Explicit false prevents browser auto-normalization jumps across sample rates.
    this.convolver.normalize = false;
    this.convolver.buffer = getOrCreateRoomImpulseResponse(ctx);
    this.roomDampLpf = ctx.createBiquadFilter();
    this.roomDampLpf.type = 'lowpass';
    this.roomDampLpf.Q.value = 0.707;

    // Dry path (100% pure uncolored PCM during A/B Bypass)
    this.input.connect(this.dryGain);
    this.dryGain.connect(this.output);

    // Wet vocal mastering chain
    this.input.connect(this.subHpf);
    this.subHpf.connect(this.warmthShelf);
    this.warmthShelf.connect(this.analogPreamp);
    this.analogPreamp.connect(this.deHarshPeak);
    this.deHarshPeak.connect(this.airShelf);
    this.airShelf.connect(this.charHpf);
    this.charHpf.connect(this.charMid);
    this.charMid.connect(this.charLpf);
    this.charLpf.connect(this.compressor);
    this.compressor.connect(this.makeupGain);

    // Direct wet bus + parallel damped early-reflection room bus
    this.makeupGain.connect(this.wetSum);
    this.makeupGain.connect(this.roomSendGain);
    this.roomSendGain.connect(this.convolver);
    this.convolver.connect(this.roomDampLpf);
    this.roomDampLpf.connect(this.wetSum);

    this.wetSum.connect(this.wetGain);
    this.wetGain.connect(this.output);

    this.applyImmediate(initialFx);
  }

  private applyImmediate(rawFx: VoiceFxConfig): void {
    const params = computeVoiceFxDspParams(sanitizeVoiceFx(rawFx), this.ctx.sampleRate);
    const now = this.ctx.currentTime;

    this.dryGain.gain.setValueAtTime(params.dryGain, now);
    this.wetGain.gain.setValueAtTime(params.wetGain, now);

    this.subHpf.frequency.setValueAtTime(params.subHpfHz, now);
    this.warmthShelf.frequency.setValueAtTime(params.warmthHz, now);
    this.warmthShelf.gain.setValueAtTime(params.warmthDb, now);

    this.analogPreamp.curve = createAnalogPreampCurve(params.analogStep);
    this.lastAnalogStep = params.analogStep;

    this.deHarshPeak.frequency.setValueAtTime(params.deHarshHz, now);
    this.deHarshPeak.Q.setValueAtTime(params.deHarshQ, now);
    this.deHarshPeak.gain.setValueAtTime(params.deHarshDb, now);

    this.airShelf.frequency.setValueAtTime(params.airShelfHz, now);
    this.airShelf.gain.setValueAtTime(params.airShelfDb, now);

    this.charHpf.frequency.setValueAtTime(params.charHpfHz, now);
    this.charMid.frequency.setValueAtTime(params.charMidHz, now);
    this.charMid.Q.setValueAtTime(params.charMidQ, now);
    this.charMid.gain.setValueAtTime(params.charMidDb, now);
    this.charLpf.frequency.setValueAtTime(params.charLpfHz, now);

    this.compressor.threshold.setValueAtTime(params.compThresholdDb, now);
    this.compressor.knee.setValueAtTime(params.compKneeDb, now);
    this.compressor.ratio.setValueAtTime(params.compRatio, now);
    this.compressor.attack.setValueAtTime(params.compAttackSec, now);
    this.compressor.release.setValueAtTime(params.compReleaseSec, now);

    this.makeupGain.gain.setValueAtTime(params.makeupGain, now);
    this.roomSendGain.gain.setValueAtTime(params.roomSendGain, now);
    this.roomDampLpf.frequency.setValueAtTime(params.roomDampLpfHz, now);
  }

  /**
   * Smoothly updates all DSP parameters using ~20ms exponential ramps with
   * `cancelAndHoldAtTime` fallback protection for click-free live dragging.
   */
  update(rawFx: VoiceFxConfig): void {
    if (this.disposed) return;
    const params = computeVoiceFxDspParams(sanitizeVoiceFx(rawFx), this.ctx.sampleRate);
    const now = this.ctx.currentTime;

    smoothSetParam(this.dryGain.gain, params.dryGain, now);
    smoothSetParam(this.wetGain.gain, params.wetGain, now);

    smoothSetParam(this.subHpf.frequency, params.subHpfHz, now);
    smoothSetParam(this.warmthShelf.frequency, params.warmthHz, now);
    smoothSetParam(this.warmthShelf.gain, params.warmthDb, now);

    if (params.analogStep !== this.lastAnalogStep) {
      this.analogPreamp.curve = createAnalogPreampCurve(params.analogStep);
      this.lastAnalogStep = params.analogStep;
    }

    smoothSetParam(this.deHarshPeak.frequency, params.deHarshHz, now);
    smoothSetParam(this.deHarshPeak.Q, params.deHarshQ, now);
    smoothSetParam(this.deHarshPeak.gain, params.deHarshDb, now);

    smoothSetParam(this.airShelf.frequency, params.airShelfHz, now);
    smoothSetParam(this.airShelf.gain, params.airShelfDb, now);

    smoothSetParam(this.charHpf.frequency, params.charHpfHz, now);
    smoothSetParam(this.charMid.frequency, params.charMidHz, now);
    smoothSetParam(this.charMid.Q, params.charMidQ, now);
    smoothSetParam(this.charMid.gain, params.charMidDb, now);
    smoothSetParam(this.charLpf.frequency, params.charLpfHz, now);

    smoothSetParam(this.compressor.threshold, params.compThresholdDb, now);
    smoothSetParam(this.compressor.knee, params.compKneeDb, now);
    smoothSetParam(this.compressor.ratio, params.compRatio, now);
    smoothSetParam(this.compressor.attack, params.compAttackSec, now);
    smoothSetParam(this.compressor.release, params.compReleaseSec, now);

    smoothSetParam(this.makeupGain.gain, params.makeupGain, now);
    smoothSetParam(this.roomSendGain.gain, params.roomSendGain, now);
    smoothSetParam(this.roomDampLpf.frequency, params.roomDampLpfHz, now);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const nodes: AudioNode[] = [
      this.input,
      this.dryGain,
      this.subHpf,
      this.warmthShelf,
      this.analogPreamp,
      this.deHarshPeak,
      this.airShelf,
      this.charHpf,
      this.charMid,
      this.charLpf,
      this.compressor,
      this.makeupGain,
      this.roomSendGain,
      this.convolver,
      this.roomDampLpf,
      this.wetSum,
      this.wetGain,
      this.output,
    ];
    for (const node of nodes) {
      try {
        node.disconnect();
      } catch {
        // Ignore already-disconnected nodes
      }
    }
  }
}
