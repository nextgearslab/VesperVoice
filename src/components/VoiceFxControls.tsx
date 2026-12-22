import React from 'react';
import { Power, RotateCcw } from 'lucide-react';
import {
  applyVoiceFxPreset,
  DEFAULT_VOICE_FX,
  updateVoiceFxParams,
  VOICE_FX_MIC_CHARACTERS,
  VOICE_FX_PERCENT_MAX,
  VOICE_FX_PERCENT_MIN,
  VOICE_FX_PRESET_LIST,
  VOICE_FX_WARMTH_MAX,
  VOICE_FX_WARMTH_MIN,
  VOICE_FX_WARMTH_STEP,
} from '../utils/voiceFx';
import type { VoiceFxConfig, VoiceFxMicCharacter } from '../utils/voiceFx';

interface VoiceFxControlsProps {
  value: VoiceFxConfig;
  onChange: (next: VoiceFxConfig) => void;
  /** Optional subtle active-call persona label displayed in the header (e.g., "Maya"). */
  personaName?: string;
  /** Compact spacing variant for the mid-call popover. */
  compact?: boolean;
  /** Hide the inner header when the parent (e.g. PersonaModal collapsible) already renders one. */
  hideHeader?: boolean;
  testIdPrefix?: string;
}

function formatWarmthDb(db: number): string {
  if (Math.abs(db) <= 0.05) return '0.0 dB';
  return `${db > 0 ? '+' : ''}${db.toFixed(1)} dB`;
}

export function VoiceFxControls({
  value,
  onChange,
  personaName,
  compact = false,
  hideHeader = false,
  testIdPrefix = 'voice-fx',
}: VoiceFxControlsProps) {
  const isCustom = value.preset === 'custom';
  const trimmedPersona = personaName?.trim() || '';

  const handleToggleEnabled = () => {
    onChange(updateVoiceFxParams(value, { enabled: !value.enabled }));
  };

  const handlePresetClick = (presetId: (typeof VOICE_FX_PRESET_LIST)[number]['id']) => {
    onChange(applyVoiceFxPreset(presetId));
  };

  const handleMicCharacter = (micCharacter: VoiceFxMicCharacter) => {
    onChange(updateVoiceFxParams(value, { micCharacter }));
  };

  const handleReset = () => {
    onChange({ ...DEFAULT_VOICE_FX });
  };

  return (
    <div
      data-testid={`${testIdPrefix}-controls`}
      className={compact ? 'space-y-2.5' : 'space-y-3'}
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
            {isCustom && (
              <span className="shrink-0 rounded-full border border-[#5865F2]/35 bg-[#5865F2]/15 px-1.5 py-0.5 text-[10px] font-medium text-[#C5CCFF]">
                Custom
              </span>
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

      {/* 1-Click Presets */}
      <div
        role="group"
        aria-label="Voice FX presets"
        className="flex flex-wrap items-center gap-1"
      >
        {VOICE_FX_PRESET_LIST.map((preset) => {
          const isSelected = value.preset === preset.id;
          const isActive = isSelected && (preset.id === 'off' ? !value.enabled : value.enabled);
          return (
            <button
              key={preset.id}
              type="button"
              onClick={() => handlePresetClick(preset.id)}
              aria-pressed={isSelected}
              title={preset.description}
              data-testid={`${testIdPrefix}-preset-${preset.id}`}
              className={`h-7 rounded-md border px-2 text-[11px] font-medium transition-colors whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#5865F2] ${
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

      {/* Core Musical Sliders */}
      <div className="space-y-2">
        <div className="space-y-1">
          <div className="flex items-center justify-between text-[11px]">
            <label htmlFor={`${testIdPrefix}-warmth`} className="font-medium text-[#DBDEE1]">
              Warmth
            </label>
            <span className="font-mono tabular-nums text-[#949BA4]">
              {formatWarmthDb(value.warmth)}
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
            data-testid={`${testIdPrefix}-warmth-slider`}
            className="h-1.5 w-full cursor-pointer accent-[#5865F2]"
          />
        </div>

        <div className="space-y-1">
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
            data-testid={`${testIdPrefix}-deharsh-slider`}
            className="h-1.5 w-full cursor-pointer accent-[#5865F2]"
          />
        </div>

        <div className="space-y-1">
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
            data-testid={`${testIdPrefix}-presence-slider`}
            className="h-1.5 w-full cursor-pointer accent-[#5865F2]"
          />
        </div>

        <div className="space-y-1">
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
    </div>
  );
}
