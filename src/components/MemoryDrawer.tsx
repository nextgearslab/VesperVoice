import {
  ArrowLeft,
  ArrowRight,
  Brain,
  Calendar,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Clock,
  Copy,
  CornerDownRight,
  Download,
  FileJson,
  FileText,
  Globe,
  History,
  Loader2,
  Pencil,
  Pin,
  Plus,
  RotateCcw,
  Save,
  Search,
  Sparkles,
  Sun,
  Trash2,
  User,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import {
  buildMemoryExportFilename,
  buildMemoryExportPayload,
  downloadBackupJson,
  downloadBlobFile,
} from '../utils/backupTransfer';
import { splitTextByHighlightQuery } from '../utils/captions';
import {
  formatPersonaMemoryMarkdownExport,
  sanitizeMemoryExportFilename,
} from '../utils/markdownExport';
import {
  addMemoryBulletItem,
  addMemoryItem,
  buildMemoryInjectionPreview,
  countWords,
  DEFAULT_MAX_INJECTED_SUMMARIES,
  filterAndSortPersonaMemoryItems,
  filterCallSummaries,
  filterGlobalMemoryItems,
  findMatchingAboutYouFields,
  formatBirthdayFact,
  formatCallJournalDuration,
  formatMemoryItemDisplayMeta,
  hasAboutYouProfileContent,
  MAX_ABOUT_YOU_FIELD_CHARS,
  MAX_GLOBAL_MEMORY_CHARS,
  MAX_MEMORY_ITEM_CHARS,
  MAX_PERSONA_MEMORY_CHARS,
  MAX_PERSONA_MEMORY_WORDS,
  parseBirthdayInput,
  parseMemoryBulletItems,
  partitionCallSummaryBuckets,
  removeMemoryBulletItem,
  removeMemoryItemById,
  resolveCallSummaryJumpState,
  resolveClientTimeZone,
  resolveMemoryItems,
  sanitizeAboutYouProfile,
  syncAboutYouToGlobalMemory,
  togglePinMemoryItemById,
  updateMemoryBulletItem,
  updateMemoryItemTextById,
} from '../utils/memoryHelpers';
import type {
  AboutYouProfile,
  CallSummaryEntry,
  FilteredCallSummaryItem,
  GlobalMemoryState,
  MemoryItem,
  PersonaMemoryFilterMode,
  PersonaMemorySortMode,
  PersonaMemoryState,
} from '../utils/memoryHelpers';
import {
  formatSnapshotTimestamp,
  getLatestSnapshotDropSummary,
  getSnapshotReasonMeta,
  MAX_MEMORY_SNAPSHOTS,
} from '../utils/memoryHistory';
import type { PersonaMemorySnapshot } from '../utils/memoryHistory';
import {
  deriveMidCallRefreshDisplay,
  formatLastWipeSummary,
  formatLatestCoveredSummaryClock,
  formatShortClockTime,
} from '../utils/callContextStatus';
import type { LiveCompressionStats } from '../utils/callContextStatus';
import {
  formatCallEndRecapTooltip,
  getCallEndRecapBadgeLabel,
} from '../utils/callEndReason';
import {
  createEmptyTodayArcState,
  resolveActiveTodayArc,
} from '../utils/todayArc';
import type {
  PersonaTodayArcState,
  TodayArcMidCallRefreshStatus,
} from '../utils/todayArc';
import type { Persona } from '../utils/personaStorage';

type MemoryTab = 'persona' | 'global' | 'today' | 'summaries';

type InlineEditTarget =
  | { layer: 'persona'; id: string }
  | { layer: 'global'; index: number };

function hasActiveTextSelection(): boolean {
  if (typeof window === 'undefined' || typeof window.getSelection !== 'function') {
    return false;
  }
  const selection = window.getSelection();
  return Boolean(selection && !selection.isCollapsed && selection.toString().trim().length > 0);
}

function autoSizeInlineTextarea(el: HTMLTextAreaElement | null): void {
  if (!el) return;
  el.style.height = 'auto';
  el.style.height = `${Math.min(144, Math.max(30, el.scrollHeight))}px`;
}

interface MemoryDrawerProps {
  isOpen: boolean;
  persona: Persona;
  globalMemory: GlobalMemoryState;
  personaMemory: PersonaMemoryState;
  summaries: CallSummaryEntry[];
  todayArc?: PersonaTodayArcState;
  todayArcEnabled?: boolean;
  todayArcMidCallRefreshEnabled?: boolean;
  liveArcRefreshStatus?: TodayArcMidCallRefreshStatus | null;
  liveCompressionStats?: LiveCompressionStats | null;
  hasActiveSessionDrift?: boolean;
  isActivePersonaDuplex?: boolean;
  snapshots?: PersonaMemorySnapshot[];
  isLoadingHistory?: boolean;
  isActivePersonaInCall?: boolean;
  activeCallStartedAtMs?: number | null;
  isConsolidating: boolean;
  canConsolidate: boolean;
  isLoading?: boolean;
  isSyncedMode: boolean;
  loadedCaptionIds?: ReadonlySet<string>;
  onClose: () => void;
  onSavePersonaMemory: (patch: {
    content?: string;
    items?: MemoryItem[];
    memoryEnabled?: boolean;
    autoUpdate?: boolean;
    useGlobalMemory?: boolean;
    injectRecaps?: boolean;
  }) => Promise<void>;
  onSaveGlobalMemory: (patch: {
    content?: string;
    profile?: AboutYouProfile;
  }) => Promise<void>;
  onDeleteSummary: (summaryId: string) => Promise<void>;
  onToggleTodayArcEnabled?: (enabled: boolean) => Promise<void> | void;
  onToggleTodayArcMidCallRefresh?: (enabled: boolean) => Promise<void> | void;
  onDeleteTodayArcBeat?: (beatId: string) => Promise<void>;
  onClearTodayArc?: () => Promise<void>;
  onConsolidateNow: () => Promise<void>;
  onRestoreSnapshot?: (snapshotId: string) => Promise<void>;
  onJumpToCallStart?: (personaId: string, startMessageId: string) => Promise<void> | void;
  onNotifyToast?: (message: string) => void;
}

function renderHighlightedText(text: string, query: string): ReactNode {
  if (!text) return null;
  if (!query.trim()) return text;
  const segments = splitTextByHighlightQuery(text, query);
  return segments.map((seg, idx) =>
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
  );
}

function profilesEqual(a: AboutYouProfile, b: AboutYouProfile): boolean {
  return (
    a.name.trim() === b.name.trim() &&
    a.birthdayOrAge.trim() === b.birthdayOrAge.trim() &&
    a.gender.trim() === b.gender.trim() &&
    a.location.trim() === b.location.trim() &&
    Boolean(a.syncToGlobalMemory) === Boolean(b.syncToGlobalMemory)
  );
}

export function MemoryDrawer({
  isOpen,
  persona,
  globalMemory,
  personaMemory,
  summaries,
  todayArc,
  todayArcEnabled = true,
  todayArcMidCallRefreshEnabled = false,
  liveArcRefreshStatus = null,
  liveCompressionStats = null,
  hasActiveSessionDrift = false,
  isActivePersonaDuplex = false,
  snapshots = [],
  isLoadingHistory = false,
  isActivePersonaInCall = false,
  activeCallStartedAtMs = null,
  isConsolidating,
  canConsolidate,
  isLoading = false,
  isSyncedMode,
  loadedCaptionIds,
  onClose,
  onSavePersonaMemory,
  onSaveGlobalMemory,
  onDeleteSummary,
  onToggleTodayArcEnabled,
  onToggleTodayArcMidCallRefresh,
  onDeleteTodayArcBeat,
  onClearTodayArc,
  onConsolidateNow,
  onRestoreSnapshot,
  onJumpToCallStart,
  onNotifyToast,
}: MemoryDrawerProps) {
  const [activeTab, setActiveTab] = useState<MemoryTab>('persona');
  const [personaDraft, setPersonaDraft] = useState(personaMemory.content);
  const [globalDraft, setGlobalDraft] = useState(globalMemory.content);
  const [profileDraft, setProfileDraft] = useState<AboutYouProfile>(() =>
    sanitizeAboutYouProfile(globalMemory.profile)
  );
  const [newPersonaItem, setNewPersonaItem] = useState('');
  const [newGlobalItem, setNewGlobalItem] = useState('');
  const [editPersonaRaw, setEditPersonaRaw] = useState(false);
  const [showPersonaHistory, setShowPersonaHistory] = useState(false);
  const [expandedSnapshotIds, setExpandedSnapshotIds] = useState<Record<string, boolean>>({});
  const [previewSnapshotIds, setPreviewSnapshotIds] = useState<Record<string, boolean>>({});
  const [confirmRestoreId, setConfirmRestoreId] = useState<string | null>(null);
  const [restoringSnapshotId, setRestoringSnapshotId] = useState<string | null>(null);
  const [editGlobalRaw, setEditGlobalRaw] = useState(false);
  const [savingPersona, setSavingPersona] = useState(false);
  const [savingGlobal, setSavingGlobal] = useState(false);
  const [savingProfile, setSavingProfile] = useState(false);
  const [savedPersonaFlash, setSavedPersonaFlash] = useState(false);
  const [savedGlobalFlash, setSavedGlobalFlash] = useState(false);
  const [profileFeedback, setProfileFeedback] = useState<string | null>(null);
  const [deletingSummaryId, setDeletingSummaryId] = useState<string | null>(null);
  const [deletingArcBeatId, setDeletingArcBeatId] = useState<string | null>(null);
  const [confirmClearTodayArc, setConfirmClearTodayArc] = useState(false);
  const [clearingTodayArc, setClearingTodayArc] = useState(false);
  const [inlineError, setInlineError] = useState<string | null>(null);
  const [inlineNotice, setInlineNotice] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [personaFilterMode, setPersonaFilterMode] = useState<PersonaMemoryFilterMode>('all');
  const [personaSortMode, setPersonaSortMode] = useState<PersonaMemorySortMode>('default');
  const [coveredByArcExpanded, setCoveredByArcExpanded] = useState(false);
  const [isInjectionPreviewOpen, setIsInjectionPreviewOpen] = useState(false);
  const [editingTarget, setEditingTarget] = useState<InlineEditTarget | null>(null);
  const [editingDraft, setEditingDraft] = useState('');
  const [editingHint, setEditingHint] = useState<string | null>(null);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const backdropMouseDownRef = useRef(false);
  const birthdayDatePickerRef = useRef<HTMLInputElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const inlineEditTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const exportMenuRef = useRef<HTMLDivElement | null>(null);
  const searchQueryRef = useRef(searchQuery);
  searchQueryRef.current = searchQuery;
  const isInlineEditingRef = useRef(false);
  isInlineEditingRef.current = editingTarget !== null;
  const isExportMenuOpenRef = useRef(false);
  isExportMenuOpenRef.current = exportMenuOpen;

  const savedProfile = useMemo(
    () => sanitizeAboutYouProfile(globalMemory.profile),
    [globalMemory.profile]
  );

  // Sync drafts when switching personas or when consolidation/hydration updates memory
  useEffect(() => {
    setPersonaDraft(personaMemory.content);
    setNewPersonaItem('');
    setEditPersonaRaw(false);
  }, [persona.id, personaMemory.content, personaMemory.updatedAt]);

  useEffect(() => {
    setSearchQuery('');
    setPersonaFilterMode('all');
    setPersonaSortMode('default');
    setCoveredByArcExpanded(false);
    setIsInjectionPreviewOpen(false);
    setShowPersonaHistory(false);
    setExpandedSnapshotIds({});
    setPreviewSnapshotIds({});
    setConfirmRestoreId(null);
    setConfirmClearTodayArc(false);
    setEditingTarget(null);
    setEditingDraft('');
    setEditingHint(null);
    setExportMenuOpen(false);
  }, [persona.id]);

  useEffect(() => {
    if (!exportMenuOpen) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (
        exportMenuRef.current &&
        !exportMenuRef.current.contains(event.target as Node)
      ) {
        setExportMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', handlePointerDown);
    return () => window.removeEventListener('mousedown', handlePointerDown);
  }, [exportMenuOpen]);

  useEffect(() => {
    setEditingTarget(null);
    setEditingDraft('');
    setEditingHint(null);
  }, [activeTab]);

  useEffect(() => {
    if (!editingTarget) return;
    const rafId = window.requestAnimationFrame(() => {
      const el = inlineEditTextareaRef.current;
      if (!el) return;
      el.focus();
      const endPos = el.value.length;
      try {
        el.setSelectionRange(endPos, endPos);
      } catch {
        // Ignore selection range errors on unsupported controls
      }
      autoSizeInlineTextarea(el);
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [editingTarget]);

  useEffect(() => {
    if (!confirmRestoreId) return;
    const timer = window.setTimeout(() => {
      setConfirmRestoreId((curr) => (curr === confirmRestoreId ? null : curr));
    }, 5000);
    return () => window.clearTimeout(timer);
  }, [confirmRestoreId]);

  useEffect(() => {
    if (!confirmClearTodayArc) return;
    const timer = window.setTimeout(() => {
      setConfirmClearTodayArc(false);
    }, 5000);
    return () => window.clearTimeout(timer);
  }, [confirmClearTodayArc]);

  useEffect(() => {
    setGlobalDraft(globalMemory.content);
    setProfileDraft(sanitizeAboutYouProfile(globalMemory.profile));
  }, [globalMemory.content, globalMemory.profile, globalMemory.updatedAt]);

  useEffect(() => {
    if (!isOpen) {
      setInlineError(null);
      setInlineNotice(null);
      setProfileFeedback(null);
      setSearchQuery('');
      setPersonaFilterMode('all');
      setPersonaSortMode('default');
      setCoveredByArcExpanded(false);
      setIsInjectionPreviewOpen(false);
      setShowPersonaHistory(false);
      setExpandedSnapshotIds({});
      setPreviewSnapshotIds({});
      setConfirmRestoreId(null);
      setConfirmClearTodayArc(false);
      setEditingTarget(null);
      setEditingDraft('');
      setEditingHint(null);
      setExportMenuOpen(false);
      return;
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (isExportMenuOpenRef.current) {
          e.preventDefault();
          setExportMenuOpen(false);
          return;
        }
        if (isInlineEditingRef.current) {
          e.preventDefault();
          setEditingTarget(null);
          setEditingDraft('');
          setEditingHint(null);
          return;
        }
        if (
          document.activeElement === searchInputRef.current &&
          searchQueryRef.current.length > 0
        ) {
          e.preventDefault();
          setSearchQuery('');
          return;
        }
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  const personaItems = useMemo(
    () =>
      resolveMemoryItems(personaMemory.items, personaMemory.content, personaMemory.updatedAt),
    [personaMemory.items, personaMemory.content, personaMemory.updatedAt]
  );
  const showPersonaCurationChips = personaItems.length >= 6;
  const effectiveFilterMode: PersonaMemoryFilterMode = showPersonaCurationChips
    ? personaFilterMode
    : 'all';
  const effectiveSortMode: PersonaMemorySortMode = showPersonaCurationChips
    ? personaSortMode
    : 'default';
  const pinnedPersonaItemCount = useMemo(
    () => personaItems.reduce((count, item) => count + (item.pinned ? 1 : 0), 0),
    [personaItems]
  );
  const unpinnedPersonaItemCount = personaItems.length - pinnedPersonaItemCount;
  const globalItems = useMemo(
    () => parseMemoryBulletItems(globalMemory.content),
    [globalMemory.content]
  );
  const filteredPersonaItems = useMemo(
    () =>
      filterAndSortPersonaMemoryItems(personaItems, {
        query: searchQuery,
        filterMode: effectiveFilterMode,
        sortMode: effectiveSortMode,
      }),
    [personaItems, searchQuery, effectiveFilterMode, effectiveSortMode]
  );
  const effectiveTodayArc = useMemo(
    () => todayArc ?? createEmptyTodayArcState(persona.id),
    [todayArc, persona.id]
  );
  const activeTodayArc = useMemo(
    () =>
      resolveActiveTodayArc(effectiveTodayArc, {
        now: new Date(),
        isInActiveCall: isActivePersonaInCall,
        callStartedAtMs: isActivePersonaInCall ? activeCallStartedAtMs : null,
      }),
    [activeCallStartedAtMs, effectiveTodayArc, isActivePersonaInCall]
  );
  const filteredTodayArcBeats = useMemo(() => {
    const newestFirst = activeTodayArc.beats.slice().reverse();
    const needle = searchQuery.trim().toLowerCase();
    if (!needle) return newestFirst;
    return newestFirst.filter(
      (beat) =>
        beat.summary.toLowerCase().includes(needle) ||
        beat.timeLabel.toLowerCase().includes(needle)
    );
  }, [activeTodayArc.beats, searchQuery]);
  const injectionPreview = useMemo(
    () =>
      buildMemoryInjectionPreview({
        now: new Date(),
        timeZone: resolveClientTimeZone(),
        memoryEnabled: personaMemory.memoryEnabled !== false,
        globalMemory: globalMemory.content,
        aboutYouProfile: globalMemory.profile,
        personaMemory: personaMemory.content,
        useGlobalMemory: personaMemory.useGlobalMemory,
        injectRecaps: personaMemory.injectRecaps,
        todayArcEnabled,
        todayArc: effectiveTodayArc,
        isInActiveCall: isActivePersonaInCall,
        callStartedAtMs: isActivePersonaInCall ? activeCallStartedAtMs : null,
        recentSummaries: summaries,
      }),
    [
      activeCallStartedAtMs,
      personaMemory.memoryEnabled,
      personaMemory.content,
      personaMemory.useGlobalMemory,
      personaMemory.injectRecaps,
      todayArcEnabled,
      effectiveTodayArc,
      isActivePersonaInCall,
      globalMemory.content,
      globalMemory.profile,
      summaries,
    ]
  );
  const injectedSummaryIdSet = useMemo(
    () => new Set(injectionPreview.injectedSummaryIds),
    [injectionPreview.injectedSummaryIds]
  );
  const excludedByArcSummaryIdSet = useMemo(
    () => new Set(injectionPreview.excludedByTodayArcSummaryIds),
    [injectionPreview.excludedByTodayArcSummaryIds]
  );
  const filteredGlobalItems = useMemo(
    () => filterGlobalMemoryItems(globalItems, searchQuery),
    [globalItems, searchQuery]
  );
  const matchedAboutYouFields = useMemo(
    () => findMatchingAboutYouFields(profileDraft, searchQuery),
    [profileDraft, searchQuery]
  );
  const matchedAboutYouFieldSet = useMemo(
    () => new Set(matchedAboutYouFields),
    [matchedAboutYouFields]
  );
  const filteredSummaries = useMemo(
    () => filterCallSummaries(summaries, searchQuery),
    [summaries, searchQuery]
  );
  const summaryBuckets = useMemo(
    () =>
      partitionCallSummaryBuckets(
        filteredSummaries,
        injectedSummaryIdSet,
        excludedByArcSummaryIdSet
      ),
    [filteredSummaries, injectedSummaryIdSet, excludedByArcSummaryIdSet]
  );
  const missingProfileSyncPreview = useMemo(
    () => syncAboutYouToGlobalMemory(globalMemory.content, profileDraft),
    [globalMemory.content, profileDraft]
  );
  const birthdayFactPreview = useMemo(
    () => formatBirthdayFact(profileDraft.birthdayOrAge),
    [profileDraft.birthdayOrAge]
  );
  const parsedBirthdayPreview = useMemo(
    () => parseBirthdayInput(profileDraft.birthdayOrAge),
    [profileDraft.birthdayOrAge]
  );
  const latestDropSummary = useMemo(
    () => getLatestSnapshotDropSummary(snapshots),
    [snapshots]
  );

  if (!isOpen) {
    return null;
  }

  const memoryEnabled = personaMemory.memoryEnabled !== false;
  const personaDirty = personaDraft.trim() !== personaMemory.content.trim();
  const globalDirty = globalDraft.trim() !== globalMemory.content.trim();
  const profileDirty = !profilesEqual(profileDraft, savedProfile);
  const personaWordCount = countWords(editPersonaRaw ? personaDraft : personaMemory.content);
  const hasProfileValues = hasAboutYouProfileContent(profileDraft);
  const pendingProfileSyncCount =
    missingProfileSyncPreview.addedItems.length + missingProfileSyncPreview.updatedItems.length;
  const hasPendingProfileSync = missingProfileSyncPreview.changed;
  const trimmedSearch = searchQuery.trim();
  const isFiltering = trimmedSearch.length > 0;
  const isRawEditorActive =
    (activeTab === 'persona' && editPersonaRaw) || (activeTab === 'global' && editGlobalRaw);
  const isPersonaHistoryActive = activeTab === 'persona' && showPersonaHistory;

  const searchPlaceholder =
    activeTab === 'persona'
      ? 'Search persona memories...'
      : activeTab === 'global'
        ? 'Search global memories...'
        : activeTab === 'today'
          ? "Search Today's Arc beats..."
          : 'Search call recaps...';

  const activeSearchCountLabel =
    activeTab === 'persona'
      ? `${filteredPersonaItems.length} of ${personaItems.length}`
      : activeTab === 'global'
        ? `${filteredGlobalItems.length} of ${globalItems.length}${
            matchedAboutYouFields.length > 0 ? ' + Profile' : ''
          }`
        : activeTab === 'today'
          ? `${filteredTodayArcBeats.length} of ${activeTodayArc.beats.length}`
          : `${filteredSummaries.length} of ${summaries.length}`;

  const handleClearSearch = () => {
    setSearchQuery('');
    searchInputRef.current?.focus();
  };

  const flashNotice = (msg: string) => {
    setInlineNotice(msg);
    window.setTimeout(() => {
      setInlineNotice((curr) => (curr === msg ? null : curr));
    }, 2400);
  };

  const handleExportMemoryMarkdown = () => {
    const now = new Date();
    const timeZone = resolveClientTimeZone();
    const includeGlobal = personaMemory.useGlobalMemory || activeTab === 'global';
    const markdown = formatPersonaMemoryMarkdownExport({
      persona: {
        id: persona.id,
        name: persona.name,
        voiceName: persona.voiceName,
        mode: persona.mode,
      },
      exportedAt: now,
      timeZone,
      includeGlobalMemory: includeGlobal,
      aboutYouProfile: includeGlobal ? globalMemory.profile : null,
      globalMemoryContent: includeGlobal ? globalMemory.content : null,
      personaMemory: {
        content: personaMemory.content,
        items: personaMemory.items,
        updatedAt: personaMemory.updatedAt,
      },
      todayArc: effectiveTodayArc,
      isInActiveCall: isActivePersonaInCall,
      callStartedAtMs: isActivePersonaInCall ? activeCallStartedAtMs : null,
      callSummaries: summaries,
    });
    const filename = sanitizeMemoryExportFilename(persona.name, now, timeZone);
    downloadBlobFile(filename, new Blob([markdown], { type: 'text/markdown;charset=utf-8' }));
    setExportMenuOpen(false);
    flashNotice(`Exported ${filename}`);
    onNotifyToast?.(`Exported ${persona.name}'s Living Memory to ${filename}`);
  };

  const handleExportMemoryJson = () => {
    const now = new Date();
    const includeGlobal = personaMemory.useGlobalMemory || activeTab === 'global';
    const payload = buildMemoryExportPayload({
      persona: {
        id: persona.id,
        name: persona.name,
        voiceName: persona.voiceName,
        mode: persona.mode,
      },
      personaMemory,
      todayArc: effectiveTodayArc,
      callSummaries: summaries,
      includeGlobalMemory: includeGlobal,
      globalMemory: includeGlobal ? globalMemory : null,
      now,
    });
    const filename = buildMemoryExportFilename(persona.name, now);
    downloadBackupJson(filename, payload);
    setExportMenuOpen(false);
    flashNotice(`Exported ${filename}`);
    onNotifyToast?.(`Exported ${persona.name}'s Living Memory to ${filename}`);
  };

  const handleSavePersonaRawClick = async () => {
    setSavingPersona(true);
    setInlineError(null);
    try {
      await onSavePersonaMemory({ content: personaDraft });
      setSavedPersonaFlash(true);
      setEditPersonaRaw(false);
      window.setTimeout(() => setSavedPersonaFlash(false), 1600);
    } catch (err) {
      setInlineError(err instanceof Error ? err.message : 'Failed to save persona memory.');
    } finally {
      setSavingPersona(false);
    }
  };

  const handleAddPersonaItem = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = newPersonaItem.trim();
    if (!trimmed) return;
    setInlineError(null);
    const result = addMemoryItem(personaItems, trimmed);
    if (result.duplicate) {
      flashNotice('That memory item is already saved.');
      setNewPersonaItem('');
      return;
    }
    if (!result.added) return;
    setSavingPersona(true);
    try {
      await onSavePersonaMemory({ items: result.items, content: result.content });
      setNewPersonaItem('');
    } catch (err) {
      setInlineError(err instanceof Error ? err.message : 'Failed to add memory item.');
    } finally {
      setSavingPersona(false);
    }
  };

  const cancelInlineEdit = () => {
    setEditingTarget(null);
    setEditingDraft('');
    setEditingHint(null);
  };

  const startInlineEditPersona = (item: MemoryItem) => {
    if (savingPersona) return;
    setInlineError(null);
    setEditingHint(null);
    setEditingTarget({ layer: 'persona', id: item.id });
    setEditingDraft(item.text);
  };

  const startInlineEditGlobal = (index: number, text: string) => {
    if (savingGlobal) return;
    setInlineError(null);
    setEditingHint(null);
    setEditingTarget({ layer: 'global', index });
    setEditingDraft(text);
  };

  const handleSaveInlinePersonaEdit = async (itemId: string) => {
    if (savingPersona) return;
    setInlineError(null);
    const result = updateMemoryItemTextById(personaItems, itemId, editingDraft);
    if (result.empty) {
      setEditingHint('Bullet cannot be empty — press Esc or Cancel to discard.');
      inlineEditTextareaRef.current?.focus();
      return;
    }
    if (result.duplicate) {
      setEditingHint('Another memory item already has this exact text.');
      inlineEditTextareaRef.current?.focus();
      return;
    }
    if (result.unchanged || !result.updated) {
      cancelInlineEdit();
      return;
    }
    setSavingPersona(true);
    try {
      await onSavePersonaMemory({ items: result.items, content: result.content });
      cancelInlineEdit();
    } catch (err) {
      setInlineError(err instanceof Error ? err.message : 'Failed to save memory edit.');
    } finally {
      setSavingPersona(false);
    }
  };

  const handleSaveInlineGlobalEdit = async (index: number) => {
    if (savingGlobal) return;
    setInlineError(null);
    const result = updateMemoryBulletItem(
      globalMemory.content,
      index,
      editingDraft,
      MAX_GLOBAL_MEMORY_CHARS
    );
    if (result.empty) {
      setEditingHint('Bullet cannot be empty — press Esc or Cancel to discard.');
      inlineEditTextareaRef.current?.focus();
      return;
    }
    if (result.duplicate) {
      setEditingHint('Another global memory item already has this exact text.');
      inlineEditTextareaRef.current?.focus();
      return;
    }
    if (result.unchanged || !result.updated) {
      cancelInlineEdit();
      return;
    }
    setSavingGlobal(true);
    try {
      await onSaveGlobalMemory({ content: result.content });
      cancelInlineEdit();
    } catch (err) {
      setInlineError(err instanceof Error ? err.message : 'Failed to save global memory edit.');
    } finally {
      setSavingGlobal(false);
    }
  };

  const handleRemovePersonaItem = async (itemId: string) => {
    if (editingTarget?.layer === 'persona' && editingTarget.id === itemId) {
      cancelInlineEdit();
    }
    setSavingPersona(true);
    setInlineError(null);
    try {
      const result = removeMemoryItemById(personaItems, itemId);
      if (!result.removed) return;
      await onSavePersonaMemory({ items: result.items, content: result.content });
    } catch (err) {
      setInlineError(err instanceof Error ? err.message : 'Failed to remove memory item.');
    } finally {
      setSavingPersona(false);
    }
  };

  const handleTogglePinPersonaItem = async (itemId: string) => {
    setSavingPersona(true);
    setInlineError(null);
    try {
      const result = togglePinMemoryItemById(personaItems, itemId);
      if (!result.toggled) return;
      await onSavePersonaMemory({ items: result.items, content: result.content });
    } catch (err) {
      setInlineError(err instanceof Error ? err.message : 'Failed to update pin state.');
    } finally {
      setSavingPersona(false);
    }
  };

  const handleSaveGlobalRawClick = async () => {
    setSavingGlobal(true);
    setInlineError(null);
    try {
      await onSaveGlobalMemory({ content: globalDraft });
      setSavedGlobalFlash(true);
      setEditGlobalRaw(false);
      window.setTimeout(() => setSavedGlobalFlash(false), 1600);
    } catch (err) {
      setInlineError(err instanceof Error ? err.message : 'Failed to save global memory.');
    } finally {
      setSavingGlobal(false);
    }
  };

  const handleAddGlobalItem = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = newGlobalItem.trim();
    if (!trimmed) return;
    setInlineError(null);
    const result = addMemoryBulletItem(globalMemory.content, trimmed, MAX_GLOBAL_MEMORY_CHARS);
    if (result.duplicate) {
      flashNotice('That global memory item is already saved.');
      setNewGlobalItem('');
      return;
    }
    if (!result.added) return;
    setSavingGlobal(true);
    try {
      await onSaveGlobalMemory({ content: result.content });
      setNewGlobalItem('');
    } catch (err) {
      setInlineError(err instanceof Error ? err.message : 'Failed to add global memory item.');
    } finally {
      setSavingGlobal(false);
    }
  };

  const handleRemoveGlobalItem = async (index: number) => {
    if (editingTarget?.layer === 'global' && editingTarget.index === index) {
      cancelInlineEdit();
    }
    setSavingGlobal(true);
    setInlineError(null);
    try {
      const nextContent = removeMemoryBulletItem(
        globalMemory.content,
        index,
        MAX_GLOBAL_MEMORY_CHARS
      );
      await onSaveGlobalMemory({ content: nextContent });
    } catch (err) {
      setInlineError(err instanceof Error ? err.message : 'Failed to remove global memory item.');
    } finally {
      setSavingGlobal(false);
    }
  };

  const handleSaveAboutYouProfile = async (forceCopyToGlobal = false) => {
    setSavingProfile(true);
    setInlineError(null);
    try {
      const cleanProfile = sanitizeAboutYouProfile(profileDraft);
      const shouldCopy = forceCopyToGlobal || Boolean(cleanProfile.syncToGlobalMemory);
      if (shouldCopy) {
        const synced = syncAboutYouToGlobalMemory(globalMemory.content, cleanProfile);
        await onSaveGlobalMemory({
          profile: cleanProfile,
          ...(synced.changed ? { content: synced.content } : {}),
        });
        const totalSynced = synced.addedItems.length + synced.updatedItems.length;
        const feedback =
          synced.updatedItems.length > 0 && synced.addedItems.length === 0
            ? `Saved · updated ${synced.updatedItems.length} ${synced.updatedItems.length === 1 ? 'item' : 'items'} in Global Memory`
            : totalSynced > 0
              ? `Saved · synced ${totalSynced} ${totalSynced === 1 ? 'item' : 'items'} to Global Memory`
              : synced.changed
                ? 'Saved · cleaned up duplicates in Global Memory'
                : forceCopyToGlobal
                  ? 'Already up to date in Global Memory'
                  : 'Profile saved';
        setProfileFeedback(feedback);
        window.setTimeout(() => {
          setProfileFeedback((curr) => (curr === feedback ? null : curr));
        }, 2400);
      } else {
        await onSaveGlobalMemory({ profile: cleanProfile });
        setProfileFeedback('Profile saved');
        window.setTimeout(() => {
          setProfileFeedback((curr) => (curr === 'Profile saved' ? null : curr));
        }, 2000);
      }
    } catch (err) {
      setInlineError(err instanceof Error ? err.message : 'Failed to save About You profile.');
    } finally {
      setSavingProfile(false);
    }
  };

  const handleToggleMemoryEnabled = async () => {
    setInlineError(null);
    try {
      await onSavePersonaMemory({ memoryEnabled: !memoryEnabled });
    } catch (err) {
      setInlineError(err instanceof Error ? err.message : 'Failed to update preference.');
    }
  };

  const handleToggleAutoUpdate = async () => {
    if (!memoryEnabled) return;
    setInlineError(null);
    try {
      await onSavePersonaMemory({ autoUpdate: !personaMemory.autoUpdate });
    } catch (err) {
      setInlineError(err instanceof Error ? err.message : 'Failed to update preference.');
    }
  };

  const handleToggleUseGlobal = async () => {
    if (!memoryEnabled) return;
    setInlineError(null);
    try {
      await onSavePersonaMemory({ useGlobalMemory: !personaMemory.useGlobalMemory });
    } catch (err) {
      setInlineError(err instanceof Error ? err.message : 'Failed to update preference.');
    }
  };

  const handleToggleInjectRecaps = async () => {
    if (!memoryEnabled) return;
    setInlineError(null);
    try {
      await onSavePersonaMemory({ injectRecaps: !personaMemory.injectRecaps });
    } catch (err) {
      setInlineError(err instanceof Error ? err.message : 'Failed to update preference.');
    }
  };

  const handleConsolidateClick = async () => {
    setInlineError(null);
    try {
      await onConsolidateNow();
    } catch (err) {
      setInlineError(err instanceof Error ? err.message : 'Memory consolidation failed.');
    }
  };

  const handleDeleteSummaryClick = async (summaryId: string) => {
    setDeletingSummaryId(summaryId);
    setInlineError(null);
    try {
      await onDeleteSummary(summaryId);
    } catch (err) {
      setInlineError(err instanceof Error ? err.message : 'Could not delete call summary.');
    } finally {
      setDeletingSummaryId(null);
    }
  };

  const handleToggleTodayArcClick = async () => {
    if (!memoryEnabled || !onToggleTodayArcEnabled) return;
    setInlineError(null);
    try {
      await onToggleTodayArcEnabled(!todayArcEnabled);
    } catch (err) {
      setInlineError(err instanceof Error ? err.message : "Failed to update Today's Arc preference.");
    }
  };

  const handleToggleTodayArcMidCallRefreshClick = async () => {
    if (!memoryEnabled || !todayArcEnabled || !onToggleTodayArcMidCallRefresh) return;
    setInlineError(null);
    try {
      await onToggleTodayArcMidCallRefresh(!todayArcMidCallRefreshEnabled);
    } catch (err) {
      setInlineError(
        err instanceof Error ? err.message : 'Failed to update Mid-call refresh preference.'
      );
    }
  };

  const handleDeleteTodayArcBeatClick = async (beatId: string) => {
    if (!onDeleteTodayArcBeat) return;
    setDeletingArcBeatId(beatId);
    setInlineError(null);
    try {
      await onDeleteTodayArcBeat(beatId);
    } catch (err) {
      setInlineError(err instanceof Error ? err.message : "Could not delete Today's Arc beat.");
    } finally {
      setDeletingArcBeatId(null);
    }
  };

  const handleClearTodayArcClick = async () => {
    if (!onClearTodayArc) return;
    if (!confirmClearTodayArc) {
      setConfirmClearTodayArc(true);
      return;
    }
    setConfirmClearTodayArc(false);
    setClearingTodayArc(true);
    setInlineError(null);
    try {
      await onClearTodayArc();
      flashNotice("Cleared Today's Arc for this persona.");
    } catch (err) {
      setInlineError(err instanceof Error ? err.message : "Could not clear Today's Arc.");
    } finally {
      setClearingTodayArc(false);
    }
  };

  const handleTogglePersonaHistory = () => {
    setInlineError(null);
    setConfirmRestoreId(null);
    cancelInlineEdit();
    setShowPersonaHistory((prev) => {
      const next = !prev;
      if (next) {
        setEditPersonaRaw(false);
        if (snapshots.length > 0 && snapshots[0].removedCount > 0) {
          setExpandedSnapshotIds((curr) => ({ ...curr, [snapshots[0].id]: true }));
        }
      }
      return next;
    });
  };

  const handleRestoreSnapshotClick = async (snapshotId: string) => {
    if (!onRestoreSnapshot) return;
    if (confirmRestoreId !== snapshotId) {
      setConfirmRestoreId(snapshotId);
      return;
    }
    setConfirmRestoreId(null);
    setRestoringSnapshotId(snapshotId);
    setInlineError(null);
    try {
      await onRestoreSnapshot(snapshotId);
      setShowPersonaHistory(false);
      flashNotice(
        isActivePersonaInCall
          ? 'Memory restored (previous state backed up). Applies on next call/reconnect or Text DM.'
          : 'Memory restored — previous state backed up in History.'
      );
    } catch (err) {
      setInlineError(err instanceof Error ? err.message : 'Failed to restore memory snapshot.');
    } finally {
      setRestoringSnapshotId(null);
    }
  };

  return (
    <div
      data-testid="memory-drawer-backdrop"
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
        aria-label="Living Memory"
        data-testid="memory-drawer"
        className="flex h-full w-full max-w-lg flex-col border-l border-hairline bg-sidebar text-[#F2F3F5] shadow-2xl"
      >
        {/* Header */}
        <div className="flex shrink-0 items-start justify-between gap-2 border-b border-hairline px-4 pt-[calc(1rem+env(safe-area-inset-top,0px))] pb-4 sm:items-center sm:gap-3 sm:px-5">
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            <Brain
              className={`h-4 w-4 shrink-0 ${memoryEnabled ? 'text-[#9BA6FA]' : 'text-[#F0B232]'}`}
              aria-hidden="true"
            />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="truncate text-sm font-semibold text-[#F2F3F5]">Living Memory</h2>
                <span className="inline-flex items-center gap-1 rounded-full border border-hairline bg-elevated px-2 py-0.5 text-[11px] font-medium text-[#B5BAC1]">
                  <span
                    className="h-2 w-2 rounded-full"
                    style={{ backgroundColor: persona.avatarColor }}
                    aria-hidden="true"
                  />
                  <span className="max-w-[110px] truncate">{persona.name}</span>
                </span>
                {!memoryEnabled && (
                  <span
                    data-testid="drawer-memory-off-badge"
                    className="inline-flex items-center rounded-full border border-[#F0B232]/45 bg-[#262014] px-2 py-0.5 text-[10px] font-semibold text-[#FCE4B3]"
                  >
                    Memory: Off
                  </span>
                )}
              </div>
              <p className="mt-0.5 text-[11px] text-[#80848E]">
                {memoryEnabled
                  ? `Injected automatically at Start Call · ${isSyncedMode ? 'Synced to account' : 'Saved locally'}`
                  : `Memory disabled for ${persona.name} · No injection or learning`}
              </p>
              <div
                data-testid="drawer-memory-flags"
                aria-label="Active memory injection flags"
                className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 font-mono text-[10px] leading-tight text-[#80848E]"
              >
                <span className={memoryEnabled ? 'text-[#7BF2A4]' : 'text-[#949BA4]'}>
                  Persona {memoryEnabled ? 'ON' : 'OFF'}
                </span>
                <span aria-hidden="true" className="text-white/20">
                  ·
                </span>
                <span
                  className={
                    memoryEnabled && personaMemory.useGlobalMemory
                      ? 'text-[#7BF2A4]'
                      : 'text-[#949BA4]'
                  }
                >
                  Global {memoryEnabled && personaMemory.useGlobalMemory ? 'ON' : 'OFF'}
                </span>
                <span aria-hidden="true" className="text-white/20">
                  ·
                </span>
                <span
                  className={
                    memoryEnabled && todayArcEnabled ? 'text-[#7BF2A4]' : 'text-[#949BA4]'
                  }
                >
                  Arc {memoryEnabled && todayArcEnabled ? 'ON' : 'OFF'}
                </span>
                <span aria-hidden="true" className="text-white/20">
                  ·
                </span>
                <span
                  className={
                    memoryEnabled && personaMemory.injectRecaps
                      ? 'text-[#7BF2A4]'
                      : 'text-[#949BA4]'
                  }
                >
                  Recaps {memoryEnabled && personaMemory.injectRecaps ? 'ON' : 'OFF'}
                </span>
              </div>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <div ref={exportMenuRef} className="relative">
              <button
                type="button"
                onClick={() => setExportMenuOpen((open) => !open)}
                aria-haspopup="menu"
                aria-expanded={exportMenuOpen}
                aria-label={`Export ${persona.name} Living Memory`}
                data-testid="memory-export-button"
                title="Export Persona Memory, Today's Arc, and Call Recaps"
                className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border px-2 text-xs font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-[#5865F2] sm:px-2.5 ${
                  exportMenuOpen
                    ? 'border-[#5865F2]/60 bg-[#5865F2]/20 text-[#E0E4FF]'
                    : 'border-hairline bg-elevated text-[#DBDEE1] hover:border-[#5865F2]/45 hover:bg-elevated-2 hover:text-white'
                }`}
              >
                <Download className="h-3.5 w-3.5 shrink-0 text-[#9BA6FA]" aria-hidden="true" />
                <span>Export</span>
              </button>

              {exportMenuOpen && (
                <div
                  role="menu"
                  aria-label="Export Living Memory"
                  data-testid="memory-export-menu"
                  className="absolute top-full right-0 z-40 mt-1.5 w-60 max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl border border-[#2F323C] bg-[#14161B] p-1 shadow-[0_14px_36px_rgba(0,0,0,0.65)] backdrop-blur-md"
                >
                  <button
                    type="button"
                    role="menuitem"
                    data-testid="memory-export-markdown"
                    onClick={handleExportMemoryMarkdown}
                    className="flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-white/[0.07] focus-visible:outline-2 focus-visible:outline-[#5865F2]"
                  >
                    <FileText
                      className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#9BA6FA]"
                      aria-hidden="true"
                    />
                    <span className="min-w-0">
                      <span className="block text-xs font-medium text-[#F2F3F5]">
                        Memory Dossier (.md)
                      </span>
                      <span className="mt-0.5 block text-[10.5px] leading-snug text-[#8B909A]">
                        Memories, Today&apos;s Arc &amp; recaps
                      </span>
                    </span>
                  </button>

                  <button
                    type="button"
                    role="menuitem"
                    data-testid="memory-export-json"
                    onClick={handleExportMemoryJson}
                    className="flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-white/[0.07] focus-visible:outline-2 focus-visible:outline-[#5865F2]"
                  >
                    <FileJson
                      className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#9BA6FA]"
                      aria-hidden="true"
                    />
                    <span className="min-w-0">
                      <span className="block text-xs font-medium text-[#F2F3F5]">
                        Memory Snapshot (.json)
                      </span>
                      <span className="mt-0.5 block text-[10.5px] leading-snug text-[#8B909A]">
                        Structured items, Today&apos;s Arc &amp; recaps
                      </span>
                    </span>
                  </button>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={onClose}
              aria-label="Close Living Memory"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[#949BA4] transition-colors hover:bg-elevated-2 hover:text-white focus-visible:outline-2 focus-visible:outline-[#5865F2]"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Tabs */}
        <div
          role="tablist"
          aria-label="Memory layers"
          className="grid shrink-0 grid-cols-4 gap-1 border-b border-hairline bg-sidebar px-2.5 py-2 sm:px-3"
        >
          <button
            type="button"
            role="tab"
            data-testid="memory-tab-persona"
            aria-selected={activeTab === 'persona'}
            onClick={() => setActiveTab('persona')}
            className={`inline-flex min-w-0 items-center justify-center gap-1 rounded-lg px-1 py-1.5 text-[11px] font-medium whitespace-nowrap transition-colors sm:px-1.5 sm:text-xs ${
              activeTab === 'persona'
                ? 'bg-[#23263A] text-[#E0E4FF] shadow-sm'
                : 'text-[#949BA4] hover:bg-elevated hover:text-[#F2F3F5]'
            }`}
          >
            <User className="hidden h-3 w-3 shrink-0 sm:inline-block" aria-hidden="true" />
            <span className="truncate">Persona</span>
            {personaItems.length > 0 && (
              <span className="shrink-0 rounded-full bg-elevated-2 px-1 py-0.5 font-mono text-[9.5px] leading-none tabular-nums text-[#DBDEE1] sm:px-1.5 sm:text-[10px]">
                {personaItems.length}
              </span>
            )}
          </button>

          <button
            type="button"
            role="tab"
            data-testid="memory-tab-global"
            aria-selected={activeTab === 'global'}
            onClick={() => setActiveTab('global')}
            className={`inline-flex min-w-0 items-center justify-center gap-1 rounded-lg px-1 py-1.5 text-[11px] font-medium whitespace-nowrap transition-colors sm:px-1.5 sm:text-xs ${
              activeTab === 'global'
                ? 'bg-[#23263A] text-[#E0E4FF] shadow-sm'
                : 'text-[#949BA4] hover:bg-elevated hover:text-[#F2F3F5]'
            }`}
          >
            <Globe className="hidden h-3 w-3 shrink-0 sm:inline-block" aria-hidden="true" />
            <span className="truncate">Global</span>
            {globalItems.length > 0 && (
              <span className="shrink-0 rounded-full bg-elevated-2 px-1 py-0.5 font-mono text-[9.5px] leading-none tabular-nums text-[#DBDEE1] sm:px-1.5 sm:text-[10px]">
                {globalItems.length}
              </span>
            )}
          </button>

          <button
            type="button"
            role="tab"
            data-testid="memory-tab-today"
            aria-selected={activeTab === 'today'}
            onClick={() => setActiveTab('today')}
            className={`inline-flex min-w-0 items-center justify-center gap-1 rounded-lg px-1 py-1.5 text-[11px] font-medium whitespace-nowrap transition-colors sm:px-1.5 sm:text-xs ${
              activeTab === 'today'
                ? 'bg-[#23263A] text-[#E0E4FF] shadow-sm'
                : 'text-[#949BA4] hover:bg-elevated hover:text-[#F2F3F5]'
            }`}
          >
            <Sun className="hidden h-3 w-3 shrink-0 sm:inline-block" aria-hidden="true" />
            <span className="truncate">Today</span>
            {activeTodayArc.beats.length > 0 && (
              <span className="shrink-0 rounded-full bg-elevated-2 px-1 py-0.5 font-mono text-[9.5px] leading-none tabular-nums text-[#DBDEE1] sm:px-1.5 sm:text-[10px]">
                {activeTodayArc.beats.length}
              </span>
            )}
          </button>

          <button
            type="button"
            role="tab"
            data-testid="memory-tab-recaps"
            aria-selected={activeTab === 'summaries'}
            onClick={() => setActiveTab('summaries')}
            className={`inline-flex min-w-0 items-center justify-center gap-1 rounded-lg px-1 py-1.5 text-[11px] font-medium whitespace-nowrap transition-colors sm:px-1.5 sm:text-xs ${
              activeTab === 'summaries'
                ? 'bg-[#23263A] text-[#E0E4FF] shadow-sm'
                : 'text-[#949BA4] hover:bg-elevated hover:text-[#F2F3F5]'
            }`}
          >
            <Clock className="hidden h-3 w-3 shrink-0 sm:inline-block" aria-hidden="true" />
            <span className="truncate">Recaps</span>
            {summaries.length > 0 && (
              <span className="shrink-0 rounded-full bg-elevated-2 px-1 py-0.5 font-mono text-[9.5px] leading-none tabular-nums text-[#DBDEE1] sm:px-1.5 sm:text-[10px]">
                {summaries.length}
              </span>
            )}
          </button>
        </div>

        {/* Unified Search / Filter Bar (hidden cleanly in Raw editor or History sub-view) */}
        {!isRawEditorActive && !isPersonaHistoryActive && (
          <div className="shrink-0 border-b border-hairline bg-sidebar px-4 py-2">
            <div className="flex h-8 w-full items-center gap-1.5 rounded-lg border border-hairline bg-canvas px-2.5 transition-colors focus-within:border-[#5865F2]">
              <Search
                className="h-3.5 w-3.5 shrink-0 text-[#6E737E]"
                aria-hidden="true"
              />
              <input
                ref={searchInputRef}
                type="text"
                inputMode="search"
                enterKeyHint="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                disabled={isLoading}
                placeholder={searchPlaceholder}
                aria-label="Filter living memory"
                data-testid="memory-search-input"
                className="min-w-0 flex-1 bg-transparent text-xs text-[#F2F3F5] placeholder-[#6D717A] focus:outline-none disabled:opacity-50"
              />
              {isFiltering && (
                <span
                  data-testid="memory-search-count"
                  aria-live="polite"
                  className="shrink-0 whitespace-nowrap rounded-md bg-elevated-2/90 px-1.5 py-0.5 font-mono text-[10px] leading-none tabular-nums text-[#B5BAC1]"
                >
                  {activeSearchCountLabel}
                </span>
              )}
              {searchQuery.length > 0 && (
                <button
                  type="button"
                  onClick={handleClearSearch}
                  aria-label="Clear memory search"
                  title="Clear search"
                  data-testid="memory-search-clear"
                  className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[#8B909A] transition-colors hover:bg-white/[0.08] hover:text-white focus-visible:outline-2 focus-visible:outline-[#5865F2]"
                >
                  <X className="h-3 w-3" aria-hidden="true" />
                </button>
              )}
            </div>
          </div>
        )}

        {/* Inline Error / Notice Banner */}
        {inlineError && (
          <div
            role="alert"
            className="mx-5 mt-3 rounded-lg border border-[#DA373C]/50 bg-[#2A1719] px-3 py-2 text-xs text-[#F8D0D2]"
          >
            {inlineError}
          </div>
        )}
        {inlineNotice && !inlineError && (
          <div
            role="status"
            className="mx-5 mt-3 rounded-lg border border-[#5865F2]/40 bg-[#1E2136] px-3 py-2 text-xs text-[#D8DCFF]"
          >
            {inlineNotice}
          </div>
        )}

        {/* Body */}
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4 safe-area-bottom">
          {isLoading ? (
            <div className="flex h-40 items-center justify-center gap-2 text-xs text-[#949BA4]">
              <Loader2 className="h-4 w-4 animate-spin text-[#5865F2]" aria-hidden="true" />
              <span>Loading memory...</span>
            </div>
          ) : activeTab === 'persona' ? (
            <div role="tabpanel" className="space-y-4">
              {!memoryEnabled && (
                <div className="rounded-xl border border-[#F0B232]/40 bg-[#262014] px-3.5 py-2.5 text-xs leading-relaxed text-[#FCE4B3]">
                  <strong>Memory: Off</strong> for {persona.name}. Calls skip all stored persona
                  facts, About You, global memory, and call recaps, and mid-call/post-call learning
                  is paused.
                </div>
              )}

              {/* Persona Bullet Items */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[#DBDEE1]">
                    What {persona.name} remembers
                  </span>
                  <div className="flex items-center gap-1.5">
                    <span
                      className={`font-mono text-[11px] tabular-nums ${
                        personaWordCount > MAX_PERSONA_MEMORY_WORDS
                          ? 'text-[#F0B232]'
                          : 'text-[#80848E]'
                      }`}
                    >
                      {personaWordCount}/{MAX_PERSONA_MEMORY_WORDS}w
                    </span>
                    <button
                      type="button"
                      data-testid="persona-memory-history-toggle"
                      onClick={handleTogglePersonaHistory}
                      aria-pressed={showPersonaHistory}
                      title={
                        latestDropSummary.hasRecentDrops
                          ? `Latest update removed ${latestDropSummary.removedCount} ${latestDropSummary.removedCount === 1 ? 'item' : 'items'} — inspect diff or restore`
                          : 'View memory change history & 1-click restore'
                      }
                      className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-[#5865F2] ${
                        showPersonaHistory
                          ? 'border-[#5865F2]/50 bg-[#23263A] text-[#E0E4FF]'
                          : latestDropSummary.hasRecentDrops
                            ? 'border-[#F0B232]/45 bg-[#262014] text-[#FCE4B3] hover:bg-[#312817]'
                            : 'border-hairline bg-elevated text-[#B5BAC1] hover:bg-elevated-2 hover:text-white'
                      }`}
                    >
                      {showPersonaHistory ? (
                        <ArrowLeft className="h-2.5 w-2.5" aria-hidden="true" />
                      ) : (
                        <History className="h-2.5 w-2.5" aria-hidden="true" />
                      )}
                      <span>{showPersonaHistory ? 'Back' : 'History'}</span>
                      {!showPersonaHistory && snapshots.length > 0 && (
                        <span className="rounded-full bg-white/[0.08] px-1 font-mono text-[10px] leading-tight tabular-nums">
                          {snapshots.length}
                        </span>
                      )}
                      {!showPersonaHistory && latestDropSummary.hasRecentDrops && (
                        <span
                          data-testid="persona-memory-history-drop-indicator"
                          className="rounded-full bg-[#DA373C]/25 px-1 font-mono text-[10px] font-semibold leading-tight tabular-nums text-[#F8B4B7]"
                        >
                          −{latestDropSummary.removedCount}
                        </span>
                      )}
                    </button>
                    {!showPersonaHistory && (
                      <button
                        type="button"
                        onClick={() => {
                          cancelInlineEdit();
                          setPersonaDraft(personaMemory.content);
                          setEditPersonaRaw((v) => !v);
                        }}
                        className="inline-flex items-center gap-1 rounded-md border border-hairline bg-elevated px-2 py-0.5 text-[11px] font-medium text-[#B5BAC1] transition-colors hover:bg-elevated-2 hover:text-white"
                      >
                        <Pencil className="h-2.5 w-2.5" aria-hidden="true" />
                        <span>{editPersonaRaw ? 'Bullets' : 'Raw'}</span>
                      </button>
                    )}
                  </div>
                </div>

                {showPersonaHistory ? (
                  <div
                    data-testid="persona-memory-history-view"
                    className="space-y-3"
                  >
                    <div className="rounded-xl border border-hairline bg-[#131417] px-3 py-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-[#F2F3F5]">
                          Memory History
                        </span>
                        <span className="font-mono text-[10px] tabular-nums text-[#80848E]">
                          {snapshots.length}/{MAX_MEMORY_SNAPSHOTS} snapshots
                        </span>
                      </div>
                      <p className="mt-0.5 text-[11px] leading-snug text-[#80848E]">
                        Captured automatically before AI updates, compaction, or edits. Restoring
                        backs up your current memory first so every restore is undoable.
                      </p>
                      {isActivePersonaInCall && (
                        <p className="mt-2 rounded-lg border border-[#5865F2]/35 bg-[#1D2036] px-2.5 py-1.5 text-[11px] leading-snug text-[#D8DCFF]">
                          Live call active with {persona.name} — restored memory updates
                          immediately and takes effect on your next call/reconnect (or next Text
                          DM).
                        </p>
                      )}
                    </div>

                    {isLoadingHistory && snapshots.length === 0 ? (
                      <div className="flex h-32 items-center justify-center gap-2 text-xs text-[#949BA4]">
                        <Loader2 className="h-4 w-4 animate-spin text-[#5865F2]" aria-hidden="true" />
                        <span>Loading memory history...</span>
                      </div>
                    ) : snapshots.length === 0 ? (
                      <div
                        data-testid="persona-memory-history-empty"
                        className="rounded-xl border border-dashed border-hairline bg-[#131417] px-4 py-6 text-center text-xs text-[#80848E]"
                      >
                        No memory snapshots for {persona.name} yet. Snapshots are saved
                        automatically whenever memory changes.
                      </div>
                    ) : (
                      <ul
                        data-testid="persona-memory-history-list"
                        className="space-y-2"
                      >
                        {snapshots.map((snap) => {
                          const reasonMeta = getSnapshotReasonMeta(snap.reason);
                          const ts = formatSnapshotTimestamp(snap.createdAt);
                          const isExpanded = Boolean(expandedSnapshotIds[snap.id]);
                          const isPreviewOpen = Boolean(previewSnapshotIds[snap.id]);
                          const isConfirming = confirmRestoreId === snap.id;
                          const isRestoringThis = restoringSnapshotId === snap.id;
                          const compactionDropCount = snap.removed.filter(
                            (r) => r.cause === 'compaction'
                          ).length;
                          const hasDiffItems =
                            snap.addedCount > 0 || snap.removedCount > 0 || snap.modifiedCount > 0;

                          return (
                            <li
                              key={snap.id}
                              data-testid={`persona-memory-snapshot-${snap.id}`}
                              className="rounded-xl border border-hairline bg-[#131417] p-3 transition-colors"
                            >
                              {/* Card top row: Reason badge, Timestamp, Word count, Restore action */}
                              <div className="flex items-start justify-between gap-2">
                                <div className="min-w-0 flex-1">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <span
                                      title={reasonMeta.description}
                                      className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-semibold leading-none ${reasonMeta.badgeClass}`}
                                    >
                                      {reasonMeta.label}
                                    </span>
                                    {ts.compactLabel && (
                                      <time
                                        dateTime={snap.createdAt}
                                        title={ts.fullTooltip}
                                        className="font-mono text-[10px] tabular-nums text-[#949BA4]"
                                      >
                                        {ts.compactLabel}
                                      </time>
                                    )}
                                    <span
                                      title={`Snapshot size before this update: ${snap.items.length} ${snap.items.length === 1 ? 'item' : 'items'}, ${snap.wordCount} words`}
                                      className="font-mono text-[10px] tabular-nums text-[#727680]"
                                    >
                                      · {snap.wordCount}w
                                    </span>
                                  </div>
                                </div>

                                {onRestoreSnapshot && (
                                  <div className="flex shrink-0 items-center gap-1">
                                    {isConfirming ? (
                                      <>
                                        <button
                                          type="button"
                                          data-testid={`confirm-restore-snapshot-${snap.id}`}
                                          disabled={isConsolidating || Boolean(restoringSnapshotId)}
                                          onClick={() => void handleRestoreSnapshotClick(snap.id)}
                                          className="inline-flex h-6 items-center gap-1 rounded-md border border-[#23A55A]/55 bg-[#1B3325] px-2 text-[11px] font-semibold text-[#7AF4A6] transition-colors hover:bg-[#234530] disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-[#5865F2]"
                                        >
                                          <RotateCcw className="h-3 w-3" aria-hidden="true" />
                                          <span>Restore?</span>
                                        </button>
                                        <button
                                          type="button"
                                          aria-label="Cancel restore"
                                          onClick={() => setConfirmRestoreId(null)}
                                          className="flex h-6 w-6 items-center justify-center rounded-md border border-hairline bg-elevated text-[#949BA4] transition-colors hover:bg-elevated-2 hover:text-white focus-visible:outline-2 focus-visible:outline-[#5865F2]"
                                        >
                                          <X className="h-3 w-3" aria-hidden="true" />
                                        </button>
                                      </>
                                    ) : (
                                      <button
                                        type="button"
                                        data-testid={`restore-snapshot-${snap.id}`}
                                        disabled={isConsolidating || Boolean(restoringSnapshotId)}
                                        onClick={() => void handleRestoreSnapshotClick(snap.id)}
                                        title={
                                          isConsolidating
                                            ? 'Wait for memory consolidation to finish'
                                            : `Restore the ${snap.wordCount}w snapshot from before this update (current memory is backed up first)`
                                        }
                                        className="inline-flex h-6 items-center gap-1 rounded-md border border-hairline bg-elevated px-2 text-[11px] font-medium text-[#DBDEE1] transition-colors hover:border-[#5865F2]/50 hover:bg-[#23263A] hover:text-white disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-[#5865F2]"
                                      >
                                        {isRestoringThis ? (
                                          <Loader2
                                            className="h-3 w-3 animate-spin"
                                            aria-hidden="true"
                                          />
                                        ) : (
                                          <RotateCcw className="h-3 w-3" aria-hidden="true" />
                                        )}
                                        <span>{isRestoringThis ? 'Restoring...' : 'Restore'}</span>
                                      </button>
                                    )}
                                  </div>
                                )}
                              </div>

                              {/* Diff summary chips + expand toggle */}
                              <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  {snap.addedCount > 0 && (
                                    <span className="inline-flex items-center rounded-md bg-[#23A55A]/15 px-1.5 py-0.5 font-mono text-[10px] font-medium leading-none text-[#57F287]">
                                      +{snap.addedCount} added
                                    </span>
                                  )}
                                  {snap.removedCount > 0 && (
                                    <span className="inline-flex items-center rounded-md bg-[#DA373C]/18 px-1.5 py-0.5 font-mono text-[10px] font-medium leading-none text-[#F2797D]">
                                      −{snap.removedCount}{' '}
                                      {compactionDropCount > 0 ? 'pushed out' : 'removed'}
                                    </span>
                                  )}
                                  {snap.modifiedCount > 0 && (
                                    <span className="inline-flex items-center rounded-md bg-[#F0B232]/15 px-1.5 py-0.5 font-mono text-[10px] font-medium leading-none text-[#FCE4B3]">
                                      ~{snap.modifiedCount} edited
                                    </span>
                                  )}
                                  {!hasDiffItems && (
                                    <span className="text-[10px] text-[#727680]">
                                      Snapshot backup ({snap.items.length}{' '}
                                      {snap.items.length === 1 ? 'item' : 'items'})
                                    </span>
                                  )}
                                </div>

                                <button
                                  type="button"
                                  aria-expanded={isExpanded}
                                  onClick={() =>
                                    setExpandedSnapshotIds((prev) => ({
                                      ...prev,
                                      [snap.id]: !prev[snap.id],
                                    }))
                                  }
                                  className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-[#949BA4] transition-colors hover:bg-elevated hover:text-[#F2F3F5] focus-visible:outline-2 focus-visible:outline-[#5865F2]"
                                >
                                  <span>{isExpanded ? 'Hide diff' : 'View diff'}</span>
                                  {isExpanded ? (
                                    <ChevronUp className="h-3 w-3" aria-hidden="true" />
                                  ) : (
                                    <ChevronDown className="h-3 w-3" aria-hidden="true" />
                                  )}
                                </button>
                              </div>

                              {/* Expandable color-coded diff + optional snapshot preview */}
                              {isExpanded && (
                                <div className="mt-2.5 space-y-2 border-t border-hairline pt-2.5 text-[11px] leading-relaxed">
                                  <p className="text-[10px] text-[#7E838F]">
                                    Restoring reverts to{' '}
                                    <span className="font-mono text-[#B5BAC1]">
                                      {snap.items.length}{' '}
                                      {snap.items.length === 1 ? 'item' : 'items'} · {snap.wordCount}
                                      w
                                    </span>{' '}
                                    from right before this {reasonMeta.label.toLowerCase()} update.
                                  </p>

                                  {snap.added.length > 0 && (
                                    <div className="space-y-1">
                                      {snap.added.map((entry, idx) => (
                                        <div
                                          key={`add-${entry.id ?? idx}`}
                                          className="flex items-start gap-1.5 rounded-lg border-l-2 border-[#23A55A]/75 bg-[#23A55A]/10 px-2.5 py-1.5 text-[#C7F9D7]"
                                        >
                                          <span
                                            aria-hidden="true"
                                            className="shrink-0 font-mono font-bold text-[#57F287]"
                                          >
                                            +
                                          </span>
                                          <span className="min-w-0 flex-1 break-words">
                                            {entry.text}
                                          </span>
                                        </div>
                                      ))}
                                    </div>
                                  )}

                                  {snap.removed.length > 0 && (
                                    <div className="space-y-1">
                                      {snap.removed.map((entry, idx) => (
                                        <div
                                          key={`rem-${entry.id ?? idx}`}
                                          className="flex items-start gap-1.5 rounded-lg border-l-2 border-[#DA373C]/75 bg-[#DA373C]/12 px-2.5 py-1.5 text-[#F8D0D2]"
                                        >
                                          <span
                                            aria-hidden="true"
                                            className="shrink-0 font-mono font-bold text-[#F2797D]"
                                          >
                                            −
                                          </span>
                                          <div className="min-w-0 flex-1">
                                            <span className="break-words">{entry.text}</span>
                                            {entry.cause === 'compaction' ? (
                                              <span className="ml-1.5 inline-flex items-center rounded bg-[#F0B232]/20 px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-[#FCE4B3]">
                                                pushed out · compaction
                                              </span>
                                            ) : entry.cause === 'distiller' ? (
                                              <span className="ml-1.5 inline-flex items-center rounded bg-[#DA373C]/20 px-1.5 py-0.5 text-[9px] font-medium text-[#F5A8AB]">
                                                dropped by distiller
                                              </span>
                                            ) : null}
                                          </div>
                                        </div>
                                      ))}
                                    </div>
                                  )}

                                  {snap.modified.length > 0 && (
                                    <div className="space-y-1">
                                      {snap.modified.map((entry, idx) => {
                                        const isPinOnly =
                                          entry.before === entry.after && Boolean(entry.pinChange);
                                        return (
                                          <div
                                            key={`mod-${entry.id ?? idx}`}
                                            className="flex items-start gap-1.5 rounded-lg border-l-2 border-[#F0B232]/75 bg-[#F0B232]/10 px-2.5 py-1.5 text-[#FCE4B3]"
                                          >
                                            <span
                                              aria-hidden="true"
                                              className="shrink-0 font-mono font-bold text-[#F0B232]"
                                            >
                                              ~
                                            </span>
                                            <div className="min-w-0 flex-1 space-y-0.5 break-words">
                                              {isPinOnly ? (
                                                <div className="flex flex-wrap items-center gap-1.5">
                                                  <span className="rounded bg-[#5865F2]/25 px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-[#D8DCFF]">
                                                    {entry.pinChange === 'pinned'
                                                      ? 'Pinned'
                                                      : 'Unpinned'}
                                                  </span>
                                                  <span className="text-[#E3E5E8]">
                                                    {entry.after}
                                                  </span>
                                                </div>
                                              ) : (
                                                <>
                                                  <div className="text-[#C8B899] line-through opacity-80">
                                                    {entry.before}
                                                  </div>
                                                  <div className="flex flex-wrap items-center gap-1 text-[#FFF2D4]">
                                                    <span
                                                      aria-hidden="true"
                                                      className="font-mono text-[#F0B232]"
                                                    >
                                                      →
                                                    </span>
                                                    <span>{entry.after}</span>
                                                    {entry.pinChange && (
                                                      <span className="rounded bg-[#5865F2]/25 px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-[#D8DCFF]">
                                                        {entry.pinChange === 'pinned'
                                                          ? 'Pinned'
                                                          : 'Unpinned'}
                                                      </span>
                                                    )}
                                                  </div>
                                                </>
                                              )}
                                            </div>
                                          </div>
                                        );
                                      })}
                                    </div>
                                  )}

                                  {/* Optional collapsible snapshot bullet preview */}
                                  <div className="pt-1">
                                    <button
                                      type="button"
                                      aria-expanded={isPreviewOpen}
                                      onClick={() =>
                                        setPreviewSnapshotIds((prev) => ({
                                          ...prev,
                                          [snap.id]: !prev[snap.id],
                                        }))
                                      }
                                      className="inline-flex items-center gap-1 text-[10px] font-medium text-[#8B909A] transition-colors hover:text-[#DBDEE1]"
                                    >
                                      {isPreviewOpen ? (
                                        <ChevronUp className="h-3 w-3" aria-hidden="true" />
                                      ) : (
                                        <ChevronDown className="h-3 w-3" aria-hidden="true" />
                                      )}
                                      <span>
                                        {isPreviewOpen
                                          ? 'Hide restorable snapshot'
                                          : `Preview restorable snapshot (${snap.items.length} ${snap.items.length === 1 ? 'item' : 'items'})`}
                                      </span>
                                    </button>
                                    {isPreviewOpen && (
                                      <div className="mt-1.5 rounded-lg border border-hairline bg-canvas p-2.5 text-[11px] text-[#C5C9D0]">
                                        {snap.items.length === 0 ? (
                                          <p className="italic text-[#727680]">
                                            Empty memory (0 items)
                                          </p>
                                        ) : (
                                          <ul className="space-y-1">
                                            {snap.items.map((item) => (
                                              <li
                                                key={item.id}
                                                className="flex items-start gap-1.5 break-words"
                                              >
                                                <span
                                                  aria-hidden="true"
                                                  className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-[#9BA6FA]/70"
                                                />
                                                <span className="min-w-0 flex-1">
                                                  {item.text}
                                                  {item.pinned && (
                                                    <span className="ml-1.5 rounded bg-[#5865F2]/20 px-1 py-0.5 text-[9px] font-medium text-[#B4BDFF]">
                                                      Pinned
                                                    </span>
                                                  )}
                                                </span>
                                              </li>
                                            ))}
                                          </ul>
                                        )}
                                      </div>
                                    )}
                                  </div>
                                </div>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                ) : editPersonaRaw ? (
                  <div className="space-y-2">
                    <textarea
                      id="persona-memory-textarea"
                      aria-label={`Raw memory notes for ${persona.name}`}
                      value={personaDraft}
                      onChange={(e) => setPersonaDraft(e.target.value)}
                      maxLength={Math.max(MAX_PERSONA_MEMORY_CHARS, personaDraft.length)}
                      rows={9}
                      placeholder={`- Concise durable facts, preferences, and ongoing topics with ${persona.name}...`}
                      className="w-full resize-y rounded-xl border border-hairline bg-canvas px-3.5 py-3 text-sm leading-relaxed text-[#F2F3F5] placeholder-[#6D717A] focus:border-[#5865F2] focus:outline-none"
                    />
                    <div className="flex items-center justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setPersonaDraft(personaMemory.content);
                          setEditPersonaRaw(false);
                        }}
                        className="h-8 rounded-lg px-2.5 text-xs font-medium text-[#949BA4] hover:bg-elevated hover:text-white"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleSavePersonaRawClick()}
                        disabled={savingPersona || !personaDirty}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[#5865F2] px-3 text-xs font-semibold text-white transition-colors hover:bg-[#4752C4] disabled:cursor-not-allowed disabled:bg-elevated-2 disabled:text-[#80848E]"
                      >
                        {savingPersona ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                        ) : savedPersonaFlash ? (
                          <Check className="h-3.5 w-3.5 text-[#57F287]" aria-hidden="true" />
                        ) : (
                          <Save className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        <span>{savedPersonaFlash ? 'Saved' : 'Save'}</span>
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-2">
                    {showPersonaCurationChips && (
                      <div
                        data-testid="persona-memory-curation-bar"
                        className="flex items-center justify-between gap-2 overflow-x-auto pb-0.5"
                      >
                        <div
                          role="group"
                          aria-label="Filter persona memories"
                          className="inline-flex shrink-0 items-center gap-0.5 rounded-lg border border-hairline bg-canvas p-0.5 text-[10px] font-medium"
                        >
                          {(
                            [
                              { id: 'all', label: `All (${personaItems.length})` },
                              { id: 'pinned', label: `Pinned (${pinnedPersonaItemCount})` },
                              { id: 'unpinned', label: `Unpinned (${unpinnedPersonaItemCount})` },
                            ] as const
                          ).map((chip) => {
                            const active = effectiveFilterMode === chip.id;
                            return (
                              <button
                                key={chip.id}
                                type="button"
                                aria-pressed={active}
                                data-testid={`persona-memory-filter-${chip.id}`}
                                onClick={() => setPersonaFilterMode(chip.id)}
                                className={`rounded-md px-2 py-0.5 transition-colors whitespace-nowrap focus-visible:outline-2 focus-visible:outline-[#5865F2] ${
                                  active
                                    ? 'bg-[#23263A] text-[#E0E4FF] shadow-xs'
                                    : 'text-[#8B909A] hover:text-[#F2F3F5]'
                                }`}
                              >
                                {chip.label}
                              </button>
                            );
                          })}
                        </div>

                        <div
                          role="group"
                          aria-label="Sort persona memories"
                          className="inline-flex shrink-0 items-center gap-0.5 rounded-lg border border-hairline bg-canvas p-0.5 text-[10px] font-medium"
                        >
                          {(
                            [
                              { id: 'default', label: 'Default' },
                              { id: 'mentions', label: '×N' },
                              { id: 'oldest', label: 'Oldest' },
                            ] as const
                          ).map((chip) => {
                            const active = effectiveSortMode === chip.id;
                            return (
                              <button
                                key={chip.id}
                                type="button"
                                aria-pressed={active}
                                data-testid={`persona-memory-sort-${chip.id}`}
                                onClick={() => setPersonaSortMode(chip.id)}
                                title={
                                  chip.id === 'mentions'
                                    ? 'Sort by most reinforced (×N)'
                                    : chip.id === 'oldest'
                                      ? 'Sort oldest first (easy pruning)'
                                      : 'Default order (pinned first)'
                                }
                                className={`rounded-md px-2 py-0.5 transition-colors whitespace-nowrap focus-visible:outline-2 focus-visible:outline-[#5865F2] ${
                                  active
                                    ? 'bg-[#23263A] text-[#E0E4FF] shadow-xs'
                                    : 'text-[#8B909A] hover:text-[#F2F3F5]'
                                }`}
                              >
                                {chip.label}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {personaItems.length === 0 && !isFiltering ? (
                      <div className="rounded-xl border border-dashed border-hairline bg-[#131417] px-4 py-5 text-center text-xs text-[#80848E]">
                        No durable facts saved for {persona.name} yet. Add one below or finish a
                        call to distill notes.
                      </div>
                    ) : (isFiltering || effectiveFilterMode !== 'all') &&
                      filteredPersonaItems.length === 0 ? (
                      <div
                        data-testid="persona-memory-no-matches"
                        className="flex flex-col items-center justify-center rounded-xl border border-dashed border-hairline bg-[#131417] px-4 py-6 text-center"
                      >
                        <Search className="h-4 w-4 text-[#6D717A]" aria-hidden="true" />
                        <p className="mt-2 text-xs font-medium text-[#B5BAC1]">
                          {isFiltering
                            ? `No matches for "${trimmedSearch}"`
                            : effectiveFilterMode === 'pinned'
                              ? 'No pinned memory items yet'
                              : 'No unpinned memory items'}
                        </p>
                        <button
                          type="button"
                          onClick={() => {
                            setSearchQuery('');
                            setPersonaFilterMode('all');
                            searchInputRef.current?.focus();
                          }}
                          className="mt-2.5 inline-flex h-7 items-center gap-1 rounded-lg border border-hairline bg-elevated px-2.5 text-[11px] font-medium text-[#DBDEE1] transition-colors hover:bg-elevated-2 hover:text-white focus-visible:outline-2 focus-visible:outline-[#5865F2]"
                        >
                          <X className="h-3 w-3" aria-hidden="true" />
                          <span>{isFiltering && effectiveFilterMode !== 'all' ? 'Clear filters' : isFiltering ? 'Clear search' : 'Show all'}</span>
                        </button>
                      </div>
                    ) : (
                      <ul
                        className="space-y-1.5"
                        data-testid="persona-memory-items"
                      >
                        {filteredPersonaItems.map((item) => {
                          const meta = formatMemoryItemDisplayMeta(item);
                          const isEditingThis =
                            editingTarget?.layer === 'persona' && editingTarget.id === item.id;
                          return (
                            <li
                              key={item.id}
                              data-testid={`persona-memory-item-${item.id}`}
                              className={`group flex items-start justify-between gap-2 rounded-xl border px-3 py-2 text-xs leading-relaxed text-[#E3E5E8] transition-colors ${
                                isEditingThis
                                  ? 'border-[#5865F2]/70 bg-[#181B29]'
                                  : item.pinned
                                    ? 'border-[#5865F2]/35 bg-[#161824]'
                                    : 'border-hairline bg-[#131417]'
                              }`}
                            >
                              <div className="flex min-w-0 flex-1 items-start gap-2">
                                <span
                                  aria-hidden="true"
                                  className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${
                                    item.pinned ? 'bg-[#9BA6FA]' : 'bg-[#9BA6FA]/70'
                                  }`}
                                />
                                <div className="min-w-0 flex-1">
                                  {isEditingThis ? (
                                    <div className="space-y-1">
                                      <textarea
                                        ref={inlineEditTextareaRef}
                                        rows={1}
                                        value={editingDraft}
                                        maxLength={MAX_MEMORY_ITEM_CHARS}
                                        disabled={savingPersona}
                                        aria-label={`Edit memory item for ${persona.name}`}
                                        data-testid={`persona-memory-inline-input-${item.id}`}
                                        onChange={(e) => {
                                          setEditingDraft(e.target.value);
                                          if (editingHint) setEditingHint(null);
                                          autoSizeInlineTextarea(e.currentTarget);
                                        }}
                                        onKeyDown={(e) => {
                                          if (e.key === 'Enter' && !e.shiftKey) {
                                            e.preventDefault();
                                            void handleSaveInlinePersonaEdit(item.id);
                                          } else if (e.key === 'Escape') {
                                            e.preventDefault();
                                            e.stopPropagation();
                                            cancelInlineEdit();
                                          }
                                        }}
                                        className="block w-full resize-none overflow-y-auto rounded-lg border border-[#5865F2]/60 bg-canvas px-2.5 py-1.5 text-xs leading-relaxed text-[#F2F3F5] placeholder-[#6D717A] focus:border-[#5865F2] focus:outline-none disabled:opacity-50"
                                      />
                                      {editingHint && (
                                        <p
                                          role="alert"
                                          data-testid="memory-inline-edit-hint"
                                          className="text-[10px] leading-snug text-[#FCE4B3]"
                                        >
                                          {editingHint}
                                        </p>
                                      )}
                                    </div>
                                  ) : (
                                    <span
                                      onClick={() => {
                                        if (hasActiveTextSelection()) return;
                                        startInlineEditPersona(item);
                                      }}
                                      title="Click to edit"
                                      className="block cursor-text break-words rounded-sm transition-colors hover:text-white"
                                    >
                                      {renderHighlightedText(item.text, trimmedSearch)}
                                    </span>
                                  )}
                                  {(meta.compactLabel || item.mentions > 1 || item.pinned) && (
                                    <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] leading-none text-[#7E838F]">
                                      {meta.compactLabel && (
                                        <time
                                          dateTime={item.lastReinforcedAt || item.createdAt}
                                          title={meta.tooltip}
                                          className="font-mono tabular-nums whitespace-nowrap"
                                        >
                                          {renderHighlightedText(meta.compactLabel, trimmedSearch)}
                                        </time>
                                      )}
                                      {item.mentions > 1 && (
                                        <span
                                          data-testid={`persona-memory-mentions-${item.id}`}
                                          title={`Reinforced across ${item.mentions} calls`}
                                          className="inline-flex items-center rounded-full bg-[#5865F2]/18 px-1.5 py-0.5 font-mono text-[10px] font-medium leading-none tabular-nums text-[#B4BDFF]"
                                        >
                                          ×{item.mentions}
                                        </span>
                                      )}
                                      {item.pinned && (
                                        <span
                                          data-testid={`persona-memory-pinned-badge-${item.id}`}
                                          title="Locked against AI pruning or rewriting"
                                          className="inline-flex items-center rounded-full bg-[#5865F2]/12 px-1.5 py-0.5 text-[10px] font-medium leading-none text-[#9BA6FA]"
                                        >
                                          {renderHighlightedText('Pinned', trimmedSearch)}
                                        </span>
                                      )}
                                    </div>
                                  )}
                                </div>
                              </div>
                              <div className="flex shrink-0 items-center gap-0.5">
                                {isEditingThis ? (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => void handleSaveInlinePersonaEdit(item.id)}
                                      disabled={savingPersona}
                                      aria-label="Save memory edit"
                                      title="Save (Enter)"
                                      data-testid={`persona-memory-inline-save-${item.id}`}
                                      className="flex h-6 w-6 items-center justify-center rounded-md bg-[#23A55A]/20 text-[#57F287] transition-colors hover:bg-[#23A55A]/35 hover:text-white disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-[#5865F2]"
                                    >
                                      {savingPersona ? (
                                        <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                                      ) : (
                                        <Check className="h-3.5 w-3.5" aria-hidden="true" />
                                      )}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={cancelInlineEdit}
                                      disabled={savingPersona}
                                      aria-label="Cancel memory edit"
                                      title="Cancel (Esc)"
                                      data-testid={`persona-memory-inline-cancel-${item.id}`}
                                      className="flex h-6 w-6 items-center justify-center rounded-md text-[#8B909A] transition-colors hover:bg-elevated-2 hover:text-white disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-[#5865F2]"
                                    >
                                      <X className="h-3.5 w-3.5" aria-hidden="true" />
                                    </button>
                                  </>
                                ) : (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => startInlineEditPersona(item)}
                                      disabled={savingPersona}
                                      aria-label={`Edit memory item: ${item.text}`}
                                      title="Edit item"
                                      data-testid={`persona-memory-edit-${item.id}`}
                                      className="flex h-6 w-6 items-center justify-center rounded-md text-[#6D717A] transition-colors hover:bg-elevated-2 hover:text-[#DBDEE1] disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-[#5865F2]"
                                    >
                                      <Pencil className="h-3 w-3" aria-hidden="true" />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => void handleTogglePinPersonaItem(item.id)}
                                      disabled={savingPersona}
                                      aria-pressed={item.pinned}
                                      aria-label={
                                        item.pinned
                                          ? `Unpin memory item: ${item.text}`
                                          : `Pin memory item: ${item.text}`
                                      }
                                      title={
                                        item.pinned
                                          ? 'Pinned (protected from AI pruning) — click to unpin'
                                          : 'Pin core memory (lock against AI pruning)'
                                      }
                                      className={`flex h-6 w-6 items-center justify-center rounded-md transition-colors disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-[#5865F2] ${
                                        item.pinned
                                          ? 'bg-[#5865F2]/20 text-[#9BA6FA] hover:bg-[#5865F2]/30 hover:text-[#D8DCFF]'
                                          : 'text-[#6D717A] hover:bg-elevated-2 hover:text-[#DBDEE1]'
                                      }`}
                                    >
                                      <Pin className="h-3 w-3" aria-hidden="true" />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => void handleRemovePersonaItem(item.id)}
                                      disabled={savingPersona}
                                      aria-label={`Delete memory item: ${item.text}`}
                                      title="Remove item"
                                      className="flex h-6 w-6 items-center justify-center rounded-md text-[#6D717A] transition-colors hover:bg-[#2E1A1C] hover:text-[#F2797D] disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-[#5865F2]"
                                    >
                                      <X className="h-3.5 w-3.5" aria-hidden="true" />
                                    </button>
                                  </>
                                )}
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                    )}

                    <form onSubmit={(e) => void handleAddPersonaItem(e)} className="flex gap-2">
                      <input
                        type="text"
                        value={newPersonaItem}
                        onChange={(e) => setNewPersonaItem(e.target.value)}
                        placeholder={`+ Add item for ${persona.name}...`}
                        aria-label={`Add memory item for ${persona.name}`}
                        maxLength={240}
                        className="h-9 min-w-0 flex-1 rounded-lg border border-hairline bg-canvas px-3 text-xs text-[#F2F3F5] placeholder-[#6D717A] focus:border-[#5865F2] focus:outline-none"
                      />
                      <button
                        type="submit"
                        disabled={savingPersona || !newPersonaItem.trim()}
                        className="inline-flex h-9 shrink-0 items-center gap-1 rounded-lg border border-hairline bg-elevated px-3 text-xs font-medium text-[#DBDEE1] transition-colors hover:bg-elevated-2 hover:text-white disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-[#5865F2]"
                      >
                        <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Add</span>
                      </button>
                    </form>
                  </div>
                )}

                {!showPersonaHistory && (
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                    <button
                      type="button"
                      onClick={() => void handleConsolidateClick()}
                      disabled={isConsolidating || !canConsolidate || !memoryEnabled}
                      title={
                        !memoryEnabled
                          ? 'Turn on Memory Enabled to consolidate calls'
                          : canConsolidate
                            ? 'Distill recent spoken captions into durable Persona Memory facts and a 1-sentence Call Recap'
                            : 'Have at least 2 spoken turns with this persona first'
                      }
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#5865F2]/45 bg-[#202338] px-3 text-xs font-medium text-[#D8DCFF] transition-colors hover:bg-[#282C47] disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-[#5865F2]"
                    >
                      {isConsolidating ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      ) : (
                        <Sparkles className="h-3.5 w-3.5 text-[#9BA6FA]" aria-hidden="true" />
                      )}
                      <span>{isConsolidating ? 'Consolidating...' : 'Consolidate Now'}</span>
                    </button>
                  </div>
                )}
              </div>

              {/* Inline Read-Only Injected Context Budget Preview (collapsed by default) */}
              {!showPersonaHistory && (
                <div
                  data-testid="memory-injection-preview"
                  className="overflow-hidden rounded-xl border border-hairline bg-[#131417]"
                >
                  <button
                    type="button"
                    aria-expanded={isInjectionPreviewOpen}
                    data-testid="memory-injection-preview-toggle"
                    onClick={() => setIsInjectionPreviewOpen((open) => !open)}
                    className="flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left transition-colors hover:bg-white/[0.03] focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#5865F2]"
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-[#DBDEE1]">
                        {isActivePersonaInCall
                          ? injectionPreview.memoryBlock
                            ? hasActiveSessionDrift
                              ? `Next Call Context · ~${injectionPreview.estimatedTokens} tok (edited since Start Call)`
                              : `Active Session & Next Call · ~${injectionPreview.estimatedTokens} tok`
                            : hasActiveSessionDrift
                              ? 'Next Call Context · 0 tok (cleared since Start Call)'
                              : 'Nothing injected at Start Call · 0 tok'
                          : injectionPreview.memoryBlock
                            ? `Injected at Start Call · ~${injectionPreview.estimatedTokens} tok`
                            : 'Nothing injected at Start Call · 0 tok'}
                      </p>
                      <p className="mt-0.5 font-mono text-[10px] leading-snug tabular-nums text-[#80848E]">
                        {injectionPreview.memoryEnabled
                          ? `Persona ${injectionPreview.personaWords}w · Global ${injectionPreview.globalWords}w${
                              injectionPreview.todayArcBeatCount > 0
                                ? ` · Arc ${injectionPreview.todayArcWords}w (${injectionPreview.todayArcBeatCount})`
                                : ''
                            } · ${injectionPreview.recapCount} ${injectionPreview.recapCount === 1 ? 'recap' : 'recaps'}`
                          : 'Memory: Off (persona prompt & local clock only)'}
                      </p>
                    </div>
                    {isInjectionPreviewOpen ? (
                      <ChevronUp className="h-3.5 w-3.5 shrink-0 text-[#8B909A]" aria-hidden="true" />
                    ) : (
                      <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[#8B909A]" aria-hidden="true" />
                    )}
                  </button>

                  {isInjectionPreviewOpen && (
                    <div className="border-t border-hairline px-3.5 py-3">
                      {injectionPreview.memoryBlock ? (
                        <pre
                          data-testid="memory-injection-preview-text"
                          className="max-h-56 overflow-auto rounded-lg border border-hairline bg-canvas p-3 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-words text-[#C5C9D0]"
                        >
                          {injectionPreview.memoryBlock}
                        </pre>
                      ) : (
                        <p
                          data-testid="memory-injection-preview-empty"
                          className="text-xs leading-relaxed text-[#80848E]"
                        >
                          {injectionPreview.memoryEnabled
                            ? 'No enabled memory layers have content yet.'
                            : `Memory is disabled for ${persona.name}, so no saved facts, profile, or recaps will be injected.`}
                        </p>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Unambiguous Memory Controls */}
              {!showPersonaHistory && (
                <div className="space-y-3 rounded-xl border border-hairline bg-[#131417] p-3.5">
                {/* 1. Master Switch: Memory Enabled */}
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-[#F2F3F5]">Memory Enabled</p>
                    <p className="mt-0.5 text-[11px] leading-snug text-[#80848E]">
                      Master Read &amp; Learn switch. Turn off for clean stateless calls with{' '}
                      {persona.name}.
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={memoryEnabled}
                    aria-label="Memory Enabled (Master Read and Learn switch)"
                    data-testid="toggle-memory-enabled"
                    onClick={() => void handleToggleMemoryEnabled()}
                    className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] ${
                      memoryEnabled ? 'bg-[#23A55A]' : 'bg-white/[0.14]'
                    }`}
                  >
                    <span
                      className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                        memoryEnabled ? 'translate-x-6' : 'translate-x-1'
                      }`}
                    />
                  </button>
                </div>

                <div className="h-px bg-elevated-2" />

                {/* 2. Include Global & About You */}
                <div
                  className={`flex items-center justify-between gap-3 transition-opacity ${
                    !memoryEnabled ? 'opacity-45' : ''
                  }`}
                >
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-[#F2F3F5]">
                      Include Global &amp; About You
                    </p>
                    <p className="mt-0.5 text-[11px] leading-snug text-[#80848E]">
                      Share your About You profile and Global Memory facts with {persona.name} at
                      Start Call.
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    disabled={!memoryEnabled}
                    aria-checked={memoryEnabled && personaMemory.useGlobalMemory}
                    aria-label="Include Global and About You for this persona"
                    data-testid="toggle-use-global"
                    onClick={() => void handleToggleUseGlobal()}
                    className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] ${
                      memoryEnabled && personaMemory.useGlobalMemory
                        ? 'bg-[#5865F2]'
                        : 'bg-white/[0.12]'
                    }`}
                  >
                    <span
                      className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                        memoryEnabled && personaMemory.useGlobalMemory
                          ? 'translate-x-6'
                          : 'translate-x-1'
                      }`}
                    />
                  </button>
                </div>

                <div className="h-px bg-elevated-2" />

                {/* 3. Auto-update after calls */}
                <div
                  className={`flex items-center justify-between gap-3 transition-opacity ${
                    !memoryEnabled ? 'opacity-45' : ''
                  }`}
                >
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-[#F2F3F5]">Auto-update after calls</p>
                    <p className="mt-0.5 text-[11px] leading-snug text-[#80848E]">
                      Distills durable facts &amp; saves a 1-sentence recap automatically after
                      calls.
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    disabled={!memoryEnabled}
                    aria-checked={memoryEnabled && personaMemory.autoUpdate}
                    aria-label="Auto-update memory after calls"
                    data-testid="toggle-auto-update"
                    onClick={() => void handleToggleAutoUpdate()}
                    className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] ${
                      memoryEnabled && personaMemory.autoUpdate
                        ? 'bg-[#23A55A]'
                        : 'bg-white/[0.12]'
                    }`}
                  >
                    <span
                      className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                        memoryEnabled && personaMemory.autoUpdate
                          ? 'translate-x-6'
                          : 'translate-x-1'
                      }`}
                    />
                  </button>
                </div>

                <div className="h-px bg-elevated-2" />

                {/* 4. Include Call Recaps in calls */}
                <div
                  className={`flex items-center justify-between gap-3 transition-opacity ${
                    !memoryEnabled ? 'opacity-45' : ''
                  }`}
                >
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-[#F2F3F5]">
                      Include Call Recaps in calls
                    </p>
                    <p className="mt-0.5 text-[11px] leading-snug text-[#80848E]">
                      Injects up to {DEFAULT_MAX_INJECTED_SUMMARIES} recent recaps at Start Call
                      (off by default so recaps stay history-only).
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    disabled={!memoryEnabled}
                    aria-checked={memoryEnabled && personaMemory.injectRecaps}
                    aria-label="Include Call Recaps in calls"
                    data-testid="toggle-inject-recaps"
                    onClick={() => void handleToggleInjectRecaps()}
                    className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] ${
                      memoryEnabled && personaMemory.injectRecaps
                        ? 'bg-[#5865F2]'
                        : 'bg-white/[0.12]'
                    }`}
                  >
                    <span
                      className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                        memoryEnabled && personaMemory.injectRecaps
                          ? 'translate-x-6'
                          : 'translate-x-1'
                      }`}
                    />
                  </button>
                </div>
              </div>
              )}
            </div>
          ) : activeTab === 'global' ? (
            <div role="tabpanel" className="space-y-4">
              {!memoryEnabled ? (
                <div className="rounded-lg border border-[#F0B232]/40 bg-[#262014] px-3 py-2 text-xs text-[#FCE4B3]">
                  <strong>Memory: Off</strong> for {persona.name}. Enable{' '}
                  <em>Memory Enabled</em> on the Persona tab to inject Global &amp; About You facts.
                </div>
              ) : !personaMemory.useGlobalMemory ? (
                <div className="rounded-lg border border-[#F0B232]/40 bg-[#262014] px-3 py-2 text-xs text-[#FCE4B3]">
                  <strong>Include Global &amp; About You</strong> is toggled off for {persona.name}.
                  Enable it on the Persona tab to share these facts in calls.
                </div>
              ) : null}

              {/* Compact About You Structured Profile */}
              <section
                aria-label="About You profile"
                data-testid="about-you-profile"
                className={`space-y-3 rounded-xl border p-3.5 transition-colors ${
                  isFiltering && matchedAboutYouFields.length > 0
                    ? 'border-[#5865F2]/45 bg-[#151724]'
                    : 'border-hairline bg-[#131417]'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 className="text-xs font-semibold text-[#F2F3F5]">About You</h3>
                      {isFiltering && matchedAboutYouFields.length > 0 && (
                        <span
                          data-testid="about-you-search-match"
                          className="inline-flex items-center rounded-full bg-[#5865F2]/25 px-1.5 py-0.5 text-[10px] font-medium leading-none text-[#D8DCFF]"
                        >
                          {matchedAboutYouFields.length === 1
                            ? '1 match'
                            : `${matchedAboutYouFields.length} matches`}
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-[#80848E]">
                      Optional profile shared when <em>Include Global &amp; About You</em> is on.
                    </p>
                  </div>
                  {profileFeedback && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-[#23A55A]/15 px-2 py-0.5 text-[10px] font-medium text-[#57F287]">
                      <Check className="h-3 w-3" aria-hidden="true" />
                      <span>{profileFeedback}</span>
                    </span>
                  )}
                </div>

                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <div className="space-y-1">
                    <label
                      htmlFor="about-you-name"
                      className="block text-[11px] font-medium text-[#B5BAC1]"
                    >
                      Name / Nickname
                    </label>
                    <input
                      id="about-you-name"
                      type="text"
                      autoComplete="name"
                      maxLength={MAX_ABOUT_YOU_FIELD_CHARS}
                      value={profileDraft.name}
                      onChange={(e) =>
                        setProfileDraft((prev) => ({ ...prev, name: e.target.value }))
                      }
                      placeholder="e.g. Alex"
                      className={`h-8 w-full rounded-lg border px-2.5 text-xs text-[#F2F3F5] placeholder-[#6D717A] transition-colors focus:border-[#5865F2] focus:outline-none ${
                        isFiltering && matchedAboutYouFieldSet.has('name')
                          ? 'border-[#5865F2]/70 bg-[#1B1F38]/80'
                          : 'border-hairline bg-canvas'
                      }`}
                    />
                  </div>

                  <div className="space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <label
                        htmlFor="about-you-birthday"
                        className="block text-[11px] font-medium text-[#B5BAC1]"
                      >
                        Birthday
                      </label>
                      {birthdayFactPreview?.parsed?.year != null && birthdayFactPreview.age !== null && (
                        <span
                          data-testid="about-you-calculated-age"
                          className="rounded bg-[#23A55A]/15 px-1.5 py-0.5 font-mono text-[10px] font-medium leading-none text-[#57F287]"
                        >
                          {renderHighlightedText(`Age ${birthdayFactPreview.age}`, trimmedSearch)}
                        </span>
                      )}
                    </div>
                    <div className="relative flex items-center">
                      <input
                        id="about-you-birthday"
                        type="text"
                        autoComplete="bday"
                        maxLength={MAX_ABOUT_YOU_FIELD_CHARS}
                        value={profileDraft.birthdayOrAge}
                        onChange={(e) =>
                          setProfileDraft((prev) => ({ ...prev, birthdayOrAge: e.target.value }))
                        }
                        placeholder="e.g. Jan 1, 1999 or Oct 12"
                        title="Enter YYYY-MM-DD, Jan 1, 1999, or Oct 12 (birth year optional — age auto-calculates when year is included)"
                        className={`h-8 w-full rounded-lg border pr-8 pl-2.5 text-xs text-[#F2F3F5] placeholder-[#6D717A] transition-colors focus:border-[#5865F2] focus:outline-none ${
                          isFiltering && matchedAboutYouFieldSet.has('birthdayOrAge')
                            ? 'border-[#5865F2]/70 bg-[#1B1F38]/80'
                            : 'border-hairline bg-canvas'
                        }`}
                      />
                      <input
                        ref={birthdayDatePickerRef}
                        type="date"
                        tabIndex={-1}
                        aria-label="Pick birthday from calendar"
                        value={parsedBirthdayPreview?.isoDate ?? ''}
                        max={new Date().toISOString().slice(0, 10)}
                        min="1900-01-01"
                        onChange={(e) => {
                          const picked = e.target.value;
                          if (!picked) return;
                          const parsed = parseBirthdayInput(picked);
                          setProfileDraft((prev) => ({
                            ...prev,
                            birthdayOrAge: parsed?.formattedDate ?? picked,
                          }));
                        }}
                        className="pointer-events-none absolute right-0 h-0 w-0 opacity-0"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          const picker = birthdayDatePickerRef.current as
                            | (HTMLInputElement & { showPicker?: () => void })
                            | null;
                          if (!picker) return;
                          try {
                            if (typeof picker.showPicker === 'function') {
                              picker.showPicker();
                            } else {
                              picker.focus();
                              picker.click();
                            }
                          } catch {
                            picker.focus();
                            picker.click();
                          }
                        }}
                        aria-label="Choose birthday date"
                        title="Pick birthday from calendar (or type e.g. Jan 1, 1999 or Oct 12)"
                        className="absolute right-1 flex h-6 w-6 items-center justify-center rounded-md text-[#80848E] transition-colors hover:bg-elevated-2 hover:text-[#F2F3F5] focus-visible:outline-2 focus-visible:outline-[#5865F2]"
                      >
                        <Calendar className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </div>

                  <div className="space-y-1">
                    <label
                      htmlFor="about-you-gender"
                      className="block text-[11px] font-medium text-[#B5BAC1]"
                    >
                      Gender
                    </label>
                    <input
                      id="about-you-gender"
                      type="text"
                      maxLength={MAX_ABOUT_YOU_FIELD_CHARS}
                      value={profileDraft.gender}
                      onChange={(e) =>
                        setProfileDraft((prev) => ({ ...prev, gender: e.target.value }))
                      }
                      placeholder="Optional"
                      className={`h-8 w-full rounded-lg border px-2.5 text-xs text-[#F2F3F5] placeholder-[#6D717A] transition-colors focus:border-[#5865F2] focus:outline-none ${
                        isFiltering && matchedAboutYouFieldSet.has('gender')
                          ? 'border-[#5865F2]/70 bg-[#1B1F38]/80'
                          : 'border-hairline bg-canvas'
                      }`}
                    />
                  </div>

                  <div className="space-y-1">
                    <label
                      htmlFor="about-you-location"
                      className="block text-[11px] font-medium text-[#B5BAC1]"
                    >
                      Location
                    </label>
                    <input
                      id="about-you-location"
                      type="text"
                      autoComplete="address-level2"
                      maxLength={MAX_ABOUT_YOU_FIELD_CHARS}
                      value={profileDraft.location}
                      onChange={(e) =>
                        setProfileDraft((prev) => ({ ...prev, location: e.target.value }))
                      }
                      placeholder="e.g. Toronto, EST"
                      className={`h-8 w-full rounded-lg border px-2.5 text-xs text-[#F2F3F5] placeholder-[#6D717A] transition-colors focus:border-[#5865F2] focus:outline-none ${
                        isFiltering && matchedAboutYouFieldSet.has('location')
                          ? 'border-[#5865F2]/70 bg-[#1B1F38]/80'
                          : 'border-hairline bg-canvas'
                      }`}
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <label className="inline-flex cursor-pointer items-center gap-2 text-[11px] text-[#B5BAC1] select-none">
                    <input
                      type="checkbox"
                      checked={Boolean(profileDraft.syncToGlobalMemory)}
                      onChange={(e) =>
                        setProfileDraft((prev) => ({
                          ...prev,
                          syncToGlobalMemory: e.target.checked,
                        }))
                      }
                      className="h-3.5 w-3.5 rounded border-hairline bg-canvas accent-[#5865F2]"
                    />
                    <span>Copy to Global Memory</span>
                  </label>

                  <div className="flex items-center gap-1.5">
                    {hasProfileValues && hasPendingProfileSync && !profileDraft.syncToGlobalMemory && (
                      <button
                        type="button"
                        onClick={() => void handleSaveAboutYouProfile(true)}
                        disabled={savingProfile}
                        title="Sync About You facts to Global Memory (updates existing items cleanly without duplicates)"
                        className="inline-flex h-8 items-center gap-1 rounded-lg border border-hairline bg-elevated px-2.5 text-[11px] font-medium text-[#DBDEE1] transition-colors hover:bg-elevated-2 hover:text-white disabled:opacity-45"
                      >
                        <Copy className="h-3 w-3" aria-hidden="true" />
                        <span>Copy to Global</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => void handleSaveAboutYouProfile(false)}
                      disabled={
                        savingProfile ||
                        (!profileDirty &&
                          !(Boolean(profileDraft.syncToGlobalMemory) && hasPendingProfileSync))
                      }
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[#5865F2] px-3 text-xs font-semibold text-white transition-colors hover:bg-[#4752C4] disabled:cursor-not-allowed disabled:bg-elevated-2 disabled:text-[#80848E] focus-visible:outline-2 focus-visible:outline-[#5865F2]"
                    >
                      {savingProfile ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      ) : (
                        <Save className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                      <span>
                        {profileDraft.syncToGlobalMemory &&
                        (pendingProfileSyncCount > 0 || hasPendingProfileSync)
                          ? 'Save & Copy'
                          : 'Save Profile'}
                      </span>
                    </button>
                  </div>
                </div>
              </section>

              {/* Global Memory Bullet Items */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[#DBDEE1]">
                    Global Memory items
                  </span>
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-[11px] tabular-nums text-[#80848E]">
                      {(editGlobalRaw ? globalDraft : globalMemory.content).length}/
                      {MAX_GLOBAL_MEMORY_CHARS}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        cancelInlineEdit();
                        setGlobalDraft(globalMemory.content);
                        setEditGlobalRaw((v) => !v);
                      }}
                      className="inline-flex items-center gap-1 rounded-md border border-hairline bg-elevated px-2 py-0.5 text-[11px] font-medium text-[#B5BAC1] transition-colors hover:bg-elevated-2 hover:text-white"
                    >
                      <Pencil className="h-2.5 w-2.5" aria-hidden="true" />
                      <span>{editGlobalRaw ? 'Bullets' : 'Raw'}</span>
                    </button>
                  </div>
                </div>

                {editGlobalRaw ? (
                  <div className="space-y-2">
                    <textarea
                      id="global-memory-textarea"
                      aria-label="Raw Global Memory notes"
                      value={globalDraft}
                      onChange={(e) => setGlobalDraft(e.target.value)}
                      maxLength={MAX_GLOBAL_MEMORY_CHARS}
                      rows={9}
                      placeholder="- Durable facts about you shared across personas (e.g. hardware, timezone, work, pets, long-term preferences)..."
                      className="w-full resize-y rounded-xl border border-hairline bg-canvas px-3.5 py-3 text-sm leading-relaxed text-[#F2F3F5] placeholder-[#6D717A] focus:border-[#5865F2] focus:outline-none"
                    />
                    <div className="flex items-center justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setGlobalDraft(globalMemory.content);
                          setEditGlobalRaw(false);
                        }}
                        className="h-8 rounded-lg px-2.5 text-xs font-medium text-[#949BA4] hover:bg-elevated hover:text-white"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleSaveGlobalRawClick()}
                        disabled={savingGlobal || !globalDirty}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[#5865F2] px-3 text-xs font-semibold text-white transition-colors hover:bg-[#4752C4] disabled:cursor-not-allowed disabled:bg-elevated-2 disabled:text-[#80848E]"
                      >
                        {savingGlobal ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                        ) : savedGlobalFlash ? (
                          <Check className="h-3.5 w-3.5 text-[#57F287]" aria-hidden="true" />
                        ) : (
                          <Save className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        <span>{savedGlobalFlash ? 'Saved' : 'Save'}</span>
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-2">
                    {globalItems.length === 0 && !isFiltering ? (
                      <div className="rounded-xl border border-dashed border-hairline bg-[#131417] px-4 py-5 text-center text-xs text-[#80848E]">
                        No global memory items yet. Add durable cross-persona facts below (e.g.,
                        hardware, work, pets, preferences).
                      </div>
                    ) : isFiltering && filteredGlobalItems.length === 0 ? (
                      <div
                        data-testid="global-memory-no-matches"
                        className="flex flex-col items-center justify-center rounded-xl border border-dashed border-hairline bg-[#131417] px-4 py-6 text-center"
                      >
                        <Search className="h-4 w-4 text-[#6D717A]" aria-hidden="true" />
                        <p className="mt-2 text-xs font-medium text-[#B5BAC1]">
                          {matchedAboutYouFields.length > 0
                            ? `No Global Memory items match "${trimmedSearch}"`
                            : `No matches for "${trimmedSearch}"`}
                        </p>
                        {matchedAboutYouFields.length > 0 && (
                          <p className="mt-1 text-[11px] text-[#80848E]">
                            Matched in About You above.
                          </p>
                        )}
                        <button
                          type="button"
                          onClick={handleClearSearch}
                          className="mt-2.5 inline-flex h-7 items-center gap-1 rounded-lg border border-hairline bg-elevated px-2.5 text-[11px] font-medium text-[#DBDEE1] transition-colors hover:bg-elevated-2 hover:text-white focus-visible:outline-2 focus-visible:outline-[#5865F2]"
                        >
                          <X className="h-3 w-3" aria-hidden="true" />
                          <span>Clear search</span>
                        </button>
                      </div>
                    ) : (
                      <ul
                        className="space-y-1.5"
                        data-testid="global-memory-items"
                      >
                        {filteredGlobalItems.map((entry) => {
                          const isEditingThis =
                            editingTarget?.layer === 'global' &&
                            editingTarget.index === entry.index;
                          return (
                            <li
                              key={`${entry.index}-${entry.text}`}
                              data-testid={`global-memory-item-${entry.index}`}
                              className={`group flex items-start justify-between gap-2 rounded-xl border px-3 py-2 text-xs leading-relaxed text-[#E3E5E8] transition-colors ${
                                isEditingThis
                                  ? 'border-[#5865F2]/70 bg-[#181B29]'
                                  : 'border-hairline bg-[#131417]'
                              }`}
                            >
                              <div className="flex min-w-0 flex-1 items-start gap-2">
                                <span
                                  aria-hidden="true"
                                  className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[#57F287]/75"
                                />
                                {isEditingThis ? (
                                  <div className="min-w-0 flex-1 space-y-1">
                                    <textarea
                                      ref={inlineEditTextareaRef}
                                      rows={1}
                                      value={editingDraft}
                                      maxLength={MAX_MEMORY_ITEM_CHARS}
                                      disabled={savingGlobal}
                                      aria-label="Edit global memory item"
                                      data-testid={`global-memory-inline-input-${entry.index}`}
                                      onChange={(e) => {
                                        setEditingDraft(e.target.value);
                                        if (editingHint) setEditingHint(null);
                                        autoSizeInlineTextarea(e.currentTarget);
                                      }}
                                      onKeyDown={(e) => {
                                        if (e.key === 'Enter' && !e.shiftKey) {
                                          e.preventDefault();
                                          void handleSaveInlineGlobalEdit(entry.index);
                                        } else if (e.key === 'Escape') {
                                          e.preventDefault();
                                          e.stopPropagation();
                                          cancelInlineEdit();
                                        }
                                      }}
                                      className="block w-full resize-none overflow-y-auto rounded-lg border border-[#5865F2]/60 bg-canvas px-2.5 py-1.5 text-xs leading-relaxed text-[#F2F3F5] placeholder-[#6D717A] focus:border-[#5865F2] focus:outline-none disabled:opacity-50"
                                    />
                                    {editingHint && (
                                      <p
                                        role="alert"
                                        data-testid="memory-inline-edit-hint"
                                        className="text-[10px] leading-snug text-[#FCE4B3]"
                                      >
                                        {editingHint}
                                      </p>
                                    )}
                                  </div>
                                ) : (
                                  <span
                                    onClick={() => {
                                      if (hasActiveTextSelection()) return;
                                      startInlineEditGlobal(entry.index, entry.text);
                                    }}
                                    title="Click to edit"
                                    className="min-w-0 flex-1 cursor-text break-words rounded-sm transition-colors hover:text-white"
                                  >
                                    {renderHighlightedText(entry.text, trimmedSearch)}
                                  </span>
                                )}
                              </div>
                              <div className="flex shrink-0 items-center gap-0.5">
                                {isEditingThis ? (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => void handleSaveInlineGlobalEdit(entry.index)}
                                      disabled={savingGlobal}
                                      aria-label="Save global memory edit"
                                      title="Save (Enter)"
                                      data-testid={`global-memory-inline-save-${entry.index}`}
                                      className="flex h-6 w-6 items-center justify-center rounded-md bg-[#23A55A]/20 text-[#57F287] transition-colors hover:bg-[#23A55A]/35 hover:text-white disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-[#5865F2]"
                                    >
                                      {savingGlobal ? (
                                        <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                                      ) : (
                                        <Check className="h-3.5 w-3.5" aria-hidden="true" />
                                      )}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={cancelInlineEdit}
                                      disabled={savingGlobal}
                                      aria-label="Cancel global memory edit"
                                      title="Cancel (Esc)"
                                      data-testid={`global-memory-inline-cancel-${entry.index}`}
                                      className="flex h-6 w-6 items-center justify-center rounded-md text-[#8B909A] transition-colors hover:bg-elevated-2 hover:text-white disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-[#5865F2]"
                                    >
                                      <X className="h-3.5 w-3.5" aria-hidden="true" />
                                    </button>
                                  </>
                                ) : (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => startInlineEditGlobal(entry.index, entry.text)}
                                      disabled={savingGlobal}
                                      aria-label={`Edit global memory item: ${entry.text}`}
                                      title="Edit item"
                                      data-testid={`global-memory-edit-${entry.index}`}
                                      className="flex h-6 w-6 items-center justify-center rounded-md text-[#6D717A] transition-colors hover:bg-elevated-2 hover:text-[#DBDEE1] disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-[#5865F2]"
                                    >
                                      <Pencil className="h-3 w-3" aria-hidden="true" />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => void handleRemoveGlobalItem(entry.index)}
                                      disabled={savingGlobal}
                                      aria-label={`Delete global memory item: ${entry.text}`}
                                      title="Remove item"
                                      className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[#6D717A] transition-colors hover:bg-[#2E1A1C] hover:text-[#F2797D] disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-[#5865F2]"
                                    >
                                      <X className="h-3.5 w-3.5" aria-hidden="true" />
                                    </button>
                                  </>
                                )}
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                    )}

                    <form onSubmit={(e) => void handleAddGlobalItem(e)} className="flex gap-2">
                      <input
                        type="text"
                        value={newGlobalItem}
                        onChange={(e) => setNewGlobalItem(e.target.value)}
                        placeholder="+ Add global memory item..."
                        aria-label="Add global memory item"
                        maxLength={240}
                        className="h-9 min-w-0 flex-1 rounded-lg border border-hairline bg-canvas px-3 text-xs text-[#F2F3F5] placeholder-[#6D717A] focus:border-[#5865F2] focus:outline-none"
                      />
                      <button
                        type="submit"
                        disabled={savingGlobal || !newGlobalItem.trim()}
                        className="inline-flex h-9 shrink-0 items-center gap-1 rounded-lg border border-hairline bg-elevated px-3 text-xs font-medium text-[#DBDEE1] transition-colors hover:bg-elevated-2 hover:text-white disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-[#5865F2]"
                      >
                        <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Add</span>
                      </button>
                    </form>
                  </div>
                )}
              </div>
            </div>
          ) : activeTab === 'today' ? (
            (() => {
              const wakingDayStartIso =
                injectionPreview.todayArcWakingDayStartedAt ?? activeTodayArc.wakingDayStartedAt;
              const wakingDayStartClock = wakingDayStartIso
                ? formatShortClockTime(Date.parse(wakingDayStartIso))
                : '';
              const todayArcEstimatedTokens =
                injectionPreview.todayArcLines.length > 0
                  ? Math.ceil(injectionPreview.todayArcLines.join('\n').length / 4)
                  : 0;
              const isTodayArcInjected = memoryEnabled && todayArcEnabled;

              return (
                <div role="tabpanel" className="space-y-3.5">
                  {!memoryEnabled && (
                    <div className="rounded-lg border border-[#F0B232]/40 bg-[#262014] px-3 py-2 text-xs text-[#FCE4B3]">
                      <strong>Memory: Off</strong> for {persona.name}. Enable{' '}
                      <em>Memory Enabled</em> on the Persona tab to inject Today&apos;s Arc.
                    </div>
                  )}

                  {/* Today's Arc (Waking-Day Rolling Timeline) */}
                  <section
                    aria-label="Today's Arc"
                    data-testid="today-arc-section"
                    className="space-y-2.5 rounded-xl border border-hairline bg-[#131417] p-3.5"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <h3 className="text-xs font-semibold text-[#F2F3F5]">
                            Today&apos;s Arc
                          </h3>
                          <span
                            data-testid="today-arc-beat-count"
                            className="rounded-full bg-elevated-2 px-1.5 py-0.5 font-mono text-[10px] leading-none tabular-nums text-[#DBDEE1]"
                          >
                            {activeTodayArc.beats.length}{' '}
                            {activeTodayArc.beats.length === 1 ? 'beat' : 'beats'}
                          </span>
                        </div>
                        <p
                          data-testid="today-arc-waking-day-line"
                          className="mt-1 font-mono text-[10.5px] leading-snug text-[#B5BAC1]"
                        >
                          {activeTodayArc.beats.length > 0 && wakingDayStartClock
                            ? `Waking day since ${wakingDayStartClock} · resets after 5h idle`
                            : 'Starts on your next call · resets after 5h idle'}
                        </p>
                        <p className="mt-1 text-[11px] leading-snug text-[#80848E]">
                          {!memoryEnabled
                            ? `Memory: Off for ${persona.name} — Today's Arc is paused.`
                            : todayArcEnabled
                              ? 'Waking-day timeline injected quietly at Start Call & Text DM. Builds automatically during long calls.'
                              : "Paused — enable to keep a rolling timeline across today's calls."}
                        </p>
                      </div>

                      <button
                        type="button"
                        role="switch"
                        disabled={!memoryEnabled || !onToggleTodayArcEnabled}
                        aria-checked={memoryEnabled && todayArcEnabled}
                        aria-label="Enable Today's Arc"
                        data-testid="toggle-today-arc-enabled"
                        onClick={() => void handleToggleTodayArcClick()}
                        className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] ${
                          memoryEnabled && todayArcEnabled ? 'bg-[#23A55A]' : 'bg-white/[0.12]'
                        }`}
                      >
                        <span
                          className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                            memoryEnabled && todayArcEnabled ? 'translate-x-6' : 'translate-x-1'
                          }`}
                        />
                      </button>
                    </div>

                    {/* Mid-call compression re-anchor toggle (Live 1 only, opt-in) */}
                    {onToggleTodayArcMidCallRefresh && (
                      <div
                        className={`flex flex-wrap items-center justify-between gap-2 border-t border-hairline/70 pt-2 transition-opacity ${
                          !memoryEnabled || !todayArcEnabled ? 'opacity-45' : ''
                        }`}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-[11px] font-medium text-[#DBDEE1]">
                              Mid-call refresh
                            </span>
                            <span className="rounded bg-elevated-2 px-1.5 py-0.5 font-mono text-[9px] leading-none text-[#9BA6FA]">
                              Live 1 only
                            </span>
                          </div>
                          <p className="mt-0.5 text-[10px] leading-snug text-[#80848E]">
                            {persona.mode === 'duplex' || isActivePersonaDuplex
                              ? 'Silently re-anchors Live 1 calls after 14k→8k compression (not used on Duplex 1).'
                              : 'Silently re-anchors after 14k→8k compression when idle so hour-1 context stays fresh.'}
                          </p>
                        </div>

                        <button
                          type="button"
                          role="switch"
                          disabled={!memoryEnabled || !todayArcEnabled}
                          aria-checked={
                            memoryEnabled && todayArcEnabled && todayArcMidCallRefreshEnabled
                          }
                          aria-label="Mid-call refresh after Live 1 compression"
                          data-testid="toggle-today-arc-mid-call-refresh"
                          onClick={() => void handleToggleTodayArcMidCallRefreshClick()}
                          className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] ${
                            memoryEnabled && todayArcEnabled && todayArcMidCallRefreshEnabled
                              ? 'bg-[#5865F2]'
                              : 'bg-white/[0.12]'
                          }`}
                        >
                          <span
                            className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${
                              memoryEnabled && todayArcEnabled && todayArcMidCallRefreshEnabled
                                ? 'translate-x-4.5'
                                : 'translate-x-1'
                            }`}
                          />
                        </button>
                      </div>
                    )}

                    {isActivePersonaInCall &&
                      !isActivePersonaDuplex &&
                      (() => {
                        const lastWipeSummaryText = formatLastWipeSummary(liveCompressionStats);
                        const hasRefreshActivity =
                          Boolean(liveArcRefreshStatus && liveArcRefreshStatus.status !== 'idle') ||
                          Boolean(liveArcRefreshStatus?.refreshedAtMs);
                        if (!hasRefreshActivity && !lastWipeSummaryText) return null;
                        const refreshDisplay = deriveMidCallRefreshDisplay({
                          isLive1: true,
                          memoryEnabled,
                          todayArcEnabled,
                          midCallRefreshEnabled: todayArcMidCallRefreshEnabled,
                          refreshStatus: liveArcRefreshStatus,
                          lastWipeAtMs: liveCompressionStats?.lastWipe?.atMs ?? null,
                        });
                        return (
                          <div
                            data-testid="today-arc-mid-call-status"
                            className="space-y-1 rounded-lg border border-[#5865F2]/30 bg-[#1A1D30] px-2.5 py-1.5 font-mono text-[10px] leading-snug text-[#C5CCFF]"
                          >
                            {lastWipeSummaryText && (
                              <div className="text-[#FCE4B3]">{lastWipeSummaryText}</div>
                            )}
                            {hasRefreshActivity && (
                              <div
                                className={
                                  refreshDisplay.tone === 'amber'
                                    ? 'text-[#F6C860]'
                                    : refreshDisplay.tone === 'good'
                                      ? 'text-[#7BF2A4]'
                                      : 'text-[#C5CCFF]'
                                }
                              >
                                Mid-call refresh: {refreshDisplay.label}
                                {refreshDisplay.detail ? ` · ${refreshDisplay.detail}` : ''}
                              </div>
                            )}
                          </div>
                        );
                      })()}

                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-hairline/70 pt-2">
                      <span
                        data-testid="today-arc-injection-status"
                        className={`font-mono text-[10.5px] tabular-nums ${
                          isTodayArcInjected
                            ? activeTodayArc.beats.length > 0
                              ? 'text-[#7BF2A4]'
                              : 'text-[#8B909A]'
                            : 'text-[#F0B232]'
                        }`}
                      >
                        {isTodayArcInjected
                          ? `Injected · ~${todayArcEstimatedTokens} tok`
                          : 'Paused / Off'}
                      </span>

                      {activeTodayArc.beats.length > 0 && onClearTodayArc && (
                        <div className="flex flex-wrap items-center gap-1">
                          {confirmClearTodayArc ? (
                            <>
                              <button
                                type="button"
                                data-testid="confirm-clear-today-arc"
                                disabled={clearingTodayArc}
                                onClick={() => void handleClearTodayArcClick()}
                                className="inline-flex h-6 items-center gap-1 rounded-md border border-[#DA373C]/60 bg-[#2E1A1C] px-2 text-[11px] font-semibold text-[#F8B4B7] transition-colors hover:bg-[#3B2023] disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-[#5865F2]"
                              >
                                {clearingTodayArc ? (
                                  <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                                ) : (
                                  <Trash2 className="h-3 w-3" aria-hidden="true" />
                                )}
                                <span>Clear Today?</span>
                              </button>
                              <button
                                type="button"
                                aria-label="Cancel clear Today's Arc"
                                onClick={() => setConfirmClearTodayArc(false)}
                                className="flex h-6 w-6 items-center justify-center rounded-md border border-hairline bg-elevated text-[#949BA4] transition-colors hover:bg-elevated-2 hover:text-white focus-visible:outline-2 focus-visible:outline-[#5865F2]"
                              >
                                <X className="h-3 w-3" aria-hidden="true" />
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              data-testid="clear-today-arc"
                              disabled={clearingTodayArc}
                              onClick={() => void handleClearTodayArcClick()}
                              className="inline-flex h-6 items-center gap-1 rounded-md border border-hairline bg-elevated px-2 text-[11px] font-medium text-[#B5BAC1] transition-colors hover:border-[#DA373C]/45 hover:bg-[#2E1A1C] hover:text-[#F8B4B7] disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-[#5865F2]"
                            >
                              <Trash2 className="h-3 w-3" aria-hidden="true" />
                              <span>Clear Today</span>
                            </button>
                          )}
                        </div>
                      )}
                    </div>

                    {activeTodayArc.beats.length === 0 ? (
                      <div
                        data-testid="today-arc-empty"
                        className="rounded-lg border border-dashed border-hairline bg-canvas/70 px-3 py-4 text-center text-[11px] leading-relaxed text-[#80848E]"
                      >
                        No waking-day beats yet. Checkpoints save automatically every ~55 turns
                        mid-call or at call end (8+ turns).
                      </div>
                    ) : isFiltering && filteredTodayArcBeats.length === 0 ? (
                      <div
                        data-testid="today-arc-no-matches"
                        className="flex flex-col items-center justify-center rounded-lg border border-dashed border-hairline bg-canvas/60 px-4 py-5 text-center"
                      >
                        <Search className="h-4 w-4 text-[#6D717A]" aria-hidden="true" />
                        <p className="mt-2 text-xs font-medium text-[#B5BAC1]">
                          No beats in Today&apos;s Arc match &ldquo;{trimmedSearch}&rdquo;
                        </p>
                        <button
                          type="button"
                          onClick={handleClearSearch}
                          className="mt-2.5 inline-flex h-7 items-center gap-1 rounded-lg border border-hairline bg-elevated px-2.5 text-[11px] font-medium text-[#DBDEE1] transition-colors hover:bg-elevated-2 hover:text-white focus-visible:outline-2 focus-visible:outline-[#5865F2]"
                        >
                          <X className="h-3 w-3" aria-hidden="true" />
                          <span>Clear search</span>
                        </button>
                      </div>
                    ) : (
                      <ul className="space-y-1.5" data-testid="today-arc-beats-list">
                        {filteredTodayArcBeats.map((beat) => (
                          <li
                            key={beat.id}
                            data-testid={`today-arc-beat-${beat.id}`}
                            className="group flex items-start justify-between gap-2 rounded-lg border border-hairline bg-canvas/80 px-2.5 py-2 text-xs leading-relaxed text-[#E3E5E8]"
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1.5 text-[10px] leading-none text-[#8B909A]">
                                <span className="font-mono font-medium tabular-nums text-[#B4BDFF]">
                                  {renderHighlightedText(beat.timeLabel, trimmedSearch)}
                                </span>
                                {beat.turnCount > 0 && (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    <span className="font-mono tabular-nums">
                                      {beat.turnCount} turns
                                    </span>
                                  </>
                                )}
                                {beat.compacted && (
                                  <span className="rounded bg-[#5865F2]/18 px-1.5 py-0.5 text-[9px] font-medium text-[#C5CCFF]">
                                    Compacted
                                  </span>
                                )}
                              </div>
                              <p className="mt-1 break-words text-xs leading-relaxed text-[#DBDEE1]">
                                {renderHighlightedText(beat.summary, trimmedSearch)}
                              </p>
                            </div>

                            {onDeleteTodayArcBeat && (
                              <button
                                type="button"
                                onClick={() => void handleDeleteTodayArcBeatClick(beat.id)}
                                disabled={deletingArcBeatId === beat.id}
                                aria-label={`Delete Today's Arc beat: ${beat.summary}`}
                                title="Remove this beat"
                                data-testid={`delete-today-arc-beat-${beat.id}`}
                                className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[#6D717A] transition-colors hover:bg-[#2E1A1C] hover:text-[#F2797D] disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-[#5865F2]"
                              >
                                {deletingArcBeatId === beat.id ? (
                                  <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                                ) : (
                                  <Trash2 className="h-3 w-3" aria-hidden="true" />
                                )}
                              </button>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}
                  </section>
                </div>
              );
            })()
          ) : (
            (() => {
              const isRecapsInjectionActive = memoryEnabled && personaMemory.injectRecaps;
              const isTodayArcCoveringCalls =
                isRecapsInjectionActive && injectionPreview.todayArcBeatCount > 0;
              const arcCutoffClock = injectionPreview.todayArcWakingDayStartedAt
                ? formatShortClockTime(Date.parse(injectionPreview.todayArcWakingDayStartedAt))
                : '';
              const latestCoveredClock = formatLatestCoveredSummaryClock(
                summaryBuckets.coveredByTodayArc
              );
              const coveredSubtitle =
                arcCutoffClock && latestCoveredClock && arcCutoffClock !== latestCoveredClock
                  ? `since ${arcCutoffClock} · latest ${latestCoveredClock}`
                  : latestCoveredClock
                    ? `latest ${latestCoveredClock}`
                    : arcCutoffClock
                      ? `since ${arcCutoffClock}`
                      : '';
              const coveredByArcTooltip = arcCutoffClock
                ? `Today's Arc covers calls from ${arcCutoffClock} onward, so this recap isn't injected separately.`
                : "Today's Arc covers today's calls, so this recap isn't injected separately.";
              const showInjectedSection =
                (isRecapsInjectionActive && !isFiltering) || summaryBuckets.injected.length > 0;
              const showCoveredByArcSection = summaryBuckets.coveredByTodayArc.length > 0;
              const isCoveredByArcOpen = isFiltering ? true : coveredByArcExpanded;
              const showArchiveSection = summaryBuckets.archive.length > 0;
              const archiveReasonLabel = !isRecapsInjectionActive
                ? 'Recaps injection is off'
                : isTodayArcCoveringCalls
                  ? 'Older than the top 2 injected recaps'
                  : `Older than the top ${DEFAULT_MAX_INJECTED_SUMMARIES} injected recaps`;

              const renderSummaryCard = (
                entry: FilteredCallSummaryItem,
                bucket: 'injected' | 'covered' | 'archive'
              ) => {
                const { summary: item, dateLabel, modeLabel } = entry;
                const durationBadge = formatCallJournalDuration(item.durationSeconds);
                const endReasonBadge = getCallEndRecapBadgeLabel(item.endReason);
                const jumpState = resolveCallSummaryJumpState(item, {
                  isSyncedMode,
                  loadedCaptionIds,
                });
                const displayDateIso = item.startedAt ?? item.createdAt;
                const canJumpToStart = Boolean(
                  jumpState.canJump && item.startMessageId && onJumpToCallStart
                );

                return (
                  <li
                    key={item.id}
                    data-testid={`call-summary-card-${item.id}`}
                    className={`group rounded-xl border p-3.5 transition-colors ${
                      bucket === 'injected'
                        ? 'border-[#23A55A]/25 bg-[#121815] hover:border-[#23A55A]/45'
                        : 'border-hairline bg-[#131417] hover:border-white/[0.1]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[#80848E]">
                        <time
                          dateTime={displayDateIso}
                          title={new Date(displayDateIso).toLocaleString()}
                          className="font-medium text-[#B5BAC1]"
                        >
                          {renderHighlightedText(dateLabel, trimmedSearch)}
                        </time>
                        <span aria-hidden="true">·</span>
                        <span
                          className={`rounded-full px-1.5 py-0.5 text-[10px] font-semibold leading-none ${
                            item.mode === 'duplex'
                              ? 'bg-[#5865F2]/20 text-[#B4BDFF]'
                              : 'bg-elevated-2 text-[#B5BAC1]'
                          }`}
                        >
                          {renderHighlightedText(modeLabel, trimmedSearch)}
                        </span>
                        {durationBadge && (
                          <span
                            data-testid={`call-summary-duration-${item.id}`}
                            className="inline-flex items-center gap-1 rounded-full border border-hairline bg-elevated px-1.5 py-0.5 font-mono text-[10px] leading-none tabular-nums text-[#C5C9D0]"
                          >
                            <Clock className="h-2.5 w-2.5 text-[#8B909A]" aria-hidden="true" />
                            <span>{renderHighlightedText(durationBadge, trimmedSearch)}</span>
                          </span>
                        )}
                        {item.messageCount > 0 && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>{item.messageCount} turns</span>
                          </>
                        )}
                        {endReasonBadge && (
                          <span
                            data-testid={`call-summary-end-reason-${item.id}`}
                            title={formatCallEndRecapTooltip(item.endReason, item.endDetail)}
                            className="rounded-full border border-[#F0B232]/25 bg-[#221C11]/70 px-1.5 py-0.5 text-[10px] font-medium leading-none text-[#DFC48E]"
                          >
                            {renderHighlightedText(endReasonBadge, trimmedSearch)}
                          </span>
                        )}
                        {bucket === 'injected' && (
                          <span
                            data-testid={`call-summary-injected-${item.id}`}
                            title="Included in next Start Call memory"
                            className="rounded bg-[#23A55A]/15 px-1.5 py-0.5 text-[10px] font-medium text-[#57F287]"
                          >
                            Injected
                          </span>
                        )}
                        {bucket === 'covered' && (
                          <span
                            data-testid={`call-summary-covered-by-arc-${item.id}`}
                            title={coveredByArcTooltip}
                            className="rounded border border-white/[0.08] bg-white/[0.04] px-1.5 py-0.5 text-[10px] font-medium text-[#8B909A]"
                          >
                            Covered by Arc
                          </span>
                        )}
                      </div>

                      <button
                        type="button"
                        onClick={() => void handleDeleteSummaryClick(item.id)}
                        disabled={deletingSummaryId === item.id}
                        aria-label="Delete call summary"
                        title="Delete this call summary"
                        className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[#6D717A] transition-colors hover:bg-[#2E1A1C] hover:text-[#F2797D] disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-[#5865F2]"
                      >
                        {deletingSummaryId === item.id ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                        ) : (
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                      </button>
                    </div>

                    <p className="mt-2 text-xs leading-relaxed text-[#DBDEE1]">
                      {renderHighlightedText(item.summary, trimmedSearch)}
                    </p>

                    {(canJumpToStart || jumpState.unavailableReason === 'deleted') && (
                      <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-hairline/70 pt-2">
                        {canJumpToStart ? (
                          <button
                            type="button"
                            data-testid={`jump-to-call-start-${item.id}`}
                            onClick={() => {
                              const anchorId = item.startMessageId;
                              if (!anchorId) return;
                              onClose();
                              void onJumpToCallStart?.(persona.id, anchorId);
                            }}
                            title="Jump to the opening message of this call"
                            className="inline-flex h-6 items-center gap-1 rounded-md border border-[#5865F2]/35 bg-[#5865F2]/12 px-2 text-[11px] font-medium text-[#C5CCFF] transition-colors hover:border-[#5865F2]/60 hover:bg-[#5865F2]/25 hover:text-white focus-visible:outline-2 focus-visible:outline-[#5865F2]"
                          >
                            <CornerDownRight className="h-3 w-3 shrink-0" aria-hidden="true" />
                            <span>Jump to Call</span>
                          </button>
                        ) : (
                          <span
                            data-testid={`jump-to-call-unavailable-${item.id}`}
                            className="text-[11px] text-[#6D717A]"
                          >
                            Opening message deleted
                          </span>
                        )}
                      </div>
                    )}
                  </li>
                );
              };

              return (
                <div role="tabpanel" className="space-y-3.5">
                  <div
                    data-testid="recaps-toggle-bar"
                    className="flex flex-wrap items-start justify-between gap-2.5 rounded-xl border border-hairline bg-[#131417] px-3.5 py-2.5"
                  >
                    <p className="min-w-0 flex-1 text-xs leading-relaxed text-[#949BA4]">
                      {!memoryEnabled ? (
                        <>
                          <strong className="text-[#FCE4B3]">Memory: Off</strong> — Recap injection
                          is OFF · 0 injected (history kept for search &amp; Jump to Call).
                        </>
                      ) : !personaMemory.injectRecaps ? (
                        <>
                          Recap injection is <strong className="text-[#DBDEE1]">OFF</strong> · 0
                          injected (history kept for search &amp; Jump to Call).
                        </>
                      ) : isTodayArcCoveringCalls ? (
                        arcCutoffClock ? (
                          <>
                            Up to <strong className="text-[#DBDEE1]">2</strong> prior recaps
                            injected (calls from{' '}
                            <span className="font-mono text-[#DBDEE1]">{arcCutoffClock}</span>{' '}
                            onward are covered by Today&apos;s Arc).
                          </>
                        ) : (
                          <>
                            Up to <strong className="text-[#DBDEE1]">2</strong> prior recaps
                            injected (today&apos;s calls are covered by Today&apos;s Arc).
                          </>
                        )
                      ) : (
                        <>
                          Up to{' '}
                          <strong className="text-[#DBDEE1]">
                            {DEFAULT_MAX_INJECTED_SUMMARIES}
                          </strong>{' '}
                          most recent recaps injected at Start Call.
                        </>
                      )}
                    </p>

                    <button
                      type="button"
                      role="switch"
                      disabled={!memoryEnabled}
                      aria-checked={memoryEnabled && personaMemory.injectRecaps}
                      aria-label="Include Call Recaps in calls"
                      onClick={() => void handleToggleInjectRecaps()}
                      className={`relative mt-0.5 inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] ${
                        memoryEnabled && personaMemory.injectRecaps
                          ? 'bg-[#5865F2]'
                          : 'bg-white/[0.12]'
                      }`}
                    >
                      <span
                        className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                          memoryEnabled && personaMemory.injectRecaps
                            ? 'translate-x-6'
                            : 'translate-x-1'
                        }`}
                      />
                    </button>
                  </div>

                  {summaries.length === 0 && !isFiltering ? (
                    <div className="flex min-h-[180px] flex-col items-center justify-center rounded-xl border border-dashed border-hairline bg-[#131417] px-5 py-8 text-center">
                      <Clock className="h-6 w-6 text-[#6D717A]" aria-hidden="true" />
                      <p className="mt-2.5 text-sm font-medium text-[#B5BAC1]">
                        No call recaps yet
                      </p>
                      <p className="mt-1 max-w-xs text-xs leading-relaxed text-[#80848E]">
                        Finish a call with 2+ turns or click <strong>Consolidate Now</strong> on
                        the Persona tab to save a crisp 1-sentence recap.
                      </p>
                    </div>
                  ) : filteredSummaries.length === 0 ? (
                    <div
                      data-testid="call-summaries-no-matches"
                      className="flex min-h-[160px] flex-col items-center justify-center rounded-xl border border-dashed border-hairline bg-[#131417] px-5 py-8 text-center"
                    >
                      <Search className="h-5 w-5 text-[#6D717A]" aria-hidden="true" />
                      <p className="mt-2 text-xs font-medium text-[#B5BAC1]">
                        No matches for &ldquo;{trimmedSearch}&rdquo;
                      </p>
                      <div className="mt-2.5 flex flex-wrap items-center justify-center gap-1.5">
                        <button
                          type="button"
                          onClick={handleClearSearch}
                          className="inline-flex h-7 items-center gap-1 rounded-lg border border-hairline bg-elevated px-2.5 text-[11px] font-medium text-[#DBDEE1] transition-colors hover:bg-elevated-2 hover:text-white focus-visible:outline-2 focus-visible:outline-[#5865F2]"
                        >
                          <X className="h-3 w-3" aria-hidden="true" />
                          <span>Clear search</span>
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-3.5" data-testid="call-summaries-list">
                      {/* Bucket 1: Injected at Start Call (pinned on top) */}
                      {showInjectedSection && (
                        <section
                          aria-label="Injected at Start Call"
                          data-testid="recaps-bucket-injected"
                          className="space-y-2.5 rounded-xl border border-[#23A55A]/30 bg-[#0F1913]/75 p-3"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5">
                              <span
                                aria-hidden="true"
                                className="h-2 w-2 shrink-0 rounded-full bg-[#57F287]"
                              />
                              <h3 className="text-xs font-semibold text-[#7BF2A4]">
                                Injected at Start Call ({summaryBuckets.injected.length})
                              </h3>
                            </div>
                          </div>

                          {summaryBuckets.injected.length > 0 ? (
                            <ul className="space-y-2" data-testid="call-summaries-injected-list">
                              {summaryBuckets.injected.map((entry) =>
                                renderSummaryCard(entry, 'injected')
                              )}
                            </ul>
                          ) : (
                            <p
                              data-testid="recaps-injected-empty-note"
                              className="text-xs leading-relaxed text-[#94A89B]"
                            >
                              {isTodayArcCoveringCalls && arcCutoffClock
                                ? `No prior recaps before ${arcCutoffClock} to inject.`
                                : 'No prior recaps to inject.'}
                            </p>
                          )}
                        </section>
                      )}

                      {/* Bucket 2: Covered by Today's Arc (collapsible, collapsed by default) */}
                      {showCoveredByArcSection && (
                        <section
                          aria-label="Covered by Today's Arc"
                          data-testid="recaps-bucket-covered-by-arc"
                          className="overflow-hidden rounded-xl border border-hairline bg-[#131417]/90"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
                            <button
                              type="button"
                              aria-expanded={isCoveredByArcOpen}
                              data-testid="recaps-covered-by-arc-toggle"
                              onClick={() => setCoveredByArcExpanded((open) => !open)}
                              className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-xs font-medium text-[#B5BAC1] transition-colors hover:text-white focus-visible:outline-2 focus-visible:outline-[#5865F2]"
                            >
                              {isCoveredByArcOpen ? (
                                <ChevronDown
                                  className="h-3.5 w-3.5 shrink-0 text-[#8B909A]"
                                  aria-hidden="true"
                                />
                              ) : (
                                <ChevronRight
                                  className="h-3.5 w-3.5 shrink-0 text-[#8B909A]"
                                  aria-hidden="true"
                                />
                              )}
                              <span className="min-w-0 flex-1">
                                <span className="block truncate">
                                  Covered by Today&apos;s Arc (
                                  {summaryBuckets.coveredByTodayArc.length})
                                </span>
                                {coveredSubtitle && (
                                  <span
                                    data-testid="recaps-covered-by-arc-times"
                                    className="mt-0.5 block font-mono text-[10px] font-normal leading-tight tabular-nums text-[#8B909A]"
                                  >
                                    {coveredSubtitle}
                                  </span>
                                )}
                              </span>
                            </button>

                            <button
                              type="button"
                              data-testid="recaps-view-today-button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setActiveTab('today');
                              }}
                              className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[#5865F2]/35 bg-[#5865F2]/12 px-2 py-0.5 text-[11px] font-medium whitespace-nowrap text-[#C5CCFF] transition-colors hover:border-[#5865F2]/60 hover:bg-[#5865F2]/25 hover:text-white focus-visible:outline-2 focus-visible:outline-[#5865F2]"
                            >
                              <span>View Today</span>
                              <ArrowRight className="h-3 w-3 shrink-0" aria-hidden="true" />
                            </button>
                          </div>

                          {isCoveredByArcOpen && (
                            <div className="border-t border-hairline/70 p-2.5">
                              <ul
                                className="space-y-2"
                                data-testid="call-summaries-covered-list"
                              >
                                {summaryBuckets.coveredByTodayArc.map((entry) =>
                                  renderSummaryCard(entry, 'covered')
                                )}
                              </ul>
                            </div>
                          )}
                        </section>
                      )}

                      {/* Bucket 3: Archive · Not Injected */}
                      {showArchiveSection && (
                        <section
                          aria-label="Archive — Not Injected"
                          data-testid="recaps-bucket-archive"
                          className={`space-y-2.5 ${
                            showInjectedSection || showCoveredByArcSection
                              ? 'border-t border-hairline pt-3.5'
                              : ''
                          }`}
                        >
                          <div className="space-y-0.5 px-0.5">
                            <h3 className="text-xs font-semibold text-[#B5BAC1]">
                              Archive · Not Injected ({summaryBuckets.archive.length})
                            </h3>
                            <p
                              data-testid="recaps-archive-reason"
                              className="text-[11px] text-[#80848E]"
                            >
                              {archiveReasonLabel}
                            </p>
                          </div>

                          <ul className="space-y-2.5" data-testid="call-summaries-archive-list">
                            {summaryBuckets.archive.map((entry) =>
                              renderSummaryCard(entry, 'archive')
                            )}
                          </ul>
                        </section>
                      )}
                    </div>
                  )}
                </div>
              );
            })()
          )}
        </div>
      </aside>
    </div>
  );
}
