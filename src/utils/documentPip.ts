export interface DocumentPictureInPictureRequestOptions {
  width?: number;
  height?: number;
  disallowReturnToOpener?: boolean;
}

export interface DocumentPictureInPictureApi {
  requestWindow: (options?: DocumentPictureInPictureRequestOptions) => Promise<Window>;
  window?: Window | null;
}

export interface WindowWithDocumentPip {
  documentPictureInPicture?: DocumentPictureInPictureApi | null;
}

export interface PipWindowOptions {
  width: number;
  height: number;
}

export interface PipWindowOptionsInput {
  hasMicHealthAlert?: boolean;
  isVisionDebugExpanded?: boolean;
  hasVisionPreview?: boolean;
  width?: number;
  height?: number;
}

export interface PipResizableWindowLike {
  closed?: boolean;
  innerWidth?: number;
  innerHeight?: number;
  outerWidth?: number;
  outerHeight?: number;
  resizeBy?: (deltaX: number, deltaY: number) => void;
  resizeTo?: (width: number, height: number) => void;
}

export interface PipCssRuleLike {
  cssText: string;
}

export interface PipStyleSheetLike {
  href?: string | null;
  cssRules?: ArrayLike<PipCssRuleLike>;
}

export interface PipSourceDocumentLike {
  styleSheets?: ArrayLike<PipStyleSheetLike> | null;
  documentElement?: { className?: string } | null;
  querySelectorAll?: (selector: string) => ArrayLike<unknown>;
}

export interface PipStyleElementLike {
  textContent: string | null;
}

export interface PipLinkElementLike {
  rel: string;
  href: string;
}

export interface PipTargetDocumentLike {
  head: { appendChild: (node: never) => unknown } | { appendChild: (node: unknown) => unknown } | null;
  documentElement?: {
    className: string;
    style: { colorScheme: string };
  } | null;
  body?: {
    className: string;
    style: {
      backgroundColor: string;
      color: string;
      margin: string;
      padding: string;
      overflow: string;
      colorScheme: string;
    };
  } | null;
  createElement(tagName: 'style'): PipStyleElementLike;
  createElement(tagName: 'link'): PipLinkElementLike;
}

export interface CopyStylesResult {
  copiedStyleBlocks: number;
  linkedStylesheets: number;
  crossOriginFallbacks: number;
}

export const DEFAULT_PIP_WIDTH = 340;
export const DEFAULT_PIP_HEIGHT = 176;
export const MIC_ALERT_PIP_HEIGHT = 220;
export const PIP_VISION_DEBUG_TELEMETRY_EXTRA_HEIGHT = 88;
export const PIP_VISION_DEBUG_PREVIEW_EXTRA_HEIGHT = 236;

const MIN_PIP_WIDTH = 280;
const MAX_PIP_WIDTH = 640;
const MIN_PIP_HEIGHT = 140;
const MAX_PIP_HEIGHT = 480;

export const PIP_BASE_BODY_CLASSES =
  'bg-[#141517] text-[#F2F3F5] antialiased overflow-hidden m-0 p-0 select-none';

const PIP_BASE_RESET_CSS = `
:root {
  color-scheme: dark;
}
html, body, #vesper-pip-root {
  margin: 0;
  padding: 0;
  width: 100%;
  height: 100%;
  background-color: #141517;
  color: #f2f3f5;
  overflow: hidden;
  font-family: "Plus Jakarta Sans", ui-sans-serif, system-ui, -apple-system, sans-serif;
  -webkit-font-smoothing: antialiased;
}
`.trim();

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.round(value)));
}

/**
 * Pure feature-detection helper for the Chromium Document Picture-in-Picture API.
 * Safely guards SSR, null/undefined windows, and partial implementations.
 */
export function isDocumentPipSupported(
  win?: WindowWithDocumentPip | null
): boolean {
  const target =
    win !== undefined
      ? win
      : typeof window !== 'undefined'
        ? (window as unknown as WindowWithDocumentPip)
        : null;

  if (!target || typeof target !== 'object') {
    return false;
  }

  const api = target.documentPictureInPicture;
  return Boolean(api && typeof api.requestWindow === 'function');
}

/**
 * Returns compact floating strip dimensions for `documentPictureInPicture.requestWindow`.
 * Expands cleanly when a hardware mic health alert or the Vision & Debug drawer is open
 * so content fits without clipping.
 */
export function buildPipWindowOptions(
  input?: PipWindowOptionsInput
): PipWindowOptions {
  let defaultHeight = input?.hasMicHealthAlert
    ? MIC_ALERT_PIP_HEIGHT
    : DEFAULT_PIP_HEIGHT;

  if (input?.isVisionDebugExpanded) {
    defaultHeight += input.hasVisionPreview
      ? PIP_VISION_DEBUG_PREVIEW_EXTRA_HEIGHT
      : PIP_VISION_DEBUG_TELEMETRY_EXTRA_HEIGHT;
  }

  const rawWidth = input?.width ?? DEFAULT_PIP_WIDTH;
  const rawHeight = input?.height ?? defaultHeight;

  return {
    width: clampInt(rawWidth, MIN_PIP_WIDTH, MAX_PIP_WIDTH),
    height: clampInt(rawHeight, MIN_PIP_HEIGHT, MAX_PIP_HEIGHT),
  };
}

/**
 * Smoothly adjusts an open Document PiP window height inside a user gesture or
 * state transition, preferring `resizeBy(0, deltaY)` to preserve user-chosen width
 * and OS window chrome, falling back to `resizeTo`, and swallowing browser clamp errors.
 */
export function resizePipWindowSafely(
  win: PipResizableWindowLike | null | undefined,
  target: PipWindowOptions
): boolean {
  if (!win || win.closed) {
    return false;
  }

  const hasValidInnerHeight =
    typeof win.innerHeight === 'number' &&
    Number.isFinite(win.innerHeight) &&
    win.innerHeight > 0;

  if (typeof win.resizeBy === 'function' && hasValidInnerHeight) {
    const deltaY = Math.round(target.height - (win.innerHeight as number));
    if (deltaY === 0) {
      return true;
    }
    try {
      win.resizeBy(0, deltaY);
      return true;
    } catch {
      // Fall through to resizeTo fallback
    }
  }

  if (typeof win.resizeTo === 'function') {
    try {
      const currentInnerW =
        typeof win.innerWidth === 'number' &&
        Number.isFinite(win.innerWidth) &&
        win.innerWidth > 0
          ? win.innerWidth
          : target.width;
      const currentInnerH = hasValidInnerHeight
        ? (win.innerHeight as number)
        : target.height;
      const chromeWidth = Math.max(0, (win.outerWidth || currentInnerW) - currentInnerW);
      const chromeHeight = Math.max(0, (win.outerHeight || currentInnerH) - currentInnerH);
      win.resizeTo(
        Math.round(currentInnerW + chromeWidth),
        Math.round(target.height + chromeHeight)
      );
      return true;
    } catch {
      return false;
    }
  }

  return false;
}

/**
 * Formats a concise, glanceable Document PiP window title, e.g. `Maya · Live — Vesper Voice`.
 */
export function formatPipWindowTitle(
  personaName?: string | null,
  callStatus?: string | null
): string {
  const cleanName = (personaName ?? '').trim() || 'Vesper';
  const normalizedStatus = (callStatus ?? '').trim().toLowerCase();

  let statusLabel: string;
  switch (normalizedStatus) {
    case 'connected':
    case 'listening':
    case 'live':
      statusLabel = 'Live';
      break;
    case 'speaking':
      statusLabel = 'Speaking';
      break;
    case 'connecting':
      statusLabel = 'Connecting';
      break;
    case 'loading_memory':
      statusLabel = 'Loading';
      break;
    case 'thinking':
      statusLabel = 'Thinking';
      break;
    case 'searching':
      statusLabel = 'Searching';
      break;
    case 'waiting_on_google':
    case 'waiting':
      statusLabel = 'Waiting';
      break;
    case 'reconnecting':
      statusLabel = 'Reconnecting';
      break;
    case 'rolling_over':
      statusLabel = 'Rolling Over';
      break;
    case 'idle':
    case 'standby':
    case '':
      statusLabel = 'Standby';
      break;
    default:
      statusLabel = normalizedStatus.charAt(0).toUpperCase() + normalizedStatus.slice(1);
      break;
  }

  return `${cleanName} · ${statusLabel} — Vesper Voice`;
}

/**
 * Formats elapsed call seconds as monospace `HH:MM:SS` for the floating mini strip.
 */
export function formatPipCallDuration(totalSeconds: number): string {
  const safe = Number.isFinite(totalSeconds) ? Math.max(0, Math.floor(totalSeconds)) : 0;
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  return [hours, minutes, seconds].map((part) => String(part).padStart(2, '0')).join(':');
}

function appendHeadNode(targetDoc: PipTargetDocumentLike, node: unknown): void {
  if (!targetDoc.head) return;
  (targetDoc.head.appendChild as (child: unknown) => unknown)(node);
}

/**
 * Copies Tailwind/Vite stylesheets and inline styles from the opener document into
 * the Document Picture-in-Picture window `<head>`, safely catching cross-origin
 * `cssRules` SecurityErrors and applying a matching dark surface (`#141517` / `#1E1F22`).
 */
export function copyStylesToPipDocument(
  sourceDoc: PipSourceDocumentLike | null | undefined,
  targetDoc: PipTargetDocumentLike | null | undefined
): CopyStylesResult {
  const result: CopyStylesResult = {
    copiedStyleBlocks: 0,
    linkedStylesheets: 0,
    crossOriginFallbacks: 0,
  };

  if (!targetDoc || !targetDoc.head) {
    return result;
  }

  // Apply dark color-scheme & base surface immediately so the PiP window never flashes white
  if (targetDoc.documentElement) {
    const sourceRootClass = (sourceDoc?.documentElement?.className ?? '').trim();
    const classSet = new Set(sourceRootClass ? sourceRootClass.split(/\s+/) : []);
    classSet.add('dark');
    targetDoc.documentElement.className = Array.from(classSet).join(' ');
    targetDoc.documentElement.style.colorScheme = 'dark';
  }

  if (targetDoc.body) {
    targetDoc.body.className = PIP_BASE_BODY_CLASSES;
    targetDoc.body.style.colorScheme = 'dark';
    targetDoc.body.style.backgroundColor = '#141517';
    targetDoc.body.style.color = '#f2f3f5';
    targetDoc.body.style.margin = '0';
    targetDoc.body.style.padding = '0';
    targetDoc.body.style.overflow = 'hidden';
  }

  const baseStyle = targetDoc.createElement('style');
  baseStyle.textContent = PIP_BASE_RESET_CSS;
  appendHeadNode(targetDoc, baseStyle);

  if (!sourceDoc) {
    return result;
  }

  const handledHrefs = new Set<string>();
  const styleSheets = sourceDoc.styleSheets ? Array.from(sourceDoc.styleSheets) : [];

  for (const sheet of styleSheets) {
    if (!sheet) continue;
    const sheetHref = typeof sheet.href === 'string' ? sheet.href.trim() : '';

    try {
      const rules = sheet.cssRules;
      if (rules && rules.length > 0) {
        const cssText = Array.from(rules)
          .map((rule) => rule?.cssText ?? '')
          .filter(Boolean)
          .join('\n');

        if (cssText) {
          const styleEl = targetDoc.createElement('style');
          styleEl.textContent = cssText;
          appendHeadNode(targetDoc, styleEl);
          result.copiedStyleBlocks += 1;
          if (sheetHref) {
            handledHrefs.add(sheetHref);
          }
          continue;
        }
      }

      if (sheetHref && !handledHrefs.has(sheetHref)) {
        const linkEl = targetDoc.createElement('link');
        linkEl.rel = 'stylesheet';
        linkEl.href = sheetHref;
        appendHeadNode(targetDoc, linkEl);
        handledHrefs.add(sheetHref);
        result.linkedStylesheets += 1;
      }
    } catch {
      // Cross-origin stylesheets (e.g. Google Fonts) throw SecurityError on .cssRules
      if (sheetHref && !handledHrefs.has(sheetHref)) {
        const linkEl = targetDoc.createElement('link');
        linkEl.rel = 'stylesheet';
        linkEl.href = sheetHref;
        appendHeadNode(targetDoc, linkEl);
        handledHrefs.add(sheetHref);
        result.linkedStylesheets += 1;
        result.crossOriginFallbacks += 1;
      }
    }
  }

  // Fallback scan for any <link rel="stylesheet"> tags not yet represented in styleSheets
  if (typeof sourceDoc.querySelectorAll === 'function') {
    const linkNodes = Array.from(sourceDoc.querySelectorAll('link[rel="stylesheet"]'));
    for (const node of linkNodes) {
      const href =
        node && typeof node === 'object' && 'href' in node && typeof node.href === 'string'
          ? node.href.trim()
          : '';
      if (!href || handledHrefs.has(href)) continue;
      const linkEl = targetDoc.createElement('link');
      linkEl.rel = 'stylesheet';
      linkEl.href = href;
      appendHeadNode(targetDoc, linkEl);
      handledHrefs.add(href);
      result.linkedStylesheets += 1;
    }
  }

  return result;
}
