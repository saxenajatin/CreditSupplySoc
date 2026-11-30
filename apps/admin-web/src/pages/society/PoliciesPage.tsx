import { useEffect, useState } from 'react';
import { useFieldArray } from 'react-hook-form';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';
import { APPROVAL_ACTIONS } from '@cssl/shared-types';
import { DUPLICATE_CHECKS, approvalPoliciesSchema, membershipRulesSchema, securityPolicySchema, zIsoDate } from '@cssl/shared-validation';
import { api } from '../../lib/api';
import { useFmt, useNotifyError } from '../../lib/hooks';
import { applyServerErrors, fieldError, useZodForm, type AnyForm } from '../../lib/form';
import { useAuth } from '../../stores/auth';
import { Alert, Button, Card, Checkbox, DataTable, Field, Input, PageHeader, Spinner, Tabs, useSuccess } from '../../components/ui';

type Key = 'membership.rules' | 'approval.policies' | 'security.policy';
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

export function PoliciesPage() {
  const { t } = useTranslation();
  const manage = useAuth((s) => s.can('settings.manage'));
  const [tab, setTab] = useState<'members' | 'approvals' | 'security'>('members');
  return (
    <div>
      <PageHeader title={t('settings:policies')} />
      <Tabs value={tab} onChange={setTab} tabs={[
        { key: 'members', label: t('settings:membershipRules') },
        { key: 'approvals', label: t('settings:approvalPolicies') },
        { key: 'security', label: t('settings:securityPolicy') },
      ]} />
      <Card>
        {tab === 'members' && <MembershipRules manage={manage} />}
        {tab === 'approvals' && <ApprovalPolicies manage={manage} />}
        {tab === 'security' && <SecurityPolicy manage={manage} />}
      </Card>
    </div>
  );
}
