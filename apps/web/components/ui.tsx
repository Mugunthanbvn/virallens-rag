'use client';

import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { useEffect, useId, useRef } from 'react';

type IconProps = { className?: string };

const base = 'shrink-0';

function svg(path: React.ReactNode, className?: string, viewBox = '0 0 20 20') {
  return (
    <svg
      viewBox={viewBox}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={`${base} ${className ?? 'h-4 w-4'}`}
    >
      {path}
    </svg>
  );
}

export const Icon = {
  Plus: ({ className }: IconProps) => svg(<path d="M10 4v12M4 10h12" />, className),
  Upload: ({ className }: IconProps) => svg(<path d="M10 13V3M6 7l4-4 4 4M4 13v3h12v-3" />, className),
  Menu: ({ className }: IconProps) => svg(<path d="M3 6h14M3 10h14M3 14h14" />, className),
  Close: ({ className }: IconProps) => svg(<path d="M5 5l10 10M15 5L5 15" />, className),
  More: ({ className }: IconProps) =>
    svg(
      <>
        <circle cx="4.5" cy="10" r="1.2" fill="currentColor" stroke="none" />
        <circle cx="10" cy="10" r="1.2" fill="currentColor" stroke="none" />
        <circle cx="15.5" cy="10" r="1.2" fill="currentColor" stroke="none" />
      </>,
      className,
    ),
  File: ({ className }: IconProps) =>
    svg(<path d="M11 2.5H5.5a1 1 0 00-1 1v13a1 1 0 001 1h9a1 1 0 001-1V7m-4.5-4.5L15.5 7m-4.5-4.5V7h4.5" />, className),
  Chat: ({ className }: IconProps) =>
    svg(<path d="M4 4.5h12a1 1 0 011 1v7a1 1 0 01-1 1H9l-4 3v-3H4a1 1 0 01-1-1v-7a1 1 0 011-1z" />, className),
  Warning: ({ className }: IconProps) =>
    svg(<path d="M10 3.5l7 12.5H3L10 3.5zM10 8.5v3.5M10 14.2v.1" />, className),
  Info: ({ className }: IconProps) =>
    svg(
      <>
        <circle cx="10" cy="10" r="7" />
        <path d="M10 9v4.5M10 6.5v.1" />
      </>,
      className,
    ),
  Check: ({ className }: IconProps) => svg(<path d="M4.5 10.5l3.5 3.5 7.5-8" />, className),
  Send: ({ className }: IconProps) => svg(<path d="M10 16V4M5 9l5-5 5 5" />, className),
  Trash: ({ className }: IconProps) =>
    svg(<path d="M4 6h12M8 6V4h4v2M6 6l.7 10h6.6L14 6" />, className),
  ChevronDown: ({ className }: IconProps) => svg(<path d="M5.5 8l4.5 4.5L14.5 8" />, className),
  Back: ({ className }: IconProps) => svg(<path d="M12.5 4.5L7 10l5.5 5.5" />, className),
  Retry: ({ className }: IconProps) => svg(<path d="M4 10a6 6 0 1 0 2-4.5M4 3.5v3h3" />, className),
  Docs: ({ className }: IconProps) =>
    svg(<path d="M7 3.5h6l3 3v10H7zM13 3.5v3h3M4 6.5v10.5h9" />, className),
};

export function LogoMark({ className }: IconProps) {
  return (
    <span
      className={`inline-flex items-center justify-center rounded-lg bg-accent-700 text-white ${className ?? 'h-7 w-7'}`}
      aria-hidden="true"
    >
      <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={1.7} className="h-3/5 w-3/5">
        <path d="M6 3.5h5.5L15 7v9.5H6z" strokeLinejoin="round" />
        <path d="M8.5 10.5l1.6 1.6 3-3.3" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </span>
  );
}

export function Spinner({ className }: IconProps) {
  return (
    <svg viewBox="0 0 20 20" className={`animate-spin ${className ?? 'h-4 w-4'}`} aria-hidden="true">
      <circle cx="10" cy="10" r="7" fill="none" stroke="currentColor" strokeOpacity="0.2" strokeWidth="2.2" />
      <path d="M17 10a7 7 0 00-7-7" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
    </svg>
  );
}

/** Accessible modal dialog built on <dialog>, so focus trapping and Escape come for free. */
export function Modal({
  open,
  onClose,
  title,
  children,
  footer,
  wide,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
  wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
      className={`m-auto w-[calc(100%-2rem)] ${wide ? 'max-w-lg' : 'max-w-md'} rounded-xl border border-stone-200 bg-white p-0 text-stone-900 shadow-xl backdrop:bg-stone-900/40`}
    >
      {open && (
        <div className="p-5">
          <h2 id={titleId} className="text-base font-semibold text-stone-900">
            {title}
          </h2>
          <div className="mt-2 text-sm text-stone-700">{children}</div>
          {footer && <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">{footer}</div>}
        </div>
      )}
    </dialog>
  );
}

export function Button({
  variant = 'secondary',
  size = 'md',
  className,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'secondary' | 'danger' | 'ghost';
  size?: 'sm' | 'md';
}) {
  const v = {
    primary: 'bg-accent-700 text-white hover:bg-accent-800 shadow-xs',
    secondary: 'border border-stone-300 bg-white text-stone-800 hover:bg-stone-50 shadow-xs',
    danger: 'bg-red-700 text-white hover:bg-red-800 shadow-xs',
    ghost: 'text-stone-700 hover:bg-stone-100',
  }[variant];
  const s = size === 'sm' ? 'px-2.5 py-1.5 text-xs' : 'px-3.5 py-2 text-sm';
  return (
    <button
      type="button"
      {...props}
      className={`inline-flex items-center justify-center gap-1.5 rounded-lg font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${v} ${s} ${className ?? ''}`}
    />
  );
}

export type MenuItem = {
  label: string;
  onSelect: () => void;
  danger?: boolean;
  disabled?: boolean;
  /** Shown under a disabled item, to say why. */
  reason?: string;
};

/** A small actions menu (Radix): arrow keys, Escape, outside click, and it flips to stay on screen. */
export function MenuButton({
  label,
  items,
  side = 'bottom',
  buttonClassName,
  children,
}: {
  label: string;
  items: MenuItem[];
  side?: 'top' | 'bottom';
  buttonClassName?: string;
  children: React.ReactNode;
}) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger
        aria-label={label}
        title={label}
        className={`flex items-center justify-center rounded-md data-[state=open]:bg-stone-200/70 ${buttonClassName ?? 'h-8 w-8 text-stone-500 hover:bg-stone-200/70 hover:text-stone-800'}`}
      >
        {children}
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          side={side}
          align="end"
          sideOffset={4}
          collisionPadding={8}
          className="z-50 min-w-48 overflow-hidden rounded-lg border border-stone-200 bg-white py-1 shadow-lg"
        >
          {items.map((item) => (
            <DropdownMenu.Item
              key={item.label}
              disabled={item.disabled}
              onSelect={item.onSelect}
              className={`block w-full cursor-default px-3 py-2 text-left text-sm outline-none select-none data-disabled:cursor-not-allowed ${
                item.danger
                  ? 'text-red-700 data-highlighted:bg-red-50'
                  : 'text-stone-800 data-highlighted:bg-stone-100'
              }`}
            >
              <span className={item.disabled ? 'opacity-40' : undefined}>{item.label}</span>
              {item.disabled && item.reason && <span className="block text-xs text-stone-500">{item.reason}</span>}
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

/**
 * The right-hand panel for a passage or a document: a side panel on wide screens, a
 * full-screen sheet on phones. Escape closes it; the heading takes focus when `focusKey` changes.
 */
export function SidePanel({
  label,
  title,
  subtitle,
  focusKey,
  onClose,
  bodyRef,
  wide = false,
  children,
}: {
  label: string;
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  focusKey: string;
  onClose: () => void;
  bodyRef?: React.RefObject<HTMLDivElement | null>;
  wide?: boolean;
  children: React.ReactNode;
}) {
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    headingRef.current?.focus();
  }, [focusKey]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      // An open menu or popover handles its own Escape (and marks it handled).
      if (e.key === 'Escape' && !e.defaultPrevented && !document.querySelector('dialog[open]')) onClose();
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <aside
      aria-label={label}
      className={`fixed inset-0 z-40 flex flex-col bg-white lg:static lg:z-auto lg:w-[28rem] lg:shrink-0 lg:border-l lg:border-stone-200 ${wide ? 'xl:w-[36rem]' : 'xl:w-[32rem]'}`}
    >
      <header className="flex items-start gap-2 border-b border-stone-200 px-4 py-3">
        <button
          type="button"
          onClick={onClose}
          className="-ml-1 flex h-8 items-center gap-1 rounded-md px-1.5 text-sm text-stone-600 hover:bg-stone-100 lg:hidden"
        >
          <Icon.Back className="h-4 w-4" /> Back
        </button>
        <div className="min-w-0 flex-1 lg:pt-0.5">
          <h2 ref={headingRef} tabIndex={-1} className="truncate text-sm font-semibold text-stone-900 focus:outline-none">
            {title}
          </h2>
          {subtitle}
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label={`Close ${label.toLowerCase()}`}
          className="hidden h-8 w-8 items-center justify-center rounded-md text-stone-500 hover:bg-stone-100 hover:text-stone-800 lg:flex"
        >
          <Icon.Close className="h-4 w-4" />
        </button>
      </header>
      <div ref={bodyRef} className="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-5">
        {children}
      </div>
    </aside>
  );
}
