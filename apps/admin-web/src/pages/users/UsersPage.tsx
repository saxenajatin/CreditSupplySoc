import { useState } from 'react';
import { useFieldArray } from 'react-hook-form';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { userCreateSchema, userUpdateSchema } from '@cssl/shared-validation';
import { api } from '../../lib/api';
import { useFmt, useNotifyError, type Paged } from '../../lib/hooks';
import { applyServerErrors, fieldError, useZodForm } from '../../lib/form';
import { useAuth } from '../../stores/auth';
import { Alert, Badge, Button, DataTable, Field, Input, Modal, PageHeader, Select, statusTone, useSuccess } from '../../components/ui';
import { useBranches } from '../society/BranchesPage';

export interface RoleRow { id: string; code: string; name: string; nameGu: string | null; isSystem: boolean; isReadOnly: boolean; status: string; permissions: { permission: { code: string }; maxAmount: string | null; approvalLevel: number | null }[]; _count: { users: number } }
interface UserRow {
  id: string; username: string; fullName: string; fullNameGu: string | null; email: string | null; mobile: string | null; employeeCode: string | null;
  status: string; homeBranchId: string | null; preferredLanguage: string; lastLoginAt: string | null; lockedUntil: string | null;
  roles: { id: string; branchId: string | null; role: { id: string; code: string; name: string; nameGu: string | null } }[];
}

export function useRoles() {
  return useQuery({ queryKey: ['roles'], queryFn: () => api.get<RoleRow[]>('/roles') });
}

function TempPassword({ value, onClose }: { value: string; onClose: () => void }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  return (
    <Modal open title={t('users:temporaryPassword')} onClose={onClose} footer={<Button onClick={onClose}>{t('common:close')}</Button>}>
      <Alert tone="warning">{t('users:temporaryPasswordNote')}</Alert>
      <div className="mt-3 flex items-center gap-2">
        <code className="flex-1 rounded bg-slate-100 px-3 py-2 font-mono text-lg">{value}</code>
        <Button variant="secondary" onClick={() => void navigator.clipboard.writeText(value).then(() => setCopied(true))}>{copied ? t('common:copied') : t('common:copy')}</Button>
      </div>
    </Modal>
  );
}

function UserForm({ user, onDone, onTempPassword }: { user: UserRow | null; onDone: () => void; onTempPassword: (p: string) => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const notifyError = useNotifyError();
  const success = useSuccess();
  const fmt = useFmt();
  const roles = useRoles();
  const branches = useBranches();
  const form = useZodForm(user ? userUpdateSchema : userCreateSchema, {
    username: user?.username ?? '', fullName: user?.fullName ?? '', fullNameGu: user?.fullNameGu ?? '', email: user?.email ?? '',
    mobile: user?.mobile ?? '', employeeCode: user?.employeeCode ?? '', homeBranchId: user?.homeBranchId ?? '',
    preferredLanguage: user?.preferredLanguage ?? 'en', status: user?.status ?? 'ACTIVE',
    roles: user?.roles.map((r) => ({ roleId: r.role.id, branchId: r.branchId ?? '' })) ?? [{ roleId: '', branchId: '' }],
  });
  const assignments = useFieldArray({ control: form.control, name: 'roles' });
  const onSubmit = form.handleSubmit(async (v) => {
    try {
      if (user) await api.put(`/users/${user.id}`, v);
      else {
        const res = await api.post<{ temporaryPassword: string }>('/users', v);
        onTempPassword(res.temporaryPassword);
      }
      success(t('common:savedSuccessfully'));
      await qc.invalidateQueries({ queryKey: ['users'] });
      onDone();
    } catch (e) {
      if (!applyServerErrors(form, e)) notifyError(e);
    }
  });
  return (
    <form onSubmit={onSubmit} className="grid grid-cols-1 gap-3 sm:grid-cols-2" noValidate>
      <Field label={t('users:username')} required error={fieldError(form, 'username')}><Input disabled={!!user} autoComplete="off" {...form.register('username')} /></Field>
      <Field label={t('users:employeeCode')}><Input {...form.register('employeeCode')} /></Field>
      <Field label={t('users:fullName')} required error={fieldError(form, 'fullName')}><Input {...form.register('fullName')} /></Field>
      <Field label={t('users:fullNameGu')}><Input lang="gu" {...form.register('fullNameGu')} /></Field>
      <Field label={t('common:mobile')} error={fieldError(form, 'mobile')}><Input inputMode="numeric" {...form.register('mobile')} /></Field>
      <Field label={t('common:email')} error={fieldError(form, 'email')}><Input type="email" {...form.register('email')} /></Field>
      <Field label={t('users:homeBranch')}>
        <Select {...form.register('homeBranchId')} placeholder={t('common:none')}>
          {branches.data?.map((b) => <option key={b.id} value={b.id}>{b.code} · {fmt.local(b.name, b.nameGu)}</option>)}
        </Select>
      </Field>
      <Field label={t('users:preferredLanguage')}>
        <Select {...form.register('preferredLanguage')}><option value="en">{t('common:english')}</option><option value="gu">{t('common:gujarati')}</option></Select>
      </Field>
      {user && (
        <Field label={t('common:status')}>
          <Select {...form.register('status')}>
            <option value="ACTIVE">{t('common:statusActive')}</option><option value="LOCKED">{t('common:statusLocked')}</option><option value="DISABLED">{t('common:statusDisabled')}</option>
          </Select>
        </Field>
      )}
      <div className="sm:col-span-2">
        <div className="mb-1 text-sm font-medium text-slate-700">{t('users:roles')}</div>
        {fieldError(form, 'roles') && <p className="text-xs text-red-600">{t(fieldError(form, 'roles')!.message!)}</p>}
        <div className="space-y-2">
          {assignments.fields.map((f, i) => (
            <div key={f.id} className="flex flex-wrap gap-2">
              <Select className="flex-1" {...form.register(`roles.${i}.roleId`)} placeholder={t('common:selectPlaceholder')}>
                {roles.data?.filter((r) => r.code !== 'CUSTOMER').map((r) => <option key={r.id} value={r.id}>{fmt.local(r.name, r.nameGu)}</option>)}
              </Select>
              <Select className="flex-1" {...form.register(`roles.${i}.branchId`)}>
                <option value="">{t('common:allBranches')}</option>
                {branches.data?.map((b) => <option key={b.id} value={b.id}>{b.code} · {fmt.local(b.name, b.nameGu)}</option>)}
              </Select>
              <Button type="button" variant="ghost" onClick={() => assignments.remove(i)}>{t('common:remove')}</Button>
            </div>
          ))}
          <Button type="button" variant="secondary" onClick={() => assignments.append({ roleId: '', branchId: '' })}>{t('users:addRole')}</Button>
        </div>
      </div>
      <div className="sm:col-span-2 flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onDone}>{t('common:cancel')}</Button>
        <Button type="submit" loading={form.formState.isSubmitting}>{t('common:save')}</Button>
      </div>
    </form>
  );
}

export function UsersPage() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const can = useAuth((s) => s.can);
  const qc = useQueryClient();
  const notifyError = useNotifyError();
  const success = useSuccess();
  const [page, setPage] = useState(1);
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState<UserRow | null | 'new'>(null);
  const [temp, setTemp] = useState<string | null>(null);
  const users = useQuery({ queryKey: ['users', page, q], queryFn: () => api.get<Paged<UserRow>>('/users', { page, pageSize: 25, q }) });
  const reset = useMutation({ mutationFn: (id: string) => api.post<{ temporaryPassword: string }>(`/users/${id}/reset-password`), onSuccess: (r) => setTemp(r.temporaryPassword), onError: notifyError });
  const unlock = useMutation({
    mutationFn: (id: string) => api.post(`/users/${id}/unlock`),
    onSuccess: async () => {
      success(t('common:savedSuccessfully'));
      await qc.invalidateQueries({ queryKey: ['users'] });
    },
    onError: notifyError,
  });
  const manage = can('users.manage');
  return (
    <div>
      <PageHeader title={t('users:users')} actions={manage && <Button onClick={() => setEditing('new')}>{t('users:newUser')}</Button>} />
      <div className="mb-3 max-w-sm"><Input placeholder={t('common:searchPlaceholder')} value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} /></div>
      <DataTable<UserRow>
        rows={users.data?.data}
        loading={users.isLoading}
        rowKey={(u) => u.id}
        page={page}
        pageSize={25}
        total={users.data?.total}
        onPage={setPage}
        columns={[
          { key: 'u', header: t('users:username'), render: (u) => <span className="font-mono">{u.username}</span> },
          { key: 'n', header: t('users:fullName'), render: (u) => fmt.local(u.fullName, u.fullNameGu) },
          { key: 'r', header: t('users:roles'), render: (u) => u.roles.map((r) => fmt.local(r.role.name, r.role.nameGu)).join(', ') },
          { key: 's', header: t('common:status'), render: (u) => <Badge tone={statusTone(u.status)}>{t(`common:status${u.status[0]}${u.status.slice(1).toLowerCase()}`)}</Badge> },
          { key: 'l', header: t('users:lastLogin'), render: (u) => fmt.dateTime(u.lastLoginAt) },
          {
            key: 'a', header: '', render: (u) => manage && (
              <div className="flex flex-wrap gap-1">
                <Button variant="ghost" onClick={() => setEditing(u)}>{t('common:edit')}</Button>
                <Button variant="ghost" loading={reset.isPending && reset.variables === u.id} onClick={() => reset.mutate(u.id)}>{t('users:resetPassword')}</Button>
                {(u.status === 'LOCKED' || (u.lockedUntil && u.lockedUntil > new Date().toISOString())) && <Button variant="ghost" onClick={() => unlock.mutate(u.id)}>{t('users:unlock')}</Button>}
              </div>
            ),
          },
        ]}
      />
      <Modal open={editing !== null} title={editing === 'new' ? t('users:newUser') : t('users:editUser')} onClose={() => setEditing(null)} wide>
        {editing !== null && <UserForm user={editing === 'new' ? null : editing} onDone={() => setEditing(null)} onTempPassword={setTemp} />}
      </Modal>
      {temp && <TempPassword value={temp} onClose={() => setTemp(null)} />}
    </div>
  );
}
