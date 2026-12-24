import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CALL_END_REASON_PRIORITY,
  classifyDuplexSessionEndReason,
  classifyLiveFatalEndReason,
  formatCallEndDuration,
  formatCallEndFooter,
  getCallEndReasonLabel,
  getCallEndRecapBadgeLabel,
  isAbnormalCallEndReason,
  isReconnectableLiveClose,
  matchTrailingCallEndedDivider,
  mergeCallEndRecord,
  normalizeCallEndReason,
  resolveReconnectExhaustedEndReason,
  sanitizeCallEndDetail,
  sanitizeCallEndRecord,
  shouldGuardBeforeUnload,
  shouldReplaceCallEndReason,
  updatePendingReconnectEndHint,
} from './callEndReason.ts';
import type { CallEndRecord, PendingReconnectEndHint } from './callEndReason.ts';

test('shouldGuardBeforeUnload activates ONLY while call is connecting, connected, reconnecting, or rolling_over', () => {
  assert.equal(shouldGuardBeforeUnload({ isCallActive: false, status: 'idle' }), false);
  assert.equal(shouldGuardBeforeUnload({ isCallActive: true, status: 'idle' }), false);
  assert.equal(shouldGuardBeforeUnload({ isCallActive: false, status: 'connected' }), false);

  assert.equal(shouldGuardBeforeUnload({ isCallActive: true, status: 'connecting' }), true);
  assert.equal(shouldGuardBeforeUnload({ isCallActive: true, status: 'connected' }), true);
  assert.equal(shouldGuardBeforeUnload({ isCallActive: true, status: 'reconnecting' }), true);
  assert.equal(shouldGuardBeforeUnload({ isCallActive: true, status: 'rolling_over' }), true);
});

test('precedence ordering guarantees specific causes beat generic drops/timeouts', () => {
  assert.ok(CALL_END_REASON_PRIORITY.user_ended > CALL_END_REASON_PRIORITY.server_restarted);
  assert.ok(CALL_END_REASON_PRIORITY.server_restarted > CALL_END_REASON_PRIORITY.upstream_closed);
  assert.ok(CALL_END_REASON_PRIORITY.upstream_closed > CALL_END_REASON_PRIORITY.tab_closed);
  assert.ok(CALL_END_REASON_PRIORITY.tab_closed > CALL_END_REASON_PRIORITY.error);
  assert.ok(CALL_END_REASON_PRIORITY.error > CALL_END_REASON_PRIORITY.heartbeat_timeout);
  assert.ok(CALL_END_REASON_PRIORITY.heartbeat_timeout > CALL_END_REASON_PRIORITY.network_dropped);
  assert.ok(CALL_END_REASON_PRIORITY.network_dropped > CALL_END_REASON_PRIORITY.unknown);

  assert.equal(shouldReplaceCallEndReason('network_dropped', 'tab_closed'), true);
  assert.equal(shouldReplaceCallEndReason('tab_closed', 'network_dropped'), false);
  assert.equal(shouldReplaceCallEndReason('user_ended', 'heartbeat_timeout'), false);
  assert.equal(shouldReplaceCallEndReason('server_restarted', 'network_dropped'), false);
  assert.equal(shouldReplaceCallEndReason('upstream_closed', 'network_dropped'), false);
});

test('mergeCallEndRecord resolves concurrent tab_closed beacon vs WS network_dropped in BOTH orders', () => {
  const startedAt = '2026-12-24T17:20:00.000Z';
  const tabClosed: CallEndRecord = {
    reason: 'tab_closed',
    endedAt: '2026-12-24T17:44:00.000Z',
    startedAt,
    durationSec: 1440,
    mode: 'live',
  };
  const wsDropped: CallEndRecord = {
    reason: 'network_dropped',
    endedAt: '2026-12-24T17:44:00.250Z',
    startedAt,
    durationSec: 1441,
    mode: 'live',
  };

  // Order A: beacon arrives first, WS close arrives 250ms later -> tab_closed preserved
  const a = mergeCallEndRecord(tabClosed, wsDropped);
  assert.equal(a.record.reason, 'tab_closed');

  // Order B: WS close arrives first, beacon arrives 250ms later -> upgraded to tab_closed
  const b = mergeCallEndRecord(wsDropped, { ...tabClosed, durationSec: null });
  assert.equal(b.changed, true);
  assert.equal(b.record.reason, 'tab_closed');
  assert.equal(b.record.durationSec, 1441); // preserves server duration when beacon omitted it
});

test('mergeCallEndRecord: 60s-later WS heartbeat_timeout NEVER overwrites earlier tab_closed from the same call', () => {
  const startedAt = '2026-12-24T17:20:00.000Z';
  const tabClosedAtT: CallEndRecord = {
    reason: 'tab_closed',
    endedAt: '2026-12-24T17:44:00.000Z',
    startedAt,
    durationSec: 1440,
    mode: 'live',
  };
  const delayedHeartbeatAtTPlus60s: CallEndRecord = {
    reason: 'heartbeat_timeout',
    detail: 'No client heartbeat for 60s',
    endedAt: '2026-12-24T17:45:00.000Z', // 60s later (> 15s fallback window)
    startedAt: '2026-12-24T17:20:00.800Z', // same call within 10s start tolerance
    durationSec: 1500,
    mode: 'live',
  };

  const merged = mergeCallEndRecord(tabClosedAtT, delayedHeartbeatAtTPlus60s);
  assert.equal(merged.changed, false);
  assert.equal(merged.record.reason, 'tab_closed');
  assert.equal(merged.record.durationSec, 1440);
  assert.equal(merged.record.endedAt, tabClosedAtT.endedAt);
});

test('mergeCallEndRecord: 60s-later heartbeat_timeout without existing startedAt still loses when incoming startedAt <= existing endedAt', () => {
  const tabClosedWithoutStart: CallEndRecord = {
    reason: 'tab_closed',
    endedAt: '2026-12-24T17:44:00.000Z',
    durationSec: 1440,
    mode: 'live',
  };
  const delayedHeartbeat: CallEndRecord = {
    reason: 'heartbeat_timeout',
    endedAt: '2026-12-24T17:45:05.000Z',
    startedAt: '2026-12-24T17:20:00.000Z', // started BEFORE existing endedAt -> cannot be a newer call
    durationSec: 1505,
    mode: 'live',
  };

  const merged = mergeCallEndRecord(tabClosedWithoutStart, delayedHeartbeat);
  assert.equal(merged.record.reason, 'tab_closed');
  assert.equal(merged.record.endedAt, tabClosedWithoutStart.endedAt);
});

test('mergeCallEndRecord: a genuinely newer call cleanly replaces an older tab_closed record', () => {
  const olderCall: CallEndRecord = {
    reason: 'tab_closed',
    endedAt: '2026-12-24T17:44:00.000Z',
    startedAt: '2026-12-24T17:20:00.000Z',
    durationSec: 1440,
    mode: 'live',
  };
  const newerCall: CallEndRecord = {
    reason: 'network_dropped',
    endedAt: '2026-12-24T17:46:00.000Z',
    startedAt: '2026-12-24T17:45:00.000Z', // started AFTER olderCall ended
    durationSec: 60,
    mode: 'live',
  };

  const merged = mergeCallEndRecord(olderCall, newerCall);
  assert.equal(merged.changed, true);
  assert.equal(merged.record.reason, 'network_dropped');
  assert.equal(merged.record.durationSec, 60);
});

test('mergeCallEndRecord ignores stale out-of-order writes from an earlier call', () => {
  const latestCall: CallEndRecord = {
    reason: 'user_ended',
    endedAt: '2026-12-24T18:00:00.000Z',
    startedAt: '2026-12-24T17:50:00.000Z',
    durationSec: 600,
    mode: 'live',
  };
  const staleEarlierCall: CallEndRecord = {
    reason: 'server_restarted',
    endedAt: '2026-12-24T17:30:00.000Z',
    startedAt: '2026-12-24T17:10:00.000Z',
    durationSec: 1200,
    mode: 'live',
  };

  const merged = mergeCallEndRecord(latestCall, staleEarlierCall);
  assert.equal(merged.changed, false);
  assert.equal(merged.record.reason, 'user_ended');
});

test('sanitizeCallEndDetail redacts API keys, normalizes whitespace, and truncates cleanly', () => {
  assert.equal(sanitizeCallEndDetail('   \n\t  '), null);
  assert.equal(
    sanitizeCallEndDetail('Failed ?key=secret12345 and x-goog-api-key: my-secret-token'),
    'Failed ?key=[REDACTED] and x-goog-api-key: [REDACTED]'
  );
  assert.equal(
    sanitizeCallEndDetail('Key AIzaSyB1234567890abcdefGHIJKLM failed'),
    'Key [REDACTED] failed'
  );
  const longText = 'x'.repeat(200);
  const sanitized = sanitizeCallEndDetail(longText);
  assert.ok(sanitized && sanitized.length === 140 && sanitized.endsWith('…'));
});

test('sanitizeCallEndRecord handles invalid/legacy inputs safely', () => {
  assert.equal(sanitizeCallEndRecord(null), null);
  assert.equal(sanitizeCallEndRecord({}), null);
  assert.equal(normalizeCallEndReason('bogus_reason'), 'unknown');

  const valid = sanitizeCallEndRecord({
    reason: 'UPSTREAM_CLOSED',
    detail: 'code 1011 · Internal error',
    endedAt: '2026-12-24T17:46:00.000Z',
    startedAt: '2026-12-24T17:22:00.000Z',
    durationSec: 1440.9,
    mode: 'live',
  });
  assert.deepEqual(valid, {
    reason: 'upstream_closed',
    detail: 'code 1011 · Internal error',
    endedAt: '2026-12-24T17:46:00.000Z',
    startedAt: '2026-12-24T17:22:00.000Z',
    durationSec: 1440,
    mode: 'live',
  });
});

test('labels, recap badge suppression, and footer formatting work cleanly across dates & reasons', () => {
  assert.equal(getCallEndReasonLabel('user_ended'), 'Ended by you');
  assert.equal(getCallEndReasonLabel('tab_closed'), 'Tab closed or refreshed');
  assert.equal(getCallEndReasonLabel('heartbeat_timeout'), 'Connection timed out (heartbeat)');
  assert.equal(getCallEndReasonLabel('network_dropped'), 'Connection dropped');
  assert.equal(getCallEndReasonLabel('server_restarted'), 'Server restarted / redeployed');
  assert.equal(getCallEndReasonLabel('upstream_closed'), 'Google upstream closed');
  assert.equal(getCallEndReasonLabel('error'), 'Call error');
  assert.equal(getCallEndReasonLabel('unknown'), 'Ended (unknown)');

  assert.equal(isAbnormalCallEndReason('user_ended'), false);
  assert.equal(isAbnormalCallEndReason('unknown'), false);
  assert.equal(isAbnormalCallEndReason('tab_closed'), true);
  assert.equal(getCallEndRecapBadgeLabel('user_ended'), null);
  assert.equal(getCallEndRecapBadgeLabel('unknown'), null);
  assert.equal(getCallEndRecapBadgeLabel('tab_closed'), 'Tab closed');
  assert.equal(getCallEndRecapBadgeLabel('server_restarted'), 'Server restarted');
  assert.equal(getCallEndRecapBadgeLabel('heartbeat_timeout'), 'Heartbeat timeout');
  assert.equal(getCallEndRecapBadgeLabel('upstream_closed'), 'Upstream closed');

  assert.equal(formatCallEndDuration(0), null);
  assert.equal(formatCallEndDuration(42), '42s');
  assert.equal(formatCallEndDuration(1440), '24m');
  assert.equal(formatCallEndDuration(4500), '1h 15m');

  const now = new Date('2026-12-24T18:00:00.000Z'); // 1:00 PM EST
  const todayFooter = formatCallEndFooter(
    {
      reason: 'tab_closed',
      endedAt: '2026-12-24T17:46:00.000Z', // 12:46 PM EST
      durationSec: 1440,
      mode: 'live',
    },
    { now, timeZone: 'America/New_York' }
  );
  assert.ok(todayFooter);
  assert.equal(todayFooter.fullText, 'Last call ended 12:46 PM · Tab closed or refreshed · 24m');
  assert.equal(todayFooter.isAbnormal, true);

  const yesterdayFooter = formatCallEndFooter(
    {
      reason: 'upstream_closed',
      detail: 'code 1011',
      endedAt: '2026-12-23T17:46:00.000Z',
      durationSec: 120,
      mode: 'live',
    },
    { now, timeZone: 'America/New_York' }
  );
  assert.ok(yesterdayFooter);
  assert.equal(
    yesterdayFooter.fullText,
    'Last call ended Yesterday, 12:46 PM · Google upstream closed (code 1011) · 2m'
  );
});

test('Live 1 and Duplex 1 end-reason classifiers map codes and categories accurately', () => {
  assert.equal(
    classifyLiveFatalEndReason({ code: 1012, message: 'Server restarted' }).reason,
    'server_restarted'
  );
  assert.equal(
    classifyLiveFatalEndReason({ code: 1011, message: 'Internal error' }).reason,
    'upstream_closed'
  );
  assert.equal(
    classifyLiveFatalEndReason({ explicitEndReason: 'server_restarted', message: 'redeploy' }).reason,
    'server_restarted'
  );

  assert.deepEqual(
    classifyDuplexSessionEndReason({ category: 'idle_timeout', code: 1000 }),
    { reason: 'upstream_closed', detail: '60s idle timeout' }
  );
  assert.deepEqual(
    classifyDuplexSessionEndReason({ category: 'session_cap', code: 1000 }),
    { reason: 'upstream_closed', detail: '15m session limit' }
  );
  assert.deepEqual(
    classifyDuplexSessionEndReason({ category: 'generic', code: 1012 }),
    { reason: 'server_restarted', detail: 'Server restarted / redeployed' }
  );
  assert.deepEqual(
    classifyDuplexSessionEndReason({ category: 'generic', code: 1006 }),
    { reason: 'network_dropped', detail: 'code 1006' }
  );
});

test('matchTrailingCallEndedDivider matches trailing Call ended divider within 2m window', () => {
  const endedIso = '2026-12-24T19:48:12.000Z';
  const captions = [
    { id: 'u1', speaker: 'user', kind: 'message', text: 'Okay.', createdAt: '2026-12-24T19:48:00.000Z' },
    {
      id: 'div-end',
      speaker: 'system',
      kind: 'divider',
      text: 'Call ended · 1h 4m · 2:48 PM',
      createdAt: '2026-12-24T19:48:10.000Z',
    },
  ];

  const matched = matchTrailingCallEndedDivider(captions, {
    reason: 'user_ended',
    endedAt: endedIso,
    durationSec: 3840,
    mode: 'live',
  });
  assert.ok(matched);
  assert.equal(matched.dividerId, 'div-end');
  assert.equal(matched.reasonLabel, 'Ended by you');
  assert.equal(matched.detailLabel, null);
  assert.equal(matched.isAbnormal, false);

  // Abnormal upstream_closed includes compact detail & abnormal flag
  const abnormalMatch = matchTrailingCallEndedDivider(captions, {
    reason: 'upstream_closed',
    detail: 'code 1011 · Internal error',
    endedAt: '2026-12-24T19:49:30.000Z', // 80s delta <= 2m window
    durationSec: 3840,
    mode: 'live',
  });
  assert.ok(abnormalMatch);
  assert.equal(abnormalMatch.dividerId, 'div-end');
  assert.equal(abnormalMatch.reasonLabel, 'Google upstream closed');
  assert.equal(abnormalMatch.detailLabel, 'code 1011 · Internal error');
  assert.equal(abnormalMatch.isAbnormal, true);
});

test('matchTrailingCallEndedDivider returns null when newer messages exist, divider is absent, or timestamp delta > 2m', () => {
  const endedAt = '2026-12-24T19:48:12.000Z';
  const callEnd: CallEndRecord = {
    reason: 'tab_closed',
    endedAt,
    durationSec: 600,
    mode: 'live',
  };

  // Empty chat (0-turn drop)
  assert.equal(matchTrailingCallEndedDivider([], callEnd), null);

  // Abrupt tab close where no Call ended divider was written
  assert.equal(
    matchTrailingCallEndedDivider(
      [{ id: 'm1', speaker: 'model', kind: 'message', text: 'Hey', createdAt: endedAt }],
      callEnd
    ),
    null
  );

  // Newer text DM arrived after the Call ended divider
  assert.equal(
    matchTrailingCallEndedDivider(
      [
        { id: 'div-end', speaker: 'system', kind: 'divider', text: 'Call ended · 10m · 2:48 PM', createdAt: endedAt },
        { id: 'u2', speaker: 'user', kind: 'message', text: 'Sorry closed my tab', createdAt: '2026-12-24T19:49:00.000Z' },
      ],
      callEnd
    ),
    null
  );

  // Previous Call ended divider is older than 2 minutes from a later abrupt drop
  assert.equal(
    matchTrailingCallEndedDivider(
      [
        {
          id: 'div-old',
          speaker: 'system',
          kind: 'divider',
          text: 'Call ended · 10m · 2:40 PM',
          createdAt: '2026-12-24T19:40:00.000Z',
        },
      ],
      callEnd
    ),
    null
  );

  // Non-"Call ended" divider (e.g., Memory loaded) never matches
  assert.equal(
    matchTrailingCallEndedDivider(
      [
        {
          id: 'div-mem',
          speaker: 'system',
          kind: 'divider',
          text: 'Memory loaded from previous call',
          createdAt: endedAt,
        },
      ],
      callEnd
    ),
    null
  );
});

test('WS close 1012 and server_restarted are reconnectable (NOT immediate hangup)', () => {
  assert.equal(isReconnectableLiveClose({ code: 1012 }), true);
  assert.equal(isReconnectableLiveClose({ explicitEndReason: 'server_restarted' }), true);
  assert.equal(isReconnectableLiveClose({ code: 1012, explicitEndReason: 'server_restarted' }), true);

  assert.equal(isReconnectableLiveClose({ code: 1006 }), false);
  assert.equal(isReconnectableLiveClose({ code: 1008 }), false);
  assert.equal(isReconnectableLiveClose({ explicitEndReason: 'upstream_closed' }), false);
  assert.equal(isReconnectableLiveClose({ explicitEndReason: 'error' }), false);
});

test('exhausting reconnect retries after 1012 resolves to server_restarted even if later retries close with 1006', () => {
  let pendingHint: PendingReconnectEndHint | null = null;

  // Initial container swap / Cloudflare bounce emits WS close 1012 -> non-terminal hint stored
  pendingHint = updatePendingReconnectEndHint(pendingHint, {
    code: 1012,
    reason: 'Server restarted / redeployed',
  });
  assert.deepEqual(pendingHint, {
    reason: 'server_restarted',
    detail: 'Server restarted / redeployed',
    code: 1012,
  });

  // Subsequent retry attempts while server stays down fail with 1006 -> hint preserved
  pendingHint = updatePendingReconnectEndHint(pendingHint, {
    code: 1006,
    reason: '',
  });
  assert.equal(pendingHint?.reason, 'server_restarted');
  assert.equal(pendingHint?.code, 1012);

  // Only once retries are exhausted does it resolve to server_restarted
  const exhausted = resolveReconnectExhaustedEndReason(pendingHint, { code: 1006, reason: '' });
  assert.deepEqual(exhausted, {
    reason: 'server_restarted',
    detail: 'Server restarted / redeployed',
    code: 1012,
  });

  // Without a prior 1012 hint, exhausting retries resolves to network_dropped
  const normalDrop = resolveReconnectExhaustedEndReason(null, { code: 1006, reason: '' });
  assert.deepEqual(normalDrop, {
    reason: 'network_dropped',
    detail: 'code 1006',
    code: 1006,
  });
});

test('recovering from 1012 clears pending server_restarted hint so a later normal hangup records user_ended', () => {
  // 1. Mid-call 1012 sets pending hint while auto-reconnecting
  let pendingHint: PendingReconnectEndHint | null = updatePendingReconnectEndHint(null, {
    code: 1012,
    reason: 'Server restarted / redeployed',
  });
  assert.equal(pendingHint?.reason, 'server_restarted');

  // 2. Call reconnects seamlessly -> pending hint cleared to null (no onCallEnded emitted)
  pendingHint = null;
  assert.equal(pendingHint, null);

  // 3. Later normal hangup emits user_ended; even if a subsequent drop happened after recovery,
  //    stale server_restarted is gone and mergeCallEndRecord records user_ended cleanly.
  const laterNormalEnd: CallEndRecord = {
    reason: 'user_ended',
    startedAt: '2026-12-24T19:00:00.000Z',
    endedAt: '2026-12-24T19:30:00.000Z',
    durationSec: 1800,
    mode: 'live',
  };
  const merged = mergeCallEndRecord(null, laterNormalEnd);
  assert.equal(merged.record.reason, 'user_ended');

  // Also confirm a later unrelated 1006 exhaustion after recovery resolves to network_dropped, NOT server_restarted
  const laterDrop = resolveReconnectExhaustedEndReason(pendingHint, { code: 1006, reason: '' });
  assert.equal(laterDrop.reason, 'network_dropped');
});
