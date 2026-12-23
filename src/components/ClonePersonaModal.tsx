import { AlertCircle, Brain, Copy, Loader2, Lock, Sparkles, X } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { computeHonestMessageCounts, formatMessageCount } from '../utils/captions';
import {
  buildUniqueCloneName,
  MAX_PERSONA_NAME_CHARS,
} from '../utils/personaStorage';
import type { Persona } from '../utils/personaStorage';
import { PersonaAvatar } from './PersonaAvatar';

export type ClonePersonaMode = 'config_and_memory' | 'config_only';

export interface ClonePersonaModalProps {
  persona: Persona | null;
  existingPersonaNames: readonly string[];
  onConfirm: (
    sourcePersona: Persona,
    options: { name: string; copyMemory: boolean }
  ) => Promise<void>;
  onClose: () => void;
}

export function ClonePersonaModal({
  persona,
  existingPersonaNames,
  onConfirm,
  onClose,
}: ClonePersonaModalProps) {
  const titleId = useId();
  const nameInputId = useId();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const nameInputRef = useRef<HTMLInputElement | null>(null);
  const backdropPressedOutsideRef = useRef(false);

  const [cloneName, setCloneName] = useState('');
  const [cloneMode, setCloneMode] = useState<ClonePersonaMode>('config_and_memory');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isOpen = persona !== null;

  const requestClose = useCallback(() => {
    if (isSubmitting) return;
    const dialog = dialogRef.current;
    if (dialog && dialog.open) {
      dialog.close();
    } else {
      onClose();
    }
  }, [isSubmitting, onClose]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (isOpen) {
      if (!dialog.open) {
        dialog.showModal();
      }
    } else if (dialog.open) {
      dialog.close();
    }
  }, [isOpen]);

  useEffect(() => {
    if (!persona) {
      setError(null);
      setIsSubmitting(false);
      return;
    }
    setCloneName(buildUniqueCloneName(persona.name, existingPersonaNames));
    setCloneMode('config_and_memory');
    setError(null);
    setIsSubmitting(false);
    const timer = window.setTimeout(() => {
      nameInputRef.current?.focus();
      nameInputRef.current?.select();
    }, 20);
    return () => window.clearTimeout(timer);
    // Reset only when a new target persona opens the modal.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [persona?.id]);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!persona || isSubmitting) return;
    const trimmed = cloneName.trim().replace(/\s+/g, ' ').slice(0, MAX_PERSONA_NAME_CHARS);
    if (!trimmed) {
      setError('Enter a name for the cloned persona.');
      nameInputRef.current?.focus();
      return;
    }
    setIsSubmitting(true);
    setError(null);
    try {
      await onConfirm(persona, {
        name: trimmed,
        copyMemory: cloneMode === 'config_and_memory',
      });
      const dialog = dialogRef.current;
      if (dialog && dialog.open) {
        dialog.close();
      } else {
        onClose();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not clone persona right now.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const msgCounts = persona ? computeHonestMessageCounts(persona) : null;
  const sourceMessageCount = msgCounts?.totalCount ?? 0;

  return (
    <dialog
      ref={dialogRef}
      closedby="any"
      aria-labelledby={titleId}
      data-testid="clone-persona-modal"
      onClose={() => {
        if (!isSubmitting) {
          onClose();
        }
      }}
      onCancel={(event) => {
        event.preventDefault();
        requestClose();
      }}
      onPointerDown={(event) => {
        backdropPressedOutsideRef.current = event.target === event.currentTarget;
      }}
      onClick={(event) => {
        if (backdropPressedOutsideRef.current && event.target === event.currentTarget) {
          requestClose();
        }
        backdropPressedOutsideRef.current = false;
      }}
      className="m-auto w-[min(94vw,460px)] max-h-[90dvh] flex-col overflow-hidden rounded-2xl border border-[#2F323C] bg-elevated p-0 text-[#F2F3F5] shadow-[0_24px_64px_rgba(0,0,0,0.72)] backdrop:bg-black/70 backdrop:backdrop-blur-[3px] open:flex"
    >
      {persona && (
        <form onSubmit={(e) => void handleSubmit(e)} className="flex min-h-0 flex-1 flex-col">
          {/* Header */}
          <div className="flex shrink-0 items-center justify-between gap-3 border-b border-hairline bg-sidebar px-4 py-3.5 sm:px-5">
            <div className="flex min-w-0 items-center gap-3">
              <PersonaAvatar
                name={persona.name}
                avatarColor={persona.avatarColor}
                avatarIcon={persona.avatarIcon}
                avatarImageUrl={persona.avatarImageUrl}
                size="sm"
              />
              <div className="min-w-0">
                <h2
                  id={titleId}
                  className="truncate text-sm font-semibold text-[#F2F3F5] sm:text-base"
                >
                  Clone {persona.name}
                </h2>
                <p className="mt-0.5 truncate text-[11px] text-[#8B909A]">
                  Choose what carries over to the new copy
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={requestClose}
              disabled={isSubmitting}
              aria-label="Close clone dialog"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[#949BA4] transition-colors hover:bg-white/10 hover:text-white disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-[#5865F2]"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>

          {/* Body */}
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4 sm:px-5">
            {/* Clone Name */}
            <div className="space-y-1.5">
              <label
                htmlFor={nameInputId}
                className="block text-xs font-medium text-[#DBDEE1]"
              >
                Clone Name
              </label>
              <input
                ref={nameInputRef}
                id={nameInputId}
                type="text"
                value={cloneName}
                onChange={(e) => {
                  setCloneName(e.target.value);
                  if (error) setError(null);
                }}
                maxLength={MAX_PERSONA_NAME_CHARS}
                disabled={isSubmitting}
                data-testid="clone-persona-name-input"
                placeholder={`${persona.name} (Copy)`}
                className="h-9 w-full rounded-lg border border-hairline bg-canvas px-3 text-sm text-[#F2F3F5] placeholder-[#6D717A] transition-colors focus:border-[#5865F2] focus:outline-none disabled:opacity-55"
              />
            </div>

            {/* Mode Radio Group */}
            <div className="space-y-2">
              <div className="text-xs font-medium text-[#DBDEE1]">What to copy</div>
              <div
                role="radiogroup"
                aria-label="Clone mode"
                className="space-y-2"
              >
                {/* Config + Memory (Default / Recommended) */}
                <button
                  type="button"
                  role="radio"
                  aria-checked={cloneMode === 'config_and_memory'}
                  disabled={isSubmitting}
                  data-testid="clone-mode-config-and-memory"
                  onClick={() => setCloneMode('config_and_memory')}
                  className={`flex w-full items-start gap-3 rounded-xl border p-3 text-left transition-colors focus-visible:outline-2 focus-visible:outline-[#5865F2] disabled:opacity-55 ${
                    cloneMode === 'config_and_memory'
                      ? 'border-[#5865F2]/70 bg-[#1B1F36]'
                      : 'border-hairline bg-sidebar hover:border-white/20 hover:bg-elevated-2/60'
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
                      cloneMode === 'config_and_memory'
                        ? 'border-[#5865F2] bg-[#5865F2]'
                        : 'border-[#555A66] bg-transparent'
                    }`}
                  >
                    {cloneMode === 'config_and_memory' && (
                      <span className="h-1.5 w-1.5 rounded-full bg-white" />
                    )}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-1.5">
                      <Brain className="h-3.5 w-3.5 shrink-0 text-[#9BA6FA]" aria-hidden="true" />
                      <span className="text-xs font-semibold text-[#F2F3F5]">
                        Config + Memory
                      </span>
                      <span className="rounded-full border border-[#5865F2]/40 bg-[#5865F2]/20 px-1.5 py-0.5 text-[10px] font-medium leading-none text-[#C8CEFF]">
                        Recommended
                      </span>
                    </span>
                    <span className="mt-1 block text-[11px] leading-relaxed text-[#949BA4]">
                      Copies System Prompt, Voice, Voice FX, Avatar, Group &amp; Persona Living
                      Memory. Starts with a fresh empty chat (0 messages, no recaps, Today&apos;s
                      Arc, or pins).
                    </span>
                  </span>
                </button>

                {/* Config Only */}
                <button
                  type="button"
                  role="radio"
                  aria-checked={cloneMode === 'config_only'}
                  disabled={isSubmitting}
                  data-testid="clone-mode-config-only"
                  onClick={() => setCloneMode('config_only')}
                  className={`flex w-full items-start gap-3 rounded-xl border p-3 text-left transition-colors focus-visible:outline-2 focus-visible:outline-[#5865F2] disabled:opacity-55 ${
                    cloneMode === 'config_only'
                      ? 'border-[#5865F2]/70 bg-[#1B1F36]'
                      : 'border-hairline bg-sidebar hover:border-white/20 hover:bg-elevated-2/60'
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
                      cloneMode === 'config_only'
                        ? 'border-[#5865F2] bg-[#5865F2]'
                        : 'border-[#555A66] bg-transparent'
                    }`}
                  >
                    {cloneMode === 'config_only' && (
                      <span className="h-1.5 w-1.5 rounded-full bg-white" />
                    )}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-1.5">
                      <Sparkles
                        className="h-3.5 w-3.5 shrink-0 text-[#9BA6FA]"
                        aria-hidden="true"
                      />
                      <span className="text-xs font-semibold text-[#F2F3F5]">Config Only</span>
                    </span>
                    <span className="mt-1 block text-[11px] leading-relaxed text-[#949BA4]">
                      Copies System Prompt, Voice, Voice FX, Avatar &amp; Group only. Starts
                      completely fresh with 0 messages and empty memory.
                    </span>
                  </span>
                </button>
              </div>
            </div>

            {/* Honest Reassurance Notes */}
            {(sourceMessageCount > 0 || persona.isLocked) && (
              <div className="space-y-1.5 rounded-xl border border-hairline bg-sidebar/80 px-3 py-2.5 text-[11px] leading-relaxed text-[#949BA4]">
                {sourceMessageCount > 0 && (
                  <p data-testid="clone-source-messages-note">
                    Source chat stays untouched — won&apos;t duplicate {persona.name}&apos;s{' '}
                    <span className="font-medium text-[#DBDEE1]">
                      {formatMessageCount(sourceMessageCount)}{' '}
                      {sourceMessageCount === 1 ? 'message' : 'messages'}
                    </span>
                    .
                  </p>
                )}
                {persona.isLocked && (
                  <p
                    data-testid="clone-locked-source-note"
                    className="flex items-start gap-1.5 text-[#C5CCFF]"
                  >
                    <Lock className="mt-0.5 h-3 w-3 shrink-0 text-[#9BA6FA]" aria-hidden="true" />
                    <span>
                      {persona.name} is locked — your clone starts unlocked so you can edit or
                      delete it freely.
                    </span>
                  </p>
                )}
              </div>
            )}

            {error && (
              <p
                role="alert"
                data-testid="clone-persona-error"
                className="flex items-start gap-1.5 text-xs text-[#F2797D]"
              >
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{error}</span>
              </p>
            )}
          </div>

          {/* Footer */}
          <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-hairline bg-sidebar px-4 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom,0px))] sm:px-5 sm:py-3.5">
            <button
              type="button"
              onClick={requestClose}
              disabled={isSubmitting}
              className="h-9 rounded-lg px-3.5 text-xs font-medium whitespace-nowrap text-[#B5BAC1] transition-colors hover:bg-elevated-2 hover:text-white disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-[#5865F2]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSubmitting || cloneName.trim().length === 0}
              data-testid="confirm-clone-persona-button"
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#5865F2] px-4 text-xs font-semibold whitespace-nowrap text-white transition-colors hover:bg-[#4752C4] disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2]"
            >
              {isSubmitting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>{isSubmitting ? 'Cloning...' : 'Create Clone'}</span>
            </button>
          </div>
        </form>
      )}
    </dialog>
  );
}
