/**
 * Minimal, gentle Web Audio API synthesized chimes for call lifecycle & mute events.
 * Zero external audio files; gracefully no-ops when Web Audio is unavailable.
 */

interface ToneStep {
  frequency: number;
  startOffsetSec: number;
  durationSec: number;
  peakGain: number;
}

function playSynthSequence(steps: ToneStep[]): void {
  if (typeof window === 'undefined') return;
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return;

  try {
    const ctx = new AudioCtx();
    if (ctx.state === 'suspended') {
      void ctx.resume();
    }
    const base = ctx.currentTime + 0.01;
    let maxEnd = base;

    for (const step of steps) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const start = base + step.startOffsetSec;
      const end = start + step.durationSec;
      maxEnd = Math.max(maxEnd, end);

      osc.type = 'sine';
      osc.frequency.setValueAtTime(step.frequency, start);

      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.linearRampToValueAtTime(step.peakGain, start + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, end);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(end + 0.015);
    }

    const closeDelayMs = Math.ceil((maxEnd - base + 0.08) * 1000);
    window.setTimeout(() => {
      void ctx.close().catch(() => {});
    }, closeDelayMs);
  } catch {
    // Ignore audio context autoplay/environment errors
  }
}

export function playCallJoinedChime(): void {
  playSynthSequence([
    { frequency: 523.25, startOffsetSec: 0, durationSec: 0.11, peakGain: 0.08 }, // C5
    { frequency: 659.25, startOffsetSec: 0.08, durationSec: 0.14, peakGain: 0.09 }, // E5
  ]);
}

export function playCallEndedChime(): void {
  playSynthSequence([
    { frequency: 587.33, startOffsetSec: 0, durationSec: 0.1, peakGain: 0.075 }, // D5
    { frequency: 440.0, startOffsetSec: 0.08, durationSec: 0.14, peakGain: 0.075 }, // A4
  ]);
}

export function playMuteChime(muted: boolean): void {
  playSynthSequence([
    {
      frequency: muted ? 349.23 : 493.88, // F4 (mute) vs B4 (unmute)
      startOffsetSec: 0,
      durationSec: 0.085,
      peakGain: 0.065,
    },
  ]);
}
