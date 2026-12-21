import {
  Download,
  Eye,
  EyeOff,
  FileDown,
  Headphones,
  Mic,
  Pencil,
  RefreshCw,
  Snowflake,
  Square,
  Upload,
  Volume2,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AudioCheckEngine } from '../audio/audioCheckEngine';
import { LIVE_MODEL_OPTIONS } from '../constants/defaultPrompt';
import type { LiveModelId } from '../constants/defaultPrompt';
import { normalizeAudioInputDevices } from '../utils/audioDevices';
import type { AudioInputOption } from '../utils/audioDevices';
import {
  buildBackupFilename,
  buildFullBackupPayload,
  buildSingleChatBackupPayload,
  downloadBackupJson,
  mergeImportedPersonas,
  parseAndValidateBackupJson,
} from '../utils/backupTransfer';
import type { MergeImportResult } from '../utils/backupTransfer';
import type { Persona, PersonaStoreState } from '../utils/personaStorage';
import { PersonaAvatar } from './PersonaAvatar';

interface SettingsDrawerProps {
  isOpen: boolean;
  customApiKey: string;
  liveModel: LiveModelId;
  micDeviceId: string;
  googleSearchEnabled: boolean;
  pushToTalkEnabled: boolean;
  callChimesEnabled: boolean;
  alwaysShowTelemetry: boolean;
  snowfallEnabled: boolean;
  muteKeepaliveEnabled: boolean;
  personaStore: PersonaStoreState;
  activePersona: Persona;
  isCallActive: boolean;
  authEnabled?: boolean;
  hasSavedServerApiKey?: boolean;
  savedApiKeyPreview?: string | null;
  buildStamp?: { buildSha: string; buildTime: string; dbConnected?: boolean };
  onClearSavedServerApiKey?: () => void;
  onEditActivePersona: () => void;
  onClose: () => void;
  onChangeLiveModel: (model: LiveModelId) => void;
  onChangeMicDeviceId: (deviceId: string) => void;
  onChangeCallPreferences: (patch: {
    googleSearchEnabled?: boolean;
    pushToTalkEnabled?: boolean;
    callChimesEnabled?: boolean;
    alwaysShowTelemetry?: boolean;
    snowfallEnabled?: boolean;
    muteKeepaliveEnabled?: boolean;
  }) => void;
  onImportBackup: (result: MergeImportResult) => void;
  onNotifyToast: (message: string) => void;
  onSave: (payload: {
    customApiKey: string;
    liveModel: LiveModelId;
    micDeviceId: string;
  }) => void;
}

export function SettingsDrawer({
  isOpen,
  customApiKey,
  liveModel,
  micDeviceId,
  googleSearchEnabled,
  pushToTalkEnabled,
  callChimesEnabled,
  alwaysShowTelemetry,
  snowfallEnabled,
  muteKeepaliveEnabled,
  personaStore,
  activePersona,
  isCallActive,
  authEnabled = false,
  hasSavedServerApiKey = false,
  savedApiKeyPreview = null,
  buildStamp,
  onClearSavedServerApiKey,
  onEditActivePersona,
  onClose,
  onChangeLiveModel,
  onChangeMicDeviceId,
  onChangeCallPreferences,
  onImportBackup,
  onNotifyToast,
  onSave,
}: SettingsDrawerProps) {
  const [draftApiKey, setDraftApiKey] = useState(customApiKey);
  const [draftLiveModel, setDraftLiveModel] = useState<LiveModelId>(liveModel);
  const [draftMicDeviceId, setDraftMicDeviceId] = useState(micDeviceId);
  const [showApiKey, setShowApiKey] = useState(false);

  // Audio Check state
  const [audioDevices, setAudioDevices] = useState<AudioInputOption[]>([]);
  const [isTestingMic, setIsTestingMic] = useState(false);
  const [hearMyself, setHearMyself] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [isPlayingTone, setIsPlayingTone] = useState(false);
  const [audioCheckError, setAudioCheckError] = useState<string | null>(null);

  // Backup & Transfer state
  const [importError, setImportError] = useState<string | null>(null);

  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const backdropMouseDownRef = useRef(false);
  const importFileInputRef = useRef<HTMLInputElement | null>(null);
  const audioCheckRef = useRef<AudioCheckEngine | null>(null);
  const hearMyselfRef = useRef(hearMyself);
  hearMyselfRef.current = hearMyself;

  const getAudioCheckEngine = useCallback(() => {
    if (!audioCheckRef.current) {
      audioCheckRef.current = new AudioCheckEngine();
    }
    return audioCheckRef.current;
  }, []);

  const stopAudioCheck = useCallback(() => {
    audioCheckRef.current?.stopAll();
    setIsTestingMic(false);
    setMicLevel(0);
    setIsPlayingTone(false);
  }, []);

  const refreshDevices = useCallback(async () => {
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) {
      setAudioDevices([]);
      return;
    }
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      setAudioDevices(normalizeAudioInputDevices(list));
    } catch {
      // Ignore transient enumeration errors
    }
  }, []);

  useEffect(() => {
    if (isOpen) {
      setDraftApiKey(customApiKey);
      setDraftLiveModel(liveModel);
      setDraftMicDeviceId(micDeviceId);
      setShowApiKey(false);
      setAudioCheckError(null);
      setImportError(null);
      void refreshDevices();
      window.setTimeout(() => {
        closeButtonRef.current?.focus();
      }, 20);
    } else {
      // Automatically stop mic test / loopback / speaker tone when Settings closes
      stopAudioCheck();
    }
  }, [isOpen, customApiKey, liveModel, micDeviceId, refreshDevices, stopAudioCheck]);

  // Automatically stop Audio Check whenever a voice call starts
  useEffect(() => {
    if (isCallActive) {
      stopAudioCheck();
    }
  }, [isCallActive, stopAudioCheck]);

  // Live updates when microphones are plugged in or unplugged while Settings is open
  useEffect(() => {
    if (!isOpen || !navigator.mediaDevices?.addEventListener) return;
    const handleDeviceChange = () => {
      void refreshDevices();
    };
    navigator.mediaDevices.addEventListener('devicechange', handleDeviceChange);
    return () => {
      navigator.mediaDevices.removeEventListener('devicechange', handleDeviceChange);
    };
  }, [isOpen, refreshDevices]);

  // Guarantee cleanup on unmount
  useEffect(() => {
    return () => {
      audioCheckRef.current?.stopAll();
    };
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        stopAudioCheck();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose, stopAudioCheck]);

  if (!isOpen) return null;

  const hasCustomKey = draftApiKey.trim().length > 0;

  const startMicTestForDevice = async (targetDeviceId: string, loopback: boolean) => {
    setAudioCheckError(null);
    try {
      const engine = getAudioCheckEngine();
      await engine.startMicTest({
        deviceId: targetDeviceId,
        loopback,
        onLevel: (level) => {
          setMicLevel(level);
        },
      });
      setIsTestingMic(true);
      // Permission is now granted; re-enumerate so hardware device labels appear
      void refreshDevices();
    } catch (err) {
      setIsTestingMic(false);
      setMicLevel(0);
      setAudioCheckError(err instanceof Error ? err.message : 'Could not access microphone.');
    }
  };

  const handleToggleMicTest = () => {
    if (isTestingMic) {
      audioCheckRef.current?.stopMicTest();
      setIsTestingMic(false);
      setMicLevel(0);
      return;
    }
    void startMicTestForDevice(draftMicDeviceId, hearMyselfRef.current);
  };

  const handleToggleHearMyself = () => {
    setHearMyself((prev) => {
      const next = !prev;
      if (isTestingMic) {
        audioCheckRef.current?.setLoopback(next);
      }
      return next;
    });
  };

  const handleSelectMicDevice = (nextDeviceId: string) => {
    setDraftMicDeviceId(nextDeviceId);
    onChangeMicDeviceId(nextDeviceId);
    if (isTestingMic) {
      void startMicTestForDevice(nextDeviceId, hearMyselfRef.current);
    }
  };

  const handlePlaySpeakerTone = () => {
    setAudioCheckError(null);
    const engine = getAudioCheckEngine();
    if (isPlayingTone) {
      engine.stopSpeakerTestTone();
      setIsPlayingTone(false);
      return;
    }
    setIsPlayingTone(true);
    void engine
      .playSpeakerTestTone(() => {
        setIsPlayingTone(false);
      })
      .catch(() => {
        setIsPlayingTone(false);
        setAudioCheckError('Could not play speaker test tone.');
      });
  };

  const handleCloseDrawer = () => {
    stopAudioCheck();
    onClose();
  };

  const handleSelectLiveModel = (nextModel: LiveModelId) => {
    setDraftLiveModel(nextModel);
    onChangeLiveModel(nextModel);
  };

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    stopAudioCheck();
    onSave({
      customApiKey: draftApiKey.trim(),
      liveModel: draftLiveModel,
      micDeviceId: draftMicDeviceId,
    });
    onClose();
  };

  const handleExportAll = () => {
    setImportError(null);
    const payload = buildFullBackupPayload(personaStore);
    const filename = buildBackupFilename('full');
    downloadBackupJson(filename, payload);
    const count = payload.personas.length;
    onNotifyToast(
      `Exported ${count} ${count === 1 ? 'persona' : 'personas'} (API key excluded).`
    );
  };

  const handleExportCurrentChat = () => {
    setImportError(null);
    const payload = buildSingleChatBackupPayload(activePersona);
    const filename = buildBackupFilename('single', activePersona.name);
    downloadBackupJson(filename, payload);
    onNotifyToast(`Exported ${activePersona.name}'s chat & persona (API key excluded).`);
  };

  const handleImportFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    // Reset input value so the same file can be re-selected later if needed
    event.target.value = '';
    if (!file) return;

    setImportError(null);
    try {
      const rawText = await file.text();
      const parsed = parseAndValidateBackupJson(rawText);
      if (!parsed.ok) {
        setImportError(parsed.error);
        return;
      }
      const merged = mergeImportedPersonas(personaStore, parsed);
      onImportBackup(merged);
    } catch {
      setImportError('Could not read the selected file.');
    }
  };

  // Show a saved device entry even if currently unplugged so selection never silently jumps
  const selectedDeviceMissing =
    draftMicDeviceId.length > 0 &&
    !audioDevices.some((device) => device.deviceId === draftMicDeviceId);

  const meterPercent = Math.min(100, Math.round(micLevel * 100));
  const meterFillColor =
    meterPercent > 82 ? 'bg-[#DA373C]' : meterPercent > 58 ? 'bg-[#F0B232]' : 'bg-[#23A55A]';

  const effectiveBuildSha =
    buildStamp?.buildSha || (typeof __VESPER_BUILD_SHA__ !== 'undefined' ? __VESPER_BUILD_SHA__ : 'dev');
  const effectiveBuildTime =
    buildStamp?.buildTime || (typeof __VESPER_BUILD_TIME__ !== 'undefined' ? __VESPER_BUILD_TIME__ : '');
  const formattedBuildTime = (() => {
    const ms = Date.parse(effectiveBuildTime);
    if (!Number.isFinite(ms)) return effectiveBuildTime || 'local';
    return new Intl.DateTimeFormat(undefined, {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    }).format(new Date(ms));
  })();

  return (
    <div
      data-testid="settings-drawer-backdrop"
      className="fixed inset-0 z-50 flex justify-end bg-black/65 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        backdropMouseDownRef.current = e.target === e.currentTarget;
      }}
      onMouseUp={(e) => {
        const shouldClose = backdropMouseDownRef.current && e.target === e.currentTarget;
        backdropMouseDownRef.current = false;
        if (shouldClose) {
          handleCloseDrawer();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-drawer-title"
        className="flex h-full w-full max-w-lg flex-col border-l border-hairline bg-elevated text-[#F2F3F5] shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-hairline px-6 py-4">
          <div>
            <h2 id="settings-drawer-title" className="text-base font-semibold text-[#F2F3F5]">
              Call Settings
            </h2>
            <p className="mt-0.5 text-xs text-[#949BA4]">
              {authEnabled
                ? 'Synced to your account · Mic device stays on this browser'
                : 'Saved locally in your browser'}
            </p>
          </div>

          <button
            ref={closeButtonRef}
            type="button"
            onClick={handleCloseDrawer}
            aria-label="Close settings"
            className="flex h-9 w-9 items-center justify-center rounded-lg text-[#949BA4] transition-colors hover:bg-elevated-2 hover:text-[#F2F3F5] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2]"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-6 py-5">
            {/* Custom API Key */}
            <div className="space-y-2">
              <div className="flex items-baseline justify-between gap-2">
                <label
                  htmlFor="custom-api-key"
                  className="text-sm font-medium text-[#F2F3F5]"
                >
                  Custom Gemini API Key
                </label>
                <span className="text-xs text-[#949BA4]">
                  {hasCustomKey
                    ? 'Custom key active'
                    : hasSavedServerApiKey
                      ? `Account key saved${savedApiKeyPreview ? ` (${savedApiKeyPreview})` : ''}`
                      : 'Using default key'}
                </span>
              </div>

              <div className="relative flex items-center">
                <input
                  id="custom-api-key"
                  type={showApiKey ? 'text' : 'password'}
                  value={draftApiKey}
                  onChange={(e) => setDraftApiKey(e.target.value)}
                  placeholder={
                    hasSavedServerApiKey
                      ? 'Saved encrypted in account (paste new key to replace)'
                      : 'AIza... (leave blank to use default key)'
                  }
                  autoComplete="off"
                  spellCheck={false}
                  className="w-full rounded-lg border border-hairline bg-canvas py-2.5 pr-20 pl-3.5 font-mono text-sm text-[#F2F3F5] placeholder-[#6D717A] transition-colors focus:border-[#5865F2] focus:outline-none"
                />
                <div className="absolute right-2 flex items-center gap-1">
                  {draftApiKey.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setDraftApiKey('')}
                      aria-label="Clear API key"
                      className="rounded px-1.5 py-1 text-xs text-[#949BA4] hover:bg-elevated-2 hover:text-[#F2F3F5]"
                    >
                      Clear
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setShowApiKey((prev) => !prev)}
                    aria-label={showApiKey ? 'Hide API key' : 'Show API key'}
                    className="flex h-7 w-7 items-center justify-center rounded text-[#949BA4] hover:bg-elevated-2 hover:text-[#F2F3F5]"
                  >
                    {showApiKey ? (
                      <EyeOff className="h-4 w-4" aria-hidden="true" />
                    ) : (
                      <Eye className="h-4 w-4" aria-hidden="true" />
                    )}
                  </button>
                </div>
              </div>

              {hasSavedServerApiKey && onClearSavedServerApiKey && (
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="text-[#57F287]">
                    Encrypted at rest (AES-256-GCM) · never exposed in backups
                  </span>
                  <button
                    type="button"
                    onClick={onClearSavedServerApiKey}
                    className="shrink-0 font-medium text-[#F2797D] underline underline-offset-2 hover:text-[#F8D0D2]"
                  >
                    Remove saved key
                  </button>
                </div>
              )}

              <p className="text-xs leading-relaxed text-[#80848E]">
                If filled in, this key is always used instead of any default environment key—so you
                can plug in your own Free Tier Gemini API key.
                {isCallActive ? ' API key changes apply on your next call.' : ''}
              </p>
            </div>

            {/* Compact Live Model Selector */}
            <div className="space-y-1.5">
              <div className="flex items-baseline justify-between gap-2">
                <label
                  htmlFor="settings-live-model"
                  className="text-sm font-medium text-[#F2F3F5]"
                >
                  Live Model
                </label>
                <span className="text-xs text-[#949BA4]">
                  {LIVE_MODEL_OPTIONS.find((opt) => opt.id === draftLiveModel)?.shortTag ??
                    'GA Default'}
                </span>
              </div>
              <select
                id="settings-live-model"
                data-testid="settings-live-model"
                value={draftLiveModel}
                onChange={(e) => handleSelectLiveModel(e.target.value as LiveModelId)}
                className="w-full rounded-lg border border-hairline bg-canvas px-3 py-2 text-sm text-[#F2F3F5] transition-colors focus:border-[#5865F2] focus:outline-none"
              >
                {LIVE_MODEL_OPTIONS.map((option) => (
                  <option
                    key={option.id}
                    value={option.id}
                    className="bg-elevated text-[#F2F3F5]"
                  >
                    {option.label} — {option.id === 'gemini-live-1' ? 'Default (GA)' : 'Legacy fallback'}
                  </option>
                ))}
              </select>
              <p className="text-xs leading-relaxed text-[#80848E]">
                {LIVE_MODEL_OPTIONS.find((opt) => opt.id === draftLiveModel)?.description ??
                  'Default — GA, warmer voice & long-session stability'}
                {isCallActive ? ' · Applies on next call or reconnect.' : ''}
              </p>
            </div>

            {/* Compact Call Preferences Toggles */}
            <section
              aria-label="Call Preferences"
              className="divide-y divide-white/[0.06] rounded-xl border border-hairline bg-sidebar px-4 py-1"
            >
              <div className="flex items-center justify-between gap-3 py-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-sm font-medium text-[#F2F3F5]">
                      Google Search Grounding
                    </span>
                    <span
                      data-testid="search-paid-only-label"
                      className="rounded border border-[#F0B232]/35 bg-[#F0B232]/10 px-1.5 py-0.5 text-[10px] font-medium text-[#F0B232] whitespace-nowrap"
                    >
                      Paid API key only
                    </span>
                  </div>
                  <p className="text-xs text-[#80848E]">
                    Look up live news, prices, scores, or facts mid-call (off by default)
                    {isCallActive ? ' — applies on next call or reconnect' : ''}
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={googleSearchEnabled}
                  aria-label="Toggle Google Search Grounding"
                  onClick={() =>
                    onChangeCallPreferences({ googleSearchEnabled: !googleSearchEnabled })
                  }
                  className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] ${
                    googleSearchEnabled ? 'bg-[#23A55A]' : 'bg-elevated-2'
                  }`}
                >
                  <span
                    className={`inline-block h-4 w-4 rounded-full bg-white transition-transform ${
                      googleSearchEnabled ? 'translate-x-6' : 'translate-x-1'
                    }`}
                  />
                </button>
              </div>

              <div className="flex items-center justify-between gap-3 py-3">
                <div className="min-w-0">
                  <div className="text-sm font-medium text-[#F2F3F5]">Push-to-Talk (Hold Space)</div>
                  <p className="text-xs text-[#80848E]">
                    Keep mic muted until you hold Space; release flushes turn
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={pushToTalkEnabled}
                  aria-label="Toggle Push-to-Talk Mode"
                  onClick={() =>
                    onChangeCallPreferences({ pushToTalkEnabled: !pushToTalkEnabled })
                  }
                  className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] ${
                    pushToTalkEnabled ? 'bg-[#5865F2]' : 'bg-elevated-2'
                  }`}
                >
                  <span
                    className={`inline-block h-4 w-4 rounded-full bg-white transition-transform ${
                      pushToTalkEnabled ? 'translate-x-6' : 'translate-x-1'
                    }`}
                  />
                </button>
              </div>

              <div className="flex items-center justify-between gap-3 py-3">
                <div className="min-w-0">
                  <div className="text-sm font-medium text-[#F2F3F5]">Subtle Call Chimes</div>
                  <p className="text-xs text-[#80848E]">
                    Soft Web Audio tones for Join, End Call, and Mute
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={callChimesEnabled}
                  aria-label="Toggle Subtle Call Chimes"
                  onClick={() =>
                    onChangeCallPreferences({ callChimesEnabled: !callChimesEnabled })
                  }
                  className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] ${
                    callChimesEnabled ? 'bg-[#23A55A]' : 'bg-elevated-2'
                  }`}
                >
                  <span
                    className={`inline-block h-4 w-4 rounded-full bg-white transition-transform ${
                      callChimesEnabled ? 'translate-x-6' : 'translate-x-1'
                    }`}
                  />
                </button>
              </div>

              <div className="flex items-center justify-between gap-3 py-3">
                <div className="min-w-0">
                  <div className="text-sm font-medium text-[#F2F3F5]">
                    Always show Pro Telemetry
                  </div>
                  <p className="text-xs text-[#80848E]">
                    Keep full context tokens, packet age, and engine badges expanded during calls
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={alwaysShowTelemetry}
                  aria-label="Toggle Always show Pro Telemetry"
                  data-testid="toggle-always-telemetry"
                  onClick={() =>
                    onChangeCallPreferences({ alwaysShowTelemetry: !alwaysShowTelemetry })
                  }
                  className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] ${
                    alwaysShowTelemetry ? 'bg-[#5865F2]' : 'bg-elevated-2'
                  }`}
                >
                  <span
                    className={`inline-block h-4 w-4 rounded-full bg-white transition-transform ${
                      alwaysShowTelemetry ? 'translate-x-6' : 'translate-x-1'
                    }`}
                  />
                </button>
              </div>

              <div className="flex items-center justify-between gap-3 py-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 text-sm font-medium text-[#F2F3F5]">
                    <Snowflake className="h-3.5 w-3.5 shrink-0 text-[#93C5FD]" aria-hidden="true" />
                    <span>Snowfall Effect</span>
                  </div>
                  <p className="text-xs text-[#80848E]">
                    Gentle winter snowfall and subtle frost accent across the stage (local device)
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={snowfallEnabled}
                  aria-label="Toggle Snowfall Effect"
                  data-testid="toggle-snowfall-effect"
                  onClick={() => onChangeCallPreferences({ snowfallEnabled: !snowfallEnabled })}
                  className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] ${
                    snowfallEnabled ? 'bg-[#5865F2]' : 'bg-elevated-2'
                  }`}
                >
                  <span
                    className={`inline-block h-4 w-4 rounded-full bg-white transition-transform ${
                      snowfallEnabled ? 'translate-x-6' : 'translate-x-1'
                    }`}
                  />
                </button>
              </div>

              <div className="flex items-center justify-between gap-3 py-3">
                <div className="min-w-0">
                  <div className="text-sm font-medium text-[#F2F3F5]">
                    Keep call alive while muted
                  </div>
                  <p className="text-xs text-[#80848E]">
                    Sends a tiny silent pulse every 20s while muted on Live 1 (stops after 60m idle)
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={muteKeepaliveEnabled}
                  aria-label="Toggle Keep call alive while muted"
                  data-testid="toggle-mute-keepalive"
                  onClick={() =>
                    onChangeCallPreferences({ muteKeepaliveEnabled: !muteKeepaliveEnabled })
                  }
                  className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] ${
                    muteKeepaliveEnabled ? 'bg-[#23A55A]' : 'bg-elevated-2'
                  }`}
                >
                  <span
                    className={`inline-block h-4 w-4 rounded-full bg-white transition-transform ${
                      muteKeepaliveEnabled ? 'translate-x-6' : 'translate-x-1'
                    }`}
                  />
                </button>
              </div>
            </section>

            {/* Compact Audio Check Section */}
            <section
              aria-label="Audio Check"
              className="space-y-3 rounded-xl border border-hairline bg-sidebar p-4"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-medium text-[#F2F3F5]">Audio Check</span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={handlePlaySpeakerTone}
                    aria-label="Play 1-second speaker test tone"
                    className={`inline-flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-[#5865F2] whitespace-nowrap shrink-0 ${
                      isPlayingTone
                        ? 'border-[#5865F2]/60 bg-[#5865F2]/20 text-[#C7CCFF]'
                        : 'border-hairline bg-elevated text-[#DBDEE1] hover:bg-elevated-2 hover:text-white'
                    }`}
                  >
                    <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{isPlayingTone ? 'Playing…' : 'Test Speaker'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void refreshDevices()}
                    aria-label="Refresh microphones"
                    title="Refresh microphones"
                    className="flex h-7 w-7 items-center justify-center rounded-md border border-hairline bg-elevated text-[#949BA4] transition-colors hover:bg-elevated-2 hover:text-white focus-visible:outline-2 focus-visible:outline-[#5865F2]"
                  >
                    <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="settings-mic-device"
                  className="block text-xs font-medium text-[#949BA4]"
                >
                  Microphone
                </label>
                <select
                  id="settings-mic-device"
                  value={draftMicDeviceId}
                  onChange={(e) => handleSelectMicDevice(e.target.value)}
                  className="w-full rounded-lg border border-hairline bg-canvas px-3 py-2 text-sm text-[#F2F3F5] transition-colors focus:border-[#5865F2] focus:outline-none"
                >
                  <option value="" className="bg-elevated text-[#F2F3F5]">
                    System Default
                  </option>
                  {selectedDeviceMissing && (
                    <option value={draftMicDeviceId} className="bg-elevated text-[#F2F3F5]">
                      Saved Microphone (currently unplugged)
                    </option>
                  )}
                  {audioDevices.map((device) => (
                    <option
                      key={device.deviceId}
                      value={device.deviceId}
                      className="bg-elevated text-[#F2F3F5]"
                    >
                      {device.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                <button
                  type="button"
                  onClick={handleToggleMicTest}
                  disabled={isCallActive}
                  aria-pressed={isTestingMic}
                  className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-[#5865F2] whitespace-nowrap shrink-0 ${
                    isTestingMic
                      ? 'border-[#DA373C]/60 bg-[#2E1A1C] text-[#F8D0D2] hover:bg-[#3A2023]'
                      : 'border-hairline bg-elevated text-[#F2F3F5] hover:bg-elevated-2'
                  }`}
                >
                  {isTestingMic ? (
                    <>
                      <Square className="h-3 w-3 fill-current" aria-hidden="true" />
                      <span>Stop Mic Test</span>
                    </>
                  ) : (
                    <>
                      <Mic className="h-3.5 w-3.5 text-[#949BA4]" aria-hidden="true" />
                      <span>Live Mic Test</span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={handleToggleHearMyself}
                  disabled={isCallActive}
                  aria-pressed={hearMyself}
                  className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-[#5865F2] whitespace-nowrap shrink-0 ${
                    hearMyself
                      ? 'border-[#5865F2]/70 bg-[#5865F2]/20 text-[#D8DCFF]'
                      : 'border-hairline bg-elevated text-[#B5BAC1] hover:bg-elevated-2 hover:text-white'
                  }`}
                >
                  <Headphones className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Hear myself</span>
                </button>
              </div>

              {/* Simple Volume Meter Bar */}
              <div className="space-y-1">
                <div
                  role="meter"
                  aria-label="Microphone input level"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={meterPercent}
                  className="h-2 w-full overflow-hidden rounded-full bg-elevated-2"
                >
                  <div
                    className={`h-full rounded-full transition-[width] duration-75 ${meterFillColor}`}
                    style={{ width: `${meterPercent}%` }}
                  />
                </div>
                {isCallActive && (
                  <p className="text-[11px] text-[#80848E]">
                    End your active call to run a live mic test. Microphone changes apply on your
                    next call.
                  </p>
                )}
              </div>

              {audioCheckError && (
                <p role="alert" className="text-xs text-[#F2797D]">
                  {audioCheckError}
                </p>
              )}
            </section>

            {/* Compact Backup & Transfer Section */}
            <section
              aria-label="Backup & Transfer"
              className="space-y-3 rounded-xl border border-hairline bg-sidebar p-4"
            >
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-sm font-medium text-[#F2F3F5]">Backup &amp; Transfer</span>
                <span className="text-[11px] text-[#80848E]">API key never exported</span>
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <button
                  type="button"
                  onClick={handleExportAll}
                  className="inline-flex h-8 items-center justify-center gap-1.5 rounded-lg border border-hairline bg-elevated px-3 text-xs font-medium text-[#DBDEE1] transition-colors hover:bg-elevated-2 hover:text-white focus-visible:outline-2 focus-visible:outline-[#5865F2] whitespace-nowrap"
                >
                  <Download className="h-3.5 w-3.5 text-[#949BA4]" aria-hidden="true" />
                  <span>Export All (.json)</span>
                </button>

                <button
                  type="button"
                  onClick={handleExportCurrentChat}
                  className="inline-flex h-8 items-center justify-center gap-1.5 rounded-lg border border-hairline bg-elevated px-3 text-xs font-medium text-[#DBDEE1] transition-colors hover:bg-elevated-2 hover:text-white focus-visible:outline-2 focus-visible:outline-[#5865F2] whitespace-nowrap"
                >
                  <FileDown className="h-3.5 w-3.5 text-[#949BA4]" aria-hidden="true" />
                  <span>Export Current Chat (.json)</span>
                </button>
              </div>

              <div className="flex items-center justify-between gap-3 pt-0.5">
                <input
                  ref={importFileInputRef}
                  type="file"
                  accept=".json,application/json"
                  onChange={(e) => void handleImportFileChange(e)}
                  aria-label="Import backup JSON file"
                  className="sr-only"
                />
                <button
                  type="button"
                  onClick={() => importFileInputRef.current?.click()}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[#5865F2]/45 bg-[#5865F2]/15 px-3 text-xs font-medium text-[#D8DCFF] transition-colors hover:bg-[#5865F2]/25 hover:text-white focus-visible:outline-2 focus-visible:outline-[#5865F2] whitespace-nowrap shrink-0"
                >
                  <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Import (.json)</span>
                </button>
                <span className="text-[11px] leading-snug text-[#80848E]">
                  Auto-detects Full Backup or Single Chat
                </span>
              </div>

              {importError && (
                <p role="alert" className="text-xs text-[#F2797D]">
                  {importError}
                </p>
              )}
            </section>

            {/* Active Persona Shortcut Card (Customization lives in Persona Profile Modal) */}
            <section
              aria-label="Active Persona"
              data-testid="settings-active-persona-card"
              className="flex items-center justify-between gap-3 rounded-xl border border-hairline bg-sidebar p-3.5"
            >
              <div className="flex min-w-0 items-center gap-3">
                <PersonaAvatar
                  name={activePersona.name}
                  avatarColor={activePersona.avatarColor}
                  avatarIcon={activePersona.avatarIcon}
                  avatarImageUrl={activePersona.avatarImageUrl}
                  size="sm"
                />
                <div className="min-w-0">
                  <div className="truncate text-sm font-semibold text-[#F2F3F5]">
                    {activePersona.name}
                  </div>
                  <p className="truncate text-xs text-[#80848E]">
                    {activePersona.voiceName} · {activePersona.mode === 'duplex' ? 'Duplex 1' : 'Live 1'} · Avatar &amp; Prompt
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  stopAudioCheck();
                  onClose();
                  onEditActivePersona();
                }}
                className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-hairline bg-elevated px-3 text-xs font-medium text-[#DBDEE1] transition-colors hover:bg-elevated-2 hover:text-white focus-visible:outline-2 focus-visible:outline-[#5865F2] whitespace-nowrap"
              >
                <Pencil className="h-3.5 w-3.5 text-[#949BA4]" aria-hidden="true" />
                <span>Edit Persona</span>
              </button>
            </section>

            {/* Compact Deploy / Build Stamp Badge */}
            <div
              data-testid="build-stamp-badge"
              className="flex flex-wrap items-center justify-between gap-2 border-t border-hairline pt-4 text-[11px] text-[#6D717A]"
            >
              <span className="font-mono tabular-nums">
                v · {effectiveBuildSha} · {formattedBuildTime}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className={`h-1.5 w-1.5 rounded-full ${
                    buildStamp?.dbConnected ? 'bg-[#23A55A]' : 'bg-[#4E5058]'
                  }`}
                />
                <span>{buildStamp?.dbConnected ? 'Postgres synced' : 'Local mode'}</span>
              </span>
            </div>
          </div>

          <div className="flex items-center justify-end gap-3 border-t border-hairline px-6 py-4">
            <button
              type="button"
              onClick={handleCloseDrawer}
              className="rounded-lg px-4 py-2 text-sm font-medium text-[#B5BAC1] transition-colors hover:bg-elevated-2 hover:text-[#F2F3F5] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] whitespace-nowrap shrink-0"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-lg bg-[#5865F2] px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-[#4752C4] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] whitespace-nowrap shrink-0"
            >
              Save Settings
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
