import { useState, type ReactNode } from 'react';
import { useFieldArray } from 'react-hook-form';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  FD_CUMULATIVE_METHODS, FD_INTEREST_TYPES, FD_PAYOUT_FREQUENCIES, FD_PAYOUT_METHODS, FD_PREMATURE_RATE_BASES, RD_BROKEN_PERIOD_METHODS,
  RD_COMPOUNDING_FREQUENCIES, RD_ROUNDING_UNITS, ROUNDING_MODES, SAVINGS_DAY_COUNT_BASES, fdSchemeSchema,
} from '@cssl/shared-validation';
import { api } from '../../lib/api';
import { useErrorText, useFmt } from '../../lib/hooks';
import { applyServerErrors, fieldError, useZodForm } from '../../lib/form';
import { useAuth } from '../../stores/auth';
import { Alert, Badge, Button, Card, Checkbox, DataTable, Field, Input, Modal, PageHeader, Select, Textarea, useSuccess } from '../../components/ui';
import { useFdSchemes, type FdScheme, type FdTerms } from './shared';

const DEFAULT_TERMS = {
  interestTypes: ['CUMULATIVE', 'NON_CUMULATIVE'], payoutFrequencies: ['MONTHLY', 'QUARTERLY'], payoutInterestMethod: 'DAY_COUNT',
  cumulativeMethod: 'COMPOUND', compoundingFrequency: 'QUARTERLY', brokenPeriod: 'FRACTIONAL_COMPOUND', dayCountBasis: 'ACT_365F',
  roundingMode: 'HALF_UP', roundingUnit: '0.01', minAmount: '', maxAmount: '', amountMultiple: '', minTenureDays: 7, maxTenureDays: 3650,
  rateSlabs: [{ minDays: 7, ratePercent: '' }], seniorCitizenExtraRate: '', seniorCitizenAge: 60, tdsApplicable: true, prematureAllowed: true,
  lockInDays: 7, prematureRateBasis: 'COMPLETED_TENURE_SLAB', capAtContractedRate: true, prematurePenaltyRate: '1', minimumDaysForInterest: 7,
  renewalAllowed: true,
};

const blank = (v: string | number | null | undefined) => (v === null || v === undefined ? '' : v);

function formTerms(t: FdTerms) {
  return { ...t, maxAmount: blank(t.maxAmount), amountMultiple: blank(t.amountMultiple), seniorCitizenExtraRate: blank(t.seniorCitizenExtraRate) };
}

function SchemeForm({ scheme, onDone }: { scheme: FdScheme | null; onDone: () => void }) {
  const { t } = useTranslation();
  const success = useSuccess();
  const errorText = useErrorText();
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const form = useZodForm(fdSchemeSchema, scheme
    ? { code: scheme.code, name: scheme.name, nameGu: scheme.nameGu ?? '', description: scheme.description ?? '', status: scheme.status, terms: formTerms(scheme.terms) }
    : { code: '', name: '', nameGu: '', description: '', status: 'ACTIVE', terms: DEFAULT_TERMS });
  const slabs = useFieldArray({ control: form.control, name: 'terms.rateSlabs' as never });
  const w = (k: string) => form.watch(`terms.${k}` as never) as unknown;
  const types = (w('interestTypes') as string[]) ?? [];
  const frequencies = (w('payoutFrequencies') as string[]) ?? [];
  const inUse = !!scheme && scheme.accountCount > 0;
  const slabError = fieldError(form, 'terms.rateSlabs') ?? fieldError(form, 'terms.rateSlabs.root');

  const onSubmit = form.handleSubmit(async (v) => {
    setError(null);
    try {
      if (scheme) await api.put(`/fd/schemes/${scheme.id}`, v);
      else await api.post('/fd/schemes', v);
      success(t('common:savedSuccessfully'));
      await qc.invalidateQueries({ queryKey: ['fd-schemes'] });
      onDone();
    } catch (e) {
      if (!applyServerErrors(form, e)) setError(errorText(e));
    }
  });

  const f = (k: string) => `terms.${k}`;
  const label = (k: string) => t(`fd:terms.${k}`);
  const text = (k: string, opts: { required?: boolean; hint?: ReactNode; mode?: 'decimal' | 'numeric' } = {}) => (
    <Field label={label(k)} required={opts.required} hint={opts.hint} error={fieldError(form, f(k))}>
      <Input inputMode={opts.mode ?? 'decimal'} {...form.register(f(k) as never)} />
    </Field>
  );
  const select = (k: string, values: readonly string[], ns: string) => (
    <Field label={label(k)} error={fieldError(form, f(k))}>
      <Select {...form.register(f(k) as never)}>{values.map((v) => <option key={v} value={v}>{t(`${ns}.${v}`)}</option>)}</Select>
    </Field>
  );
  const check = (k: string) => <div className="flex items-end"><Checkbox label={label(k)} {...form.register(f(k) as never)} /></div>;
  const multi = (k: string, values: readonly string[], selected: string[], ns: string) => (
    <Field label={label(k)} required error={fieldError(form, f(k))} className="sm:col-span-3">
      <div className="flex flex-wrap gap-3">
        {values.map((v) => (
          <Checkbox key={v} label={t(`${ns}.${v}`)} checked={selected.includes(v)}
            onChange={(e) => form.setValue(f(k) as never, (e.target.checked ? [...selected, v] : selected.filter((x) => x !== v)) as never, { shouldDirty: true })} />
        ))}
      </div>
    </Field>
  );
  const section = (key: string, children: ReactNode, hint?: string) => (
    <fieldset className="space-y-2">
      <legend className="text-sm font-semibold">{t(`fd:sections.${key}`)}</legend>
      {hint && <p className="text-xs text-slate-600">{hint}</p>}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">{children}</div>
    </fieldset>
  );

  return (
    <form onSubmit={onSubmit} className="space-y-4" noValidate>
      {error && <Alert tone="error">{error}</Alert>}
      {inUse && <Alert tone="warning">{t('fd:termsSnapshotNote', { count: scheme.accountCount })}</Alert>}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Field label={t('common:code')} required error={fieldError(form, 'code')}><Input className="uppercase" readOnly={inUse} {...form.register('code')} /></Field>
        <Field label={t('common:name')} required error={fieldError(form, 'name')}><Input {...form.register('name')} /></Field>
        <Field label={t('common:nameGu')} error={fieldError(form, 'nameGu')}><Input lang="gu" {...form.register('nameGu')} /></Field>
        <Field label={t('common:status')}><Select {...form.register('status')}><option value="ACTIVE">{t('common:statusActive')}</option><option value="INACTIVE">{t('common:statusInactive')}</option></Select></Field>
        <Field label={t('common:description')} className="sm:col-span-2"><Textarea rows={2} {...form.register('description')} /></Field>
      </div>

      {section('products', <>
        {multi('interestTypes', FD_INTEREST_TYPES, types, 'fd:interestTypes')}
        {types.includes('NON_CUMULATIVE') && <>
          {multi('payoutFrequencies', FD_PAYOUT_FREQUENCIES, frequencies, 'fd:payoutFrequencies')}
          {select('payoutInterestMethod', FD_PAYOUT_METHODS, 'fd:payoutMethods')}
        </>}
      </>)}

      {section('amounts', <>
        {text('minAmount', { required: true })}
        {text('maxAmount', { hint: t('fd:blankNoLimit') })}
        {text('amountMultiple', { hint: t('fd:blankNoLimit') })}
        {text('minTenureDays', { required: true, mode: 'numeric' })}
        {text('maxTenureDays', { required: true, mode: 'numeric' })}
      </>)}

      <fieldset className="space-y-2">
        <legend className="text-sm font-semibold">{t('fd:sections.rates')}</legend>
        <p className="text-xs text-slate-600">{t('fd:slabsHint')}</p>
        {slabError?.message && <p className="text-sm text-red-600">{t(slabError.message)}</p>}
        {slabs.fields.map((s, i) => (
          <div key={s.id} className="flex flex-wrap items-end gap-2">
            <Field label={t('fd:slabMinDays')} required error={fieldError(form, `terms.rateSlabs.${i}.minDays`)}>
              <Input inputMode="numeric" {...form.register(`terms.rateSlabs.${i}.minDays` as never)} />
            </Field>
            <Field label={t('fd:slabRate')} required error={fieldError(form, `terms.rateSlabs.${i}.ratePercent`)}>
              <Input inputMode="decimal" {...form.register(`terms.rateSlabs.${i}.ratePercent` as never)} />
            </Field>
            {slabs.fields.length > 1 && <Button type="button" variant="ghost" onClick={() => slabs.remove(i)}>{t('fd:removeSlab')}</Button>}
          </div>
        ))}
        <Button type="button" variant="secondary" onClick={() => slabs.append({ minDays: '', ratePercent: '' } as never)}>{t('fd:addSlab')}</Button>
        <div className="grid grid-cols-1 gap-3 pt-2 sm:grid-cols-3">
          {text('seniorCitizenExtraRate', { hint: t('fd:blankNone') })}
          {text('seniorCitizenAge', { required: true, mode: 'numeric' })}
        </div>
      </fieldset>

      {section('interest', <>
        {types.includes('CUMULATIVE') && select('cumulativeMethod', FD_CUMULATIVE_METHODS, 'fd:cumulativeMethods')}
        {(w('cumulativeMethod') === 'COMPOUND' || !types.includes('CUMULATIVE')) && <>
          {select('compoundingFrequency', RD_COMPOUNDING_FREQUENCIES, 'rd:compounding')}
          {select('brokenPeriod', RD_BROKEN_PERIOD_METHODS, 'rd:brokenPeriods')}
        </>}
        {select('dayCountBasis', SAVINGS_DAY_COUNT_BASES, 'savings:dayCount')}
        {select('roundingMode', ROUNDING_MODES, 'savings:roundingModes')}
        <Field label={label('roundingUnit')}><Select {...form.register(f('roundingUnit') as never)}>{RD_ROUNDING_UNITS.map((u) => <option key={u} value={u}>{u}</option>)}</Select></Field>
      </>)}

      {section('tds', check('tdsApplicable'), t('fd:tdsHint'))}

      {section('premature', <>
        {check('prematureAllowed')}
        {!!w('prematureAllowed') && <>
          {text('lockInDays', { required: true, mode: 'numeric' })}
          {select('prematureRateBasis', FD_PREMATURE_RATE_BASES, 'fd:prematureRateBases')}
          {check('capAtContractedRate')}
          {text('prematurePenaltyRate', { required: true })}
          {text('minimumDaysForInterest', { required: true, mode: 'numeric' })}
        </>}
      </>)}

      {section('renewal', check('renewalAllowed'))}

      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onDone}>{t('common:cancel')}</Button>
        <Button type="submit" loading={form.formState.isSubmitting}>{t('common:save')}</Button>
      </div>
    </form>
  );
}

export function FdSchemesPage() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const can = useAuth((s) => s.can);
  const schemes = useFdSchemes();
  const [editing, setEditing] = useState<FdScheme | null | 'new'>(null);
  const manage = can('fd.schemes.manage');
  const rateRange = (s: FdScheme) => {
    const rates = s.terms.rateSlabs.map((r) => r.ratePercent);
    const nums = rates.map(Number);
    const min = rates[nums.indexOf(Math.min(...nums))];
    const max = rates[nums.indexOf(Math.max(...nums))];
    return min === max ? `${fmt.num(min, 2)}%` : `${fmt.num(min, 2)}% – ${fmt.num(max, 2)}%`;
  };
  return (
    <div>
      <PageHeader title={t('fd:schemes')} subtitle={t('fd:schemesSubtitle')} actions={manage && <Button onClick={() => setEditing('new')}>{t('fd:newScheme')}</Button>} />
      <Card>
        <DataTable<FdScheme>
          rows={schemes.data} loading={schemes.isLoading} rowKey={(s) => s.id} onRowClick={manage ? (s) => setEditing(s) : undefined}
          columns={[
            { key: 'c', header: t('common:code'), render: (s) => <span className="font-mono">{s.code}</span> },
            { key: 'n', header: t('common:name'), render: (s) => fmt.local(s.name, s.nameGu) },
            { key: 'i', header: t('fd:interestType'), render: (s) => s.terms.interestTypes.map((x) => t(`fd:interestTypes.${x}`)).join(', ') },
            { key: 'r', header: t('terms:interestRate'), align: 'right', render: rateRange },
            { key: 't', header: t('fd:tenure'), render: (s) => t('fd:tenureRange', { min: fmt.num(s.terms.minTenureDays), max: fmt.num(s.terms.maxTenureDays) }) },
            { key: 'a', header: t('fd:accounts'), align: 'right', render: (s) => fmt.num(s.accountCount) },
            { key: 's', header: t('common:status'), render: (s) => <Badge tone={s.status === 'ACTIVE' ? 'green' : 'slate'}>{s.status === 'ACTIVE' ? t('common:statusActive') : t('common:statusInactive')}</Badge> },
          ]}
        />
      </Card>
      <Modal open={editing !== null} wide title={editing === 'new' ? t('fd:newScheme') : t('fd:editScheme')} onClose={() => setEditing(null)}>
        {editing !== null && <SchemeForm scheme={editing === 'new' ? null : editing} onDone={() => setEditing(null)} />}
      </Modal>
    </div>
  );
}
