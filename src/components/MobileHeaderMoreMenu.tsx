import {
  Activity,
  FileCode2,
  Settings,
  SlidersHorizontal,
  Zap,
} from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { computeAnchoredPopoverPosition } from '../utils/callContextStatus';
import type { PersonaMode } from '../utils/personaStorage';

export type MobileContextPillTone = 'default' | 'amber' | 'indigo' | 'emerald' | 'muted';

export interface MobileHeaderMoreMenuProps {
  isOpen: boolean;
  anchorEl: HTMLElement | null;
  personaName: string;
  isDuplexMode: boolean;
  isModeSwitchDisabled: boolean;
  contextTokLabel: string;
  contextDotClass: string | null;
  contextTone: MobileContextPillTone;
  hasUnreadAlert: boolean;
  hasCustomApiKey: boolean;
  onSelectMode: (mode: PersonaMode) => void;
  onOpenContext: () => void;
  onOpenCustomize: () => void;
  onOpenActivityLog: () => void;
  onOpenSettings: () => void;
  onClose: () => void;
}

const VIEWPORT_MARGIN_PX = 12;
const ANCHOR_GAP_PX = 8;

/**
 * Mobile-only (`< sm`) header More (`⋯`) popover menu.
 * Uses native top-layer `popover="manual"` with viewport clamping so it never clips
 * at 360px+ widths and closes cleanly on outside click, Escape, action select, or >= sm resize.
 */
export function MobileHeaderMoreMenu({
  isOpen,
  anchorEl,
  personaName,
  isDuplexMode,
  isModeSwitchDisabled,
  contextTokLabel,
  contextDotClass,
  contextTone,
  hasUnreadAlert,
  hasCustomApiKey,
  onSelectMode,
  onOpenContext,
  onOpenCustomize,
  onOpenActivityLog,
  onOpenSettings,
  onClose,
}: MobileHeaderMoreMenuProps) {
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const [coords, setCoords] = useState<{ top: number; left: number; maxHeight: number }>({
    top: 56,
    left: VIEWPORT_MARGIN_PX,
    maxHeight: 420,
  });

  const reposition = useCallback(() => {
    const popEl = popoverRef.current;
    if (!popEl || !anchorEl) return;

    const anchorRect = anchorEl.getBoundingClientRect();
    const popRect = popEl.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const width = popRect.width || Math.min(272, vw - VIEWPORT_MARGIN_PX * 2);
    const height = popRect.height || 260;

    const pos = computeAnchoredPopoverPosition({
      anchorRect: {
        top: anchorRect.top,
        bottom: anchorRect.bottom,
        left: anchorRect.left,
        right: anchorRect.right,
      },
      popoverWidth: width,
      popoverHeight: height,
      viewportWidth: vw,
      viewportHeight: vh,
      margin: VIEWPORT_MARGIN_PX,
      gap: ANCHOR_GAP_PX,
    });

    setCoords({ top: pos.top, left: pos.left, maxHeight: pos.maxHeight });
  }, [anchorEl]);

  useEffect(() => {
    const popEl = popoverRef.current;
    if (!popEl) return;

    const hasPopoverApi = typeof popEl.showPopover === 'function';
    if (isOpen) {
      if (hasPopoverApi) {
        try {
          if (!popEl.matches(':popover-open')) {
            popEl.showPopover();
          }
        } catch {
          // Safe fallback when top-layer API is unavailable
        }
      }
    } else if (hasPopoverApi) {
      try {
        if (popEl.matches(':popover-open')) {
          popEl.hidePopover();
        }
      } catch {
        // Ignore hide errors
      }
    }
  }, [isOpen]);

  useLayoutEffect(() => {
    if (!isOpen) return;
    reposition();
    const rafId = window.requestAnimationFrame(reposition);
    return () => window.cancelAnimationFrame(rafId);
  }, [isOpen, anchorEl, reposition]);

  useEffect(() => {
    if (!isOpen) return;

    const handleResize = () => {
      if (window.innerWidth >= 640) {
        onClose();
        return;
      }
      reposition();
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (popoverRef.current?.contains(target)) return;
      if (anchorEl?.contains(target)) return;
      if (
        target instanceof Element &&
        target.closest('[data-mobile-header-more-trigger="true"]')
      ) {
        return;
      }
      onClose();
    };

    window.addEventListener('resize', handleResize);
    window.addEventListener('keydown', handleKeyDown, true);
    document.addEventListener('pointerdown', handlePointerDown, true);

    return () => {
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('keydown', handleKeyDown, true);
      document.removeEventListener('pointerdown', handlePointerDown, true);
    };
  }, [isOpen, anchorEl, onClose, reposition]);

  const contextBadgeClass =
    contextTone === 'indigo'
      ? 'border-[#5865F2]/45 bg-[#1B1F36]/90 text-[#D8DCFF]'
      : contextTone === 'amber'
        ? 'border-[#F0B232]/40 bg-[#262014]/85 text-[#FCE4B3]'
        : contextTone === 'emerald'
          ? 'border-[#23A55A]/40 bg-[#14241B]/85 text-[#8CF5AE]'
          : contextTone === 'muted'
            ? 'border-hairline bg-canvas/70 text-[#80848E]'
            : 'border-hairline bg-white/[0.04] text-[#B5BAC1]';

  const popoverAttrs = { popover: 'manual' } as Record<string, string>;

  return (
    <div
      ref={popoverRef}
      {...popoverAttrs}
      role="menu"
      aria-label={`More options for ${personaName}`}
      data-testid="mobile-header-more-menu"
      style={{
        position: 'fixed',
        top: `${coords.top}px`,
        left: `${coords.left}px`,
        maxHeight: `${coords.maxHeight}px`,
        margin: 0,
      }}
      className={`z-50 w-[min(17rem,calc(100vw-24px))] flex-col overflow-y-auto overscroll-contain rounded-2xl border border-hairline bg-sidebar/98 p-1.5 text-[#F2F3F5] shadow-[0_18px_48px_rgba(0,0,0,0.68)] backdrop-blur-xl ${
        isOpen ? 'flex' : 'hidden'
      }`}
    >
      {/* Voice Engine Segmented Switch */}
      <div className="px-2 pt-1 pb-2">
        <div className="mb-1.5 flex items-center justify-between gap-2">
          <span className="text-[11px] font-semibold tracking-wide text-[#8B909A]">
            Voice Engine
          </span>
          {isModeSwitchDisabled && (
            <span className="text-[10px] font-medium text-[#6E737E]">In active call</span>
          )}
        </div>
        <div
          role="group"
          aria-label="Voice engine mode"
          data-testid="mobile-more-mode-switcher"
          className={`grid grid-cols-2 rounded-xl border border-hairline bg-canvas/85 p-0.5 text-xs font-medium ${
            isModeSwitchDisabled ? 'opacity-55' : ''
          }`}
        >
          <button
            type="button"
            disabled={isModeSwitchDisabled}
            aria-pressed={!isDuplexMode}
            data-testid="mobile-more-mode-live"
            onClick={() => {
              if (!isModeSwitchDisabled) {
                onSelectMode('live');
                onClose();
              }
            }}
            className={`inline-flex h-8 items-center justify-center rounded-lg px-2 transition-colors whitespace-nowrap disabled:cursor-not-allowed ${
              !isDuplexMode
                ? 'bg-elevated-2 text-white shadow-xs'
                : 'text-[#8B909A] hover:text-[#DBDEE1]'
            }`}
          >
            Live 1
          </button>
          <button
            type="button"
            disabled={isModeSwitchDisabled}
            aria-pressed={isDuplexMode}
            data-testid="mobile-more-mode-duplex"
            onClick={() => {
              if (!isModeSwitchDisabled) {
                onSelectMode('duplex');
                onClose();
              }
            }}
            className={`inline-flex h-8 items-center justify-center gap-1 rounded-lg px-2 transition-colors whitespace-nowrap disabled:cursor-not-allowed ${
              isDuplexMode
                ? 'bg-[#5865F2]/25 text-[#D8DCFF] shadow-xs'
                : 'text-[#8B909A] hover:text-[#DBDEE1]'
            }`}
          >
            <Zap
              className={`h-3 w-3 shrink-0 ${isDuplexMode ? 'text-[#9BA6FA]' : 'text-[#6E737E]'}`}
              aria-hidden="true"
            />
            <span>Duplex 1</span>
          </button>
        </div>
      </div>

      <div className="my-0.5 h-px bg-hairline" aria-hidden="true" />

      {/* Context (~Xt) */}
      <button
        type="button"
        role="menuitem"
        data-testid="mobile-more-context-item"
        onClick={() => {
          onClose();
          onOpenContext();
        }}
        className="flex min-h-[40px] w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left text-[13px] font-medium text-[#DBDEE1] transition-colors hover:bg-white/[0.07] hover:text-white focus-visible:outline-2 focus-visible:outline-[#5865F2]"
      >
        <span className="flex min-w-0 items-center gap-2.5">
          <FileCode2 className="h-4 w-4 shrink-0 text-[#8B909A]" aria-hidden="true" />
          <span className="truncate">Context</span>
        </span>
        <span
          className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 font-mono text-[11px] font-medium tabular-nums whitespace-nowrap ${contextBadgeClass}`}
        >
          {contextDotClass && (
            <span
              aria-hidden="true"
              className={`h-1.5 w-1.5 shrink-0 rounded-full ${contextDotClass}`}
            />
          )}
          <span>{contextTokLabel}</span>
        </span>
      </button>

      {/* Customize Persona */}
      <button
        type="button"
        role="menuitem"
        data-testid="mobile-more-customize-item"
        onClick={() => {
          onClose();
          onOpenCustomize();
        }}
        className="flex min-h-[40px] w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-[13px] font-medium text-[#DBDEE1] transition-colors hover:bg-white/[0.07] hover:text-white focus-visible:outline-2 focus-visible:outline-[#5865F2]"
      >
        <SlidersHorizontal className="h-4 w-4 shrink-0 text-[#8B909A]" aria-hidden="true" />
        <span className="truncate">Customize Persona</span>
      </button>

      {/* Live Activity Log */}
      <button
        type="button"
        role="menuitem"
        data-testid="mobile-more-activity-item"
        onClick={() => {
          onClose();
          onOpenActivityLog();
        }}
        className="flex min-h-[40px] w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left text-[13px] font-medium text-[#DBDEE1] transition-colors hover:bg-white/[0.07] hover:text-white focus-visible:outline-2 focus-visible:outline-[#5865F2]"
      >
        <span className="flex min-w-0 items-center gap-2.5">
          <Activity
            className={`h-4 w-4 shrink-0 ${hasUnreadAlert ? 'text-[#F0B232]' : 'text-[#8B909A]'}`}
            aria-hidden="true"
          />
          <span className="truncate">Live Activity Log</span>
        </span>
        {hasUnreadAlert && (
          <span
            aria-label="Unread activity alert"
            className="h-2 w-2 shrink-0 rounded-full bg-[#F0B232]"
          />
        )}
      </button>

      {/* Settings */}
      <button
        type="button"
        role="menuitem"
        data-testid="mobile-more-settings-item"
        onClick={() => {
          onClose();
          onOpenSettings();
        }}
        className="flex min-h-[40px] w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left text-[13px] font-medium text-[#DBDEE1] transition-colors hover:bg-white/[0.07] hover:text-white focus-visible:outline-2 focus-visible:outline-[#5865F2]"
      >
        <span className="flex min-w-0 items-center gap-2.5">
          <Settings className="h-4 w-4 shrink-0 text-[#8B909A]" aria-hidden="true" />
          <span className="truncate">Settings</span>
        </span>
        {hasCustomApiKey && (
          <span
            title="Custom API key active"
            aria-label="Custom API key active"
            className="h-2 w-2 shrink-0 rounded-full bg-[#57F287]"
          />
        )}
      </button>
    </div>
  );
}
