import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { savingsOpenSchema } from '@cssl/shared-validation';
import { api, newIdempotencyKey } from '../../lib/api';
import { useErrorText, useFmt, type Paged } from '../../lib/hooks';
import { applyServerErrors, fieldError, useZodForm } from '../../lib/form';
import { Alert, Badge, Button, Field, Input, Select, Textarea, useSuccess } from '../../components/ui';
import { PaymentFields } from '../members/shared';

export interface SavingsTerms {
  interestRate: string; interestMethod: 'DAILY_PRODUCT' | 'MIN_BALANCE_MONTHLY'; dayCountBasis: string; minBalanceFromDay: number;
  postingFrequency: string; minInterestPosting: string; roundingMode: string; roundingUnit: string; minOpeningBalance: string;
  minBalance: string; maxBalance: string | null; maxDepositPerTxn: string | null; maxWithdrawalPerTxn: string | null;
  maxWithdrawalsPerMonth: number | null; withdrawalApprovalAbove: string | null; interestOnClosure: boolean;
}

export interface SavingsScheme {
  id: string; code: string; name: string; nameGu: string | null; description: string | null; status: 'ACTIVE' | 'INACTIVE';
  terms: SavingsTerms; accountCount: number;
}

export interface SavingsAccountRow {
  id: string; accountNo: string | null; status: string; freezeType: string | null; balance: string; openedDate: string; branchId: string;
  member: { id: string; memberNo: string | null; fullName: string; fullNameGu: string | null; mobile: string };
  scheme: { id: string; code: string; name: string; nameGu: string | null };
}

export const useSavingsSchemes = () => useQuery({ queryKey: ['savings-schemes'], queryFn: () => api.get<SavingsScheme[]>('/savings/schemes') });

export function SavingsStatusBadge({ status, freezeType }: { status: string; freezeType?: string | null }) {
  const { t } = useTranslation();
  const tone = status === 'ACTIVE' ? 'green' : status === 'FROZEN' || status === 'PENDING_APPROVAL' ? 'amber' : status === 'REJECTED' ? 'red' : 'slate';
  return <Badge tone={tone}>{t(`savings:statuses.${status}`)}{freezeType ? ` · ${t(`savings:freezeTypes.${freezeType}`)}` : ''}</Badge>;
}

interface MemberOption { id: string; memberNo: string | null; fullName: string; fullNameGu: string | null; branchId: string }

/** Account opening request. With `memberId` the member is fixed (opened from the member page). */
export function OpenAccountForm({ memberId, onDone }: { memberId?: string; onDone: (accountId?: string) => void }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const success = useSuccess();
  const errorText = useErrorText();
  const qc = useQueryClient();
  const schemes = useSavingsSchemes();
  const [key] = useState(newIdempotencyKey);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const form = useZodForm(savingsOpenSchema, {
    memberId: memberId ?? '', schemeId: '', openingDate: new Date().toISOString().slice(0, 10), openingDeposit: '',
    payment: { paymentMode: 'CASH', bankAccountId: '', paymentRef: '' }, remarks: '',
  });
  const members = useQuery({
    queryKey: ['savings-member-search', search.trim().length >= 2 ? search.trim() : ''],
    enabled: !memberId,
    queryFn: () => api.get<Paged<MemberOption>>('/members', { q: search.trim().length >= 2 ? search.trim() : undefined, status: 'ACTIVE', pageSize: 50 }),
  });
  const fixed = useQuery({ queryKey: ['member', memberId], enabled: !!memberId, queryFn: () => api.get<MemberOption>(`/members/${memberId}`) });
  const selectedId = form.watch('memberId');
  const selected = fixed.data ?? members.data?.data.find((m) => m.id === selectedId);
  const scheme = schemes.data?.find((s) => s.id === form.watch('schemeId'));

  const onSubmit = form.handleSubmit(async (v) => {
    setError(null);
    try {
      const r = await api.post<{ id: string; approval: { status: string } }>('/savings/accounts', v, key);
      success(r.approval.status === 'PENDING' ? t('common:submittedForApproval') : t('common:executedImmediately'));
      await Promise.all([qc.invalidateQueries({ queryKey: ['savings-accounts'] }), qc.invalidateQueries({ queryKey: ['approvals-count'] })]);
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
        <Field label={t('terms:member')} required error={fieldError(form, 'memberId')} hint={t('savings:memberSearchHint')}>
          <div className="space-y-2">
            <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t('nav:globalSearch')} aria-label={t('nav:globalSearch')} />
            <Select {...form.register('memberId')} placeholder={t('common:selectPlaceholder')}>
              {members.data?.data.map((m) => <option key={m.id} value={m.id}>{m.memberNo} · {fmt.local(m.fullName, m.fullNameGu)}</option>)}
            </Select>
          </div>
        </Field>
      )}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Field label={t('savings:scheme')} required error={fieldError(form, 'schemeId')}>
          <Select {...form.register('schemeId')} placeholder={t('common:selectPlaceholder')}>
            {schemes.data?.filter((s) => s.status === 'ACTIVE').map((s) => <option key={s.id} value={s.id}>{s.code} · {fmt.local(s.name, s.nameGu)}</option>)}
          </Select>
        </Field>
        <Field label={t('savings:openingDate')} required error={fieldError(form, 'openingDate')}><Input type="date" {...form.register('openingDate')} /></Field>
        <Field label={t('savings:openingDeposit')} required error={fieldError(form, 'openingDeposit')}
          hint={scheme ? t('savings:minOpeningHint', { amount: fmt.money(scheme.terms.minOpeningBalance) }) : undefined}>
          <Input inputMode="decimal" {...form.register('openingDeposit')} />
        </Field>
      </div>
      {scheme && (
        <Alert>{t('savings:schemeSummary', { rate: fmt.num(scheme.terms.interestRate, 2), frequency: t(`savings:frequencies.${scheme.terms.postingFrequency}`), minBalance: fmt.money(scheme.terms.minBalance) })}</Alert>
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
