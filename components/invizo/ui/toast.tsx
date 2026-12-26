"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

type Tone = "success" | "error";
/** Something the person can still take back, shown as long as the message. */
type Action = { label: string; run: () => void };
type Notify = (message: string, tone?: Tone, action?: Action) => void;

const ToastContext = createContext<Notify>(() => {});

/** Short confirmation after an action: `const notify = useToast()`. Errors stay longer and are read out at once. */
export const useToast = () => useContext(ToastContext);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<{ message: string; tone: Tone; id: number; action?: Action } | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const notify = useCallback<Notify>((message, tone = "success", action) => {
    window.clearTimeout(timer.current);
    setToast({ message, tone, id: Date.now(), action });
    timer.current = window.setTimeout(() => setToast(null), tone === "error" || action ? 8000 : 4000);
  }, []);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return (
    <ToastContext.Provider value={useMemo(() => notify, [notify])}>
      {children}
      <div aria-live={toast?.tone === "error" ? "assertive" : "polite"} role="status">
        {toast ? (
          <div key={toast.id} className="ui-toast" data-tone={toast.tone}>
            {toast.message}
            {toast.action ? (
              <button
                type="button"
                className="ui-toast-action"
                onClick={() => {
                  toast.action?.run();
                  setToast(null);
                }}
              >
                {toast.action.label}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    </ToastContext.Provider>
  );
}
