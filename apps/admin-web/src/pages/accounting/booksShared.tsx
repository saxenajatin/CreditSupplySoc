import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { useFmt } from '../../lib/hooks';
import { useAuth } from '../../stores/auth';
import { useUi } from '../../stores/ui';
import { Field, Input, Select } from '../../components/ui';

export interface FinancialYearRow { id: string; code: string; startDate: string; endDate: string; status: string }

export const todayIso = () => new Date().toISOString().slice(0, 10);

export function useFinancialYears() {
  const can = useAuth((s) => s.can);
  return useQuery({ queryKey: ['financial-years'], queryFn: () => api.get<FinancialYearRow[]>('/financial-years'), enabled: can('financialYears.view') });
}

/** Report period: defaults to the financial year selected in the top bar (up to today), editable by the user. */
export function usePeriod() {
  const fyId = useUi((s) => s.financialYearId);
  const fys = useFinancialYears();
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  useEffect(() => {
    const fy = fys.data?.find((f) => f.id === fyId);
    const today = todayIso();
    if (fy) {
      setFrom(fy.startDate);
      setTo(fy.endDate < today ? fy.endDate : today);
    } else if (!fys.isLoading && !from) {
      setFrom(`${today.slice(0, 4)}-${today.slice(5, 7)}-01`);
      setTo(today);
    }
  }, [fyId, fys.data]);
  return { from, to, setFrom, setTo, ready: !!from && !!to && from <= to };
}

export function PeriodFields({ period, single }: { period: ReturnType<typeof usePeriod>; single?: boolean }) {
  const { t } = useTranslation();
  return (
    <>
      {!single && <Field label={t('common:from')} className="w-auto"><Input type="date" className="w-auto" value={period.from} onChange={(e) => period.setFrom(e.target.value)} /></Field>}
      <Field label={single ? t('accounting:books.asOf') : t('common:to')} className="w-auto"><Input type="date" className="w-auto" value={period.to} onChange={(e) => period.setTo(e.target.value)} /></Field>
    </>
  );
}

/** Branch choice limited to the user's branches; "all" when the user may see more than one. */
export function BranchPicker({ value, onChange, allowAll = true, label }: { value: string | null; onChange: (v: string | null) => void; allowAll?: boolean; label?: string }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const me = useAuth((s) => s.me);
  return (
    <Field label={label ?? t('nav:branch')} className="w-auto">
      <Select className="w-auto" value={value ?? ''} onChange={(e) => onChange(e.target.value || null)}>
        {allowAll && (me?.allBranches || (me?.branches.length ?? 0) > 1) && <option value="">{t('common:allBranches')}</option>}
        {!allowAll && !value && <option value="">{t('common:selectPlaceholder')}</option>}
        {me?.branches.map((b) => <option key={b.id} value={b.id}>{b.code} · {fmt.local(b.name, b.nameGu)}</option>)}
      </Select>
    </Field>
  );
}

/** A debit-positive balance shown as "1,000.00 Dr" / "1,000.00 Cr". */
export function useBalance() {
  const { t } = useTranslation();
  const fmt = useFmt();
  return (v: string | null | undefined) => {
    if (v === null || v === undefined) return '—';
    const neg = v.startsWith('-');
    const abs = neg ? v.slice(1) : v;
    if (/^0(\.0+)?$/.test(abs)) return fmt.money('0');
    return `${fmt.money(abs)} ${neg ? t('accounting:books.cr') : t('accounting:books.dr')}`;
  };
}

/** Money that may be negative (deficit, net outflow): shown with a leading minus. */
export function useSignedMoney() {
  const fmt = useFmt();
  return (v: string | null | undefined) => (v && v.startsWith('-') ? `−${fmt.money(v.slice(1))}` : fmt.money(v));
}
