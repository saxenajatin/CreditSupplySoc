import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { useErrorText, useFmt } from '../../lib/hooks';
import { useUi } from '../../stores/ui';
import { Alert, Card, DataTable, Field, Input, PageHeader, Select, Tabs } from '../../components/ui';
import { isoDate, useFdSchemes, useInterestLabel, type FdAccountRow } from './shared';

interface Maturities { from: string; to: string; data: FdAccountRow[]; count: number; totalMaturityAmount: string }
interface InterestRow {
  accountId: string; accountNo: string; interestType: string; principal: string; ratePercent: string; maturityDate: string;
  interestPayable: string; accruedFrom: string; accruedInterest: string;
  member: { id: string; memberNo: string | null; fullName: string; fullNameGu: string | null };
  scheme: { id: string; code: string };
}
interface InterestReport { asOf: string; rows: InterestRow[]; totalPayable: string; totalAccrued: string; total: string }

function MaturityRegister() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const navigate = useNavigate();
  const errorText = useErrorText();
  const branchId = useUi((s) => s.branchId);
  const interestLabel = useInterestLabel();
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const q = useQuery({
    queryKey: ['fd-maturities', from, to, branchId],
    queryFn: () => api.get<Maturities>('/fd/maturities', { from: isoDate(from) ? from : undefined, to: isoDate(to) ? to : undefined, branchId }),
  });
  return (
    <div className="space-y-3">
      <Alert>{t('fd:maturityRegisterHelp')}</Alert>
      <div className="flex flex-wrap items-end gap-3">
        <Field label={t('fd:from')}><Input type="date" value={from || q.data?.from || ''} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field label={t('fd:to')}><Input type="date" value={to || q.data?.to || ''} onChange={(e) => setTo(e.target.value)} /></Field>
        {q.data && <div className="pb-2 text-sm font-medium">{t('fd:maturityTotal', { count: q.data.count, amount: fmt.money(q.data.totalMaturityAmount) })}</div>}
      </div>
      {q.error && <Alert tone="error">{errorText(q.error)}</Alert>}
      <DataTable<FdAccountRow> rows={q.data?.data} loading={q.isLoading} rowKey={(r) => r.id} empty={t('fd:noMaturities')}
        onRowClick={(r) => navigate(`/fd/accounts/${r.id}`)} columns={[
          { key: 'd', header: t('fd:maturityDate'), render: (r) => fmt.date(r.maturityDate) },
          { key: 'no', header: t('fd:accountNo'), render: (r) => <span className="font-mono">{r.accountNo}</span> },
          { key: 'm', header: t('terms:member'), render: (r) => <div>{fmt.local(r.member.fullName, r.member.fullNameGu)}<div className="text-xs text-slate-500">{r.member.memberNo} · {r.member.mobile}</div></div> },
          { key: 's', header: t('fd:scheme'), render: (r) => <div>{r.scheme.code}<div className="text-xs text-slate-500">{interestLabel(r.interestType, r.payoutFrequency)}</div></div> },
          { key: 'p', header: t('fd:principal'), align: 'right', render: (r) => fmt.money(r.principal) },
          { key: 'a', header: t('fd:maturityAmount'), align: 'right', render: (r) => fmt.money(r.maturityAmount) },
        ]} />
    </div>
  );
}

function InterestPayable() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const navigate = useNavigate();
  const errorText = useErrorText();
  const branchId = useUi((s) => s.branchId);
  const schemes = useFdSchemes();
  const [asOf, setAsOf] = useState('');
  const [schemeId, setSchemeId] = useState('');
  const q = useQuery({
    queryKey: ['fd-interest-report', asOf, schemeId, branchId],
    queryFn: () => api.get<InterestReport>('/fd/reports/interest-payable', { asOf: isoDate(asOf) ? asOf : undefined, schemeId, branchId }),
  });
  return (
    <div className="space-y-3">
      <Alert>{t('fd:interestReportHelp')}</Alert>
      <div className="flex flex-wrap items-end gap-3">
        <Field label={t('fd:asOf')}><Input type="date" value={asOf || q.data?.asOf || ''} onChange={(e) => setAsOf(e.target.value)} /></Field>
        <Field label={t('fd:scheme')}>
          <Select value={schemeId} onChange={(e) => setSchemeId(e.target.value)}>
            <option value="">{t('fd:allSchemes')}</option>
            {schemes.data?.map((s) => <option key={s.id} value={s.id}>{s.code}</option>)}
          </Select>
        </Field>
      </div>
      {q.error && <Alert tone="error">{errorText(q.error)}</Alert>}
      <DataTable<InterestRow> rows={q.data?.rows} loading={q.isLoading} rowKey={(r) => r.accountId} empty={t('fd:noRows')}
        onRowClick={(r) => navigate(`/fd/accounts/${r.accountId}`)} columns={[
          { key: 'no', header: t('fd:accountNo'), render: (r) => <span className="font-mono">{r.accountNo}</span> },
          { key: 'm', header: t('terms:member'), render: (r) => <div>{fmt.local(r.member.fullName, r.member.fullNameGu)}<div className="text-xs text-slate-500">{r.member.memberNo}</div></div> },
          { key: 's', header: t('fd:scheme'), render: (r) => <div>{r.scheme.code}<div className="text-xs text-slate-500">{t(`fd:interestTypes.${r.interestType}`)}</div></div> },
          { key: 'p', header: t('fd:principal'), align: 'right', render: (r) => fmt.money(r.principal) },
          { key: 'r', header: t('terms:interestRate'), align: 'right', render: (r) => `${fmt.num(r.ratePercent, 2)}%` },
          { key: 'ip', header: t('fd:interestPayable'), align: 'right', render: (r) => fmt.money(r.interestPayable) },
          { key: 'a', header: t('fd:accrued'), align: 'right', render: (r) => <div>{fmt.money(r.accruedInterest)}<div className="text-xs text-slate-500">{t('fd:accruedSince', { date: fmt.date(r.accruedFrom) })}</div></div> },
        ]} />
      {q.data && q.data.rows.length > 0 && (
        <div className="flex flex-wrap justify-end gap-6 text-sm font-semibold">
          <span>{t('fd:interestPayable')}: {fmt.money(q.data.totalPayable)}</span>
          <span>{t('fd:accrued')}: {fmt.money(q.data.totalAccrued)}</span>
          <span>{t('fd:total')}: {fmt.money(q.data.total)}</span>
        </div>
      )}
    </div>
  );
}

export function FdReportsPage() {
  const { t } = useTranslation();
  const [tab, setTab] = useState<'maturity' | 'interest'>('maturity');
  return (
    <div>
      <PageHeader title={t('fd:reportsTitle')} />
      <Tabs value={tab} onChange={setTab} tabs={[
        { key: 'maturity', label: t('fd:maturityRegister') },
        { key: 'interest', label: t('fd:interestReport') },
      ]} />
      <Card>
        {tab === 'maturity' && <MaturityRegister />}
        {tab === 'interest' && <InterestPayable />}
      </Card>
    </div>
  );
}
