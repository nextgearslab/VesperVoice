import { useCallback, useEffect, useRef, useState } from 'react';

interface DocumentPictureInPictureRequestOptions {
  width?: number;
  height?: number;
  disallowReturnToOpener?: boolean;
}

interface DocumentPictureInPictureApi {
  requestWindow: (options?: DocumentPictureInPictureRequestOptions) => Promise<Window>;
  window?: Window | null;
}

interface WindowWithDocumentPip {
  documentPictureInPicture?: DocumentPictureInPictureApi;
}

/**
 * Pure feature-detection helper for the Document Picture-in-Picture API.
 */
export function isDocumentPipSupported(
  targetWindow?: WindowWithDocumentPip | null
): boolean {
  const win =
    targetWindow !== undefined
      ? targetWindow
      : typeof window !== 'undefined'
        ? (window as unknown as WindowWithDocumentPip)
        : null;
  if (!win) return false;
  return (
    'documentPictureInPicture' in win &&
    Boolean(win.documentPictureInPicture) &&
    typeof win.documentPictureInPicture?.requestWindow === 'function'
  );
}

function copyStylesToPipWindow(sourceDoc: Document, pipDoc: Document): void {
  // Base dark surface guarantee so the mini overlay renders dark immediately
  const baseStyle = pipDoc.createElement('style');
  baseStyle.textContent = `
    html, body, #vesper-pip-root {
      margin: 0;
      padding: 0;
      width: 100%;
      height: 100%;
      background-color: #111214;
      color: #f2f3f5;
      overflow: hidden;
      font-family: "Plus Jakarta Sans", ui-sans-serif, system-ui, -apple-system, sans-serif;
      -webkit-font-smoothing: antialiased;
    }
  `;
  pipDoc.head.appendChild(baseStyle);

  for (const sheet of Array.from(sourceDoc.styleSheets)) {
    try {
      const cssRules = Array.from(sheet.cssRules)
        .map((rule) => rule.cssText)
        .join('\n');
      if (cssRules) {
        const styleEl = pipDoc.createElement('style');
        styleEl.textContent = cssRules;
        pipDoc.head.appendChild(styleEl);
      }
    } catch {
      // Cross-origin stylesheets (e.g. Google Fonts) cannot read cssRules; link them directly
      if (sheet.href) {
        const linkEl = pipDoc.createElement('link');
        linkEl.rel = 'stylesheet';
        linkEl.href = sheet.href;
        pipDoc.head.appendChild(linkEl);
      }
    }
  }
}

export interface UseDocumentPipResult {
  isSupported: boolean;
  isOpen: boolean;
  pipContainer: HTMLElement | null;
  openPip: () => Promise<boolean>;
  closePip: () => void;
  togglePip: () => Promise<void>;
  returnToTab: () => void;
}

/**
 * Manages an always-on-top Document Picture-in-Picture window and exposes a DOM mount
 * container for React createPortal so UI state stays live with zero sync lag.
 */
export function useDocumentPip(options?: {
  width?: number;
  height?: number;
  title?: string;
}): UseDocumentPipResult {
  const width = options?.width ?? 340;
  const height = options?.height ?? 210;
  const title = options?.title ?? 'Vesper Voice';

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
        // Ignore close errors
      }
    }
  }, []);

  const openPip = useCallback(async (): Promise<boolean> => {
    if (!isSupported) return false;
    const existing = pipWindowRef.current;
    if (existing && !existing.closed) {
      try {
        existing.focus();
      } catch {
        // Ignore focus errors
      }
      return true;
    }

    const api = (window as unknown as WindowWithDocumentPip).documentPictureInPicture;
    if (!api) return false;

    try {
      const pipWindow = await api.requestWindow({ width, height });
      pipWindowRef.current = pipWindow;
      pipWindow.document.title = title;
      pipWindow.document.documentElement.className = document.documentElement.className;
      pipWindow.document.body.style.backgroundColor = '#111214';
      pipWindow.document.body.style.margin = '0';

      copyStylesToPipWindow(document, pipWindow.document);

      const container = pipWindow.document.createElement('div');
      container.id = 'vesper-pip-root';
      container.style.width = '100%';
      container.style.height = '100%';
      pipWindow.document.body.appendChild(container);

      pipWindow.addEventListener(
        'pagehide',
        () => {
          cleanupPipState();
        },
        { once: true }
      );

      setPipContainer(container);
      return true;
    } catch {
      cleanupPipState();
      return false;
    }
  }, [cleanupPipState, height, isSupported, title, width]);

  const togglePip = useCallback(async () => {
    if (pipWindowRef.current && !pipWindowRef.current.closed) {
      closePip();
    } else {
      await openPip();
    }
  }, [closePip, openPip]);

  const returnToTab = useCallback(() => {
    try {
      window.focus();
    } catch {
      // Ignore focus errors
    }
    closePip();
  }, [closePip]);

  useEffect(() => {
    return () => {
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
    returnToTab,
  };
}
