import {
  AlertCircle,
  Ban,
  Check,
  Link2,
  Loader2,
  Plus,
  RefreshCw,
  ShieldCheck,
  Ticket,
  Users,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { formatTalkDuration } from '../utils/statsHelpers';
import {
  createAdminInvite,
  fetchAdminOverview,
  revokeAdminInvite,
  updateAdminConfig,
} from '../utils/syncClient';
import type { AdminInviteCode, AdminOverviewResponse } from '../utils/syncClient';

interface AdminModalProps {
  isOpen: boolean;
  onClose: () => void;
  onConfigChanged?: (allowPublicRegistration: boolean) => void;
  onNotifyToast?: (message: string) => void;
}

type AdminTab = 'invites' | 'users';

function getInviteStatus(invite: AdminInviteCode): {
  label: string;
  className: string;
  active: boolean;
} {
  if (invite.revoked) {
    return {
      label: 'Revoked',
      className: 'border-[#DA373C]/40 bg-[#2E1A1C] text-[#F2797D]',
      active: false,
    };
  }
  if (invite.expiresAt && Date.parse(invite.expiresAt) <= Date.now()) {
    return {
      label: 'Expired',
      className: 'border-[#F0B232]/40 bg-[#272013] text-[#F0B232]',
      active: false,
    };
  }
  if (invite.usesCount >= invite.maxUses) {
    return {
      label: 'Used up',
      className: 'border-[#35373E] bg-[#232428] text-[#949BA4]',
      active: false,
    };
  }
  return {
    label: 'Active',
    className: 'border-[#23A55A]/45 bg-[#182B20] text-[#57F287]',
    active: true,
  };
}

function formatShortDate(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '—';
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(new Date(ms));
}

export function AdminModal({
  isOpen,
  onClose,
  onConfigChanged,
  onNotifyToast,
}: AdminModalProps) {
  const [activeTab, setActiveTab] = useState<AdminTab>('invites');
  const [overview, setOverview] = useState<AdminOverviewResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [togglingConfig, setTogglingConfig] = useState(false);

  const [label, setLabel] = useState('');
  const [maxUses, setMaxUses] = useState('1');
  const [expiresInDays, setExpiresInDays] = useState('');
  const [creatingInvite, setCreatingInvite] = useState(false);
  const [revokingCode, setRevokingCode] = useState<string | null>(null);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);

  const backdropMouseDownRef = useRef(false);
  const copyTimerRef = useRef<number | null>(null);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await fetchAdminOverview();
      setOverview(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load admin overview.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    void loadOverview();
  }, [isOpen, loadOverview]);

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

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  if (!isOpen) return null;

  const handleTogglePublicRegistration = async () => {
    if (!overview || togglingConfig) return;
    const nextVal = !overview.allowPublicRegistration;
    setTogglingConfig(true);
    setError(null);
    try {
      const res = await updateAdminConfig(nextVal);
      setOverview((prev) =>
        prev ? { ...prev, allowPublicRegistration: res.allowPublicRegistration } : prev
      );
      onConfigChanged?.(res.allowPublicRegistration);
      onNotifyToast?.(
        res.allowPublicRegistration
          ? 'Public registration is now OPEN.'
          : 'Public registration closed — Invite-Only Beta active.'
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update setting.');
    } finally {
      setTogglingConfig(false);
    }
  };

  const handleCreateInvite = async (event: React.FormEvent) => {
    event.preventDefault();
    if (creatingInvite) return;
    setCreatingInvite(true);
    setError(null);
    try {
      const parsedUses = Math.max(1, Math.min(1000, Math.floor(Number(maxUses) || 1)));
      const parsedDays =
        expiresInDays.trim().length > 0 ? Math.max(1, Math.floor(Number(expiresInDays) || 0)) : null;
      const res = await createAdminInvite({
        label: label.trim(),
        maxUses: parsedUses,
        expiresInDays: parsedDays,
      });
      setOverview((prev) =>
        prev
          ? { ...prev, inviteCodes: [res.invite, ...prev.inviteCodes] }
          : prev
      );
      setLabel('');
      setMaxUses('1');
      setExpiresInDays('');
      onNotifyToast?.(`Generated invite code ${res.invite.code}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create invite code.');
    } finally {
      setCreatingInvite(false);
    }
  };

  const handleCopyInviteLink = async (code: string) => {
    const origin =
      typeof window !== 'undefined' ? window.location.origin : 'https://vesper.nextgearslab.com';
    const inviteUrl = `${origin}/?invite=${encodeURIComponent(code)}`;
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(inviteUrl);
      } else {
        const ta = document.createElement('textarea');
        ta.value = inviteUrl;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      setCopiedCode(code);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedCode((curr) => (curr === code ? null : curr));
        copyTimerRef.current = null;
      }, 1800);
      onNotifyToast?.(`Copied invite link for ${code}`);
    } catch {
      setError('Could not copy to clipboard.');
    }
  };

  const handleRevokeInvite = async (code: string) => {
    if (revokingCode) return;
    setRevokingCode(code);
    setError(null);
    try {
      await revokeAdminInvite(code);
      setOverview((prev) =>
        prev
          ? {
              ...prev,
              inviteCodes: prev.inviteCodes.map((inv) =>
                inv.code === code ? { ...inv, revoked: true } : inv
              ),
            }
          : prev
      );
      onNotifyToast?.(`Revoked invite code ${code}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to revoke invite code.');
    } finally {
      setRevokingCode(null);
    }
  };

  const users = overview?.users ?? [];
  const invites = overview?.inviteCodes ?? [];
  const totalServerSeconds = users.reduce(
    (sum, u) => sum + u.liveSeconds + u.duplexSeconds,
    0
  );

  return (
    <div
      data-testid="admin-modal-backdrop"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-3 backdrop-blur-[3px] sm:p-4"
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
        aria-labelledby="admin-modal-title"
        data-testid="admin-modal"
        className="flex max-h-[90vh] w-full max-w-[820px] flex-col overflow-hidden rounded-2xl border border-[#2A2C33] bg-[#1A1B1E] text-[#F2F3F5] shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-[#26282D] bg-[#16171A] px-5 py-4 sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[#5865F2]/45 bg-[#5865F2]/15 text-[#9BA6FA]">
              <ShieldCheck className="h-5 w-5" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h2
                id="admin-modal-title"
                className="truncate text-base font-semibold tracking-tight text-[#F2F3F5]"
              >
                Admin &amp; Invite-Only Beta
              </h2>
              <p className="truncate text-xs text-[#80848E]">
                Manage live registration policy, invite links, and user usage
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => void loadOverview()}
              disabled={loading}
              aria-label="Refresh admin overview"
              title="Refresh"
              className="flex h-8 w-8 items-center justify-center rounded-lg border border-[#2B2D31] bg-[#1E1F22] text-[#949BA4] transition-colors hover:bg-[#2B2D31] hover:text-white disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${loading ? 'animate-spin text-[#9BA6FA]' : ''}`}
                aria-hidden="true"
              />
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close admin panel"
              className="flex h-9 w-9 items-center justify-center rounded-lg text-[#949BA4] transition-colors hover:bg-[#2B2D31] hover:text-[#F2F3F5] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2]"
            >
              <X className="h-5 w-5" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Sub-nav Tabs */}
        <div className="flex items-center justify-between gap-2 border-b border-[#26282D] bg-[#141518] px-5 py-2.5 sm:px-6">
          <div
            role="tablist"
            aria-label="Admin sections"
            className="inline-flex items-center gap-0.5 rounded-lg border border-[#2B2D31] bg-[#111214] p-1"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'invites'}
              onClick={() => setActiveTab('invites')}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                activeTab === 'invites'
                  ? 'bg-[#2B2D31] text-[#F2F3F5]'
                  : 'text-[#949BA4] hover:text-[#F2F3F5]'
              }`}
            >
              <Ticket className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Access &amp; Invites ({invites.length})</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'users'}
              onClick={() => setActiveTab('users')}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                activeTab === 'users'
                  ? 'bg-[#2B2D31] text-[#F2F3F5]'
                  : 'text-[#949BA4] hover:text-[#F2F3F5]'
              }`}
            >
              <Users className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Users &amp; Usage ({users.length})</span>
            </button>
          </div>

          {overview && (
            <span
              className={`hidden items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium sm:inline-flex ${
                overview.allowPublicRegistration
                  ? 'border-[#23A55A]/45 bg-[#182B20] text-[#57F287]'
                  : 'border-[#5865F2]/45 bg-[#5865F2]/15 text-[#C5CCFF]'
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  overview.allowPublicRegistration ? 'bg-[#23A55A]' : 'bg-[#9BA6FA]'
                }`}
                aria-hidden="true"
              />
              {overview.allowPublicRegistration ? 'Public Signup Open' : 'Invite-Only Beta'}
            </span>
          )}
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-5 sm:px-6">
          {error && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-xl border border-[#DA373C]/50 bg-[#2E1A1C] px-3.5 py-2.5 text-xs text-[#F8D0D2]"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#F2797D]" aria-hidden="true" />
              <span>{error}</span>
            </div>
          )}

          {loading && !overview ? (
            <div className="flex h-48 items-center justify-center gap-2 text-sm text-[#949BA4]">
              <Loader2 className="h-4 w-4 animate-spin text-[#5865F2]" aria-hidden="true" />
              <span>Loading server overview...</span>
            </div>
          ) : activeTab === 'invites' ? (
            <>
              {/* Live Public Registration Toggle */}
              <div className="flex items-center justify-between gap-4 rounded-xl border border-[#2B2D31] bg-[#141518] p-4">
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-[#F2F3F5]">
                    Allow Public Registration
                  </div>
                  <p className="mt-0.5 text-xs leading-relaxed text-[#80848E]">
                    When OFF, only people with a valid invite link (<code className="font-mono text-[#B5BAC1]">?invite=CODE</code>) can create an account.
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={Boolean(overview?.allowPublicRegistration)}
                  aria-label="Toggle public registration"
                  disabled={togglingConfig || !overview}
                  onClick={() => void handleTogglePublicRegistration()}
                  className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] ${
                    overview?.allowPublicRegistration ? 'bg-[#23A55A]' : 'bg-[#2B2D31]'
                  }`}
                >
                  <span
                    className={`inline-block h-4 w-4 rounded-full bg-white transition-transform ${
                      overview?.allowPublicRegistration ? 'translate-x-6' : 'translate-x-1'
                    }`}
                  />
                </button>
              </div>

              {/* Generate Invite Code Form */}
              <form
                onSubmit={(e) => void handleCreateInvite(e)}
                className="space-y-3 rounded-xl border border-[#26282D] bg-[#141518] p-4"
              >
                <div className="text-sm font-semibold text-[#F2F3F5]">
                  Generate Invite Code
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
                  <div className="sm:col-span-5">
                    <label htmlFor="invite-label" className="mb-1 block text-[11px] font-medium text-[#949BA4]">
                      Label (optional)
                    </label>
                    <input
                      id="invite-label"
                      type="text"
                      value={label}
                      onChange={(e) => setLabel(e.target.value)}
                      maxLength={80}
                      placeholder="e.g. Friend beta"
                      className="h-9 w-full rounded-lg border border-[#2B2D31] bg-[#111214] px-3 text-xs text-[#F2F3F5] placeholder-[#6D717A] focus:border-[#5865F2] focus:outline-none"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label htmlFor="invite-max-uses" className="mb-1 block text-[11px] font-medium text-[#949BA4]">
                      Max Uses
                    </label>
                    <input
                      id="invite-max-uses"
                      type="number"
                      min={1}
                      max={1000}
                      value={maxUses}
                      onChange={(e) => setMaxUses(e.target.value)}
                      className="h-9 w-full rounded-lg border border-[#2B2D31] bg-[#111214] px-3 font-mono text-xs text-[#F2F3F5] focus:border-[#5865F2] focus:outline-none"
                    />
                  </div>
                  <div className="sm:col-span-3">
                    <label htmlFor="invite-expiry" className="mb-1 block text-[11px] font-medium text-[#949BA4]">
                      Expires
                    </label>
                    <select
                      id="invite-expiry"
                      value={expiresInDays}
                      onChange={(e) => setExpiresInDays(e.target.value)}
                      className="h-9 w-full rounded-lg border border-[#2B2D31] bg-[#111214] px-2.5 text-xs text-[#F2F3F5] focus:border-[#5865F2] focus:outline-none"
                    >
                      <option value="">Never</option>
                      <option value="7">In 7 days</option>
                      <option value="30">In 30 days</option>
                      <option value="90">In 90 days</option>
                    </select>
                  </div>
                  <div className="flex items-end sm:col-span-2">
                    <button
                      type="submit"
                      disabled={creatingInvite}
                      className="inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-lg bg-[#5865F2] px-3 text-xs font-semibold text-white transition-colors hover:bg-[#4752C4] disabled:opacity-50 whitespace-nowrap"
                    >
                      {creatingInvite ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      ) : (
                        <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                      <span>Create</span>
                    </button>
                  </div>
                </div>
              </form>

              {/* Invite Codes List */}
              <div className="space-y-2">
                <h3 className="text-xs font-semibold tracking-wide text-[#949BA4] uppercase">
                  Invite Codes
                </h3>
                {invites.length === 0 ? (
                  <p className="rounded-xl border border-[#26282D] bg-[#141518] px-4 py-6 text-center text-xs text-[#80848E]">
                    No invite codes yet. Generate one above to share a 1-click signup link.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {invites.map((invite) => {
                      const status = getInviteStatus(invite);
                      const isCopied = copiedCode === invite.code;
                      return (
                        <div
                          key={invite.code}
                          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#26282D] bg-[#141518] px-3.5 py-3"
                        >
                          <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <code className="select-all font-mono text-sm font-semibold tracking-wider text-[#F2F3F5]">
                                {invite.code}
                              </code>
                              <span
                                className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-medium ${status.className}`}
                              >
                                {status.label}
                              </span>
                              {invite.label && (
                                <span className="truncate text-xs text-[#B5BAC1]">
                                  {invite.label}
                                </span>
                              )}
                            </div>
                            <div className="flex flex-wrap items-center gap-2 text-[11px] text-[#80848E]">
                              <span className="font-mono tabular-nums">
                                {invite.usesCount} / {invite.maxUses} used
                              </span>
                              <span aria-hidden="true">·</span>
                              <span>Created {formatShortDate(invite.createdAt)}</span>
                              {invite.expiresAt && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span>Expires {formatShortDate(invite.expiresAt)}</span>
                                </>
                              )}
                            </div>
                          </div>

                          <div className="flex shrink-0 items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => void handleCopyInviteLink(invite.code)}
                              disabled={!status.active}
                              className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 whitespace-nowrap ${
                                isCopied
                                  ? 'border-[#23A55A]/50 bg-[#182B20] text-[#57F287]'
                                  : 'border-[#2B2D31] bg-[#1E1F22] text-[#DBDEE1] hover:bg-[#2B2D31] hover:text-white'
                              }`}
                            >
                              {isCopied ? (
                                <>
                                  <Check className="h-3.5 w-3.5" aria-hidden="true" />
                                  <span>Copied Link</span>
                                </>
                              ) : (
                                <>
                                  <Link2 className="h-3.5 w-3.5 text-[#9BA6FA]" aria-hidden="true" />
                                  <span>Copy Invite Link</span>
                                </>
                              )}
                            </button>

                            {!invite.revoked && (
                              <button
                                type="button"
                                onClick={() => void handleRevokeInvite(invite.code)}
                                disabled={revokingCode === invite.code}
                                aria-label={`Revoke ${invite.code}`}
                                title="Revoke invite code"
                                className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#2B2D31] bg-[#1E1F22] px-2.5 text-xs font-medium text-[#949BA4] transition-colors hover:border-[#DA373C]/50 hover:bg-[#2E1A1C] hover:text-[#F2797D] disabled:opacity-50 whitespace-nowrap"
                              >
                                <Ban className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>Revoke</span>
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </>
          ) : (
            /* Users & Usage Table */
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#949BA4]">
                <span>
                  {users.length} {users.length === 1 ? 'account' : 'accounts'} registered
                </span>
                <span className="font-mono tabular-nums">
                  Total talk time: {formatTalkDuration(totalServerSeconds)}
                </span>
              </div>

              <div className="overflow-x-auto rounded-xl border border-[#26282D] bg-[#141518]">
                <table className="w-full min-w-[560px] border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-[#232428] bg-[#111214]/70 text-[11px] font-semibold text-[#80848E]">
                      <th className="px-4 py-2.5">User</th>
                      <th className="px-3 py-2.5">Joined</th>
                      <th className="px-3 py-2.5 text-right">Calls</th>
                      <th className="px-3 py-2.5 text-right">Live 1</th>
                      <th className="px-3 py-2.5 text-right">Duplex 1</th>
                      <th className="px-4 py-2.5 text-right">Messages</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#232428]">
                    {users.map((u) => (
                      <tr key={u.id} className="hover:bg-[#1A1B1F]">
                        <td className="px-4 py-3 font-medium text-[#F2F3F5]">
                          <div className="flex items-center gap-2">
                            <span>{u.username}</span>
                            {u.role === 'admin' && (
                              <span className="rounded bg-[#5865F2]/20 px-1.5 py-0.5 text-[10px] font-medium text-[#C5CCFF]">
                                Admin
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-3 py-3 text-[#949BA4] whitespace-nowrap">
                          {formatShortDate(u.createdAt)}
                        </td>
                        <td className="px-3 py-3 text-right font-mono tabular-nums text-[#DBDEE1]">
                          {u.totalCalls}
                        </td>
                        <td className="px-3 py-3 text-right font-mono tabular-nums text-[#57F287]">
                          {formatTalkDuration(u.liveSeconds)}
                        </td>
                        <td className="px-3 py-3 text-right font-mono tabular-nums text-[#B4BDFF]">
                          {formatTalkDuration(u.duplexSeconds)}
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums text-[#DBDEE1]">
                          {u.messageCount.toLocaleString()}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
