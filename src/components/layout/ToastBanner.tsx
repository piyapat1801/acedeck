/* ── Global Toast Notification Banner ── */

import React from 'react';
import { X } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { ToastState } from '@/hooks/useToast';

export interface ToastBannerProps {
  toast: ToastState | null;
  onDismiss: () => void;
}

export const ToastBanner: React.FC<ToastBannerProps> = ({ toast, onDismiss }) => {
  if (!toast) return null;

  return (
    <div
      role={toast.tone === 'error' ? 'alert' : 'status'}
      aria-live={toast.tone === 'error' ? 'assertive' : 'polite'}
      aria-atomic="true"
      style={{ bottom: 'calc(1rem + env(safe-area-inset-bottom, 0px))' }}
      className={cn(
        'fixed right-4 z-[60] flex max-w-sm items-center gap-2 rounded-md border px-3.5 py-2.5 text-xs leading-normal',
        toast.tone === 'error'
          ? 'border-red-500/30 bg-zinc-950 text-red-300'
          : 'border-border bg-card text-foreground'
      )}
    >
      <span className="flex-1">{toast.message}</span>
      <button
        type="button"
        aria-label="ปิดการแจ้งเตือน"
        onClick={onDismiss}
        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
};
