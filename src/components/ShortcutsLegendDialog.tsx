import { Keyboard, X } from 'lucide-react';
import { useCallback, useEffect, useId, useRef } from 'react';

interface ShortcutsLegendDialogProps {
  isOpen: boolean;
  onClose: () => void;
}

const SHORTCUT_ITEMS: readonly { keys: readonly string[]; label: string; note?: string }[] = [
  { keys: ['Ctrl', 'K'], label: 'Global message search', note: 'Cmd+K on macOS' },
  { keys: ['M'], label: 'Toggle microphone mute', note: 'When Push-to-Talk is off' },
  { keys: ['Space'], label: 'Hold to talk', note: 'Push-to-Talk mode only' },
  { keys: ['F'], label: 'Toggle Voice FX On / Bypass', note: 'Active call only' },
  { keys: ['Alt', 'P'], label: 'Pin / unpin latest reply', note: 'Active call only' },
  { keys: ['Alt', 'M'], label: 'Toggle Living Memory drawer' },
  { keys: ['Shift', '?'], label: 'Show / hide keyboard shortcuts' },
];

export function ShortcutsLegendDialog({ isOpen, onClose }: ShortcutsLegendDialogProps) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const backdropPressedOutsideRef = useRef(false);

  const requestClose = useCallback(() => {
    const dialog = dialogRef.current;
    if (dialog && dialog.open) {
      dialog.close();
    } else {
      onClose();
    }
  }, [onClose]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (isOpen) {
      if (!dialog.open) {
        dialog.showModal();
      }
    } else if (dialog.open) {
      dialog.close();
    }
  }, [isOpen]);

  return (
    <dialog
      ref={dialogRef}
      closedby="any"
      aria-labelledby={titleId}
      data-testid="shortcuts-legend-dialog"
      onClose={onClose}
      onCancel={(event) => {
        event.preventDefault();
        requestClose();
      }}
      onPointerDown={(event) => {
        backdropPressedOutsideRef.current = event.target === event.currentTarget;
      }}
      onClick={(event) => {
        if (backdropPressedOutsideRef.current && event.target === event.currentTarget) {
          requestClose();
        }
        backdropPressedOutsideRef.current = false;
      }}
      className="m-auto w-[min(92vw,420px)] overflow-hidden rounded-2xl border border-hairline bg-sidebar p-0 text-[#F2F3F5] shadow-[0_24px_64px_rgba(0,0,0,0.68)] backdrop:bg-black/65 backdrop:backdrop-blur-[2px]"
    >
      <div className="flex items-center justify-between gap-3 border-b border-hairline px-5 py-3.5">
        <div className="flex min-w-0 items-center gap-2">
          <Keyboard className="h-4 w-4 shrink-0 text-[#9BA6FA]" aria-hidden="true" />
          <h2 id={titleId} className="truncate text-sm font-semibold text-[#F2F3F5]">
            Keyboard Shortcuts
          </h2>
        </div>

        <button
          type="button"
          onClick={requestClose}
          aria-label="Close keyboard shortcuts"
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[#949BA4] transition-colors hover:bg-elevated-2 hover:text-white focus-visible:outline-2 focus-visible:outline-[#5865F2]"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      <ul className="divide-y divide-hairline px-5 py-1">
        {SHORTCUT_ITEMS.map((item) => (
          <li key={item.label} className="flex items-center justify-between gap-3 py-2.5">
            <div className="min-w-0">
              <p className="text-xs font-medium text-[#DBDEE1]">{item.label}</p>
              {item.note && (
                <p className="mt-0.5 text-[11px] text-[#80848E]">{item.note}</p>
              )}
            </div>
            <span className="flex shrink-0 items-center gap-1">
              {item.keys.map((keyLabel, idx) => (
                <span key={`${item.label}-${keyLabel}`} className="inline-flex items-center gap-1">
                  {idx > 0 && (
                    <span aria-hidden="true" className="text-[10px] text-[#6D717A]">
                      +
                    </span>
                  )}
                  <kbd className="inline-flex min-w-[22px] items-center justify-center rounded-md border border-hairline bg-elevated px-1.5 py-0.5 font-mono text-[11px] font-medium text-[#E0E4FF] shadow-inner">
                    {keyLabel}
                  </kbd>
                </span>
              ))}
            </span>
          </li>
        ))}
      </ul>

      <div className="border-t border-hairline bg-elevated/40 px-5 py-2.5 text-[11px] text-[#80848E]">
        Shortcuts stay inactive while typing in inputs or when another dialog is open.
      </div>
    </dialog>
  );
}
