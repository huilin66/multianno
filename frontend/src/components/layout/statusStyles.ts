/**
 * Shared status tokens for module windows.
 *
 * Colors express state only; every colored value must also carry a text label.
 * Keep this file as the single source of truth for navigation states and
 * inline status text.
 */

export type NavStatus = 'current' | 'done' | 'pending' | 'required' | 'error';

/** Left indicator bar inside a navigation item. */
export const navStatusBar: Record<NavStatus, string> = {
  current: 'bg-primary',
  done: 'bg-emerald-400',
  pending: 'bg-muted-foreground/25',
  required: 'bg-red-400',
  error: 'bg-red-500',
};

/** Label styling for a navigation item. */
export const navStatusText: Record<NavStatus, string> = {
  current: 'font-semibold text-primary',
  done: 'font-medium text-foreground',
  pending: 'text-muted-foreground',
  required: 'text-muted-foreground',
  error: 'text-destructive',
};

/** Inline status text used in cards, summaries and hint rows. */
export const statusText = {
  success: 'text-emerald-600 dark:text-emerald-400',
  error: 'text-destructive',
  warning: 'text-amber-600 dark:text-amber-400',
  info: 'text-primary',
  muted: 'text-muted-foreground',
} as const;

export type StatusTone = keyof typeof statusText;
