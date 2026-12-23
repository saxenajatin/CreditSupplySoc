import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { useFmt, type Paged } from '../../lib/hooks';
import { Badge, DataTable, Input, Modal, PageHeader, Select } from '../../components/ui';

interface LoginRow { id: string; username: string; clientApp: string; success: boolean; failureCode: string | null; ipAddress: string | null; userAgent: string | null; occurredAt: string }
/** An audit error code as its translated message. The log keeps no params, so placeholders such as {{limit}} show as an ellipsis. */
const errorLabel = (t: (k: string, o?: Record<string, unknown>) => string, code: string) =>
  t(`errors:${code}`, { defaultValue: code }).replace(/\{\{\s*\w+\s*\}\}/g, '…');

interface AuditRow { id: string; occurredAt: string; userId: string | null; action: string; entityType: string | null; entityId: string | null; success: boolean; errorCode: string | null; ipAddress: string | null; beforeData: unknown; afterData: unknown; traceId: string | null }

export function LoginHistoryPage() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const [page, setPage] = useState(1);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const rows = useQuery({ queryKey: ['login-history', page, q, status], queryFn: () => api.get<Paged<LoginRow>>('/audit/login-history', { page, pageSize: 50, q, status }) });
  return (
    <div>
      <PageHeader title={t('users:loginHistory')} />
      <div className="mb-3 flex flex-wrap gap-2">
        <Input className="max-w-xs" placeholder={t('users:username')} value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} />
        <Select className="w-auto" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
          <option value="">{t('common:all')}</option><option value="SUCCESS">{t('users:success')}</option><option value="FAILED">{t('users:failed')}</option>
        </Select>
      </div>
      <DataTable<LoginRow>
        rows={rows.data?.data} loading={rows.isLoading} rowKey={(r) => r.id} page={page} pageSize={50} total={rows.data?.total} onPage={setPage}
        columns={[
          { key: 'w', header: t('users:when'), render: (r) => fmt.dateTime(r.occurredAt) },
          { key: 'u', header: t('users:username'), render: (r) => <span className="font-mono">{r.username}</span> },
          { key: 'c', header: t('users:client'), render: (r) => r.clientApp },
          { key: 'r', header: t('users:result'), render: (r) => (r.success ? <Badge tone="green">{t('users:success')}</Badge> : <Badge tone="red">{t(`errors:${r.failureCode}`, { defaultValue: r.failureCode ?? '' })}</Badge>) },
          { key: 'ip', header: t('auth:ipAddress'), render: (r) => r.ipAddress },
        ]}
      />
    </div>
  );
}

export function ActivityLogPage() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const [page, setPage] = useState(1);
  const [q, setQ] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [open, setOpen] = useState<AuditRow | null>(null);
  const rows = useQuery({ queryKey: ['activity', page, q, from, to], queryFn: () => api.get<Paged<AuditRow>>('/audit/activity', { page, pageSize: 50, q, from, to }) });
  return (
    <div>
      <PageHeader title={t('users:activityLog')} />
      <div className="mb-3 flex flex-wrap gap-2">
        <Input className="max-w-xs" placeholder={t('users:action')} value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} />
        <Input type="date" className="w-auto" aria-label={t('common:from')} value={from} onChange={(e) => { setFrom(e.target.value); setPage(1); }} />
        <Input type="date" className="w-auto" aria-label={t('common:to')} value={to} onChange={(e) => { setTo(e.target.value); setPage(1); }} />
      </div>
      <DataTable<AuditRow>
        rows={rows.data?.data} loading={rows.isLoading} rowKey={(r) => r.id} page={page} pageSize={50} total={rows.data?.total} onPage={setPage} onRowClick={setOpen}
        columns={[
          { key: 'w', header: t('users:when'), render: (r) => fmt.dateTime(r.occurredAt) },
          { key: 'a', header: t('users:action'), render: (r) => <span className="font-mono text-xs">{r.action}</span> },
          { key: 'e', header: t('users:entity'), render: (r) => <span className="text-xs">{r.entityType} {r.entityId?.slice(0, 8)}</span> },
          { key: 'r', header: t('users:result'), render: (r) => (r.success ? <Badge tone="green">{t('users:success')}</Badge> : <span title={r.errorCode ?? undefined}><Badge tone="red">{r.errorCode ? errorLabel(t, r.errorCode) : t('users:failed')}</Badge></span>) },
          { key: 'ip', header: t('auth:ipAddress'), render: (r) => r.ipAddress },
        ]}
      />
      <Modal open={!!open} title={open?.action ?? ''} onClose={() => setOpen(null)} wide>
        {open && (
          <div className="grid gap-3 md:grid-cols-2">
            <div><div className="mb-1 text-xs font-semibold uppercase text-slate-500">{t('users:before')}</div><pre className="max-h-96 overflow-auto rounded bg-slate-50 p-2 text-xs">{JSON.stringify(open.beforeData, null, 2)}</pre></div>
            <div><div className="mb-1 text-xs font-semibold uppercase text-slate-500">{t('users:after')}</div><pre className="max-h-96 overflow-auto rounded bg-slate-50 p-2 text-xs">{JSON.stringify(open.afterData, null, 2)}</pre></div>
            <div className="text-xs text-slate-500 md:col-span-2">{t('common:traceId', { traceId: open.traceId ?? '—' })}</div>
          </div>
        )}
      </Modal>
    </div>
  );
}
