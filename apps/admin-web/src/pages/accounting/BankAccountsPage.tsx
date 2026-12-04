import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';
import { zIfsc, zOptionalText, zText, zUuid } from '@cssl/shared-validation';
import { api } from '../../lib/api';
import { useFmt, useNotifyError } from '../../lib/hooks';
import { applyServerErrors, fieldError, useZodForm } from '../../lib/form';
import { useAuth } from '../../stores/auth';
import { Button, DataTable, Field, Input, Modal, PageHeader, Select, useSuccess } from '../../components/ui';
import { useBranches } from '../society/BranchesPage';
import { useAccounts } from './AccountsPage';

export interface BankAccount { id: string; branchId: string; glAccountId: string; bankName: string; bankBranch: string | null; accountNo: string; ifsc: string | null; accountType: string; status: string }

export const useBankAccounts = () => useQuery({ queryKey: ['bank-accounts'], queryFn: () => api.get<BankAccount[]>('/accounting/bank-accounts') });

const schema = z.object({
  branchId: zUuid,
  glAccountId: zUuid,
  bankName: zText(150),
  bankBranch: zOptionalText(150),
  accountNo: z.string().trim().regex(/^[0-9A-Z]{6,40}$/i, 'validation:accountNo'),
  ifsc: z.preprocess((v) => (v === '' ? null : v), zIfsc.nullable().optional()),
  accountType: z.enum(['CURRENT', 'SAVINGS', 'CASH_CREDIT', 'FIXED_DEPOSIT']),
});

export function BankAccountsPage() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const can = useAuth((s) => s.can);
  const qc = useQueryClient();
  const notifyError = useNotifyError();
  const success = useSuccess();
  const banks = useBankAccounts();
  const branches = useBranches();
  const accounts = useAccounts(true);
  const [open, setOpen] = useState(false);
  const form = useZodForm(schema, { branchId: '', glAccountId: '', bankName: '', bankBranch: '', accountNo: '', ifsc: '', accountType: 'CURRENT' });
  const bankGl = accounts.data?.filter((a) => a.group.code === 'AS_BANK');
  const onSubmit = form.handleSubmit(async (v) => {
    try {
      await api.post('/accounting/bank-accounts', v);
      success(t('common:savedSuccessfully'));
      setOpen(false);
      form.reset();
      await qc.invalidateQueries({ queryKey: ['bank-accounts'] });
    } catch (e) {
      if (!applyServerErrors(form, e)) notifyError(e);
    }
  });
  const branchName = (id: string) => { const b = branches.data?.find((x) => x.id === id); return b ? `${b.code} · ${fmt.local(b.name, b.nameGu)}` : ''; };
  return (
    <div>
      <PageHeader title={t('accounting:bankAccounts')} actions={can('bankAccounts.manage') && <Button onClick={() => setOpen(true)}>{t('accounting:newBankAccount')}</Button>} />
      <DataTable<BankAccount>
        rows={banks.data} loading={banks.isLoading} rowKey={(b) => b.id}
        columns={[
          { key: 'b', header: t('accounting:bankName'), render: (b) => <div>{b.bankName}<div className="text-xs text-slate-500">{b.bankBranch}</div></div> },
          { key: 'n', header: t('accounting:accountNo'), render: (b) => <span className="font-mono">{b.accountNo}</span> },
          { key: 'i', header: t('accounting:ifsc'), render: (b) => b.ifsc },
          { key: 't', header: t('accounting:accountType'), render: (b) => t(`accounting:accountTypes.${b.accountType}`) },
          { key: 'br', header: t('nav:branch'), render: (b) => branchName(b.branchId) },
          { key: 'gl', header: t('accounting:account'), render: (b) => { const a = accounts.data?.find((x) => x.id === b.glAccountId); return a ? `${a.code} · ${fmt.local(a.name, a.nameGu)}` : ''; } },
        ]}
      />
      <Modal open={open} title={t('accounting:newBankAccount')} onClose={() => setOpen(false)} wide>
        <form onSubmit={onSubmit} className="grid grid-cols-1 gap-3 sm:grid-cols-2" noValidate>
          <Field label={t('nav:branch')} required error={fieldError(form, 'branchId')}>
            <Select {...form.register('branchId')} placeholder={t('common:selectPlaceholder')}>{branches.data?.map((b) => <option key={b.id} value={b.id}>{b.code} · {fmt.local(b.name, b.nameGu)}</option>)}</Select>
          </Field>
          <Field label={t('accounting:glAccount')} required error={fieldError(form, 'glAccountId')}>
            <Select {...form.register('glAccountId')} placeholder={t('common:selectPlaceholder')}>{bankGl?.map((a) => <option key={a.id} value={a.id}>{a.code} · {fmt.local(a.name, a.nameGu)}</option>)}</Select>
          </Field>
          <Field label={t('accounting:bankName')} required error={fieldError(form, 'bankName')}><Input {...form.register('bankName')} /></Field>
          <Field label={t('accounting:bankBranch')}><Input {...form.register('bankBranch')} /></Field>
          <Field label={t('accounting:accountNo')} required error={fieldError(form, 'accountNo')}><Input {...form.register('accountNo')} /></Field>
          <Field label={t('accounting:ifsc')} error={fieldError(form, 'ifsc')}><Input className="uppercase" {...form.register('ifsc')} /></Field>
          <Field label={t('accounting:accountType')}>
            <Select {...form.register('accountType')}>{['CURRENT', 'SAVINGS', 'CASH_CREDIT', 'FIXED_DEPOSIT'].map((k) => <option key={k} value={k}>{t(`accounting:accountTypes.${k}`)}</option>)}</Select>
          </Field>
          <div className="sm:col-span-2 flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setOpen(false)}>{t('common:cancel')}</Button>
            <Button type="submit" loading={form.formState.isSubmitting}>{t('common:save')}</Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
