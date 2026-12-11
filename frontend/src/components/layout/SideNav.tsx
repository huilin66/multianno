import type { ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';

import { Legend } from '../ui/legend';
import { navStatusBar, navStatusText, type NavStatus } from './statusStyles';

const WIDTHS = {
  steps: 'w-[200px]',
  tree: 'w-64',
} as const;

export type SideNavWidth = keyof typeof WIDTHS;

/**
 * Fixed-width left navigation column.
 *
 * It always fills the height between the module header and footer; the module
 * itself must keep it outside its scroll container (see
 * doc/ui-layout-guidelines.md).
 */
export function SideNav({
  children,
  width = 'steps',
  className = '',
}: {
  children: ReactNode;
  width?: SideNavWidth;
  className?: string;
}) {
  return (
    <aside className={`flex h-full shrink-0 flex-col border-r border-border bg-muted/20 ${WIDTHS[width]} ${className}`}>
      {children}
    </aside>
  );
}

export function SideNavList({
  children,
  className = '',
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={`flex-1 overflow-y-auto p-3 custom-scrollbar ${className}`}>
      {children}
    </div>
  );
}

export function SideNavItem({
  label,
  step,
  icon,
  status = 'pending',
  active = false,
  disabled = false,
  onClick,
  trailing,
  className = '',
}: {
  key?: string | number;
  label: ReactNode;
  step?: number;
  icon?: ReactNode;
  status?: NavStatus;
  active?: boolean;
  disabled?: boolean;
  onClick?: () => void;
  trailing?: ReactNode;
  className?: string;
}) {
  const effectiveStatus: NavStatus = active ? 'current' : status;
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={`mb-0.5 flex w-full items-stretch overflow-hidden rounded-lg text-left transition-all disabled:cursor-default disabled:hover:bg-transparent ${
        active ? 'bg-primary/5' : 'hover:bg-muted'
      } ${className}`}
    >
      <span className={`my-1.5 ml-1 w-1 shrink-0 rounded-full transition-colors ${navStatusBar[effectiveStatus]}`} />
      <span className={`flex min-w-0 flex-1 items-center gap-2 px-3 py-2.5 text-xs transition-colors ${navStatusText[effectiveStatus]}`}>
        {step !== undefined && <span className="shrink-0 tabular-nums">{step}.</span>}
        {icon && <span className="shrink-0">{icon}</span>}
        <span className="truncate">{label}</span>
        {trailing && <span className="ml-auto flex shrink-0 items-center">{trailing}</span>}
      </span>
      {active && <ChevronRight className="my-auto mr-2 h-3 w-3 shrink-0 text-primary" />}
    </button>
  );
}

export function SideNavFooter({
  children,
  className = '',
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={`shrink-0 border-t border-border px-3 py-2.5 ${className}`}>
      {children}
    </div>
  );
}

export type SideNavLegendItem = {
  status: NavStatus;
  label: string;
};

/** Color legend pinned to the bottom of the navigation column. */
export function SideNavLegend({ items }: { items: SideNavLegendItem[] }) {
  return (
    <Legend
      items={items.map(({ status, label }) => ({
        color: navStatusBar[status],
        label,
      }))}
    />
  );
}
