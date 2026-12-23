import test from 'node:test';
import assert from 'node:assert/strict';
import { buildLiveConnectConfig } from '../server/liveConfig';
import {
  appendCaptionDelta,
  appendUserImageCaption,
  appendUserTextCaption,
  deleteCaptionById,
  markLatestModelCaptionGrounded,
} from './captions';
import {
  computeScaledDimensions,
  MAX_VISION_DIMENSION,
  VISION_JPEG_QUALITY,
  WATCH_SCREEN_INTERVAL_MS,
} from './imageFrame';
import { loadVoiceSettings, saveVoiceSettings } from './settingsStorage';
import type { StorageLike } from './settingsStorage';
import {
  detectTokenCompressionDrop,
  formatCompactTokenCount,
  formatTokenTelemetryLabel,
} from './telemetry';

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
  };
}

test('buildLiveConnectConfig defaults Google Search tool to OFF and enables it when toggled ON', () => {
  const defaultOff = buildLiveConnectConfig({});
  assert.equal(defaultOff.config.tools, undefined);

  const explicitOn = buildLiveConnectConfig({ googleSearchEnabled: true });
  assert.deepEqual(explicitOn.config.tools, [{ googleSearch: {} }]);

  const explicitOff = buildLiveConnectConfig({ googleSearchEnabled: false });
  assert.equal(explicitOff.config.tools, undefined);
});

test('telemetry helpers format token pills compactly and detect sliding-window compression drops', () => {
  assert.equal(formatCompactTokenCount(840), '840');
  assert.equal(formatCompactTokenCount(9200), '9.2k');
  assert.equal(formatCompactTokenCount(14000), '14k');

  assert.equal(formatTokenTelemetryLabel(9200), '~9.2k / 14k');
  assert.equal(formatTokenTelemetryLabel(null), null);
  assert.equal(formatTokenTelemetryLabel(0), null);

  // Drop from 14200 -> 8100 triggers Compressed flash
  assert.equal(detectTokenCompressionDrop(14200, 8100), true);
  // Growth or tiny fluctuation does not falsely trigger Compressed
  assert.equal(detectTokenCompressionDrop(9000, 9600), false);
  assert.equal(detectTokenCompressionDrop(1500, 1200), false);
  assert.equal(detectTokenCompressionDrop(null, 8000), false);
});

test('computeScaledDimensions caps longest edge at 768px without upscaling small frames', () => {
  assert.equal(MAX_VISION_DIMENSION, 768);
  assert.equal(VISION_JPEG_QUALITY, 0.75);
  assert.equal(WATCH_SCREEN_INTERVAL_MS, 8000);

  // Landscape 1920x1080 -> 768x432
  assert.deepEqual(computeScaledDimensions(1920, 1080), { width: 768, height: 432 });
  // Portrait 1080x1920 -> 432x768
  assert.deepEqual(computeScaledDimensions(1080, 1920), { width: 432, height: 768 });
  // Already smaller than 768 -> untouched
  assert.deepEqual(computeScaledDimensions(640, 480), { width: 640, height: 480 });
});

test('captions helpers support text messages, image thumbnails, and web-search grounding flag', () => {
  let entries = appendUserTextCaption([], 'Check latest NBA score', 1000);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].text, 'Check latest NBA score');
  assert.equal(entries[0].isFinal, true);

  entries = appendCaptionDelta(entries, 'model', 'Looks like Boston is up by 6.', true, 1001);
  entries = markLatestModelCaptionGrounded(entries);
  assert.equal(entries[1].grounded, true);

  entries = appendUserImageCaption(entries, 'data:image/jpeg;base64,/9j/4AAQ', 'Snapped screen', 1002);
  assert.equal(entries.length, 3);
  assert.equal(entries[2].imageThumbnail, 'data:image/jpeg;base64,/9j/4AAQ');
  assert.equal(entries[2].text, 'Snapped screen');

  // Single-caption hover delete removes only the targeted line
  const afterDelete = deleteCaptionById(entries, entries[0].id);
  assert.equal(afterDelete.length, 2);
  assert.equal(afterDelete[0].text, 'Looks like Boston is up by 6.');
  assert.equal(deleteCaptionById(afterDelete, 'nonexistent-id'), afterDelete);
});

test('settingsStorage defaults Google Search to OFF, liveModel to gemini-live-1, and persists toggles and clamped AI volume', () => {
  const storage = createMemoryStorage();
  const initial = loadVoiceSettings(storage);
  assert.equal(initial.liveModel, 'gemini-live-1');
  assert.equal(initial.googleSearchEnabled, false);
  assert.equal(initial.pushToTalkEnabled, false);
  assert.equal(initial.callChimesEnabled, true);
  assert.equal(initial.aiVolume, 1);

  saveVoiceSettings(
    {
      customApiKey: '',
      systemInstruction: 'Prompt',
      liveModel: 'gemini-4-live',
      googleSearchEnabled: true,
      pushToTalkEnabled: true,
      callChimesEnabled: false,
      aiVolume: 0.65,
    },
    storage
  );

  const reloaded = loadVoiceSettings(storage);
  assert.equal(reloaded.liveModel, 'gemini-4-live');
  assert.equal(reloaded.googleSearchEnabled, true);
  assert.equal(reloaded.pushToTalkEnabled, true);
  assert.equal(reloaded.callChimesEnabled, false);
  assert.equal(reloaded.aiVolume, 0.65);

  // Partial update preserves existing toggles and liveModel
  saveVoiceSettings(
    {
      customApiKey: 'AIza-test',
      systemInstruction: 'Prompt',
    },
    storage
  );
  const afterPartial = loadVoiceSettings(storage);
  assert.equal(afterPartial.customApiKey, 'AIza-test');
  assert.equal(afterPartial.liveModel, 'gemini-4-live');
  assert.equal(afterPartial.googleSearchEnabled, true);
  assert.equal(afterPartial.pushToTalkEnabled, true);
  assert.equal(afterPartial.aiVolume, 0.65);

  // Soft AI volume headroom persists up to 1.5 (150%) and clamps cleanly outside [0, 1.5]
  saveVoiceSettings(
    {
      customApiKey: 'AIza-test',
      systemInstruction: 'Prompt',
      aiVolume: 1.35,
    },
    storage
  );
  assert.equal(loadVoiceSettings(storage).aiVolume, 1.35);

  saveVoiceSettings(
    {
      customApiKey: 'AIza-test',
      systemInstruction: 'Prompt',
      aiVolume: 2.4,
    },
    storage
  );
  assert.equal(loadVoiceSettings(storage).aiVolume, 1.5);

  saveVoiceSettings(
    {
      customApiKey: 'AIza-test',
      systemInstruction: 'Prompt',
      aiVolume: -0.25,
    },
    storage
  );
  assert.equal(loadVoiceSettings(storage).aiVolume, 0);
});
