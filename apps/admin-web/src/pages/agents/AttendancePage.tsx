import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { useFmt, useNotifyError } from '../../lib/hooks';
import { useAuth } from '../../stores/auth';
import { useUi } from '../../stores/ui';
import { Badge, DataTable, Input, PageHeader, Select } from '../../components/ui';

const STATUSES = ['PRESENT', 'ABSENT', 'HALF_DAY', 'LEAVE'] as const;

interface RegisterRow {
  agentId: string; agentCode: string; branchId: string; name: string; nameGu: string | null;
  attendance: { status: string; checkInAt: string | null; checkOutAt: string | null; remarks: string | null } | null;
}

export function AttendancePage() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const can = useAuth((s) => s.can);
  const qc = useQueryClient();
  const notifyError = useNotifyError();
  const branchId = useUi((s) => s.branchId);
  const today = new Date().toISOString().slice(0, 10);
  const [date, setDate] = useState(today);
  const [busy, setBusy] = useState<string | null>(null);
  const rows = useQuery({
    queryKey: ['agent-attendance-register', branchId ?? '', date],
    queryFn: () => api.get<{ date: string; rows: RegisterRow[] }>('/agents/attendance', { date, branchId }),
  });
  const mark = async (r: RegisterRow, status: string) => {
    setBusy(r.agentId);
    try {
      await api.post(`/agents/${r.agentId}/attendance`, { date, status, remarks: r.attendance?.remarks ?? null });
      await qc.invalidateQueries({ queryKey: ['agent-attendance-register'] });
      await qc.invalidateQueries({ queryKey: ['agent-attendance', r.agentId] });
    } catch (e) {
      notifyError(e);
    } finally {
      setBusy(null);
    }
  };
  const list = rows.data?.rows ?? [];
  const counts = Object.fromEntries(STATUSES.map((s) => [s, list.filter((r) => r.attendance?.status === s).length]));
  const unmarked = list.filter((r) => !r.attendance).length;
  const manage = can('agents.attendance.manage');
  return (
    <div>
      <PageHeader title={t('agents:attendanceTitle')} subtitle={t('agents:attendanceSubtitle')}
        actions={<Input type="date" className="w-44" max={today} aria-label={t('common:date')} value={date} onChange={(e) => setDate(e.target.value)} />} />
      <div className="mb-3 flex flex-wrap gap-2">
        {STATUSES.map((s) => <Badge key={s} tone={s === 'PRESENT' ? 'green' : s === 'ABSENT' ? 'red' : 'amber'}>{t(`agents:attendanceStatuses.${s}`)}: {fmt.num(counts[s])}</Badge>)}
        <Badge>{t('agents:notMarked')}: {fmt.num(unmarked)}</Badge>
      </div>
      <DataTable<RegisterRow>
        rows={rows.data?.rows} loading={rows.isLoading} rowKey={(r) => r.agentId} empty={t('agents:noAgents')}
        columns={[
          { key: 'c', header: t('agents:agentCode'), render: (r) => <Link className="font-mono text-brand-700 hover:underline" to={`/agents/${r.agentId}`}>{r.agentCode}</Link> },
          { key: 'n', header: t('common:name'), render: (r) => fmt.local(r.name, r.nameGu) },
          { key: 'in', header: t('agents:checkIn'), render: (r) => (r.attendance?.checkInAt ? fmt.dateTime(r.attendance.checkInAt) : '—') },
          { key: 'out', header: t('agents:checkOut'), render: (r) => (r.attendance?.checkOutAt ? fmt.dateTime(r.attendance.checkOutAt) : '—') },
          {
            key: 's', header: t('common:status'), render: (r) => manage ? (
              <Select className="w-40" aria-label={t('common:status')} disabled={busy === r.agentId} value={r.attendance?.status ?? ''} onChange={(e) => e.target.value && mark(r, e.target.value)}>
                <option value="">{t('agents:notMarked')}</option>
                {STATUSES.map((s) => <option key={s} value={s}>{t(`agents:attendanceStatuses.${s}`)}</option>)}
              </Select>
            ) : r.attendance ? t(`agents:attendanceStatuses.${r.attendance.status}`) : t('agents:notMarked'),
          },
        ]}
      />
    </div>
  );
}
