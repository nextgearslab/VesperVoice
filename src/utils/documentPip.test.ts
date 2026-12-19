import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPipWindowOptions,
  copyStylesToPipDocument,
  DEFAULT_PIP_HEIGHT,
  DEFAULT_PIP_WIDTH,
  formatPipCallDuration,
  formatPipWindowTitle,
  isDocumentPipSupported,
  MIC_ALERT_PIP_HEIGHT,
  PIP_BASE_BODY_CLASSES,
  PIP_VISION_DEBUG_PREVIEW_EXTRA_HEIGHT,
  PIP_VISION_DEBUG_TELEMETRY_EXTRA_HEIGHT,
  resizePipWindowSafely,
  type PipResizableWindowLike,
  type PipSourceDocumentLike,
  type PipTargetDocumentLike,
} from './documentPip';

interface MockHeadElement {
  tagName: 'style' | 'link';
  textContent: string | null;
  rel: string;
  href: string;
}

function createMockTargetDoc(): {
  doc: PipTargetDocumentLike;
  headChildren: MockHeadElement[];
} {
  const headChildren: MockHeadElement[] = [];
  const doc: PipTargetDocumentLike = {
    head: {
      appendChild(node: unknown) {
        headChildren.push(node as MockHeadElement);
        return node;
      },
    },
    documentElement: {
      className: '',
      style: { colorScheme: '' },
    },
    body: {
      className: '',
      style: {
        backgroundColor: '',
        color: '',
        margin: '',
        padding: '',
        overflow: '',
        colorScheme: '',
      },
    },
    createElement(tagName: 'style' | 'link'): any {
      return {
        tagName,
        textContent: null,
        rel: '',
        href: '',
      };
    },
  };

  return { doc, headChildren };
}

test('isDocumentPipSupported safely detects Chromium Document Picture-in-Picture API', () => {
  assert.equal(isDocumentPipSupported(null), false);
  assert.equal(isDocumentPipSupported({}), false);
  assert.equal(isDocumentPipSupported({ documentPictureInPicture: null }), false);
  assert.equal(
    isDocumentPipSupported({
      documentPictureInPicture: {} as unknown as { requestWindow: () => Promise<Window> },
    }),
    false
  );
  assert.equal(
    isDocumentPipSupported({
      documentPictureInPicture: {
        requestWindow: async () => ({}) as Window,
      },
    }),
    true
  );
});

test('buildPipWindowOptions returns compact dimensions, expands for mic alerts, and clamps overrides', () => {
  assert.deepEqual(buildPipWindowOptions(), {
    width: DEFAULT_PIP_WIDTH,
    height: DEFAULT_PIP_HEIGHT,
  });

  assert.deepEqual(buildPipWindowOptions({ hasMicHealthAlert: true }), {
    width: DEFAULT_PIP_WIDTH,
    height: MIC_ALERT_PIP_HEIGHT,
  });

  // Clamps out-of-range overrides cleanly
  assert.deepEqual(buildPipWindowOptions({ width: 100, height: 999 }), {
    width: 280,
    height: 480,
  });

  assert.deepEqual(buildPipWindowOptions({ width: 380.4, height: 190.6 }), {
    width: 380,
    height: 191,
  });

  // Vision & Debug expanded heights (telemetry-only vs with active AI Frame preview + mic alert)
  assert.deepEqual(
    buildPipWindowOptions({ isVisionDebugExpanded: true, hasVisionPreview: false }),
    {
      width: DEFAULT_PIP_WIDTH,
      height: DEFAULT_PIP_HEIGHT + PIP_VISION_DEBUG_TELEMETRY_EXTRA_HEIGHT,
    }
  );

  assert.deepEqual(
    buildPipWindowOptions({ isVisionDebugExpanded: true, hasVisionPreview: true }),
    {
      width: DEFAULT_PIP_WIDTH,
      height: DEFAULT_PIP_HEIGHT + PIP_VISION_DEBUG_PREVIEW_EXTRA_HEIGHT,
    }
  );

  assert.deepEqual(
    buildPipWindowOptions({
      hasMicHealthAlert: true,
      isVisionDebugExpanded: true,
      hasVisionPreview: true,
    }),
    {
      width: DEFAULT_PIP_WIDTH,
      height: MIC_ALERT_PIP_HEIGHT + PIP_VISION_DEBUG_PREVIEW_EXTRA_HEIGHT,
    }
  );
});

test('resizePipWindowSafely prefers resizeBy, falls back to resizeTo, and swallows errors', () => {
  assert.equal(resizePipWindowSafely(null, { width: 340, height: 264 }), false);
  assert.equal(resizePipWindowSafely({ closed: true }, { width: 340, height: 264 }), false);

  const calls: Array<{ method: string; a: number; b: number }> = [];
  const byWin: PipResizableWindowLike = {
    closed: false,
    innerWidth: 340,
    innerHeight: 176,
    resizeBy(dx, dy) {
      calls.push({ method: 'resizeBy', a: dx, b: dy });
    },
    resizeTo(w, h) {
      calls.push({ method: 'resizeTo', a: w, b: h });
    },
  };
  assert.equal(resizePipWindowSafely(byWin, { width: 340, height: 412 }), true);
  assert.deepEqual(calls, [{ method: 'resizeBy', a: 0, b: 236 }]);

  // Shrink back to compact
  calls.length = 0;
  byWin.innerHeight = 412;
  assert.equal(resizePipWindowSafely(byWin, { width: 340, height: 176 }), true);
  assert.deepEqual(calls, [{ method: 'resizeBy', a: 0, b: -236 }]);

  // Fallback to resizeTo when resizeBy throws (preserving current user innerWidth + chrome)
  calls.length = 0;
  const fallbackWin: PipResizableWindowLike = {
    closed: false,
    innerWidth: 380,
    innerHeight: 176,
    outerWidth: 396,
    outerHeight: 214,
    resizeBy() {
      throw new Error('Blocked');
    },
    resizeTo(w, h) {
      calls.push({ method: 'resizeTo', a: w, b: h });
    },
  };
  assert.equal(resizePipWindowSafely(fallbackWin, { width: 340, height: 264 }), true);
  assert.deepEqual(calls, [{ method: 'resizeTo', a: 396, b: 302 }]);

  // Returns false cleanly when both fail
  const blockedWin: PipResizableWindowLike = {
    closed: false,
    innerHeight: 176,
    resizeBy() {
      throw new Error('Blocked');
    },
    resizeTo() {
      throw new Error('Blocked');
    },
  };
  assert.equal(resizePipWindowSafely(blockedWin, { width: 340, height: 264 }), false);
});

test('formatPipWindowTitle formats persona name and live call status cleanly', () => {
  assert.equal(formatPipWindowTitle('Maya', 'connected'), 'Maya · Live — Vesper Voice');
  assert.equal(formatPipWindowTitle('Maya', 'listening'), 'Maya · Live — Vesper Voice');
  assert.equal(formatPipWindowTitle('Maya', 'speaking'), 'Maya · Speaking — Vesper Voice');
  assert.equal(formatPipWindowTitle('Maya', 'waiting_on_google'), 'Maya · Waiting — Vesper Voice');
  assert.equal(formatPipWindowTitle('Maya', 'reconnecting'), 'Maya · Reconnecting — Vesper Voice');
  assert.equal(formatPipWindowTitle('Maya', 'rolling_over'), 'Maya · Rolling Over — Vesper Voice');
  assert.equal(formatPipWindowTitle('Maya', 'loading_memory'), 'Maya · Loading — Vesper Voice');
  assert.equal(formatPipWindowTitle('  ', 'idle'), 'Vesper · Standby — Vesper Voice');
});

test('formatPipCallDuration formats elapsed seconds as HH:MM:SS', () => {
  assert.equal(formatPipCallDuration(0), '00:00:00');
  assert.equal(formatPipCallDuration(-10), '00:00:00');
  assert.equal(formatPipCallDuration(42), '00:00:42');
  assert.equal(formatPipCallDuration(605), '00:10:05');
  assert.equal(formatPipCallDuration(3661), '01:01:01');
});

test('copyStylesToPipDocument clones inline rules, falls back on cross-origin SecurityError, and applies dark theme', () => {
  const { doc: targetDoc, headChildren } = createMockTargetDoc();

  const crossOriginSheet = {
    href: 'https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans',
    get cssRules(): ArrayLike<{ cssText: string }> {
      throw new DOMException(
        'Cannot access rules on cross-origin stylesheet',
        'SecurityError'
      );
    },
  };

  const localViteSheet = {
    href: 'https://vesper.nextgearslab.com/assets/index-abc123.css',
    cssRules: [
      { cssText: '.bg-canvas { background-color: #0C0D10; }' },
      { cssText: '.text-white { color: #fff; }' },
    ],
  };

  const inlineDevSheet = {
    href: null,
    cssRules: [{ cssText: '.vesper-pill { border-radius: 9999px; }' }],
  };

  const sourceDoc: PipSourceDocumentLike = {
    documentElement: { className: 'dark custom-root' },
    styleSheets: [localViteSheet, crossOriginSheet, inlineDevSheet],
    querySelectorAll(selector: string) {
      if (selector === 'link[rel="stylesheet"]') {
        return [
          // Duplicate of localViteSheet (already copied via cssRules) -> must NOT duplicate
          { href: 'https://vesper.nextgearslab.com/assets/index-abc123.css' },
          // Duplicate of crossOriginSheet (already linked on SecurityError fallback) -> must NOT duplicate
          { href: 'https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans' },
          // Pending/unloaded extra stylesheet -> should be linked once
          { href: 'https://vesper.nextgearslab.com/assets/extra.css' },
        ];
      }
      return [];
    },
  };

  const summary = copyStylesToPipDocument(sourceDoc, targetDoc);

  assert.equal(summary.copiedStyleBlocks, 2);
  assert.equal(summary.crossOriginFallbacks, 1);
  assert.equal(summary.linkedStylesheets, 2);

  // Base dark color-scheme & classes applied
  assert.equal(targetDoc.documentElement?.style.colorScheme, 'dark');
  assert.ok(targetDoc.documentElement?.className.includes('dark'));
  assert.ok(targetDoc.documentElement?.className.includes('custom-root'));
  assert.equal(targetDoc.body?.className, PIP_BASE_BODY_CLASSES);
  assert.equal(targetDoc.body?.style.colorScheme, 'dark');
  assert.equal(targetDoc.body?.style.backgroundColor, '#141517');

  // Head contains: base reset <style> + 2 copied <style> blocks + 2 deduplicated <link> stylesheets
  const styleNodes = headChildren.filter((el) => el.tagName === 'style');
  const linkNodes = headChildren.filter((el) => el.tagName === 'link');

  assert.equal(styleNodes.length, 3);
  assert.ok(styleNodes[0].textContent?.includes('color-scheme: dark'));
  assert.ok(styleNodes[0].textContent?.includes('#141517'));
  assert.ok(styleNodes[1].textContent?.includes('.bg-canvas'));
  assert.ok(styleNodes[2].textContent?.includes('.vesper-pill'));

  assert.equal(linkNodes.length, 2);
  assert.deepEqual(
    linkNodes.map((l) => ({ rel: l.rel, href: l.href })),
    [
      {
        rel: 'stylesheet',
        href: 'https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans',
      },
      {
        rel: 'stylesheet',
        href: 'https://vesper.nextgearslab.com/assets/extra.css',
      },
    ]
  );
});

test('copyStylesToPipDocument handles null source/target gracefully without throwing', () => {
  const { doc: targetDoc, headChildren } = createMockTargetDoc();
  const resWithNullSource = copyStylesToPipDocument(null, targetDoc);
  assert.equal(resWithNullSource.copiedStyleBlocks, 0);
  assert.equal(resWithNullSource.linkedStylesheets, 0);
  assert.equal(headChildren.length, 1); // Base reset style only

  const resWithNullTarget = copyStylesToPipDocument({}, null);
  assert.deepEqual(resWithNullTarget, {
    copiedStyleBlocks: 0,
    linkedStylesheets: 0,
    crossOriginFallbacks: 0,
  });
});
