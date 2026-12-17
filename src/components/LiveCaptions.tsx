import { ArrowDown, Globe, ImagePlus, Mic, SendHorizontal, SquarePen, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { CallStatus } from '../hooks/useLiveVoiceCall';
import {
  extractSpokenCaptions,
  formatCaptionTime,
  groupCaptionsWithDayDividers,
  isDividerEntry,
  resolveCaptionTimestamp,
} from '../utils/captions';
import type { CaptionEntry } from '../utils/captions';
import type { VoiceEngineMode } from '../utils/settingsStorage';

interface LiveCaptionsProps {
  personaName: string;
  captions: CaptionEntry[];
  status: CallStatus;
  voiceMode?: VoiceEngineMode;
  onNewChat: () => void;
  onDeleteCaption: (captionId: string) => void;
  onSendText: (text: string) => boolean;
  onUploadImage: (file: File) => void;
}

export function LiveCaptions({
  personaName,
  captions,
  status,
  voiceMode = 'live1',
  onNewChat,
  onDeleteCaption,
  onSendText,
  onUploadImage,
}: LiveCaptionsProps) {
  const isDuplex = voiceMode === 'duplex1';
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const bottomAnchorRef = useRef<HTMLDivElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const [autoScrollPinned, setAutoScrollPinned] = useState(true);
  const [confirmingNewChat, setConfirmingNewChat] = useState(false);
  const [draftText, setDraftText] = useState('');

  const spokenCount = extractSpokenCaptions(captions, 300).length;
  const canSendLive = status === 'connected';

  useEffect(() => {
    setConfirmingNewChat(false);
  }, [personaName, spokenCount]);

  const handleScroll = () => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    setAutoScrollPinned(distanceFromBottom < 48);
  };

  useEffect(() => {
    if (autoScrollPinned && bottomAnchorRef.current) {
      bottomAnchorRef.current.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [captions, autoScrollPinned]);

  const jumpToLatest = () => {
    setAutoScrollPinned(true);
    bottomAnchorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  };

  const handleNewChatClick = () => {
    if (spokenCount === 0) {
      return;
    }
    setConfirmingNewChat(true);
  };

  const handleConfirmNewChat = () => {
    setConfirmingNewChat(false);
    onNewChat();
  };

  const handleSubmitText = (event: React.FormEvent) => {
    event.preventDefault();
    if (!canSendLive || !draftText.trim()) return;
    if (onSendText(draftText)) {
      setDraftText('');
    }
  };

  const handleImageFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || !canSendLive) return;
    onUploadImage(file);
  };

  return (
    <section
      aria-label="Live captions"
      className="relative flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border border-[#26282D] bg-[#16171A]"
    >
      <div className="flex min-h-[44px] shrink-0 items-center justify-between gap-3 border-b border-[#232428] px-5 py-2.5">
        <div className="flex min-w-0 items-center gap-2 text-xs font-medium text-[#949BA4]">
          <span className="whitespace-nowrap">Live Captions</span>
          {spokenCount > 0 && (
            <>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums text-[#80848E] whitespace-nowrap">
                {spokenCount} {spokenCount === 1 ? 'line' : 'lines'}
              </span>
            </>
          )}
        </div>

        {confirmingNewChat ? (
          <div className="flex items-center gap-2 text-xs">
            <span className="hidden text-[#B5BAC1] sm:inline whitespace-nowrap">
              Wipe chat &amp; memory?
            </span>
            <button
              type="button"
              onClick={() => setConfirmingNewChat(false)}
              className="rounded-md px-2 py-1 font-medium text-[#949BA4] transition-colors hover:bg-[#232428] hover:text-[#F2F3F5] whitespace-nowrap shrink-0"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleConfirmNewChat}
              className="rounded-md bg-[#DA373C] px-2.5 py-1 font-medium text-white transition-colors hover:bg-[#C12F34] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white whitespace-nowrap shrink-0"
            >
              Confirm New Chat
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={handleNewChatClick}
            disabled={spokenCount === 0}
            aria-label={`Start new chat with ${personaName}`}
            title="Clear this persona's saved chat log and start fresh"
            className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium text-[#949BA4] transition-colors hover:bg-[#232428] hover:text-[#F2F3F5] disabled:cursor-not-allowed disabled:opacity-35 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] whitespace-nowrap shrink-0"
          >
            <SquarePen className="h-3.5 w-3.5" aria-hidden="true" />
            <span>New Chat</span>
          </button>
        )}
      </div>

      <div
        ref={scrollContainerRef}
        onScroll={handleScroll}
        role="log"
        aria-live="polite"
        aria-relevant="additions text"
        className="relative min-h-0 flex-1 overflow-y-auto px-5 py-4"
      >
        {captions.length === 0 ? (
          <div className="flex h-full min-h-[160px] flex-col items-center justify-center text-center">
            <p className="max-w-sm text-sm leading-relaxed text-[#80848E]">
              {status === 'idle'
                ? `Start a voice call to hang out with ${personaName}. Live scrolling captions will appear here.`
                : status === 'connecting'
                  ? 'Connecting to voice channel...'
                  : isDuplex
                    ? 'Channel is live. Start speaking or share your screen (1 FPS).'
                    : 'Channel is live. Start speaking, type below, or paste an image.'}
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            {groupCaptionsWithDayDividers(captions).map((item) => {
              if (item.kind === 'day_divider') {
                return (
                  <div
                    key={item.key}
                    role="separator"
                    data-testid={`day-divider-${item.dayKey}`}
                    aria-label={item.label}
                    className="flex items-center gap-3 pt-1 pb-0.5 text-[11px] font-semibold tracking-wide text-[#80848E]"
                  >
                    <span className="h-px flex-1 bg-[#26282D]" aria-hidden="true" />
                    <time
                      dateTime={item.dateIso}
                      className="shrink-0 rounded-full border border-[#26282D] bg-[#1A1B1E] px-2.5 py-0.5 whitespace-nowrap"
                    >
                      {item.label}
                    </time>
                    <span className="h-px flex-1 bg-[#26282D]" aria-hidden="true" />
                  </div>
                );
              }

              const entry = item.entry;
              const entryTs = resolveCaptionTimestamp(entry);

              if (isDividerEntry(entry)) {
                return (
                  <div
                    key={entry.id}
                    role="separator"
                    className="flex items-center gap-3 py-1 text-xs text-[#6D717A]"
                  >
                    <span className="h-px flex-1 bg-[#26282D]" aria-hidden="true" />
                    <span className="shrink-0 whitespace-nowrap">
                      {entry.text}
                      <span aria-hidden="true" className="mx-1.5">
                        ·
                      </span>
                      <time
                        dateTime={entry.createdAt ?? new Date(entryTs).toISOString()}
                        className="font-mono tabular-nums"
                      >
                        {formatCaptionTime(entryTs)}
                      </time>
                    </span>
                    <span className="h-px flex-1 bg-[#26282D]" aria-hidden="true" />
                  </div>
                );
              }

              const isModel = entry.speaker === 'model';
              const speakerLabel = isModel ? personaName : 'You';
              return (
                <article
                  key={entry.id}
                  data-testid={`caption-entry-${entry.id}`}
                  className="group relative rounded-lg px-2 py-1 -mx-2 transition-colors hover:bg-[#1C1D22]/80"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`text-sm font-semibold ${
                            isModel ? 'text-[#9BA6FA]' : 'text-[#F2F3F5]'
                          }`}
                        >
                          {speakerLabel}
                        </span>
                        <time
                          dateTime={entry.createdAt ?? new Date(entryTs).toISOString()}
                          title={new Date(entryTs).toLocaleString()}
                          className="font-mono text-xs tabular-nums text-[#6D717A]"
                        >
                          {formatCaptionTime(entryTs)}
                        </time>
                        {isModel && entry.grounded && (
                          <span
                            data-testid="grounded-pill"
                            className="inline-flex items-center gap-1 rounded-full border border-[#343844] bg-[#20222A] px-2 py-0.5 text-[10px] font-medium text-[#A6B0FA]"
                          >
                            <Globe className="h-2.5 w-2.5" aria-hidden="true" />
                            <span>Searched web</span>
                          </span>
                        )}
                        {entry.interrupted && (
                          <span className="text-xs text-[#6D717A]">— cut off</span>
                        )}
                      </div>
                      <p className="mt-1 break-words text-[15px] leading-relaxed text-[#DBDEE1]">
                        {entry.text}
                        {!entry.isFinal && (
                          <span
                            aria-hidden="true"
                            className="ml-1 inline-block h-3.5 w-1.5 align-middle bg-[#5865F2]/80"
                          />
                        )}
                      </p>
                      {entry.imageThumbnail && (
                        <div className="mt-2">
                          <img
                            src={entry.imageThumbnail}
                            alt={entry.text || 'Shared image thumbnail'}
                            className="h-14 w-auto max-w-[120px] rounded-lg border border-[#2B2D31] object-cover"
                          />
                        </div>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={() => onDeleteCaption(entry.id)}
                      data-testid={`delete-caption-${entry.id}`}
                      aria-label={`Delete caption from ${speakerLabel}: ${entry.text.slice(0, 40)}`}
                      title="Delete this caption line from saved memory"
                      className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[#6D717A] opacity-0 transition-all hover:bg-[#2E1A1C] hover:text-[#F2797D] group-hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-[#5865F2]"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </article>
              );
            })}
            <div ref={bottomAnchorRef} />
          </div>
        )}
      </div>

      {!autoScrollPinned && captions.length > 0 && (
        <div className="pointer-events-none absolute inset-x-0 bottom-16 flex justify-center">
          <button
            type="button"
            onClick={jumpToLatest}
            className="pointer-events-auto inline-flex items-center gap-1.5 rounded-lg border border-[#35373E] bg-[#1E1F22] px-3 py-1.5 text-xs font-medium text-[#F2F3F5] shadow-md transition-colors hover:bg-[#2B2D31] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] whitespace-nowrap shrink-0"
          >
            <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
            Latest captions
          </button>
        </div>
      )}

      {/* Hybrid Text + Image Input Bar (Live 1) vs Voice + Screen Share Hint (Duplex 1) */}
      {isDuplex ? (
        <div
          data-testid="duplex-voice-only-hint"
          className="flex min-h-[44px] shrink-0 items-center justify-center gap-2 border-t border-[#232428] bg-[#141518] px-4 py-2.5 text-xs text-[#80848E]"
        >
          <Mic className="h-3.5 w-3.5 shrink-0 text-[#6D717A]" aria-hidden="true" />
          <span>Duplex 1 is voice + live screen share only</span>
        </div>
      ) : (
        <form
          onSubmit={handleSubmitText}
          className="flex shrink-0 items-center gap-2 border-t border-[#232428] bg-[#141518] px-3 py-2.5 sm:px-4"
        >
          <input
            ref={imageInputRef}
            type="file"
            accept="image/*"
            onChange={handleImageFileChange}
            aria-label="Upload image to call"
            className="sr-only"
          />
          <button
            type="button"
            onClick={() => imageInputRef.current?.click()}
            disabled={!canSendLive}
            aria-label="Send an image"
            title="Upload image (max 768px JPEG) or press Ctrl+V anywhere"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[#949BA4] transition-colors hover:bg-[#232428] hover:text-[#F2F3F5] disabled:cursor-not-allowed disabled:opacity-35 focus-visible:outline-2 focus-visible:outline-[#5865F2]"
          >
            <ImagePlus className="h-4 w-4" aria-hidden="true" />
          </button>

          <input
            type="text"
            value={draftText}
            onChange={(e) => setDraftText(e.target.value)}
            disabled={!canSendLive}
            placeholder={
              canSendLive
                ? 'Type a message, paste a link, or Ctrl+V an image...'
                : `Start a call to message ${personaName} or paste an image...`
            }
            aria-label="Send text message to voice call"
            className="min-w-0 flex-1 bg-transparent text-sm text-[#F2F3F5] placeholder-[#6D717A] focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
          />

          <button
            type="submit"
            disabled={!canSendLive || draftText.trim().length === 0}
            aria-label="Send message"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#5865F2] text-white transition-colors hover:bg-[#4752C4] disabled:cursor-not-allowed disabled:bg-[#232428] disabled:text-[#6D717A] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2]"
          >
            <SendHorizontal className="h-4 w-4" aria-hidden="true" />
          </button>
        </form>
      )}
    </section>
  );
}
