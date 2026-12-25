import {
  AlertCircle,
  Check,
  CornerDownRight,
  CornerUpLeft,
  Database,
  Image as ImageIcon,
  Loader2,
  Search,
  Sparkles,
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
  resolveGlobalSearchOpenTransition,
  resolveGlobalSearchPersonaScope,
  searchLocalPersonasMessages,
} from '../utils/messageSearch';
import type {
  MessageSearchResultItem,
  MessageSearchRoleFilter,
} from '../utils/messageSearch';
import {
  computeUnindexedCount,
  DEFAULT_SEMANTIC_SEARCH_LIMIT,
  formatUnindexedMicroBadge,
} from '../utils/semanticSearch';
import type {
  SemanticSearchMode,
  SemanticSearchStatusResponse,
} from '../utils/semanticSearch';
import { sortPersonasForSidebar } from '../utils/personaSorting';
import { getReadablePersonaAccentColor } from '../utils/personaAvatar';
import type { Persona } from '../utils/personaStorage';
import {
  fetchSemanticSearchStatus,
  searchDbMessages,
  searchDbMessagesSemantic,
  startSemanticIndexing,
} from '../utils/syncClient';
import { PersonaAvatar } from './PersonaAvatar';
import { TranscriptImageLightbox } from './TranscriptImageLightbox';
import type { TranscriptLightboxImage } from './TranscriptImageLightbox';

interface GlobalSearchModalProps {
  isOpen: boolean;
  isSyncedMode: boolean;
  personas: Persona[];
  initialPersonaId?: string;
  openSeq?: number;
  duplexLockedPersonaId?: string | null;
  initialSemanticStatus?: SemanticSearchStatusResponse | null;
  onSemanticStatusChange?: (status: SemanticSearchStatusResponse | null) => void;
  onJumpToMessage: (personaId: string, messageId: string) => void;
  onRecallMessage: (item: MessageSearchResultItem) => Promise<void> | void;
  onClose: () => void;
}

type CombinedSearchResultItem = MessageSearchResultItem & {
  score?: number;
  matchPercent?: number;
};

const ROLE_OPTIONS: readonly { id: MessageSearchRoleFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'user', label: 'You' },
  { id: 'model', label: 'AI' },
];

const SEMANTIC_POLL_INTERVAL_MS = 2_000;

export function GlobalSearchModal({
  isOpen,
  isSyncedMode,
  personas,
  initialPersonaId = 'all',
  openSeq = 0,
  duplexLockedPersonaId = null,
  initialSemanticStatus = null,
  onSemanticStatusChange,
  onJumpToMessage,
  onRecallMessage,
  onClose,
}: GlobalSearchModalProps) {
  const personaIds = useMemo(() => personas.map((p) => p.id), [personas]);
  const [searchMode, setSearchMode] = useState<SemanticSearchMode>('keyword');
  const [query, setQuery] = useState('');
  const [personaFilter, setPersonaFilter] = useState<string>(() =>
    resolveGlobalSearchPersonaScope(initialPersonaId, personaIds)
  );
  const [appliedOpenSeq, setAppliedOpenSeq] = useState<number>(openSeq);
  const [roleFilter, setRoleFilter] = useState<MessageSearchRoleFilter>('all');
  const [hasImageOnly, setHasImageOnly] = useState(false);

  const [results, setResults] = useState<CombinedSearchResultItem[]>([]);
  const [totalMatches, setTotalMatches] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hasSearched, setHasSearched] = useState(false);

  const [semanticStatus, setSemanticStatus] = useState<SemanticSearchStatusResponse | null>(
    personaFilter === 'all' ? initialSemanticStatus : null
  );
  const [startingIndex, setStartingIndex] = useState(false);
  const [indexActionError, setIndexActionError] = useState<string | null>(null);
  const [recallingKey, setRecallingKey] = useState<string | null>(null);
  const [lightboxImage, setLightboxImage] = useState<TranscriptLightboxImage | null>(null);
  const [failedImageKeys, setFailedImageKeys] = useState<Record<string, true>>({});

  // Synchronously apply requested persona scope on each open before committing to the DOM
  // so stale cross-persona results can never flash across transcript 🔍 vs Ctrl+K reopens.
  if (isOpen && openSeq !== appliedOpenSeq) {
    setAppliedOpenSeq(openSeq);
    const transition = resolveGlobalSearchOpenTransition({
      requestedPersonaId: initialPersonaId,
      availablePersonaIds: personaIds,
      currentPersonaFilter: personaFilter,
      currentQuery: query,
    });
    if (transition.nextPersonaFilter !== personaFilter) {
      setPersonaFilter(transition.nextPersonaFilter);
    }
    if (transition.nextQuery !== query) {
      setQuery(transition.nextQuery);
    }
    if (transition.shouldClearResults) {
      setResults([]);
      setTotalMatches(0);
      setHasMore(false);
      setError(null);
      setHasSearched(false);
      setLoading(false);
      setLoadingMore(false);
      setFailedImageKeys({});
    }
  }

  const onSemanticStatusChangeRef = useRef(onSemanticStatusChange);
  onSemanticStatusChangeRef.current = onSemanticStatusChange;

  const updateSemanticStatus = useCallback(
    (
      next:
        | SemanticSearchStatusResponse
        | null
        | ((prev: SemanticSearchStatusResponse | null) => SemanticSearchStatusResponse | null),
      scopePersonaId: string | null = null
    ) => {
      setSemanticStatus((prev) => {
        const resolved = typeof next === 'function' ? next(prev) : next;
        // Only propagate account-wide status back to App.tsx so persona-scoped counts
        // never overwrite the global sidebar unindexed badge.
        if (scopePersonaId === null) {
          onSemanticStatusChangeRef.current?.(resolved);
        }
        return resolved;
      });
    },
    []
  );

  const modalTitleId = useId();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const backdropPressedOutsideRef = useRef(false);
  const activeAbortRef = useRef<AbortController | null>(null);
  const prevQueryRef = useRef<string>('');
  const wasIndexingRef = useRef(false);

  const sortedPersonas = useMemo(() => sortPersonasForSidebar(personas), [personas]);
  const scopedPersonaId = personaFilter === 'all' ? null : personaFilter;
  const semanticEnabled = Boolean(
    isSyncedMode && (semanticStatus?.enabled ?? initialSemanticStatus?.enabled)
  );
  const effectiveSearchMode: SemanticSearchMode =
    semanticEnabled && searchMode === 'semantic' ? 'semantic' : 'keyword';

  // Reset persona filter if selected persona was deleted
  useEffect(() => {
    if (personaFilter !== 'all' && !personas.some((p) => p.id === personaFilter)) {
      activeAbortRef.current?.abort();
      activeAbortRef.current = null;
      setPersonaFilter('all');
      setResults([]);
      setTotalMatches(0);
      setHasMore(false);
      setError(null);
      setHasSearched(false);
      setFailedImageKeys({});
    }
  }, [personaFilter, personas]);

  // Reset semantic state when leaving synced mode
  useEffect(() => {
    if (!isSyncedMode) {
      updateSemanticStatus(null, null);
      setSearchMode('keyword');
      setIndexActionError(null);
    }
  }, [isSyncedMode, updateSemanticStatus]);

  // Seed local semantic status from parent boot fetch when viewing All Personas
  useEffect(() => {
    if (scopedPersonaId === null && initialSemanticStatus && !semanticStatus) {
      setSemanticStatus(initialSemanticStatus);
      wasIndexingRef.current = Boolean(initialSemanticStatus.isIndexing);
    }
  }, [initialSemanticStatus, scopedPersonaId, semanticStatus]);

  // Fetch semantic search capability & counts whenever the modal opens or persona scope changes
  useEffect(() => {
    if (!isOpen || !isSyncedMode) return;
    const controller = new AbortController();
    setIndexActionError(null);

    void fetchSemanticSearchStatus({
      personaId: scopedPersonaId,
      signal: controller.signal,
    })
      .then((status) => {
        if (controller.signal.aborted) return;
        updateSemanticStatus(status, scopedPersonaId);
        wasIndexingRef.current = Boolean(status.isIndexing);
        if (!status.enabled) {
          setSearchMode('keyword');
        }
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        // Gracefully stay on keyword search without surfacing noise on non-Ollama installs
        updateSemanticStatus(null, scopedPersonaId);
        setSearchMode('keyword');
      });

    return () => {
      controller.abort();
    };
  }, [isOpen, isSyncedMode, scopedPersonaId, updateSemanticStatus]);

  // Sync native top-layer <dialog> and auto-focus search input on every open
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
      setLightboxImage(null);
      if (dialog.open) {
        try {
          dialog.close();
        } catch {
          // Ignore close errors
        }
      }
    }
  }, [isOpen, openSeq]);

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
  const canSearch =
    effectiveSearchMode === 'semantic'
      ? normalizedQuery.length >= MIN_SEARCH_QUERY_LENGTH
      : normalizedQuery.length >= MIN_SEARCH_QUERY_LENGTH || hasImageOnly;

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
        if (effectiveSearchMode === 'semantic') {
          const res = await searchDbMessagesSemantic(
            {
              q: normalizedQuery,
              personaId: targetPersonaId,
              role: roleFilter,
              hasImage: hasImageOnly,
              limit: DEFAULT_SEMANTIC_SEARCH_LIMIT,
            },
            { signal: controller.signal }
          );
          if (controller.signal.aborted) return;

          setResults(res.results);
          setTotalMatches(res.totalMatches);
          setHasMore(false);
          setHasSearched(true);
          updateSemanticStatus(
            (prev) =>
              prev
                ? {
                    ...prev,
                    indexedCount: res.indexedCount,
                    totalCount: res.totalCount,
                    model: res.model,
                  }
                : prev,
            targetPersonaId
          );
          return;
        }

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
    [
      canSearch,
      effectiveSearchMode,
      hasImageOnly,
      isSyncedMode,
      normalizedQuery,
      personaFilter,
      personas,
      roleFilter,
    ]
  );

  // Keep latest search trigger in a ref so typing never resets the 2s indexing poll timer
  const pollRefreshRef = useRef({
    canSearch,
    effectiveSearchMode,
    executeSearch,
  });
  pollRefreshRef.current = {
    canSearch,
    effectiveSearchMode,
    executeSearch,
  };

  // Poll semantic indexing status cleanly while an indexing run is active
  const isSemanticIndexing = Boolean(semanticStatus?.enabled && semanticStatus.isIndexing);
  useEffect(() => {
    if (!isOpen || !isSyncedMode || !isSemanticIndexing) return;

    let cancelled = false;
    let pollAbort: AbortController | null = null;

    const pollOnce = () => {
      pollAbort?.abort();
      const controller = new AbortController();
      pollAbort = controller;

      void fetchSemanticSearchStatus({
        personaId: scopedPersonaId,
        signal: controller.signal,
      })
        .then((nextStatus) => {
          if (cancelled || controller.signal.aborted) return;
          const finishedIndexing = wasIndexingRef.current && !nextStatus.isIndexing;
          wasIndexingRef.current = Boolean(nextStatus.isIndexing);
          updateSemanticStatus(nextStatus, scopedPersonaId);
          if (
            finishedIndexing &&
            pollRefreshRef.current.effectiveSearchMode === 'semantic' &&
            pollRefreshRef.current.canSearch
          ) {
            void pollRefreshRef.current.executeSearch(0, false);
          }
        })
        .catch(() => {
          // Ignore transient poll errors; next tick will retry
        });
    };

    const intervalId = window.setInterval(pollOnce, SEMANTIC_POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      pollAbort?.abort();
      window.clearInterval(intervalId);
    };
  }, [isOpen, isSemanticIndexing, isSyncedMode, scopedPersonaId, updateSemanticStatus]);

  // Debounce text typing (250ms keyword / 350ms semantic); trigger immediately on filter or mode toggles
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
    const delayMs = queryChanged ? (effectiveSearchMode === 'semantic' ? 350 : 250) : 0;

    const timer = window.setTimeout(() => {
      void executeSearch(0, false);
    }, delayMs);

    return () => {
      window.clearTimeout(timer);
    };
  }, [canSearch, effectiveSearchMode, executeSearch, isOpen, normalizedQuery]);

  useEffect(() => {
    return () => {
      activeAbortRef.current?.abort();
    };
  }, []);

  const handleModeChange = useCallback(
    (nextMode: SemanticSearchMode) => {
      if (nextMode === effectiveSearchMode) return;
      activeAbortRef.current?.abort();
      activeAbortRef.current = null;
      setSearchMode(nextMode);
      setResults([]);
      setTotalMatches(0);
      setHasMore(false);
      setError(null);
      setHasSearched(false);
      inputRef.current?.focus();
    },
    [effectiveSearchMode]
  );

  const handlePersonaFilterChange = useCallback((nextPersonaId: string) => {
    activeAbortRef.current?.abort();
    activeAbortRef.current = null;
    setPersonaFilter(nextPersonaId);
    setResults([]);
    setTotalMatches(0);
    setHasMore(false);
    setError(null);
    setHasSearched(false);
    setLoading(false);
    setLoadingMore(false);
    setFailedImageKeys({});
  }, []);

  const handleStartIndexing = useCallback(async () => {
    if (startingIndex || semanticStatus?.isIndexing) return;
    setStartingIndex(true);
    setIndexActionError(null);
    try {
      const res = await startSemanticIndexing({ personaId: scopedPersonaId });
      wasIndexingRef.current = Boolean(res.isIndexing);
      updateSemanticStatus(
        {
          enabled: res.enabled,
          model: res.model,
          indexedCount: res.indexedCount,
          totalCount: res.totalCount,
          isIndexing: res.isIndexing,
          lastError: res.lastError ?? null,
        },
        scopedPersonaId
      );
    } catch (err) {
      setIndexActionError(
        err instanceof Error ? err.message : 'Could not start semantic indexing.'
      );
    } finally {
      setStartingIndex(false);
    }
  }, [scopedPersonaId, semanticStatus?.isIndexing, startingIndex, updateSemanticStatus]);

  const handleJump = useCallback(
    (item: MessageSearchResultItem) => {
      requestClose();
      onJumpToMessage(item.personaId, item.id);
    },
    [onJumpToMessage, requestClose]
  );

  const handleRecall = useCallback(
    async (item: MessageSearchResultItem) => {
      const key = `${item.personaId}::${item.id}`;
      if (recallingKey) return;
      setRecallingKey(key);
      try {
        await onRecallMessage(item);
      } finally {
        setRecallingKey((current) => (current === key ? null : current));
      }
    },
    [onRecallMessage, recallingKey]
  );

  const selectedPersonaName = useMemo(() => {
    if (personaFilter === 'all') return null;
    return personas.find((p) => p.id === personaFilter)?.name ?? null;
  }, [personaFilter, personas]);

  const semanticIndexedCount = semanticStatus?.indexedCount ?? 0;
  const semanticTotalCount = semanticStatus?.totalCount ?? 0;
  const semanticRemainingCount = computeUnindexedCount(semanticStatus);
  const semanticMicroBadge = formatUnindexedMicroBadge(semanticRemainingCount);
  const semanticAllIndexed =
    semanticTotalCount > 0 && semanticIndexedCount >= semanticTotalCount;
  const semanticProgressPct =
    semanticTotalCount > 0
      ? Math.min(100, Math.round((semanticIndexedCount / semanticTotalCount) * 100))
      : 0;

  const dialogExtraProps = { closedby: 'any' } as Record<string, string>;

  return (
    <>
    <dialog
      ref={dialogRef}
      {...dialogExtraProps}
      aria-labelledby={modalTitleId}
      data-testid="global-search-modal"
      onCancel={(event) => {
        if (lightboxImage !== null) {
          event.preventDefault();
        }
      }}
      onClose={() => {
        setLightboxImage(null);
        onClose();
      }}
      onPointerDown={handleDialogPointerDown}
      onPointerUp={handleDialogPointerUp}
      className="m-auto max-h-[86dvh] w-[calc(100vw-1.25rem)] max-w-[660px] flex-col overflow-hidden rounded-2xl border border-[#2A2C33] bg-elevated p-0 text-[#F2F3F5] shadow-[0_24px_80px_rgba(0,0,0,0.72)] backdrop:bg-black/70 backdrop:backdrop-blur-[3px] open:flex"
    >
      {isOpen && (
        <>
          {/* Search Input Header */}
          <header className="flex items-center gap-2 border-b border-hairline bg-sidebar px-3 py-2.5 sm:gap-2.5 sm:px-4 sm:py-3">
            <h2 id={modalTitleId} className="sr-only">
              {selectedPersonaName
                ? `Search ${selectedPersonaName}'s messages`
                : 'Search all messages'}
            </h2>
            {effectiveSearchMode === 'semantic' ? (
              <Sparkles className="h-4 w-4 shrink-0 text-[#9BA6FA]" aria-hidden="true" />
            ) : (
              <Search className="h-4 w-4 shrink-0 text-[#9BA6FA]" aria-hidden="true" />
            )}
            <input
              ref={inputRef}
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={
                effectiveSearchMode === 'semantic'
                  ? selectedPersonaName
                    ? `Describe a moment with ${selectedPersonaName}...`
                    : 'Describe a moment, topic, or feeling...'
                  : selectedPersonaName
                    ? `Search ${selectedPersonaName}'s full history...`
                    : 'Search messages across all personas...'
              }
              aria-label={
                effectiveSearchMode === 'semantic'
                  ? selectedPersonaName
                    ? `Semantic search in ${selectedPersonaName}`
                    : 'Semantic search across all personas'
                  : selectedPersonaName
                    ? `Search messages in ${selectedPersonaName}`
                    : 'Search messages across all personas'
              }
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
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline bg-sidebar/75 px-3 py-2 sm:px-4 sm:py-2.5">
            <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
              {semanticEnabled && (
                <div
                  role="group"
                  aria-label="Search mode"
                  data-testid="global-search-mode-toggle"
                  className="inline-flex items-center gap-0.5 rounded-lg border border-hairline bg-canvas p-0.5 text-xs font-medium"
                >
                  <button
                    type="button"
                    onClick={() => handleModeChange('keyword')}
                    aria-pressed={effectiveSearchMode === 'keyword'}
                    data-testid="global-search-mode-keyword"
                    className={`rounded-md px-2 py-0.5 transition-colors whitespace-nowrap ${
                      effectiveSearchMode === 'keyword'
                        ? 'bg-elevated-2 text-[#F2F3F5] shadow-xs'
                        : 'text-[#80848E] hover:text-[#DBDEE1]'
                    }`}
                  >
                    Keyword
                  </button>
                  <button
                    type="button"
                    onClick={() => handleModeChange('semantic')}
                    aria-pressed={effectiveSearchMode === 'semantic'}
                    data-testid="global-search-mode-semantic"
                    className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 transition-colors whitespace-nowrap ${
                      effectiveSearchMode === 'semantic'
                        ? 'bg-[#5865F2]/25 text-[#D8DCFF] shadow-xs'
                        : 'text-[#80848E] hover:text-[#DBDEE1]'
                    }`}
                  >
                    <Sparkles className="h-3 w-3" aria-hidden="true" />
                    <span>Semantic</span>
                    {semanticStatus?.isIndexing ? (
                      <Loader2
                        data-testid="semantic-tab-indexing-spinner"
                        className="h-2.5 w-2.5 shrink-0 animate-spin text-[#9BA6FA]"
                        aria-hidden="true"
                      />
                    ) : semanticMicroBadge ? (
                      <span
                        data-testid="semantic-tab-unindexed-badge"
                        title={`${formatMessageCount(semanticRemainingCount)} messages not yet semantically indexed`}
                        className="inline-flex shrink-0 items-center rounded-full bg-[#5865F2]/30 px-1.5 py-px font-mono text-[9px] font-semibold leading-none tabular-nums text-[#D8DCFF]"
                      >
                        {semanticMicroBadge}
                      </span>
                    ) : null}
                  </button>
                </div>
              )}

              <select
                value={personaFilter}
                onChange={(e) => handlePersonaFilterChange(e.target.value)}
                aria-label="Filter by persona"
                data-testid="global-search-persona-filter"
                className="h-7 max-w-[155px] rounded-lg border border-hairline bg-canvas px-2 text-xs font-medium text-[#DBDEE1] transition-colors hover:border-white/15 focus:border-[#5865F2]/60 focus:outline-none sm:max-w-[185px]"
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

          {/* Semantic Indexing Status Strip */}
          {semanticEnabled && effectiveSearchMode === 'semantic' && (
            <div
              data-testid="semantic-index-status-bar"
              className="border-b border-hairline bg-canvas/70 px-4 py-2"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex min-w-0 items-center gap-2 text-[#B5BAC1]">
                  <Database className="h-3.5 w-3.5 shrink-0 text-[#9BA6FA]" aria-hidden="true" />
                  <span className="font-mono text-[11px] tabular-nums">
                    Indexed {formatMessageCount(semanticIndexedCount)} /{' '}
                    {formatMessageCount(semanticTotalCount)}
                  </span>
                  {semanticStatus?.model && (
                    <span className="hidden truncate rounded bg-white/[0.05] px-1.5 py-0.5 font-mono text-[10px] text-[#80848E] sm:inline">
                      {semanticStatus.model}
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  {semanticStatus?.isIndexing ? (
                    <span
                      data-testid="semantic-indexing-indicator"
                      className="inline-flex h-6 items-center gap-1.5 rounded-lg border border-[#5865F2]/40 bg-[#5865F2]/15 px-2.5 text-[11px] font-medium text-[#D8DCFF] whitespace-nowrap"
                    >
                      <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                      <span>
                        Indexing{semanticTotalCount > 0 ? ` (${semanticProgressPct}%)` : '...'}
                      </span>
                    </span>
                  ) : semanticAllIndexed ? (
                    <span className="inline-flex h-6 items-center gap-1 rounded-lg border border-[#23A55A]/35 bg-[#23A55A]/15 px-2 text-[11px] font-medium text-[#7EE2A8] whitespace-nowrap">
                      <Check className="h-3 w-3" aria-hidden="true" />
                      <span>All indexed</span>
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void handleStartIndexing()}
                      disabled={startingIndex || semanticTotalCount === 0}
                      data-testid="semantic-index-history-btn"
                      className="inline-flex h-6 items-center gap-1.5 rounded-lg border border-[#5865F2]/45 bg-[#5865F2]/20 px-2.5 text-[11px] font-medium text-[#D8DCFF] transition-colors hover:bg-[#5865F2]/30 hover:text-white disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap"
                    >
                      {startingIndex ? (
                        <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                      ) : (
                        <Sparkles className="h-3 w-3" aria-hidden="true" />
                      )}
                      <span>
                        {semanticIndexedCount > 0 && semanticRemainingCount > 0
                          ? `Index History (+${formatMessageCount(semanticRemainingCount)})`
                          : 'Index History'}
                      </span>
                    </button>
                  )}
                </div>
              </div>

              {semanticStatus?.isIndexing && semanticTotalCount > 0 && (
                <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-white/[0.07]">
                  <div
                    className="h-full rounded-full bg-[#5865F2] transition-[width] duration-300"
                    style={{ width: `${Math.max(4, semanticProgressPct)}%` }}
                  />
                </div>
              )}

              {(indexActionError || (!semanticStatus?.isIndexing && semanticStatus?.lastError)) && (
                <p
                  role="alert"
                  className="mt-1.5 flex items-center gap-1.5 text-[11px] text-[#F2A679]"
                >
                  <AlertCircle className="h-3 w-3 shrink-0" aria-hidden="true" />
                  <span className="truncate">
                    {indexActionError ?? semanticStatus?.lastError}
                  </span>
                </p>
              )}
            </div>
          )}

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
              effectiveSearchMode === 'semantic' ? (
                <div className="flex h-full min-h-[200px] flex-col items-center justify-center gap-2.5 px-4 text-center">
                  <div className="flex h-10 w-10 items-center justify-center rounded-2xl border border-[#5865F2]/30 bg-[#5865F2]/10 text-[#9BA6FA]">
                    <Sparkles className="h-5 w-5" aria-hidden="true" />
                  </div>
                  <p className="text-sm font-medium text-[#DBDEE1]">
                    Find that moment by meaning
                  </p>
                  <p className="max-w-sm text-xs leading-relaxed text-[#80848E]">
                    Describe a topic, story, or feeling in your own words — no exact keyword
                    required.
                  </p>
                  {semanticIndexedCount === 0 &&
                    semanticTotalCount > 0 &&
                    !semanticStatus?.isIndexing && (
                      <button
                        type="button"
                        onClick={() => void handleStartIndexing()}
                        disabled={startingIndex}
                        className="mt-1 inline-flex h-8 items-center gap-1.5 rounded-full border border-[#5865F2]/50 bg-[#5865F2]/20 px-4 text-xs font-medium text-[#D8DCFF] transition-colors hover:bg-[#5865F2]/30 hover:text-white disabled:opacity-50"
                      >
                        {startingIndex ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                        ) : (
                          <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        <span>
                          Index History ({formatMessageCount(semanticTotalCount)} msgs)
                        </span>
                      </button>
                    )}
                </div>
              ) : (
                <div className="flex h-full min-h-[200px] flex-col items-center justify-center gap-2 px-4 text-center">
                  <div className="flex h-10 w-10 items-center justify-center rounded-2xl border border-hairline bg-sidebar text-[#9BA6FA]">
                    <Search className="h-5 w-5" aria-hidden="true" />
                  </div>
                  <p className="text-sm font-medium text-[#DBDEE1]">
                    {selectedPersonaName
                      ? `Search ${selectedPersonaName}'s full history`
                      : 'Search full conversation history'}
                  </p>
                  <p className="max-w-sm text-xs leading-relaxed text-[#80848E]">
                    Type at least {MIN_SEARCH_QUERY_LENGTH} characters to search across{' '}
                    {selectedPersonaName
                      ? isSyncedMode
                        ? `${selectedPersonaName}'s full synced Postgres history`
                        : `${selectedPersonaName}'s saved history`
                      : isSyncedMode
                        ? 'all synced Postgres history'
                        : 'all saved personas'}
                    , or toggle{' '}
                    <strong className="font-medium text-[#B5BAC1]">Has Image</strong> to browse
                    shared screenshots and photos.
                  </p>
                </div>
              )
            ) : loading && results.length === 0 ? (
              <div className="flex h-full min-h-[200px] items-center justify-center gap-2 text-xs text-[#8B909A]">
                <Loader2 className="h-4 w-4 animate-spin text-[#9BA6FA]" aria-hidden="true" />
                <span>
                  {effectiveSearchMode === 'semantic'
                    ? 'Matching meaning across history...'
                    : 'Searching history...'}
                </span>
              </div>
            ) : results.length === 0 && hasSearched ? (
              <div className="flex h-full min-h-[200px] flex-col items-center justify-center gap-2 px-4 text-center">
                <p className="text-sm font-medium text-[#B5BAC1]">
                  {effectiveSearchMode === 'semantic' && semanticIndexedCount === 0
                    ? 'No messages indexed yet'
                    : 'No matching messages found'}
                </p>
                <p className="max-w-sm text-xs text-[#6E737E]">
                  {effectiveSearchMode === 'semantic'
                    ? semanticIndexedCount === 0
                      ? 'Click Index History above to embed your conversations for semantic search.'
                      : 'Try phrasing the idea differently or broadening your persona / speaker filters.'
                    : 'Try a shorter keyword or broaden your persona / speaker filters.'}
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
                  const showMatchBadge =
                    effectiveSearchMode === 'semantic' && typeof item.matchPercent === 'number';
                  const itemKey = `${item.personaId}::${item.id}`;
                  const isRecalling = recallingKey === itemKey;
                  const isDuplexLocked = duplexLockedPersonaId === item.personaId;
                  const showThumbnail = Boolean(item.imageUrl && !failedImageKeys[itemKey]);
                  const parsedCreatedAtMs = Date.parse(item.createdAt);
                  const timestampMs = Number.isFinite(parsedCreatedAtMs)
                    ? parsedCreatedAtMs
                    : Date.now();

                  return (
                    <div
                      key={itemKey}
                      role="group"
                      data-testid={`global-search-result-${item.id}`}
                      className="group flex w-full items-start gap-2.5 rounded-xl border border-hairline bg-sidebar/80 px-2.5 py-2.5 text-left transition-colors hover:border-[#5865F2]/40 hover:bg-elevated-2/85 sm:gap-3 sm:px-3"
                    >
                      <div className="flex min-w-0 flex-1 items-start gap-2.5 sm:gap-3">
                        <button
                          type="button"
                          onClick={() => handleJump(item)}
                          aria-label={`Jump to message from ${item.personaName}`}
                          className="mt-0.5 shrink-0 rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2]"
                        >
                          <PersonaAvatar
                            name={item.personaName}
                            avatarColor={item.personaAvatar.color}
                            avatarIcon={item.personaAvatar.icon}
                            avatarImageUrl={item.personaAvatar.imageUrl}
                            size="sm"
                            showRing={false}
                          />
                        </button>

                        <div className="min-w-0 flex-1">
                          <button
                            type="button"
                            onClick={() => handleJump(item)}
                            className="block w-full min-w-0 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2]"
                          >
                            <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs">
                              <span className="truncate font-semibold text-[#F2F3F5]">
                                {item.personaName}
                              </span>
                              <span aria-hidden="true" className="text-white/20">
                                ·
                              </span>
                              <span
                                style={
                                  isModel
                                    ? { color: getReadablePersonaAccentColor(item.personaAvatar.color) }
                                    : undefined
                                }
                                className={`font-medium ${isModel ? '' : 'text-[#57F287]'}`}
                              >
                                {speakerLabel}
                              </span>
                              {showMatchBadge && (
                                <span
                                  data-testid={`semantic-match-badge-${item.id}`}
                                  className={`inline-flex items-center rounded-full border px-1.5 py-0.5 font-mono text-[10px] font-medium tabular-nums ${
                                    (item.matchPercent ?? 0) >= 70
                                      ? 'border-[#23A55A]/35 bg-[#23A55A]/15 text-[#7EE2A8]'
                                      : 'border-[#5865F2]/35 bg-[#5865F2]/15 text-[#C5CCFF]'
                                  }`}
                                >
                                  {item.matchPercent}% match
                                </span>
                              )}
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
                          </button>

                          {showThumbnail && item.imageUrl && (
                            <button
                              type="button"
                              onClick={() =>
                                setLightboxImage({
                                  src: item.imageUrl!,
                                  captionLabel: snippet.snippet || 'Shared image',
                                  speakerLabel: `${item.personaName} · ${speakerLabel}`,
                                  timestampMs,
                                })
                              }
                              aria-label={`View image from ${item.personaName}`}
                              title="Click to enlarge image"
                              data-testid={`global-search-thumb-${item.id}`}
                              className="mt-2 block h-12 w-20 shrink-0 overflow-hidden rounded-lg border border-hairline bg-canvas transition-all hover:border-[#5865F2]/70 hover:ring-2 hover:ring-[#5865F2]/30 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] sm:h-14 sm:w-24"
                            >
                              <img
                                src={item.imageUrl}
                                alt={snippet.snippet || 'Shared message image'}
                                loading="lazy"
                                decoding="async"
                                onError={() => {
                                  setFailedImageKeys((prev) =>
                                    prev[itemKey] ? prev : { ...prev, [itemKey]: true }
                                  );
                                }}
                                className="h-full w-full object-cover"
                              />
                            </button>
                          )}
                        </div>
                      </div>

                      <div className="mt-0.5 flex shrink-0 flex-col items-end gap-1.5 sm:mt-1 sm:flex-row sm:items-center">
                        {!isDuplexLocked && (
                          <button
                            type="button"
                            onClick={() => void handleRecall(item)}
                            disabled={Boolean(recallingKey)}
                            aria-label={`Recall message from ${item.personaName}`}
                            title="Stage this moment as recall context"
                            data-testid={`global-search-recall-${item.id}`}
                            className="inline-flex items-center gap-1 rounded-lg border border-hairline bg-elevated px-2 py-1 text-[11px] font-medium text-[#C5CCFF] transition-colors hover:border-[#5865F2]/55 hover:bg-[#5865F2]/25 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] disabled:cursor-wait disabled:opacity-60 whitespace-nowrap"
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
                          onClick={() => handleJump(item)}
                          aria-label={`Jump to message in ${item.personaName}`}
                          data-testid={`global-search-jump-${item.id}`}
                          className="inline-flex items-center gap-1 rounded-lg border border-hairline bg-elevated px-2 py-1 text-[11px] font-medium text-[#B5BAC1] transition-colors hover:border-[#5865F2]/50 hover:bg-[#5865F2]/20 hover:text-white group-hover:border-[#5865F2]/40 group-hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] whitespace-nowrap"
                        >
                          <CornerDownRight className="h-3 w-3" aria-hidden="true" />
                          <span>Jump</span>
                        </button>
                      </div>
                    </div>
                  );
                })}

                {hasMore && effectiveSearchMode === 'keyword' && (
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

    <TranscriptImageLightbox
      image={lightboxImage}
      onClose={() => setLightboxImage(null)}
    />
    </>
  );
}
