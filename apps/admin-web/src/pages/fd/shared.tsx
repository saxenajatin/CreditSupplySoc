import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { fdOpenSchema } from '@cssl/shared-validation';
import { api, newIdempotencyKey } from '../../lib/api';
import { useErrorText, useFmt, type Paged } from '../../lib/hooks';
import { applyServerErrors, fieldError, useZodForm } from '../../lib/form';
import { Alert, Badge, Button, Field, Input, Select, Textarea, useSuccess } from '../../components/ui';
import { PaymentFields } from '../members/shared';

export type FdInterestType = 'CUMULATIVE' | 'NON_CUMULATIVE';

export interface FdTerms {
  interestTypes: FdInterestType[]; payoutFrequencies: string[]; payoutInterestMethod: string; cumulativeMethod: string; compoundingFrequency: string;
  brokenPeriod: string; dayCountBasis: string; roundingMode: string; roundingUnit: string; minAmount: string; maxAmount: string | null;
  amountMultiple: string | null; minTenureDays: number; maxTenureDays: number; rateSlabs: { minDays: number; ratePercent: string }[];
  seniorCitizenExtraRate: string | null; seniorCitizenAge: number; tdsApplicable: boolean; prematureAllowed: boolean; lockInDays: number;
  prematureRateBasis: string; capAtContractedRate: boolean; prematurePenaltyRate: string; minimumDaysForInterest: number; renewalAllowed: boolean;
}

export interface FdScheme {
  id: string; code: string; name: string; nameGu: string | null; description: string | null; status: 'ACTIVE' | 'INACTIVE'; terms: FdTerms; accountCount: number;
}

export interface FdAccountRow {
  id: string; accountNo: string | null; status: string; interestType: FdInterestType; payoutFrequency: string | null; principal: string;
  interestRate: string; openedDate: string; maturityDate: string; maturityAmount: string; balance: string; interestPayable: string; branchId: string;
  member: { id: string; memberNo: string | null; fullName: string; fullNameGu: string | null; mobile: string };
  scheme: { id: string; code: string; name: string; nameGu: string | null };
}

export interface FdPlan {
  maturityDate: string; tenureDaysTotal: number; ratePercent: string; totalInterest: string; maturityAmount: string; principal?: string;
  payouts: { payoutNo: number; date: string; interest: string }[];
}

export const useFdSchemes = () => useQuery({ queryKey: ['fd-schemes'], queryFn: () => api.get<FdScheme[]>('/fd/schemes') });

export function FdStatusBadge({ status }: { status: string }) {
  const { t } = useTranslation();
  const tone = status === 'ACTIVE' ? 'green' : status === 'MATURED' || status === 'PENDING_APPROVAL' ? 'amber' : status === 'REJECTED' ? 'red' : 'slate';
  return <Badge tone={tone}>{t(`fd:statuses.${status}`)}</Badge>;
}

/** "Cumulative" or "Interest payout · Quarterly". */
export function useInterestLabel() {
  const { t } = useTranslation();
  return (type: string, frequency: string | null) =>
    type === 'NON_CUMULATIVE' && frequency ? `${t(`fd:interestTypes.${type}`)} · ${t(`fd:payoutFrequencies.${frequency}`)}` : t(`fd:interestTypes.${type}`);
}

export const isoDate = (v: unknown) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
const AMOUNT = /^\d+(\.\d{1,2})?$/;
const INT = /^\d+$/;

export interface DepositFieldValues { schemeId: string; tenureMonths: unknown; tenureDays: unknown; interestType: string; payoutFrequency: unknown }

/** Scheme limits shown under the amount and tenure fields. */
export function useSchemeHints(tm: FdTerms | undefined) {
  const { t } = useTranslation();
  const fmt = useFmt();
  if (!tm) return { amount: undefined, tenure: undefined, summary: undefined };
  const rates = tm.rateSlabs.map((s) => Number(s.ratePercent));
  return {
    amount: [
      tm.maxAmount ? t('fd:amountRange', { min: fmt.money(tm.minAmount), max: fmt.money(tm.maxAmount) }) : t('fd:amountMin', { min: fmt.money(tm.minAmount) }),
      tm.amountMultiple ? t('fd:multipleOf', { amount: fmt.money(tm.amountMultiple) }) : null,
    ].filter(Boolean).join(' · '),
    tenure: t('fd:tenureRange', { min: fmt.num(tm.minTenureDays), max: fmt.num(tm.maxTenureDays) }),
    summary: t('fd:schemeSummary', {
      min: fmt.num(String(Math.min(...rates)), 2), max: fmt.num(String(Math.max(...rates)), 2),
      tenure: t('fd:tenureRange', { min: fmt.num(tm.minTenureDays), max: fmt.num(tm.maxTenureDays) }),
    }),
  };
}

/** Contracted rate, maturity and payouts for the entered deposit (server-side engine; nothing is stored). */
export function usePlanPreview(input: { memberId?: string; openingDate: string; principal: string } & DepositFieldValues, enabled: boolean) {
  const ok = enabled && !!input.memberId && !!input.schemeId && isoDate(input.openingDate) && AMOUNT.test(input.principal)
    && INT.test(String(input.tenureMonths ?? '')) && INT.test(String(input.tenureDays ?? ''))
    && (input.interestType === 'CUMULATIVE' || !!input.payoutFrequency);
  const body = ok
    ? {
        memberId: input.memberId, schemeId: input.schemeId, openingDate: input.openingDate, principal: input.principal,
        tenureMonths: Number(input.tenureMonths), tenureDays: Number(input.tenureDays), interestType: input.interestType,
        payoutFrequency: input.interestType === 'NON_CUMULATIVE' ? input.payoutFrequency : null,
      }
    : null;
  return useQuery({ queryKey: ['fd-preview', body], enabled: !!body, retry: false, queryFn: () => api.post<FdPlan>('/fd/preview', body) });
}

export function PlanSummary({ plan }: { plan: FdPlan }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  return (
    <div className="rounded-md border border-slate-200 bg-slate-50 p-3 text-sm">
      <div className="font-semibold">{t('fd:preview')}</div>
      <p>{t('fd:previewSummary', {
        rate: fmt.num(plan.ratePercent, 2), days: fmt.num(plan.tenureDaysTotal), maturity: fmt.date(plan.maturityDate),
        amount: fmt.money(plan.maturityAmount), interest: fmt.money(plan.totalInterest),
      })}</p>
      {plan.payouts.length > 0 && (
        <p className="mt-1 text-xs text-slate-600">{t('fd:previewPayouts', {
          count: plan.payouts.length,
          list: plan.payouts.slice(0, 6).map((p) => `${fmt.date(p.date)} ${fmt.money(p.interest)}`).join(', ') + (plan.payouts.length > 6 ? ' …' : ''),
        })}</p>
      )}
    </div>
  );
}

/** Scheme, tenure and interest-type fields shared by opening and renewal. `prefix` is '' or 'renewal.'. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function DepositFields({ form, prefix = '', scheme }: { form: any; prefix?: string; scheme: FdScheme | undefined }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const schemes = useFdSchemes();
  const hints = useSchemeHints(scheme?.terms);
  const f = (k: string) => `${prefix}${k}`;
  const interestType = form.watch(f('interestType')) as string;
  const types = scheme?.terms.interestTypes ?? ['CUMULATIVE', 'NON_CUMULATIVE'];
  const frequencies = scheme?.terms.payoutFrequencies ?? [];
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
      <Field label={t('fd:scheme')} required error={fieldError(form, f('schemeId'))}>
        <Select {...form.register(f('schemeId'))} placeholder={t('common:selectPlaceholder')}>
          {schemes.data?.filter((s) => s.status === 'ACTIVE').map((s) => <option key={s.id} value={s.id}>{s.code} · {fmt.local(s.name, s.nameGu)}</option>)}
        </Select>
      </Field>
      <Field label={t('fd:tenureMonths')} required error={fieldError(form, f('tenureMonths'))} hint={hints.tenure}>
        <Input inputMode="numeric" {...form.register(f('tenureMonths'))} />
      </Field>
      <Field label={t('fd:tenureDays')} required error={fieldError(form, f('tenureDays'))}>
        <Input inputMode="numeric" {...form.register(f('tenureDays'))} />
      </Field>
      <Field label={t('fd:interestType')} required error={fieldError(form, f('interestType'))}>
        <Select {...form.register(f('interestType'))}>
          {types.map((v) => <option key={v} value={v}>{t(`fd:interestTypes.${v}`)}</option>)}
        </Select>
      </Field>
      {interestType === 'NON_CUMULATIVE' && (
        <Field label={t('fd:payoutFrequency')} required error={fieldError(form, f('payoutFrequency'))}>
          <Select {...form.register(f('payoutFrequency'))} placeholder={t('common:selectPlaceholder')}>
            {frequencies.map((v) => <option key={v} value={v}>{t(`fd:payoutFrequencies.${v}`)}</option>)}
          </Select>
        </Field>
      )}
    </div>
  );
}

interface MemberOption { id: string; memberNo: string | null; fullName: string; fullNameGu: string | null; branchId: string }

/** Opening request with a live preview. With `memberId` the member is fixed (opened from the member page). */
export function OpenFdForm({ memberId, onDone }: { memberId?: string; onDone: (accountId?: string) => void }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const success = useSuccess();
  const errorText = useErrorText();
  const qc = useQueryClient();
  const schemes = useFdSchemes();
  const [key] = useState(newIdempotencyKey);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const form = useZodForm(fdOpenSchema, {
    memberId: memberId ?? '', schemeId: '', tenureMonths: '12', tenureDays: '0', interestType: 'CUMULATIVE', payoutFrequency: '',
    openingDate: new Date().toISOString().slice(0, 10), principal: '', payment: { paymentMode: 'CASH', bankAccountId: '', paymentRef: '' }, remarks: '',
  });
  const members = useQuery({
    queryKey: ['fd-member-search', search.trim().length >= 2 ? search.trim() : ''],
    enabled: !memberId,
    queryFn: () => api.get<Paged<MemberOption>>('/members', { q: search.trim().length >= 2 ? search.trim() : undefined, status: 'ACTIVE', pageSize: 50 }),
  });
  const fixed = useQuery({ queryKey: ['member', memberId], enabled: !!memberId, queryFn: () => api.get<MemberOption>(`/members/${memberId}`) });
  const selectedId = form.watch('memberId');
  const selected = fixed.data ?? members.data?.data.find((m) => m.id === selectedId);
  const scheme = schemes.data?.find((s) => s.id === form.watch('schemeId'));
  const hints = useSchemeHints(scheme?.terms);
  const v = form.watch();
  const preview = usePlanPreview({ ...v, memberId: selected?.id, principal: String(v.principal ?? '') } as never, !!scheme);

  const onSubmit = form.handleSubmit(async (values) => {
    setError(null);
    try {
      const r = await api.post<{ id: string; approval: { status: string } }>('/fd/accounts', values, key);
      success(r.approval.status === 'PENDING' ? t('common:submittedForApproval') : t('common:executedImmediately'));
      await Promise.all([qc.invalidateQueries({ queryKey: ['fd-accounts'] }), qc.invalidateQueries({ queryKey: ['approvals-count'] })]);
      onDone(r.id);
    } catch (e) {
      if (!applyServerErrors(form, e)) setError(errorText(e));
    }
  });

  return (
    <form onSubmit={onSubmit} className="space-y-3" noValidate>
      {error && <Alert tone="error">{error}</Alert>}
      {memberId ? (
        <Field label={t('terms:member')}><div className="text-sm font-medium">{selected ? `${selected.memberNo ?? ''} · ${fmt.local(selected.fullName, selected.fullNameGu)}` : '…'}</div></Field>
      ) : (
        <Field label={t('terms:member')} required error={fieldError(form, 'memberId')} hint={t('fd:memberSearchHint')}>
          <div className="space-y-2">
            <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t('nav:globalSearch')} aria-label={t('nav:globalSearch')} />
            <Select {...form.register('memberId')} placeholder={t('common:selectPlaceholder')}>
              {members.data?.data.map((m) => <option key={m.id} value={m.id}>{m.memberNo} · {fmt.local(m.fullName, m.fullNameGu)}</option>)}
            </Select>
          </div>
        </Field>
      )}
      <DepositFields form={form} scheme={scheme} />
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Field label={t('fd:principal')} required error={fieldError(form, 'principal')} hint={hints.amount}>
          <Input inputMode="decimal" {...form.register('principal')} />
        </Field>
        <Field label={t('fd:openingDate')} required error={fieldError(form, 'openingDate')}><Input type="date" {...form.register('openingDate')} /></Field>
      </div>
      {hints.summary && <Alert>{hints.summary}</Alert>}
      {preview.error && <Alert tone="error">{errorText(preview.error)}</Alert>}
      {preview.data && <PlanSummary plan={preview.data} />}
      <PaymentFields form={form} prefix="payment" branchId={selected?.branchId} />
      <Field label={t('common:remarks')}><Textarea {...form.register('remarks')} /></Field>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={() => onDone()}>{t('common:cancel')}</Button>
        <Button type="submit" loading={form.formState.isSubmitting}>{t('common:submit')}</Button>
      </div>
    </form>
  );
}
