export type DbHydrationState = 'loading' | 'ready' | 'error';

export type WorkspaceBootView = 'skeleton' | 'error' | 'ready';

export interface WorkspaceBootInput {
  /** True when Postgres-backed auth/sync mode is active (`authEnabled`). */
  dbEnabled: boolean;
  /** True when a user session is authenticated (`Boolean(authUser)`). */
  isAuthenticated: boolean;
  /** Explicit initial DB hydration lifecycle state for synced mode. */
  dbHydrationState: DbHydrationState;
}

/**
 * Resolves which workspace shell to render once `/api/auth/me` has resolved:
 * - Local-only mode (`!dbEnabled`): boots instantaneously into `'ready'` (no skeleton).
 * - Authenticated synced mode (`dbEnabled && isAuthenticated`):
 *   - `'loading'` -> `'skeleton'` (suppresses fake starter personas until Postgres returns)
 *   - `'error'`   -> `'error'`    (clean retry state; never falls back to fake defaults)
 *   - `'ready'`   -> `'ready'`    (renders real Postgres-hydrated personas)
 * - Unauthenticated synced mode (`dbEnabled && !isAuthenticated`): returns `'skeleton'`
 *   as a defensive default (normally gated earlier by `AuthScreen`).
 */
export function resolveWorkspaceBootView(input: WorkspaceBootInput): WorkspaceBootView {
  if (!input.dbEnabled) {
    return 'ready';
  }
  if (!input.isAuthenticated) {
    return 'skeleton';
  }
  if (input.dbHydrationState === 'ready') {
    return 'ready';
  }
  if (input.dbHydrationState === 'error') {
    return 'error';
  }
  return 'skeleton';
}

/**
 * Returns true only when synced Postgres mode is authenticated AND initial hydration
 * has completed cleanly (`'ready'`). Guards auto-sync and DB writes so fallback
 * starter personas can never be written to Postgres while loading or in error state.
 */
export function canSyncWorkspaceToDb(input: WorkspaceBootInput): boolean {
  return Boolean(input.dbEnabled && input.isAuthenticated && input.dbHydrationState === 'ready');
}

/**
 * Returns true only after auth bootstrap confirms local-only mode (`authChecked && !dbEnabled`),
 * avoiding unnecessary localStorage writes before `/api/auth/me` finishes.
 */
export function shouldPersistWorkspaceLocally(input: {
  authChecked: boolean;
  dbEnabled: boolean;
}): boolean {
  return Boolean(input.authChecked && !input.dbEnabled);
}
