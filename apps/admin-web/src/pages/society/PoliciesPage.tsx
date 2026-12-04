import { useEffect, useState } from 'react';
import { useFieldArray } from 'react-hook-form';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';
import { APPROVAL_ACTIONS } from '@cssl/shared-types';
import {
  CUSTOMER_APP_DEFAULTS, DUPLICATE_CHECKS, RD_ROUNDING_UNITS, ROUNDING_MODES, agentFeaturesSchema, approvalPoliciesSchema, customerAppSchema, loanClassificationSchema, loanFeaturesSchema, membershipRulesSchema,
  securityPolicySchema, tdsPolicySchema, zIsoDate,
} from '@cssl/shared-validation';
import { api } from '../../lib/api';
import { useFmt, useNotifyError } from '../../lib/hooks';
import { applyServerErrors, fieldError, useZodForm, type AnyForm } from '../../lib/form';
import { useAuth } from '../../stores/auth';
import { Alert, Button, Card, Checkbox, DataTable, Field, Input, PageHeader, Select, Spinner, Tabs, useSuccess } from '../../components/ui';

type Key = 'membership.rules' | 'approval.policies' | 'security.policy' | 'tds.policy' | 'loan.features' | 'loan.classification' | 'agent.features' | 'customer.app';
interface SettingResponse { key: string; current: Record<string, unknown> | null; history: { id: string; effectiveFrom: string; remarks: string | null; createdAt: string }[] }

const today = () => new Date().toISOString().slice(0, 10);

function useSetting(key: Key) {
  return useQuery({ queryKey: ['setting', key], queryFn: () => api.get<SettingResponse>(`/settings/${key}`) });
}

function SaveBar({ form, manage }: { form: AnyForm; manage: boolean }) {
  const { t } = useTranslation();
  if (!manage) return null;
  return (
    <div className="flex flex-wrap items-end gap-3 border-t border-slate-100 pt-4">
      <Field label={t('common:effectiveFrom')} error={fieldError(form, 'effectiveFrom')}><Input type="date" {...form.register('effectiveFrom')} /></Field>
      <Field label={t('common:remarks')} className="min-w-[16rem] flex-1"><Input {...form.register('remarks')} /></Field>
      <Button type="submit" loading={form.formState.isSubmitting}>{t('common:save')}</Button>
    </div>
  );
}

function History({ data }: { data?: SettingResponse }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  return (
    <div className="mt-5">
      <h3 className="mb-2 text-sm font-semibold">{t('settings:policyHistory')}</h3>
      <DataTable rows={data?.history} rowKey={(r) => r.id} columns={[
        { key: 'from', header: t('common:effectiveFrom'), render: (r) => fmt.date(r.effectiveFrom) },
        { key: 'remarks', header: t('common:remarks'), render: (r) => r.remarks },
        { key: 'at', header: t('common:createdAt'), render: (r) => fmt.dateTime(r.createdAt) },
      ]} />
    </div>
  );
}

function usePolicyForm<S extends z.ZodTypeAny>(key: Key, schema: S, data: SettingResponse | undefined, defaults: Record<string, unknown>) {
  const wrapper = z.object({ value: schema, effectiveFrom: zIsoDate, remarks: z.string().max(500).optional() });
  const form = useZodForm(wrapper, { value: defaults, effectiveFrom: today(), remarks: '' });
  useEffect(() => {
    if (data) form.reset({ value: data.current ?? defaults, effectiveFrom: today(), remarks: '' });
  }, [data]);
  const qc = useQueryClient();
  const notifyError = useNotifyError();
  const success = useSuccess();
  const { t } = useTranslation();
  const submit = form.handleSubmit(async (v) => {
    try {
      await api.put(`/settings/${key}`, v);
      success(t('common:savedSuccessfully'));
      await qc.invalidateQueries({ queryKey: ['setting', key] });
    } catch (e) {
      if (!applyServerErrors(form, e)) notifyError(e);
    }
  });
  return { form, submit };
}

function MembershipRules({ manage }: { manage: boolean }) {
  const { t } = useTranslation();
  const q = useSetting('membership.rules');
  const { form, submit } = usePolicyForm('membership.rules', membershipRulesSchema, q.data, {
    minAgeYears: 18, maxAgeYears: null, shareFaceValue: '', minSharesOnAdmission: 1, maxSharesPerMember: 1, admissionFee: '', membershipFee: '',
    requireNominee: true, requirePan: false, requireKycVerifiedForAdmission: false, storeFullAadhaar: false, aadhaarConsentVersion: '',
    duplicateChecks: [...DUPLICATE_CHECKS], duplicateCheckBlocks: true, documentExpiryAlertDays: 30,
  });
  if (q.isLoading) return <Spinner />;
  const checks: string[] = form.watch('value.duplicateChecks') ?? [];
  // Empty → null ("not set"). Note Number(null) === 0, so null/undefined must be handled explicitly.
  const num = (k: string) =>
    form.register(`value.${k}`, { setValueAs: (v: unknown) => (v === '' || v === null || v === undefined ? null : Number(v)) });
  return (
    <form onSubmit={submit} noValidate>
      {!q.data?.current && <div className="mb-4"><Alert tone="warning">{t('settings:policyNotConfigured')}</Alert></div>}
      <fieldset disabled={!manage} className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <Field label={t('settings:minAgeYears')} error={fieldError(form, 'value.minAgeYears')}><Input type="number" {...num('minAgeYears')} /></Field>
        <Field label={t('settings:maxAgeYears')} error={fieldError(form, 'value.maxAgeYears')}><Input type="number" {...num('maxAgeYears')} /></Field>
        <Field label={t('settings:documentExpiryAlertDays')} error={fieldError(form, 'value.documentExpiryAlertDays')}><Input type="number" {...num('documentExpiryAlertDays')} /></Field>
        <Field label={t('settings:shareFaceValue')} error={fieldError(form, 'value.shareFaceValue')}><Input inputMode="decimal" {...form.register('value.shareFaceValue')} /></Field>
        <Field label={t('settings:minSharesOnAdmission')} error={fieldError(form, 'value.minSharesOnAdmission')}><Input type="number" {...num('minSharesOnAdmission')} /></Field>
        <Field label={t('settings:maxSharesPerMember')} error={fieldError(form, 'value.maxSharesPerMember')}><Input type="number" {...num('maxSharesPerMember')} /></Field>
        <Field label={t('settings:admissionFee')} error={fieldError(form, 'value.admissionFee')}><Input inputMode="decimal" {...form.register('value.admissionFee')} /></Field>
        <Field label={t('settings:membershipFee')} error={fieldError(form, 'value.membershipFee')}><Input inputMode="decimal" {...form.register('value.membershipFee')} /></Field>
        <Field label={t('settings:aadhaarConsentVersion')} error={fieldError(form, 'value.aadhaarConsentVersion')}><Input {...form.register('value.aadhaarConsentVersion')} /></Field>
        <div className="space-y-2 md:col-span-3">
          <Checkbox label={t('settings:requireNominee')} {...form.register('value.requireNominee')} />
          <Checkbox label={t('settings:requirePan')} {...form.register('value.requirePan')} />
          <Checkbox label={t('settings:requireKycVerifiedForAdmission')} {...form.register('value.requireKycVerifiedForAdmission')} />
          <Checkbox label={t('settings:storeFullAadhaar')} {...form.register('value.storeFullAadhaar')} />
        </div>
        <Field label={t('settings:duplicateChecks')} className="md:col-span-3">
          <div className="grid gap-2 pt-1 sm:grid-cols-2">
            {DUPLICATE_CHECKS.map((c) => (
              <Checkbox key={c} label={t(`settings:duplicateCheck.${c}`)} checked={checks.includes(c)}
                onChange={(e) => form.setValue('value.duplicateChecks', e.target.checked ? [...checks, c] : checks.filter((x) => x !== c), { shouldDirty: true })} />
            ))}
          </div>
        </Field>
        <Checkbox className="md:col-span-3" label={t('settings:duplicateCheckBlocks')} {...form.register('value.duplicateCheckBlocks')} />
      </fieldset>
      <div className="mt-4"><SaveBar form={form} manage={manage} /></div>
      <History data={q.data} />
    </form>
  );
}

function ApprovalTiers({ form, action, disabled }: { form: AnyForm; action: string; disabled: boolean }) {
  const { t } = useTranslation();
  const tiers = useFieldArray({ control: form.control, name: `value.${action}.tiers` });
  return (
    <div className="space-y-2">
      {tiers.fields.map((f, i) => (
        <div key={f.id} className="flex flex-wrap items-end gap-2">
          <Field label={t('settings:minAmount')} error={fieldError(form, `value.${action}.tiers.${i}.minAmount`)}><Input inputMode="decimal" disabled={disabled} {...form.register(`value.${action}.tiers.${i}.minAmount`)} /></Field>
          <Field label={t('settings:levels')} error={fieldError(form, `value.${action}.tiers.${i}.levels`)}><Input type="number" min={1} max={5} disabled={disabled} {...form.register(`value.${action}.tiers.${i}.levels`, { valueAsNumber: true })} /></Field>
          {!disabled && tiers.fields.length > 1 && <Button type="button" variant="ghost" onClick={() => tiers.remove(i)}>{t('common:remove')}</Button>}
        </div>
      ))}
      {!disabled && <Button type="button" variant="secondary" onClick={() => tiers.append({ minAmount: '', levels: 2 })}>{t('settings:addTier')}</Button>}
    </div>
  );
}

function ApprovalPolicies({ manage }: { manage: boolean }) {
  const { t } = useTranslation();
  const q = useSetting('approval.policies');
  const defaults = Object.fromEntries(APPROVAL_ACTIONS.map((a) => [a, { enabled: true, tiers: [{ minAmount: '0', levels: 1 }] }]));
  const { form, submit } = usePolicyForm('approval.policies', approvalPoliciesSchema, q.data, defaults);
  if (q.isLoading) return <Spinner />;
  return (
    <form onSubmit={submit} noValidate className="space-y-4">
      {APPROVAL_ACTIONS.map((a) => (
        <Card key={a} title={t(`settings:approvalAction.${a}`)}
          actions={<Checkbox label={t('settings:approvalEnabled')} disabled={!manage} {...form.register(`value.${a}.enabled`)} />}>
          <div className="text-xs text-slate-500 mb-2">{t('settings:approvalTiers')}</div>
          <ApprovalTiers form={form} action={a} disabled={!manage} />
        </Card>
      ))}
      <SaveBar form={form} manage={manage} />
      <History data={q.data} />
    </form>
  );
}

function SecurityPolicy({ manage }: { manage: boolean }) {
  const { t } = useTranslation();
  const q = useSetting('security.policy');
  const { form, submit } = usePolicyForm('security.policy', securityPolicySchema, q.data, {});
  if (q.isLoading) return <Spinner />;
  const num = (k: string) => form.register(`value.${k}`, { valueAsNumber: true });
  return (
    <form onSubmit={submit} noValidate>
      <fieldset disabled={!manage} className="grid grid-cols-1 gap-4 md:grid-cols-3">
        {['passwordMinLength', 'passwordHistory', 'passwordExpiryDays', 'maxFailedLogins', 'lockMinutes', 'sessionIdleMinutes'].map((k) => (
          <Field key={k} label={t(`settings:${k}`)} error={fieldError(form, `value.${k}`)}><Input type="number" {...num(k)} /></Field>
        ))}
        <Checkbox className="md:col-span-3" label={t('settings:passwordRequireMixed')} {...form.register('value.passwordRequireMixed')} />
      </fieldset>
      <div className="mt-4"><SaveBar form={form} manage={manage} /></div>
      <History data={q.data} />
    </form>
  );
}

/** TDS on deposit interest: a configurable template the society's auditor and tax advisor must review. */
function TdsPolicy({ manage }: { manage: boolean }) {
  const { t } = useTranslation();
  const q = useSetting('tds.policy');
  const { form, submit } = usePolicyForm('tds.policy', tdsPolicySchema, q.data, {
    enabled: true, thresholdAmount: '', seniorCitizenThresholdAmount: '', seniorCitizenAge: 60, ratePercent: '', noPanRatePercent: '',
    roundingMode: 'HALF_UP', roundingUnit: '1',
  });
  if (q.isLoading) return <Spinner />;
  const text = (k: string, hint?: string) => (
    <Field label={t(`settings:tds.${k}`)} hint={hint} error={fieldError(form, `value.${k}`)}><Input inputMode="decimal" {...form.register(`value.${k}`)} /></Field>
  );
  return (
    <form onSubmit={submit} noValidate>
      <div className="mb-4 space-y-2">
        {!q.data?.current && <Alert tone="warning">{t('settings:policyNotConfigured')}</Alert>}
        <Alert>{t('settings:tds.reviewNote')}</Alert>
      </div>
      <fieldset disabled={!manage} className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <Checkbox className="md:col-span-3" label={t('settings:tds.enabled')} {...form.register('value.enabled')} />
        {text('thresholdAmount', t('settings:tds.thresholdHint'))}
        {text('seniorCitizenThresholdAmount', t('settings:tds.seniorThresholdHint'))}
        <Field label={t('settings:tds.seniorCitizenAge')} error={fieldError(form, 'value.seniorCitizenAge')}>
          <Input type="number" {...form.register('value.seniorCitizenAge', { valueAsNumber: true })} />
        </Field>
        {text('ratePercent')}
        {text('noPanRatePercent')}
        <Field label={t('settings:tds.roundingMode')} error={fieldError(form, 'value.roundingMode')}>
          <Select {...form.register('value.roundingMode')}>{ROUNDING_MODES.map((m) => <option key={m} value={m}>{t(`savings:roundingModes.${m}`)}</option>)}</Select>
        </Field>
        <Field label={t('settings:tds.roundingUnit')} error={fieldError(form, 'value.roundingUnit')}>
          <Select {...form.register('value.roundingUnit')}>{RD_ROUNDING_UNITS.map((u) => <option key={u} value={u}>{u}</option>)}</Select>
        </Field>
      </fieldset>
      <div className="mt-4"><SaveBar form={form} manage={manage} /></div>
      <History data={q.data} />
    </form>
  );
}

/** Loan feature flags: secured and gold products stay off until the society has the legal authorization (rules §14). */
function LoanFeatures({ manage }: { manage: boolean }) {
  const { t } = useTranslation();
  const q = useSetting('loan.features');
  const { form, submit } = usePolicyForm('loan.features', loanFeaturesSchema, q.data, { goldLoansEnabled: false, collateralLoansEnabled: false });
  if (q.isLoading) return <Spinner />;
  return (
    <form onSubmit={submit} noValidate>
      <div className="mb-4"><Alert tone="warning">{t('settings:loan.featuresNote')}</Alert></div>
      <fieldset disabled={!manage} className="space-y-2">
        <Checkbox label={t('settings:loan.collateralLoansEnabled')} {...form.register('value.collateralLoansEnabled')} />
        <Checkbox label={t('settings:loan.goldLoansEnabled')} {...form.register('value.goldLoansEnabled')} />
      </fieldset>
      <div className="mt-4"><SaveBar form={form} manage={manage} /></div>
      <History data={q.data} />
    </form>
  );
}

/** Agent feature flags: digital (UPI / bank transfer) collections stay off until the society has the authorization. */
function AgentFeatures({ manage }: { manage: boolean }) {
  const { t } = useTranslation();
  const q = useSetting('agent.features');
  const { form, submit } = usePolicyForm('agent.features', agentFeaturesSchema, q.data, { digitalCollectionsEnabled: false });
  if (q.isLoading) return <Spinner />;
  return (
    <form onSubmit={submit} noValidate>
      <div className="mb-4"><Alert tone="warning">{t('settings:agent.featuresNote')}</Alert></div>
      <fieldset disabled={!manage} className="space-y-2">
        <Checkbox label={t('settings:agent.digitalCollectionsEnabled')} {...form.register('value.digitalCollectionsEnabled')} />
      </fieldset>
      <div className="mt-4"><SaveBar form={form} manage={manage} /></div>
      <History data={q.data} />
    </form>
  );
}

/** Customer mobile app: session length and which profile changes members may make themselves. */
function CustomerApp({ manage }: { manage: boolean }) {
  const { t } = useTranslation();
  const q = useSetting('customer.app');
  const { form, submit } = usePolicyForm('customer.app', customerAppSchema, q.data, { ...CUSTOMER_APP_DEFAULTS });
  if (q.isLoading) return <Spinner />;
  const num = (k: string) => form.register(`value.${k}`, { valueAsNumber: true });
  return (
    <form onSubmit={submit} noValidate>
      <div className="mb-4"><Alert tone="info">{t('settings:customer.note')}</Alert></div>
      <fieldset disabled={!manage} className="space-y-4">
        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <Field label={t('settings:customer.sessionIdleDays')} error={fieldError(form, 'value.sessionIdleDays')}><Input type="number" {...num('sessionIdleDays')} /></Field>
          <Field label={t('settings:customer.sessionMaxDays')} error={fieldError(form, 'value.sessionMaxDays')}><Input type="number" {...num('sessionMaxDays')} /></Field>
        </div>
        <p className="text-xs text-slate-500">{t('settings:customer.sessionHint')}</p>
        <div className="space-y-2">
          <Checkbox label={t('settings:customer.nomineeSelfService')} {...form.register('value.nomineeSelfService')} />
          <Checkbox label={t('settings:customer.photoSelfService')} {...form.register('value.photoSelfService')} />
        </div>
        <p className="text-xs text-slate-500">{t('settings:customer.selfServiceNote')}</p>
      </fieldset>
      <div className="mt-4"><SaveBar form={form} manage={manage} /></div>
      <History data={q.data} />
    </form>
  );
}

/** Asset classification by days past due: a configurable template, subject to review by the society's auditor. */
function LoanClassification({ manage }: { manage: boolean }) {
  const { t } = useTranslation();
  const q = useSetting('loan.classification');
  const { form, submit } = usePolicyForm('loan.classification', loanClassificationSchema, q.data, {
    buckets: [{ code: 'STANDARD', label: 'Standard', labelGu: '', minDpd: 0, npa: false }],
  });
  const buckets = useFieldArray({ control: form.control, name: 'value.buckets' });
  if (q.isLoading) return <Spinner />;
  const rootError = fieldError(form, 'value.buckets') ?? fieldError(form, 'value.buckets.root');
  return (
    <form onSubmit={submit} noValidate>
      <div className="mb-4"><Alert>{t('settings:loan.classificationNote')}</Alert></div>
      {rootError?.message && <p className="mb-2 text-sm text-red-600">{t(rootError.message)}</p>}
      <fieldset disabled={!manage} className="space-y-2">
        {buckets.fields.map((b, i) => (
          <div key={b.id} className="flex flex-wrap items-end gap-2">
            <Field label={t('common:code')} error={fieldError(form, `value.buckets.${i}.code`)}><Input className="w-36 uppercase" {...form.register(`value.buckets.${i}.code`)} /></Field>
            <Field label={t('settings:loan.label')} error={fieldError(form, `value.buckets.${i}.label`)}><Input className="w-44" {...form.register(`value.buckets.${i}.label`)} /></Field>
            <Field label={t('settings:loan.labelGu')} error={fieldError(form, `value.buckets.${i}.labelGu`)}><Input className="w-44" lang="gu" {...form.register(`value.buckets.${i}.labelGu`)} /></Field>
            <Field label={t('settings:loan.minDpd')} error={fieldError(form, `value.buckets.${i}.minDpd`)}>
              <Input className="w-28" type="number" min={0} {...form.register(`value.buckets.${i}.minDpd`, { valueAsNumber: true })} />
            </Field>
            <Checkbox className="pb-2" label={t('settings:loan.npa')} {...form.register(`value.buckets.${i}.npa`)} />
            {manage && buckets.fields.length > 1 && <Button type="button" variant="ghost" onClick={() => buckets.remove(i)}>{t('common:remove')}</Button>}
          </div>
        ))}
        {manage && <Button type="button" variant="secondary" onClick={() => buckets.append({ code: '', label: '', labelGu: '', minDpd: '', npa: false })}>{t('settings:loan.addBucket')}</Button>}
      </fieldset>
      <div className="mt-4"><SaveBar form={form} manage={manage} /></div>
      <History data={q.data} />
    </form>
  );
}

export function PoliciesPage() {
  const { t } = useTranslation();
  const manage = useAuth((s) => s.can('settings.manage'));
  const [tab, setTab] = useState<'members' | 'approvals' | 'security' | 'tds' | 'loans' | 'classification' | 'agents' | 'customer'>('members');
  return (
    <div>
      <PageHeader title={t('settings:policies')} />
      <Tabs value={tab} onChange={setTab} tabs={[
        { key: 'members', label: t('settings:membershipRules') },
        { key: 'approvals', label: t('settings:approvalPolicies') },
        { key: 'security', label: t('settings:securityPolicy') },
        { key: 'tds', label: t('settings:tdsPolicy') },
        { key: 'loans', label: t('settings:loanFeatures') },
        { key: 'classification', label: t('settings:loanClassification') },
        { key: 'agents', label: t('settings:agentFeatures') },
        { key: 'customer', label: t('settings:customerApp') },
      ]} />
      <Card>
        {tab === 'members' && <MembershipRules manage={manage} />}
        {tab === 'approvals' && <ApprovalPolicies manage={manage} />}
        {tab === 'security' && <SecurityPolicy manage={manage} />}
        {tab === 'tds' && <TdsPolicy manage={manage} />}
        {tab === 'loans' && <LoanFeatures manage={manage} />}
        {tab === 'classification' && <LoanClassification manage={manage} />}
        {tab === 'agents' && <AgentFeatures manage={manage} />}
        {tab === 'customer' && <CustomerApp manage={manage} />}
      </Card>
    </div>
  );
}
