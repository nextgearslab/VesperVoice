import { AlertCircle, Loader2, LogOut, Menu, RefreshCw } from 'lucide-react';
import type { AuthUser } from '../utils/syncClient';
import { SnowfallOverlay } from './SnowfallOverlay';

interface WorkspaceBootShellProps {
  mode: 'skeleton' | 'error';
  authUser: AuthUser | null;
  snowfallEnabled: boolean;
  errorMessage?: string | null;
  onRetry?: () => void;
  onLogout?: () => void;
}

const SKELETON_ROWS = [
  { nameWidth: 'w-20', metaWidth: 'w-14', timeWidth: 'w-8', active: true },
  { nameWidth: 'w-16', metaWidth: 'w-12', timeWidth: 'w-10', active: false },
  { nameWidth: 'w-24', metaWidth: 'w-16', timeWidth: 'w-9', active: false },
  { nameWidth: 'w-14', metaWidth: 'w-10', timeWidth: 'w-8', active: false },
  { nameWidth: 'w-28', metaWidth: 'w-14', timeWidth: 'w-10', active: false },
  { nameWidth: 'w-20', metaWidth: 'w-12', timeWidth: 'w-8', active: false },
  { nameWidth: 'w-16', metaWidth: 'w-14', timeWidth: 'w-9', active: false },
] as const;

export function WorkspaceBootShell({
  mode,
  authUser,
  snowfallEnabled,
  errorMessage,
  onRetry,
  onLogout,
}: WorkspaceBootShellProps) {
  const isSkeleton = mode === 'skeleton';
  const pulseClass = isSkeleton ? 'motion-safe:animate-pulse' : 'opacity-45';

  return (
    <div
      data-snowfall={snowfallEnabled ? 'on' : 'off'}
      data-boot-view={mode}
      className="flex h-dvh overflow-hidden bg-canvas text-[#F2F3F5]"
    >
      {/* Desktop persistent left sidebar skeleton — exact PersonaSidebar geometry (w-64) */}
      <aside className="hidden lg:block lg:shrink-0" aria-hidden={isSkeleton ? true : undefined}>
        <div className="flex h-full w-64 flex-col border-r border-hairline bg-sidebar">
          {/* Sidebar Header (h-14) */}
          <div className="flex h-14 shrink-0 items-center justify-between gap-2 px-3.5">
            <span className="text-sm font-semibold tracking-tight text-[#F2F3F5]">
              Personas
            </span>
            <div
              aria-hidden="true"
              className={`h-7 w-[92px] rounded-lg border border-hairline bg-elevated ${pulseClass}`}
            />
          </div>

          {/* Search bar placeholders matching Search chats + Search personas */}
          <div className="shrink-0 px-3 pb-2" aria-hidden="true">
            <div
              className={`h-8 w-full rounded-xl border border-hairline bg-elevated/80 ${pulseClass}`}
            />
          </div>
          <div className="shrink-0 px-3 pb-2" aria-hidden="true">
            <div
              className={`h-8 w-full rounded-xl border border-hairline bg-elevated/55 ${pulseClass}`}
            />
          </div>

          {/* Pulsing persona-row skeletons (exact h-[52px] row height) */}
          <div
            aria-hidden="true"
            data-testid="sidebar-skeleton-rows"
            className="min-h-0 flex-1 space-y-0.5 overflow-hidden px-2 py-1"
          >
            {SKELETON_ROWS.map((row, idx) => (
              <div
                key={idx}
                className={`flex h-[52px] items-center gap-2.5 rounded-xl px-2.5 ${
                  row.active && isSkeleton ? 'bg-elevated/70' : ''
                }`}
              >
                <div
                  className={`h-8 w-8 shrink-0 rounded-full bg-white/[0.08] ${pulseClass}`}
                />
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <div
                      className={`h-3 rounded-md bg-white/[0.08] ${row.nameWidth} ${pulseClass}`}
                    />
                    <div
                      className={`h-2.5 rounded bg-white/[0.04] ${row.timeWidth} ${pulseClass}`}
                    />
                  </div>
                  <div
                    className={`h-2.5 rounded bg-white/[0.05] ${row.metaWidth} ${pulseClass}`}
                  />
                </div>
              </div>
            ))}
          </div>

          {/* Bottom User footer matching PersonaSidebar */}
          <div className="flex shrink-0 items-center justify-between gap-2 border-t border-hairline bg-canvas/45 px-3 py-2.5">
            {authUser ? (
              <div className="flex min-w-0 items-center gap-2">
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-hairline bg-elevated-2 text-xs font-semibold text-[#F2F3F5]">
                  {(authUser.username[0] || '?').toUpperCase()}
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-1">
                    <span className="truncate text-xs font-semibold text-[#F2F3F5]">
                      {authUser.username}
                    </span>
                  </div>
                  {isSkeleton ? (
                    <p className="flex items-center gap-1 text-[10px] text-[#9BA6FA]">
                      <span
                        className="h-1.5 w-1.5 rounded-full bg-[#9BA6FA] motion-safe:animate-pulse"
                        aria-hidden="true"
                      />
                      <span>Syncing...</span>
                    </p>
                  ) : (
                    <p className="flex items-center gap-1 text-[10px] text-[#F2797D]">
                      <span className="h-1.5 w-1.5 rounded-full bg-[#F2797D]" aria-hidden="true" />
                      <span>Sync failed</span>
                    </p>
                  )}
                </div>
              </div>
            ) : (
              <div className={`h-4 w-24 rounded bg-white/[0.06] ${pulseClass}`} />
            )}

            <div className="flex shrink-0 items-center gap-0.5">
              <div
                aria-hidden="true"
                className={`h-8 w-8 rounded-lg bg-white/[0.04] ${pulseClass}`}
              />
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
      </aside>

      {/* Main Column — exact App.tsx header + workspace geometry */}
      <div className="relative flex min-w-0 flex-1 flex-col overflow-hidden bg-canvas">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-[440px]"
          style={{
            background:
              'radial-gradient(ellipse 68% 54% at 50% -10%, rgba(148, 155, 164, 0.08), transparent 72%)',
          }}
        />

        <SnowfallOverlay enabled={snowfallEnabled} />

        {/* Matching Top Header Skeleton (min-h-14) */}
        <header
          aria-hidden="true"
          className="safe-area-top relative z-10 flex min-h-14 shrink-0 items-center justify-between gap-2 border-b border-hairline bg-canvas/75 px-3 backdrop-blur-md sm:gap-3 sm:px-6"
        >
          <div className="flex min-w-0 flex-1 items-center gap-1.5 sm:gap-2">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-[#4E5058] lg:hidden">
              <Menu className="h-4 w-4" />
            </div>

            <div className="flex min-w-0 items-center gap-2 px-1 py-1 sm:gap-2.5 sm:px-1.5">
              <div className={`h-8 w-8 shrink-0 rounded-full bg-white/[0.08] ${pulseClass}`} />
              <div className="space-y-1.5">
                <div className={`h-3.5 w-24 rounded-md bg-white/[0.08] ${pulseClass}`} />
                <div className={`h-2.5 w-20 rounded bg-white/[0.05] ${pulseClass}`} />
              </div>
            </div>

            <div
              className={`h-8 w-8 shrink-0 rounded-full border border-hairline bg-white/[0.03] sm:w-[98px] ${pulseClass}`}
            />
            <div
              className={`hidden h-8 w-20 shrink-0 rounded-full border border-hairline bg-white/[0.03] sm:block ${pulseClass}`}
            />
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <div className={`h-9 w-9 shrink-0 rounded-xl bg-white/[0.04] ${pulseClass}`} />
            <div className={`h-9 w-9 shrink-0 rounded-xl bg-white/[0.04] ${pulseClass}`} />
            <div className={`h-9 w-9 shrink-0 rounded-xl bg-white/[0.04] ${pulseClass}`} />
          </div>
        </header>

        {/* Main Stage */}
        <main className="relative z-10 mx-auto flex min-h-0 min-w-0 w-full max-w-4xl flex-1 flex-col items-center justify-center px-3 py-6 sm:px-6">
          {isSkeleton ? (
            <div
              role="status"
              aria-live="polite"
              data-testid="workspace-loading-skeleton"
              className="flex flex-col items-center text-center"
            >
              <div className="flex h-11 w-11 items-center justify-center rounded-2xl border border-hairline bg-elevated/85 shadow-[0_8px_28px_rgba(0,0,0,0.28)]">
                <Loader2 className="h-5 w-5 animate-spin text-[#9BA6FA]" aria-hidden="true" />
              </div>
              <p className="mt-3.5 text-sm font-medium tracking-tight text-[#E3E5E8]">
                Loading your personas...
              </p>
              <p className="mt-1 text-xs text-[#7E8594]">
                Syncing chats, memory, and settings
              </p>
            </div>
          ) : (
            <div
              role="alert"
              data-testid="workspace-sync-error"
              className="vesper-frost-surface w-full max-w-md rounded-2xl border border-[#DA373C]/35 bg-elevated/95 p-6 text-center shadow-[0_18px_48px_rgba(0,0,0,0.45)]"
            >
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl border border-[#DA373C]/35 bg-[#2A1719] text-[#F2797D]">
                <AlertCircle className="h-5 w-5" aria-hidden="true" />
              </div>
              <h1 className="mt-4 text-base font-semibold tracking-tight text-[#F2F3F5]">
                Couldn&apos;t load your synced workspace
              </h1>
              <p className="mt-2 text-xs leading-relaxed text-[#949BA4]">
                {errorMessage ||
                  'Could not reach your synced database right now. Your account data is safe and was not overwritten.'}
              </p>
              <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
                {onRetry && (
                  <button
                    type="button"
                    onClick={onRetry}
                    data-testid="workspace-sync-retry-button"
                    className="inline-flex h-9 items-center justify-center gap-1.5 rounded-full bg-[#5865F2] px-4 text-xs font-semibold text-white transition-colors hover:bg-[#4752C4] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2]"
                  >
                    <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Retry</span>
                  </button>
                )}
                {authUser && onLogout && (
                  <button
                    type="button"
                    onClick={onLogout}
                    className="inline-flex h-9 items-center justify-center gap-1.5 rounded-full border border-hairline bg-white/[0.04] px-3.5 text-xs font-medium text-[#DBDEE1] transition-colors hover:bg-white/[0.08] hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2]"
                  >
                    <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Sign out</span>
                  </button>
                )}
              </div>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
