/* ── Global Toast Notification Hook ── */

import { useState, useRef, useCallback, useEffect } from 'react';

export interface ToastState {
  id: number;
  message: string;
  tone: 'info' | 'error';
}

export type NotifyFn = (message: string, tone?: 'info' | 'error') => void;

export function useToast() {
  const [toast, setToast] = useState<ToastState | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout>>();

  const notify: NotifyFn = useCallback((message: string, tone: 'info' | 'error' = 'info') => {
    setToast({ id: Date.now(), message, tone });
    clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), 4000);
  }, []);

  const dismissToast = useCallback(() => {
    clearTimeout(toastTimerRef.current);
    setToast(null);
  }, []);

  useEffect(() => {
    return () => {
      clearTimeout(toastTimerRef.current);
    };
  }, []);

  return { toast, notify, dismissToast };
}
