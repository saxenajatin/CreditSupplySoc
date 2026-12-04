import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Bar, BarChart, CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { api } from '../lib/api';
import { useFmt } from '../lib/hooks';
import { useAuth } from '../stores/auth';
import { useUi } from '../stores/ui';
import { Card, PageHeader, Spinner } from '../components/ui';

interface BranchKpi {
  branchId: string; code: string; name: string; nameGu: string | null; members: number; activeMembers: number; shareCapital: string;
  savingsDeposits: string; rdDeposits: string; fdDeposits: string; loansOutstanding: string; loansOverdue: string; collectionsThisMonth: string;
}
interface Summary {
  asOf: string; totalMembers: number; activeMembers: number; pendingApplications: number; newMembersThisMonth: number; pendingApprovals: number;
  shareCapital: string; savingsDeposits: string; rdDeposits: string; fdDeposits: string; fdMaturingSoon: number; cashInHand: string; bankBalance: string; membersByStatus: Record<string, number>;
  loansOutstanding: string; loansOverdueCount: number; loansOverdueAmount: string;
  collectionsToday: string; collectionsThisMonth: string; collectionsPending: number;
  branches: BranchKpi[];
  admissionsTrend: { month: string; count: number }[];
}

/** Categorical slots 1–3 (validated for colour-vision deficiency on white); exact figures are in tooltips and the table. */
const SERIES = ['#257de0', '#f47230', '#00b894'] as const;
const CHART_H = 'h-64';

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
  const can = useAuth((s) => s.can);
  const branchId = useUi((s) => s.branchId);
  const q = useQuery({ queryKey: ['dashboard', branchId], queryFn: () => api.get<Summary>('/dashboard/summary', { branchId }), refetchInterval: 120_000 });
  if (q.isLoading || !q.data) return <Spinner />;
  const d = q.data;
  const reports = can('reports.view');
  // Chart scales need numbers; the exact figures are shown as formatted strings in tooltips and in the table below.
  const branchData = d.branches.map((b) => ({
    name: b.code, label: fmt.local(b.name, b.nameGu), members: b.members, share: Number(b.shareCapital),
    savings: Number(b.savingsDeposits), rd: Number(b.rdDeposits), fd: Number(b.fdDeposits),
    loans: Number(b.loansOutstanding), overdue: Number(b.loansOverdue), collections: Number(b.collectionsThisMonth),
  }));
  const trend = d.admissionsTrend.map((m) => ({ ...m, label: `${t(`settings:months.${Number(m.month.slice(5))}`).slice(0, 3)} ${m.month.slice(2, 4)}` }));
  const money = (v: unknown) => fmt.money(String(v));
  const compact = (v: number) => fmt.num(String(v >= 1e7 ? Math.round(v / 1e5) / 100 : v >= 1e5 ? Math.round(v / 1e3) / 100 : v), v >= 1e5 ? 2 : 0) + (v >= 1e7 ? ' Cr' : v >= 1e5 ? ' L' : '');
  const branchLabel = (_: unknown, p: readonly { payload?: { label?: string } }[]) => p?.[0]?.payload?.label ?? '';
  const bar = { radius: [4, 4, 0, 0] as [number, number, number, number], maxBarSize: 36 };
  // Keep legend and tooltip in series order (recharts sorts by name otherwise); values stay in the text colour.
  const legendText = (value: string) => <span className="text-slate-700">{value}</span>;
  const order = ['savings', 'rd', 'fd', 'loans', 'overdue'];
  const tip = {
    cursor: { fill: '#f1f5f9' },
    itemStyle: { color: '#0f172a' },
    itemSorter: (item: { dataKey?: unknown }) => order.indexOf(String(item.dataKey)),
  };

  return (
    <div className="space-y-5">
      <PageHeader title={t('dashboard:title')} subtitle={t('dashboard:asOf', { date: fmt.date(d.asOf) })} />
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-4">
        <Kpi label={t('dashboard:totalMembers')} value={fmt.num(d.totalMembers)} onClick={() => navigate('/members')} />
        <Kpi label={t('dashboard:activeMembers')} value={fmt.num(d.activeMembers)} onClick={() => navigate('/members?status=ACTIVE')} />
        <Kpi label={t('dashboard:pendingApplications')} value={fmt.num(d.pendingApplications)} onClick={() => navigate('/members?status=PENDING_APPROVAL')} />
        <Kpi label={t('dashboard:newMembersThisMonth')} value={fmt.num(d.newMembersThisMonth)} />
        <Kpi label={t('dashboard:shareCapital')} value={fmt.money(d.shareCapital)} onClick={reports ? () => navigate('/reports?code=member-register') : undefined} />
        <Kpi label={t('dashboard:savingsDeposits')} value={fmt.money(d.savingsDeposits)} onClick={() => navigate('/savings/accounts')} />
        <Kpi label={t('dashboard:rdDeposits')} value={fmt.money(d.rdDeposits)} onClick={() => navigate('/rd/accounts')} />
        <Kpi label={t('dashboard:fdDeposits')} value={fmt.money(d.fdDeposits)} sub={d.fdMaturingSoon ? t('dashboard:fdMaturingSoon', { count: d.fdMaturingSoon }) : undefined}
          onClick={() => navigate(d.fdMaturingSoon ? '/fd/reports' : '/fd/accounts')} />
        <Kpi label={t('dashboard:loansOutstanding')} value={fmt.money(d.loansOutstanding)}
          sub={d.loansOverdueCount ? t('dashboard:loansOverdue', { count: d.loansOverdueCount, amount: fmt.money(d.loansOverdueAmount) }) : undefined}
          onClick={() => navigate(d.loansOverdueCount ? '/loans/reports' : '/loans')} />
        <Kpi label={t('dashboard:collectionsToday')} value={fmt.money(d.collectionsToday)}
          sub={d.collectionsPending ? t('dashboard:collectionsPending', { count: d.collectionsPending }) : undefined}
          onClick={can('agents.view') ? () => navigate('/agents/collections') : undefined} />
        <Kpi label={t('dashboard:collectionsThisMonth')} value={fmt.money(d.collectionsThisMonth)}
          onClick={reports ? () => navigate('/reports?code=collection-register') : undefined} />
        <Kpi label={t('dashboard:cashInHand')} value={fmt.money(d.cashInHand)} onClick={reports ? () => navigate('/reports?code=cash-book') : undefined} />
        <Kpi label={t('dashboard:bankBalance')} value={fmt.money(d.bankBalance)} />
        <Kpi label={t('dashboard:pendingApprovals')} value={fmt.num(d.pendingApprovals)} onClick={() => navigate('/approvals')} />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card title={t('dashboard:depositsByBranch')}>
          <div className={CHART_H}>
            <ResponsiveContainer>
              <BarChart data={branchData} barGap={2}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                <XAxis dataKey="name" tickLine={false} />
                <YAxis tickFormatter={compact} width={64} tickLine={false} axisLine={false} />
                <Tooltip {...tip} labelFormatter={branchLabel} formatter={(v, name) => [money(v), name]} />
                <Legend itemSorter={null} formatter={legendText} />
                <Bar dataKey="savings" name={t('dashboard:savingsDeposits')} fill={SERIES[0]} {...bar} />
                <Bar dataKey="rd" name={t('dashboard:rdDeposits')} fill={SERIES[1]} {...bar} />
                <Bar dataKey="fd" name={t('dashboard:fdDeposits')} fill={SERIES[2]} {...bar} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Card>
        <Card title={t('dashboard:loansByBranch')}>
          <div className={CHART_H}>
            <ResponsiveContainer>
              <BarChart data={branchData} barGap={2}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                <XAxis dataKey="name" tickLine={false} />
                <YAxis tickFormatter={compact} width={64} tickLine={false} axisLine={false} />
                <Tooltip {...tip} labelFormatter={branchLabel} formatter={(v, name) => [money(v), name]} />
                <Legend itemSorter={null} formatter={legendText} />
                <Bar dataKey="loans" name={t('dashboard:loansOutstanding')} fill={SERIES[0]} {...bar} />
                <Bar dataKey="overdue" name={t('dashboard:overdue')} fill={SERIES[1]} {...bar} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Card>
        <Card title={t('dashboard:collectionsByBranch')}>
          <div className={CHART_H}>
            <ResponsiveContainer>
              <BarChart data={branchData}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                <XAxis dataKey="name" tickLine={false} />
                <YAxis tickFormatter={compact} width={64} tickLine={false} axisLine={false} />
                <Tooltip {...tip} labelFormatter={branchLabel} formatter={(v) => [money(v), t('dashboard:collectionsThisMonth')]} />
                <Bar dataKey="collections" fill={SERIES[0]} {...bar} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Card>
        <Card title={t('dashboard:membersByBranch')}>
          <div className={CHART_H}>
            <ResponsiveContainer>
              <BarChart data={branchData}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                <XAxis dataKey="name" tickLine={false} />
                <YAxis allowDecimals={false} tickLine={false} axisLine={false} />
                <Tooltip {...tip} labelFormatter={branchLabel} formatter={(v) => [fmt.num(v as number), t('dashboard:totalMembers')]} />
                <Bar dataKey="members" fill={SERIES[0]} {...bar} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Card>
        <Card title={t('dashboard:admissionsTrend')}>
          <div className={CHART_H}>
            <ResponsiveContainer>
              <LineChart data={trend}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                <XAxis dataKey="label" tickLine={false} />
                <YAxis allowDecimals={false} tickLine={false} axisLine={false} />
                <Tooltip formatter={(v) => [fmt.num(v as number), t('dashboard:newMembersThisMonth')]} />
                <Line type="monotone" dataKey="count" stroke={SERIES[0]} strokeWidth={2} dot={{ r: 4 }} />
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

      <Card title={t('dashboard:branchComparison')}>
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200 text-sm">
            <thead className="bg-slate-50">
              <tr>
                {[t('reports:col.branch'), t('dashboard:members'), t('dashboard:shareCapital'), t('dashboard:savingsDeposits'), t('dashboard:rdDeposits'),
                  t('dashboard:fdDeposits'), t('dashboard:loansOutstanding'), t('dashboard:overdue'), t('dashboard:collectionsThisMonth')].map((h, i) => (
                  <th key={h} scope="col" className={`px-3 py-2 text-xs font-semibold uppercase tracking-wide text-slate-600 ${i ? 'text-right' : 'text-left'}`}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {d.branches.map((b) => (
                <tr key={b.branchId}>
                  <td className="px-3 py-1.5">{b.code} · {fmt.local(b.name, b.nameGu)}</td>
                  <td className="num px-3 py-1.5 text-right">{fmt.num(b.members)}</td>
                  {[b.shareCapital, b.savingsDeposits, b.rdDeposits, b.fdDeposits, b.loansOutstanding, b.loansOverdue, b.collectionsThisMonth].map((v, i) => (
                    <td key={i} className="num whitespace-nowrap px-3 py-1.5 text-right">{fmt.money(v)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
