import { useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  RD_BROKEN_PERIOD_METHODS, RD_COMPOUNDING_FREQUENCIES, RD_DATE_ADJUST_RULES, RD_DAY_HOLIDAY_RULES, RD_DEFAULT_MODES, RD_FREQUENCIES,
  RD_INTEREST_METHODS, RD_LATE_FEE_COUNT_FROM, RD_LATE_FEE_TYPES, RD_MATURITY_RULES, RD_MONTH_COUNTING, RD_MONTH_END_RULES, RD_PENALTY_BASES,
  RD_PREMATURE_RATE_MODES, RD_ROUNDING_UNITS, ROUNDING_MODES, SAVINGS_DAY_COUNT_BASES, rdSchemeSchema,
} from '@cssl/shared-validation';
import { api } from '../../lib/api';
import { useErrorText, useFmt } from '../../lib/hooks';
import { applyServerErrors, fieldError, useZodForm } from '../../lib/form';
import { useAuth } from '../../stores/auth';
import { Alert, Badge, Button, Card, Checkbox, DataTable, Field, Input, Modal, PageHeader, Select, Textarea, useSuccess } from '../../components/ui';
import { useRdSchemes, type RdScheme, type RdTerms } from './shared';

const DEFAULT_TERMS = {
  frequency: 'MONTHLY', collectionWeekdays: [] as string[], dueDayOfMonth: '', monthEndRule: 'CLAMP', holidayRule: 'NONE',
  minInstallments: 6, maxInstallments: 120, minInstallmentAmount: '', maxInstallmentAmount: '', installmentMultiple: '',
  interestRate: '', interestMethod: 'COMPOUND_RUNNING_BALANCE', compoundingFrequency: 'QUARTERLY', brokenPeriod: 'FRACTIONAL_COMPOUND',
  dayCountBasis: 'ACT_365F', roundingMode: 'HALF_UP', roundingUnit: '1', maturityRule: 'ONE_PERIOD_AFTER_LAST_DUE', maturityHolidayRule: 'NONE',
  allowAdvance: true, maxAdvanceInstallments: '', allowPartial: false, graceDays: 0, lateFeeType: 'NONE', lateFeeValue: '',
  lateFeeCountFrom: 'DUE_DATE', lateFeeMonthCounting: 'STARTED', lateFeeMax: '', missedThreshold: 3, defaultMode: 'TOTAL',
  countLatePaidAsMissed: false, prematureAllowed: true, lockInMonths: 3, prematureRateMode: 'REDUCTION', prematureRateValue: '1',
  noInterestBeforeMonths: 0, prematurePenaltyPercent: '', penaltyBase: 'DEPOSITS',
};

const blank = (v: string | number | null | undefined) => (v === null || v === undefined ? '' : v);

function formTerms(t: RdTerms) {
  return {
    ...t, collectionWeekdays: t.collectionWeekdays.map(String), dueDayOfMonth: blank(t.dueDayOfMonth), maxInstallmentAmount: blank(t.maxInstallmentAmount),
    installmentMultiple: blank(t.installmentMultiple), maxAdvanceInstallments: blank(t.maxAdvanceInstallments), lateFeeValue: blank(t.lateFeeValue),
    lateFeeMax: blank(t.lateFeeMax), prematureRateValue: blank(t.prematureRateValue), prematurePenaltyPercent: blank(t.prematurePenaltyPercent),
  };
}

function SchemeForm({ scheme, onDone }: { scheme: RdScheme | null; onDone: () => void }) {
  const { t } = useTranslation();
  const success = useSuccess();
  const errorText = useErrorText();
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const form = useZodForm(rdSchemeSchema, scheme
    ? { code: scheme.code, name: scheme.name, nameGu: scheme.nameGu ?? '', description: scheme.description ?? '', status: scheme.status, terms: formTerms(scheme.terms) }
    : { code: '', name: '', nameGu: '', description: '', status: 'ACTIVE', terms: DEFAULT_TERMS });
  const w = (k: string) => form.watch(`terms.${k}`);
  const frequency = w('frequency') as RdTerms['frequency'];
  const lateFeeType = w('lateFeeType') as string;
  const inUse = !!scheme && scheme.accountCount > 0;

  const onSubmit = form.handleSubmit(async (v) => {
    setError(null);
    try {
      if (scheme) await api.put(`/rd/schemes/${scheme.id}`, v);
      else await api.post('/rd/schemes', v);
      success(t('common:savedSuccessfully'));
      await qc.invalidateQueries({ queryKey: ['rd-schemes'] });
      onDone();
    } catch (e) {
      if (!applyServerErrors(form, e)) setError(errorText(e));
    }
  });

  const f = (k: string) => `terms.${k}`;
  const label = (k: string) => t(`rd:terms.${k}`);
  const text = (k: string, opts: { required?: boolean; hint?: ReactNode; mode?: 'decimal' | 'numeric'; labelKey?: string } = {}) => (
    <Field label={opts.labelKey ? t(opts.labelKey) : label(k)} required={opts.required} hint={opts.hint} error={fieldError(form, f(k))}>
      <Input inputMode={opts.mode ?? 'decimal'} {...form.register(f(k))} />
    </Field>
  );
  const select = (k: string, values: readonly string[], ns: string) => (
    <Field label={label(k)} error={fieldError(form, f(k))}>
      <Select {...form.register(f(k))}>{values.map((v) => <option key={v} value={v}>{t(`${ns}.${v}`)}</option>)}</Select>
    </Field>
  );
  const check = (k: string) => <div className="flex items-end"><Checkbox label={label(k)} {...form.register(f(k))} /></div>;
  const section = (key: string, children: ReactNode) => (
    <fieldset className="space-y-2">
      <legend className="text-sm font-semibold">{t(`rd:sections.${key}`)}</legend>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">{children}</div>
    </fieldset>
  );

  return (
    <form onSubmit={onSubmit} className="space-y-4" noValidate>
      {error && <Alert tone="error">{error}</Alert>}
      {inUse && <Alert tone="warning">{t('rd:termsSnapshotNote', { count: scheme.accountCount })}</Alert>}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Field label={t('common:code')} required error={fieldError(form, 'code')}><Input className="uppercase" readOnly={inUse} {...form.register('code')} /></Field>
        <Field label={t('common:name')} required error={fieldError(form, 'name')}><Input {...form.register('name')} /></Field>
        <Field label={t('common:nameGu')} error={fieldError(form, 'nameGu')}><Input lang="gu" {...form.register('nameGu')} /></Field>
        <Field label={t('common:status')}><Select {...form.register('status')}><option value="ACTIVE">{t('common:statusActive')}</option><option value="INACTIVE">{t('common:statusInactive')}</option></Select></Field>
        <Field label={t('common:description')} className="sm:col-span-2"><Textarea rows={2} {...form.register('description')} /></Field>
      </div>

      {section('schedule', <>
        <Field label={t('rd:frequency')} error={fieldError(form, f('frequency'))}>
          {inUse ? (
            // Read-only: a disabled control would submit no value.
            <div className="py-2 text-sm font-medium">{t(`rd:frequencies.${frequency}`)}</div>
          ) : (
            <Select {...form.register(f('frequency'), {
              onChange: (e) => form.setValue(f('holidayRule'), e.target.value === 'MONTHLY' ? 'NONE' : 'SKIP'),
            })}>{RD_FREQUENCIES.map((v) => <option key={v} value={v}>{t(`rd:frequencies.${v}`)}</option>)}</Select>
          )}
        </Field>
        {frequency === 'WEEKLY' && (
          <Field label={label('collectionWeekdays')} required error={fieldError(form, f('collectionWeekdays'))} className="sm:col-span-2">
            <div className="flex flex-wrap gap-3">
              {[1, 2, 3, 4, 5, 6, 0].map((d) => <Checkbox key={d} value={String(d)} label={t(`rd:weekdays.${d}`)} {...form.register(f('collectionWeekdays'))} />)}
            </div>
          </Field>
        )}
        {frequency === 'MONTHLY' && <>
          {text('dueDayOfMonth', { mode: 'numeric', hint: t('rd:dueDayHint') })}
          {select('monthEndRule', RD_MONTH_END_RULES, 'rd:monthEndRules')}
        </>}
        {select('holidayRule', frequency === 'MONTHLY' ? RD_DATE_ADJUST_RULES : RD_DAY_HOLIDAY_RULES, 'rd:holidayRules')}
      </>)}

      {section('amounts', <>
        {text('minInstallments', { required: true, mode: 'numeric' })}
        {text('maxInstallments', { required: true, mode: 'numeric' })}
        {text('installmentMultiple', { hint: t('rd:blankNoLimit') })}
        {text('minInstallmentAmount', { required: true })}
        {text('maxInstallmentAmount', { hint: t('rd:blankNoLimit') })}
      </>)}

      {section('interest', <>
        {text('interestRate', { required: true, hint: t('savings:ratePerAnnum') })}
        {select('interestMethod', RD_INTEREST_METHODS, 'rd:interestMethods')}
        {w('interestMethod') === 'COMPOUND_RUNNING_BALANCE' && <>
          {select('compoundingFrequency', RD_COMPOUNDING_FREQUENCIES, 'rd:compounding')}
          {select('brokenPeriod', RD_BROKEN_PERIOD_METHODS, 'rd:brokenPeriods')}
        </>}
        {select('dayCountBasis', SAVINGS_DAY_COUNT_BASES, 'savings:dayCount')}
        {select('roundingMode', ROUNDING_MODES, 'savings:roundingModes')}
        <Field label={label('roundingUnit')}><Select {...form.register(f('roundingUnit'))}>{RD_ROUNDING_UNITS.map((u) => <option key={u} value={u}>{u}</option>)}</Select></Field>
        {select('maturityRule', RD_MATURITY_RULES, 'rd:maturityRules')}
        {select('maturityHolidayRule', RD_DATE_ADJUST_RULES, 'rd:holidayRules')}
      </>)}

      {section('payments', <>
        {check('allowAdvance')}
        {w('allowAdvance') && text('maxAdvanceInstallments', { mode: 'numeric', hint: t('rd:blankNoLimit') })}
        {check('allowPartial')}
        {text('graceDays', { required: true, mode: 'numeric', hint: t('rd:graceHint') })}
        {select('lateFeeType', RD_LATE_FEE_TYPES, 'rd:lateFeeTypes')}
        {lateFeeType !== 'NONE' && <>
          {text('lateFeeValue', { required: true, hint: t(`rd:lateFeeValueHints.${lateFeeType}`) })}
          {(lateFeeType === 'PER_DAY' || lateFeeType === 'PER_HUNDRED_PER_MONTH') && select('lateFeeCountFrom', RD_LATE_FEE_COUNT_FROM, 'rd:countFrom')}
          {lateFeeType === 'PER_HUNDRED_PER_MONTH' && select('lateFeeMonthCounting', RD_MONTH_COUNTING, 'rd:monthCounting')}
          {text('lateFeeMax', { hint: t('rd:blankNoLimit') })}
        </>}
      </>)}

      {section('default', <>
        {text('missedThreshold', { required: true, mode: 'numeric' })}
        {select('defaultMode', RD_DEFAULT_MODES, 'rd:defaultModes')}
        {check('countLatePaidAsMissed')}
      </>)}

      {section('premature', <>
        {check('prematureAllowed')}
        {w('prematureAllowed') && <>
          {text('lockInMonths', { required: true, mode: 'numeric' })}
          {select('prematureRateMode', RD_PREMATURE_RATE_MODES, 'rd:prematureRateModes')}
          {w('prematureRateMode') !== 'CONTRACTED' &&
            text('prematureRateValue', { required: true, labelKey: w('prematureRateMode') === 'REDUCTION' ? 'rd:terms.prematureRateReduction' : 'rd:terms.prematureRateValue' })}
          {text('noInterestBeforeMonths', { required: true, mode: 'numeric' })}
          {text('prematurePenaltyPercent', { hint: t('rd:blankNoLimit') })}
          {select('penaltyBase', RD_PENALTY_BASES, 'rd:penaltyBases')}
        </>}
      </>)}

      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onDone}>{t('common:cancel')}</Button>
        <Button type="submit" loading={form.formState.isSubmitting}>{t('common:save')}</Button>
      </div>
    </form>
  );
}

export function RdSchemesPage() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const can = useAuth((s) => s.can);
  const schemes = useRdSchemes();
  const [editing, setEditing] = useState<RdScheme | null | 'new'>(null);
  const manage = can('rd.schemes.manage');
  return (
    <div>
      <PageHeader title={t('rd:schemes')} subtitle={t('rd:schemesSubtitle')} actions={manage && <Button onClick={() => setEditing('new')}>{t('rd:newScheme')}</Button>} />
      <Card>
        <DataTable<RdScheme>
          rows={schemes.data} loading={schemes.isLoading} rowKey={(s) => s.id} onRowClick={manage ? (s) => setEditing(s) : undefined}
          columns={[
            { key: 'c', header: t('common:code'), render: (s) => <span className="font-mono">{s.code}</span> },
            { key: 'n', header: t('common:name'), render: (s) => fmt.local(s.name, s.nameGu) },
            { key: 'f', header: t('rd:frequency'), render: (s) => t(`rd:frequencies.${s.frequency}`) },
            { key: 'r', header: t('terms:interestRate'), align: 'right', render: (s) => `${fmt.num(s.terms.interestRate, 2)}%` },
            { key: 'i', header: t('rd:installmentCount'), render: (s) => t('rd:installmentRange', { min: fmt.num(s.terms.minInstallments), max: fmt.num(s.terms.maxInstallments) }) },
            { key: 'l', header: t('rd:lateFee'), render: (s) => t(`rd:lateFeeTypes.${s.terms.lateFeeType}`) },
            { key: 'a', header: t('rd:accounts'), align: 'right', render: (s) => fmt.num(s.accountCount) },
            { key: 's', header: t('common:status'), render: (s) => <Badge tone={s.status === 'ACTIVE' ? 'green' : 'slate'}>{s.status === 'ACTIVE' ? t('common:statusActive') : t('common:statusInactive')}</Badge> },
          ]}
        />
      </Card>
      <Modal open={editing !== null} wide title={editing === 'new' ? t('rd:newScheme') : t('rd:editScheme')} onClose={() => setEditing(null)}>
        {editing !== null && <SchemeForm scheme={editing === 'new' ? null : editing} onDone={() => setEditing(null)} />}
      </Modal>
    </div>
  );
}
