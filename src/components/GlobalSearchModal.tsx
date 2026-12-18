import {
  AlertCircle,
  CornerDownRight,
  Image as ImageIcon,
  Loader2,
  Search,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { formatMessageCount } from '../utils/captions';
import {
  buildSearchSnippet,
  DEFAULT_SEARCH_LIMIT,
  formatSearchResultTimestamp,
  MIN_SEARCH_QUERY_LENGTH,
  normalizeMessageSearchQuery,
  searchLocalPersonasMessages,
} from '../utils/messageSearch';
import type {
  MessageSearchResultItem,
  MessageSearchRoleFilter,
} from '../utils/messageSearch';
import { sortPersonasForSidebar } from '../utils/personaSorting';
import type { Persona } from '../utils/personaStorage';
import { searchDbMessages } from '../utils/syncClient';
import { PersonaAvatar } from './PersonaAvatar';

interface GlobalSearchModalProps {
  isOpen: boolean;
  isSyncedMode: boolean;
  personas: Persona[];
  onJumpToMessage: (personaId: string, messageId: string) => void;
  onClose: () => void;
}

const ROLE_OPTIONS: readonly { id: MessageSearchRoleFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'user', label: 'You' },
  { id: 'model', label: 'AI' },
];

export function GlobalSearchModal({
  isOpen,
  isSyncedMode,
  personas,
  onJumpToMessage,
  onClose,
}: GlobalSearchModalProps) {
  const [query, setQuery] = useState('');
  const [personaFilter, setPersonaFilter] = useState<string>('all');
  const [roleFilter, setRoleFilter] = useState<MessageSearchRoleFilter>('all');
  const [hasImageOnly, setHasImageOnly] = useState(false);

  const [results, setResults] = useState<MessageSearchResultItem[]>([]);
  const [totalMatches, setTotalMatches] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hasSearched, setHasSearched] = useState(false);

  const modalTitleId = useId();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const backdropPressedOutsideRef = useRef(false);
  const activeAbortRef = useRef<AbortController | null>(null);
  const prevQueryRef = useRef<string>('');

  const sortedPersonas = useMemo(() => sortPersonasForSidebar(personas), [personas]);

  // Reset persona filter if selected persona was deleted
  useEffect(() => {
    if (personaFilter !== 'all' && !personas.some((p) => p.id === personaFilter)) {
      setPersonaFilter('all');
    }
  }, [personaFilter, personas]);

  // Sync native top-layer <dialog>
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
        inputRef.current?.focus();
        inputRef.current?.select();
      });
    } else {
      activeAbortRef.current?.abort();
      activeAbortRef.current = null;
      if (dialog.open) {
        try {
          dialog.close();
        } catch {
          // Ignore close errors
        }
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
    const isOutside =
      event.clientX < rect.left ||
      event.clientX > rect.right ||
      event.clientY < rect.top ||
      event.clientY > rect.bottom;
    backdropPressedOutsideRef.current = isOutside;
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

  const normalizedQuery = normalizeMessageSearchQuery(query);
  const canSearch = normalizedQuery.length >= MIN_SEARCH_QUERY_LENGTH || hasImageOnly;

  const executeSearch = useCallback(
    async (offset: number, append: boolean) => {
      if (!canSearch) {
        activeAbortRef.current?.abort();
        activeAbortRef.current = null;
        setResults([]);
        setTotalMatches(0);
        setHasMore(false);
        setError(null);
        setLoading(false);
        setLoadingMore(false);
        setHasSearched(false);
        return;
      }

      const targetPersonaId = personaFilter === 'all' ? null : personaFilter;

      if (!isSyncedMode) {
        const localRes = searchLocalPersonasMessages(personas, {
          q: normalizedQuery,
          personaId: targetPersonaId,
          role: roleFilter,
          hasImage: hasImageOnly,
          limit: DEFAULT_SEARCH_LIMIT,
          offset,
        });
        setResults((prev) => {
          if (!append) return localRes.results;
          const seen = new Set(prev.map((r) => `${r.personaId}::${r.id}`));
          const next = [...prev];
          for (const item of localRes.results) {
            const key = `${item.personaId}::${item.id}`;
            if (!seen.has(key)) {
              seen.add(key);
              next.push(item);
            }
          }
          return next;
        });
        setTotalMatches(localRes.totalMatches);
        setHasMore(localRes.hasMore);
        setError(null);
        setLoading(false);
        setLoadingMore(false);
        setHasSearched(true);
        return;
      }

      activeAbortRef.current?.abort();
      const controller = new AbortController();
      activeAbortRef.current = controller;

      if (append) {
        setLoadingMore(true);
      } else {
        setLoading(true);
      }
      setError(null);

      try {
        const res = await searchDbMessages(
          {
            q: normalizedQuery || undefined,
            personaId: targetPersonaId,
            role: roleFilter,
            hasImage: hasImageOnly,
            limit: DEFAULT_SEARCH_LIMIT,
            offset,
          },
          { signal: controller.signal }
        );
        if (controller.signal.aborted) return;

        setResults((prev) => {
          if (!append) return res.results;
          const seen = new Set(prev.map((r) => `${r.personaId}::${r.id}`));
          const next = [...prev];
          for (const item of res.results) {
            const key = `${item.personaId}::${item.id}`;
            if (!seen.has(key)) {
              seen.add(key);
              next.push(item);
            }
          }
          return next;
        });
        setTotalMatches(res.totalMatches);
        setHasMore(res.hasMore);
        setHasSearched(true);
      } catch (err) {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : 'Search failed. Please try again.');
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [canSearch, hasImageOnly, isSyncedMode, normalizedQuery, personaFilter, personas, roleFilter]
  );

  // Debounce text typing by 250ms; trigger immediately on filter toggles
  useEffect(() => {
    if (!isOpen) return;
    if (!canSearch) {
      activeAbortRef.current?.abort();
      activeAbortRef.current = null;
      setResults([]);
      setTotalMatches(0);
      setHasMore(false);
      setError(null);
      setLoading(false);
      setLoadingMore(false);
      setHasSearched(false);
      prevQueryRef.current = normalizedQuery;
      return;
    }

    const queryChanged = prevQueryRef.current !== normalizedQuery;
    prevQueryRef.current = normalizedQuery;
    const delayMs = queryChanged ? 250 : 0;

    const timer = window.setTimeout(() => {
      void executeSearch(0, false);
    }, delayMs);

    return () => {
      window.clearTimeout(timer);
    };
  }, [canSearch, executeSearch, isOpen, normalizedQuery]);

  useEffect(() => {
    return () => {
      activeAbortRef.current?.abort();
    };
  }, []);

  const handleJump = useCallback(
    (item: MessageSearchResultItem) => {
      requestClose();
      onJumpToMessage(item.personaId, item.id);
    },
    [onJumpToMessage, requestClose]
  );

  const selectedPersonaName = useMemo(() => {
    if (personaFilter === 'all') return null;
    return personas.find((p) => p.id === personaFilter)?.name ?? null;
  }, [personaFilter, personas]);

  const dialogExtraProps = { closedby: 'any' } as Record<string, string>;

  return (
    <dialog
      ref={dialogRef}
      {...dialogExtraProps}
      aria-labelledby={modalTitleId}
      data-testid="global-search-modal"
      onClose={onClose}
      onPointerDown={handleDialogPointerDown}
      onPointerUp={handleDialogPointerUp}
      className="m-auto max-h-[86dvh] w-[calc(100vw-1.25rem)] max-w-[660px] flex-col overflow-hidden rounded-2xl border border-[#2A2C33] bg-elevated p-0 text-[#F2F3F5] shadow-[0_24px_80px_rgba(0,0,0,0.72)] backdrop:bg-black/70 backdrop:backdrop-blur-[3px] open:flex"
    >
      {isOpen && (
        <>
          {/* Search Input Header */}
          <header className="flex items-center gap-2.5 border-b border-hairline bg-sidebar px-4 py-3">
            <h2 id={modalTitleId} className="sr-only">
              Search all messages
            </h2>
            <Search className="h-4 w-4 shrink-0 text-[#9BA6FA]" aria-hidden="true" />
            <input
              ref={inputRef}
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search messages across all personas..."
              aria-label="Search messages across all personas"
              data-testid="global-search-input"
              className="min-w-0 flex-1 bg-transparent text-sm text-[#F2F3F5] placeholder-[#6E737E] focus:outline-none"
            />
            {loading && (
              <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[#9BA6FA]" aria-hidden="true" />
            )}
            {query.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setQuery('');
                  inputRef.current?.focus();
                }}
                aria-label="Clear search query"
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[#8B909A] transition-colors hover:bg-white/[0.08] hover:text-white"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            )}
            <button
              type="button"
              onClick={requestClose}
              aria-label="Close global search"
              title="Close (Esc)"
              className="inline-flex h-7 items-center justify-center rounded-lg border border-hairline bg-elevated px-2 font-mono text-[10px] font-medium text-[#8B909A] transition-colors hover:bg-elevated-2 hover:text-[#F2F3F5] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2]"
            >
              ESC
            </button>
          </header>

          {/* Filter Pills Bar */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline bg-sidebar/75 px-4 py-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={personaFilter}
                onChange={(e) => setPersonaFilter(e.target.value)}
                aria-label="Filter by persona"
                data-testid="global-search-persona-filter"
                className="h-7 max-w-[175px] rounded-lg border border-hairline bg-canvas px-2 text-xs font-medium text-[#DBDEE1] transition-colors hover:border-white/15 focus:border-[#5865F2]/60 focus:outline-none"
              >
                <option value="all">All Personas ({personas.length})</option>
                {sortedPersonas.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>

              <div
                role="group"
                aria-label="Filter by speaker"
                data-testid="global-search-role-filter"
                className="inline-flex items-center gap-0.5 rounded-lg border border-hairline bg-canvas p-0.5 text-xs font-medium"
              >
                {ROLE_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setRoleFilter(opt.id)}
                    aria-pressed={roleFilter === opt.id}
                    className={`rounded-md px-2 py-0.5 transition-colors whitespace-nowrap ${
                      roleFilter === opt.id
                        ? 'bg-elevated-2 text-[#F2F3F5] shadow-xs'
                        : 'text-[#80848E] hover:text-[#DBDEE1]'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              <button
                type="button"
                onClick={() => setHasImageOnly((prev) => !prev)}
                aria-pressed={hasImageOnly}
                data-testid="global-search-image-filter"
                className={`inline-flex h-7 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors whitespace-nowrap ${
                  hasImageOnly
                    ? 'border-[#5865F2]/50 bg-[#5865F2]/20 text-[#D8DCFF]'
                    : 'border-hairline bg-canvas text-[#8B909A] hover:border-white/15 hover:text-[#DBDEE1]'
                }`}
              >
                <ImageIcon className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Has Image</span>
              </button>
            </div>

            {hasSearched && !error && (
              <span
                data-testid="global-search-match-count"
                className="font-mono text-[11px] tabular-nums text-[#8B909A] whitespace-nowrap"
              >
                {formatMessageCount(totalMatches)}{' '}
                {totalMatches === 1 ? 'match' : 'matches'}
                {selectedPersonaName ? ` in ${selectedPersonaName}` : ''}
              </span>
            )}
          </div>

          {/* Results Body */}
          <div className="min-h-[220px] flex-1 overflow-y-auto px-3 py-3 sm:px-4">
            {error && (
              <div
                role="alert"
                className="mb-3 flex items-start gap-2 rounded-xl border border-[#DA373C]/45 bg-[#2A1719] px-3 py-2.5 text-xs text-[#F8D0D2]"
              >
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#F2797D]" aria-hidden="true" />
                <span>{error}</span>
              </div>
            )}

            {!canSearch ? (
              <div className="flex h-full min-h-[200px] flex-col items-center justify-center gap-2 px-4 text-center">
                <div className="flex h-10 w-10 items-center justify-center rounded-2xl border border-hairline bg-sidebar text-[#9BA6FA]">
                  <Search className="h-5 w-5" aria-hidden="true" />
                </div>
                <p className="text-sm font-medium text-[#DBDEE1]">
                  Search full conversation history
                </p>
                <p className="max-w-sm text-xs leading-relaxed text-[#80848E]">
                  Type at least {MIN_SEARCH_QUERY_LENGTH} characters to search across{' '}
                  {isSyncedMode ? 'all synced Postgres history' : 'all saved personas'}, or toggle{' '}
                  <strong className="font-medium text-[#B5BAC1]">Has Image</strong> to browse
                  shared screenshots and photos.
                </p>
              </div>
            ) : loading && results.length === 0 ? (
              <div className="flex h-full min-h-[200px] items-center justify-center gap-2 text-xs text-[#8B909A]">
                <Loader2 className="h-4 w-4 animate-spin text-[#9BA6FA]" aria-hidden="true" />
                <span>Searching history...</span>
              </div>
            ) : results.length === 0 && hasSearched ? (
              <div className="flex h-full min-h-[200px] flex-col items-center justify-center gap-2 px-4 text-center">
                <p className="text-sm font-medium text-[#B5BAC1]">No matching messages found</p>
                <p className="text-xs text-[#6E737E]">
                  Try a shorter keyword or broaden your persona / speaker filters.
                </p>
              </div>
            ) : (
              <div className="space-y-1.5">
                {results.map((item) => {
                  const snippet = buildSearchSnippet(item.text, normalizedQuery, {
                    maxLength: 175,
                    contextBefore: 56,
                  });
                  const isModel = item.role === 'model';
                  const speakerLabel = isModel ? item.personaName : 'You';
                  const timeLabel = formatSearchResultTimestamp(item.createdAt);

                  return (
                    <button
                      key={`${item.personaId}::${item.id}`}
                      type="button"
                      onClick={() => handleJump(item)}
                      data-testid={`global-search-result-${item.id}`}
                      className="group flex w-full items-start gap-3 rounded-xl border border-hairline bg-sidebar/80 px-3 py-2.5 text-left transition-colors hover:border-[#5865F2]/40 hover:bg-elevated-2/85 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#5865F2]"
                    >
                      <div className="mt-0.5 shrink-0">
                        <PersonaAvatar
                          name={item.personaName}
                          avatarColor={item.personaAvatar.color}
                          avatarIcon={item.personaAvatar.icon}
                          avatarImageUrl={item.personaAvatar.imageUrl}
                          size="sm"
                          showRing={false}
                        />
                      </div>

                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs">
                          <span className="truncate font-semibold text-[#F2F3F5]">
                            {item.personaName}
                          </span>
                          <span aria-hidden="true" className="text-white/20">
                            ·
                          </span>
                          <span
                            className={`font-medium ${
                              isModel ? 'text-[#9BA6FA]' : 'text-[#57F287]'
                            }`}
                          >
                            {speakerLabel}
                          </span>
                          {item.hasImage && (
                            <span className="inline-flex items-center gap-1 rounded-full border border-[#5865F2]/30 bg-[#5865F2]/15 px-1.5 py-0.5 text-[10px] font-medium text-[#C5CCFF]">
                              <ImageIcon className="h-2.5 w-2.5" aria-hidden="true" />
                              <span>Image</span>
                            </span>
                          )}
                          {timeLabel && (
                            <time
                              dateTime={item.createdAt}
                              title={new Date(item.createdAt).toLocaleString()}
                              className="ml-auto shrink-0 font-mono text-[10px] tabular-nums text-[#6E737E]"
                            >
                              {timeLabel}
                            </time>
                          )}
                        </div>

                        <p className="mt-1 line-clamp-2 break-words text-[13px] leading-relaxed text-[#DBDEE1]">
                          {snippet.segments.length > 0 ? (
                            snippet.segments.map((seg, idx) =>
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
                            )
                          ) : (
                            <span className="italic text-[#80848E]">Shared an image</span>
                          )}
                        </p>
                      </div>

                      <span className="mt-1 inline-flex shrink-0 items-center gap-1 rounded-lg border border-hairline bg-elevated px-2 py-1 text-[11px] font-medium text-[#B5BAC1] transition-colors group-hover:border-[#5865F2]/50 group-hover:bg-[#5865F2]/20 group-hover:text-white whitespace-nowrap">
                        <CornerDownRight className="h-3 w-3" aria-hidden="true" />
                        <span>Jump</span>
                      </span>
                    </button>
                  );
                })}

                {hasMore && (
                  <div className="flex justify-center pt-2 pb-1">
                    <button
                      type="button"
                      onClick={() => void executeSearch(results.length, true)}
                      disabled={loadingMore}
                      data-testid="global-search-load-more"
                      className="inline-flex h-8 items-center gap-2 rounded-full border border-hairline bg-sidebar px-4 text-xs font-medium text-[#C5CCFF] transition-colors hover:border-[#5865F2]/45 hover:bg-[#5865F2]/15 hover:text-white disabled:cursor-wait disabled:opacity-65 whitespace-nowrap"
                    >
                      {loadingMore ? (
                        <>
                          <Loader2 className="h-3.5 w-3.5 animate-spin text-[#9BA6FA]" aria-hidden="true" />
                          <span>Loading more...</span>
                        </>
                      ) : (
                        <span>
                          Load more results ({formatMessageCount(Math.max(0, totalMatches - results.length))} remaining)
                        </span>
                      )}
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </>
      )}
    </dialog>
  );
}
