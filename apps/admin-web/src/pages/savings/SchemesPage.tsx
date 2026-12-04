import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  INTEREST_POSTING_FREQUENCIES, ROUNDING_MODES, SAVINGS_DAY_COUNT_BASES, SAVINGS_INTEREST_METHODS, savingsSchemeSchema,
} from '@cssl/shared-validation';
import { api } from '../../lib/api';
import { useErrorText, useFmt } from '../../lib/hooks';
import { applyServerErrors, fieldError, useZodForm } from '../../lib/form';
import { useAuth } from '../../stores/auth';
import { Alert, Badge, Button, Card, Checkbox, DataTable, Field, Input, Modal, PageHeader, Select, Textarea, useSuccess } from '../../components/ui';
import { useSavingsSchemes, type SavingsScheme } from './shared';

const ROUNDING_UNITS = ['0.01', '0.05', '0.10', '0.50', '1'] as const;

const DEFAULT_TERMS = {
  interestRate: '', interestMethod: 'DAILY_PRODUCT', dayCountBasis: 'ACT_365F', minBalanceFromDay: 10, postingFrequency: 'QUARTERLY',
  minInterestPosting: '1', roundingMode: 'HALF_UP', roundingUnit: '1', minOpeningBalance: '', minBalance: '', maxBalance: '',
  maxDepositPerTxn: '', maxWithdrawalPerTxn: '', maxWithdrawalsPerMonth: '', withdrawalApprovalAbove: '', interestOnClosure: true,
};

function SchemeForm({ scheme, onDone }: { scheme: SavingsScheme | null; onDone: () => void }) {
  const { t } = useTranslation();
  const success = useSuccess();
  const errorText = useErrorText();
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const blank = (v: string | number | null | undefined) => (v === null || v === undefined ? '' : v);
  const form = useZodForm(savingsSchemeSchema, scheme
    ? {
        code: scheme.code, name: scheme.name, nameGu: scheme.nameGu ?? '', description: scheme.description ?? '', status: scheme.status,
        terms: {
          ...scheme.terms, maxBalance: blank(scheme.terms.maxBalance), maxDepositPerTxn: blank(scheme.terms.maxDepositPerTxn),
          maxWithdrawalPerTxn: blank(scheme.terms.maxWithdrawalPerTxn), maxWithdrawalsPerMonth: blank(scheme.terms.maxWithdrawalsPerMonth),
          withdrawalApprovalAbove: blank(scheme.terms.withdrawalApprovalAbove),
        },
      }
    : { code: '', name: '', nameGu: '', description: '', status: 'ACTIVE', terms: DEFAULT_TERMS });
  const method = form.watch('terms.interestMethod');
  const onSubmit = form.handleSubmit(async (v) => {
    setError(null);
    try {
      if (scheme) await api.put(`/savings/schemes/${scheme.id}`, v);
      else await api.post('/savings/schemes', v);
      success(t('common:savedSuccessfully'));
      await qc.invalidateQueries({ queryKey: ['savings-schemes'] });
      onDone();
    } catch (e) {
      if (!applyServerErrors(form, e)) setError(errorText(e));
    }
  });
  const f = (k: string) => `terms.${k}`;
  const amount = (k: string, required = false, hint?: string) => (
    <Field label={t(`savings:terms.${k}`)} required={required} hint={hint} error={fieldError(form, f(k))}><Input inputMode="decimal" {...form.register(f(k))} /></Field>
  );
  return (
    <form onSubmit={onSubmit} className="space-y-4" noValidate>
      {error && <Alert tone="error">{error}</Alert>}
      {scheme && scheme.accountCount > 0 && <Alert tone="warning">{t('savings:termsSnapshotNote', { count: scheme.accountCount })}</Alert>}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Field label={t('common:code')} required error={fieldError(form, 'code')}><Input className="uppercase" {...form.register('code')} /></Field>
        <Field label={t('common:name')} required error={fieldError(form, 'name')}><Input {...form.register('name')} /></Field>
        <Field label={t('common:nameGu')} error={fieldError(form, 'nameGu')}><Input lang="gu" {...form.register('nameGu')} /></Field>
        <Field label={t('common:status')}><Select {...form.register('status')}><option value="ACTIVE">{t('common:statusActive')}</option><option value="INACTIVE">{t('common:statusInactive')}</option></Select></Field>
        <Field label={t('common:description')} className="sm:col-span-2"><Textarea rows={2} {...form.register('description')} /></Field>
      </div>
      <h3 className="text-sm font-semibold">{t('savings:interestSection')}</h3>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Field label={t('terms:interestRate')} required error={fieldError(form, f('interestRate'))} hint={t('savings:ratePerAnnum')}><Input inputMode="decimal" {...form.register(f('interestRate'))} /></Field>
        <Field label={t('savings:terms.interestMethod')}>
          <Select {...form.register(f('interestMethod'))}>{SAVINGS_INTEREST_METHODS.map((m) => <option key={m} value={m}>{t(`savings:methods.${m}`)}</option>)}</Select>
        </Field>
        {method === 'DAILY_PRODUCT' ? (
          <Field label={t('savings:terms.dayCountBasis')}>
            <Select {...form.register(f('dayCountBasis'))}>{SAVINGS_DAY_COUNT_BASES.map((b) => <option key={b} value={b}>{t(`savings:dayCount.${b}`)}</option>)}</Select>
          </Field>
        ) : (
          <Field label={t('savings:terms.minBalanceFromDay')} error={fieldError(form, f('minBalanceFromDay'))}>
            <Input type="number" min={1} max={31} {...form.register(f('minBalanceFromDay'), { valueAsNumber: true })} />
          </Field>
        )}
        <Field label={t('savings:terms.postingFrequency')}>
          <Select {...form.register(f('postingFrequency'))}>{INTEREST_POSTING_FREQUENCIES.map((p) => <option key={p} value={p}>{t(`savings:frequencies.${p}`)}</option>)}</Select>
        </Field>
        {amount('minInterestPosting', true, t('savings:minInterestPostingHint'))}
        <Field label={t('savings:terms.roundingMode')}>
          <Select {...form.register(f('roundingMode'))}>{ROUNDING_MODES.map((m) => <option key={m} value={m}>{t(`savings:roundingModes.${m}`)}</option>)}</Select>
        </Field>
        <Field label={t('savings:terms.roundingUnit')}>
          <Select {...form.register(f('roundingUnit'))}>{ROUNDING_UNITS.map((u) => <option key={u} value={u}>{u}</option>)}</Select>
        </Field>
        <div className="flex items-end"><Checkbox label={t('savings:terms.interestOnClosure')} {...form.register(f('interestOnClosure'))} /></div>
      </div>
      <h3 className="text-sm font-semibold">{t('savings:limitsSection')}</h3>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {amount('minOpeningBalance', true)}
        {amount('minBalance', true)}
        {amount('maxBalance', false, t('savings:blankNoLimit'))}
        {amount('maxDepositPerTxn', false, t('savings:blankNoLimit'))}
        {amount('maxWithdrawalPerTxn', false, t('savings:blankNoLimit'))}
        <Field label={t('savings:terms.maxWithdrawalsPerMonth')} hint={t('savings:blankNoLimit')} error={fieldError(form, f('maxWithdrawalsPerMonth'))}>
          <Input inputMode="numeric" {...form.register(f('maxWithdrawalsPerMonth'))} />
        </Field>
        {amount('withdrawalApprovalAbove', false, t('savings:approvalAboveHint'))}
      </div>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onDone}>{t('common:cancel')}</Button>
        <Button type="submit" loading={form.formState.isSubmitting}>{t('common:save')}</Button>
      </div>
    </form>
  );
}

export function SavingsSchemesPage() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const can = useAuth((s) => s.can);
  const schemes = useSavingsSchemes();
  const [editing, setEditing] = useState<SavingsScheme | null | 'new'>(null);
  const manage = can('savings.schemes.manage');
  return (
    <div>
      <PageHeader title={t('savings:schemes')} subtitle={t('savings:schemesSubtitle')} actions={manage && <Button onClick={() => setEditing('new')}>{t('savings:newScheme')}</Button>} />
      <Card>
        <DataTable<SavingsScheme>
          rows={schemes.data} loading={schemes.isLoading} rowKey={(s) => s.id} onRowClick={manage ? (s) => setEditing(s) : undefined}
          columns={[
            { key: 'c', header: t('common:code'), render: (s) => <span className="font-mono">{s.code}</span> },
            { key: 'n', header: t('common:name'), render: (s) => fmt.local(s.name, s.nameGu) },
            { key: 'r', header: t('terms:interestRate'), align: 'right', render: (s) => `${fmt.num(s.terms.interestRate, 2)}%` },
            { key: 'm', header: t('savings:terms.interestMethod'), render: (s) => t(`savings:methods.${s.terms.interestMethod}`) },
            { key: 'f', header: t('savings:terms.postingFrequency'), render: (s) => t(`savings:frequencies.${s.terms.postingFrequency}`) },
            { key: 'b', header: t('savings:terms.minBalance'), align: 'right', render: (s) => fmt.money(s.terms.minBalance) },
            { key: 'a', header: t('savings:accounts'), align: 'right', render: (s) => fmt.num(s.accountCount) },
            { key: 's', header: t('common:status'), render: (s) => <Badge tone={s.status === 'ACTIVE' ? 'green' : 'slate'}>{s.status === 'ACTIVE' ? t('common:statusActive') : t('common:statusInactive')}</Badge> },
          ]}
        />
      </Card>
      <Modal open={editing !== null} wide title={editing === 'new' ? t('savings:newScheme') : t('savings:editScheme')} onClose={() => setEditing(null)}>
        {editing !== null && <SchemeForm scheme={editing === 'new' ? null : editing} onDone={() => setEditing(null)} />}
      </Modal>
    </div>
  );
}
