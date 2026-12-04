import { useTranslation } from 'react-i18next';
import { useFieldArray } from 'react-hook-form';
import { PAYMENT_MODES } from '@cssl/shared-validation';
import { fieldError, type AnyForm } from '../../lib/form';
import { Button, Field, Input, Select } from '../../components/ui';
import { useBankAccounts } from '../accounting/BankAccountsPage';

export interface MemberListRow {
  id: string; memberNo: string | null; applicationNo: string; fullName: string; fullNameGu: string | null; mobile: string; status: string;
  branchId: string; admissionDate: string | null; applicationDate: string; memberType: string; photoFileId: string | null;
  branch: { code: string; name: string; nameGu: string | null };
}

export function AddressFields({ form, prefix }: { form: AnyForm; prefix: string }) {
  const { t } = useTranslation();
  const f = (k: string) => `${prefix}.${k}`;
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
      <Field label={t('members:line1')} required error={fieldError(form, f('line1'))} className="sm:col-span-2"><Input {...form.register(f('line1'))} /></Field>
      <Field label={t('members:line2')}><Input {...form.register(f('line2'))} /></Field>
      <Field label={t('members:villageCity')} required error={fieldError(form, f('villageCity'))}><Input {...form.register(f('villageCity'))} /></Field>
      <Field label={t('members:taluka')}><Input {...form.register(f('taluka'))} /></Field>
      <Field label={t('members:district')} required error={fieldError(form, f('district'))}><Input {...form.register(f('district'))} /></Field>
      <Field label={t('members:state')} required error={fieldError(form, f('state'))}><Input {...form.register(f('state'))} /></Field>
      <Field label={t('members:pincode')} required error={fieldError(form, f('pincode'))}><Input inputMode="numeric" maxLength={6} {...form.register(f('pincode'))} /></Field>
    </div>
  );
}

export function NomineeFields({ form, name = 'nominees' }: { form: AnyForm; name?: string }) {
  const { t } = useTranslation();
  const arr = useFieldArray({ control: form.control, name });
  const values: { sharePercent?: string }[] = form.watch(name) ?? [];
  // Display-only total in basis points (integer) to avoid floating point.
  const totalBp = values.reduce((s, n) => {
    const m = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(String(n.sharePercent ?? '').trim());
    return s + (m ? Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0') || 0) : 0);
  }, 0);
  const total = `${Math.floor(totalBp / 100)}${totalBp % 100 ? `.${String(totalBp % 100).padStart(2, '0')}` : ''}`;
  return (
    <div className="space-y-3">
      {arr.fields.map((fld, i) => (
        <div key={fld.id} className="grid grid-cols-1 gap-3 rounded border border-slate-200 p-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field label={t('common:name')} required error={fieldError(form, `${name}.${i}.name`)}><Input {...form.register(`${name}.${i}.name`)} /></Field>
          <Field label={t('common:nameGu')}><Input lang="gu" {...form.register(`${name}.${i}.nameGu`)} /></Field>
          <Field label={t('members:relationship')} required error={fieldError(form, `${name}.${i}.relationship`)}><Input {...form.register(`${name}.${i}.relationship`)} /></Field>
          <Field label={t('members:sharePercent')} required error={fieldError(form, `${name}.${i}.sharePercent`)}><Input inputMode="decimal" {...form.register(`${name}.${i}.sharePercent`)} /></Field>
          <Field label={t('members:birthDate')} error={fieldError(form, `${name}.${i}.birthDate`)}><Input type="date" {...form.register(`${name}.${i}.birthDate`)} /></Field>
          <Field label={t('common:mobile')} error={fieldError(form, `${name}.${i}.mobile`)}><Input inputMode="numeric" {...form.register(`${name}.${i}.mobile`)} /></Field>
          <Field label={t('members:guardianName')} error={fieldError(form, `${name}.${i}.guardianName`)}><Input {...form.register(`${name}.${i}.guardianName`)} /></Field>
          <div className="flex items-end"><Button type="button" variant="ghost" onClick={() => arr.remove(i)}>{t('common:remove')}</Button></div>
        </div>
      ))}
      <div className="flex items-center justify-between">
        <Button type="button" variant="secondary" onClick={() => arr.append({ name: '', relationship: '', sharePercent: arr.fields.length ? '' : '100' })}>{t('members:addNominee')}</Button>
        {arr.fields.length > 0 && <span className={totalBp === 10000 ? 'text-sm text-green-700' : 'text-sm text-red-600'}>{t('members:nomineeTotal', { total })}</span>}
      </div>
    </div>
  );
}

export function PaymentFields({ form, prefix, branchId }: { form: AnyForm; prefix: string; branchId?: string }) {
  const { t } = useTranslation();
  const banks = useBankAccounts();
  const mode = form.watch(`${prefix}.paymentMode`);
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
      <Field label={t('terms:paymentMode')} required error={fieldError(form, `${prefix}.paymentMode`)}>
        <Select {...form.register(`${prefix}.paymentMode`)}>{PAYMENT_MODES.map((m) => <option key={m} value={m}>{t(`common:paymentModes.${m}`)}</option>)}</Select>
      </Field>
      {mode && mode !== 'CASH' && (
        <>
          <Field label={t('common:bankAccount')} required error={fieldError(form, `${prefix}.bankAccountId`)}>
            <Select {...form.register(`${prefix}.bankAccountId`)} placeholder={t('common:selectPlaceholder')}>
              {banks.data?.filter((b) => !branchId || b.branchId === branchId).map((b) => <option key={b.id} value={b.id}>{b.bankName} · {b.accountNo}</option>)}
            </Select>
          </Field>
          <Field label={t('common:paymentRef')} required error={fieldError(form, `${prefix}.paymentRef`)}><Input {...form.register(`${prefix}.paymentRef`)} /></Field>
        </>
      )}
    </div>
  );
}
