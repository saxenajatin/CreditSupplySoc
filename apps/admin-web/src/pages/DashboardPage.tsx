import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Bar, BarChart, CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { api } from '../lib/api';
import { useFmt } from '../lib/hooks';
import { useUi } from '../stores/ui';
import { Alert, Card, PageHeader, Spinner } from '../components/ui';

interface Summary {
  asOf: string; totalMembers: number; activeMembers: number; pendingApplications: number; newMembersThisMonth: number; pendingApprovals: number;
  shareCapital: string; savingsDeposits: string; rdDeposits: string; fdDeposits: string; fdMaturingSoon: number; cashInHand: string; bankBalance: string; membersByStatus: Record<string, number>;
  loansOutstanding: string; loansOverdueCount: number; loansOverdueAmount: string;
  branches: { branchId: string; code: string; name: string; nameGu: string | null; members: number; activeMembers: number; shareCapital: string }[];
  admissionsTrend: { month: string; count: number }[];
}

function Kpi({ label, value, sub, onClick }: { label: string; value: ReactNode; sub?: string; onClick?: () => void }) {
  return (
    <button type="button" onClick={onClick} disabled={!onClick} className="rounded-lg border border-slate-200 bg-white p-4 text-left shadow-sm enabled:hover:border-brand-500">
      <div className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</div>
      <div className="num mt-1 text-2xl font-bold text-slate-900">{value}</div>
      {sub && <div className="mt-0.5 text-xs font-medium text-amber-700">{sub}</div>}
    </button>
  );
}

export function DashboardPage() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const navigate = useNavigate();
  const branchId = useUi((s) => s.branchId);
  const q = useQuery({ queryKey: ['dashboard', branchId], queryFn: () => api.get<Summary>('/dashboard/summary', { branchId }), refetchInterval: 120_000 });
  if (q.isLoading || !q.data) return <Spinner />;
  const d = q.data;
  // Chart scales need numbers; the exact figures are shown as formatted strings in tooltips and labels.
  const branchData = d.branches.map((b) => ({ name: b.code, label: fmt.local(b.name, b.nameGu), members: b.members, share: Number(b.shareCapital), shareText: fmt.money(b.shareCapital) }));
  const trend = d.admissionsTrend.map((m) => ({ ...m, label: `${t(`settings:months.${Number(m.month.slice(5))}`).slice(0, 3)} ${m.month.slice(2, 4)}` }));
  return (
    <div className="space-y-5">
      <PageHeader title={t('dashboard:title')} subtitle={t('dashboard:asOf', { date: fmt.date(d.asOf) })} />
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
        <Kpi label={t('dashboard:totalMembers')} value={fmt.num(d.totalMembers)} onClick={() => navigate('/members')} />
        <Kpi label={t('dashboard:activeMembers')} value={fmt.num(d.activeMembers)} onClick={() => navigate('/members?status=ACTIVE')} />
        <Kpi label={t('dashboard:pendingApplications')} value={fmt.num(d.pendingApplications)} onClick={() => navigate('/members?status=PENDING_APPROVAL')} />
        <Kpi label={t('dashboard:newMembersThisMonth')} value={fmt.num(d.newMembersThisMonth)} />
        <Kpi label={t('dashboard:shareCapital')} value={fmt.money(d.shareCapital)} />
        <Kpi label={t('dashboard:savingsDeposits')} value={fmt.money(d.savingsDeposits)} onClick={() => navigate('/savings/accounts')} />
        <Kpi label={t('dashboard:rdDeposits')} value={fmt.money(d.rdDeposits)} onClick={() => navigate('/rd/accounts')} />
        <Kpi label={t('dashboard:fdDeposits')} value={fmt.money(d.fdDeposits)} sub={d.fdMaturingSoon ? t('dashboard:fdMaturingSoon', { count: d.fdMaturingSoon }) : undefined}
          onClick={() => navigate(d.fdMaturingSoon ? '/fd/reports' : '/fd/accounts')} />
        <Kpi label={t('dashboard:loansOutstanding')} value={fmt.money(d.loansOutstanding)}
          sub={d.loansOverdueCount ? t('dashboard:loansOverdue', { count: d.loansOverdueCount, amount: fmt.money(d.loansOverdueAmount) }) : undefined}
          onClick={() => navigate(d.loansOverdueCount ? '/loans/reports' : '/loans')} />
        <Kpi label={t('dashboard:cashInHand')} value={fmt.money(d.cashInHand)} />
        <Kpi label={t('dashboard:bankBalance')} value={fmt.money(d.bankBalance)} />
        <Kpi label={t('dashboard:pendingApprovals')} value={fmt.num(d.pendingApprovals)} onClick={() => navigate('/approvals')} />
      </div>
      <Alert>{t('dashboard:laterPhases')}</Alert>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title={t('dashboard:membersByBranch')}>
          <div className="h-64">
            <ResponsiveContainer>
              <BarChart data={branchData}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} />
                <XAxis dataKey="name" />
                <YAxis allowDecimals={false} />
                <Tooltip labelFormatter={(_, p) => p?.[0]?.payload?.label ?? ''} formatter={(v) => [fmt.num(v as number), t('dashboard:totalMembers')]} />
                <Bar dataKey="members" fill="#2f5f96" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Card>
        <Card title={t('dashboard:shareCapitalByBranch')}>
          <div className="h-64">
            <ResponsiveContainer>
              <BarChart data={branchData}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} />
                <XAxis dataKey="name" />
                <YAxis />
                <Tooltip labelFormatter={(_, p) => p?.[0]?.payload?.label ?? ''} formatter={(_, __, item) => [item.payload.shareText, t('dashboard:shareCapital')]} />
                <Bar dataKey="share" fill="#1f3a5f" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Card>
        <Card title={t('dashboard:admissionsTrend')}>
          <div className="h-64">
            <ResponsiveContainer>
              <LineChart data={trend}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} />
                <XAxis dataKey="label" />
                <YAxis allowDecimals={false} />
                <Tooltip formatter={(v) => [fmt.num(v as number), t('dashboard:newMembersThisMonth')]} />
                <Line type="monotone" dataKey="count" stroke="#2f5f96" strokeWidth={2} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </Card>
        <Card title={t('dashboard:membersByStatus')}>
          <ul className="divide-y divide-slate-100 text-sm">
            {Object.entries(d.membersByStatus).map(([s, n]) => (
              <li key={s} className="flex justify-between py-2"><span>{t(`members:statuses.${s}`)}</span><span className="num font-semibold">{fmt.num(n)}</span></li>
            ))}
          </ul>
        </Card>
      </div>
    </div>
  );
}
