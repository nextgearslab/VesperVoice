import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyVoiceFxPreset,
  areVoiceFxEqual,
  clampFreqForSampleRate,
  computeVoiceFxDspParams,
  computeVoiceFxMakeupDb,
  DEFAULT_VOICE_FX,
  detectMatchingVoiceFxPreset,
  formatVoiceFxSummaryBadge,
  isNeutralOffVoiceFx,
  resolveVoiceFx,
  sanitizeVoiceFx,
  serializePersonaVoiceFxPatch,
  toNullableVoiceFx,
  updateVoiceFxParams,
  VOICE_FX_MAKEUP_MAX_DB,
  VOICE_FX_MAKEUP_MIN_DB,
  VOICE_FX_MAX_ROOM_WET,
  VOICE_FX_PRESETS,
} from './voiceFx';

test('defaults and sanitization clamp out-of-range values and invalid enums', () => {
  assert.deepEqual(resolveVoiceFx(null), DEFAULT_VOICE_FX);
  assert.deepEqual(resolveVoiceFx(undefined), DEFAULT_VOICE_FX);
  assert.deepEqual(sanitizeVoiceFx('garbage'), DEFAULT_VOICE_FX);

  const clamped = sanitizeVoiceFx({
    enabled: true,
    preset: 'warm',
    warmth: 99,
    deHarsh: -25,
    presence: Number.NaN,
    room: 500,
    micCharacter: 'tube-amp',
  });
  assert.equal(clamped.enabled, true);
  assert.equal(clamped.warmth, 6);
  assert.equal(clamped.deHarsh, 0);
  assert.equal(clamped.presence, 0);
  assert.equal(clamped.room, 100);
  assert.equal(clamped.micCharacter, 'clean');
  assert.equal(clamped.preset, 'custom');

  const rounded = sanitizeVoiceFx({
    enabled: true,
    warmth: 2.34,
    deHarsh: 34.7,
    presence: 40.2,
    room: 18.1,
    micCharacter: 'clean',
  });
  assert.equal(rounded.warmth, 2.5);
  assert.equal(rounded.deHarsh, 35);
  assert.equal(rounded.presence, 40);
  assert.equal(rounded.room, 18);
  assert.equal(rounded.preset, 'warm');
});

test('preset matching, drift to custom, and snap-back work cleanly', () => {
  const warm = applyVoiceFxPreset('warm');
  assert.equal(warm.enabled, true);
  assert.equal(warm.preset, 'warm');

  const tweaked = updateVoiceFxParams(warm, { warmth: 4 });
  assert.equal(tweaked.preset, 'custom');
  assert.equal(tweaked.enabled, true);

  const snappedBack = updateVoiceFxParams(tweaked, { warmth: 2.5 });
  assert.equal(snappedBack.preset, 'warm');
  assert.equal(detectMatchingVoiceFxPreset(snappedBack), 'warm');

  // Dragging a slider from neutral Off auto-enables FX so the user hears it live
  const autoEnabled = updateVoiceFxParams(DEFAULT_VOICE_FX, { room: 20 });
  assert.equal(autoEnabled.enabled, true);
  assert.equal(autoEnabled.preset, 'custom');
});

test('A/B Bypass preserves dialed-in sliders and survives nullable persistence', () => {
  const warm = applyVoiceFxPreset('discord');
  const bypassed = updateVoiceFxParams(warm, { enabled: false });
  assert.equal(bypassed.enabled, false);
  assert.equal(bypassed.preset, 'discord');
  assert.equal(bypassed.presence, warm.presence);
  assert.equal(bypassed.micCharacter, 'broadcast');
  assert.equal(isNeutralOffVoiceFx(bypassed), false);

  const persisted = toNullableVoiceFx(bypassed);
  assert.ok(persisted !== null);
  assert.equal(persisted?.enabled, false);
  assert.equal(persisted?.preset, 'discord');
  assert.equal(formatVoiceFxSummaryBadge(persisted), 'Bypassed · Discord Mic');

  // Toggling Bypass back ON restores exact preset curve
  const reEnabled = updateVoiceFxParams(persisted!, { enabled: true });
  assert.deepEqual(reEnabled, warm);

  // Neutral Off collapses cleanly to null & explicit null patch
  assert.equal(isNeutralOffVoiceFx(DEFAULT_VOICE_FX), true);
  assert.equal(toNullableVoiceFx(DEFAULT_VOICE_FX), null);
  assert.deepEqual(serializePersonaVoiceFxPatch(DEFAULT_VOICE_FX), { voiceFx: null });
  assert.deepEqual(serializePersonaVoiceFxPatch(undefined), { voiceFx: null });
});

test('equality checks handle null, undefined, and config differences', () => {
  assert.equal(areVoiceFxEqual(null, undefined), true);
  assert.equal(areVoiceFxEqual(null, DEFAULT_VOICE_FX), true);
  assert.equal(areVoiceFxEqual(VOICE_FX_PRESETS.warm, applyVoiceFxPreset('warm')), true);
  assert.equal(
    areVoiceFxEqual(
      VOICE_FX_PRESETS.warm,
      updateVoiceFxParams(VOICE_FX_PRESETS.warm, { enabled: false })
    ),
    false
  );
  assert.equal(areVoiceFxEqual(VOICE_FX_PRESETS.warm, VOICE_FX_PRESETS.discord), false);
});

test('DSP math clamps 24kHz Nyquist frequencies, room wet cap, bypass, and makeup gain', () => {
  assert.ok(clampFreqForSampleRate(11500, 24000) <= 10800);
  assert.equal(clampFreqForSampleRate(11500, 48000), 11500);
  assert.equal(clampFreqForSampleRate(5, 24000), 20);

  const offDsp = computeVoiceFxDspParams(DEFAULT_VOICE_FX, 24000);
  assert.equal(offDsp.dryGain, 1);
  assert.equal(offDsp.wetGain, 0);
  assert.equal(offDsp.roomSendGain, 0);

  const bypassedWarm = computeVoiceFxDspParams(
    updateVoiceFxParams(VOICE_FX_PRESETS.intimate, { enabled: false }),
    24000
  );
  assert.equal(bypassedWarm.dryGain, 1);
  assert.equal(bypassedWarm.wetGain, 0);
  assert.equal(bypassedWarm.roomSendGain, 0);

  const extreme = computeVoiceFxDspParams(
    {
      enabled: true,
      preset: 'custom',
      warmth: 6,
      deHarsh: 100,
      presence: 100,
      room: 100,
      micCharacter: 'headset',
    },
    24000
  );
  assert.equal(extreme.dryGain, 0);
  assert.equal(extreme.wetGain, 1);
  assert.ok(extreme.roomSendGain <= VOICE_FX_MAX_ROOM_WET + 1e-9);
  assert.ok(extreme.charLpfHz <= 10800);
  assert.ok(extreme.airShelfHz <= 10800);
  assert.ok(extreme.makeupDb >= VOICE_FX_MAKEUP_MIN_DB);
  assert.ok(extreme.makeupDb <= VOICE_FX_MAKEUP_MAX_DB);

  // Warm preset should stay well within honest loudness-matched bounds
  const warmMakeup = computeVoiceFxMakeupDb(VOICE_FX_PRESETS.warm);
  assert.ok(Math.abs(warmMakeup) <= 2.5);
});
