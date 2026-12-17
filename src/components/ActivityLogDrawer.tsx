import { Activity, Trash2, X } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { formatActivityTime, MAX_ACTIVITY_EVENTS } from '../utils/activityLog';
import type { ActivityEvent, ActivityEventKind } from '../utils/activityLog';

interface ActivityLogDrawerProps {
  isOpen: boolean;
  events: ActivityEvent[];
  onClose: () => void;
  onClear: () => void;
}

const KIND_STYLES: Record<ActivityEventKind, { label: string; colorClass: string }> = {
  connection: { label: 'CONN', colorClass: 'text-[#57F287]' },
  memory: { label: 'MEM', colorClass: 'text-[#9BA6FA]' },
  resumption: { label: 'HANDLE', colorClass: 'text-[#7DD3FC]' },
  vision: { label: 'VISION', colorClass: 'text-[#C4B5FD]' },
  compression: { label: 'COMP', colorClass: 'text-[#57F287]' },
  warning: { label: 'WARN', colorClass: 'text-[#F0B232]' },
  error: { label: 'ERR', colorClass: 'text-[#F2797D]' },
  info: { label: 'INFO', colorClass: 'text-[#949BA4]' },
};

export function ActivityLogDrawer({
  isOpen,
  events,
  onClose,
  onClear,
}: ActivityLogDrawerProps) {
  const backdropMouseDownRef = useRef(false);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) {
    return null;
  }

  return (
    <div
      data-testid="activity-log-backdrop"
      className="fixed inset-0 z-50 flex justify-end bg-black/55 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        backdropMouseDownRef.current = e.target === e.currentTarget;
      }}
      onMouseUp={(e) => {
        const shouldClose = backdropMouseDownRef.current && e.target === e.currentTarget;
        backdropMouseDownRef.current = false;
        if (shouldClose) {
          onClose();
        }
      }}
    >
      <aside
        role="dialog"
        aria-modal="true"
        aria-label="Live Activity Log"
        data-testid="activity-log-drawer"
        className="flex h-full w-full max-w-md flex-col border-l border-[#2B2D31] bg-[#18191D] text-[#F2F3F5] shadow-2xl"
      >
        <div className="flex items-center justify-between gap-3 border-b border-[#26282D] px-5 py-4">
          <div className="flex min-w-0 items-center gap-2">
            <Activity className="h-4 w-4 shrink-0 text-[#9BA6FA]" aria-hidden="true" />
            <h2 className="truncate text-sm font-semibold text-[#F2F3F5]">Live Activity Log</h2>
            <span className="font-mono text-xs tabular-nums text-[#80848E] whitespace-nowrap">
              {events.length}/{MAX_ACTIVITY_EVENTS}
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={onClear}
              disabled={events.length === 0}
              aria-label="Clear activity log"
              className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium text-[#949BA4] transition-colors hover:bg-[#26282D] hover:text-[#F2F3F5] disabled:cursor-not-allowed disabled:opacity-35"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Clear</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close activity log"
              className="flex h-8 w-8 items-center justify-center rounded-lg text-[#949BA4] transition-colors hover:bg-[#26282D] hover:text-white"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
          {events.length === 0 ? (
            <div className="flex h-full min-h-[220px] flex-col items-center justify-center px-4 text-center">
              <p className="text-sm font-medium text-[#B5BAC1]">No session events yet</p>
              <p className="mt-1.5 max-w-xs text-xs leading-relaxed text-[#80848E]">
                Connection handshakes, seeded memory counts, resumption handle updates, snapshots,
                compression drops, goAway rollovers, and WebSocket close codes appear here in real
                time.
              </p>
            </div>
          ) : (
            <ul className="space-y-1.5" data-testid="activity-log-list">
              {events.map((event) => {
                const style = KIND_STYLES[event.kind] ?? KIND_STYLES.info;
                return (
                  <li
                    key={event.id}
                    className="rounded-lg border border-[#232428] bg-[#131417] px-3 py-2 text-xs"
                  >
                    <div className="flex items-baseline gap-2">
                      <time
                        dateTime={new Date(event.timestamp).toISOString()}
                        className="shrink-0 font-mono text-[11px] tabular-nums text-[#6D717A]"
                      >
                        {formatActivityTime(event.timestamp)}
                      </time>
                      <span
                        className={`shrink-0 font-mono text-[10px] font-semibold tracking-wide ${style.colorClass}`}
                      >
                        {style.label}
                      </span>
                      <span className="min-w-0 flex-1 break-words font-medium text-[#E3E5E8]">
                        {event.message}
                      </span>
                    </div>
                    {event.detail && (
                      <p className="mt-1 pl-[58px] break-words text-[11px] leading-relaxed text-[#80848E]">
                        {event.detail}
                      </p>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </aside>
    </div>
  );
}
