import { useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  LOAN_CATEGORIES, LOAN_COMPONENTS, LOAN_DOCUMENT_TYPES, LOAN_FREQUENCIES, LOAN_HOLIDAY_RULES, LOAN_INTEREST_COMPUTATIONS, LOAN_METHODS,
  LOAN_MONTH_END_RULES, LOAN_PART_PAYMENT_MODES, LOAN_PENAL_ACCRUE_FROM, LOAN_PENAL_TYPES, RD_ROUNDING_UNITS, ROUNDING_MODES, SAVINGS_DAY_COUNT_BASES,
  loanProductSchema, type LoanTerms,
} from '@cssl/shared-validation';
import { api } from '../../lib/api';
import { useErrorText, useFmt } from '../../lib/hooks';
import { applyServerErrors, fieldError, useZodForm } from '../../lib/form';
import { useAuth } from '../../stores/auth';
import { Alert, Badge, Button, Card, Checkbox, DataTable, Field, Input, Modal, PageHeader, Select, Textarea, useSuccess } from '../../components/ui';
import { useCategoryEnabled, useLoanProducts, useProductHint, type LoanProduct } from './shared';

const DEFAULT_TERMS = {
  repaymentFrequency: 'MONTHLY', method: 'REDUCING_BALANCE_EMI', interestComputation: 'PERIODIC_RATE', dayCountBasis: 'ACT_365F',
  roundingMode: 'HALF_UP', roundingUnit: '0.01', emiRoundingMode: 'HALF_UP', emiRoundingUnit: '0.01', monthEndRule: 'CLAMP', holidayRule: 'NONE',
  minRatePercent: '', maxRatePercent: '', minAmount: '', maxAmount: '', minInstallments: 1, maxInstallments: 60,
  processingFeePercent: '0', processingFeeFlat: '0', processingFeeMin: '', processingFeeMax: '', feeTaxPercent: '',
  allocationOrder: ['PENAL', 'CHARGES', 'INTEREST', 'PRINCIPAL'], graceDays: 0, penalType: 'NONE', penalRatePercent: '', penalFlatAmount: '',
  penalAccrueFrom: 'GRACE_END', allowAdvance: true, partPaymentAllowed: true, partPaymentMinAmount: '', partPaymentModes: ['REDUCE_TENURE', 'REDUCE_EMI'],
  foreclosureAllowed: true, foreclosureMinDays: 0, foreclosureChargePercent: '', foreclosureChargeFlat: '',
  minAgeYears: 18, maxAgeYears: '', minMembershipDays: 0, maxActiveLoans: '', shareMultipleLimit: '', maxRepaymentToIncomePercent: '',
  minGuarantors: 0, maxGuarantors: 2, maxGuaranteesPerMember: '', maxLoanToValuePercent: '', requiredDocuments: ['APPLICATION_FORM'],
};

const blank = (v: unknown) => (v === null || v === undefined ? '' : v);
const formTerms = (t: LoanTerms) => Object.fromEntries(Object.entries(t).map(([k, v]) => [k, blank(v)]));

function AllocationOrder({ value, onChange, error }: { value: string[]; onChange: (v: string[]) => void; error?: { message?: string } }) {
  const { t } = useTranslation();
  const move = (i: number, d: -1 | 1) => {
    const next = [...value];
    [next[i], next[i + d]] = [next[i + d], next[i]];
    onChange(next);
  };
  const missing = LOAN_COMPONENTS.filter((c) => !value.includes(c));
  return (
    <Field label={t('loans:terms.allocationOrder')} required error={error} hint={t('loans:allocationHint')} className="sm:col-span-3">
      <div className="flex flex-wrap items-center gap-2">
        {value.map((c, i) => (
          <span key={c} className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2 py-1 text-sm">
            <span className="text-slate-400">{i + 1}.</span> {t(`loans:components.${c}`)}
            <button type="button" className="px-1 text-slate-500 disabled:opacity-30" disabled={i === 0} onClick={() => move(i, -1)} aria-label={t('loans:moveUp')}>↑</button>
            <button type="button" className="px-1 text-slate-500 disabled:opacity-30" disabled={i === value.length - 1} onClick={() => move(i, 1)} aria-label={t('loans:moveDown')}>↓</button>
            {(c === 'PENAL' || c === 'CHARGES') && <button type="button" className="px-1 text-red-600" onClick={() => onChange(value.filter((x) => x !== c))} aria-label={t('common:remove')}>×</button>}
          </span>
        ))}
        {missing.map((c) => <Button key={c} type="button" variant="ghost" onClick={() => onChange([...value, c])}>+ {t(`loans:components.${c}`)}</Button>)}
      </div>
    </Field>
  );
}

function ProductForm({ product, onDone }: { product: LoanProduct | null; onDone: () => void }) {
  const { t } = useTranslation();
  const success = useSuccess();
  const errorText = useErrorText();
  const qc = useQueryClient();
  const enabled = useCategoryEnabled();
  const [error, setError] = useState<string | null>(null);
  const form = useZodForm(loanProductSchema, product
    ? { code: product.code, name: product.name, nameGu: product.nameGu ?? '', description: product.description ?? '', category: product.category, status: product.status, terms: formTerms(product.terms) }
    : { code: '', name: '', nameGu: '', description: '', category: 'PERSONAL', status: 'ACTIVE', terms: DEFAULT_TERMS });
  const w = (k: string) => form.watch(`terms.${k}` as never) as unknown;
  const inUse = !!product && product.accountCount > 0;
  const category = form.watch('category') as LoanProduct['category'];

  const onSubmit = form.handleSubmit(async (v) => {
    setError(null);
    try {
      if (product) await api.put(`/loans/products/${product.id}`, v);
      else await api.post('/loans/products', v);
      success(t('common:savedSuccessfully'));
      await qc.invalidateQueries({ queryKey: ['loan-products'] });
      onDone();
    } catch (e) {
      if (!applyServerErrors(form, e)) setError(errorText(e));
    }
  });

  const f = (k: string) => `terms.${k}`;
  const label = (k: string) => t(`loans:terms.${k}`);
  const text = (k: string, opts: { required?: boolean; hint?: ReactNode; mode?: 'decimal' | 'numeric' } = {}) => (
    <Field label={label(k)} required={opts.required} hint={opts.hint} error={fieldError(form, f(k))}>
      <Input inputMode={opts.mode ?? 'decimal'} {...form.register(f(k) as never)} />
    </Field>
  );
  const select = (k: string, values: readonly string[], ns: string) => (
    <Field label={label(k)} error={fieldError(form, f(k))}>
      <Select {...form.register(f(k) as never)}>{values.map((v) => <option key={v} value={v}>{ns ? t(`${ns}.${v}`) : v}</option>)}</Select>
    </Field>
  );
  const check = (k: string) => <div className="flex items-end"><Checkbox label={label(k)} {...form.register(f(k) as never)} /></div>;
  const multi = (k: string, values: readonly string[], ns: string) => {
    const selected = (w(k) as string[]) ?? [];
    return (
      <Field label={label(k)} error={fieldError(form, f(k))} className="sm:col-span-3">
        <div className="flex flex-wrap gap-3">
          {values.map((v) => (
            <Checkbox key={v} label={t(`${ns}.${v}`)} checked={selected.includes(v)}
              onChange={(e) => form.setValue(f(k) as never, (e.target.checked ? [...selected, v] : selected.filter((x) => x !== v)) as never, { shouldDirty: true })} />
          ))}
        </div>
      </Field>
    );
  };
  const section = (key: string, children: ReactNode, hint?: string) => (
    <fieldset className="space-y-2">
      <legend className="text-sm font-semibold">{t(`loans:sections.${key}`)}</legend>
      {hint && <p className="text-xs text-slate-600">{hint}</p>}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">{children}</div>
    </fieldset>
  );
  const noLimit = t('loans:blankNoLimit');
  const penalType = w('penalType') as string;

  return (
    <form onSubmit={onSubmit} className="space-y-4" noValidate>
      {error && <Alert tone="error">{error}</Alert>}
      <Alert>{t('loans:templateNote')}</Alert>
      {inUse && <Alert tone="warning">{t('loans:termsSnapshotNote', { count: product.accountCount })}</Alert>}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Field label={t('common:code')} required error={fieldError(form, 'code')}><Input className="uppercase" readOnly={inUse} {...form.register('code')} /></Field>
        <Field label={t('common:name')} required error={fieldError(form, 'name')}><Input {...form.register('name')} /></Field>
        <Field label={t('common:nameGu')} error={fieldError(form, 'nameGu')}><Input lang="gu" {...form.register('nameGu')} /></Field>
        <Field label={t('loans:category')} required error={fieldError(form, 'category')} hint={!enabled(category) ? t('loans:categoryDisabled') : undefined}>
          <Select {...form.register('category')}>{LOAN_CATEGORIES.map((c) => <option key={c} value={c}>{t(`loans:categories.${c}`)}</option>)}</Select>
        </Field>
        <Field label={t('common:status')}><Select {...form.register('status')}><option value="ACTIVE">{t('common:statusActive')}</option><option value="INACTIVE">{t('common:statusInactive')}</option></Select></Field>
        <Field label={t('common:description')}><Textarea rows={1} {...form.register('description')} /></Field>
      </div>

      {section('limits', <>
        {text('minAmount', { required: true })}
        {text('maxAmount', { hint: noLimit })}
        <div />
        {text('minRatePercent', { required: true })}
        {text('maxRatePercent', { required: true })}
        <div />
        {text('minInstallments', { required: true, mode: 'numeric' })}
        {text('maxInstallments', { required: true, mode: 'numeric' })}
      </>)}

      {section('schedule', <>
        {select('repaymentFrequency', LOAN_FREQUENCIES, 'loans:frequencies')}
        {select('method', LOAN_METHODS, 'loans:methods')}
        {select('interestComputation', LOAN_INTEREST_COMPUTATIONS, 'loans:interestComputations')}
        {w('interestComputation') === 'ACTUAL_DAYS' && select('dayCountBasis', SAVINGS_DAY_COUNT_BASES, 'savings:dayCount')}
        {select('roundingMode', ROUNDING_MODES, 'savings:roundingModes')}
        {select('roundingUnit', RD_ROUNDING_UNITS, '')}
        {select('emiRoundingMode', ROUNDING_MODES, 'savings:roundingModes')}
        {select('emiRoundingUnit', RD_ROUNDING_UNITS, '')}
        {select('monthEndRule', LOAN_MONTH_END_RULES, 'loans:monthEndRules')}
        {select('holidayRule', LOAN_HOLIDAY_RULES, 'loans:holidayRules')}
      </>, t('loans:scheduleHint'))}

      {section('fees', <>
        {text('processingFeePercent', { required: true })}
        {text('processingFeeFlat', { required: true })}
        {text('feeTaxPercent', { hint: t('loans:blankNone') })}
        {text('processingFeeMin', { hint: t('loans:blankNone') })}
        {text('processingFeeMax', { hint: noLimit })}
      </>)}

      {section('repayment', <>
        <AllocationOrder value={(w('allocationOrder') as string[]) ?? []} error={fieldError(form, f('allocationOrder'))}
          onChange={(v) => form.setValue(f('allocationOrder') as never, v as never, { shouldDirty: true, shouldValidate: true })} />
        {text('graceDays', { required: true, mode: 'numeric' })}
        {select('penalType', LOAN_PENAL_TYPES, 'loans:penalTypes')}
        {penalType !== 'NONE' && select('penalAccrueFrom', LOAN_PENAL_ACCRUE_FROM, 'loans:penalAccrueFrom')}
        {(penalType === 'RATE_ON_OVERDUE_PRINCIPAL' || penalType === 'RATE_ON_OVERDUE_INSTALLMENT') && text('penalRatePercent', { required: true })}
        {penalType === 'FLAT_PER_INSTALLMENT' && text('penalFlatAmount', { required: true })}
        {check('allowAdvance')}
      </>)}

      {section('prepayment', <>
        {check('partPaymentAllowed')}
        {!!w('partPaymentAllowed') && <>
          {text('partPaymentMinAmount', { hint: t('loans:blankNone') })}
          {multi('partPaymentModes', LOAN_PART_PAYMENT_MODES, 'loans:partPaymentModes')}
        </>}
        {check('foreclosureAllowed')}
        {!!w('foreclosureAllowed') && <>
          {text('foreclosureMinDays', { required: true, mode: 'numeric' })}
          {text('foreclosureChargePercent', { hint: t('loans:blankNone') })}
          {text('foreclosureChargeFlat', { hint: t('loans:blankNone') })}
        </>}
      </>)}

      {section('eligibility', <>
        {text('minAgeYears', { required: true, mode: 'numeric' })}
        {text('maxAgeYears', { mode: 'numeric', hint: noLimit })}
        {text('minMembershipDays', { required: true, mode: 'numeric' })}
        {text('maxActiveLoans', { mode: 'numeric', hint: noLimit })}
        {text('shareMultipleLimit', { hint: noLimit })}
        {text('maxRepaymentToIncomePercent', { hint: t('loans:blankNotChecked') })}
      </>)}

      {section('security', <>
        {text('minGuarantors', { required: true, mode: 'numeric' })}
        {text('maxGuarantors', { required: true, mode: 'numeric' })}
        {text('maxGuaranteesPerMember', { mode: 'numeric', hint: noLimit })}
        {category !== 'PERSONAL' && text('maxLoanToValuePercent', { required: true })}
        {multi('requiredDocuments', LOAN_DOCUMENT_TYPES, 'loans:documentTypes')}
      </>)}

      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onDone}>{t('common:cancel')}</Button>
        <Button type="submit" loading={form.formState.isSubmitting}>{t('common:save')}</Button>
      </div>
    </form>
  );
}

export function LoanProductsPage() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const can = useAuth((s) => s.can);
  const products = useLoanProducts();
  const enabled = useCategoryEnabled();
  const hint = useProductHint();
  const [editing, setEditing] = useState<LoanProduct | null | 'new'>(null);
  const manage = can('loans.products.manage');
  return (
    <div>
      <PageHeader title={t('loans:productsTitle')} subtitle={t('loans:productsSubtitle')} actions={manage && <Button onClick={() => setEditing('new')}>{t('loans:newProduct')}</Button>} />
      <Card>
        <DataTable<LoanProduct>
          rows={products.data} loading={products.isLoading} rowKey={(p) => p.id} onRowClick={manage ? (p) => setEditing(p) : undefined}
          columns={[
            { key: 'c', header: t('common:code'), render: (p) => <span className="font-mono">{p.code}</span> },
            { key: 'n', header: t('common:name'), render: (p) => fmt.local(p.name, p.nameGu) },
            {
              key: 'k', header: t('loans:category'), render: (p) => (
                <div>{t(`loans:categories.${p.category}`)}{!enabled(p.category) && <div><Badge tone="amber">{t('loans:disabledByFlag')}</Badge></div>}</div>
              ),
            },
            { key: 'h', header: t('loans:limits'), render: (p) => <div className="text-xs">{hint(p)}<div className="text-slate-500">{t(`loans:methods.${p.terms.method}`)}</div></div> },
            { key: 'a', header: t('loans:accounts'), align: 'right', render: (p) => fmt.num(p.accountCount) },
            { key: 's', header: t('common:status'), render: (p) => <Badge tone={p.status === 'ACTIVE' ? 'green' : 'slate'}>{p.status === 'ACTIVE' ? t('common:statusActive') : t('common:statusInactive')}</Badge> },
          ]}
        />
      </Card>
      <Modal open={editing !== null} wide title={editing === 'new' ? t('loans:newProduct') : t('loans:editProduct')} onClose={() => setEditing(null)}>
        {editing !== null && <ProductForm product={editing === 'new' ? null : editing} onDone={() => setEditing(null)} />}
      </Modal>
    </div>
  );
}
