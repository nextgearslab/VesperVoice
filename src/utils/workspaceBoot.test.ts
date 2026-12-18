import assert from 'node:assert/strict';
import test from 'node:test';
import {
  canSyncWorkspaceToDb,
  resolveWorkspaceBootView,
  shouldPersistWorkspaceLocally,
} from './workspaceBoot.ts';

test('resolveWorkspaceBootView shows skeleton while authenticated synced DB hydration is loading', () => {
  assert.equal(
    resolveWorkspaceBootView({
      dbEnabled: true,
      isAuthenticated: true,
      dbHydrationState: 'loading',
    }),
    'skeleton'
  );
});

test('resolveWorkspaceBootView shows ready once authenticated synced DB hydration succeeds', () => {
  assert.equal(
    resolveWorkspaceBootView({
      dbEnabled: true,
      isAuthenticated: true,
      dbHydrationState: 'ready',
    }),
    'ready'
  );
});

test('resolveWorkspaceBootView shows error card when authenticated synced DB hydration fails', () => {
  assert.equal(
    resolveWorkspaceBootView({
      dbEnabled: true,
      isAuthenticated: true,
      dbHydrationState: 'error',
    }),
    'error'
  );
});

test('resolveWorkspaceBootView boots instantaneously into ready in local-only mode regardless of hydration state', () => {
  for (const dbHydrationState of ['loading', 'ready', 'error'] as const) {
    assert.equal(
      resolveWorkspaceBootView({
        dbEnabled: false,
        isAuthenticated: false,
        dbHydrationState,
      }),
      'ready'
    );
  }
});

test('resolveWorkspaceBootView never exposes ready view for unauthenticated synced mode', () => {
  assert.equal(
    resolveWorkspaceBootView({
      dbEnabled: true,
      isAuthenticated: false,
      dbHydrationState: 'ready',
    }),
    'skeleton'
  );
});

test('canSyncWorkspaceToDb blocks DB writes until authenticated synced hydration is ready', () => {
  assert.equal(
    canSyncWorkspaceToDb({
      dbEnabled: true,
      isAuthenticated: true,
      dbHydrationState: 'loading',
    }),
    false
  );
  assert.equal(
    canSyncWorkspaceToDb({
      dbEnabled: true,
      isAuthenticated: true,
      dbHydrationState: 'error',
    }),
    false
  );
  assert.equal(
    canSyncWorkspaceToDb({
      dbEnabled: true,
      isAuthenticated: false,
      dbHydrationState: 'ready',
    }),
    false
  );
  assert.equal(
    canSyncWorkspaceToDb({
      dbEnabled: false,
      isAuthenticated: false,
      dbHydrationState: 'ready',
    }),
    false
  );
  assert.equal(
    canSyncWorkspaceToDb({
      dbEnabled: true,
      isAuthenticated: true,
      dbHydrationState: 'ready',
    }),
    true
  );
});

test('shouldPersistWorkspaceLocally only persists after authChecked confirms local-only mode', () => {
  assert.equal(shouldPersistWorkspaceLocally({ authChecked: false, dbEnabled: false }), false);
  assert.equal(shouldPersistWorkspaceLocally({ authChecked: true, dbEnabled: true }), false);
  assert.equal(shouldPersistWorkspaceLocally({ authChecked: true, dbEnabled: false }), true);
});
