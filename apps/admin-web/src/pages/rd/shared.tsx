import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { rdOpenSchema } from '@cssl/shared-validation';
import { api, newIdempotencyKey } from '../../lib/api';
import { useErrorText, useFmt, type Paged } from '../../lib/hooks';
import { applyServerErrors, fieldError, useZodForm } from '../../lib/form';
import { Alert, Badge, Button, Field, Input, Select, Textarea, useSuccess } from '../../components/ui';
import { PaymentFields } from '../members/shared';

export interface RdTerms {
  frequency: 'DAILY' | 'WEEKLY' | 'MONTHLY'; collectionWeekdays: number[]; dueDayOfMonth: number | null; monthEndRule: string; holidayRule: string;
  minInstallments: number; maxInstallments: number; minInstallmentAmount: string; maxInstallmentAmount: string | null; installmentMultiple: string | null;
  interestRate: string; interestMethod: string; compoundingFrequency: string; brokenPeriod: string; dayCountBasis: string; roundingMode: string;
  roundingUnit: string; maturityRule: string; maturityHolidayRule: string; allowAdvance: boolean; maxAdvanceInstallments: number | null;
  allowPartial: boolean; graceDays: number; lateFeeType: string; lateFeeValue: string | null; lateFeeCountFrom: string; lateFeeMonthCounting: string;
  lateFeeMax: string | null; missedThreshold: number; defaultMode: string; countLatePaidAsMissed: boolean; prematureAllowed: boolean;
  lockInMonths: number; prematureRateMode: string; prematureRateValue: string | null; noInterestBeforeMonths: number;
  prematurePenaltyPercent: string | null; penaltyBase: string;
}

export interface RdScheme {
  id: string; code: string; name: string; nameGu: string | null; description: string | null; status: 'ACTIVE' | 'INACTIVE';
  frequency: RdTerms['frequency']; terms: RdTerms; accountCount: number;
}

export interface RdAccountRow {
  id: string; accountNo: string | null; status: string; frequency: string; installmentAmount: string; installmentCount: number;
  paidInstallments: number; overdueInstallments: number; missedCount: number; isDefault: boolean; balance: string; openedDate: string;
  maturityDate: string | null; branchId: string;
  member: { id: string; memberNo: string | null; fullName: string; fullNameGu: string | null; mobile: string };
  scheme: { id: string; code: string; name: string; nameGu: string | null };
  agent: { id: string; fullName: string; fullNameGu: string | null } | null;
}

export interface RdAgent { id: string; username: string; fullName: string; fullNameGu: string | null }

export const useRdSchemes = () => useQuery({ queryKey: ['rd-schemes'], queryFn: () => api.get<RdScheme[]>('/rd/schemes') });
export const useRdAgents = (branchId: string | undefined) =>
  useQuery({ queryKey: ['rd-agents', branchId], enabled: !!branchId, queryFn: () => api.get<RdAgent[]>('/rd/agents', { branchId }) });

export function RdStatusBadge({ status, isDefault }: { status: string; isDefault?: boolean }) {
  const { t } = useTranslation();
  const tone = status === 'ACTIVE' ? 'green' : status === 'MATURED' || status === 'PENDING_APPROVAL' ? 'amber' : status === 'REJECTED' ? 'red' : 'slate';
  return (
    <span className="inline-flex flex-wrap gap-1">
      <Badge tone={tone}>{t(`rd:statuses.${status}`)}</Badge>
      {isDefault && <Badge tone="red">{t('rd:defaulter')}</Badge>}
    </span>
  );
}

export function installmentTone(status: string) {
  return status === 'PAID' ? 'green' : status === 'OVERDUE' ? 'red' : status === 'DUE' || status === 'PARTIAL' ? 'amber' : 'slate';
}

interface MemberOption { id: string; memberNo: string | null; fullName: string; fullNameGu: string | null; branchId: string }
interface Preview { firstDueDate: string; maturityDate: string; projectedMaturity: string; totalDeposits: string; installments: { dueDate: string }[] }

const AMOUNT = /^\d+(\.\d{1,2})?$/;

/** Opening request with a live schedule preview. With `memberId` the member is fixed (opened from the member page). */
export function OpenRdForm({ memberId, onDone }: { memberId?: string; onDone: (accountId?: string) => void }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const success = useSuccess();
  const errorText = useErrorText();
  const qc = useQueryClient();
  const schemes = useRdSchemes();
  const [key] = useState(newIdempotencyKey);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const form = useZodForm(rdOpenSchema, {
    memberId: memberId ?? '', schemeId: '', openingDate: new Date().toISOString().slice(0, 10), installmentAmount: '', installmentCount: '',
    agentUserId: '', initialDeposit: '0', payment: { paymentMode: 'CASH', bankAccountId: '', paymentRef: '' }, remarks: '',
  });
  const members = useQuery({
    queryKey: ['rd-member-search', search.trim().length >= 2 ? search.trim() : ''],
    enabled: !memberId,
    queryFn: () => api.get<Paged<MemberOption>>('/members', { q: search.trim().length >= 2 ? search.trim() : undefined, status: 'ACTIVE', pageSize: 50 }),
  });
  const fixed = useQuery({ queryKey: ['member', memberId], enabled: !!memberId, queryFn: () => api.get<MemberOption>(`/members/${memberId}`) });
  const selectedId = form.watch('memberId');
  const selected = fixed.data ?? members.data?.data.find((m) => m.id === selectedId);
  const scheme = schemes.data?.find((s) => s.id === form.watch('schemeId'));
  const agents = useRdAgents(selected?.branchId);

  const [openingDate, amount, count] = [form.watch('openingDate'), String(form.watch('installmentAmount') ?? ''), Number(form.watch('installmentCount'))];
  const previewInput = scheme && selected && AMOUNT.test(amount) && Number.isInteger(count) && count > 0 && /^\d{4}-\d{2}-\d{2}$/.test(openingDate)
    ? { schemeId: scheme.id, branchId: selected.branchId, openingDate, installmentAmount: amount, installmentCount: count }
    : null;
  const preview = useQuery({
    queryKey: ['rd-preview', previewInput],
    enabled: !!previewInput,
    retry: false,
    queryFn: () => api.post<Preview>('/rd/preview', previewInput),
  });

  const onSubmit = form.handleSubmit(async (v) => {
    setError(null);
    try {
      const r = await api.post<{ id: string; approval: { status: string } }>('/rd/accounts', v, key);
      success(r.approval.status === 'PENDING' ? t('common:submittedForApproval') : t('common:executedImmediately'));
      await Promise.all([qc.invalidateQueries({ queryKey: ['rd-accounts'] }), qc.invalidateQueries({ queryKey: ['approvals-count'] })]);
      onDone(r.id);
    } catch (e) {
      if (!applyServerErrors(form, e)) setError(errorText(e));
    }
  });

  const tm = scheme?.terms;
  const amountHint = tm && [
    tm.maxInstallmentAmount ? t('rd:amountRange', { min: fmt.money(tm.minInstallmentAmount), max: fmt.money(tm.maxInstallmentAmount) }) : t('rd:amountMin', { min: fmt.money(tm.minInstallmentAmount) }),
    tm.installmentMultiple ? t('rd:multipleOf', { amount: fmt.money(tm.installmentMultiple) }) : null,
  ].filter(Boolean).join(' · ');

  return (
    <form onSubmit={onSubmit} className="space-y-3" noValidate>
      {error && <Alert tone="error">{error}</Alert>}
      {memberId ? (
        <Field label={t('terms:member')}><div className="text-sm font-medium">{selected ? `${selected.memberNo ?? ''} · ${fmt.local(selected.fullName, selected.fullNameGu)}` : '…'}</div></Field>
      ) : (
        <Field label={t('terms:member')} required error={fieldError(form, 'memberId')} hint={t('rd:memberSearchHint')}>
          <div className="space-y-2">
            <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t('nav:globalSearch')} aria-label={t('nav:globalSearch')} />
            <Select {...form.register('memberId')} placeholder={t('common:selectPlaceholder')}>
              {members.data?.data.map((m) => <option key={m.id} value={m.id}>{m.memberNo} · {fmt.local(m.fullName, m.fullNameGu)}</option>)}
            </Select>
          </div>
        </Field>
      )}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Field label={t('rd:scheme')} required error={fieldError(form, 'schemeId')}>
          <Select {...form.register('schemeId')} placeholder={t('common:selectPlaceholder')}>
            {schemes.data?.filter((s) => s.status === 'ACTIVE').map((s) => <option key={s.id} value={s.id}>{s.code} · {fmt.local(s.name, s.nameGu)}</option>)}
          </Select>
        </Field>
        <Field label={t('rd:openingDate')} required error={fieldError(form, 'openingDate')}><Input type="date" {...form.register('openingDate')} /></Field>
        <Field label={t('rd:agent')} error={fieldError(form, 'agentUserId')}>
          <Select {...form.register('agentUserId')}>
            <option value="">{t('rd:noAgent')}</option>
            {agents.data?.map((u) => <option key={u.id} value={u.id}>{fmt.local(u.fullName, u.fullNameGu)}</option>)}
          </Select>
        </Field>
        <Field label={t('rd:installmentAmount')} required error={fieldError(form, 'installmentAmount')} hint={amountHint || undefined}>
          <Input inputMode="decimal" {...form.register('installmentAmount')} />
        </Field>
        <Field label={t('rd:installmentCount')} required error={fieldError(form, 'installmentCount')}
          hint={tm ? t('rd:installmentRange', { min: fmt.num(tm.minInstallments), max: fmt.num(tm.maxInstallments) }) : undefined}>
          <Input inputMode="numeric" {...form.register('installmentCount')} />
        </Field>
        <Field label={t('rd:initialDeposit')} required error={fieldError(form, 'initialDeposit')} hint={t('rd:initialDepositHint')}>
          <Input inputMode="decimal" {...form.register('initialDeposit')} />
        </Field>
      </div>
      {tm && <Alert>{t('rd:schemeSummary', { frequency: t(`rd:frequencies.${tm.frequency}`), rate: fmt.num(tm.interestRate, 2), count: t('rd:installmentRange', { min: fmt.num(tm.minInstallments), max: fmt.num(tm.maxInstallments) }) })}</Alert>}
      {preview.error && <Alert tone="error">{errorText(preview.error)}</Alert>}
      {preview.data && (
        <div className="rounded-md border border-slate-200 bg-slate-50 p-3 text-sm">
          <div className="font-semibold">{t('rd:preview')}</div>
          <p>{t('rd:previewSummary', { first: fmt.date(preview.data.firstDueDate), maturity: fmt.date(preview.data.maturityDate), deposits: fmt.money(preview.data.totalDeposits), amount: fmt.money(preview.data.projectedMaturity) })}</p>
          <p className="mt-1 text-xs text-slate-600">{t('rd:previewDates', { dates: preview.data.installments.slice(0, 6).map((i) => fmt.date(i.dueDate)).join(', ') + (preview.data.installments.length > 6 ? ' …' : '') })}</p>
        </div>
      )}
      <PaymentFields form={form} prefix="payment" branchId={selected?.branchId} />
      <Field label={t('common:remarks')}><Textarea {...form.register('remarks')} /></Field>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={() => onDone()}>{t('common:cancel')}</Button>
        <Button type="submit" loading={form.formState.isSubmitting}>{t('common:submit')}</Button>
      </div>
    </form>
  );
}
