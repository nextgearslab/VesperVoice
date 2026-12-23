import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  ClipboardPaste,
  Copy,
  Plus,
  Power,
  RotateCcw,
  Users,
  X,
} from 'lucide-react';
import {
  applyVoiceFxPreset,
  DEFAULT_VOICE_FX,
  findMatchingCustomPresetId,
  loadVoiceFxClipboard,
  MAX_VOICE_FX_CUSTOM_PRESET_NAME_CHARS,
  MAX_VOICE_FX_CUSTOM_PRESETS,
  sanitizeVoiceFxCustomPresetName,
  saveVoiceFxClipboard,
  updateVoiceFxParams,
  VOICE_FX_AIR_MAX,
  VOICE_FX_AIR_MIN,
  VOICE_FX_AIR_STEP,
  VOICE_FX_MIC_CHARACTERS,
  VOICE_FX_PERCENT_MAX,
  VOICE_FX_PERCENT_MIN,
  VOICE_FX_PRESET_LIST,
  VOICE_FX_WARMTH_MAX,
  VOICE_FX_WARMTH_MIN,
  VOICE_FX_WARMTH_STEP,
} from '../utils/voiceFx';
import type {
  VoiceFxConfig,
  VoiceFxCustomPreset,
  VoiceFxMicCharacter,
} from '../utils/voiceFx';

interface VoiceFxControlsProps {
  value: VoiceFxConfig;
  onChange: (next: VoiceFxConfig) => void;
  /** Optional subtle active-call persona label displayed in the header (e.g., "Maya"). */
  personaName?: string;
  /** Synced user-saved custom presets. */
  customPresets?: readonly VoiceFxCustomPreset[];
  onSaveCustomPreset?: (name: string, fx: VoiceFxConfig) => void;
  onDeleteCustomPreset?: (presetId: string) => void;
  /** Optional bulk apply callback across all personas. */
  onApplyToAll?: (fx: VoiceFxConfig) => void;
  personaCount?: number;
  /** Notify parent popover to re-clamp when inline rows expand or collapse. */
  onLayoutChange?: () => void;
  /** Compact spacing variant for the mid-call popover. */
  compact?: boolean;
  /** Hide the inner header when the parent (e.g. PersonaModal collapsible) already renders one. */
  hideHeader?: boolean;
  testIdPrefix?: string;
}

function formatSignedDb(db: number): string {
  if (Math.abs(db) <= 0.05) return '0.0 dB';
  return `${db > 0 ? '+' : ''}${db.toFixed(1)} dB`;
}

export function VoiceFxControls({
  value,
  onChange,
  personaName,
  customPresets = [],
  onSaveCustomPreset,
  onDeleteCustomPreset,
  onApplyToAll,
  personaCount = 0,
  onLayoutChange,
  compact = false,
  hideHeader = false,
  testIdPrefix = 'voice-fx',
}: VoiceFxControlsProps) {
  const [saveOpen, setSaveOpen] = useState(false);
  const [draftPresetName, setDraftPresetName] = useState('');
  const [copied, setCopied] = useState(false);
  const [hasClipboard, setHasClipboard] = useState<boolean>(() => Boolean(loadVoiceFxClipboard()));
  const [confirmApplyAll, setConfirmApplyAll] = useState(false);
  const copiedTimerRef = useRef<number | null>(null);
  const presetInputRef = useRef<HTMLInputElement | null>(null);

  const matchedCustomPresetId = findMatchingCustomPresetId(customPresets, value);
  const isCustomBadge = value.preset === 'custom' && !matchedCustomPresetId;
  const trimmedPersona = personaName?.trim() || '';
  const canApplyToAll = Boolean(onApplyToAll) && personaCount > 1;
  const atPresetLimit = customPresets.length >= MAX_VOICE_FX_CUSTOM_PRESETS;

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    let focusTimerId: number | null = null;
    if (saveOpen) {
      focusTimerId = window.setTimeout(() => presetInputRef.current?.focus(), 10);
    }
    onLayoutChange?.();
    return () => {
      if (focusTimerId !== null) {
        window.clearTimeout(focusTimerId);
      }
    };
  }, [saveOpen, confirmApplyAll, customPresets.length, onLayoutChange]);

  const handleToggleEnabled = () => {
    onChange(updateVoiceFxParams(value, { enabled: !value.enabled }));
  };

  const handlePresetClick = (presetId: (typeof VOICE_FX_PRESET_LIST)[number]['id']) => {
    setConfirmApplyAll(false);
    onChange(applyVoiceFxPreset(presetId));
  };

  const handleCustomPresetClick = (preset: VoiceFxCustomPreset) => {
    setConfirmApplyAll(false);
    onChange({ ...preset.config, enabled: true });
  };

  const handleMicCharacter = (micCharacter: VoiceFxMicCharacter) => {
    onChange(updateVoiceFxParams(value, { micCharacter }));
  };

  const handleReset = () => {
    setConfirmApplyAll(false);
    onChange({ ...DEFAULT_VOICE_FX });
  };

  const handleSavePresetSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!onSaveCustomPreset) return;
    const cleaned = sanitizeVoiceFxCustomPresetName(draftPresetName);
    if (!cleaned) return;
    onSaveCustomPreset(cleaned, value);
    setDraftPresetName('');
    setSaveOpen(false);
  };

  const handleCopy = () => {
    saveVoiceFxClipboard(value);
    setHasClipboard(true);
    setCopied(true);
    if (copiedTimerRef.current !== null) {
      window.clearTimeout(copiedTimerRef.current);
    }
    copiedTimerRef.current = window.setTimeout(() => {
      copiedTimerRef.current = null;
      setCopied(false);
    }, 1800);
  };

  const handlePaste = () => {
    const pasted = loadVoiceFxClipboard();
    if (!pasted) {
      setHasClipboard(false);
      return;
    }
    setConfirmApplyAll(false);
    onChange(pasted);
  };

  const handleConfirmApplyAll = () => {
    if (!onApplyToAll) return;
    setConfirmApplyAll(false);
    onApplyToAll(value);
  };

  const matchedCustomPreset = matchedCustomPresetId
    ? customPresets.find((p) => p.id === matchedCustomPresetId) ?? null
    : null;

  return (
    <div
      data-testid={`${testIdPrefix}-controls`}
      className={compact ? 'space-y-2' : 'space-y-2.5'}
    >
      {!hideHeader && (
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="text-xs font-semibold text-[#F2F3F5]">Voice FX</span>
            {trimmedPersona && (
              <span
                data-testid={`${testIdPrefix}-persona-label`}
                className="truncate text-[11px] font-medium text-[#949BA4]"
                title={`Mastering audio for ${trimmedPersona}`}
              >
                · {trimmedPersona}
              </span>
            )}
            {matchedCustomPreset ? (
              <span className="shrink-0 truncate max-w-[92px] rounded-full border border-[#5865F2]/35 bg-[#5865F2]/15 px-1.5 py-0.5 text-[10px] font-medium text-[#C5CCFF]">
                {matchedCustomPreset.name}
              </span>
            ) : (
              isCustomBadge && (
                <span className="shrink-0 rounded-full border border-[#5865F2]/35 bg-[#5865F2]/15 px-1.5 py-0.5 text-[10px] font-medium text-[#C5CCFF]">
                  Custom
                </span>
              )
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={handleToggleEnabled}
              aria-pressed={value.enabled}
              data-testid={`${testIdPrefix}-bypass-toggle`}
              title={
                value.enabled
                  ? 'Bypass FX (instant loudness-matched A/B comparison)'
                  : 'Enable FX (instant loudness-matched A/B comparison)'
              }
              className={`inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-[11px] font-semibold transition-colors whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] ${
                value.enabled
                  ? 'border-[#23A55A]/55 bg-[#182B20] text-[#7BF2A4] hover:bg-[#1E3528]'
                  : 'border-hairline bg-canvas text-[#949BA4] hover:bg-elevated-2 hover:text-[#DBDEE1]'
              }`}
            >
              <Power className="h-3 w-3" aria-hidden="true" />
              <span>{value.enabled ? 'On' : 'Bypass'}</span>
            </button>
          </div>
        </div>
      )}

      {/* 1-Click Built-In Presets */}
      <div
        role="group"
        aria-label="Voice FX presets"
        className="flex flex-wrap items-center gap-1"
      >
        {VOICE_FX_PRESET_LIST.map((preset) => {
          const isSelected = value.preset === preset.id && !matchedCustomPresetId;
          const isActive = isSelected && (preset.id === 'off' ? !value.enabled : value.enabled);
          return (
            <button
              key={preset.id}
              type="button"
              onClick={() => handlePresetClick(preset.id)}
              aria-pressed={isSelected}
              title={preset.description}
              data-testid={`${testIdPrefix}-preset-${preset.id}`}
              className={`h-6.5 rounded-md border px-1.5 text-[11px] font-medium transition-colors whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#5865F2] ${
                isActive
                  ? preset.id === 'off'
                    ? 'border-[#4E5058] bg-elevated-2 text-[#F2F3F5]'
                    : 'border-[#5865F2]/55 bg-[#5865F2]/22 text-[#E0E4FF]'
                  : isSelected
                    ? 'border-[#5865F2]/30 bg-[#5865F2]/10 text-[#9BA6FA]'
                    : 'border-hairline bg-canvas text-[#949BA4] hover:border-[#3A3D45] hover:bg-elevated-2 hover:text-[#DBDEE1]'
              }`}
            >
              {preset.shortLabel}
            </button>
          );
        })}
      </div>

      {/* Synced Custom User Presets */}
      {(onSaveCustomPreset || customPresets.length > 0) && (
        <div className="space-y-1.5">
          <div
            role="group"
            aria-label="Saved custom Voice FX presets"
            className="flex flex-wrap items-center gap-1"
          >
            {customPresets.map((preset) => {
              const isSelected = matchedCustomPresetId === preset.id;
              const isActive = isSelected && value.enabled;
              return (
                <div
                  key={preset.id}
                  className={`group inline-flex h-6.5 max-w-full items-center rounded-md border transition-colors ${
                    isActive
                      ? 'border-[#5865F2]/55 bg-[#5865F2]/22 text-[#E0E4FF]'
                      : isSelected
                        ? 'border-[#5865F2]/30 bg-[#5865F2]/10 text-[#9BA6FA]'
                        : 'border-hairline bg-canvas text-[#949BA4] hover:border-[#3A3D45] hover:bg-elevated-2 hover:text-[#DBDEE1]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => handleCustomPresetClick(preset)}
                    aria-pressed={isSelected}
                    title={`Apply saved preset "${preset.name}"`}
                    data-testid={`${testIdPrefix}-custom-preset-${preset.id}`}
                    className="h-full truncate max-w-[140px] pl-2 pr-1 text-[11px] font-medium focus-visible:outline-2 focus-visible:outline-offset-[-1px] focus-visible:outline-[#5865F2]"
                  >
                    {preset.name}
                  </button>
                  {onDeleteCustomPreset && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onDeleteCustomPreset(preset.id);
                      }}
                      aria-label={`Delete preset ${preset.name}`}
                      title={`Delete "${preset.name}"`}
                      data-testid={`${testIdPrefix}-delete-custom-preset-${preset.id}`}
                      className="flex h-full w-5 shrink-0 items-center justify-center rounded-r-md text-[#80848E] opacity-75 transition-opacity hover:bg-white/10 hover:text-[#F2797D] sm:opacity-60 sm:group-hover:opacity-100 sm:focus-visible:opacity-100"
                    >
                      <X className="h-2.5 w-2.5" aria-hidden="true" />
                    </button>
                  )}
                </div>
              );
            })}

            {onSaveCustomPreset && !saveOpen && (
              <button
                type="button"
                onClick={() => {
                  setConfirmApplyAll(false);
                  setSaveOpen(true);
                }}
                disabled={atPresetLimit}
                title={
                  atPresetLimit
                    ? `Limit reached (${MAX_VOICE_FX_CUSTOM_PRESETS} presets). Delete one or save over an existing name.`
                    : `Save current FX curve as a synced preset (${customPresets.length}/${MAX_VOICE_FX_CUSTOM_PRESETS})`
                }
                data-testid={`${testIdPrefix}-save-preset-open`}
                className="inline-flex h-6.5 items-center gap-1 rounded-md border border-dashed border-[#3A3D45] px-1.5 text-[10px] font-medium text-[#949BA4] transition-colors hover:border-[#5865F2]/55 hover:bg-[#5865F2]/10 hover:text-[#C5CCFF] disabled:pointer-events-none disabled:opacity-45 whitespace-nowrap"
              >
                <Plus className="h-2.5 w-2.5" aria-hidden="true" />
                <span>Save preset</span>
              </button>
            )}
          </div>

          {onSaveCustomPreset && saveOpen && (
            <form
              onSubmit={handleSavePresetSubmit}
              className="flex items-center gap-1.5"
              data-testid={`${testIdPrefix}-save-preset-form`}
            >
              <input
                ref={presetInputRef}
                type="text"
                value={draftPresetName}
                onChange={(e) => setDraftPresetName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.stopPropagation();
                    setSaveOpen(false);
                    setDraftPresetName('');
                  }
                }}
                maxLength={MAX_VOICE_FX_CUSTOM_PRESET_NAME_CHARS}
                placeholder="e.g. Maya HD 560S"
                aria-label="Custom preset name"
                data-testid={`${testIdPrefix}-save-preset-input`}
                className="h-7 min-w-0 flex-1 rounded-md border border-[#3A3D45] bg-canvas px-2 text-[11px] text-[#F2F3F5] placeholder:text-[#6D727C] focus:border-[#5865F2] focus:outline-none"
              />
              <button
                type="submit"
                disabled={!sanitizeVoiceFxCustomPresetName(draftPresetName)}
                data-testid={`${testIdPrefix}-save-preset-submit`}
                className="inline-flex h-7 shrink-0 items-center rounded-md border border-[#5865F2]/55 bg-[#5865F2]/25 px-2 text-[11px] font-semibold text-[#E0E4FF] transition-colors hover:bg-[#5865F2]/35 disabled:pointer-events-none disabled:opacity-40"
              >
                Save
              </button>
              <button
                type="button"
                onClick={() => {
                  setSaveOpen(false);
                  setDraftPresetName('');
                }}
                aria-label="Cancel saving preset"
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-hairline bg-canvas text-[#949BA4] hover:bg-elevated-2 hover:text-[#F2F3F5]"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </form>
          )}
        </div>
      )}

      {/* Core Studio Mastering Sliders */}
      <div className={compact ? 'space-y-1.5' : 'space-y-2'}>
        <div className="space-y-0.5">
          <div className="flex items-center justify-between text-[11px]">
            <label htmlFor={`${testIdPrefix}-warmth`} className="font-medium text-[#DBDEE1]">
              Warmth
            </label>
            <span className="font-mono tabular-nums text-[#949BA4]">
              {formatSignedDb(value.warmth)}
            </span>
          </div>
          <input
            id={`${testIdPrefix}-warmth`}
            type="range"
            min={VOICE_FX_WARMTH_MIN}
            max={VOICE_FX_WARMTH_MAX}
            step={VOICE_FX_WARMTH_STEP}
            value={value.warmth}
            onChange={(e) =>
              onChange(updateVoiceFxParams(value, { warmth: Number(e.target.value) }))
            }
            onDoubleClick={() => onChange(updateVoiceFxParams(value, { warmth: 0 }))}
            title="Double-click to reset to 0.0 dB"
            data-testid={`${testIdPrefix}-warmth-slider`}
            className="h-1.5 w-full cursor-pointer accent-[#5865F2]"
          />
        </div>

        <div className="space-y-0.5">
          <div className="flex items-center justify-between text-[11px]">
            <label htmlFor={`${testIdPrefix}-analog`} className="font-medium text-[#DBDEE1]">
              Analog Preamp
            </label>
            <span className="font-mono tabular-nums text-[#949BA4]">{value.analog}%</span>
          </div>
          <input
            id={`${testIdPrefix}-analog`}
            type="range"
            min={VOICE_FX_PERCENT_MIN}
            max={VOICE_FX_PERCENT_MAX}
            step={1}
            value={value.analog}
            onChange={(e) =>
              onChange(updateVoiceFxParams(value, { analog: Number(e.target.value) }))
            }
            onDoubleClick={() => onChange(updateVoiceFxParams(value, { analog: 0 }))}
            title="Double-click to reset to 0%"
            data-testid={`${testIdPrefix}-analog-slider`}
            className="h-1.5 w-full cursor-pointer accent-[#5865F2]"
          />
        </div>

        <div className="space-y-0.5">
          <div className="flex items-center justify-between text-[11px]">
            <label htmlFor={`${testIdPrefix}-deharsh`} className="font-medium text-[#DBDEE1]">
              Smooth / De-Harsh
            </label>
            <span className="font-mono tabular-nums text-[#949BA4]">{value.deHarsh}%</span>
          </div>
          <input
            id={`${testIdPrefix}-deharsh`}
            type="range"
            min={VOICE_FX_PERCENT_MIN}
            max={VOICE_FX_PERCENT_MAX}
            step={1}
            value={value.deHarsh}
            onChange={(e) =>
              onChange(updateVoiceFxParams(value, { deHarsh: Number(e.target.value) }))
            }
            onDoubleClick={() => onChange(updateVoiceFxParams(value, { deHarsh: 0 }))}
            title="Double-click to reset to 0%"
            data-testid={`${testIdPrefix}-deharsh-slider`}
            className="h-1.5 w-full cursor-pointer accent-[#5865F2]"
          />
        </div>

        <div className="space-y-0.5">
          <div className="flex items-center justify-between text-[11px]">
            <label htmlFor={`${testIdPrefix}-air`} className="font-medium text-[#DBDEE1]">
              Air / Tone
            </label>
            <span className="font-mono tabular-nums text-[#949BA4]">
              {formatSignedDb(value.air)}
            </span>
          </div>
          <input
            id={`${testIdPrefix}-air`}
            type="range"
            min={VOICE_FX_AIR_MIN}
            max={VOICE_FX_AIR_MAX}
            step={VOICE_FX_AIR_STEP}
            value={value.air}
            onChange={(e) =>
              onChange(updateVoiceFxParams(value, { air: Number(e.target.value) }))
            }
            onDoubleClick={() => onChange(updateVoiceFxParams(value, { air: 0 }))}
            title="Double-click to reset to 0.0 dB"
            data-testid={`${testIdPrefix}-air-slider`}
            className="h-1.5 w-full cursor-pointer accent-[#5865F2]"
          />
        </div>

        <div className="space-y-0.5">
          <div className="flex items-center justify-between text-[11px]">
            <label htmlFor={`${testIdPrefix}-presence`} className="font-medium text-[#DBDEE1]">
              Compression
            </label>
            <span className="font-mono tabular-nums text-[#949BA4]">{value.presence}%</span>
          </div>
          <input
            id={`${testIdPrefix}-presence`}
            type="range"
            min={VOICE_FX_PERCENT_MIN}
            max={VOICE_FX_PERCENT_MAX}
            step={1}
            value={value.presence}
            onChange={(e) =>
              onChange(updateVoiceFxParams(value, { presence: Number(e.target.value) }))
            }
            onDoubleClick={() => onChange(updateVoiceFxParams(value, { presence: 0 }))}
            title="Double-click to reset to 0%"
            data-testid={`${testIdPrefix}-presence-slider`}
            className="h-1.5 w-full cursor-pointer accent-[#5865F2]"
          />
        </div>

        <div className="space-y-0.5">
          <div className="flex items-center justify-between text-[11px]">
            <label htmlFor={`${testIdPrefix}-room`} className="font-medium text-[#DBDEE1]">
              Room Air
            </label>
            <span className="font-mono tabular-nums text-[#949BA4]">{value.room}%</span>
          </div>
          <input
            id={`${testIdPrefix}-room`}
            type="range"
            min={VOICE_FX_PERCENT_MIN}
            max={VOICE_FX_PERCENT_MAX}
            step={1}
            value={value.room}
            onChange={(e) =>
              onChange(updateVoiceFxParams(value, { room: Number(e.target.value) }))
            }
            onDoubleClick={() => onChange(updateVoiceFxParams(value, { room: 0 }))}
            title="Double-click to reset to 0%"
            data-testid={`${testIdPrefix}-room-slider`}
            className="h-1.5 w-full cursor-pointer accent-[#5865F2]"
          />
        </div>
      </div>

      {/* Mic Character & Reset Row */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
        <div
          role="group"
          aria-label="Mic character"
          className="inline-flex h-7 items-center rounded-md border border-hairline bg-canvas p-0.5"
        >
          {VOICE_FX_MIC_CHARACTERS.map((char) => {
            const selected = value.micCharacter === char.id;
            return (
              <button
                key={char.id}
                type="button"
                onClick={() => handleMicCharacter(char.id)}
                aria-pressed={selected}
                title={char.title}
                data-testid={`${testIdPrefix}-mic-${char.id}`}
                className={`h-full rounded px-2 text-[11px] font-medium transition-colors whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#5865F2] ${
                  selected
                    ? 'bg-elevated-2 text-[#F2F3F5] shadow-xs'
                    : 'text-[#80848E] hover:text-[#DBDEE1]'
                }`}
              >
                {char.label}
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={handleReset}
          data-testid={`${testIdPrefix}-reset`}
          title="Reset Voice FX to Natural (Off)"
          className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-[11px] font-medium text-[#949BA4] transition-colors hover:bg-elevated-2 hover:text-[#F2F3F5] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#5865F2]"
        >
          <RotateCcw className="h-3 w-3" aria-hidden="true" />
          <span>Reset</span>
        </button>
      </div>

      {/* Copy / Paste / Apply to All Workflow Row */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 border-t border-hairline pt-2">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={handleCopy}
            data-testid={`${testIdPrefix}-copy`}
            title="Copy current Voice FX curve"
            className="inline-flex h-6.5 items-center gap-1 rounded-md border border-hairline bg-canvas px-2 text-[10.5px] font-medium text-[#949BA4] transition-colors hover:border-[#3A3D45] hover:bg-elevated-2 hover:text-[#F2F3F5]"
          >
            {copied ? (
              <>
                <Check className="h-3 w-3 text-[#7BF2A4]" aria-hidden="true" />
                <span className="text-[#7BF2A4]">Copied</span>
              </>
            ) : (
              <>
                <Copy className="h-3 w-3" aria-hidden="true" />
                <span>Copy</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={handlePaste}
            disabled={!hasClipboard}
            data-testid={`${testIdPrefix}-paste`}
            title={hasClipboard ? 'Paste copied Voice FX curve' : 'Copy a Voice FX curve first'}
            className="inline-flex h-6.5 items-center gap-1 rounded-md border border-hairline bg-canvas px-2 text-[10.5px] font-medium text-[#949BA4] transition-colors hover:border-[#3A3D45] hover:bg-elevated-2 hover:text-[#F2F3F5] disabled:pointer-events-none disabled:opacity-40"
          >
            <ClipboardPaste className="h-3 w-3" aria-hidden="true" />
            <span>Paste</span>
          </button>
        </div>

        {canApplyToAll && !confirmApplyAll && (
          <button
            type="button"
            onClick={() => {
              setSaveOpen(false);
              setConfirmApplyAll(true);
            }}
            data-testid={`${testIdPrefix}-apply-all`}
            title={`Apply current Voice FX to all ${personaCount} personas`}
            className="inline-flex h-6.5 items-center gap-1 rounded-md border border-hairline bg-canvas px-2 text-[10.5px] font-medium text-[#949BA4] transition-colors hover:border-[#5865F2]/45 hover:bg-[#5865F2]/12 hover:text-[#C5CCFF] whitespace-nowrap"
          >
            <Users className="h-3 w-3" aria-hidden="true" />
            <span>Apply to all</span>
          </button>
        )}

        {canApplyToAll && confirmApplyAll && (
          <div
            className="flex flex-wrap items-center gap-1"
            data-testid={`${testIdPrefix}-apply-all-confirm-row`}
          >
            <span className="text-[10.5px] font-medium text-[#DBDEE1]">
              Apply to all {personaCount}?
            </span>
            <button
              type="button"
              onClick={handleConfirmApplyAll}
              data-testid={`${testIdPrefix}-apply-all-confirm`}
              className="inline-flex h-6 items-center rounded-md border border-[#5865F2]/55 bg-[#5865F2]/25 px-2 text-[10.5px] font-semibold text-[#E0E4FF] hover:bg-[#5865F2]/35"
            >
              Confirm
            </button>
            <button
              type="button"
              onClick={() => setConfirmApplyAll(false)}
              data-testid={`${testIdPrefix}-apply-all-cancel`}
              className="inline-flex h-6 items-center rounded-md border border-hairline bg-canvas px-1.5 text-[10.5px] font-medium text-[#949BA4] hover:bg-elevated-2 hover:text-[#F2F3F5]"
            >
              Cancel
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
