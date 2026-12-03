import { createContext, useCallback, useContext, useMemo, useState } from 'react';
import type { ReactElement, ReactNode } from 'react';

import './Toast.css';

export type ToastKind = 'success' | 'error' | 'info';

export interface ToastItem {
  readonly id: string;
  readonly message: string;
  readonly kind: ToastKind;
}

interface ToastContextValue {
  readonly success: (message: string) => void;
  readonly error: (message: string) => void;
  readonly info: (message: string) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

/* How long a toast stays before it removes itself (S23 C6, 2026-11-24).
 * An error returns null: it stays until the operator closes it, because a failure that vanishes in
 * 3.2 s is easy to miss. Success and info are confirmations, so they still time out. Pure, so a test
 * can pin it without a DOM. */
export function autoDismissMs(kind: ToastKind): number | null {
  // The close button is the only way out of an error.
  return kind === 'error' ? null : 3200;
}

export function ToastProvider({ children }: { readonly children: ReactNode }): ReactElement {
  const [toasts, setToasts] = useState<readonly ToastItem[]>([]);

  const removeToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const addToast = useCallback((message: string, kind: ToastKind) => {
    const id = crypto.randomUUID();
    const item: ToastItem = { id, message, kind };
    setToasts((prev) => [...prev.slice(-3), item]); // keep maximum 4 toasts
    // Per-kind delay: null means no timer, so an error waits for its close button.
    const ms = autoDismissMs(kind);
    // Only timed kinds schedule their own removal.
    if (ms !== null) setTimeout(() => removeToast(id), ms);
  }, [removeToast]);

  const success = useCallback((msg: string) => addToast(msg, 'success'), [addToast]);
  const error = useCallback((msg: string) => addToast(msg, 'error'), [addToast]);
  const info = useCallback((msg: string) => addToast(msg, 'info'), [addToast]);

  const value = useMemo(() => ({ success, error, info }), [success, error, info]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className="toast-container" aria-live="polite" role="status">
        {toasts.map((toast) => (
          <div key={toast.id} className={`toast toast--${toast.kind}`}>
            <div className="toast__body">
              <span className="toast__icon" aria-hidden="true">
                {/* Plain marks, never emoji: they take the toast's text colour (noEmoji.test.ts). */}
                {toast.kind === 'success' ? '✓' : toast.kind === 'error' ? '!' : 'i'}
              </span>
              <span className="toast__message">{toast.message}</span>
            </div>
            <button
              type="button"
              className="toast__close"
              onClick={() => removeToast(toast.id)}
              aria-label="Dismiss notice"
            >
              ✕
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const context = useContext(ToastContext);
  if (!context) {
    // Fallback if rendered outside provider
    return {
      success: (msg: string) => console.log('[Toast Success]', msg),
      error: (msg: string) => console.error('[Toast Error]', msg),
      info: (msg: string) => console.info('[Toast Info]', msg),
    };
  }
  return context;
}
