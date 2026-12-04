import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { agentAttendanceSchema, agentSettlementSchema, agentTargetSchema } from '@cssl/shared-validation';
import { api, newIdempotencyKey } from '../../lib/api';
import { useErrorText, useFmt, useNotifyError, type Paged } from '../../lib/hooks';
import { applyServerErrors, fieldError, useZodForm } from '../../lib/form';
import { fromPaise, toPaise } from '../../lib/money';
import { useAuth } from '../../stores/auth';
import { Alert, Badge, Button, Card, DataTable, DescList, Field, Input, Modal, PageHeader, Select, Spinner, Tabs, Textarea, statusTone, useSuccess } from '../../components/ui';
import { AgentForm } from './AgentsPage';
import { CommissionsTable, type CommissionRow } from './CommissionsPage';
import {
  ACCOUNT_TYPES, AccountCell, CollectionForm, ReceiptButton, statusBadge, type AccountInfo, type AccountType, type AgentDetail, type AllocationRow,
  type CollectionRow, type SettlementRow,
} from './shared';

type Tab = 'overview' | 'accounts' | 'collections' | 'settlement' | 'commissions' | 'targets' | 'attendance';
const AMOUNT = /^\d+(\.\d{1,2})?$/;

interface Allocatable extends AccountInfo { id: string; accountType: AccountType; currentAgent: { id: string; agentCode: string; user: { fullName: string } } | null }
interface Target { id: string; periodStart: string; collectionTarget: string; accountTarget: number; remarks: string | null }
interface AttendanceRow { id: string; attendanceDate: string; status: string; checkInAt: string | null; checkOutAt: string | null; remarks: string | null }
interface Preview { expected: string; count: number; collections: CollectionRow[]; pendingSettlement: SettlementRow | null; shortageOutstanding: string }

export function AgentDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { t } = useTranslation();
  const fmt = useFmt();
  const can = useAuth((s) => s.can);
  const [tab, setTab] = useState<Tab>('overview');
  const [editing, setEditing] = useState(false);
  const [collecting, setCollecting] = useState(false);
  const q = useQuery({ queryKey: ['agent', id], queryFn: () => api.get<AgentDetail>(`/agents/${id}`) });
  if (q.isLoading || !q.data) return <Spinner />;
  const a = q.data;
  return (
    <div className="space-y-5">
      <PageHeader
        title={<span>{fmt.local(a.user.fullName, a.user.fullNameGu)} <span className="font-mono text-base text-slate-500">{a.agentCode}</span></span>}
        subtitle={<Badge tone={statusTone(a.status)}>{t(a.status === 'ACTIVE' ? 'common:active' : 'common:inactive')}</Badge>}
        actions={<>
          {can('agents.collect') && a.status === 'ACTIVE' && <Button onClick={() => setCollecting(true)}>{t('agents:recordCollection')}</Button>}
          {can('agents.manage') && <Button variant="secondary" onClick={() => setEditing(true)}>{t('common:edit')}</Button>}
        </>}
      />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label={t('agents:cashHeld')} value={fmt.money(a.cashHeld)} note={a.cashLimit ? t('agents:ofLimit', { limit: fmt.money(a.cashLimit) }) : t('agents:noLimit')} />
        <Stat label={t('agents:shortageOutstanding')} value={fmt.money(a.shortageOutstanding)} />
        <Stat label={t('agents:allocatedAccounts')} value={fmt.num(a.allocatedAccounts)} />
        <Stat label={t('agents:pendingDigital')} value={fmt.num(a.pendingDigital)} note={a.pendingSettlement ? t('agents:settlementAwaiting', { no: a.pendingSettlement.settlementNo }) : undefined} />
      </div>
      <Tabs value={tab} onChange={setTab} tabs={[
        { key: 'overview', label: t('agents:tabOverview') },
        { key: 'accounts', label: t('agents:tabAccounts') },
        { key: 'collections', label: t('agents:tabCollections') },
        { key: 'settlement', label: t('agents:tabSettlement') },
        { key: 'commissions', label: t('agents:tabCommissions') },
        { key: 'targets', label: t('agents:tabTargets') },
        { key: 'attendance', label: t('agents:tabAttendance') },
      ]} />
      {tab === 'overview' && (
        <Card>
          <DescList items={[
            [t('agents:agentCode'), <span className="font-mono">{a.agentCode}</span>],
            [t('agents:user'), `${a.user.username}${a.user.mobile ? ` · ${a.user.mobile}` : ''}`],
            [t('terms:branch'), fmt.local(a.branch.name, a.branch.nameGu)],
            [t('agents:area'), a.area ? fmt.local(a.area.name, a.area.nameGu) : null],
            [t('agents:plan'), a.plan ? `${a.plan.code} · ${fmt.local(a.plan.name, a.plan.nameGu)}` : t('agents:noPlan')],
            [t('agents:cashLimit'), a.cashLimit ? fmt.money(a.cashLimit) : t('agents:noLimit')],
            [t('agents:joiningDate'), fmt.date(a.joiningDate)],
            [t('common:remarks'), a.remarks],
          ]} />
        </Card>
      )}
      {tab === 'accounts' && <AccountsTab agent={a} />}
      {tab === 'collections' && <AgentCollections agentId={a.id} />}
      {tab === 'settlement' && <SettlementTab agent={a} />}
      {tab === 'commissions' && <AgentCommissions agentId={a.id} />}
      {tab === 'targets' && <TargetsTab agent={a} />}
      {tab === 'attendance' && <AttendanceTab agent={a} />}
      <Modal open={editing} wide title={t('agents:editAgent')} onClose={() => setEditing(false)}>
        {editing && <AgentForm agent={a} onDone={() => setEditing(false)} />}
      </Modal>
      <Modal open={collecting} wide title={t('agents:recordCollection')} onClose={() => setCollecting(false)}>
        {collecting && <CollectionForm agentId={a.id} onDone={() => setCollecting(false)} />}
      </Modal>
    </div>
  );
}

function Stat({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="rounded-lg border border-slate-200 bg-white p-3 shadow-sm">
      <div className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</div>
      <div className="num mt-1 text-lg font-semibold text-slate-900">{value}</div>
      {note && <div className="text-xs text-slate-500">{note}</div>}
    </div>
  );
}

// ── Accounts (allocations) ──────────────────────────────────────────────────
function AccountsTab({ agent }: { agent: AgentDetail }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const can = useAuth((s) => s.can);
  const qc = useQueryClient();
  const success = useSuccess();
  const notifyError = useNotifyError();
  const [all, setAll] = useState(false);
  const [adding, setAdding] = useState(false);
  const [ending, setEnding] = useState<AllocationRow | null>(null);
  const [endReason, setEndReason] = useState('');
  const rows = useQuery({ queryKey: ['agent-allocations', agent.id, all], queryFn: () => api.get<AllocationRow[]>(`/agents/${agent.id}/allocations`, { all: all ? 'true' : '' }) });
  const end = useMutation({
    mutationFn: (r: AllocationRow) => api.post(`/agents/allocations/${r.id}/end`, { reason: endReason || null }),
    onSuccess: async () => {
      success(t('agents:allocationEnded'));
      setEnding(null);
      setEndReason('');
      await Promise.all([qc.invalidateQueries({ queryKey: ['agent-allocations'] }), qc.invalidateQueries({ queryKey: ['agent', agent.id] })]);
    },
    onError: notifyError,
  });
  const manage = can('agents.manage');
  return (
    <Card title={t('agents:allocatedAccountsTitle')} actions={<div className="flex gap-2">
      <Button variant="ghost" onClick={() => setAll(!all)}>{all ? t('agents:currentOnly') : t('agents:showHistory')}</Button>
      {manage && agent.status === 'ACTIVE' && <Button onClick={() => setAdding(true)}>{t('agents:allocate')}</Button>}
    </div>}>
      <Alert>{t('agents:allocationNote')}</Alert>
      <div className="mt-3">
        <DataTable<AllocationRow>
          rows={rows.data} loading={rows.isLoading} rowKey={(r) => r.id} empty={t('agents:noAllocatedAccounts')}
          columns={[
            { key: 'acc', header: t('agents:account'), render: (r) => <AccountCell type={r.accountType} account={r.account} /> },
            { key: 'p', header: t('agents:product'), render: (r) => (r.account ? fmt.local(r.account.product, r.account.productGu) : '—') },
            { key: 'i', header: t('agents:installment'), align: 'right', render: (r) => fmt.money(r.account?.installmentAmount) },
            { key: 'f', header: t('agents:period'), render: (r) => `${fmt.date(r.fromDate)} – ${r.toDate ? fmt.date(r.toDate) : t('agents:current')}` },
            { key: 'r', header: t('common:reason'), render: (r) => r.endReason ?? r.reason ?? '' },
            { key: 'x', header: '', render: (r) => manage && r.activeSlot === 1 ? <Button variant="ghost" onClick={() => setEnding(r)}>{t('agents:endAllocation')}</Button> : null },
          ]}
        />
      </div>
      <Modal open={adding} wide title={t('agents:allocate')} onClose={() => setAdding(false)}>
        {adding && <AllocateForm agent={agent} onDone={() => setAdding(false)} />}
      </Modal>
      <Modal open={!!ending} title={t('agents:endAllocation')} onClose={() => setEnding(null)}
        footer={<><Button variant="secondary" onClick={() => setEnding(null)}>{t('common:cancel')}</Button><Button variant="danger" loading={end.isPending} onClick={() => ending && end.mutate(ending)}>{t('common:confirm')}</Button></>}>
        {ending && <div className="space-y-3"><AccountCell type={ending.accountType} account={ending.account} />
          <Field label={t('common:reason')}><Textarea value={endReason} onChange={(e) => setEndReason(e.target.value)} /></Field></div>}
      </Modal>
    </Card>
  );
}

function AllocateForm({ agent, onDone }: { agent: AgentDetail; onDone: () => void }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const qc = useQueryClient();
  const success = useSuccess();
  const errorText = useErrorText();
  const [type, setType] = useState<AccountType>('RD');
  const [search, setSearch] = useState('');
  const [fromDate, setFromDate] = useState(new Date().toISOString().slice(0, 10));
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const rows = useQuery({
    queryKey: ['agent-allocatable', agent.id, type, search],
    queryFn: () => api.get<Allocatable[]>(`/agents/${agent.id}/allocatable`, { accountType: type, q: search.trim() }),
  });
  const allocate = async (r: Allocatable) => {
    setError(null);
    setBusy(r.id);
    try {
      await api.post(`/agents/${agent.id}/allocations`, { accountType: type, accountId: r.id, fromDate, reason: reason || null });
      success(t('agents:allocated'));
      await Promise.all([qc.invalidateQueries({ queryKey: ['agent-allocations'] }), qc.invalidateQueries({ queryKey: ['agent-allocatable'] }), qc.invalidateQueries({ queryKey: ['agent', agent.id] })]);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="space-y-3">
      {error && <Alert tone="error">{error}</Alert>}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
        <Field label={t('agents:accountType')}>
          <Select value={type} onChange={(e) => setType(e.target.value as AccountType)}>{ACCOUNT_TYPES.map((k) => <option key={k} value={k}>{t(`agents:accountTypes.${k}`)}</option>)}</Select>
        </Field>
        <Field label={t('common:search')} className="sm:col-span-3"><Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t('agents:accountSearch')} /></Field>
        <Field label={t('agents:fromDate')}><Input type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} /></Field>
        <Field label={t('common:reason')} className="sm:col-span-3"><Input value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      </div>
      <DataTable<Allocatable>
        rows={rows.data} loading={rows.isLoading} rowKey={(r) => r.id} empty={t('agents:noAccountsFound')}
        columns={[
          { key: 'acc', header: t('agents:account'), render: (r) => <AccountCell type={r.accountType} account={r} /> },
          { key: 'p', header: t('agents:product'), render: (r) => fmt.local(r.product, r.productGu) },
          { key: 'c', header: t('agents:currentAgent'), render: (r) => (r.currentAgent ? `${r.currentAgent.agentCode} · ${r.currentAgent.user.fullName}` : '—') },
          { key: 'x', header: '', render: (r) => r.currentAgent?.id === agent.id ? <Badge tone="green">{t('agents:allocatedHere')}</Badge>
            : <Button variant="secondary" loading={busy === r.id} onClick={() => allocate(r)}>{r.currentAgent ? t('agents:reallocate') : t('agents:allocate')}</Button> },
        ]}
      />
      <div className="flex justify-end"><Button variant="secondary" onClick={onDone}>{t('common:close')}</Button></div>
    </div>
  );
}

// ── Collections ─────────────────────────────────────────────────────────────
function AgentCollections({ agentId }: { agentId: string }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const [page, setPage] = useState(1);
  const rows = useQuery({
    queryKey: ['agent-collections', agentId, page],
    queryFn: () => api.get<Paged<CollectionRow>>('/agents/collections', { agentId, page, pageSize: 25 }),
  });
  return (
    <DataTable<CollectionRow>
      rows={rows.data?.data} loading={rows.isLoading} rowKey={(r) => r.id} page={page} pageSize={25} total={rows.data?.total} onPage={setPage}
      empty={t('agents:noCollections')}
      columns={[
        { key: 'd', header: t('agents:valueDate'), render: (r) => fmt.date(r.valueDate) },
        { key: 'r', header: t('terms:receiptNumber'), render: (r) => <span className="font-mono">{r.receiptNo ?? '—'}</span> },
        { key: 'a', header: t('agents:account'), render: (r) => <AccountCell type={r.accountType} account={r.account} /> },
        { key: 'm', header: t('terms:paymentMode'), render: (r) => t(`common:paymentModes.${r.paymentMode}`) },
        { key: 'amt', header: t('terms:amount'), align: 'right', render: (r) => fmt.money(r.amount) },
        { key: 's', header: t('common:status'), render: (r) => statusBadge(t, 'collection', r.status) },
        { key: 'x', header: '', render: (r) => (r.status === 'POSTED' ? <ReceiptButton collectionId={r.id} /> : null) },
      ]}
    />
  );
}

// ── Settlement ──────────────────────────────────────────────────────────────
function SettlementTab({ agent }: { agent: AgentDetail }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const navigate = useNavigate();
  const can = useAuth((s) => s.can);
  const qc = useQueryClient();
  const success = useSuccess();
  const errorText = useErrorText();
  const [key] = useState(newIdempotencyKey);
  const [error, setError] = useState<string | null>(null);
  const today = new Date().toISOString().slice(0, 10);
  const form = useZodForm(agentSettlementSchema, { settlementDate: today, receivedAmount: '', remarks: '' });
  const upTo = form.watch('settlementDate') || today;
  const preview = useQuery({ queryKey: ['agent-settlement-preview', agent.id, upTo], queryFn: () => api.get<Preview>(`/agents/${agent.id}/settlement-preview`, { upTo }) });
  const history = useQuery({ queryKey: ['agent-settlements', agent.id], queryFn: () => api.get<Paged<SettlementRow>>('/agents/settlements', { agentId: agent.id, pageSize: 50 }) });
  const received = String(form.watch('receivedAmount') ?? '');
  const diff = preview.data && AMOUNT.test(received) ? toPaise(preview.data.expected) - toPaise(received) : null;
  const onSubmit = form.handleSubmit(async (v) => {
    setError(null);
    try {
      const r = await api.post<{ id: string; approval: { status: string } }>(`/agents/${agent.id}/settlements`, v, key);
      success(r.approval.status === 'PENDING' ? t('common:submittedForApproval') : t('common:executedImmediately'));
      form.reset({ settlementDate: today, receivedAmount: '', remarks: '' });
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['agent-settlement-preview'] }), qc.invalidateQueries({ queryKey: ['agent-settlements'] }),
        qc.invalidateQueries({ queryKey: ['agent', agent.id] }), qc.invalidateQueries({ queryKey: ['approvals-count'] }),
      ]);
    } catch (e) {
      if (!applyServerErrors(form, e)) setError(errorText(e));
    }
  });
  const p = preview.data;
  return (
    <div className="space-y-5">
      <Card title={t('agents:cashToSettle')}>
        {p?.pendingSettlement && <div className="mb-3"><Alert tone="warning">{t('agents:settlementAwaiting', { no: p.pendingSettlement.settlementNo })}</Alert></div>}
        {p && (
          <>
            <p className="mb-3 text-sm">{t('agents:expectedSummary', { count: p.count, amount: fmt.money(p.expected) })}</p>
            <DataTable<CollectionRow>
              rows={p.collections} rowKey={(r) => r.id} empty={t('agents:nothingToSettle')}
              columns={[
                { key: 'd', header: t('agents:valueDate'), render: (r) => fmt.date(r.valueDate) },
                { key: 'r', header: t('terms:receiptNumber'), render: (r) => <span className="font-mono">{r.receiptNo}</span> },
                { key: 'a', header: t('agents:account'), render: (r) => <AccountCell type={r.accountType} account={r.account} /> },
                { key: 'amt', header: t('terms:amount'), align: 'right', render: (r) => fmt.money(fromPaise(toPaise(r.amount) + toPaise(r.lateFee))) },
              ]}
            />
          </>
        )}
        {can('agents.settle') && p && p.count > 0 && !p.pendingSettlement && (
          <form onSubmit={onSubmit} className="mt-4 space-y-3 border-t border-slate-100 pt-4" noValidate>
            {error && <Alert tone="error">{error}</Alert>}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <Field label={t('agents:settlementDate')} error={fieldError(form, 'settlementDate')} hint={t('agents:settlementDateHint')}><Input type="date" {...form.register('settlementDate')} /></Field>
              <Field label={t('agents:receivedAmount')} required error={fieldError(form, 'receivedAmount')}><Input inputMode="decimal" {...form.register('receivedAmount')} /></Field>
              <div className="flex items-end pb-2 text-sm">
                {diff !== null && (diff === 0n ? <Badge tone="green">{t('agents:exactMatch')}</Badge>
                  : diff > 0n ? <Badge tone="red">{t('agents:shortageOf', { amount: fmt.money(fromPaise(diff)) })}</Badge>
                    : <Badge tone="amber">{t('agents:excessOf', { amount: fmt.money(fromPaise(-diff)) })}</Badge>)}
              </div>
            </div>
            <Field label={t('common:remarks')}><Textarea {...form.register('remarks')} /></Field>
            <div className="flex justify-end"><Button type="submit" loading={form.formState.isSubmitting}>{t('agents:submitSettlement')}</Button></div>
          </form>
        )}
      </Card>
      <Card title={t('agents:settlementHistory')}>
        <SettlementsTable rows={history.data?.data} loading={history.isLoading} onOpen={(s) => navigate(`/agents/settlements/${s.id}`)} hideAgent />
      </Card>
    </div>
  );
}

export function SettlementsTable({ rows, loading, onOpen, hideAgent }: { rows?: SettlementRow[]; loading?: boolean; onOpen: (s: SettlementRow) => void; hideAgent?: boolean }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  return (
    <DataTable<SettlementRow>
      rows={rows} loading={loading} rowKey={(s) => s.id} empty={t('agents:noSettlements')} onRowClick={onOpen}
      columns={[
        { key: 'no', header: t('agents:settlementNo'), render: (s) => <span className="font-mono">{s.settlementNo}</span> },
        { key: 'd', header: t('agents:settlementDate'), render: (s) => fmt.date(s.settlementDate) },
        ...(hideAgent ? [] : [{ key: 'a', header: t('agents:agent'), render: (s: SettlementRow) => `${s.agent.agentCode} · ${fmt.local(s.agent.user.fullName, s.agent.user.fullNameGu)}` }]),
        { key: 'e', header: t('agents:expected'), align: 'right', render: (s) => fmt.money(s.expectedAmount) },
        { key: 'r', header: t('agents:received'), align: 'right', render: (s) => fmt.money(s.receivedAmount) },
        { key: 'sx', header: t('agents:difference'), align: 'right', render: (s) => s.shortage !== '0' ? <span className="text-red-700">−{fmt.money(s.shortage)}</span> : s.excess !== '0' ? <span className="text-amber-700">+{fmt.money(s.excess)}</span> : '—' },
        { key: 's', header: t('common:status'), render: (s) => statusBadge(t, 'settlement', s.status) },
      ]}
    />
  );
}

// ── Commissions ─────────────────────────────────────────────────────────────
function AgentCommissions({ agentId }: { agentId: string }) {
  const rows = useQuery({ queryKey: ['agent-commissions', agentId], queryFn: () => api.get<CommissionRow[]>('/agents/commissions', { agentId }) });
  return <CommissionsTable rows={rows.data} loading={rows.isLoading} hideAgent />;
}

// ── Targets ─────────────────────────────────────────────────────────────────
function TargetsTab({ agent }: { agent: AgentDetail }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const can = useAuth((s) => s.can);
  const qc = useQueryClient();
  const success = useSuccess();
  const errorText = useErrorText();
  const [error, setError] = useState<string | null>(null);
  const rows = useQuery({ queryKey: ['agent-targets', agent.id], queryFn: () => api.get<Target[]>(`/agents/${agent.id}/targets`) });
  const form = useZodForm(agentTargetSchema, { month: new Date().toISOString().slice(0, 7), collectionTarget: '', accountTarget: '0', remarks: '' });
  const onSubmit = form.handleSubmit(async (v) => {
    setError(null);
    try {
      await api.put(`/agents/${agent.id}/targets`, v);
      success(t('common:savedSuccessfully'));
      await qc.invalidateQueries({ queryKey: ['agent-targets', agent.id] });
    } catch (e) {
      if (!applyServerErrors(form, e)) setError(errorText(e));
    }
  });
  return (
    <div className="space-y-5">
      {can('agents.manage') && (
        <Card title={t('agents:setTarget')}>
          <form onSubmit={onSubmit} className="space-y-3" noValidate>
            {error && <Alert tone="error">{error}</Alert>}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
              <Field label={t('agents:month')} required error={fieldError(form, 'month')}><Input type="month" {...form.register('month')} /></Field>
              <Field label={t('agents:collectionTarget')} required error={fieldError(form, 'collectionTarget')}><Input inputMode="decimal" {...form.register('collectionTarget')} /></Field>
              <Field label={t('agents:accountTarget')} error={fieldError(form, 'accountTarget')} hint={t('agents:accountTargetHint')}><Input inputMode="numeric" {...form.register('accountTarget')} /></Field>
              <Field label={t('common:remarks')}><Input {...form.register('remarks')} /></Field>
            </div>
            <div className="flex justify-end"><Button type="submit" loading={form.formState.isSubmitting}>{t('common:save')}</Button></div>
          </form>
        </Card>
      )}
      <DataTable<Target>
        rows={rows.data} loading={rows.isLoading} rowKey={(r) => r.id} empty={t('agents:noTargets')}
        columns={[
          { key: 'm', header: t('agents:month'), render: (r) => r.periodStart.slice(0, 7) },
          { key: 'c', header: t('agents:collectionTarget'), align: 'right', render: (r) => fmt.money(r.collectionTarget) },
          { key: 'a', header: t('agents:accountTarget'), align: 'right', render: (r) => fmt.num(r.accountTarget) },
          { key: 'r', header: t('common:remarks'), render: (r) => r.remarks },
        ]}
      />
      <p className="text-sm text-slate-600"><Link className="text-brand-700 underline" to="/agents/reports">{t('agents:seeAchievement')}</Link></p>
    </div>
  );
}

// ── Attendance ──────────────────────────────────────────────────────────────
function AttendanceTab({ agent }: { agent: AgentDetail }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const can = useAuth((s) => s.can);
  const qc = useQueryClient();
  const success = useSuccess();
  const errorText = useErrorText();
  const [month, setMonth] = useState(new Date().toISOString().slice(0, 7));
  const [error, setError] = useState<string | null>(null);
  const rows = useQuery({
    queryKey: ['agent-attendance', agent.id, month],
    queryFn: () => api.get<{ rows: AttendanceRow[]; summary: Record<string, number> }>(`/agents/${agent.id}/attendance`, { month }),
  });
  const form = useZodForm(agentAttendanceSchema, { date: new Date().toISOString().slice(0, 10), status: 'PRESENT', remarks: '' });
  const onSubmit = form.handleSubmit(async (v) => {
    setError(null);
    try {
      await api.post(`/agents/${agent.id}/attendance`, v);
      success(t('common:savedSuccessfully'));
      await qc.invalidateQueries({ queryKey: ['agent-attendance', agent.id] });
    } catch (e) {
      if (!applyServerErrors(form, e)) setError(errorText(e));
    }
  });
  return (
    <div className="space-y-5">
      {can('agents.attendance.manage') && (
        <Card title={t('agents:markAttendance')}>
          <form onSubmit={onSubmit} className="space-y-3" noValidate>
            {error && <Alert tone="error">{error}</Alert>}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
              <Field label={t('common:date')} required error={fieldError(form, 'date')}><Input type="date" {...form.register('date')} /></Field>
              <Field label={t('common:status')} required><Select {...form.register('status')}>{['PRESENT', 'ABSENT', 'HALF_DAY', 'LEAVE'].map((s) => <option key={s} value={s}>{t(`agents:attendanceStatuses.${s}`)}</option>)}</Select></Field>
              <Field label={t('common:remarks')} className="sm:col-span-2"><Input {...form.register('remarks')} /></Field>
            </div>
            <div className="flex justify-end"><Button type="submit" loading={form.formState.isSubmitting}>{t('common:save')}</Button></div>
          </form>
        </Card>
      )}
      <Card title={t('agents:monthlyAttendance')} actions={<Input type="month" className="w-44" value={month} onChange={(e) => setMonth(e.target.value)} aria-label={t('agents:month')} />}>
        {rows.data && (
          <div className="mb-3 flex flex-wrap gap-2">
            {Object.entries(rows.data.summary).map(([k, v]) => <Badge key={k} tone={k === 'PRESENT' ? 'green' : k === 'ABSENT' ? 'red' : 'amber'}>{t(`agents:attendanceStatuses.${k}`)}: {fmt.num(v)}</Badge>)}
          </div>
        )}
        <DataTable<AttendanceRow>
          rows={rows.data?.rows} loading={rows.isLoading} rowKey={(r) => r.id} empty={t('agents:noAttendance')}
          columns={[
            { key: 'd', header: t('common:date'), render: (r) => fmt.date(r.attendanceDate) },
            { key: 's', header: t('common:status'), render: (r) => t(`agents:attendanceStatuses.${r.status}`) },
            { key: 'in', header: t('agents:checkIn'), render: (r) => (r.checkInAt ? fmt.dateTime(r.checkInAt) : '—') },
            { key: 'out', header: t('agents:checkOut'), render: (r) => (r.checkOutAt ? fmt.dateTime(r.checkOutAt) : '—') },
            { key: 'r', header: t('common:remarks'), render: (r) => r.remarks },
          ]}
        />
      </Card>
    </div>
  );
}
