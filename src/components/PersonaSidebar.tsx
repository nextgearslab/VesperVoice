import {
  BarChart3,
  Copy,
  LogOut,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Search,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { extractSpokenCaptions } from '../utils/captions';
import {
  filterPersonasByQuery,
  formatRelativeLastActive,
  resolvePersonaLastActiveMs,
  sortPersonasForSidebar,
} from '../utils/personaSorting';
import type { Persona } from '../utils/personaStorage';
import type { AuthUser } from '../utils/syncClient';
import { hexToRgba } from '../utils/visualizerMath';
import { PersonaAvatar } from './PersonaAvatar';

interface PersonaSidebarProps {
  personas: Persona[];
  activePersonaId: string;
  isCallActive: boolean;
  mobileOpen: boolean;
  authUser?: AuthUser | null;
  onLogout?: () => void;
  onOpenStats?: () => void;
  onOpenAdmin?: () => void;
  onCloseMobile: () => void;
  onSelectPersona: (id: string) => void;
  onCreatePersona: () => void;
  onEditPersona: (persona: Persona) => void;
  onDuplicatePersona: (id: string) => void;
  onDeletePersona: (id: string) => void;
  onTogglePinPersona: (id: string) => void;
}

export function PersonaSidebar({
  personas,
  activePersonaId,
  isCallActive,
  mobileOpen,
  authUser = null,
  onLogout,
  onOpenStats,
  onOpenAdmin,
  onCloseMobile,
  onSelectPersona,
  onCreatePersona,
  onEditPersona,
  onDuplicatePersona,
  onDeletePersona,
  onTogglePinPersona,
}: PersonaSidebarProps) {
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [nowMs, setNowMs] = useState(() => Date.now());
  const backdropMouseDownRef = useRef(false);
  const canDelete = personas.length > 1;
  const showSearch = personas.length > 1;

  useEffect(() => {
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const displayedPersonas = useMemo(() => {
    const filtered = showSearch ? filterPersonasByQuery(personas, searchQuery) : personas;
    return sortPersonasForSidebar(filtered);
  }, [personas, searchQuery, showSearch]);

  const sidebarContent = (
    <div className="flex h-full w-64 flex-col border-r border-[#232428] bg-[#141518]">
      <div className="flex h-14 shrink-0 items-center justify-between gap-2 border-b border-[#232428] px-4">
        <span className="text-sm font-semibold tracking-tight text-[#F2F3F5]">
          Personas
        </span>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onCreatePersona}
            aria-label="Create new persona"
            className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#2B2D31] bg-[#1E1F22] px-2.5 text-xs font-medium text-[#DBDEE1] transition-colors hover:bg-[#2B2D31] hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] whitespace-nowrap shrink-0"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>New</span>
          </button>
          <button
            type="button"
            onClick={onCloseMobile}
            aria-label="Close personas menu"
            className="flex h-8 w-8 items-center justify-center rounded-lg text-[#949BA4] hover:bg-[#232428] hover:text-white lg:hidden"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </div>

      {showSearch && (
        <div className="shrink-0 border-b border-[#232428] px-2.5 py-2">
          <div className="relative flex items-center">
            <Search
              className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-[#6D717A]"
              aria-hidden="true"
            />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search personas..."
              aria-label="Search personas"
              className="h-8 w-full rounded-lg border border-[#26282D] bg-[#111214] pr-7 pl-8 text-xs text-[#F2F3F5] placeholder-[#6D717A] focus:border-[#5865F2] focus:outline-none"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="Clear persona search"
                className="absolute right-1.5 flex h-5 w-5 items-center justify-center rounded text-[#80848E] hover:bg-[#232428] hover:text-white"
              >
                <X className="h-3 w-3" aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
      )}

      <nav
        aria-label="Persona switcher"
        className="min-h-0 flex-1 space-y-1 overflow-y-auto px-2.5 py-3"
      >
        {displayedPersonas.length === 0 ? (
          <div className="px-3 py-6 text-center text-xs text-[#80848E]">
            No personas match &ldquo;{searchQuery.trim()}&rdquo;
          </div>
        ) : displayedPersonas.map((persona) => {
          const isActive = persona.id === activePersonaId;
          const isLive = isActive && isCallActive;
          const isPinned = Boolean(persona.pinned);
          const spokenCount = extractSpokenCaptions(persona.captions, 300).length;
          const lastActiveMs = resolvePersonaLastActiveMs(persona);
          const relativeTime = formatRelativeLastActive(lastActiveMs, nowMs);
          const confirmingDelete = confirmDeleteId === persona.id;

          return (
            <div
              key={persona.id}
              data-testid={`persona-item-${persona.id}`}
              className={`group rounded-xl border transition-colors ${
                isActive
                  ? 'border-white/10 bg-[#232428] text-[#F2F3F5]'
                  : 'border-transparent text-[#B5BAC1] hover:bg-[#1B1C20] hover:text-[#F2F3F5]'
              }`}
              style={
                isActive
                  ? {
                      backgroundImage: `linear-gradient(90deg, ${hexToRgba(persona.avatarColor, 0.14)}, transparent 65%)`,
                      borderColor: hexToRgba(persona.avatarColor, 0.28),
                    }
                  : undefined
              }
            >
              <div className="flex items-center gap-1 px-2 py-2">
                <button
                  type="button"
                  onClick={() => {
                    setConfirmDeleteId(null);
                    onSelectPersona(persona.id);
                    onCloseMobile();
                  }}
                  aria-current={isActive ? 'true' : undefined}
                  aria-label={`Switch to ${persona.name}`}
                  className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2]"
                >
                  <div className="relative flex h-9 w-9 shrink-0 items-center justify-center">
                    <PersonaAvatar
                      name={persona.name}
                      avatarColor={persona.avatarColor}
                      avatarIcon={persona.avatarIcon}
                      avatarImageUrl={persona.avatarImageUrl}
                      size="sm"
                      showRing={isActive}
                    />
                    {isLive && (
                      <span
                        aria-hidden="true"
                        className="absolute -right-0.5 -bottom-0.5 h-3 w-3 rounded-full border-2 border-[#232428] bg-[#23A55A]"
                      />
                    )}
                  </div>

                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 min-w-0">
                      {isPinned && (
                        <Pin
                          className="h-3 w-3 shrink-0 text-[#9BA6FA]"
                          aria-label="Pinned"
                        />
                      )}
                      <span className="truncate text-sm font-medium leading-tight text-[#F2F3F5]">
                        {persona.name}
                      </span>
                      {persona.mode === 'duplex' && (
                        <span
                          data-testid={`persona-duplex-badge-${persona.id}`}
                          className="inline-flex shrink-0 items-center rounded-full border border-[#5865F2]/40 bg-[#5865F2]/15 px-1.5 py-0.5 text-[10px] font-semibold leading-none tracking-wide text-[#B4BDFF]"
                        >
                          Duplex
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 flex items-center gap-1.5 text-xs text-[#80848E]">
                      <span className="truncate">{persona.voiceName}</span>
                      {spokenCount > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="shrink-0 font-mono tabular-nums">{spokenCount}</span>
                        </>
                      )}
                      {relativeTime && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span
                            data-testid={`persona-relative-time-${persona.id}`}
                            title={lastActiveMs ? new Date(lastActiveMs).toLocaleString() : undefined}
                            className="shrink-0 font-mono text-[11px] tabular-nums text-[#6D717A]"
                          >
                            {relativeTime}
                          </span>
                        </>
                      )}
                    </div>
                  </div>
                </button>
              </div>

              {/* Per-persona actions: visible on active item or hover/focus-within */}
              {confirmingDelete ? (
                <div className="flex items-center justify-between gap-2 border-t border-[#2E3036] px-3 py-1.5 text-xs">
                  <span className="text-[#F8D0D2]">Delete?</span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(null)}
                      className="rounded px-2 py-0.5 text-[#B5BAC1] hover:bg-[#2E3036] hover:text-white"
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
                      className="rounded bg-[#DA373C] px-2 py-0.5 font-medium text-white hover:bg-[#C12F34]"
                    >
                      Delete
                    </button>
                  </div>
                </div>
              ) : (
                <div
                  className={`items-center justify-end gap-1 border-t border-[#2A2C32]/70 px-2 py-1 ${
                    isActive
                      ? 'flex'
                      : 'hidden group-hover:flex group-focus-within:flex'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => onTogglePinPersona(persona.id)}
                    aria-pressed={isPinned}
                    aria-label={isPinned ? `Unpin ${persona.name}` : `Pin ${persona.name}`}
                    title={isPinned ? `Unpin ${persona.name}` : `Pin ${persona.name} to top`}
                    className={`inline-flex h-7 w-7 items-center justify-center rounded-md transition-colors focus-visible:outline-2 focus-visible:outline-[#5865F2] ${
                      isPinned
                        ? 'text-[#9BA6FA] hover:bg-[#2E3036] hover:text-white'
                        : 'text-[#949BA4] hover:bg-[#2E3036] hover:text-[#F2F3F5]'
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
                    onClick={() => onEditPersona(persona)}
                    aria-label={`Edit ${persona.name}`}
                    title={`Edit ${persona.name}`}
                    className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs text-[#949BA4] transition-colors hover:bg-[#2E3036] hover:text-[#F2F3F5] focus-visible:outline-2 focus-visible:outline-[#5865F2]"
                  >
                    <Pencil className="h-3 w-3" aria-hidden="true" />
                    <span>Edit</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onDuplicatePersona(persona.id)}
                    aria-label={`Duplicate ${persona.name}`}
                    title={`Duplicate ${persona.name}`}
                    className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[#949BA4] transition-colors hover:bg-[#2E3036] hover:text-[#F2F3F5] focus-visible:outline-2 focus-visible:outline-[#5865F2]"
                  >
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                  {canDelete && (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(persona.id)}
                      aria-label={`Delete ${persona.name}`}
                      title={`Delete ${persona.name}`}
                      className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[#949BA4] transition-colors hover:bg-[#3A2023] hover:text-[#F2797D] focus-visible:outline-2 focus-visible:outline-[#5865F2]"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </nav>

      <div className="flex shrink-0 items-center justify-between gap-2 border-t border-[#232428] bg-[#111214]/85 px-3 py-2.5">
        {authUser ? (
          <div className="flex min-w-0 items-center gap-2">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-white/10 bg-[#26282E] text-xs font-semibold text-[#F2F3F5]">
              {(authUser.username[0] || '?').toUpperCase()}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1">
                <span className="truncate text-xs font-semibold text-[#F2F3F5]">
                  {authUser.username}
                </span>
              </div>
              <p className="text-[10px] text-[#57F287]">Synced</p>
            </div>
          </div>
        ) : (
          <div className="flex min-w-0 items-center gap-2">
            <span className="h-2 w-2 shrink-0 rounded-full bg-[#4E5058]" aria-hidden="true" />
            <span className="truncate text-xs font-medium text-[#80848E]">Local Mode</span>
          </div>
        )}

        <div className="flex shrink-0 items-center gap-1">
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
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[#949BA4] transition-colors hover:bg-[#232428] hover:text-[#F2F3F5] focus-visible:outline-2 focus-visible:outline-[#5865F2]"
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
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[#949BA4] transition-colors hover:bg-[#232428] hover:text-[#F8D0D2] focus-visible:outline-2 focus-visible:outline-[#5865F2]"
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
      {/* Desktop persistent Discord-style left sidebar */}
      <aside className="hidden lg:block lg:shrink-0">{sidebarContent}</aside>

      {/* Mobile slide-over drawer */}
      {mobileOpen && (
        <div
          data-testid="mobile-personas-backdrop"
          className="fixed inset-0 z-40 flex bg-black/65 backdrop-blur-[2px] lg:hidden"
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
    </>
  );
}
