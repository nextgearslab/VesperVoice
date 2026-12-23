import {
  CornerDownRight,
  CornerUpLeft,
  Image as ImageIcon,
  Loader2,
  Pin,
  PinOff,
  Search,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { formatMessageCount } from '../utils/captions';
import { buildMessageImageApiUrl } from '../utils/imageDataUrl';
import { buildSearchSnippet, formatSearchResultTimestamp } from '../utils/messageSearch';
import { getReadablePersonaAccentColor } from '../utils/personaAvatar';
import type { Persona } from '../utils/personaStorage';
import { filterPinnedMessages } from '../utils/pinnedMessages';
import type { PinnedMessageEntry } from '../utils/pinnedMessages';
import { hexToRgba } from '../utils/visualizerMath';
import { PersonaAvatar } from './PersonaAvatar';
import { TranscriptImageLightbox } from './TranscriptImageLightbox';
import type { TranscriptLightboxImage } from './TranscriptImageLightbox';

const UNPIN_CONFIRM_TIMEOUT_MS = 3_000;
const PIN_FILTER_THRESHOLD = 4;

interface PinnedMessagesDialogProps {
  isOpen: boolean;
  isSyncedMode?: boolean;
  isDuplexLocked?: boolean;
  persona: Persona;
  pins: PinnedMessageEntry[];
  isLoading?: boolean;
  busyMessageIds?: ReadonlySet<string>;
  onJumpToMessage: (personaId: string, messageId: string) => void;
  onRecallMessage?: (pin: PinnedMessageEntry) => Promise<void> | void;
  onUnpinMessage: (messageId: string) => void;
  onClose: () => void;
}

export function PinnedMessagesDialog({
  isOpen,
  isSyncedMode = true,
  isDuplexLocked = false,
  persona,
  pins,
  isLoading = false,
  busyMessageIds,
  onJumpToMessage,
  onRecallMessage,
  onUnpinMessage,
  onClose,
}: PinnedMessagesDialogProps) {
  const modalTitleId = useId();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const filterInputRef = useRef<HTMLInputElement | null>(null);
  const backdropPressedOutsideRef = useRef(false);
  const unpinConfirmTimerRef = useRef<number | null>(null);

  const [filterQuery, setFilterQuery] = useState('');
  const [confirmingUnpinId, setConfirmingUnpinId] = useState<string | null>(null);
  const [recallingId, setRecallingId] = useState<string | null>(null);
  const [lightboxImage, setLightboxImage] = useState<TranscriptLightboxImage | null>(null);
  const [failedImageIds, setFailedImageIds] = useState<Record<string, true>>({});

  const clearUnpinConfirmTimer = useCallback(() => {
    if (unpinConfirmTimerRef.current !== null) {
      window.clearTimeout(unpinConfirmTimerRef.current);
      unpinConfirmTimerRef.current = null;
    }
  }, []);

  const resetUnpinConfirm = useCallback(
    (onlyForId?: string) => {
      if (onlyForId) {
        setConfirmingUnpinId((curr) => {
          if (curr !== onlyForId) return curr;
          clearUnpinConfirmTimer();
          return null;
        });
      } else {
        clearUnpinConfirmTimer();
        setConfirmingUnpinId(null);
      }
    },
    [clearUnpinConfirmTimer]
  );

  useEffect(() => {
    return () => {
      clearUnpinConfirmTimer();
    };
  }, [clearUnpinConfirmTimer]);

  // Guard against invisible filter remaining active when unpinning drops pins below threshold
  const showFilterBar = pins.length >= PIN_FILTER_THRESHOLD;
  const effectiveFilterQuery = showFilterBar ? filterQuery : '';
  useEffect(() => {
    if (!showFilterBar && filterQuery) {
      setFilterQuery('');
    }
  }, [filterQuery, showFilterBar]);

  // Reset transient state on persona change
  useEffect(() => {
    setFilterQuery('');
    resetUnpinConfirm();
    setRecallingId(null);
    setLightboxImage(null);
    setFailedImageIds({});
  }, [persona.id, resetUnpinConfirm]);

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
    } else {
      setFilterQuery('');
      resetUnpinConfirm();
      setRecallingId(null);
      setLightboxImage(null);
      if (dialog.open) {
        try {
          dialog.close();
        } catch {
          // Ignore close errors
        }
      }
    }
  }, [isOpen, resetUnpinConfirm]);

  const requestClose = useCallback(() => {
    const dialog = dialogRef.current;
    if (dialog && dialog.open) {
      dialog.close();
    } else {
      onClose();
    }
  }, [onClose]);

  const handleDialogPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDialogElement>) => {
      const dialog = dialogRef.current;
      if (!dialog || lightboxImage !== null || 'closedBy' in HTMLDialogElement.prototype) return;
      const rect = dialog.getBoundingClientRect();
      backdropPressedOutsideRef.current =
        event.clientX < rect.left ||
        event.clientX > rect.right ||
        event.clientY < rect.top ||
        event.clientY > rect.bottom;
    },
    [lightboxImage]
  );

  const handleDialogPointerUp = useCallback(
    (event: ReactPointerEvent<HTMLDialogElement>) => {
      const dialog = dialogRef.current;
      if (!dialog || lightboxImage !== null || 'closedBy' in HTMLDialogElement.prototype) return;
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
    [lightboxImage, requestClose]
  );

  const handleJump = useCallback(
    (messageId: string) => {
      resetUnpinConfirm();
      requestClose();
      onJumpToMessage(persona.id, messageId);
    },
    [onJumpToMessage, persona.id, requestClose, resetUnpinConfirm]
  );

  const handleRecall = useCallback(
    async (pin: PinnedMessageEntry) => {
      if (!onRecallMessage || recallingId) return;
      resetUnpinConfirm();
      setRecallingId(pin.messageId);
      try {
        await onRecallMessage(pin);
      } finally {
        setRecallingId((curr) => (curr === pin.messageId ? null : curr));
      }
    },
    [onRecallMessage, recallingId, resetUnpinConfirm]
  );

  const handleUnpinClick = useCallback(
    (messageId: string) => {
      if (confirmingUnpinId === messageId) {
        resetUnpinConfirm();
        onUnpinMessage(messageId);
        return;
      }
      clearUnpinConfirmTimer();
      setConfirmingUnpinId(messageId);
      unpinConfirmTimerRef.current = window.setTimeout(() => {
        setConfirmingUnpinId((curr) => (curr === messageId ? null : curr));
        unpinConfirmTimerRef.current = null;
      }, UNPIN_CONFIRM_TIMEOUT_MS);
    },
    [clearUnpinConfirmTimer, confirmingUnpinId, onUnpinMessage, resetUnpinConfirm]
  );

  const localImageUrlById = useMemo(() => {
    if (isSyncedMode) return null;
    const map = new Map<string, string>();
    for (const entry of persona.captions) {
      const url = entry.imageThumbnail?.trim() || entry.imageFullUrl?.trim() || '';
      if (url) {
        map.set(entry.id, url);
      }
    }
    return map;
  }, [isSyncedMode, persona.captions]);

  const trimmedFilter = effectiveFilterQuery.trim();
  const filteredPins = useMemo(
    () => filterPinnedMessages(pins, effectiveFilterQuery, persona.name),
    [effectiveFilterQuery, persona.name, pins]
  );

  const dialogExtraProps = { closedby: 'any' } as Record<string, string>;

  return (
    <>
      <dialog
        ref={dialogRef}
        {...dialogExtraProps}
        aria-labelledby={modalTitleId}
        data-testid="pinned-messages-dialog"
        onCancel={(event) => {
          if (lightboxImage !== null) {
            event.preventDefault();
          }
        }}
        onClose={() => {
          setLightboxImage(null);
          resetUnpinConfirm();
          onClose();
        }}
        onPointerDown={handleDialogPointerDown}
        onPointerUp={handleDialogPointerUp}
        className="m-auto max-h-[84dvh] w-[calc(100vw-1.25rem)] max-w-[580px] flex-col overflow-hidden rounded-2xl border border-[#2A2C33] bg-elevated p-0 text-[#F2F3F5] shadow-[0_24px_80px_rgba(0,0,0,0.72)] backdrop:bg-black/70 backdrop:backdrop-blur-[3px] open:flex"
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

            {showFilterBar && (
              <div className="border-b border-hairline bg-sidebar/75 px-4 py-2">
                <div className="flex items-center gap-2 rounded-lg border border-hairline bg-canvas px-2.5 py-1.5 focus-within:border-[#5865F2]/60">
                  <Search className="h-3.5 w-3.5 shrink-0 text-[#6E737E]" aria-hidden="true" />
                  <input
                    ref={filterInputRef}
                    type="search"
                    value={filterQuery}
                    onChange={(event) => setFilterQuery(event.target.value)}
                    placeholder="Filter pinned messages..."
                    aria-label="Filter pinned messages"
                    data-testid="pinned-messages-filter-input"
                    className="min-w-0 flex-1 bg-transparent text-xs text-[#F2F3F5] placeholder-[#6E737E] focus:outline-none"
                  />
                  {trimmedFilter.length > 0 && (
                    <span
                      data-testid="pinned-messages-filter-count"
                      className="shrink-0 font-mono text-[10px] tabular-nums text-[#9BA6FA]"
                    >
                      {formatMessageCount(filteredPins.length)} / {formatMessageCount(pins.length)}
                    </span>
                  )}
                  {filterQuery.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setFilterQuery('');
                        filterInputRef.current?.focus();
                      }}
                      aria-label="Clear pinned messages filter"
                      className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[#8B909A] transition-colors hover:bg-white/[0.08] hover:text-white"
                    >
                      <X className="h-3 w-3" aria-hidden="true" />
                    </button>
                  )}
                </div>
              </div>
            )}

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
              ) : filteredPins.length === 0 ? (
                <div
                  data-testid="pinned-messages-filter-empty"
                  className="flex min-h-[140px] flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-hairline bg-[#131417] px-5 py-6 text-center"
                >
                  <p className="text-sm font-medium text-[#B5BAC1]">
                    No pinned messages match &ldquo;{trimmedFilter}&rdquo;
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setFilterQuery('');
                      filterInputRef.current?.focus();
                    }}
                    className="rounded-md px-2.5 py-1 text-xs font-medium text-[#9BA6FA] transition-colors hover:bg-elevated-2 hover:text-white"
                  >
                    Clear filter
                  </button>
                </div>
              ) : (
                <ul data-testid="pinned-messages-list" className="space-y-2">
                  {filteredPins.map((pin) => {
                    const isModel = pin.role === 'model';
                    const speakerLabel = isModel ? persona.name : 'You';
                    const createdLabel = formatSearchResultTimestamp(pin.createdAt);
                    const pinnedLabel = formatSearchResultTimestamp(pin.pinnedAt);
                    const snippet = buildSearchSnippet(pin.text, trimmedFilter, { maxLength: 220 });
                    const isBusy = Boolean(busyMessageIds?.has(pin.messageId));
                    const isConfirmingUnpin = confirmingUnpinId === pin.messageId;
                    const isRecalling = recallingId === pin.messageId;
                    const resolvedImageUrl = pin.hasImage
                      ? isSyncedMode
                        ? buildMessageImageApiUrl(pin.messageId, persona.id)
                        : (localImageUrlById?.get(pin.messageId) ?? '')
                      : '';
                    const showThumbnail = Boolean(
                      resolvedImageUrl && !failedImageIds[pin.messageId]
                    );
                    const parsedCreatedAtMs = Date.parse(pin.createdAt);
                    const timestampMs = Number.isFinite(parsedCreatedAtMs)
                      ? parsedCreatedAtMs
                      : Date.now();

                    return (
                      <li
                        key={pin.messageId}
                        data-testid={`pinned-message-row-${pin.messageId}`}
                        className="rounded-xl border border-hairline bg-[#131417] p-3 transition-colors hover:border-white/[0.12]"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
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

                          <div className="flex shrink-0 flex-wrap items-center justify-end gap-1">
                            {!isDuplexLocked && onRecallMessage && (
                              <button
                                type="button"
                                onClick={() => void handleRecall(pin)}
                                disabled={Boolean(recallingId)}
                                data-testid={`recall-pinned-message-${pin.messageId}`}
                                aria-label={`Recall message from ${speakerLabel}`}
                                title="Stage this moment as recall context"
                                className="inline-flex h-6 items-center gap-1 rounded-md border border-hairline bg-sidebar px-2 text-[11px] font-medium text-[#C5CCFF] transition-colors hover:border-[#5865F2]/55 hover:bg-[#5865F2]/25 hover:text-white disabled:cursor-wait disabled:opacity-55 focus-visible:outline-2 focus-visible:outline-[#5865F2] whitespace-nowrap"
                              >
                                {isRecalling ? (
                                  <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                                ) : (
                                  <CornerUpLeft className="h-3 w-3" aria-hidden="true" />
                                )}
                                <span>Recall</span>
                              </button>
                            )}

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

                            <div
                              onBlur={(event) => {
                                if (!event.currentTarget.contains(event.relatedTarget)) {
                                  resetUnpinConfirm(pin.messageId);
                                }
                              }}
                              className="inline-flex items-center"
                            >
                              <button
                                type="button"
                                onClick={() => handleUnpinClick(pin.messageId)}
                                disabled={isBusy}
                                data-testid={`unpin-message-${pin.messageId}`}
                                aria-label={
                                  isConfirmingUnpin
                                    ? `Confirm unpin message from ${speakerLabel}`
                                    : `Unpin message from ${speakerLabel}`
                                }
                                title={
                                  isConfirmingUnpin
                                    ? 'Click again to unpin'
                                    : 'Unpin message'
                                }
                                className={`inline-flex h-6 items-center gap-1 rounded-md border px-2 text-[11px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-[#5865F2] whitespace-nowrap ${
                                  isConfirmingUnpin
                                    ? 'border-[#DA373C]/70 bg-[#DA373C]/25 text-[#FFD7D9] hover:bg-[#DA373C]/35'
                                    : 'border-hairline bg-sidebar text-[#949BA4] hover:border-[#DA373C]/45 hover:bg-[#2E1A1C] hover:text-[#F8D0D2]'
                                }`}
                              >
                                {isBusy ? (
                                  <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                                ) : (
                                  <PinOff className="h-3 w-3" aria-hidden="true" />
                                )}
                                <span className={isConfirmingUnpin ? 'inline' : 'hidden sm:inline'}>
                                  {isConfirmingUnpin ? 'Unpin?' : 'Unpin'}
                                </span>
                              </button>
                            </div>
                          </div>
                        </div>

                        {snippet.segments.length > 0 ? (
                          <p className="mt-1.5 line-clamp-3 break-words text-[13px] leading-relaxed text-[#DBDEE1]">
                            {snippet.segments.map((seg, idx) =>
                              seg.matched ? (
                                <mark
                                  key={idx}
                                  className="rounded bg-[#5865F2]/40 px-0.5 text-white"
                                >
                                  {seg.text}
                                </mark>
                              ) : (
                                <span key={idx}>{seg.text}</span>
                              )
                            )}
                          </p>
                        ) : pin.hasImage ? (
                          <p className="mt-1.5 text-xs italic text-[#8B909A]">Image attachment</p>
                        ) : null}

                        {showThumbnail && resolvedImageUrl && (
                          <button
                            type="button"
                            onClick={() =>
                              setLightboxImage({
                                src: resolvedImageUrl,
                                captionLabel: snippet.snippet || 'Shared image',
                                speakerLabel: `${persona.name} · ${speakerLabel}`,
                                timestampMs,
                              })
                            }
                            aria-label={`View pinned image from ${speakerLabel}`}
                            title="Click to enlarge image"
                            data-testid={`pinned-message-thumb-${pin.messageId}`}
                            className="mt-2 block h-12 w-20 shrink-0 overflow-hidden rounded-lg border border-hairline bg-canvas transition-all hover:border-[#5865F2]/70 hover:ring-2 hover:ring-[#5865F2]/30 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] sm:h-14 sm:w-24"
                          >
                            <img
                              src={resolvedImageUrl}
                              alt={snippet.snippet || 'Pinned message image'}
                              loading="lazy"
                              decoding="async"
                              onError={() => {
                                setFailedImageIds((prev) =>
                                  prev[pin.messageId] ? prev : { ...prev, [pin.messageId]: true }
                                );
                              }}
                              className="h-full w-full object-cover"
                            />
                          </button>
                        )}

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

      <TranscriptImageLightbox
        image={lightboxImage}
        onClose={() => setLightboxImage(null)}
      />
    </>
  );
}
