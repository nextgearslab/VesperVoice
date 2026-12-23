import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { computePopoverTopPosition } from '../utils/voiceFx';
import type { VoiceFxConfig, VoiceFxCustomPreset } from '../utils/voiceFx';
import { VoiceFxControls } from './VoiceFxControls';

interface VoiceFxPopoverProps {
  isOpen: boolean;
  anchorEl: HTMLElement | null;
  personaName: string;
  value: VoiceFxConfig;
  customPresets?: readonly VoiceFxCustomPreset[];
  onSaveCustomPreset?: (name: string, fx: VoiceFxConfig) => void;
  onDeleteCustomPreset?: (presetId: string) => void;
  onApplyToAll?: (fx: VoiceFxConfig) => void;
  personaCount?: number;
  onChange: (next: VoiceFxConfig) => void;
  onClose: () => void;
}

const VIEWPORT_MARGIN_PX = 12;
const ANCHOR_GAP_PX = 10;

/**
 * Viewport-clamped native top-layer (`popover="manual"`) mid-call Voice FX popover.
 * Opens cleanly above the dock trigger button on both desktop and 360px mobile.
 */
export function VoiceFxPopover({
  isOpen,
  anchorEl,
  personaName,
  value,
  customPresets = [],
  onSaveCustomPreset,
  onDeleteCustomPreset,
  onApplyToAll,
  personaCount = 0,
  onChange,
  onClose,
}: VoiceFxPopoverProps) {
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const [coords, setCoords] = useState<{ top: number; left: number }>({
    top: VIEWPORT_MARGIN_PX,
    left: VIEWPORT_MARGIN_PX,
  });

  const reposition = useCallback(() => {
    const popEl = popoverRef.current;
    if (!popEl || !anchorEl) return;

    const anchorRect = anchorEl.getBoundingClientRect();
    const popRect = popEl.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const width = popRect.width || Math.min(324, vw - VIEWPORT_MARGIN_PX * 2);
    const height = popRect.height || 440;

    let left = anchorRect.right - width;
    left = Math.max(VIEWPORT_MARGIN_PX, Math.min(left, vw - width - VIEWPORT_MARGIN_PX));

    // Prefer opening above the bottom call dock; fall back below while clamping >= margin
    const top = computePopoverTopPosition({
      anchorTop: anchorRect.top,
      anchorBottom: anchorRect.bottom,
      popoverHeight: height,
      viewportHeight: vh,
      margin: VIEWPORT_MARGIN_PX,
      gap: ANCHOR_GAP_PX,
    });

    setCoords({ top, left: Math.round(left) });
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
  }, [isOpen, anchorEl, reposition, value.preset, customPresets.length]);

  // Re-clamp cleanly whenever inline Save Preset or Apply-to-All rows expand/collapse
  useEffect(() => {
    if (!isOpen) return;
    const popEl = popoverRef.current;
    if (!popEl || typeof ResizeObserver !== 'function') return;
    const observer = new ResizeObserver(() => reposition());
    observer.observe(popEl);
    return () => observer.disconnect();
  }, [isOpen, reposition]);

  useEffect(() => {
    if (!isOpen) return;

    const handleResize = () => reposition();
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
      // Ignore clicks on either desktop/mobile FX trigger button (handled by trigger onClick)
      if (
        target instanceof Element &&
        target.closest('[data-voice-fx-trigger="true"]')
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

  if (!isOpen) return null;

  return (
    <div
      ref={popoverRef}
      popover="manual"
      role="dialog"
      aria-label={`Voice FX settings for ${personaName}`}
      data-testid="voice-fx-popover"
      style={{
        position: 'fixed',
        top: `${coords.top}px`,
        left: `${coords.left}px`,
        margin: 0,
      }}
      className="z-50 w-[min(324px,calc(100vw-24px))] max-h-[calc(100dvh-24px)] overflow-y-auto rounded-2xl border border-[#2F323B] bg-[#181A1F]/98 p-3.5 text-[#F2F3F5] shadow-[0_18px_48px_rgba(0,0,0,0.55)] backdrop-blur-md"
    >
      <VoiceFxControls
        value={value}
        onChange={onChange}
        personaName={personaName}
        customPresets={customPresets}
        onSaveCustomPreset={onSaveCustomPreset}
        onDeleteCustomPreset={onDeleteCustomPreset}
        onApplyToAll={onApplyToAll}
        personaCount={personaCount}
        onLayoutChange={reposition}
        compact
        testIdPrefix="dock-voice-fx"
      />
      <p className="mt-2 border-t border-hairline pt-2 text-[10px] leading-snug text-[#80848E]">
        0ms client-side studio chain · auto-saves to {personaName} · Shift/Right-click dock icon to Bypass (F).
      </p>
    </div>
  );
}
