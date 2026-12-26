import { AlertTriangle, Loader2, RefreshCw, X } from 'lucide-react';
import { Component } from 'react';
import type { ErrorInfo, ReactNode } from 'react';
import {
  formatSafeRenderErrorMessage,
  isChunkLoadError,
  isChunkRecoveryActiveCall,
  tryAutoReloadForChunkError,
} from '../utils/chunkRecovery';

interface AppErrorBoundaryProps {
  children: ReactNode;
}

interface AppErrorBoundaryState {
  error: unknown | null;
  isReloading: boolean;
}

function reloadPage(): void {
  try {
    window.location.reload();
  } catch {
    // Ignore reload errors
  }
}

export class AppErrorBoundary extends Component<AppErrorBoundaryProps, AppErrorBoundaryState> {
  state: AppErrorBoundaryState = {
    error: null,
    isReloading: false,
  };

  static getDerivedStateFromError(error: unknown): Partial<AppErrorBoundaryState> {
    return { error };
  }

  componentDidCatch(error: unknown, _info: ErrorInfo): void {
    if (isChunkLoadError(error) && tryAutoReloadForChunkError()) {
      this.setState({ isReloading: true });
    }
  }

  render(): ReactNode {
    const { error, isReloading } = this.state;
    if (error === null) {
      return this.props.children;
    }

    if (isReloading) {
      return (
        <div
          role="status"
          aria-live="polite"
          className="flex h-dvh w-full items-center justify-center bg-[#111214] px-4 text-[#F2F3F5]"
        >
          <div className="flex items-center gap-3 rounded-2xl border border-white/[0.08] bg-[#1E1F22] px-5 py-3.5 shadow-[0_18px_48px_rgba(0,0,0,0.45)]">
            <Loader2 className="h-4 w-4 animate-spin text-[#9BA6FA]" aria-hidden="true" />
            <span className="text-sm font-medium tracking-tight text-[#F2F3F5]">
              Updating Vesper...
            </span>
          </div>
        </div>
      );
    }

    const chunkError = isChunkLoadError(error);

    return (
      <div className="flex h-dvh w-full items-center justify-center bg-[#111214] px-4 py-6 text-[#F2F3F5]">
        <div
          role="alert"
          className="w-full max-w-md rounded-2xl border border-white/[0.1] bg-[#1E1F22] p-6 text-center shadow-[0_20px_60px_rgba(0,0,0,0.55)]"
        >
          <div
            className={`mx-auto flex h-12 w-12 items-center justify-center rounded-2xl border ${
              chunkError
                ? 'border-[#5865F2]/35 bg-[#5865F2]/15 text-[#9BA6FA]'
                : 'border-[#DA373C]/35 bg-[#2A1719] text-[#F2797D]'
            }`}
          >
            {chunkError ? (
              <RefreshCw className="h-5 w-5" aria-hidden="true" />
            ) : (
              <AlertTriangle className="h-5 w-5" aria-hidden="true" />
            )}
          </div>

          <h1 className="mt-4 text-base font-semibold tracking-tight text-[#F2F3F5]">
            {chunkError ? 'Vesper was updated' : 'Something went wrong'}
          </h1>

          <p className="mt-2 text-xs leading-relaxed text-[#949BA4]">
            {chunkError
              ? 'A new version of Vesper was deployed while this tab was open. Reload to load the latest files.'
              : formatSafeRenderErrorMessage(error)}
          </p>

          <div className="mt-5 flex items-center justify-center">
            <button
              type="button"
              onClick={reloadPage}
              className="inline-flex h-9 items-center justify-center gap-1.5 rounded-full bg-[#5865F2] px-4 text-xs font-semibold text-white transition-colors hover:bg-[#4752C4] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2]"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Reload Vesper</span>
            </button>
          </div>
        </div>
      </div>
    );
  }
}

export interface LazyPanelErrorBoundaryProps {
  children: ReactNode;
  panelName?: string;
  onClose?: () => void;
  resetKey?: string | number;
  isOpen?: boolean;
}

interface LazyPanelErrorBoundaryState {
  error: unknown | null;
  isReloading: boolean;
  dismissed: boolean;
}

export class LazyPanelErrorBoundary extends Component<
  LazyPanelErrorBoundaryProps,
  LazyPanelErrorBoundaryState
> {
  state: LazyPanelErrorBoundaryState = {
    error: null,
    isReloading: false,
    dismissed: false,
  };

  private keydownAttached = false;

  static getDerivedStateFromError(error: unknown): Partial<LazyPanelErrorBoundaryState> {
    return { error, dismissed: false };
  }

  componentDidCatch(error: unknown, _info: ErrorInfo): void {
    if (isChunkLoadError(error) && tryAutoReloadForChunkError()) {
      this.setState({ isReloading: true });
    }
  }

  componentDidMount(): void {
    this.syncEscapeListener();
  }

  componentDidUpdate(prevProps: LazyPanelErrorBoundaryProps): void {
    const isNowClosed = this.props.isOpen === false;
    const wasClosed = prevProps.isOpen === false;

    if (isNowClosed && !wasClosed) {
      if (this.state.error !== null && !this.state.dismissed) {
        this.setState({ dismissed: true });
      }
      this.syncEscapeListener();
      return;
    }

    if (wasClosed && !isNowClosed && this.state.error !== null) {
      this.setState({ error: null, isReloading: false, dismissed: false });
      this.syncEscapeListener();
      return;
    }

    if (prevProps.resetKey !== this.props.resetKey && !isNowClosed && this.state.error !== null) {
      this.setState({ error: null, isReloading: false, dismissed: false });
      this.syncEscapeListener();
      return;
    }

    this.syncEscapeListener();
  }

  componentWillUnmount(): void {
    this.detachEscapeListener();
  }

  private isDialogVisible(): boolean {
    return (
      this.state.error !== null &&
      !this.state.isReloading &&
      !this.state.dismissed &&
      this.props.isOpen !== false
    );
  }

  private handleKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape' && this.isDialogVisible()) {
      event.preventDefault();
      this.handleClose();
    }
  };

  private syncEscapeListener(): void {
    const shouldAttach = this.isDialogVisible();
    if (shouldAttach && !this.keydownAttached) {
      window.addEventListener('keydown', this.handleKeyDown);
      this.keydownAttached = true;
    } else if (!shouldAttach && this.keydownAttached) {
      this.detachEscapeListener();
    }
  }

  private detachEscapeListener(): void {
    if (this.keydownAttached) {
      window.removeEventListener('keydown', this.handleKeyDown);
      this.keydownAttached = false;
    }
  }

  private handleClose = (): void => {
    this.setState({ dismissed: true });
    this.props.onClose?.();
  };

  render(): ReactNode {
    const { error, isReloading, dismissed } = this.state;
    if (error === null) {
      return this.props.children;
    }

    if (this.props.isOpen === false || dismissed) {
      return null;
    }

    if (isReloading) {
      return (
        <div
          role="status"
          aria-live="polite"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs"
        >
          <div className="flex items-center gap-3 rounded-2xl border border-white/[0.1] bg-[#1E1F22] px-5 py-3.5 text-[#F2F3F5] shadow-[0_20px_60px_rgba(0,0,0,0.6)]">
            <Loader2 className="h-4 w-4 animate-spin text-[#9BA6FA]" aria-hidden="true" />
            <span className="text-sm font-medium tracking-tight">Updating Vesper...</span>
          </div>
        </div>
      );
    }

    const chunkError = isChunkLoadError(error);
    const activeCall = isChunkRecoveryActiveCall();
    const title = chunkError
      ? this.props.panelName
        ? `Couldn't open ${this.props.panelName}`
        : 'Vesper was updated'
      : this.props.panelName
        ? `${this.props.panelName} hit an error`
        : 'Something went wrong';

    const message = chunkError
      ? activeCall
        ? 'Vesper updated in the background. Your call is still active—close this and reload after your call.'
        : 'Vesper updated in the background. Close this or reload now to load the latest files.'
      : activeCall
        ? 'Your call is still active—close this and reload after your call.'
        : formatSafeRenderErrorMessage(error);

    return (
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(event) => {
          if (event.target === event.currentTarget) {
            this.handleClose();
          }
        }}
        className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs"
      >
        <div className="w-full max-w-sm rounded-2xl border border-white/[0.1] bg-[#1E1F22] p-5 text-[#F2F3F5] shadow-[0_20px_60px_rgba(0,0,0,0.6)]">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div
                className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border ${
                  chunkError
                    ? 'border-[#5865F2]/35 bg-[#5865F2]/15 text-[#9BA6FA]'
                    : 'border-[#DA373C]/35 bg-[#2A1719] text-[#F2797D]'
                }`}
              >
                {chunkError ? (
                  <RefreshCw className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <AlertTriangle className="h-4 w-4" aria-hidden="true" />
                )}
              </div>
              <h2 className="text-sm font-semibold tracking-tight text-[#F2F3F5]">{title}</h2>
            </div>

            <button
              type="button"
              onClick={this.handleClose}
              aria-label="Close"
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[#949BA4] transition-colors hover:bg-white/[0.08] hover:text-white focus-visible:outline-2 focus-visible:outline-[#5865F2]"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>

          <p className="mt-3 text-xs leading-relaxed text-[#B5BAC1]">{message}</p>

          {!chunkError && activeCall && (
            <p className="mt-2 rounded-lg border border-white/[0.06] bg-black/25 px-2.5 py-1.5 text-[11px] leading-snug text-[#949BA4]">
              {formatSafeRenderErrorMessage(error, 140)}
            </p>
          )}

          <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              onClick={this.handleClose}
              className="inline-flex h-8 items-center justify-center rounded-full border border-white/[0.12] bg-white/[0.05] px-3.5 text-xs font-medium text-[#DBDEE1] transition-colors hover:bg-white/[0.1] hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2]"
            >
              Close
            </button>
            <button
              type="button"
              onClick={reloadPage}
              className="inline-flex h-8 items-center justify-center gap-1.5 rounded-full bg-[#5865F2] px-3.5 text-xs font-semibold text-white transition-colors hover:bg-[#4752C4] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2]"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Reload now</span>
            </button>
          </div>
        </div>
      </div>
    );
  }
}
