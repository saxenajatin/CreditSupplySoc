import { useState } from 'react';
import { useFieldArray } from 'react-hook-form';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { COMMISSION_RULE_TYPES, COMMISSION_SLAB_MODES, RD_ROUNDING_UNITS, ROUNDING_MODES, commissionPlanSchema } from '@cssl/shared-validation';
import { api } from '../../lib/api';
import { useErrorText, useFmt } from '../../lib/hooks';
import { applyServerErrors, fieldError, useZodForm, type AnyForm } from '../../lib/form';
import { useAuth } from '../../stores/auth';
import { Alert, Badge, Button, Checkbox, DataTable, Field, Input, Modal, PageHeader, Select, statusTone, useSuccess } from '../../components/ui';
import { ACCOUNT_TYPES, usePlans, type CommissionRule, type Plan, type SimpleRule } from './shared';

type SimpleType = SimpleRule['type'];
const SIMPLE_TYPES = COMMISSION_RULE_TYPES.filter((x) => x !== 'PRODUCT_WISE') as SimpleType[];

function defaultSimple(type: SimpleType): SimpleRule {
  if (type === 'FIXED_PER_TRANSACTION') return { type, amount: '', min: '', max: '' };
  if (type === 'PERCENT_OF_COLLECTION') return { type, ratePercent: '', min: '', max: '' };
  return { type, mode: 'FLAT', slabs: [{ upTo: '', ratePercent: '' }, { upTo: '', ratePercent: '' }], min: '', max: '' };
}
function defaultRule(type: CommissionRule['type']): CommissionRule {
  return type === 'PRODUCT_WISE' ? { type, rules: { RD: defaultSimple('PERCENT_OF_COLLECTION'), LOAN: null, SAVINGS: null }, defaultRule: null, min: '', max: '' } : defaultSimple(type);
}
/** Blank optional values come back from the API as null; the form edits them as ''. */
function toForm(rule: CommissionRule): CommissionRule {
  const simple = (r: SimpleRule | null | undefined): SimpleRule | null => {
    if (!r) return null;
    const base = { ...r, min: r.min ?? '', max: r.max ?? '' };
    return r.type === 'SLAB' ? { ...base, type: 'SLAB', mode: r.mode, slabs: r.slabs.map((s) => ({ upTo: s.upTo ?? '', ratePercent: s.ratePercent })) } : (base as SimpleRule);
  };
  if (rule.type !== 'PRODUCT_WISE') return simple(rule)!;
  return {
    type: 'PRODUCT_WISE', min: rule.min ?? '', max: rule.max ?? '', defaultRule: simple(rule.defaultRule),
    rules: Object.fromEntries(ACCOUNT_TYPES.map((k) => [k, simple(rule.rules[k])])),
  };
}

function SlabsEditor({ form, path }: { form: AnyForm; path: string }) {
  const { t } = useTranslation();
  const arr = useFieldArray({ control: form.control, name: `${path}.slabs` });
  return (
    <div className="space-y-2 sm:col-span-3">
      <div className="text-sm font-medium text-slate-700">{t('agents:slabs')}</div>
      {arr.fields.map((f, i) => (
        <div key={f.id} className="grid grid-cols-[1fr_1fr_auto] items-end gap-2">
          <Field label={i === arr.fields.length - 1 ? t('agents:slabUpToLast') : t('agents:slabUpTo')} error={fieldError(form, `${path}.slabs.${i}.upTo`)}>
            <Input inputMode="decimal" {...form.register(`${path}.slabs.${i}.upTo`)} />
          </Field>
          <Field label={t('agents:ratePercent')} required error={fieldError(form, `${path}.slabs.${i}.ratePercent`)}>
            <Input inputMode="decimal" {...form.register(`${path}.slabs.${i}.ratePercent`)} />
          </Field>
          <Button type="button" variant="ghost" disabled={arr.fields.length <= 1} onClick={() => arr.remove(i)}>{t('common:remove')}</Button>
        </div>
      ))}
      <Button type="button" variant="secondary" disabled={arr.fields.length >= 20} onClick={() => arr.append({ upTo: '', ratePercent: '' })}>{t('agents:addSlab')}</Button>
    </div>
  );
}

function CapsFields({ form, path }: { form: AnyForm; path: string }) {
  const { t } = useTranslation();
  const p = path ? `${path}.` : '';
  return (
    <>
      <Field label={t('agents:minCommission')} error={fieldError(form, `${p}min`)}><Input inputMode="decimal" {...form.register(`${p}min`)} /></Field>
      <Field label={t('agents:maxCommission')} error={fieldError(form, `${p}max`)}><Input inputMode="decimal" {...form.register(`${p}max`)} /></Field>
    </>
  );
}

function SimpleRuleEditor({ form, path }: { form: AnyForm; path: string }) {
  const { t } = useTranslation();
  const type = form.watch(`${path}.type`) as SimpleType;
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
      <Field label={t('agents:ruleType')} required>
        <Select value={type} onChange={(e) => form.setValue(path, defaultSimple(e.target.value as SimpleType), { shouldDirty: true })}>
          {SIMPLE_TYPES.map((k) => <option key={k} value={k}>{t(`agents:ruleTypes.${k}`)}</option>)}
        </Select>
      </Field>
      {type === 'FIXED_PER_TRANSACTION' && (
        <Field label={t('agents:amountPerTransaction')} required error={fieldError(form, `${path}.amount`)}><Input inputMode="decimal" {...form.register(`${path}.amount`)} /></Field>
      )}
      {type === 'PERCENT_OF_COLLECTION' && (
        <Field label={t('agents:ratePercent')} required error={fieldError(form, `${path}.ratePercent`)}><Input inputMode="decimal" {...form.register(`${path}.ratePercent`)} /></Field>
      )}
      {type === 'SLAB' && (
        <Field label={t('agents:slabMode')} hint={t(`agents:slabModeHints.${form.watch(`${path}.mode`) ?? 'FLAT'}`)}>
          <Select {...form.register(`${path}.mode`)}>{COMMISSION_SLAB_MODES.map((m) => <option key={m} value={m}>{t(`agents:slabModes.${m}`)}</option>)}</Select>
        </Field>
      )}
      {type === 'SLAB' && <SlabsEditor key={path} form={form} path={path} />}
      <CapsFields form={form} path={path} />
    </div>
  );
}

function RuleEditor({ form }: { form: AnyForm }) {
  const { t } = useTranslation();
  const type = form.watch('rule.type') as CommissionRule['type'];
  const toggle = (path: string, on: boolean) => form.setValue(path, on ? defaultSimple('PERCENT_OF_COLLECTION') : null, { shouldDirty: true });
  return (
    <div className="space-y-3 rounded-md border border-slate-200 p-3">
      <Field label={t('agents:ruleType')} required hint={t(`agents:ruleTypeHints.${type}`)}>
        <Select value={type} onChange={(e) => form.setValue('rule', defaultRule(e.target.value as CommissionRule['type']), { shouldDirty: true })}>
          {COMMISSION_RULE_TYPES.map((k) => <option key={k} value={k}>{t(`agents:ruleTypes.${k}`)}</option>)}
        </Select>
      </Field>
      {type !== 'PRODUCT_WISE' ? (
        <SimpleRuleEditor key={type} form={form} path="rule" />
      ) : (
        <>
          {fieldError(form, 'rule.rules') && <Alert tone="error">{t(fieldError(form, 'rule.rules')!.message!)}</Alert>}
          {[...ACCOUNT_TYPES.map((k) => ({ key: k, path: `rule.rules.${k}`, label: t(`agents:accountTypes.${k}`) })), { key: 'default', path: 'rule.defaultRule', label: t('agents:otherAccounts') }].map((s) => {
            const on = !!form.watch(s.path);
            return (
              <div key={s.key} className="rounded-md bg-slate-50 p-3">
                <Checkbox label={s.label} checked={on} onChange={(e) => toggle(s.path, e.target.checked)} />
                {on && <div className="mt-2"><SimpleRuleEditor form={form} path={s.path} /></div>}
              </div>
            );
          })}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3"><CapsFields form={form} path="rule" /></div>
        </>
      )}
      <p className="text-xs text-slate-500">{t('agents:capsNote')}</p>
    </div>
  );
}

function PlanForm({ plan, onDone }: { plan?: Plan; onDone: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const success = useSuccess();
  const errorText = useErrorText();
  const [error, setError] = useState<string | null>(null);
  const form = useZodForm(commissionPlanSchema, plan
    ? { code: plan.code, name: plan.name, nameGu: plan.nameGu ?? '', rule: toForm(plan.rule), roundingMode: plan.roundingMode, roundingUnit: plan.roundingUnit, status: plan.status }
    : { code: '', name: '', nameGu: '', rule: defaultRule('PERCENT_OF_COLLECTION'), roundingMode: 'HALF_UP', roundingUnit: '0.01', status: 'ACTIVE' });
  const onSubmit = form.handleSubmit(async (v) => {
    setError(null);
    try {
      if (plan) await api.put(`/agents/plans/${plan.id}`, v);
      else await api.post('/agents/plans', v);
      success(t('common:savedSuccessfully'));
      await qc.invalidateQueries({ queryKey: ['commission-plans'] });
      onDone();
    } catch (e) {
      if (!applyServerErrors(form, e)) setError(errorText(e));
    }
  });
  return (
    <form onSubmit={onSubmit} className="space-y-3" noValidate>
      {error && <Alert tone="error">{error}</Alert>}
      {plan && plan.agentCount > 0 && <Alert tone="warning">{t('agents:planInUse', { count: plan.agentCount })}</Alert>}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Field label={t('common:code')} required error={fieldError(form, 'code')}><Input className="uppercase" readOnly={!!plan} {...form.register('code')} /></Field>
        <Field label={t('common:name')} required error={fieldError(form, 'name')}><Input {...form.register('name')} /></Field>
        <Field label={t('common:nameGu')} error={fieldError(form, 'nameGu')}><Input {...form.register('nameGu')} /></Field>
      </div>
      <RuleEditor form={form} />
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Field label={t('agents:roundingMode')}><Select {...form.register('roundingMode')}>{ROUNDING_MODES.map((m) => <option key={m} value={m}>{t(`savings:roundingModes.${m}`)}</option>)}</Select></Field>
        <Field label={t('agents:roundingUnit')}><Select {...form.register('roundingUnit')}>{RD_ROUNDING_UNITS.map((u) => <option key={u} value={u}>{u}</option>)}</Select></Field>
        <Field label={t('common:status')}>
          <Select {...form.register('status')}>
            <option value="ACTIVE">{t('common:active')}</option>
            <option value="INACTIVE">{t('common:inactive')}</option>
          </Select>
        </Field>
      </div>
      <p className="text-xs text-slate-500">{t('agents:planNote')}</p>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onDone}>{t('common:cancel')}</Button>
        <Button type="submit" loading={form.formState.isSubmitting}>{t('common:save')}</Button>
      </div>
    </form>
  );
}

/** One-line description of a rule for the plan list. */
function useRuleSummary() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const simple = (r: SimpleRule): string => {
    if (r.type === 'FIXED_PER_TRANSACTION') return t('agents:summaryFixed', { amount: fmt.money(r.amount) });
    if (r.type === 'PERCENT_OF_COLLECTION') return t('agents:summaryPercent', { rate: r.ratePercent });
    return t('agents:summarySlab', { mode: t(`agents:slabModes.${r.mode}`), count: r.slabs.length });
  };
  return (r: CommissionRule): string => {
    if (r.type !== 'PRODUCT_WISE') return simple(r);
    const parts = ACCOUNT_TYPES.filter((k) => r.rules[k]).map((k) => `${t(`agents:accountTypes.${k}`)}: ${simple(r.rules[k]!)}`);
    if (r.defaultRule) parts.push(`${t('agents:otherAccounts')}: ${simple(r.defaultRule)}`);
    return parts.join(' · ');
  };
}

export function CommissionPlansPage() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const can = useAuth((s) => s.can);
  const plans = usePlans();
  const summary = useRuleSummary();
  const [editing, setEditing] = useState<Plan | 'new' | null>(null);
  const manage = can('agents.manage');
  return (
    <div>
      <PageHeader title={t('agents:plansTitle')} subtitle={t('agents:plansSubtitle')} actions={manage && <Button onClick={() => setEditing('new')}>{t('agents:newPlan')}</Button>} />
      <DataTable<Plan>
        rows={plans.data} loading={plans.isLoading} rowKey={(p) => p.id} empty={t('agents:noPlans')} onRowClick={manage ? (p) => setEditing(p) : undefined}
        columns={[
          { key: 'c', header: t('common:code'), render: (p) => <span className="font-mono">{p.code}</span> },
          { key: 'n', header: t('common:name'), render: (p) => fmt.local(p.name, p.nameGu) },
          { key: 'r', header: t('agents:rule'), render: (p) => <span className="text-sm">{summary(p.rule)}</span> },
          { key: 'ag', header: t('agents:agentCount'), align: 'right', render: (p) => fmt.num(p.agentCount) },
          { key: 's', header: t('common:status'), render: (p) => <Badge tone={statusTone(p.status)}>{t(p.status === 'ACTIVE' ? 'common:active' : 'common:inactive')}</Badge> },
        ]}
      />
      <Modal open={!!editing} wide title={editing === 'new' ? t('agents:newPlan') : t('agents:editPlan')} onClose={() => setEditing(null)}>
        {editing && <PlanForm plan={editing === 'new' ? undefined : editing} onDone={() => setEditing(null)} />}
      </Modal>
    </div>
  );
}
