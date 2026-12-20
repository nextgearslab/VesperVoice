import {
  CornerDownRight,
  Image as ImageIcon,
  Loader2,
  Pin,
  PinOff,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useId, useRef } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { formatMessageCount } from '../utils/captions';
import { buildSearchSnippet, formatSearchResultTimestamp } from '../utils/messageSearch';
import { getReadablePersonaAccentColor } from '../utils/personaAvatar';
import type { Persona } from '../utils/personaStorage';
import type { PinnedMessageEntry } from '../utils/pinnedMessages';
import { hexToRgba } from '../utils/visualizerMath';
import { PersonaAvatar } from './PersonaAvatar';

interface PinnedMessagesDialogProps {
  isOpen: boolean;
  persona: Persona;
  pins: PinnedMessageEntry[];
  isLoading?: boolean;
  busyMessageIds?: ReadonlySet<string>;
  onJumpToMessage: (personaId: string, messageId: string) => void;
  onUnpinMessage: (messageId: string) => void;
  onClose: () => void;
}

export function PinnedMessagesDialog({
  isOpen,
  persona,
  pins,
  isLoading = false,
  busyMessageIds,
  onJumpToMessage,
  onUnpinMessage,
  onClose,
}: PinnedMessagesDialogProps) {
  const modalTitleId = useId();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const backdropPressedOutsideRef = useRef(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (isOpen) {
      if (!dialog.open) {
        try {
          dialog.showModal();
        } catch {
          // Ignore if already open
        }
      }
      window.requestAnimationFrame(() => {
        closeButtonRef.current?.focus();
      });
    } else if (dialog.open) {
      try {
        dialog.close();
      } catch {
        // Ignore close errors
      }
    }
  }, [isOpen]);

  const requestClose = useCallback(() => {
    const dialog = dialogRef.current;
    if (dialog && dialog.open) {
      dialog.close();
    } else {
      onClose();
    }
  }, [onClose]);

  const handleDialogPointerDown = useCallback((event: ReactPointerEvent<HTMLDialogElement>) => {
    const dialog = dialogRef.current;
    if (!dialog || 'closedBy' in HTMLDialogElement.prototype) return;
    const rect = dialog.getBoundingClientRect();
    backdropPressedOutsideRef.current =
      event.clientX < rect.left ||
      event.clientX > rect.right ||
      event.clientY < rect.top ||
      event.clientY > rect.bottom;
  }, []);

  const handleDialogPointerUp = useCallback(
    (event: ReactPointerEvent<HTMLDialogElement>) => {
      const dialog = dialogRef.current;
      if (!dialog || 'closedBy' in HTMLDialogElement.prototype) return;
      const rect = dialog.getBoundingClientRect();
      const isOutside =
        event.clientX < rect.left ||
        event.clientX > rect.right ||
        event.clientY < rect.top ||
        event.clientY > rect.bottom;
      if (backdropPressedOutsideRef.current && isOutside) {
        requestClose();
      }
      backdropPressedOutsideRef.current = false;
    },
    [requestClose]
  );

  const handleJump = useCallback(
    (messageId: string) => {
      requestClose();
      onJumpToMessage(persona.id, messageId);
    },
    [onJumpToMessage, persona.id, requestClose]
  );

  const dialogExtraProps = { closedby: 'any' } as Record<string, string>;

  return (
    <dialog
      ref={dialogRef}
      {...dialogExtraProps}
      aria-labelledby={modalTitleId}
      data-testid="pinned-messages-dialog"
      onClose={onClose}
      onPointerDown={handleDialogPointerDown}
      onPointerUp={handleDialogPointerUp}
      className="m-auto max-h-[84dvh] w-[calc(100vw-1.25rem)] max-w-[560px] flex-col overflow-hidden rounded-2xl border border-[#2A2C33] bg-elevated p-0 text-[#F2F3F5] shadow-[0_24px_80px_rgba(0,0,0,0.72)] backdrop:bg-black/70 backdrop:backdrop-blur-[3px] open:flex"
    >
      {isOpen && (
        <>
          <header className="flex items-center justify-between gap-3 border-b border-hairline bg-sidebar px-4 py-3">
            <div className="flex min-w-0 items-center gap-2">
              <Pin className="h-4 w-4 shrink-0 text-[#F0B232]" aria-hidden="true" />
              <h2 id={modalTitleId} className="truncate text-sm font-semibold text-[#F2F3F5]">
                Pinned Messages
              </h2>
              <span
                style={{
                  borderColor: hexToRgba(persona.avatarColor, 0.34),
                  backgroundColor: hexToRgba(persona.avatarColor, 0.12),
                  color: getReadablePersonaAccentColor(persona.avatarColor),
                }}
                className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium"
              >
                <span
                  className="h-2 w-2 rounded-full"
                  style={{ backgroundColor: persona.avatarColor }}
                  aria-hidden="true"
                />
                <span className="max-w-[110px] truncate">{persona.name}</span>
              </span>
              {pins.length > 0 && (
                <span
                  data-testid="pinned-messages-dialog-count"
                  className="rounded-full bg-[#F0B232]/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold tabular-nums text-[#FCE4B3]"
                >
                  {formatMessageCount(pins.length)}
                </span>
              )}
            </div>

            <button
              ref={closeButtonRef}
              type="button"
              onClick={requestClose}
              aria-label="Close pinned messages"
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[#949BA4] transition-colors hover:bg-elevated-2 hover:text-white focus-visible:outline-2 focus-visible:outline-[#5865F2]"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </header>

          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
            {isLoading && pins.length === 0 ? (
              <div className="flex h-36 items-center justify-center gap-2 text-xs text-[#949BA4]">
                <Loader2 className="h-4 w-4 animate-spin text-[#9BA6FA]" aria-hidden="true" />
                <span>Loading pinned messages...</span>
              </div>
            ) : pins.length === 0 ? (
              <div
                data-testid="pinned-messages-empty"
                className="flex min-h-[168px] flex-col items-center justify-center rounded-xl border border-dashed border-hairline bg-[#131417] px-5 py-8 text-center"
              >
                <Pin className="h-5 w-5 text-[#6D717A]" aria-hidden="true" />
                <p className="mt-2.5 text-sm font-medium text-[#B5BAC1]">
                  No pinned messages yet
                </p>
                <p className="mt-1 max-w-xs text-xs leading-relaxed text-[#80848E]">
                  Hover over any message (or tap a bubble on mobile) and click{' '}
                  <strong className="text-[#DBDEE1]">Pin</strong> to bookmark key moments with{' '}
                  {persona.name}.
                </p>
              </div>
            ) : (
              <ul data-testid="pinned-messages-list" className="space-y-2">
                {pins.map((pin) => {
                  const isModel = pin.role === 'model';
                  const speakerLabel = isModel ? persona.name : 'You';
                  const createdLabel = formatSearchResultTimestamp(pin.createdAt);
                  const pinnedLabel = formatSearchResultTimestamp(pin.pinnedAt);
                  const snippet = buildSearchSnippet(pin.text, '', { maxLength: 220 });
                  const isBusy = Boolean(busyMessageIds?.has(pin.messageId));

                  return (
                    <li
                      key={pin.messageId}
                      data-testid={`pinned-message-row-${pin.messageId}`}
                      className="rounded-xl border border-hairline bg-[#131417] p-3 transition-colors hover:border-white/[0.12]"
                    >
                      <div className="flex items-start justify-between gap-2.5">
                        <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs">
                          {isModel && (
                            <PersonaAvatar
                              name={persona.name}
                              avatarColor={persona.avatarColor}
                              avatarIcon={persona.avatarIcon}
                              avatarImageUrl={persona.avatarImageUrl}
                              size="xs"
                              showRing={false}
                            />
                          )}
                          <span
                            style={
                              isModel
                                ? { color: getReadablePersonaAccentColor(persona.avatarColor) }
                                : undefined
                            }
                            className={`font-semibold ${isModel ? '' : 'text-[#F2F3F5]'}`}
                          >
                            {speakerLabel}
                          </span>
                          {createdLabel && (
                            <time
                              dateTime={pin.createdAt}
                              title={new Date(pin.createdAt).toLocaleString()}
                              className="font-mono text-[11px] tabular-nums text-[#6D717A]"
                            >
                              {createdLabel}
                            </time>
                          )}
                          {pin.hasImage && (
                            <span className="inline-flex items-center gap-1 rounded-full border border-[#5865F2]/30 bg-[#5865F2]/15 px-1.5 py-0.5 text-[10px] font-medium text-[#C5CCFF]">
                              <ImageIcon className="h-2.5 w-2.5" aria-hidden="true" />
                              <span>Image</span>
                            </span>
                          )}
                        </div>

                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            onClick={() => handleJump(pin.messageId)}
                            data-testid={`jump-pinned-message-${pin.messageId}`}
                            title="Jump to this message in transcript"
                            className="inline-flex h-6 items-center gap-1 rounded-md border border-hairline bg-sidebar px-2 text-[11px] font-medium text-[#C5CCFF] transition-colors hover:border-[#5865F2]/50 hover:bg-[#5865F2]/20 hover:text-white focus-visible:outline-2 focus-visible:outline-[#5865F2] whitespace-nowrap"
                          >
                            <CornerDownRight className="h-3 w-3" aria-hidden="true" />
                            <span>Jump</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => onUnpinMessage(pin.messageId)}
                            disabled={isBusy}
                            data-testid={`unpin-message-${pin.messageId}`}
                            aria-label={`Unpin message from ${speakerLabel}`}
                            title="Unpin message"
                            className="inline-flex h-6 items-center gap-1 rounded-md border border-hairline bg-sidebar px-2 text-[11px] font-medium text-[#949BA4] transition-colors hover:border-[#DA373C]/45 hover:bg-[#2E1A1C] hover:text-[#F8D0D2] disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-[#5865F2] whitespace-nowrap"
                          >
                            {isBusy ? (
                              <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                            ) : (
                              <PinOff className="h-3 w-3" aria-hidden="true" />
                            )}
                            <span className="hidden sm:inline">Unpin</span>
                          </button>
                        </div>
                      </div>

                      {snippet.snippet ? (
                        <p className="mt-1.5 line-clamp-3 break-words text-[13px] leading-relaxed text-[#DBDEE1]">
                          {snippet.snippet}
                        </p>
                      ) : pin.hasImage ? (
                        <p className="mt-1.5 text-xs italic text-[#8B909A]">Image attachment</p>
                      ) : null}

                      {pinnedLabel && (
                        <div className="mt-2 flex items-center gap-1 text-[10px] text-[#6D717A]">
                          <Pin className="h-2.5 w-2.5 text-[#F0B232]/75" aria-hidden="true" />
                          <span>Pinned {pinnedLabel}</span>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </>
      )}
    </dialog>
  );
}
