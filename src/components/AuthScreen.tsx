import { AlertCircle, Loader2, Lock, ShieldCheck, UserPlus, Volume2 } from 'lucide-react';
import { useState } from 'react';
import { loginAccount, registerAccount } from '../utils/syncClient';
import type { AuthUser } from '../utils/syncClient';

interface AuthScreenProps {
  allowRegistration: boolean;
  hasUsers: boolean;
  onAuthenticated: (user: AuthUser) => void;
}

export function AuthScreen({
  allowRegistration,
  hasUsers,
  onAuthenticated,
}: AuthScreenProps) {
  const isFirstRunSetup = !hasUsers;
  const canRegister = isFirstRunSetup || allowRegistration;
  const [mode, setMode] = useState<'login' | 'register'>(isFirstRunSetup ? 'register' : 'login');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (submitting) return;
    setError(null);

    const trimmedUser = username.trim();
    if (!trimmedUser || !password) {
      setError('Enter both a username and password.');
      return;
    }

    if (mode === 'register') {
      if (trimmedUser.length < 3) {
        setError('Username must be at least 3 characters.');
        return;
      }
      if (password.length < 8) {
        setError('Password must be at least 8 characters.');
        return;
      }
      if (password !== confirmPassword) {
        setError('Passwords do not match.');
        return;
      }
    }

    setSubmitting(true);
    try {
      if (mode === 'register') {
        const res = await registerAccount(trimmedUser, password);
        onAuthenticated(res.user);
      } else {
        const res = await loginAccount(trimmedUser, password);
        onAuthenticated(res.user);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      data-testid="auth-screen"
      className="flex min-h-dvh items-center justify-center bg-[#111214] px-4 py-8 text-[#F2F3F5]"
    >
      <div className="w-full max-w-md rounded-2xl border border-[#26282D] bg-[#1A1B1E] p-6 shadow-2xl sm:p-7">
        {/* Brand Header */}
        <div className="flex flex-col items-center text-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-[#5865F2]/40 bg-[#5865F2]/15 text-[#9BA6FA]">
            <Volume2 className="h-6 w-6" aria-hidden="true" />
          </div>
          <h1 className="mt-3.5 text-xl font-semibold tracking-tight text-[#F2F3F5]">
            Vesper Voice
          </h1>
          <p className="mt-1 text-xs leading-relaxed text-[#949BA4]">
            {isFirstRunSetup
              ? 'Create the first account to initialize this server as Administrator.'
              : mode === 'register'
                ? 'Create an account to sync personas, chat history, and settings across devices.'
                : 'Sign in to access your synced personas, voice history, and settings.'}
          </p>
        </div>

        {/* Mode Switcher */}
        {canRegister && !isFirstRunSetup && (
          <div
            role="tablist"
            aria-label="Authentication mode"
            className="mt-5 grid grid-cols-2 rounded-xl border border-[#26282D] bg-[#141518] p-1 text-xs font-medium"
          >
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'login'}
              onClick={() => {
                setMode('login');
                setError(null);
              }}
              className={`rounded-lg py-2 transition-colors ${
                mode === 'login'
                  ? 'bg-[#2B2D31] text-[#F2F3F5]'
                  : 'text-[#80848E] hover:text-[#DBDEE1]'
              }`}
            >
              Sign In
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'register'}
              onClick={() => {
                setMode('register');
                setError(null);
              }}
              className={`rounded-lg py-2 transition-colors ${
                mode === 'register'
                  ? 'bg-[#2B2D31] text-[#F2F3F5]'
                  : 'text-[#80848E] hover:text-[#DBDEE1]'
              }`}
            >
              Create Account
            </button>
          </div>
        )}

        {isFirstRunSetup && (
          <div className="mt-4 flex items-center gap-2 rounded-xl border border-[#5865F2]/35 bg-[#5865F2]/10 px-3 py-2 text-xs text-[#C5CCFF]">
            <ShieldCheck className="h-4 w-4 shrink-0 text-[#9BA6FA]" aria-hidden="true" />
            <span>First-run bootstrap: this account automatically receives the Admin role.</span>
          </div>
        )}

        <form onSubmit={(e) => void handleSubmit(e)} className="mt-5 space-y-4">
          <div className="space-y-1.5">
            <label htmlFor="auth-username" className="block text-xs font-medium text-[#DBDEE1]">
              Username
            </label>
            <input
              id="auth-username"
              type="text"
              autoComplete="username"
              autoFocus
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="e.g. alex"
              maxLength={32}
              className="w-full rounded-xl border border-[#2B2D31] bg-[#111214] px-3.5 py-2.5 text-sm text-[#F2F3F5] placeholder-[#6D717A] transition-colors focus:border-[#5865F2] focus:outline-none"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="auth-password" className="block text-xs font-medium text-[#DBDEE1]">
              Password
            </label>
            <input
              id="auth-password"
              type="password"
              autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={mode === 'register' ? 'At least 8 characters' : 'Enter password'}
              maxLength={128}
              className="w-full rounded-xl border border-[#2B2D31] bg-[#111214] px-3.5 py-2.5 text-sm text-[#F2F3F5] placeholder-[#6D717A] transition-colors focus:border-[#5865F2] focus:outline-none"
            />
          </div>

          {mode === 'register' && (
            <div className="space-y-1.5">
              <label
                htmlFor="auth-confirm-password"
                className="block text-xs font-medium text-[#DBDEE1]"
              >
                Confirm Password
              </label>
              <input
                id="auth-confirm-password"
                type="password"
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Repeat password"
                maxLength={128}
                className="w-full rounded-xl border border-[#2B2D31] bg-[#111214] px-3.5 py-2.5 text-sm text-[#F2F3F5] placeholder-[#6D717A] transition-colors focus:border-[#5865F2] focus:outline-none"
              />
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-xl border border-[#DA373C]/50 bg-[#2E1A1C] px-3 py-2.5 text-xs text-[#F8D0D2]"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#F2797D]" aria-hidden="true" />
              <span>{error}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-[#5865F2] px-4 text-sm font-semibold text-white transition-colors hover:bg-[#4752C4] disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
          >
            {submitting ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : mode === 'register' ? (
              <UserPlus className="h-4 w-4" aria-hidden="true" />
            ) : (
              <Lock className="h-4 w-4" aria-hidden="true" />
            )}
            <span>
              {submitting
                ? mode === 'register'
                  ? 'Creating account...'
                  : 'Signing in...'
                : isFirstRunSetup
                  ? 'Create Admin Account'
                  : mode === 'register'
                    ? 'Create Account'
                    : 'Sign In'}
            </span>
          </button>
        </form>

        {!canRegister && (
          <p className="mt-4 text-center text-[11px] text-[#6D717A]">
            New signups are disabled by the server administrator.
          </p>
        )}
      </div>
    </div>
  );
}
