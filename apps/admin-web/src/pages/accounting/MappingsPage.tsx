import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { useFmt, useNotifyError } from '../../lib/hooks';
import { useAuth } from '../../stores/auth';
import { Alert, Button, DataTable, Field, Input, Modal, PageHeader, Select, useSuccess } from '../../components/ui';
import { useAccounts } from './AccountsPage';

interface Mapping { id: string; eventCode: string; schemeKey: string; component: string; accountId: string; effectiveFrom: string; status: string; account: { code: string; name: string; nameGu: string | null } | null }
interface MappingsResponse { events: Record<string, string[]>; mappings: Mapping[]; missing: { eventCode: string; component: string }[] }

export function MappingsPage() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const can = useAuth((s) => s.can);
  const qc = useQueryClient();
  const notifyError = useNotifyError();
  const success = useSuccess();
  const q = useQuery({ queryKey: ['mappings'], queryFn: () => api.get<MappingsResponse>('/accounting/mappings') });
  const accounts = useAccounts(true);
  const [editing, setEditing] = useState<{ eventCode: string; component: string; accountId: string; effectiveFrom: string } | null>(null);
  const save = useMutation({
    mutationFn: () => api.post('/accounting/mappings', editing),
    onSuccess: async () => {
      success(t('common:savedSuccessfully'));
      setEditing(null);
      await qc.invalidateQueries({ queryKey: ['mappings'] });
    },
    onError: notifyError,
  });
  const manage = can('accounting.mappings.manage');
  const today = new Date().toISOString().slice(0, 10);
  return (
    <div>
      <PageHeader title={t('accounting:mappings')} />
      <div className="mb-3 space-y-2">
        <Alert>{t('accounting:mappingsNote')}</Alert>
        {q.data && q.data.missing.length > 0 && (
          <Alert tone="error">
            {t('accounting:missingMappings')}{' '}
            {q.data.missing.map((m) => `${t(`accounting:events.${m.eventCode}`)} → ${t(`accounting:components.${m.component}`)}`).join('; ')}
          </Alert>
        )}
      </div>
      <DataTable<Mapping>
        rows={q.data?.mappings} loading={q.isLoading} rowKey={(m) => m.id}
        onRowClick={manage ? (m) => setEditing({ eventCode: m.eventCode, component: m.component, accountId: m.accountId, effectiveFrom: today }) : undefined}
        columns={[
          { key: 'e', header: t('accounting:event'), render: (m) => t(`accounting:events.${m.eventCode}`) },
          { key: 'c', header: t('accounting:component'), render: (m) => t(`accounting:components.${m.component}`) },
          { key: 'a', header: t('accounting:account'), render: (m) => (m.account ? `${m.account.code} · ${fmt.local(m.account.name, m.account.nameGu)}` : '—') },
          { key: 'f', header: t('common:effectiveFrom'), render: (m) => fmt.date(m.effectiveFrom) },
        ]}
      />
      {manage && q.data && q.data.missing.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-2">
          {q.data.missing.map((m) => (
            <Button key={`${m.eventCode}/${m.component}`} variant="secondary" onClick={() => setEditing({ ...m, accountId: '', effectiveFrom: today })}>
              + {t(`accounting:events.${m.eventCode}`)} → {t(`accounting:components.${m.component}`)}
            </Button>
          ))}
        </div>
      )}
      <Modal open={!!editing} title={editing ? `${t(`accounting:events.${editing.eventCode}`)} → ${t(`accounting:components.${editing.component}`)}` : ''} onClose={() => setEditing(null)}
        footer={<><Button variant="secondary" onClick={() => setEditing(null)}>{t('common:cancel')}</Button><Button loading={save.isPending} disabled={!editing?.accountId} onClick={() => save.mutate()}>{t('common:save')}</Button></>}>
        {editing && (
          <div className="space-y-3">
            <Field label={t('accounting:account')} required>
              <Select value={editing.accountId} onChange={(e) => setEditing({ ...editing, accountId: e.target.value })} placeholder={t('common:selectPlaceholder')}>
                {accounts.data?.map((a) => <option key={a.id} value={a.id}>{a.code} · {fmt.local(a.name, a.nameGu)}</option>)}
              </Select>
            </Field>
            <Field label={t('common:effectiveFrom')} required><Input type="date" value={editing.effectiveFrom} onChange={(e) => setEditing({ ...editing, effectiveFrom: e.target.value })} /></Field>
          </div>
        )}
      </Modal>
    </div>
  );
}
