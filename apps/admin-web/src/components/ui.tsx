import { forwardRef, useEffect, useRef, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import { CheckCircle2, ChevronLeft, ChevronRight, Info, Loader2, X, XCircle } from 'lucide-react';
import { api } from '../lib/api';
import { useToasts } from '../stores/ui';

// ── Buttons ────────────────────────────────────────────────────────────────
type Variant = 'primary' | 'secondary' | 'danger' | 'ghost';
const variants: Record<Variant, string> = {
  primary: 'bg-brand-600 text-white hover:bg-brand-700 disabled:bg-brand-500/50',
  secondary: 'bg-white text-slate-800 border border-slate-300 hover:bg-slate-50 disabled:opacity-50',
  danger: 'bg-red-600 text-white hover:bg-red-700 disabled:bg-red-400',
  ghost: 'text-slate-700 hover:bg-slate-100 disabled:opacity-50',
};

export function Button({ variant = 'primary', loading, className, children, disabled, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; loading?: boolean }) {
  return (
    <button
      {...rest}
      disabled={disabled || loading}
      className={clsx('inline-flex items-center justify-center gap-2 rounded-md px-3.5 py-2 text-sm font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500', variants[variant], className)}
    >
      {loading && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
      {children}
    </button>
  );
}

// ── Form fields ────────────────────────────────────────────────────────────
const inputCls = 'block rounded-md border border-slate-300 bg-white px-3 py-2 text-sm shadow-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500 disabled:bg-slate-100 aria-[invalid=true]:border-red-500';

/** Inputs fill their container unless the caller sets an explicit width (w-*, max-w-*). */
const widthCls = (className?: string) => (/(^|\s)(w-|max-w-)/.test(className ?? '') ? '' : 'w-full');

/** Label + control + translated error. Zod messages are i18n keys like `validation:mobile`. */
export function Field({ label, error, hint, required, children, className }: { label: ReactNode; error?: { message?: string; params?: Record<string, unknown> } | string; hint?: ReactNode; required?: boolean; children: ReactNode; className?: string }) {
  const { t } = useTranslation();
  const msg = typeof error === 'string' ? error : error?.message;
  return (
    <label className={clsx('block', className)}>
      <span className="mb-1 block text-sm font-medium text-slate-700">
        {label}
        {required && <span className="text-red-600"> *</span>}
      </span>
      {children}
      {hint && !msg && <span className="mt-1 block text-xs text-slate-500">{hint}</span>}
      {msg && <span className="mt-1 block text-xs text-red-600" role="alert">{msg.includes(':') ? t(msg, (typeof error === 'object' ? error.params : undefined) ?? {}) : msg}</span>}
    </label>
  );
}

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function Input({ className, ...rest }, ref) {
  return <input ref={ref} {...rest} className={clsx(inputCls, widthCls(className), className)} />;
});

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(function Textarea({ className, ...rest }, ref) {
  return <textarea ref={ref} rows={3} {...rest} className={clsx(inputCls, widthCls(className), className)} />;
});

export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement> & { placeholder?: string }>(function Select({ className, children, placeholder, ...rest }, ref) {
  return (
    <select ref={ref} {...rest} className={clsx(inputCls, widthCls(className), className)}>
      {placeholder !== undefined && <option value="">{placeholder}</option>}
      {children}
    </select>
  );
});

export const Checkbox = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement> & { label: ReactNode }>(function Checkbox({ label, className, ...rest }, ref) {
  return (
    <label className={clsx('flex items-start gap-2 text-sm text-slate-700', className)}>
      <input ref={ref} type="checkbox" {...rest} className="mt-0.5 h-4 w-4 rounded border-slate-300 text-brand-600 focus:ring-brand-500" />
      <span>{label}</span>
    </label>
  );
});

// ── Layout helpers ─────────────────────────────────────────────────────────
export function PageHeader({ title, subtitle, actions }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
      <div>
        <h1 className="text-xl font-bold text-slate-900">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-slate-600">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

export function Card({ title, actions, children, className }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={clsx('rounded-lg border border-slate-200 bg-white shadow-sm', className)}>
      {(title || actions) && (
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3">
          {title && <h2 className="text-base font-semibold text-slate-800">{title}</h2>}
          {actions}
        </header>
      )}
      <div className="p-4">{children}</div>
    </section>
  );
}

const badgeTones = {
  green: 'bg-green-100 text-green-800',
  amber: 'bg-amber-100 text-amber-800',
  red: 'bg-red-100 text-red-800',
  slate: 'bg-slate-100 text-slate-700',
  blue: 'bg-brand-100 text-brand-700',
};
export function Badge({ tone = 'slate', children }: { tone?: keyof typeof badgeTones; children: ReactNode }) {
  return <span className={clsx('inline-flex items-center rounded-full px-2 py-0.5 text-xs font-semibold', badgeTones[tone])}>{children}</span>;
}

export const statusTone = (s: string): keyof typeof badgeTones =>
  ['ACTIVE', 'APPROVED', 'POSTED', 'VERIFIED', 'OPEN'].includes(s) ? 'green'
    : ['PENDING', 'PENDING_APPROVAL', 'SUBMITTED', 'SUSPENDED', 'CLOSED_PERIOD', 'LOCKED'].includes(s) ? 'amber'
      : ['REJECTED', 'FAILED', 'DISABLED', 'DECEASED', 'REVERSED'].includes(s) ? 'red' : 'slate';

export function Spinner({ label }: { label?: string }) {
  const { t } = useTranslation();
  return (
    <div className="flex items-center gap-2 p-6 text-sm text-slate-500" role="status">
      <Loader2 className="h-4 w-4 animate-spin" /> {label ?? t('common:loading')}
    </div>
  );
}

export function Alert({ tone = 'info', children }: { tone?: 'info' | 'warning' | 'error' | 'success'; children: ReactNode }) {
  const cls = { info: 'bg-brand-50 text-brand-900 border-brand-100', warning: 'bg-amber-50 text-amber-900 border-amber-200', error: 'bg-red-50 text-red-800 border-red-200', success: 'bg-green-50 text-green-800 border-green-200' }[tone];
  // Error banners are announced by screen readers as soon as they appear.
  return <div role={tone === 'error' ? 'alert' : undefined} className={clsx('rounded-md border px-3 py-2 text-sm', cls)}>{children}</div>;
}

// ── Table with pagination ──────────────────────────────────────────────────
export interface Column<T> {
  key: string;
  header: ReactNode;
  render: (row: T) => ReactNode;
  className?: string;
  align?: 'right';
}

export function DataTable<T>({ columns, rows, loading, empty, rowKey, onRowClick, page, pageSize, total, onPage }: {
  columns: Column<T>[];
  rows: T[] | undefined;
  loading?: boolean;
  empty?: ReactNode;
  rowKey: (r: T) => string;
  onRowClick?: (r: T) => void;
  page?: number;
  pageSize?: number;
  total?: number;
  onPage?: (p: number) => void;
}) {
  const { t } = useTranslation();
  const pages = total !== undefined && pageSize ? Math.max(1, Math.ceil(total / pageSize)) : 1;
  return (
    <div className="overflow-hidden rounded-lg border border-slate-200 bg-white">
      <div className="overflow-x-auto">
        <table className="min-w-full divide-y divide-slate-200 text-sm">
          <thead className="bg-slate-50">
            <tr>
              {columns.map((c) => (
                <th key={c.key} scope="col" className={clsx('whitespace-nowrap px-3 py-2 text-left text-xs font-semibold uppercase tracking-wide text-slate-600', c.align === 'right' && 'text-right', c.className)}>
                  {c.header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {loading && (
              <tr><td colSpan={columns.length}><Spinner /></td></tr>
            )}
            {!loading && rows?.length === 0 && (
              <tr><td colSpan={columns.length} className="px-3 py-8 text-center text-slate-500">{empty ?? t('common:noData')}</td></tr>
            )}
            {!loading && rows?.map((r) => (
              <tr key={rowKey(r)} onClick={onRowClick ? () => onRowClick(r) : undefined} className={clsx(onRowClick && 'cursor-pointer hover:bg-brand-50')}>
                {columns.map((c) => (
                  <td key={c.key} className={clsx('px-3 py-2 align-top', c.align === 'right' && 'num text-right whitespace-nowrap', c.className)}>{c.render(r)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {onPage && total !== undefined && total > 0 && (
        <div className="flex items-center justify-between border-t border-slate-100 px-3 py-2 text-sm text-slate-600">
          <span>{t('common:totalRecords', { count: total })}</span>
          <div className="flex items-center gap-2">
            <Button variant="ghost" disabled={(page ?? 1) <= 1} onClick={() => onPage((page ?? 1) - 1)} aria-label={t('common:previous')}><ChevronLeft className="h-4 w-4" /></Button>
            <span>{t('common:pageOf', { page: page ?? 1, pages })}</span>
            <Button variant="ghost" disabled={(page ?? 1) >= pages} onClick={() => onPage((page ?? 1) + 1)} aria-label={t('common:next')}><ChevronRight className="h-4 w-4" /></Button>
          </div>
        </div>
      )}
    </div>
  );
}

// ── Modal ──────────────────────────────────────────────────────────────────
export function Modal({ open, title, onClose, children, footer, wide }: { open: boolean; title: ReactNode; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  const { t } = useTranslation();
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-slate-900/40 p-4 sm:items-center" role="dialog" aria-modal="true">
      <div className={clsx('w-full rounded-lg bg-white shadow-xl', wide ? 'max-w-3xl' : 'max-w-lg')}>
        <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
          <h2 className="text-base font-semibold">{title}</h2>
          <button onClick={onClose} className="rounded p-1 hover:bg-slate-100" aria-label={t('common:close')}><X className="h-4 w-4" /></button>
        </div>
        <div className="max-h-[70vh] overflow-y-auto p-4">{children}</div>
        {footer && <div className="flex flex-wrap justify-end gap-2 border-t border-slate-100 px-4 py-3">{footer}</div>}
      </div>
    </div>
  );
}

export function ConfirmDialog({ open, title, message, onConfirm, onClose, busy, tone = 'primary' }: { open: boolean; title?: ReactNode; message: ReactNode; onConfirm: () => void; onClose: () => void; busy?: boolean; tone?: 'primary' | 'danger' }) {
  const { t } = useTranslation();
  return (
    <Modal open={open} title={title ?? t('common:confirmTitle')} onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>{t('common:cancel')}</Button><Button variant={tone} loading={busy} onClick={onConfirm}>{t('common:confirm')}</Button></>}>
      <p className="text-sm text-slate-700">{message}</p>
    </Modal>
  );
}

// ── Tabs ───────────────────────────────────────────────────────────────────
export function Tabs<K extends string>({ tabs, value, onChange }: { tabs: { key: K; label: ReactNode }[]; value: K; onChange: (k: K) => void }) {
  return (
    <div className="mb-4 flex gap-1 overflow-x-auto border-b border-slate-200" role="tablist">
      {tabs.map((tab) => (
        <button key={tab.key} role="tab" aria-selected={value === tab.key} onClick={() => onChange(tab.key)}
          className={clsx('whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium', value === tab.key ? 'border-brand-600 text-brand-700' : 'border-transparent text-slate-600 hover:text-slate-900')}>
          {tab.label}
        </button>
      ))}
    </div>
  );
}

// ── Toasts ─────────────────────────────────────────────────────────────────
export function Toaster() {
  const { toasts, dismiss } = useToasts();
  return (
    <div className="pointer-events-none fixed bottom-4 right-4 z-[60] flex w-full max-w-sm flex-col gap-2" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={clsx('pointer-events-auto flex items-start gap-2 rounded-md px-3 py-2 text-sm shadow-lg', t.kind === 'error' ? 'bg-red-700 text-white' : t.kind === 'success' ? 'bg-green-700 text-white' : 'bg-slate-800 text-white')}>
          {t.kind === 'error' ? <XCircle className="mt-0.5 h-4 w-4 shrink-0" /> : t.kind === 'success' ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" /> : <Info className="mt-0.5 h-4 w-4 shrink-0" />}
          <span className="flex-1">{t.text}</span>
          <button onClick={() => dismiss(t.id)} aria-label="×"><X className="h-4 w-4" /></button>
        </div>
      ))}
    </div>
  );
}

// ── Protected images / files ───────────────────────────────────────────────
/** Images behind authentication: fetched with the bearer token and shown as an object URL. */
export function AuthImage({ fileId, alt, className }: { fileId: string | null | undefined; alt: string; className?: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let revoked = false;
    let current: string | null = null;
    if (fileId) {
      api.blobUrl(`/files/${fileId}`).then((u) => {
        if (revoked) URL.revokeObjectURL(u);
        else {
          current = u;
          setUrl(u);
        }
      }).catch(() => setUrl(null));
    } else setUrl(null);
    return () => {
      revoked = true;
      if (current) URL.revokeObjectURL(current);
    };
  }, [fileId]);
  if (!url) return <div className={clsx('bg-slate-100', className)} aria-label={alt} />;
  return <img src={url} alt={alt} className={className} />;
}

export function FileButton({ label, accept, purpose, onUploaded, onError }: { label: ReactNode; accept: string; purpose: string; onUploaded: (f: { id: string; originalName: string }) => void; onError: (e: unknown) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const { t } = useTranslation();
  return (
    <>
      <input ref={ref} type="file" accept={accept} className="hidden" onChange={async (e) => {
        const f = e.target.files?.[0];
        e.target.value = '';
        if (!f) return;
        setBusy(true);
        try {
          onUploaded(await api.upload(f, purpose));
        } catch (err) {
          onError(err);
        } finally {
          setBusy(false);
        }
      }} />
      <Button type="button" variant="secondary" loading={busy} onClick={() => ref.current?.click()}>{busy ? t('common:uploading') : label}</Button>
    </>
  );
}

export function useSuccess() {
  const push = useToasts((s) => s.push);
  return (text: string) => push('success', text);
}

export function DescList({ items }: { items: [ReactNode, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-1 gap-x-6 gap-y-3 text-sm sm:grid-cols-2 lg:grid-cols-3">
      {items.map(([k, v], i) => (
        <div key={i}>
          <dt className="text-xs font-medium uppercase tracking-wide text-slate-500">{k}</dt>
          <dd className="mt-0.5 text-slate-900">{v ?? '—'}</dd>
        </div>
      ))}
    </dl>
  );
}
