import {
  BarChart3,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FolderMinus,
  FolderPlus,
  Layers,
  ListFilter,
  Lock,
  LockOpen,
  LogOut,
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { computeHonestMessageCounts, formatMessageCount } from '../utils/captions';
import {
  buildSidebarSections,
  clampContextMenuPosition,
  computeGroupRenameUpdates,
  computeUngroupAllUpdates,
  getGroupQuickPickSuggestions,
  loadCollapsedGroups,
  PINNED_SECTION_KEY,
  saveCollapsedGroups,
  UNGROUPED_SECTION_KEY,
} from '../utils/personaGroups';
import type { PersonaGroupUpdate } from '../utils/personaGroups';
import {
  filterPersonasByQuery,
  formatRelativeLastActive,
  resolvePersonaLastActiveMs,
} from '../utils/personaSorting';
import {
  MAX_PERSONA_GROUP_CHARS,
  normalizePersonaGroupName,
} from '../utils/personaStorage';
import type { Persona } from '../utils/personaStorage';
import {
  computeUnindexedCount,
  formatSidebarSemanticTooltip,
  shouldShowSidebarSemanticDot,
} from '../utils/semanticSearch';
import type { SemanticSearchStatusResponse } from '../utils/semanticSearch';
import type { AuthUser } from '../utils/syncClient';
import {
  hasCustomUserProfileAppearance,
  toPersonaAvatarProps,
} from '../utils/userProfile';
import type { UserProfileAppearance } from '../utils/userProfile';
import { hexToRgba } from '../utils/visualizerMath';
import { PersonaAvatar } from './PersonaAvatar';
import type { SettingsTab } from './SettingsDrawer';

interface PersonaSidebarProps {
  personas: Persona[];
  activePersonaId: string;
  callPersonaId?: string | null;
  isCallActive: boolean;
  mobileOpen: boolean;
  authUser?: AuthUser | null;
  userProfile?: UserProfileAppearance;
  semanticStatus?: SemanticSearchStatusResponse | null;
  onLogout?: () => void;
  onOpenSettings?: (tab?: SettingsTab) => void;
  onOpenGlobalSearch?: () => void;
  onOpenStats?: () => void;
  onOpenAdmin?: () => void;
  onCloseMobile: () => void;
  onSelectPersona: (id: string) => void;
  onCreatePersona: () => void;
  onCreateFromTemplate?: () => void;
  onEditPersona: (persona: Persona) => void;
  onRequestClonePersona: (persona: Persona) => void;
  onDeletePersona: (id: string) => void;
  onTogglePinPersona: (id: string) => void;
  onToggleLockPersona?: (persona: Persona, nextLocked: boolean) => void;
  onSetPersonaGroup?: (id: string, groupName: string | null) => void;
  onBatchUpdatePersonaGroups?: (
    updates: PersonaGroupUpdate[],
    summaryLabel?: string
  ) => void;
  onOpenGroupOrganizer?: (options?: {
    initialGroupName?: string | null;
    mode?: 'assign' | 'sync_members';
  }) => void;
}

type ContextMenuState =
  | { kind: 'persona'; personaId: string; x: number; y: number }
  | { kind: 'group'; groupKey: string; groupLabel: string; x: number; y: number };

export const PersonaSidebar = memo(function PersonaSidebar({
  personas,
  activePersonaId,
  callPersonaId = null,
  isCallActive,
  mobileOpen,
  authUser = null,
  userProfile,
  semanticStatus = null,
  onLogout,
  onOpenSettings,
  onOpenGlobalSearch,
  onOpenStats,
  onOpenAdmin,
  onCloseMobile,
  onSelectPersona,
  onCreatePersona,
  onCreateFromTemplate,
  onEditPersona,
  onRequestClonePersona,
  onDeletePersona,
  onTogglePinPersona,
  onToggleLockPersona,
  onSetPersonaGroup,
  onBatchUpdatePersonaGroups,
  onOpenGroupOrganizer,
}: PersonaSidebarProps) {
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [personaFilterOpen, setPersonaFilterOpen] = useState(false);
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() =>
    loadCollapsedGroups()
  );
  const [newMenuOpen, setNewMenuOpen] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [menuPos, setMenuPos] = useState<{ left: number; top: number } | null>(null);
  const [inlineNewGroupOpen, setInlineNewGroupOpen] = useState(false);
  const [inlineNewGroupValue, setInlineNewGroupValue] = useState('');
  const [inlineRenameOpen, setInlineRenameOpen] = useState(false);
  const [inlineRenameValue, setInlineRenameValue] = useState('');
  const [draggedPersonaId, setDraggedPersonaId] = useState<string | null>(null);
  const [dropTargetKey, setDropTargetKey] = useState<string | null>(null);
  const backdropMouseDownRef = useRef(false);
  const newMenuRef = useRef<HTMLDivElement | null>(null);
  const contextMenuRef = useRef<HTMLDivElement | null>(null);
  const navRef = useRef<HTMLElement | null>(null);
  const inlineInputRef = useRef<HTMLInputElement | null>(null);
  const personaFilterInputRef = useRef<HTMLInputElement | null>(null);
  const canDelete = personas.length > 1;
  const showSearch = personas.length > 1;
  const showPersonaFilterInput = showSearch && (personaFilterOpen || searchQuery.length > 0);

  const closeContextMenu = useCallback(() => {
    setContextMenu(null);
    setMenuPos(null);
    setInlineNewGroupOpen(false);
    setInlineNewGroupValue('');
    setInlineRenameOpen(false);
    setInlineRenameValue('');
  }, []);

  const openPersonaContextMenu = useCallback(
    (event: React.MouseEvent, personaId: string) => {
      event.preventDefault();
      event.stopPropagation();
      setNewMenuOpen(false);
      setInlineNewGroupOpen(false);
      setInlineNewGroupValue('');
      setInlineRenameOpen(false);
      setInlineRenameValue('');
      setContextMenu({
        kind: 'persona',
        personaId,
        x: event.clientX,
        y: event.clientY,
      });
    },
    []
  );

  const openGroupContextMenu = useCallback(
    (x: number, y: number, groupKey: string, groupLabel: string) => {
      setNewMenuOpen(false);
      setInlineNewGroupOpen(false);
      setInlineNewGroupValue('');
      setInlineRenameOpen(false);
      setInlineRenameValue(groupLabel);
      setContextMenu({
        kind: 'group',
        groupKey,
        groupLabel,
        x,
        y,
      });
    },
    []
  );

  // Clamp context menu within the viewport (re-measured when menu opens or inline inputs expand)
  useLayoutEffect(() => {
    if (!contextMenu) {
      setMenuPos(null);
      return;
    }
    const el = contextMenuRef.current;
    const width = el?.offsetWidth || 236;
    const height = el?.offsetHeight || 320;
    setMenuPos(
      clampContextMenuPosition({
        x: contextMenu.x,
        y: contextMenu.y,
        menuWidth: width,
        menuHeight: height,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        margin: 8,
      })
    );
  }, [contextMenu, inlineNewGroupOpen, inlineRenameOpen, personas.length]);

  useEffect(() => {
    if (!contextMenu) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (
        contextMenuRef.current &&
        !contextMenuRef.current.contains(event.target as Node)
      ) {
        closeContextMenu();
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeContextMenu();
      }
    };
    const handleWindowResize = () => closeContextMenu();
    document.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', handleWindowResize);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('resize', handleWindowResize);
    };
  }, [closeContextMenu, contextMenu]);

  useEffect(() => {
    if (inlineNewGroupOpen || inlineRenameOpen) {
      const timer = window.setTimeout(() => {
        inlineInputRef.current?.focus();
        inlineInputRef.current?.select();
      }, 10);
      return () => window.clearTimeout(timer);
    }
  }, [inlineNewGroupOpen, inlineRenameOpen]);

  useEffect(() => {
    if (personaFilterOpen) {
      const rafId = window.requestAnimationFrame(() => {
        personaFilterInputRef.current?.focus();
      });
      return () => window.cancelAnimationFrame(rafId);
    }
  }, [personaFilterOpen]);

  const handleTogglePersonaFilter = useCallback(() => {
    if (showPersonaFilterInput) {
      if (searchQuery) {
        setSearchQuery('');
      }
      setPersonaFilterOpen(false);
    } else {
      setPersonaFilterOpen(true);
    }
  }, [searchQuery, showPersonaFilterInput]);

  const activePersona = useMemo(
    () => personas.find((p) => p.id === activePersonaId) ?? personas[0] ?? null,
    [personas, activePersonaId]
  );

  const semanticUnindexedCount = computeUnindexedCount(semanticStatus);
  const showSemanticUnindexedDot = shouldShowSidebarSemanticDot(semanticStatus);
  const searchButtonTooltip = showSemanticUnindexedDot
    ? formatSidebarSemanticTooltip(semanticUnindexedCount)
    : 'Search full history across all personas (Ctrl+K)';

  useEffect(() => {
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 60_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!newMenuOpen) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (newMenuRef.current && !newMenuRef.current.contains(event.target as Node)) {
        setNewMenuOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setNewMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [newMenuOpen]);

  const isSearching = showSearch && searchQuery.trim().length > 0;

  const filteredPersonas = useMemo(() => {
    return showSearch ? filterPersonasByQuery(personas, searchQuery) : personas;
  }, [personas, searchQuery, showSearch]);

  const sidebarModel = useMemo(() => {
    return buildSidebarSections(filteredPersonas, {
      allPersonas: personas,
      callPersonaId,
      isCallActive,
    });
  }, [callPersonaId, filteredPersonas, isCallActive, personas]);

  const groupQuickPicks = useMemo(
    () => getGroupQuickPickSuggestions(personas),
    [personas]
  );

  const contextPersona = useMemo(() => {
    if (!contextMenu || contextMenu.kind !== 'persona') return null;
    return personas.find((p) => p.id === contextMenu.personaId) ?? null;
  }, [contextMenu, personas]);

  const toggleGroupCollapsed = (groupKey: string) => {
    setCollapsedGroups((prev) => {
      const next = new Set(prev);
      const normalized = groupKey.toLowerCase();
      if (next.has(normalized)) {
        next.delete(normalized);
      } else {
        next.add(normalized);
      }
      saveCollapsedGroups(next);
      return next;
    });
  };

  const migrateCollapsedGroupKey = (oldKey: string, newGroupName: string) => {
    const oldNorm = oldKey.trim().toLowerCase();
    const newNorm = newGroupName.trim().toLowerCase();
    if (!oldNorm || !newNorm || oldNorm === newNorm) return;
    setCollapsedGroups((prev) => {
      if (!prev.has(oldNorm)) return prev;
      const next = new Set(prev);
      next.delete(oldNorm);
      next.add(newNorm);
      saveCollapsedGroups(next);
      return next;
    });
  };

  const handleAssignPersonaGroup = (personaId: string, groupName: string | null) => {
    const normalized = normalizePersonaGroupName(groupName);
    if (onSetPersonaGroup) {
      onSetPersonaGroup(personaId, normalized);
    } else if (onBatchUpdatePersonaGroups) {
      onBatchUpdatePersonaGroups(
        [{ id: personaId, groupName: normalized }],
        normalized ? `Moved to ${normalized}` : 'Removed from group'
      );
    }
  };

  const handleDragStartPersona = (event: React.DragEvent, personaId: string) => {
    setDraggedPersonaId(personaId);
    closeContextMenu();
    event.dataTransfer.effectAllowed = 'move';
    try {
      event.dataTransfer.setData('text/plain', personaId);
      event.dataTransfer.setData('application/x-vesper-persona', personaId);
    } catch {
      // Ignore synthetic dragEvent errors
    }
  };

  const handleDragEndPersona = () => {
    setDraggedPersonaId(null);
    setDropTargetKey(null);
  };

  const handleDragOverSection = (event: React.DragEvent, sectionKey: string) => {
    if (sectionKey === PINNED_SECTION_KEY) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    if (dropTargetKey !== sectionKey) {
      setDropTargetKey(sectionKey);
    }
  };

  const handleDragLeaveSection = (event: React.DragEvent, sectionKey: string) => {
    const nextTarget = event.relatedTarget as Node | null;
    if (nextTarget && event.currentTarget.contains(nextTarget)) return;
    if (dropTargetKey === sectionKey) {
      setDropTargetKey(null);
    }
  };

  const handleDropOnSection = (
    event: React.DragEvent,
    sectionKind: 'group' | 'ungrouped',
    sectionLabel: string
  ) => {
    event.preventDefault();
    const transferId =
      event.dataTransfer.getData('application/x-vesper-persona') ||
      event.dataTransfer.getData('text/plain');
    const targetId = transferId || draggedPersonaId;
    setDropTargetKey(null);
    setDraggedPersonaId(null);
    if (!targetId) return;
    const targetPersona = personas.find((p) => p.id === targetId);
    if (!targetPersona) return;
    const nextGroup = sectionKind === 'ungrouped' ? null : sectionLabel;
    const currentNormalized = normalizePersonaGroupName(targetPersona.groupName);
    if (currentNormalized === nextGroup) return;
    handleAssignPersonaGroup(targetPersona.id, nextGroup);
  };

  const renderPersonaRow = (persona: Persona) => {
    const isActive = persona.id === activePersonaId;
    const isLive = isCallActive && (callPersonaId ? persona.id === callPersonaId : isActive);
    const isPinned = Boolean(persona.pinned);
    const isLocked = Boolean(persona.isLocked);
    const isDragging = draggedPersonaId === persona.id;
    const sidebarNote =
      typeof persona.sidebarNote === 'string' && persona.sidebarNote.trim().length > 0
        ? persona.sidebarNote.trim()
        : null;
    const { totalCount: spokenCount } = computeHonestMessageCounts({
      captions: persona.captions,
      totalMessageCount: persona.totalMessageCount,
      hasOlderMessages: persona.hasOlderMessages,
    });
    const lastActiveMs = resolvePersonaLastActiveMs(persona);
    const relativeTime = formatRelativeLastActive(lastActiveMs, nowMs);
    const confirmingDelete = confirmDeleteId === persona.id;
    const modeLabel = persona.mode === 'duplex' ? 'Duplex 1' : 'Live 1';
    const countLabel =
      spokenCount > 0 ? `${formatMessageCount(spokenCount)} ${spokenCount === 1 ? 'msg' : 'msgs'}` : 'New';

    return (
      <div
        key={persona.id}
        data-testid={`persona-item-${persona.id}`}
        data-in-call={isLive ? 'true' : 'false'}
        data-locked={isLocked ? 'true' : 'false'}
        draggable={!confirmingDelete && sidebarModel.hasAnyGroups}
        onDragStart={(e) => handleDragStartPersona(e, persona.id)}
        onDragEnd={handleDragEndPersona}
        onContextMenu={(e) => openPersonaContextMenu(e, persona.id)}
        title={`${persona.name}${sidebarNote ? ` · ${sidebarNote}` : ''} · ${persona.voiceName} · ${modeLabel}${isLive ? ' · In Call' : ''}${isLocked ? ' · Locked' : ''}`}
        className={`group relative flex h-[52px] items-center overflow-hidden rounded-xl transition-[background-color,opacity] ${
          isDragging ? 'opacity-50' : ''
        } ${
          isActive
            ? 'bg-elevated text-[#F2F3F5]'
            : isLive
              ? 'bg-[#15221B]/80 text-[#F2F3F5] hover:bg-[#192A21]'
              : 'text-[#B5BAC1] hover:bg-white/[0.04] hover:text-[#F2F3F5]'
        }`}
        style={
          isActive
            ? {
                backgroundImage: `linear-gradient(90deg, ${hexToRgba(persona.avatarColor, 0.18)}, ${hexToRgba(persona.avatarColor, 0.04)} 52%, transparent 82%)`,
                boxShadow: `inset 3px 0 0 ${
                  isLive ? 'rgba(35, 165, 90, 0.92)' : hexToRgba(persona.avatarColor, 0.92)
                }, inset 0 0 0 1px ${
                  isLive ? 'rgba(35, 165, 90, 0.28)' : hexToRgba(persona.avatarColor, 0.26)
                }`,
              }
            : isLive
              ? {
                  boxShadow: 'inset 2.5px 0 0 rgba(35, 165, 90, 0.85)',
                }
              : undefined
        }
      >
        <button
          type="button"
          onClick={() => {
            setConfirmDeleteId(null);
            onSelectPersona(persona.id);
            onCloseMobile();
          }}
          aria-current={isActive ? 'true' : undefined}
          aria-label={isLive && !isActive ? `Return to active call with ${persona.name}` : `Switch to ${persona.name}`}
          className="flex h-full min-w-0 flex-1 items-center gap-2.5 px-2.5 text-left focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#5865F2]"
        >
          <div className="relative flex h-8 w-8 shrink-0 items-center justify-center">
            <PersonaAvatar
              name={persona.name}
              avatarColor={persona.avatarColor}
              avatarIcon={persona.avatarIcon}
              avatarImageUrl={persona.avatarImageUrl}
              size="sm"
              showRing={isActive || isLive}
            />
            {isLive && (
              <span
                aria-hidden="true"
                className="absolute -right-0.5 -bottom-0.5 flex h-2.5 w-2.5 items-center justify-center"
              >
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[#57F287] opacity-60" />
                <span className="relative inline-flex h-2.5 w-2.5 rounded-full border-2 border-elevated bg-[#23A55A]" />
              </span>
            )}
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-center justify-between gap-1.5">
              <div className="flex min-w-0 items-center gap-1.5">
                {isPinned && (
                  <Pin
                    className="h-3 w-3 shrink-0 text-[#9BA6FA]"
                    aria-label="Pinned"
                  />
                )}
                <span className="truncate text-[13px] font-medium leading-tight text-[#F2F3F5]">
                  {persona.name}
                </span>
                {isLocked && (
                  <Lock
                    className="h-2.5 w-2.5 shrink-0 text-[#8B909A]"
                    aria-label="Locked"
                  />
                )}
                {persona.mode === 'duplex' && !isLive && (
                  <span
                    data-testid={`persona-duplex-badge-${persona.id}`}
                    title="Duplex 1"
                    className="inline-flex shrink-0 items-center rounded-full bg-[#5865F2]/20 px-1.5 py-0.5 text-[9px] font-semibold leading-none tracking-wide text-[#B4BDFF]"
                  >
                    D1
                  </span>
                )}
              </div>
              {isLive ? (
                <span
                  data-testid={`persona-in-call-badge-${persona.id}`}
                  className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[#23A55A]/40 bg-[#23A55A]/20 px-1.5 py-0.5 text-[9px] font-semibold leading-none tracking-wide text-[#57F287] whitespace-nowrap"
                >
                  <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-[#57F287]" />
                  <span>In Call</span>
                </span>
              ) : relativeTime ? (
                <span
                  data-testid={`persona-relative-time-${persona.id}`}
                  title={lastActiveMs ? new Date(lastActiveMs).toLocaleString() : undefined}
                  className="shrink-0 font-mono text-[10px] tabular-nums text-[#6E737E]"
                >
                  {relativeTime}
                </span>
              ) : null}
            </div>

            <div className="mt-0.5 flex min-w-0 items-center gap-1 text-[11px] leading-tight text-[#6E737E]">
              {isLive ? (
                <span className="truncate font-medium text-[#7FE8A2]">
                  {isActive ? 'Voice connected' : 'Tap to return to call'}
                </span>
              ) : sidebarNote ? (
                <>
                  <span className="min-w-0 truncate text-[#8B909A]">{sidebarNote}</span>
                  <span aria-hidden="true" className="shrink-0 text-[#525660]">·</span>
                  <span className="shrink-0 tabular-nums whitespace-nowrap">{countLabel}</span>
                </>
              ) : spokenCount > 0 ? (
                <span className="truncate tabular-nums">{countLabel}</span>
              ) : (
                <span className="truncate text-[#7E8594]">New</span>
              )}
            </div>
          </div>
        </button>

        {/* Inline hover/focus overlay — never changes row height */}
        {confirmingDelete && !isLocked ? (
          <div className="absolute inset-0 z-10 flex items-center justify-between gap-2 bg-[#23171A] px-3 text-xs">
            <span className="truncate font-medium text-[#F8D0D2]">Delete?</span>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={() => setConfirmDeleteId(null)}
                className="rounded-md px-2 py-1 text-[#B5BAC1] transition-colors hover:bg-white/[0.08] hover:text-white"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  setConfirmDeleteId(null);
                  onDeletePersona(persona.id);
                }}
                aria-label={`Confirm delete ${persona.name}`}
                className="rounded-md bg-[#DA373C] px-2 py-1 font-semibold text-white transition-colors hover:bg-[#C12F34]"
              >
                Delete
              </button>
            </div>
          </div>
        ) : (
          <div
            className={`pointer-events-none absolute inset-y-0 right-0 flex items-center gap-0.5 pr-1.5 pl-6 opacity-0 transition-opacity duration-150 group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100 ${
              isActive
                ? 'bg-gradient-to-l from-elevated via-elevated/95 to-transparent'
                : 'bg-gradient-to-l from-[#181A20] via-[#181A20]/95 to-transparent'
            }`}
          >
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onTogglePinPersona(persona.id);
              }}
              aria-pressed={isPinned}
              aria-label={isPinned ? `Unpin ${persona.name}` : `Pin ${persona.name}`}
              title={isPinned ? `Unpin ${persona.name}` : `Pin ${persona.name}`}
              className={`inline-flex h-7 w-7 items-center justify-center rounded-lg transition-colors focus-visible:outline-2 focus-visible:outline-[#5865F2] ${
                isPinned
                  ? 'text-[#9BA6FA] hover:bg-white/[0.09] hover:text-white'
                  : 'text-[#8B909A] hover:bg-white/[0.09] hover:text-[#F2F3F5]'
              }`}
            >
              {isPinned ? (
                <PinOff className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <Pin className="h-3.5 w-3.5" aria-hidden="true" />
              )}
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onEditPersona(persona);
              }}
              aria-label={`Edit ${persona.name}`}
              title={`Customize ${persona.name}`}
              className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[#8B909A] transition-colors hover:bg-white/[0.09] hover:text-[#F2F3F5] focus-visible:outline-2 focus-visible:outline-[#5865F2]"
            >
              <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onRequestClonePersona(persona);
              }}
              aria-label={`Clone ${persona.name}`}
              title={`Clone ${persona.name}`}
              className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[#8B909A] transition-colors hover:bg-white/[0.09] hover:text-[#F2F3F5] focus-visible:outline-2 focus-visible:outline-[#5865F2]"
            >
              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            {isLocked ? (
              <span
                data-testid={`persona-locked-action-${persona.id}`}
                title="Locked — unlock in Customize to delete"
                aria-label={`${persona.name} is locked`}
                className="inline-flex h-7 w-7 cursor-default items-center justify-center rounded-lg text-[#9BA6FA]/85"
              >
                <Lock className="h-3.5 w-3.5" aria-hidden="true" />
              </span>
            ) : canDelete ? (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setConfirmDeleteId(persona.id);
                }}
                aria-label={`Delete ${persona.name}`}
                title={`Delete ${persona.name}`}
                className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[#8B909A] transition-colors hover:bg-[#3A2023] hover:text-[#F2797D] focus-visible:outline-2 focus-visible:outline-[#5865F2]"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            ) : null}
          </div>
        )}
      </div>
    );
  };

  const sidebarContent = (
    <div className="flex h-full w-64 flex-col border-r border-hairline bg-sidebar">
      {/* Header with Vesper brand home link and "+ Persona" split button */}
      <div className="flex h-[calc(3.5rem+env(safe-area-inset-top,0px))] shrink-0 items-center justify-between gap-1.5 px-2.5 pt-[env(safe-area-inset-top,0px)] lg:h-14 lg:gap-2 lg:px-3.5 lg:pt-0">
        <a
          href="/"
          onClick={(e) => {
            if (
              e.button === 0 &&
              !e.metaKey &&
              !e.ctrlKey &&
              !e.shiftKey &&
              !e.altKey
            ) {
              e.preventDefault();
              if (searchQuery) {
                setSearchQuery('');
              }
              navRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
            }
          }}
          title="Vesper"
          className="group/brand flex shrink-0 items-center gap-1.5 rounded-lg py-1 pr-1 pl-0.5 text-sm font-semibold tracking-tight whitespace-nowrap text-[#F2F3F5] select-none transition-colors hover:bg-white/[0.05] hover:text-white focus-visible:outline-2 focus-visible:outline-[#5865F2] lg:gap-2 lg:pr-1.5"
        >
          <img
            src="/icons/icon.svg"
            alt=""
            width={22}
            height={22}
            draggable={false}
            className="h-[22px] w-[22px] shrink-0 rounded-[5px] transition-transform duration-150 group-hover/brand:scale-105"
          />
          <span className="whitespace-nowrap">Vesper</span>
        </a>
        <div className="flex shrink-0 items-center gap-0.5 lg:gap-1">
          <div ref={newMenuRef} className="relative flex items-center">
            <div className="inline-flex items-center overflow-hidden rounded-lg border border-hairline bg-elevated">
              <button
                type="button"
                onClick={() => {
                  setNewMenuOpen(false);
                  onCreatePersona();
                }}
                aria-label="Create new persona"
                className="inline-flex h-7 items-center gap-0.5 px-1.5 text-xs font-medium text-[#E3E5E8] transition-colors hover:bg-white/[0.07] hover:text-white focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#5865F2] whitespace-nowrap lg:gap-1 lg:px-2"
              >
                <Plus className="h-3.5 w-3.5 text-[#9BA6FA]" aria-hidden="true" />
                <span>Persona</span>
              </button>
              <button
                type="button"
                onClick={() => setNewMenuOpen((open) => !open)}
                aria-label="More persona creation options"
                aria-expanded={newMenuOpen}
                aria-haspopup="menu"
                className="inline-flex h-7 w-5 items-center justify-center border-l border-hairline text-[#8B909A] transition-colors hover:bg-white/[0.07] hover:text-white focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#5865F2] lg:w-6"
              >
                <ChevronDown
                  className={`h-3 w-3 transition-transform duration-150 ${
                    newMenuOpen ? 'rotate-180' : ''
                  }`}
                  aria-hidden="true"
                />
              </button>
            </div>

            {newMenuOpen && (
              <div
                role="menu"
                aria-label="Persona creation options"
                className="absolute top-full right-0 z-30 mt-1.5 w-56 overflow-hidden rounded-xl border border-hairline bg-elevated p-1 shadow-[0_14px_36px_rgba(0,0,0,0.55)] backdrop-blur-md"
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setNewMenuOpen(false);
                    onCreatePersona();
                    onCloseMobile();
                  }}
                  className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-[#E3E5E8] transition-colors hover:bg-white/[0.07] hover:text-white"
                >
                  <Sparkles className="h-3.5 w-3.5 shrink-0 text-[#9BA6FA]" aria-hidden="true" />
                  <span>New custom persona</span>
                </button>
                {onCreateFromTemplate && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setNewMenuOpen(false);
                      onCreateFromTemplate();
                      onCloseMobile();
                    }}
                    className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-[#E3E5E8] transition-colors hover:bg-white/[0.07] hover:text-white"
                  >
                    <Layers className="h-3.5 w-3.5 shrink-0 text-[#8B909A]" aria-hidden="true" />
                    <span>Start from template...</span>
                  </button>
                )}
                {activePersona && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setNewMenuOpen(false);
                      onRequestClonePersona(activePersona);
                      onCloseMobile();
                    }}
                    className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-[#E3E5E8] transition-colors hover:bg-white/[0.07] hover:text-white"
                  >
                    <Copy className="h-3.5 w-3.5 shrink-0 text-[#8B909A]" aria-hidden="true" />
                    <span className="truncate">Clone &ldquo;{activePersona.name}&rdquo;...</span>
                  </button>
                )}
                {onOpenGroupOrganizer && (
                  <>
                    <div className="my-1 border-t border-hairline" />
                    <button
                      type="button"
                      role="menuitem"
                      data-testid="persona-menu-organize-group"
                      onClick={() => {
                        setNewMenuOpen(false);
                        onOpenGroupOrganizer({ initialGroupName: null, mode: 'assign' });
                        onCloseMobile();
                      }}
                      className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-[#E3E5E8] transition-colors hover:bg-white/[0.07] hover:text-white"
                    >
                      <FolderPlus className="h-3.5 w-3.5 shrink-0 text-[#9BA6FA]" aria-hidden="true" />
                      <span>Organize into group...</span>
                    </button>
                  </>
                )}
                <div className="mt-1 border-t border-hairline px-2.5 pt-1.5 pb-1 text-[10px] leading-snug text-[#6E737E]">
                  Need a clean slate? Use <strong className="text-[#949BA4]">Reset</strong> in the transcript bar to Clear Chat or Full Reset.
                </div>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={onCloseMobile}
            aria-label="Close personas menu"
            className="flex h-7 w-7 items-center justify-center rounded-lg text-[#8B909A] hover:bg-white/[0.06] hover:text-white lg:hidden"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Single-row Discord-style Global Search (Ctrl+K) + collapsible persona filter toggle */}
      {(onOpenGlobalSearch || showSearch) && (
        <div className="shrink-0 px-3 pb-2">
          <div className="flex items-center gap-1.5">
            {onOpenGlobalSearch && (
              <button
                type="button"
                onClick={() => {
                  onCloseMobile();
                  onOpenGlobalSearch();
                }}
                data-testid="sidebar-global-search-button"
                aria-label={showSemanticUnindexedDot ? `Search all chats (Ctrl+K). ${searchButtonTooltip}` : 'Search all chats (Ctrl+K)'}
                title={searchButtonTooltip}
                className="flex h-8 min-w-0 flex-1 items-center justify-between gap-2 rounded-xl border border-hairline bg-elevated/85 px-2.5 text-xs text-[#949BA4] transition-colors hover:border-[#5865F2]/45 hover:bg-elevated hover:text-[#F2F3F5] focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#5865F2]"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <Search className="h-3.5 w-3.5 shrink-0 text-[#9BA6FA]" aria-hidden="true" />
                  <span className="truncate font-medium">Search chats</span>
                </span>
                <span className="flex shrink-0 items-center gap-1.5">
                  {showSemanticUnindexedDot && (
                    <span
                      data-testid="sidebar-semantic-unindexed-dot"
                      aria-hidden="true"
                      className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#9BA6FA] shadow-[0_0_6px_rgba(155,166,250,0.75)]"
                    />
                  )}
                  <kbd className="hidden shrink-0 rounded border border-white/10 bg-canvas/90 px-1.5 py-0.5 font-mono text-[10px] leading-none text-[#8B909A] sm:inline-block">
                    Ctrl+K
                  </kbd>
                </span>
              </button>
            )}

            {showSearch && (
              <button
                type="button"
                onClick={handleTogglePersonaFilter}
                aria-expanded={showPersonaFilterInput}
                aria-label={showPersonaFilterInput ? 'Hide persona filter' : 'Filter personas'}
                title={showPersonaFilterInput ? 'Clear & hide persona filter' : 'Filter personas by name, group, note, or voice'}
                data-testid="sidebar-persona-filter-toggle"
                className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#5865F2] ${
                  showPersonaFilterInput
                    ? 'border-[#5865F2]/55 bg-[#5865F2]/20 text-[#C5CCFF] hover:bg-[#5865F2]/30'
                    : 'border-hairline bg-elevated/85 text-[#8B909A] hover:border-[#5865F2]/40 hover:bg-elevated hover:text-[#F2F3F5]'
                }`}
              >
                <ListFilter className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            )}
          </div>

          {showPersonaFilterInput && (
            <div className="relative mt-1.5 flex items-center">
              <Search
                className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-[#6E737E]"
                aria-hidden="true"
              />
              <input
                ref={personaFilterInputRef}
                type="search"
                name="persona-filter"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.stopPropagation();
                    if (searchQuery.length > 0) {
                      setSearchQuery('');
                    } else {
                      setPersonaFilterOpen(false);
                    }
                  }
                }}
                placeholder="Search personas..."
                aria-label="Search personas"
                autoComplete="off"
                spellCheck={false}
                data-lpignore="true"
                data-1p-ignore
                data-bwignore
                data-form-type="other"
                data-testid="sidebar-persona-filter-input"
                className="h-8 w-full rounded-xl border border-hairline bg-elevated/80 pr-7 pl-8 text-xs text-[#F2F3F5] placeholder-[#6E737E] transition-colors focus:border-[#5865F2]/60 focus:bg-elevated focus:outline-none"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    personaFilterInputRef.current?.focus();
                  }}
                  aria-label="Clear persona search"
                  className="absolute right-1.5 flex h-5 w-5 items-center justify-center rounded-full text-[#8B909A] hover:bg-white/[0.08] hover:text-white"
                >
                  <X className="h-3 w-3" aria-hidden="true" />
                </button>
              )}
            </div>
          )}
        </div>
      )}

      <nav
        ref={navRef}
        onScroll={() => {
          if (contextMenu) closeContextMenu();
        }}
        aria-label="Persona switcher"
        className="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-2 py-1"
      >
        {filteredPersonas.length === 0 ? (
          <div className="px-3 py-6 text-center text-xs text-[#6E737E]">
            No personas match &ldquo;{searchQuery.trim()}&rdquo;
          </div>
        ) : !sidebarModel.hasAnyGroups ? (
          sidebarModel.flatPersonas.map(renderPersonaRow)
        ) : (
          <div className="space-y-1.5">
            {sidebarModel.sections.map((section) => {
              const isCollapsed = !isSearching && collapsedGroups.has(section.key);
              const isDropTarget =
                section.kind !== 'pinned' && dropTargetKey === section.key;
              const isNamedGroup = section.kind === 'group';
              const showCollapsedActiveCall = isCollapsed && section.hasActiveCall;
              return (
                <div
                  key={section.key}
                  data-testid={`sidebar-section-${section.key}`}
                  data-has-active-call={section.hasActiveCall ? 'true' : 'false'}
                  className="space-y-0.5"
                >
                  <div
                    onDragOver={
                      section.kind !== 'pinned'
                        ? (e) => handleDragOverSection(e, section.key)
                        : undefined
                    }
                    onDragLeave={
                      section.kind !== 'pinned'
                        ? (e) => handleDragLeaveSection(e, section.key)
                        : undefined
                    }
                    onDrop={
                      section.kind !== 'pinned'
                        ? (e) =>
                            handleDropOnSection(
                              e,
                              section.kind === 'ungrouped' ? 'ungrouped' : 'group',
                              section.label
                            )
                        : undefined
                    }
                    onContextMenu={
                      isNamedGroup
                        ? (e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            openGroupContextMenu(
                              e.clientX,
                              e.clientY,
                              section.key,
                              section.label
                            );
                          }
                        : undefined
                    }
                    className={`group/header flex items-center gap-0.5 rounded-md transition-all ${
                      isDropTarget
                        ? 'bg-[#5865F2]/20 ring-2 ring-[#5865F2]/80 ring-inset'
                        : showCollapsedActiveCall
                          ? 'bg-[#15221B]/55 hover:bg-[#192A21]/80'
                          : 'hover:bg-white/[0.04]'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => toggleGroupCollapsed(section.key)}
                      aria-expanded={!isCollapsed}
                      data-testid={`sidebar-section-toggle-${section.key}`}
                      className={`flex min-w-0 flex-1 items-center gap-1 rounded-md px-1.5 py-1 text-left text-[10px] font-semibold tracking-wider uppercase transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-1px] focus-visible:outline-[#5865F2] ${
                        isDropTarget
                          ? 'text-[#DCE1FF]'
                          : showCollapsedActiveCall
                            ? 'text-[#C8EBD4] hover:text-white'
                            : 'text-[#7E8594] hover:text-[#DBDEE1]'
                      }`}
                    >
                      {isCollapsed ? (
                        <ChevronRight className="h-3 w-3 shrink-0" aria-hidden="true" />
                      ) : (
                        <ChevronDown className="h-3 w-3 shrink-0" aria-hidden="true" />
                      )}
                      <span className="truncate">{section.label}</span>
                      <span className="ml-0.5 shrink-0 font-mono text-[10px] font-medium tabular-nums text-[#5D626E]">
                        {section.personas.length}
                      </span>
                      {showCollapsedActiveCall && (
                        <span
                          data-testid={`sidebar-section-in-call-${section.key}`}
                          title="Active voice call in this folder — click to expand"
                          className="ml-auto inline-flex shrink-0 items-center gap-1 rounded-full border border-[#23A55A]/40 bg-[#23A55A]/15 px-1.5 py-0.5 text-[9px] font-semibold leading-none tracking-normal normal-case text-[#57F287] whitespace-nowrap"
                        >
                          <span
                            aria-hidden="true"
                            className="relative flex h-1.5 w-1.5 items-center justify-center"
                          >
                            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[#57F287] opacity-60" />
                            <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-[#57F287]" />
                          </span>
                          <span>In Call</span>
                        </span>
                      )}
                    </button>

                    {isNamedGroup && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          const rect = e.currentTarget.getBoundingClientRect();
                          openGroupContextMenu(
                            rect.right,
                            rect.bottom + 4,
                            section.key,
                            section.label
                          );
                        }}
                        aria-label={`Manage group ${section.label}`}
                        title={`Manage "${section.label}"`}
                        data-testid={`sidebar-section-menu-${section.key}`}
                        className="mr-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-[#7E8594] opacity-0 transition-opacity hover:bg-white/[0.08] hover:text-[#F2F3F5] group-hover/header:opacity-100 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-[#5865F2]"
                      >
                        <MoreHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                  {!isCollapsed && (
                    <div className="space-y-0.5">
                      {section.personas.map(renderPersonaRow)}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </nav>

      {/* Polished bottom User / Stats / Admin footer */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-t border-hairline bg-canvas/45 px-3 pt-2.5 pb-[calc(0.625rem+env(safe-area-inset-bottom,0px))] lg:pb-2.5">
        {authUser ? (
          (() => {
            const hasCustomUser = hasCustomUserProfileAppearance(userProfile);
            const userAvatarProps = toPersonaAvatarProps(userProfile);
            const accountRowContent = (
              <>
                {hasCustomUser ? (
                  <PersonaAvatar
                    name={authUser.username}
                    avatarColor={userProfile?.accentColor ?? '#5865F2'}
                    avatarIcon={userAvatarProps.avatarIcon}
                    avatarImageUrl={userAvatarProps.avatarImageUrl}
                    size="sm"
                    className="!h-8 !w-8"
                  />
                ) : (
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-hairline bg-elevated-2 text-xs font-semibold text-[#F2F3F5]">
                    {(authUser.username[0] || '?').toUpperCase()}
                  </div>
                )}
                <div className="min-w-0 text-left">
                  <div className="flex items-center gap-1">
                    <span className="truncate text-xs font-semibold text-[#F2F3F5]">
                      {authUser.username}
                    </span>
                  </div>
                  <p className="flex items-center gap-1 text-[10px] text-[#57F287]">
                    <span className="h-1.5 w-1.5 rounded-full bg-[#57F287]" aria-hidden="true" />
                    <span>Synced</span>
                  </p>
                </div>
              </>
            );
            return onOpenSettings ? (
              <button
                type="button"
                onClick={() => {
                  onCloseMobile();
                  onOpenSettings('profile');
                }}
                data-testid="sidebar-account-button"
                aria-label="Edit profile and account settings"
                title="Profile & Account Settings"
                className="-ml-1.5 flex min-w-0 flex-1 items-center gap-2 rounded-lg px-1.5 py-1 transition-colors hover:bg-white/[0.06] focus-visible:outline-2 focus-visible:outline-[#5865F2]"
              >
                {accountRowContent}
              </button>
            ) : (
              <div className="flex min-w-0 items-center gap-2">{accountRowContent}</div>
            );
          })()
        ) : onOpenSettings ? (
          <button
            type="button"
            onClick={() => {
              onCloseMobile();
              onOpenSettings('profile');
            }}
            data-testid="sidebar-account-button"
            aria-label="Edit profile and settings"
            title="Profile & Settings"
            className="-ml-1.5 flex min-w-0 flex-1 items-center gap-2 rounded-lg px-1.5 py-1 transition-colors hover:bg-white/[0.06] focus-visible:outline-2 focus-visible:outline-[#5865F2]"
          >
            {hasCustomUserProfileAppearance(userProfile) ? (
              <PersonaAvatar
                name="You"
                avatarColor={userProfile?.accentColor ?? '#5865F2'}
                avatarIcon={toPersonaAvatarProps(userProfile).avatarIcon}
                avatarImageUrl={toPersonaAvatarProps(userProfile).avatarImageUrl}
                size="sm"
                className="!h-7 !w-7"
              />
            ) : (
              <span className="h-2 w-2 shrink-0 rounded-full bg-[#4E5058]" aria-hidden="true" />
            )}
            <span className="truncate text-xs font-medium text-[#8B909A]">Local Mode</span>
          </button>
        ) : (
          <div className="flex min-w-0 items-center gap-2">
            <span className="h-2 w-2 shrink-0 rounded-full bg-[#4E5058]" aria-hidden="true" />
            <span className="truncate text-xs font-medium text-[#8B909A]">Local Mode</span>
          </div>
        )}

        <div className="flex shrink-0 items-center gap-0.5">
          {onOpenStats && (
            <button
              type="button"
              onClick={() => {
                onCloseMobile();
                onOpenStats();
              }}
              data-testid="sidebar-stats-button"
              aria-label="Open Stats & Insights"
              title="Stats & Insights"
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[#8B909A] transition-colors hover:bg-white/[0.07] hover:text-[#F2F3F5] focus-visible:outline-2 focus-visible:outline-[#5865F2]"
            >
              <BarChart3 className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
          {authUser?.role === 'admin' && onOpenAdmin && (
            <button
              type="button"
              onClick={() => {
                onCloseMobile();
                onOpenAdmin();
              }}
              data-testid="sidebar-admin-button"
              aria-label="Open Admin Panel"
              title="Admin & Invite Beta Panel"
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[#9BA6FA] transition-colors hover:bg-[#5865F2]/20 hover:text-white focus-visible:outline-2 focus-visible:outline-[#5865F2]"
            >
              <ShieldCheck className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
          {authUser && onLogout && (
            <button
              type="button"
              onClick={onLogout}
              aria-label="Sign out"
              title="Sign out"
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[#8B909A] transition-colors hover:bg-white/[0.07] hover:text-[#F8D0D2] focus-visible:outline-2 focus-visible:outline-[#5865F2]"
            >
              <LogOut className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>
    </div>
  );

  return (
    <>
      {/* Desktop persistent left sidebar */}
      <aside className="hidden lg:block lg:shrink-0">{sidebarContent}</aside>

      {/* Mobile slide-over drawer */}
      {mobileOpen && (
        <div
          data-testid="mobile-personas-backdrop"
          className="fixed inset-0 z-40 flex bg-black/70 backdrop-blur-[2px] lg:hidden"
          onMouseDown={(e) => {
            backdropMouseDownRef.current = e.target === e.currentTarget;
          }}
          onMouseUp={(e) => {
            const shouldClose = backdropMouseDownRef.current && e.target === e.currentTarget;
            backdropMouseDownRef.current = false;
            if (shouldClose) {
              onCloseMobile();
            }
          }}
        >
          <div role="dialog" aria-modal="true" aria-label="Personas">
            {sidebarContent}
          </div>
        </div>
      )}

      {/* Viewport-clamped Discord-style Context Menu */}
      {contextMenu &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={contextMenuRef}
            role="menu"
            data-testid={
              contextMenu.kind === 'persona'
                ? 'persona-context-menu'
                : 'group-context-menu'
            }
            aria-label={
              contextMenu.kind === 'persona' && contextPersona
                ? `Actions for ${contextPersona.name}`
                : contextMenu.kind === 'group'
                  ? `Actions for group ${contextMenu.groupLabel}`
                  : 'Sidebar menu'
            }
            style={{
              left: menuPos?.left ?? contextMenu.x,
              top: menuPos?.top ?? contextMenu.y,
            }}
            className="fixed z-[80] w-60 max-w-[calc(100vw-16px)] max-h-[calc(100dvh-16px)] overflow-y-auto rounded-xl border border-[#2F323C] bg-[#14161B] p-1.5 text-[#E3E5E8] shadow-[0_18px_48px_rgba(0,0,0,0.68)] backdrop-blur-md"
            onContextMenu={(e) => e.preventDefault()}
          >
            {contextMenu.kind === 'persona' && contextPersona && (() => {
              const currentGroup = normalizePersonaGroupName(contextPersona.groupName);
              const currentGroupKey = currentGroup ? currentGroup.toLowerCase() : null;
              const isLocked = Boolean(contextPersona.isLocked);
              const isPinned = Boolean(contextPersona.pinned);
              return (
                <>
                  <div className="flex items-center gap-2 border-b border-hairline px-2 pt-1 pb-1.5">
                    <PersonaAvatar
                      name={contextPersona.name}
                      avatarColor={contextPersona.avatarColor}
                      avatarIcon={contextPersona.avatarIcon}
                      avatarImageUrl={contextPersona.avatarImageUrl}
                      size="sm"
                    />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs font-semibold text-[#F2F3F5]">
                        {contextPersona.name}
                      </p>
                      <p className="truncate text-[10px] text-[#7E8594]">
                        {currentGroup ? `Group: ${currentGroup}` : 'Ungrouped'}
                      </p>
                    </div>
                  </div>

                  {/* Move to Group */}
                  <div className="px-2 pt-2 pb-1 text-[10px] font-semibold tracking-wider text-[#7E8594] uppercase">
                    Move to Group
                  </div>
                  <div className="space-y-0.5">
                    {groupQuickPicks.map((group) => {
                      const isCurrent =
                        currentGroupKey !== null &&
                        group.toLowerCase() === currentGroupKey;
                      return (
                        <button
                          key={group}
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            handleAssignPersonaGroup(contextPersona.id, group);
                            closeContextMenu();
                          }}
                          className={`flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition-colors ${
                            isCurrent
                              ? 'bg-[#5865F2]/20 font-medium text-[#DCE1FF]'
                              : 'text-[#D3D6DC] hover:bg-white/[0.07] hover:text-white'
                          }`}
                        >
                          <span className="truncate">{group}</span>
                          {isCurrent && (
                            <Check className="h-3.5 w-3.5 shrink-0 text-[#9BA6FA]" aria-hidden="true" />
                          )}
                        </button>
                      );
                    })}

                    {inlineNewGroupOpen ? (
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          const nextName = normalizePersonaGroupName(inlineNewGroupValue);
                          if (!nextName) return;
                          handleAssignPersonaGroup(contextPersona.id, nextName);
                          closeContextMenu();
                        }}
                        className="flex items-center gap-1 px-1 py-1"
                      >
                        <input
                          ref={inlineInputRef}
                          type="text"
                          maxLength={MAX_PERSONA_GROUP_CHARS}
                          value={inlineNewGroupValue}
                          onChange={(e) => setInlineNewGroupValue(e.target.value)}
                          placeholder="New group name..."
                          data-testid="persona-context-new-group-input"
                          className="h-7 min-w-0 flex-1 rounded-md border border-[#5865F2]/60 bg-canvas px-2 text-xs text-[#F2F3F5] placeholder-[#6E737E] focus:outline-none"
                        />
                        <button
                          type="submit"
                          disabled={!normalizePersonaGroupName(inlineNewGroupValue)}
                          className="inline-flex h-7 shrink-0 items-center justify-center rounded-md bg-[#5865F2] px-2 text-[11px] font-semibold text-white hover:bg-[#4752C4] disabled:opacity-45"
                        >
                          Add
                        </button>
                      </form>
                    ) : (
                      <button
                        type="button"
                        role="menuitem"
                        data-testid="persona-context-new-group-button"
                        onClick={() => {
                          setInlineNewGroupOpen(true);
                          setInlineNewGroupValue('');
                        }}
                        className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs font-medium text-[#9BA6FA] transition-colors hover:bg-white/[0.07] hover:text-white"
                      >
                        <Plus className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <span>New group...</span>
                      </button>
                    )}

                    {currentGroup && (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          handleAssignPersonaGroup(contextPersona.id, null);
                          closeContextMenu();
                        }}
                        className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-[#B5BAC1] transition-colors hover:bg-white/[0.07] hover:text-white"
                      >
                        <FolderMinus className="h-3.5 w-3.5 shrink-0 text-[#8B909A]" aria-hidden="true" />
                        <span>Remove from group</span>
                      </button>
                    )}
                  </div>

                  <div className="my-1.5 border-t border-hairline" />

                  <div className="space-y-0.5">
                    {onToggleLockPersona && (
                      <button
                        type="button"
                        role="menuitem"
                        data-testid="persona-context-lock-toggle"
                        onClick={() => {
                          closeContextMenu();
                          onToggleLockPersona(contextPersona, !isLocked);
                        }}
                        className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-[#E3E5E8] transition-colors hover:bg-white/[0.07] hover:text-white"
                      >
                        {isLocked ? (
                          <>
                            <LockOpen className="h-3.5 w-3.5 shrink-0 text-[#9BA6FA]" aria-hidden="true" />
                            <span>Unlock Persona...</span>
                          </>
                        ) : (
                          <>
                            <Lock className="h-3.5 w-3.5 shrink-0 text-[#8B909A]" aria-hidden="true" />
                            <span>Lock Persona</span>
                          </>
                        )}
                      </button>
                    )}

                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        closeContextMenu();
                        onTogglePinPersona(contextPersona.id);
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-[#E3E5E8] transition-colors hover:bg-white/[0.07] hover:text-white"
                    >
                      {isPinned ? (
                        <>
                          <PinOff className="h-3.5 w-3.5 shrink-0 text-[#9BA6FA]" aria-hidden="true" />
                          <span>Unpin</span>
                        </>
                      ) : (
                        <>
                          <Pin className="h-3.5 w-3.5 shrink-0 text-[#8B909A]" aria-hidden="true" />
                          <span>Pin</span>
                        </>
                      )}
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        closeContextMenu();
                        onEditPersona(contextPersona);
                        onCloseMobile();
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-[#E3E5E8] transition-colors hover:bg-white/[0.07] hover:text-white"
                    >
                      <Pencil className="h-3.5 w-3.5 shrink-0 text-[#8B909A]" aria-hidden="true" />
                      <span>Customize...</span>
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      data-testid="persona-context-clone"
                      onClick={() => {
                        closeContextMenu();
                        onRequestClonePersona(contextPersona);
                        onCloseMobile();
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-[#E3E5E8] transition-colors hover:bg-white/[0.07] hover:text-white"
                    >
                      <Copy className="h-3.5 w-3.5 shrink-0 text-[#8B909A]" aria-hidden="true" />
                      <span>Clone...</span>
                    </button>
                  </div>

                  <div className="my-1.5 border-t border-hairline" />

                  {isLocked ? (
                    <button
                      type="button"
                      role="menuitem"
                      disabled
                      data-testid="persona-context-delete-disabled"
                      className="flex w-full cursor-not-allowed items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-[#6E737E]"
                    >
                      <span className="flex items-center gap-2">
                        <Trash2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <span>Delete</span>
                      </span>
                      <span className="inline-flex items-center gap-1 rounded bg-white/[0.05] px-1.5 py-0.5 text-[10px] font-medium text-[#8B909A]">
                        <Lock className="h-2.5 w-2.5" aria-hidden="true" />
                        <span>Locked</span>
                      </span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      role="menuitem"
                      disabled={!canDelete}
                      onClick={() => {
                        closeContextMenu();
                        if (canDelete) {
                          setConfirmDeleteId(contextPersona.id);
                        }
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs font-medium text-[#F2797D] transition-colors hover:bg-[#3A2023] hover:text-[#FFA3A6] disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      <Trash2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span>Delete</span>
                    </button>
                  )}
                </>
              );
            })()}

            {contextMenu.kind === 'group' && (
              <>
                <div className="border-b border-hairline px-2 pt-1 pb-1.5">
                  <p className="truncate text-xs font-semibold text-[#F2F3F5]">
                    {contextMenu.groupLabel}
                  </p>
                  <p className="text-[10px] text-[#7E8594]">Group actions</p>
                </div>

                <div className="mt-1 space-y-0.5">
                  {inlineRenameOpen ? (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        const nextName = normalizePersonaGroupName(inlineRenameValue);
                        if (!nextName) return;
                        const updates = computeGroupRenameUpdates(
                          personas,
                          contextMenu.groupLabel,
                          nextName
                        );
                        migrateCollapsedGroupKey(contextMenu.groupKey, nextName);
                        if (updates.length > 0 && onBatchUpdatePersonaGroups) {
                          onBatchUpdatePersonaGroups(
                            updates,
                            `Renamed "${contextMenu.groupLabel}" to "${nextName}"`
                          );
                        }
                        closeContextMenu();
                      }}
                      className="flex items-center gap-1 px-1 py-1"
                    >
                      <input
                        ref={inlineInputRef}
                        type="text"
                        maxLength={MAX_PERSONA_GROUP_CHARS}
                        value={inlineRenameValue}
                        onChange={(e) => setInlineRenameValue(e.target.value)}
                        placeholder="Group name..."
                        data-testid="group-context-rename-input"
                        className="h-7 min-w-0 flex-1 rounded-md border border-[#5865F2]/60 bg-canvas px-2 text-xs text-[#F2F3F5] placeholder-[#6E737E] focus:outline-none"
                      />
                      <button
                        type="submit"
                        disabled={!normalizePersonaGroupName(inlineRenameValue)}
                        className="inline-flex h-7 shrink-0 items-center justify-center rounded-md bg-[#5865F2] px-2 text-[11px] font-semibold text-white hover:bg-[#4752C4] disabled:opacity-45"
                      >
                        Save
                      </button>
                    </form>
                  ) : (
                    <button
                      type="button"
                      role="menuitem"
                      data-testid="group-context-rename-button"
                      onClick={() => {
                        setInlineRenameOpen(true);
                        setInlineRenameValue(contextMenu.groupLabel);
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-[#E3E5E8] transition-colors hover:bg-white/[0.07] hover:text-white"
                    >
                      <Pencil className="h-3.5 w-3.5 shrink-0 text-[#8B909A]" aria-hidden="true" />
                      <span>Rename group...</span>
                    </button>
                  )}

                  {onOpenGroupOrganizer && (
                    <button
                      type="button"
                      role="menuitem"
                      data-testid="group-context-manage-members"
                      onClick={() => {
                        const groupName = contextMenu.groupLabel;
                        closeContextMenu();
                        onOpenGroupOrganizer({
                          initialGroupName: groupName,
                          mode: 'sync_members',
                        });
                        onCloseMobile();
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-[#E3E5E8] transition-colors hover:bg-white/[0.07] hover:text-white"
                    >
                      <Users className="h-3.5 w-3.5 shrink-0 text-[#9BA6FA]" aria-hidden="true" />
                      <span>Add / remove personas...</span>
                    </button>
                  )}

                  <div className="my-1 border-t border-hairline" />

                  <button
                    type="button"
                    role="menuitem"
                    data-testid="group-context-ungroup-all"
                    onClick={() => {
                      const updates = computeUngroupAllUpdates(
                        personas,
                        contextMenu.groupLabel
                      );
                      closeContextMenu();
                      if (updates.length > 0 && onBatchUpdatePersonaGroups) {
                        onBatchUpdatePersonaGroups(
                          updates,
                          `Ungrouped ${updates.length} ${updates.length === 1 ? 'persona' : 'personas'} from "${contextMenu.groupLabel}"`
                        );
                      }
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-[#F2B8B5] transition-colors hover:bg-[#3A2023] hover:text-white"
                  >
                    <FolderMinus className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>Ungroup all</span>
                  </button>
                </div>
              </>
            )}
          </div>,
          document.body
        )}
    </>
  );
});
