import { Activity, Trash2, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  countActivityEvents,
  filterActivityEvents,
  formatActivityTime,
  MAX_ACTIVITY_EVENTS,
  MAX_TOTAL_ACTIVITY_EVENTS,
  MAX_VISION_ACTIVITY_EVENTS,
} from '../utils/activityLog';
import type { ActivityEvent, ActivityEventKind, ActivityLogFilter } from '../utils/activityLog';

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
  const [filter, setFilter] = useState<ActivityLogFilter>('all');

  const counts = useMemo(() => countActivityEvents(events), [events]);
  const visibleEvents = useMemo(() => filterActivityEvents(events, filter), [events, filter]);

  const headerCountText =
    filter === 'events'
      ? `${counts.nonVision}/${MAX_ACTIVITY_EVENTS}`
      : filter === 'vision'
        ? `${counts.vision}/${MAX_VISION_ACTIVITY_EVENTS}`
        : `${counts.total}/${MAX_TOTAL_ACTIVITY_EVENTS}`;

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
        className="flex h-full w-full max-w-md flex-col border-l border-hairline bg-sidebar text-[#F2F3F5] shadow-2xl"
      >
        <div className="flex items-center justify-between gap-3 border-b border-hairline px-5 pt-[calc(1rem+env(safe-area-inset-top,0px))] pb-4">
          <div className="flex min-w-0 items-center gap-2">
            <Activity className="h-4 w-4 shrink-0 text-[#9BA6FA]" aria-hidden="true" />
            <h2 className="truncate text-sm font-semibold text-[#F2F3F5]">Live Activity Log</h2>
            <span
              className="font-mono text-xs tabular-nums text-[#80848E] whitespace-nowrap"
              title={`Retains up to ${MAX_ACTIVITY_EVENTS} core events + ${MAX_VISION_ACTIVITY_EVENTS} vision events`}
            >
              {headerCountText}
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={onClear}
              disabled={events.length === 0}
              aria-label="Clear activity log"
              className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium text-[#949BA4] transition-colors hover:bg-elevated-2 hover:text-[#F2F3F5] disabled:cursor-not-allowed disabled:opacity-35"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Clear</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close activity log"
              className="flex h-8 w-8 items-center justify-center rounded-lg text-[#949BA4] transition-colors hover:bg-elevated-2 hover:text-white"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className="flex items-center justify-between gap-2 border-b border-hairline bg-[#18191D] px-4 py-2">
          <div
            role="group"
            aria-label="Filter activity log"
            className="inline-flex items-center gap-1 rounded-lg bg-[#111215] p-0.5 border border-hairline"
          >
            {(
              [
                { id: 'all', label: 'All', count: counts.total },
                { id: 'events', label: 'Events', count: counts.nonVision },
                { id: 'vision', label: 'Vision', count: counts.vision },
              ] as const
            ).map((tab) => {
              const active = filter === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setFilter(tab.id)}
                  className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-[#5865F2] ${
                    active
                      ? 'bg-[#2B2D31] text-[#F2F3F5] shadow-xs'
                      : 'text-[#8B909A] hover:text-[#DBDEE1]'
                  }`}
                >
                  <span>{tab.label}</span>
                  <span className="font-mono text-[10px] tabular-nums opacity-75">{tab.count}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3 safe-area-bottom">
          {events.length === 0 ? (
            <div className="flex h-full min-h-[220px] flex-col items-center justify-center px-4 text-center">
              <p className="text-sm font-medium text-[#B5BAC1]">No session events yet</p>
              <p className="mt-1.5 max-w-xs text-xs leading-relaxed text-[#80848E]">
                Connection handshakes, seeded memory counts, resumption handle updates, snapshots,
                compression drops, goAway rollovers, and WebSocket close codes appear here in real
                time.
              </p>
            </div>
          ) : visibleEvents.length === 0 ? (
            <div className="flex h-full min-h-[180px] flex-col items-center justify-center px-4 text-center">
              <p className="text-sm font-medium text-[#B5BAC1]">
                {filter === 'vision' ? 'No vision events yet' : 'No non-vision events yet'}
              </p>
              <button
                type="button"
                onClick={() => setFilter('all')}
                className="mt-2 rounded-md border border-hairline bg-elevated px-2.5 py-1 text-xs font-medium text-[#DBDEE1] transition-colors hover:bg-elevated-2"
              >
                Show all ({counts.total})
              </button>
            </div>
          ) : (
            <ul className="space-y-1.5" data-testid="activity-log-list">
              {visibleEvents.map((event) => {
                const style = KIND_STYLES[event.kind] ?? KIND_STYLES.info;
                return (
                  <li
                    key={event.id}
                    className="rounded-lg border border-hairline bg-[#131417] px-3 py-2 text-xs"
                  >
                    <div className="flex items-baseline gap-2">
                      <time
                        dateTime={new Date(event.timestamp).toISOString()}
                        className="shrink-0 whitespace-nowrap font-mono text-[11px] tabular-nums text-[#6D717A]"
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
                      <p className="mt-1 pl-0 sm:pl-[82px] break-words text-[11px] leading-relaxed text-[#80848E]">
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
