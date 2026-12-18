import { useCallback, useEffect, useRef, useState } from 'react';
import {
  buildPipWindowOptions,
  copyStylesToPipDocument,
  isDocumentPipSupported,
  type WindowWithDocumentPip,
} from '../utils/documentPip';

export { isDocumentPipSupported };

export interface OpenPipResult {
  ok: boolean;
  error?: string;
}

export interface TogglePipResult {
  ok: boolean;
  isOpen: boolean;
  error?: string;
}

export interface UseDocumentPipOptions {
  title?: string;
  isActive?: boolean;
  hasMicHealthAlert?: boolean;
  width?: number;
  height?: number;
}

export interface UseDocumentPipResult {
  isSupported: boolean;
  isOpen: boolean;
  pipContainer: HTMLElement | null;
  openPip: () => Promise<OpenPipResult>;
  closePip: () => void;
  togglePip: () => Promise<TogglePipResult>;
  focusMainWindow: () => void;
  focusPipWindow: () => void;
}

function formatPipOpenError(err: unknown): string {
  if (err instanceof Error && err.message.trim()) {
    const msg = err.message.trim();
    if (/user activation|gesture/i.test(msg)) {
      return 'Click Pop-Out directly to open the always-on-top mini strip.';
    }
    if (/blocked|denied|not allowed/i.test(msg)) {
      return 'Your browser blocked the pop-out window. Allow pop-ups for this site and try again.';
    }
    return msg;
  }
  return 'Could not open the always-on-top mini pop-out window.';
}

/**
 * Manages an always-on-top Document Picture-in-Picture window and exposes a DOM mount
 * container inside its `document.body` for React `createPortal`.
 *
 * All WebSockets, AudioEngine, and Vision timers remain 100% owned by the opener window,
 * so opening or closing the pop-out never interrupts an active call.
 */
export function useDocumentPip(options?: UseDocumentPipOptions): UseDocumentPipResult {
  const title = options?.title ?? 'Vesper Voice';
  const isActive = options?.isActive ?? true;
  const hasMicHealthAlert = Boolean(options?.hasMicHealthAlert);
  const customWidth = options?.width;
  const customHeight = options?.height;

  const isSupported = isDocumentPipSupported();
  const [pipContainer, setPipContainer] = useState<HTMLElement | null>(null);
  const pipWindowRef = useRef<Window | null>(null);

  const cleanupPipState = useCallback(() => {
    pipWindowRef.current = null;
    setPipContainer(null);
  }, []);

  const closePip = useCallback(() => {
    const win = pipWindowRef.current;
    pipWindowRef.current = null;
    setPipContainer(null);
    if (win && !win.closed) {
      try {
        win.close();
      } catch {
        // Ignore close errors if window was already dismissed by the OS/browser
      }
    }
  }, []);

  const focusPipWindow = useCallback(() => {
    const win = pipWindowRef.current;
    if (win && !win.closed) {
      try {
        win.focus();
      } catch {
        // Ignore focus errors
      }
    }
  }, []);

  const focusMainWindow = useCallback(() => {
    try {
      window.focus();
    } catch {
      // Ignore focus errors
    }
  }, []);

  const openPip = useCallback(async (): Promise<OpenPipResult> => {
    if (!isSupported) {
      return {
        ok: false,
        error: 'Document Picture-in-Picture is not supported in this browser.',
      };
    }

    const existing = pipWindowRef.current;
    if (existing && !existing.closed) {
      try {
        existing.focus();
      } catch {
        // Ignore focus errors
      }
      return { ok: true };
    }

    const api = (window as unknown as WindowWithDocumentPip).documentPictureInPicture;
    if (!api || typeof api.requestWindow !== 'function') {
      return {
        ok: false,
        error: 'Document Picture-in-Picture is unavailable.',
      };
    }

    let pipWindow: Window | null = null;
    try {
      const dims = buildPipWindowOptions({
        hasMicHealthAlert,
        width: customWidth,
        height: customHeight,
      });
      const openedWindow = await api.requestWindow(dims);
      pipWindow = openedWindow;
      pipWindowRef.current = openedWindow;
      openedWindow.document.title = title;

      copyStylesToPipDocument(document, openedWindow.document);

      const container = openedWindow.document.createElement('div');
      container.id = 'vesper-pip-root';
      container.style.width = '100%';
      container.style.height = '100%';
      openedWindow.document.body.appendChild(container);

      openedWindow.addEventListener(
        'pagehide',
        () => {
          // Only clear state if this window is still the tracked one (avoid clobbering a newer pop-out)
          if (pipWindowRef.current === openedWindow) {
            cleanupPipState();
          }
        },
        { once: true }
      );

      setPipContainer(container);
      return { ok: true };
    } catch (err) {
      if (pipWindow && !pipWindow.closed) {
        try {
          pipWindow.close();
        } catch {
          // Ignore close errors on a half-initialized pop-out
        }
      }
      cleanupPipState();
      return {
        ok: false,
        error: formatPipOpenError(err),
      };
    }
  }, [cleanupPipState, customHeight, customWidth, hasMicHealthAlert, isSupported, title]);

  const togglePip = useCallback(async (): Promise<TogglePipResult> => {
    if (pipWindowRef.current && !pipWindowRef.current.closed) {
      closePip();
      return { ok: true, isOpen: false };
    }
    const result = await openPip();
    return {
      ok: result.ok,
      isOpen: result.ok,
      error: result.error,
    };
  }, [closePip, openPip]);

  // Keep PiP window title live-synced as persona or call status changes
  useEffect(() => {
    const win = pipWindowRef.current;
    if (win && !win.closed && win.document) {
      win.document.title = title;
    }
  }, [pipContainer, title]);

  // Adjust pop-out height gently if micHealth banner appears/clears while already open
  useEffect(() => {
    const win = pipWindowRef.current;
    if (!win || win.closed) return;
    const target = buildPipWindowOptions({
      hasMicHealthAlert,
      width: customWidth,
      height: customHeight,
    });
    try {
      const chromeWidth = Math.max(0, (win.outerWidth || target.width) - (win.innerWidth || target.width));
      const chromeHeight = Math.max(0, (win.outerHeight || target.height) - (win.innerHeight || target.height));
      if (typeof win.resizeTo === 'function') {
        win.resizeTo(target.width + chromeWidth, target.height + chromeHeight);
      }
    } catch {
      // Ignore if browser disallows programmatic resize
    }
  }, [customHeight, customWidth, hasMicHealthAlert, pipContainer]);

  // Automatically close pop-out when the active call ends
  useEffect(() => {
    if (!isActive && pipWindowRef.current) {
      closePip();
    }
  }, [closePip, isActive]);

  // Cleanly close pop-out if the main opener window unloads or hook unmounts
  useEffect(() => {
    const handleBeforeUnload = () => {
      closePip();
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      closePip();
    };
  }, [closePip]);

  return {
    isSupported,
    isOpen: pipContainer !== null,
    pipContainer,
    openPip,
    closePip,
    togglePip,
    focusMainWindow,
    focusPipWindow,
  };
}
