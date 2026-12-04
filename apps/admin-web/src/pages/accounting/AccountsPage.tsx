import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';
import { zOptionalText, zText, zUuid } from '@cssl/shared-validation';
import { api } from '../../lib/api';
import { useFmt, useNotifyError } from '../../lib/hooks';
import { applyServerErrors, fieldError, useZodForm } from '../../lib/form';
import { useAuth } from '../../stores/auth';
import { Alert, Badge, Button, Checkbox, DataTable, Field, Input, Modal, PageHeader, Select, Textarea, useSuccess } from '../../components/ui';

export interface Group { id: string; code: string; name: string; nameGu: string | null; nature: string; parentId: string | null }
export interface Account { id: string; code: string; name: string; nameGu: string | null; groupId: string; nature: string; isPostable: boolean; isSystem: boolean; isCash: boolean; isBank: boolean; allowManualPosting: boolean; status: string; description: string | null; group: { code: string; name: string; nameGu: string | null } }

export const useGroups = () => useQuery({ queryKey: ['coa-groups'], queryFn: () => api.get<Group[]>('/accounting/groups') });
export const useAccounts = (postableOnly = false) =>
  useQuery({ queryKey: ['coa-accounts', postableOnly], queryFn: () => api.get<Account[]>('/accounting/accounts', { postableOnly }) });

const schema = z.object({
  code: z.string().trim().regex(/^[A-Z0-9-]{2,30}$/i, 'validation:code'),
  name: zText(150),
  nameGu: zOptionalText(150),
  groupId: zUuid,
  isPostable: z.boolean(),
  allowManualPosting: z.boolean(),
  isCash: z.boolean().optional(),
  status: z.enum(['ACTIVE', 'INACTIVE']),
  description: zOptionalText(500),
});

function AccountForm({ account, onDone }: { account: Account | null; onDone: () => void }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const qc = useQueryClient();
  const notifyError = useNotifyError();
  const success = useSuccess();
  const groups = useGroups();
  const form = useZodForm(schema, {
    code: account?.code ?? '', name: account?.name ?? '', nameGu: account?.nameGu ?? '', groupId: account?.groupId ?? '',
    isPostable: account?.isPostable ?? true, allowManualPosting: account?.allowManualPosting ?? true, isCash: account?.isCash ?? false,
    status: account?.status ?? 'ACTIVE', description: account?.description ?? '',
  });
  const onSubmit = form.handleSubmit(async (v) => {
    try {
      if (account) await api.put(`/accounting/accounts/${account.id}`, v);
      else await api.post('/accounting/accounts', v);
      success(t('common:savedSuccessfully'));
      await qc.invalidateQueries({ queryKey: ['coa-accounts'] });
      onDone();
    } catch (e) {
      if (!applyServerErrors(form, e)) notifyError(e);
    }
  });
  return (
    <form onSubmit={onSubmit} className="grid grid-cols-1 gap-3 sm:grid-cols-2" noValidate>
      <Field label={t('common:code')} required error={fieldError(form, 'code')}><Input {...form.register('code')} /></Field>
      <Field label={t('accounting:group')} required error={fieldError(form, 'groupId')}>
        <Select {...form.register('groupId')} placeholder={t('common:selectPlaceholder')}>
          {groups.data?.map((g) => <option key={g.id} value={g.id}>{g.code} · {fmt.local(g.name, g.nameGu)} ({t(`accounting:natures.${g.nature}`)})</option>)}
        </Select>
      </Field>
      <Field label={t('common:name')} required error={fieldError(form, 'name')}><Input {...form.register('name')} /></Field>
      <Field label={t('common:nameGu')}><Input lang="gu" {...form.register('nameGu')} /></Field>
      <Field label={t('common:description')} className="sm:col-span-2"><Textarea {...form.register('description')} /></Field>
      <Field label={t('common:status')}><Select {...form.register('status')}><option value="ACTIVE">{t('common:statusActive')}</option><option value="INACTIVE">{t('common:statusInactive')}</option></Select></Field>
      <div className="space-y-2 pt-6">
        <Checkbox label={t('accounting:postable')} {...form.register('isPostable')} />
        <Checkbox label={t('accounting:allowManualPosting')} {...form.register('allowManualPosting')} />
        <Checkbox label={t('accounting:isCash')} {...form.register('isCash')} />
      </div>
      <div className="sm:col-span-2 flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onDone}>{t('common:cancel')}</Button>
        <Button type="submit" loading={form.formState.isSubmitting}>{t('common:save')}</Button>
      </div>
    </form>
  );
}

export function AccountsPage() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const can = useAuth((s) => s.can);
  const accounts = useAccounts();
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState<Account | null | 'new'>(null);
  const rows = accounts.data?.filter((a) => !q || a.code.includes(q) || a.name.toLowerCase().includes(q.toLowerCase()) || (a.nameGu ?? '').includes(q));
  return (
    <div>
      <PageHeader title={t('accounting:chartOfAccounts')} actions={can('accounting.coa.manage') && <Button onClick={() => setEditing('new')}>{t('accounting:newAccount')}</Button>} />
      <div className="mb-3"><Alert tone="warning">{t('accounting:templateNote')}</Alert></div>
      <div className="mb-3 max-w-sm"><Input placeholder={t('common:searchPlaceholder')} value={q} onChange={(e) => setQ(e.target.value)} /></div>
      <DataTable<Account>
        rows={rows} loading={accounts.isLoading} rowKey={(a) => a.id} onRowClick={can('accounting.coa.manage') ? setEditing : undefined}
        columns={[
          { key: 'c', header: t('common:code'), render: (a) => <span className="font-mono">{a.code}</span> },
          { key: 'n', header: t('common:name'), render: (a) => <>{fmt.local(a.name, a.nameGu)} {a.isSystem && <Badge>{t('accounting:system')}</Badge>}</> },
          { key: 'g', header: t('accounting:group'), render: (a) => fmt.local(a.group.name, a.group.nameGu) },
          { key: 'nat', header: t('accounting:nature'), render: (a) => t(`accounting:natures.${a.nature}`) },
          { key: 'p', header: t('accounting:postable'), render: (a) => (a.isPostable ? t('common:yes') : t('common:no')) },
          { key: 'm', header: t('accounting:allowManualPosting'), render: (a) => (a.allowManualPosting ? t('common:yes') : t('common:no')) },
          { key: 's', header: t('common:status'), render: (a) => <Badge tone={a.status === 'ACTIVE' ? 'green' : 'slate'}>{a.status === 'ACTIVE' ? t('common:statusActive') : t('common:statusInactive')}</Badge> },
        ]}
      />
      <Modal open={editing !== null} title={editing === 'new' ? t('accounting:newAccount') : t('accounting:editAccount')} onClose={() => setEditing(null)} wide>
        {editing !== null && <AccountForm account={editing === 'new' ? null : editing} onDone={() => setEditing(null)} />}
      </Modal>
    </div>
  );
}
