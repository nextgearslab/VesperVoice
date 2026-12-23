import assert from 'node:assert/strict';
import test from 'node:test';
import { AVATAR_COLOR_OPTIONS } from '../constants/personas.ts';
import {
  getReadablePersonaAccentColor,
  getReadableUserAccentColor,
} from './personaAvatar.ts';

function parseHexRgb(hex: string): [number, number, number] {
  assert.match(hex, /^#[0-9A-F]{6}$/);
  return [
    parseInt(hex.slice(1, 3), 16),
    parseInt(hex.slice(3, 5), 16),
    parseInt(hex.slice(5, 7), 16),
  ];
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = parseHexRgb(hex).map((channel) => {
    const c = channel / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(fgHex: string, bgHex: string): number {
  const l1 = relativeLuminance(fgHex);
  const l2 = relativeLuminance(bgHex);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

test('getReadablePersonaAccentColor produces high-contrast #RRGGBB for all 13 preset swatches', () => {
  assert.equal(AVATAR_COLOR_OPTIONS.length, 13);

  for (const option of AVATAR_COLOR_OPTIONS) {
    const readable = getReadablePersonaAccentColor(option.hex);
    assert.match(
      readable,
      /^#[0-9A-F]{6}$/,
      `${option.label} (${option.hex}) should normalize to #RRGGBB`
    );

    const contrastOnCanvas = contrastRatio(readable, '#0C0D10');
    const contrastOnSidebar = contrastRatio(readable, '#13151A');
    const contrastOnElevated = contrastRatio(readable, '#1A1D24');

    assert.ok(
      contrastOnCanvas >= 4.5,
      `${option.label} (${readable}) contrast on canvas too low: ${contrastOnCanvas.toFixed(2)}`
    );
    assert.ok(
      contrastOnSidebar >= 4.5,
      `${option.label} (${readable}) contrast on sidebar too low: ${contrastOnSidebar.toFixed(2)}`
    );
    assert.ok(
      contrastOnElevated >= 4.5,
      `${option.label} (${readable}) contrast on elevated too low: ${contrastOnElevated.toFixed(2)}`
    );
  }
});

test('getReadablePersonaAccentColor preserves distinct hue families for Rose, Blurple, and Emerald', () => {
  const [roseR, roseG, roseB] = parseHexRgb(getReadablePersonaAccentColor('#EC4899'));
  assert.ok(roseR > roseB && roseB > roseG, 'Rose should remain distinctly pink');

  const [blurpleR, blurpleG, blurpleB] = parseHexRgb(getReadablePersonaAccentColor('#5865F2'));
  assert.ok(blurpleB > blurpleR && blurpleB > blurpleG, 'Blurple should remain distinctly blue-indigo');

  const [emeraldR, emeraldG, emeraldB] = parseHexRgb(getReadablePersonaAccentColor('#23A55A'));
  assert.ok(emeraldG > emeraldR && emeraldG > emeraldB, 'Emerald should remain distinctly green');
});

test('getReadablePersonaAccentColor handles 3-digit hex and safely falls back on invalid/missing inputs', () => {
  const fallback = getReadablePersonaAccentColor('#5865F2');

  assert.equal(getReadablePersonaAccentColor(undefined), fallback);
  assert.equal(getReadablePersonaAccentColor(null), fallback);
  assert.equal(getReadablePersonaAccentColor(''), fallback);
  assert.equal(getReadablePersonaAccentColor('not-a-color'), fallback);
  assert.equal(getReadablePersonaAccentColor('#12345'), fallback);
  assert.equal(getReadablePersonaAccentColor('#xyz'), fallback);

  assert.equal(
    getReadablePersonaAccentColor('#f08'),
    getReadablePersonaAccentColor('#FF0088')
  );
  assert.equal(
    getReadablePersonaAccentColor('  #ec4899  '),
    getReadablePersonaAccentColor('#EC4899')
  );
});

test('getReadableUserAccentColor keeps true Red (#EF4444) crisp without white-washing and meets contrast for all swatches', () => {
  const readableRed = getReadableUserAccentColor('#EF4444');
  assert.equal(readableRed, getReadableUserAccentColor('  #ef4444  '));
  const [redR, redG, redB] = parseHexRgb(readableRed);
  assert.ok(redR >= 235 && redG <= 80 && redB <= 80, `Expected crisp red, got ${readableRed}`);

  for (const option of AVATAR_COLOR_OPTIONS) {
    const readable = getReadableUserAccentColor(option.hex);
    assert.match(readable, /^#[0-9A-F]{6}$/);
    assert.ok(contrastRatio(readable, '#0C0D10') >= 4.5, `${option.label} on canvas`);
    assert.ok(contrastRatio(readable, '#13151A') >= 4.5, `${option.label} on sidebar`);
    assert.ok(contrastRatio(readable, '#1A1D24') >= 4.5, `${option.label} on elevated`);
  }
});
