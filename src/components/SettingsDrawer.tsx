import {
  Download,
  Eye,
  EyeOff,
  FileDown,
  Headphones,
  Mic,
  RefreshCw,
  RotateCcw,
  Square,
  Upload,
  Volume2,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AudioCheckEngine } from '../audio/audioCheckEngine';
import { LIVE_MODEL_OPTIONS } from '../constants/defaultPrompt';
import type { LiveModelId } from '../constants/defaultPrompt';
import {
  GEMINI_LIVE_VOICES,
  getDefaultPromptForPersonaId,
} from '../constants/personas';
import type { GeminiLiveVoiceName } from '../constants/personas';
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

interface SettingsDrawerProps {
  isOpen: boolean;
  customApiKey: string;
  liveModel: LiveModelId;
  micDeviceId: string;
  googleSearchEnabled: boolean;
  pushToTalkEnabled: boolean;
  callChimesEnabled: boolean;
  personaStore: PersonaStoreState;
  activePersona: Persona;
  isCallActive: boolean;
  authEnabled?: boolean;
  hasSavedServerApiKey?: boolean;
  savedApiKeyPreview?: string | null;
  buildStamp?: { buildSha: string; buildTime: string; dbConnected?: boolean };
  onClearSavedServerApiKey?: () => void;
  onClose: () => void;
  onChangeLiveModel: (model: LiveModelId) => void;
  onChangeMicDeviceId: (deviceId: string) => void;
  onChangeCallPreferences: (patch: {
    googleSearchEnabled?: boolean;
    pushToTalkEnabled?: boolean;
    callChimesEnabled?: boolean;
  }) => void;
  onImportBackup: (result: MergeImportResult) => void;
  onNotifyToast: (message: string) => void;
  onSave: (payload: {
    customApiKey: string;
    liveModel: LiveModelId;
    micDeviceId: string;
    voiceName: GeminiLiveVoiceName;
    systemInstruction: string;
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
  personaStore,
  activePersona,
  isCallActive,
  authEnabled = false,
  hasSavedServerApiKey = false,
  savedApiKeyPreview = null,
  buildStamp,
  onClearSavedServerApiKey,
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
  const [draftVoice, setDraftVoice] = useState<GeminiLiveVoiceName>(activePersona.voiceName);
  const [draftInstructions, setDraftInstructions] = useState(activePersona.systemInstruction);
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
      setDraftVoice(activePersona.voiceName);
      setDraftInstructions(activePersona.systemInstruction);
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
  }, [isOpen, customApiKey, liveModel, micDeviceId, activePersona, refreshDevices, stopAudioCheck]);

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

  const defaultPrompt = getDefaultPromptForPersonaId(activePersona.id);
  const isDefaultPrompt = draftInstructions.trim() === defaultPrompt.trim();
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
      voiceName: draftVoice,
      systemInstruction:
        draftInstructions.trim().length > 0 ? draftInstructions : defaultPrompt,
    });
    onClose();
  };

  const handleResetPrompt = () => {
    setDraftInstructions(defaultPrompt);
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
      hour: '2-digit',
      minute: '2-digit',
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
        className="flex h-full w-full max-w-lg flex-col border-l border-[#26282D] bg-[#1A1B1E] text-[#F2F3F5] shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-[#26282D] px-6 py-4">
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
            className="flex h-9 w-9 items-center justify-center rounded-lg text-[#949BA4] transition-colors hover:bg-[#2B2D31] hover:text-[#F2F3F5] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2]"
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
                  className="w-full rounded-lg border border-[#2B2D31] bg-[#111214] py-2.5 pr-20 pl-3.5 font-mono text-sm text-[#F2F3F5] placeholder-[#6D717A] transition-colors focus:border-[#5865F2] focus:outline-none"
                />
                <div className="absolute right-2 flex items-center gap-1">
                  {draftApiKey.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setDraftApiKey('')}
                      aria-label="Clear API key"
                      className="rounded px-1.5 py-1 text-xs text-[#949BA4] hover:bg-[#232428] hover:text-[#F2F3F5]"
                    >
                      Clear
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setShowApiKey((prev) => !prev)}
                    aria-label={showApiKey ? 'Hide API key' : 'Show API key'}
                    className="flex h-7 w-7 items-center justify-center rounded text-[#949BA4] hover:bg-[#232428] hover:text-[#F2F3F5]"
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
                className="w-full rounded-lg border border-[#2B2D31] bg-[#111214] px-3 py-2 text-sm text-[#F2F3F5] transition-colors focus:border-[#5865F2] focus:outline-none"
              >
                {LIVE_MODEL_OPTIONS.map((option) => (
                  <option
                    key={option.id}
                    value={option.id}
                    className="bg-[#1A1B1E] text-[#F2F3F5]"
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
              className="divide-y divide-[#232428] rounded-xl border border-[#2B2D31] bg-[#141518] px-4 py-1"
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
                    googleSearchEnabled ? 'bg-[#23A55A]' : 'bg-[#2B2D31]'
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
                    pushToTalkEnabled ? 'bg-[#5865F2]' : 'bg-[#2B2D31]'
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
                    callChimesEnabled ? 'bg-[#23A55A]' : 'bg-[#2B2D31]'
                  }`}
                >
                  <span
                    className={`inline-block h-4 w-4 rounded-full bg-white transition-transform ${
                      callChimesEnabled ? 'translate-x-6' : 'translate-x-1'
                    }`}
                  />
                </button>
              </div>
            </section>

            {/* Compact Audio Check Section */}
            <section
              aria-label="Audio Check"
              className="space-y-3 rounded-xl border border-[#2B2D31] bg-[#141518] p-4"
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
                        : 'border-[#2B2D31] bg-[#1E1F22] text-[#DBDEE1] hover:bg-[#2B2D31] hover:text-white'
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
                    className="flex h-7 w-7 items-center justify-center rounded-md border border-[#2B2D31] bg-[#1E1F22] text-[#949BA4] transition-colors hover:bg-[#2B2D31] hover:text-white focus-visible:outline-2 focus-visible:outline-[#5865F2]"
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
                  className="w-full rounded-lg border border-[#2B2D31] bg-[#111214] px-3 py-2 text-sm text-[#F2F3F5] transition-colors focus:border-[#5865F2] focus:outline-none"
                >
                  <option value="" className="bg-[#1A1B1E] text-[#F2F3F5]">
                    System Default
                  </option>
                  {selectedDeviceMissing && (
                    <option value={draftMicDeviceId} className="bg-[#1A1B1E] text-[#F2F3F5]">
                      Saved Microphone (currently unplugged)
                    </option>
                  )}
                  {audioDevices.map((device) => (
                    <option
                      key={device.deviceId}
                      value={device.deviceId}
                      className="bg-[#1A1B1E] text-[#F2F3F5]"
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
                      : 'border-[#2B2D31] bg-[#1E1F22] text-[#F2F3F5] hover:bg-[#2B2D31]'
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
                      : 'border-[#2B2D31] bg-[#1E1F22] text-[#B5BAC1] hover:bg-[#2B2D31] hover:text-white'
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
                  className="h-2 w-full overflow-hidden rounded-full bg-[#232428]"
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
              className="space-y-3 rounded-xl border border-[#2B2D31] bg-[#141518] p-4"
            >
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-sm font-medium text-[#F2F3F5]">Backup &amp; Transfer</span>
                <span className="text-[11px] text-[#80848E]">API key never exported</span>
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <button
                  type="button"
                  onClick={handleExportAll}
                  className="inline-flex h-8 items-center justify-center gap-1.5 rounded-lg border border-[#2B2D31] bg-[#1E1F22] px-3 text-xs font-medium text-[#DBDEE1] transition-colors hover:bg-[#2B2D31] hover:text-white focus-visible:outline-2 focus-visible:outline-[#5865F2] whitespace-nowrap"
                >
                  <Download className="h-3.5 w-3.5 text-[#949BA4]" aria-hidden="true" />
                  <span>Export All (.json)</span>
                </button>

                <button
                  type="button"
                  onClick={handleExportCurrentChat}
                  className="inline-flex h-8 items-center justify-center gap-1.5 rounded-lg border border-[#2B2D31] bg-[#1E1F22] px-3 text-xs font-medium text-[#DBDEE1] transition-colors hover:bg-[#2B2D31] hover:text-white focus-visible:outline-2 focus-visible:outline-[#5865F2] whitespace-nowrap"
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

            {/* Active Persona Voice */}
            <div className="space-y-2 border-t border-[#26282D] pt-5">
              <div className="flex items-baseline justify-between gap-2">
                <label
                  htmlFor="settings-persona-voice"
                  className="text-sm font-medium text-[#F2F3F5]"
                >
                  Voice for {activePersona.name}
                </label>
              </div>
              <select
                id="settings-persona-voice"
                value={draftVoice}
                onChange={(e) => setDraftVoice(e.target.value as GeminiLiveVoiceName)}
                className="w-full rounded-lg border border-[#2B2D31] bg-[#111214] px-3 py-2.5 text-sm text-[#F2F3F5] transition-colors focus:border-[#5865F2] focus:outline-none"
              >
                {GEMINI_LIVE_VOICES.map((voice) => (
                  <option key={voice.id} value={voice.id} className="bg-[#1A1B1E] text-[#F2F3F5]">
                    {voice.label} — {voice.note}
                  </option>
                ))}
              </select>
            </div>

            {/* Active Persona System Instructions */}
            <div className="flex flex-1 flex-col space-y-2">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="system-instructions"
                  className="text-sm font-medium text-[#F2F3F5]"
                >
                  System Instructions ({activePersona.name})
                </label>
                <button
                  type="button"
                  onClick={handleResetPrompt}
                  disabled={isDefaultPrompt}
                  className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium text-[#949BA4] transition-colors hover:bg-[#2B2D31] hover:text-[#F2F3F5] disabled:pointer-events-none disabled:opacity-40 whitespace-nowrap shrink-0"
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                  Reset to Default
                </button>
              </div>

              <textarea
                id="system-instructions"
                value={draftInstructions}
                onChange={(e) => setDraftInstructions(e.target.value)}
                rows={11}
                className="h-60 w-full resize-y rounded-lg border border-[#2B2D31] bg-[#111214] px-3.5 py-3 text-sm leading-6 text-[#DBDEE1] placeholder-[#6D717A] transition-colors focus:border-[#5865F2] focus:outline-none"
              />

              <p className="text-xs leading-relaxed text-[#80848E]">
                Controls {activePersona.name}&apos;s persona and conversational pacing on the call.
                {isCallActive ? ' Saving pushes updated instructions to your active session.' : ''}
              </p>
            </div>

            {/* Compact Deploy / Build Stamp Badge */}
            <div
              data-testid="build-stamp-badge"
              className="flex flex-wrap items-center justify-between gap-2 border-t border-[#26282D] pt-4 text-[11px] text-[#6D717A]"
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

          <div className="flex items-center justify-end gap-3 border-t border-[#26282D] px-6 py-4">
            <button
              type="button"
              onClick={handleCloseDrawer}
              className="rounded-lg px-4 py-2 text-sm font-medium text-[#B5BAC1] transition-colors hover:bg-[#2B2D31] hover:text-[#F2F3F5] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] whitespace-nowrap shrink-0"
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
