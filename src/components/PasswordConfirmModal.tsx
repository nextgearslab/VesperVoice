import { AlertCircle, Loader2, Lock, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { formatMessageCount } from '../utils/captions';

export interface PasswordConfirmModalProps {
  isOpen: boolean;
  title: string;
  actionLabel: string;
  personaName: string;
  description?: string;
  messageCount?: number;
  destructive?: boolean;
  requirePassword?: boolean;
  error?: string | null;
  isSubmitting?: boolean;
  onConfirm: (password: string) => void | Promise<void>;
  onCancel: () => void;
}

export function PasswordConfirmModal({
  isOpen,
  title,
  actionLabel,
  personaName,
  description,
  messageCount,
  destructive = false,
  requirePassword = true,
  error = null,
  isSubmitting = false,
  onConfirm,
  onCancel,
}: PasswordConfirmModalProps) {
  const [password, setPassword] = useState('');
  const passwordInputRef = useRef<HTMLInputElement | null>(null);
  const backdropMouseDownRef = useRef(false);

  useEffect(() => {
    if (!isOpen) {
      setPassword('');
      return;
    }
    setPassword('');
    const timer = window.setTimeout(() => {
      if (requirePassword) {
        passwordInputRef.current?.focus();
      }
    }, 20);
    return () => window.clearTimeout(timer);
  }, [isOpen, requirePassword]);

  useEffect(() => {
    if (!isOpen || !error || !requirePassword) return;
    passwordInputRef.current?.focus();
    passwordInputRef.current?.select();
  }, [error, isOpen, requirePassword]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !isSubmitting) {
        onCancel();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, isSubmitting, onCancel]);

  if (!isOpen) return null;

  const canSubmit = !isSubmitting && (!requirePassword || password.length > 0);
  const hasMessageWarning =
    destructive && typeof messageCount === 'number' && Number.isFinite(messageCount) && messageCount > 0;

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!canSubmit) return;
    void onConfirm(password);
  };

  return (
    <div
      data-testid="password-confirm-backdrop"
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/75 p-3 backdrop-blur-[3px] sm:p-4"
      onMouseDown={(e) => {
        backdropMouseDownRef.current = e.target === e.currentTarget;
      }}
      onMouseUp={(e) => {
        const shouldClose = backdropMouseDownRef.current && e.target === e.currentTarget;
        backdropMouseDownRef.current = false;
        if (shouldClose && !isSubmitting) {
          onCancel();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="password-confirm-title"
        data-testid="password-confirm-modal"
        className="w-full max-w-md overflow-hidden rounded-2xl border border-[#2F323C] bg-elevated text-[#F2F3F5] shadow-[0_24px_60px_rgba(0,0,0,0.65)]"
      >
        <div className="flex items-start justify-between gap-3 border-b border-hairline bg-sidebar px-5 py-4">
          <div className="flex min-w-0 items-start gap-3">
            <div
              className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border ${
                destructive
                  ? 'border-[#DA373C]/45 bg-[#2E1719] text-[#F2797D]'
                  : 'border-[#5865F2]/45 bg-[#1B1F34] text-[#9BA6FA]'
              }`}
            >
              <Lock className="h-4 w-4" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h2
                id="password-confirm-title"
                className="truncate text-sm font-semibold text-[#F2F3F5] sm:text-base"
              >
                {title}
              </h2>
              <p className="mt-0.5 truncate text-xs text-[#949BA4]">
                Locked persona: <span className="font-semibold text-[#E3E5E8]">{personaName}</span>
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onCancel}
            disabled={isSubmitting}
            aria-label="Close confirmation dialog"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[#949BA4] transition-colors hover:bg-white/10 hover:text-white disabled:opacity-40"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 px-5 py-4">
          {description && (
            <p className="text-xs leading-relaxed text-[#B5BAC1]">{description}</p>
          )}

          {hasMessageWarning && (
            <div
              data-testid="password-confirm-warning"
              className="flex items-start gap-2 rounded-xl border border-[#DA373C]/45 bg-[#2A1618] px-3 py-2.5 text-xs text-[#F8D0D2]"
            >
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#F2797D]" aria-hidden="true" />
              <span>
                This will permanently remove{' '}
                <strong className="font-semibold text-white">
                  {formatMessageCount(messageCount!)} {messageCount === 1 ? 'message' : 'messages'}
                </strong>{' '}
                for <strong>{personaName}</strong>.
              </span>
            </div>
          )}

          {requirePassword && (
            <div className="space-y-1.5">
              <label
                htmlFor="persona-lock-password"
                className="block text-xs font-medium text-[#DBDEE1]"
              >
                Account Password
              </label>
              <input
                ref={passwordInputRef}
                id="persona-lock-password"
                type="password"
                autoComplete="current-password"
                value={password}
                disabled={isSubmitting}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter your password to confirm"
                data-testid="password-confirm-input"
                className="w-full rounded-lg border border-hairline bg-canvas px-3.5 py-2.5 text-sm text-[#F2F3F5] placeholder-[#6D717A] transition-colors focus:border-[#5865F2] focus:outline-none disabled:opacity-55"
              />
            </div>
          )}

          {error && (
            <p
              role="alert"
              data-testid="password-confirm-error"
              className="flex items-start gap-1.5 rounded-lg border border-[#DA373C]/45 bg-[#2A1719] px-3 py-2 text-xs text-[#F8D0D2]"
            >
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#F2797D]" aria-hidden="true" />
              <span>{error}</span>
            </p>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onCancel}
              disabled={isSubmitting}
              className="rounded-lg px-3.5 py-2 text-xs font-medium text-[#B5BAC1] transition-colors hover:bg-elevated-2 hover:text-white disabled:opacity-45"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!canSubmit}
              data-testid="password-confirm-submit"
              className={`inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-semibold text-white transition-colors disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white ${
                destructive
                  ? 'bg-[#DA373C] hover:bg-[#C12F34]'
                  : 'bg-[#5865F2] hover:bg-[#4752C4]'
              }`}
            >
              {isSubmitting && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
              <span>{isSubmitting ? 'Verifying...' : actionLabel}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
