/**
 * Thin wrapper around Sonner — keeps the same call signature as before
 * so no call sites need to change.
 *
 *   toast('Saved ✓')              → success (default)
 *   toast('Something failed', 'error')
 *   toast('FYI', 'info')
 */
import { toast as sonnerToast, Toaster } from 'sonner';

export type ToastType = 'success' | 'error' | 'info';

export const toast = (message: string, type: ToastType = 'success') => {
    if (type === 'error') sonnerToast.error(message);
    else if (type === 'info') sonnerToast(message);
    else sonnerToast.success(message);
};

/** Toast with a single action button, e.g. Undo. */
export const toastWithAction = (message: string, actionLabel: string, onAction: () => void) => {
    sonnerToast.success(message, { action: { label: actionLabel, onClick: onAction }, duration: 8000 });
};

export { Toaster as ToastContainer };
