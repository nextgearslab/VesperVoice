import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildMessageImageApiUrl,
  decodeRasterImageDataUrl,
} from './imageDataUrl.ts';

test('decodeRasterImageDataUrl decodes valid raster MIME types with exact bytes', () => {
  const sampleBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const b64 = Buffer.from(sampleBytes).toString('base64');

  const png = decodeRasterImageDataUrl(`data:image/png;base64,${b64}`);
  assert.ok(png);
  assert.equal(png.mimeType, 'image/png');
  assert.deepEqual(Array.from(png.bytes), Array.from(sampleBytes));

  const jpeg = decodeRasterImageDataUrl(`  data:image/jpeg;base64,${b64}  `);
  assert.ok(jpeg);
  assert.equal(jpeg.mimeType, 'image/jpeg');

  const jpgNormalized = decodeRasterImageDataUrl(`data:image/jpg;base64,${b64}`);
  assert.ok(jpgNormalized);
  assert.equal(jpgNormalized.mimeType, 'image/jpeg');

  const webp = decodeRasterImageDataUrl(`data:image/webp;base64,${b64}`);
  assert.ok(webp);
  assert.equal(webp.mimeType, 'image/webp');

  const gif = decodeRasterImageDataUrl(`data:image/gif;base64,${b64}`);
  assert.ok(gif);
  assert.equal(gif.mimeType, 'image/gif');
});

test('decodeRasterImageDataUrl handles whitespace inside base64 payload', () => {
  const bytes = new Uint8Array([1, 2, 3, 4, 5, 6]);
  const b64 = Buffer.from(bytes).toString('base64');
  const spaced = `${b64.slice(0, 4)}\n ${b64.slice(4)}`;
  const parsed = decodeRasterImageDataUrl(`data:image/jpeg;base64,${spaced}`);
  assert.ok(parsed);
  assert.deepEqual(Array.from(parsed.bytes), Array.from(bytes));
});

test('decodeRasterImageDataUrl rejects SVG, non-image MIME types, malformed headers, and empty payloads', () => {
  const svgB64 = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>').toString('base64');
  assert.equal(decodeRasterImageDataUrl(`data:image/svg+xml;base64,${svgB64}`), null);
  assert.equal(decodeRasterImageDataUrl(`data:text/html;base64,${svgB64}`), null);
  assert.equal(decodeRasterImageDataUrl('data:image/png;utf8,hello'), null);
  assert.equal(decodeRasterImageDataUrl('data:image/png;base64,'), null);
  assert.equal(decodeRasterImageDataUrl('data:image/png;base64,   '), null);
  assert.equal(decodeRasterImageDataUrl('data:image/png;base64,a'), null);
  assert.equal(decodeRasterImageDataUrl('data:image/png;base64,abcde'), null);
  assert.equal(decodeRasterImageDataUrl('data:image/png;base64,A==B'), null);
  assert.equal(decodeRasterImageDataUrl('https://example.com/image.png'), null);
  assert.equal(decodeRasterImageDataUrl(''), null);
  assert.equal(decodeRasterImageDataUrl(null), null);
  assert.equal(decodeRasterImageDataUrl(undefined), null);
});

test('buildMessageImageApiUrl encodes message and optional persona IDs', () => {
  assert.equal(
    buildMessageImageApiUrl('msg-123'),
    '/api/messages/msg-123/image'
  );
  assert.equal(
    buildMessageImageApiUrl('msg 123/abc', 'persona/1?x=2'),
    '/api/messages/msg%20123%2Fabc/image?personaId=persona%2F1%3Fx%3D2'
  );
  assert.equal(
    buildMessageImageApiUrl('msg-123', '   '),
    '/api/messages/msg-123/image'
  );
});
