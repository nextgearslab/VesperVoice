import { Check, FolderPlus, Lock, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  computeBatchGroupAssignmentUpdates,
  getOrganizerQuickPickGroups,
} from '../utils/personaGroups';
import type { PersonaGroupUpdate } from '../utils/personaGroups';
import {
  MAX_PERSONA_GROUP_CHARS,
  normalizePersonaGroupName,
} from '../utils/personaStorage';
import type { Persona } from '../utils/personaStorage';
import { PersonaAvatar } from './PersonaAvatar';

export interface GroupOrganizerModalProps {
  isOpen: boolean;
  personas: readonly Persona[];
  /** When set, pre-fills the group name and switches to member-sync mode if `mode === 'sync_members'`. */
  initialGroupName?: string | null;
  mode?: 'assign' | 'sync_members';
  onApply: (updates: PersonaGroupUpdate[], groupName: string | null) => void;
  onClose: () => void;
}

export function GroupOrganizerModal({
  isOpen,
  personas,
  initialGroupName = null,
  mode = 'assign',
  onApply,
  onClose,
}: GroupOrganizerModalProps) {
  const [groupInput, setGroupInput] = useState('');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const inputRef = useRef<HTMLInputElement | null>(null);
  const backdropMouseDownRef = useRef(false);

  const normalizedInitial = normalizePersonaGroupName(initialGroupName);

  useEffect(() => {
    if (!isOpen) return;
    setGroupInput(normalizedInitial ?? '');
    if (normalizedInitial) {
      const targetKey = normalizedInitial.toLowerCase();
      const preChecked = new Set<string>();
      for (const persona of personas) {
        const personaGroup = normalizePersonaGroupName(persona.groupName);
        if (personaGroup && personaGroup.toLowerCase() === targetKey) {
          preChecked.add(persona.id);
        }
      }
      setSelectedIds(preChecked);
    } else {
      setSelectedIds(new Set());
    }
    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
    }, 20);
    return () => window.clearTimeout(timer);
    // Reset only when modal opens or target group changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, normalizedInitial]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  const quickPickGroups = useMemo(() => getOrganizerQuickPickGroups(personas), [personas]);
  const normalizedGroupName = normalizePersonaGroupName(groupInput);

  const sortedPersonas = useMemo(() => {
    return [...personas].sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
    );
  }, [personas]);

  const pendingUpdates = useMemo(() => {
    if (!normalizedGroupName) return [];
    return computeBatchGroupAssignmentUpdates(personas, normalizedGroupName, selectedIds, {
      mode,
      originalGroupName: normalizedInitial,
    });
  }, [mode, normalizedGroupName, normalizedInitial, personas, selectedIds]);

  if (!isOpen) return null;

  const isSyncMode = mode === 'sync_members' && normalizedInitial !== null;
  const canApply =
    normalizedGroupName !== null &&
    (isSyncMode ? pendingUpdates.length > 0 : selectedIds.size > 0 && pendingUpdates.length > 0);

  const togglePersona = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const handleSelectChip = (chip: string) => {
    setGroupInput(chip);
    if (!isSyncMode && selectedIds.size === 0) {
      inputRef.current?.focus();
    }
  };

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!normalizedGroupName) return;
    const updates = computeBatchGroupAssignmentUpdates(
      personas,
      normalizedGroupName,
      selectedIds,
      {
        mode,
        originalGroupName: normalizedInitial,
      }
    );
    if (updates.length > 0) {
      onApply(updates, normalizedGroupName);
    }
    onClose();
  };

  return (
    <div
      data-testid="group-organizer-backdrop"
      className="fixed inset-0 z-[65] flex items-center justify-center bg-black/75 p-2.5 backdrop-blur-[3px] sm:p-4"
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
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="group-organizer-title"
        data-testid="group-organizer-modal"
        className="flex max-h-[min(88dvh,640px)] w-full max-w-md flex-col overflow-hidden rounded-2xl border border-[#2F323C] bg-elevated text-[#F2F3F5] shadow-[0_24px_60px_rgba(0,0,0,0.65)]"
      >
        {/* Header */}
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-hairline bg-sidebar px-4 py-3.5 sm:px-5">
          <div className="flex min-w-0 items-start gap-2.5">
            <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-[#5865F2]/40 bg-[#1B1F34] text-[#9BA6FA]">
              <FolderPlus className="h-4 w-4" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h2
                id="group-organizer-title"
                className="truncate text-sm font-semibold text-[#F2F3F5] sm:text-base"
              >
                {isSyncMode ? `Manage "${normalizedInitial}"` : 'Organize into group'}
              </h2>
              <p className="mt-0.5 text-[11px] leading-snug text-[#949BA4]">
                {isSyncMode
                  ? 'Check personas to include or uncheck to move back to Ungrouped.'
                  : 'Pick a group name and check multiple personas to move in one shot.'}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close group organizer"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[#949BA4] transition-colors hover:bg-white/10 hover:text-white"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
          {/* Group name + quick-pick chips */}
          <div className="shrink-0 space-y-2.5 border-b border-hairline px-4 py-3.5 sm:px-5">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="group-organizer-input"
                  className="text-xs font-medium text-[#DBDEE1]"
                >
                  Group name
                </label>
                <span className="font-mono text-[10px] tabular-nums text-[#6E737E]">
                  {groupInput.length}/{MAX_PERSONA_GROUP_CHARS}
                </span>
              </div>
              <input
                ref={inputRef}
                id="group-organizer-input"
                type="text"
                maxLength={MAX_PERSONA_GROUP_CHARS}
                value={groupInput}
                onChange={(e) => setGroupInput(e.target.value)}
                placeholder="e.g. Serious, Tests, Banter..."
                data-testid="group-organizer-input"
                className="w-full rounded-lg border border-hairline bg-canvas px-3 py-2 text-sm text-[#F2F3F5] placeholder-[#6D717A] transition-colors focus:border-[#5865F2] focus:outline-none"
              />
            </div>

            <div className="flex flex-wrap gap-1.5">
              {quickPickGroups.map((chip) => {
                const isSelected =
                  normalizedGroupName !== null &&
                  normalizedGroupName.toLowerCase() === chip.toLowerCase();
                return (
                  <button
                    key={chip}
                    type="button"
                    onClick={() => handleSelectChip(chip)}
                    data-testid={`group-organizer-chip-${chip.toLowerCase().replace(/\s+/g, '-')}`}
                    className={`rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                      isSelected
                        ? 'border-[#5865F2]/70 bg-[#5865F2]/25 text-[#DCE1FF]'
                        : 'border-hairline bg-canvas/70 text-[#B5BAC1] hover:border-white/20 hover:bg-white/[0.06] hover:text-white'
                    }`}
                  >
                    {chip}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Checklist toolbar */}
          <div className="flex shrink-0 items-center justify-between gap-2 px-4 pt-3 pb-1.5 sm:px-5">
            <span className="text-[11px] font-semibold tracking-wider text-[#7E8594] uppercase">
              Personas ({selectedIds.size}/{personas.length})
            </span>
            <div className="flex items-center gap-2 text-[11px]">
              <button
                type="button"
                onClick={() => setSelectedIds(new Set(personas.map((p) => p.id)))}
                className="font-medium text-[#9BA6FA] transition-colors hover:text-white"
              >
                Select all
              </button>
              <span aria-hidden="true" className="text-[#4E5058]">
                ·
              </span>
              <button
                type="button"
                onClick={() => setSelectedIds(new Set())}
                className="font-medium text-[#949BA4] transition-colors hover:text-white"
              >
                Clear
              </button>
            </div>
          </div>

          {/* Scrollable persona checklist */}
          <div className="min-h-0 flex-1 overflow-y-auto px-2.5 pb-2 sm:px-3.5">
            <ul className="space-y-1">
              {sortedPersonas.map((persona) => {
                const checked = selectedIds.has(persona.id);
                const currentGroup = normalizePersonaGroupName(persona.groupName);
                const isLocked = Boolean(persona.isLocked);
                return (
                  <li key={persona.id}>
                    <button
                      type="button"
                      onClick={() => togglePersona(persona.id)}
                      aria-pressed={checked}
                      data-testid={`group-organizer-persona-${persona.id}`}
                      className={`flex w-full items-center gap-2.5 rounded-xl border px-2.5 py-2 text-left transition-colors ${
                        checked
                          ? 'border-[#5865F2]/50 bg-[#5865F2]/14 text-[#F2F3F5]'
                          : 'border-transparent bg-transparent text-[#B5BAC1] hover:bg-white/[0.04] hover:text-[#F2F3F5]'
                      }`}
                    >
                      <span
                        aria-hidden="true"
                        className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border transition-colors ${
                          checked
                            ? 'border-[#5865F2] bg-[#5865F2] text-white'
                            : 'border-[#525660] bg-canvas/80'
                        }`}
                      >
                        {checked && <Check className="h-3 w-3 stroke-[2.75]" />}
                      </span>

                      <PersonaAvatar
                        name={persona.name}
                        avatarColor={persona.avatarColor}
                        avatarIcon={persona.avatarIcon}
                        avatarImageUrl={persona.avatarImageUrl}
                        size="sm"
                      />

                      <div className="flex min-w-0 flex-1 items-center gap-1.5">
                        <span className="truncate text-[13px] font-medium text-[#F2F3F5]">
                          {persona.name}
                        </span>
                        {isLocked && (
                          <Lock
                            className="h-3 w-3 shrink-0 text-[#8B909A]"
                            aria-label="Locked"
                          />
                        )}
                      </div>

                      {currentGroup && (
                        <span className="max-w-[100px] shrink-0 truncate rounded-full border border-hairline bg-canvas/85 px-2 py-0.5 text-[10px] font-medium text-[#949BA4]">
                          {currentGroup}
                        </span>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>

          {/* Footer */}
          <div className="flex shrink-0 items-center justify-between gap-2 border-t border-hairline bg-sidebar/70 px-4 py-3 sm:px-5">
            <span className="min-w-0 truncate text-[11px] text-[#949BA4]">
              {!normalizedGroupName
                ? 'Enter a group name'
                : pendingUpdates.length === 0
                  ? 'No changes'
                  : `${pendingUpdates.length} ${pendingUpdates.length === 1 ? 'change' : 'changes'}`}
            </span>
            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg px-3 py-2 text-xs font-medium text-[#B5BAC1] transition-colors hover:bg-elevated-2 hover:text-white"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={!canApply}
                data-testid="group-organizer-apply"
                className="rounded-lg bg-[#5865F2] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#4752C4] disabled:cursor-not-allowed disabled:opacity-45"
              >
                Apply
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
