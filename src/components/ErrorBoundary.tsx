import React from 'react';
import { AlertTriangle, RotateCcw, Trash2 } from 'lucide-react';
import { resetPersistedState } from '../utils/platform';

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { hasError: false, errorMessage: '' };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error?.message || 'Unexpected rendering error.'
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('[TruePhones] Uncaught UI error:', error, info.componentStack);
  }

  private handleReload = () => {
    window.location.reload();
  };

  private handleResetAndReload = async () => {
    await resetPersistedState();
    window.location.reload();
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="h-screen w-screen bg-studio-950 text-studio-100 flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-studio-900 border border-rose-500/40 rounded-2xl p-6 space-y-4 shadow-2xl">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-rose-500/15 border border-rose-500/40 flex items-center justify-center shrink-0">
              <AlertTriangle className="w-5 h-5 text-rose-400" />
            </div>
            <div>
              <h1 className="text-sm font-semibold text-studio-100">
                TruePhones Encountered an Error
              </h1>
              <p className="text-xs text-studio-400">
                The interface hit an unexpected state and was paused safely.
              </p>
            </div>
          </div>

          <pre className="text-[11px] font-mono text-rose-300 bg-studio-950 border border-studio-800 rounded-xl p-3 whitespace-pre-wrap break-words max-h-36 overflow-y-auto">
            {this.state.errorMessage}
          </pre>

          <div className="flex items-center gap-2 pt-1">
            <button
              type="button"
              onClick={this.handleReload}
              className="flex-1 flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold bg-cyan-500 text-studio-950 hover:bg-cyan-400 transition"
            >
              <RotateCcw className="w-3.5 h-3.5" /> Reload App
            </button>
            <button
              type="button"
              onClick={this.handleResetAndReload}
              className="flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium bg-studio-850 text-studio-200 border border-studio-700 hover:border-rose-500/50 hover:text-rose-200 transition"
            >
              <Trash2 className="w-3.5 h-3.5" /> Reset State &amp; Reload
            </button>
          </div>
        </div>
      </div>
    );
  }
}
