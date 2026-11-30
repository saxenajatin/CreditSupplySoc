import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { roleSchema } from '@cssl/shared-validation';
import { api } from '../../lib/api';
import { useFmt, useNotifyError } from '../../lib/hooks';
import { applyServerErrors, fieldError, useZodForm } from '../../lib/form';
import { useAuth } from '../../stores/auth';
import { Alert, Badge, Button, Card, Checkbox, Field, Input, Modal, PageHeader, Select, Spinner, Textarea, useSuccess } from '../../components/ui';
import { useRoles, type RoleRow } from './UsersPage';

interface Perm { code: string; module: string; action: string; write: boolean; amountScoped?: boolean }
interface Grant { permissionCode: string; maxAmount: string; approvalLevel: string }

function RoleForm({ role, onDone }: { role: RoleRow | null; onDone: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const notifyError = useNotifyError();
  const success = useSuccess();
  const form = useZodForm(roleSchema, { code: role?.code ?? '', name: role?.name ?? '', nameGu: role?.nameGu ?? '', description: '', isReadOnly: role?.isReadOnly ?? false, status: role?.status ?? 'ACTIVE' });
  const onSubmit = form.handleSubmit(async (v) => {
    try {
      if (role) await api.put(`/roles/${role.id}`, v);
      else await api.post('/roles', v);
      success(t('common:savedSuccessfully'));
      await qc.invalidateQueries({ queryKey: ['roles'] });
      onDone();
    } catch (e) {
      if (!applyServerErrors(form, e)) notifyError(e);
    }
  });
  return (
    <form onSubmit={onSubmit} className="grid grid-cols-1 gap-3 sm:grid-cols-2" noValidate>
      <Field label={t('common:code')} required error={fieldError(form, 'code')}><Input className="uppercase" disabled={role?.isSystem} {...form.register('code')} /></Field>
      <Field label={t('common:status')}><Select {...form.register('status')}><option value="ACTIVE">{t('common:statusActive')}</option><option value="INACTIVE">{t('common:statusInactive')}</option></Select></Field>
      <Field label={t('common:name')} required error={fieldError(form, 'name')}><Input {...form.register('name')} /></Field>
      <Field label={t('common:nameGu')}><Input lang="gu" {...form.register('nameGu')} /></Field>
      <Field label={t('common:description')} className="sm:col-span-2"><Textarea {...form.register('description')} /></Field>
      <Checkbox className="sm:col-span-2" label={t('users:readOnlyRole')} disabled={role?.isSystem} {...form.register('isReadOnly')} />
      <div className="sm:col-span-2 flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onDone}>{t('common:cancel')}</Button>
        <Button type="submit" loading={form.formState.isSubmitting}>{t('common:save')}</Button>
      </div>
    </form>
  );
}

export function RolesPage() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const can = useAuth((s) => s.can);
  const qc = useQueryClient();
  const notifyError = useNotifyError();
  const success = useSuccess();
  const roles = useRoles();
  const perms = useQuery({ queryKey: ['permissions'], queryFn: () => api.get<Perm[]>('/permissions') });
  const [selected, setSelected] = useState<string | null>(null);
  const [editing, setEditing] = useState<RoleRow | null | 'new'>(null);
  const [grants, setGrants] = useState<Record<string, Grant>>({});
  const [saving, setSaving] = useState(false);
  const role = roles.data?.find((r) => r.id === selected) ?? roles.data?.[0];

  useEffect(() => {
    if (!role) return;
    setGrants(Object.fromEntries(role.permissions.map((p) => [p.permission.code, { permissionCode: p.permission.code, maxAmount: p.maxAmount ?? '', approvalLevel: p.approvalLevel ? String(p.approvalLevel) : '' }])));
  }, [role]);

  const modules = useMemo(() => {
    const m = new Map<string, Perm[]>();
    for (const p of perms.data ?? []) m.set(p.module, [...(m.get(p.module) ?? []), p]);
    return [...m.entries()];
  }, [perms.data]);

  if (roles.isLoading || perms.isLoading) return <Spinner />;
  const manage = can('roles.manage') && role?.code !== 'SUPER_ADMIN';
  const save = async () => {
    if (!role) return;
    setSaving(true);
    try {
      await api.put(`/roles/${role.id}/grants`, { grants: Object.values(grants).map((g) => ({ permissionCode: g.permissionCode, maxAmount: g.maxAmount || null, approvalLevel: g.approvalLevel ? Number(g.approvalLevel) : null })) });
      success(t('users:grantsSaved'));
      await qc.invalidateQueries({ queryKey: ['roles'] });
    } catch (e) {
      notifyError(e);
    } finally {
      setSaving(false);
    }
  };
  return (
    <div>
      <PageHeader title={t('users:rolesTitle')} actions={can('roles.manage') && <Button onClick={() => setEditing('new')}>{t('users:newRole')}</Button>} />
      <div className="grid gap-4 lg:grid-cols-[16rem_1fr]">
        <Card>
          <ul className="space-y-1">
            {roles.data?.map((r) => (
              <li key={r.id}>
                <button onClick={() => setSelected(r.id)} className={`w-full rounded px-2 py-1.5 text-left text-sm ${role?.id === r.id ? 'bg-brand-100 font-semibold text-brand-700' : 'hover:bg-slate-100'}`}>
                  {fmt.local(r.name, r.nameGu)}
                  <div className="text-xs text-slate-500">{r.code} · {t('users:userCount')}: {r._count.users}{r.isReadOnly && ` · ${t('users:readOnlyRole').split('(')[0]}`}</div>
                </button>
              </li>
            ))}
          </ul>
        </Card>
        {role && (
          <Card title={<span>{fmt.local(role.name, role.nameGu)} {role.isSystem && <Badge>{t('users:systemRole')}</Badge>}</span>}
            actions={<div className="flex gap-2">{can('roles.manage') && <Button variant="secondary" onClick={() => setEditing(role)}>{t('common:edit')}</Button>}{manage && <Button loading={saving} onClick={() => void save()}>{t('common:save')}</Button>}</div>}>
            {role.isReadOnly && <div className="mb-3"><Alert>{t('users:readOnlyRole')}</Alert></div>}
            <div className="space-y-4">
              {modules.map(([module, list]) => (
                <div key={module}>
                  <h3 className="mb-1 text-sm font-semibold text-slate-700">{t(`users:modules.${module.replace('.', '_')}`)}</h3>
                  <div className="grid gap-1">
                    {list.map((p) => {
                      const g = grants[p.code];
                      const disabled = !manage || (role.isReadOnly && p.write);
                      return (
                        <div key={p.code} className="flex flex-wrap items-center gap-3 rounded px-2 py-1 hover:bg-slate-50">
                          <Checkbox className="min-w-[12rem]" label={t(`users:actions.${p.action}`)} disabled={disabled} checked={!!g}
                            onChange={(e) => setGrants((s) => {
                              const next = { ...s };
                              if (e.target.checked) next[p.code] = { permissionCode: p.code, maxAmount: '', approvalLevel: '' };
                              else delete next[p.code];
                              return next;
                            })} />
                          {g && p.amountScoped && (
                            <Input className="w-36" inputMode="decimal" placeholder={t('users:maxAmountHint')} aria-label={t('users:maxAmount')} disabled={disabled} value={g.maxAmount}
                              onChange={(e) => setGrants((s) => ({ ...s, [p.code]: { ...g, maxAmount: e.target.value } }))} />
                          )}
                          {g && p.code === 'approvals.decide' && (
                            <label className="flex items-center gap-1 text-xs text-slate-600">{t('users:approvalLevel')}
                              <Input className="w-16" type="number" min={1} max={9} disabled={disabled} value={g.approvalLevel}
                                onChange={(e) => setGrants((s) => ({ ...s, [p.code]: { ...g, approvalLevel: e.target.value } }))} />
                            </label>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          </Card>
        )}
      </div>
      <Modal open={editing !== null} title={editing === 'new' ? t('users:newRole') : t('users:editRole')} onClose={() => setEditing(null)} wide>
        {editing !== null && <RoleForm role={editing === 'new' ? null : editing} onDone={() => setEditing(null)} />}
      </Modal>
    </div>
  );
}
