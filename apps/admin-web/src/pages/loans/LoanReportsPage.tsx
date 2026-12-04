import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { LOAN_LINK_STATUSES, LOAN_SECURITY_TYPES } from '@cssl/shared-validation';
import { api } from '../../lib/api';
import { useErrorText, useFmt } from '../../lib/hooks';
import { useUi } from '../../stores/ui';
import { Alert, Badge, Card, DataTable, Field, Input, PageHeader, Select, Tabs } from '../../components/ui';
import { DpdBadge, isoDate, useLoanProducts, type LoanMember } from './shared';

interface OverdueRow {
  accountId: string; accountNo: string; principalOutstanding: string; dpd: number; overduePrincipal: string; overdueInterest: string; penalDue: string;
  chargesDue: string; advanceBalance: string; assetClass: string; nextDueDate: string | null;
  member: LoanMember; product: { id: string; code: string };
}
interface Bucket { code: string; label: string; labelGu: string | null; minDpd: number; npa: boolean; count: number; outstanding: string; overdue: string }
interface OverdueReport { asOf: string; rows: OverdueRow[]; summary: Bucket[]; totalOutstanding: string; npaOutstanding: string; npaPercent: string }

interface LinkedAccount { id: string; applicationNo: string; accountNo: string | null; status: string; loanAmount: string | null; principalOutstanding: string; member: LoanMember }
interface GuarantorRow { id: string; status: string; consentDate: string | null; releasedDate: string | null; guarantor: LoanMember; account: LinkedAccount & { requestedAmount: string; dpd: number } }
interface SecurityRow {
  id: string; securityType: string; description: string; referenceNo: string | null; value: string; valuationDate: string; netWeightGrams: string | null;
  purityKarat: number | null; status: string; releasedDate: string | null; account: LinkedAccount;
}

function OverdueReportTab() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const navigate = useNavigate();
  const errorText = useErrorText();
  const branchId = useUi((s) => s.branchId);
  const products = useLoanProducts();
  const [asOf, setAsOf] = useState('');
  const [productId, setProductId] = useState('');
  const q = useQuery({
    queryKey: ['loan-overdue-report', asOf, productId, branchId],
    queryFn: () => api.get<OverdueReport>('/loans/reports/overdue', { asOf: isoDate(asOf) ? asOf : undefined, productId, branchId }),
  });
  const d = q.data;
  return (
    <div className="space-y-3">
      <Alert>{t('loans:overdueHelp')}</Alert>
      <div className="flex flex-wrap items-end gap-3">
        <Field label={t('loans:asOf')}><Input type="date" value={asOf || d?.asOf || ''} onChange={(e) => setAsOf(e.target.value)} /></Field>
        <Field label={t('loans:product')}>
          <Select value={productId} onChange={(e) => setProductId(e.target.value)}>
            <option value="">{t('loans:allProducts')}</option>
            {products.data?.map((p) => <option key={p.id} value={p.id}>{p.code}</option>)}
          </Select>
        </Field>
      </div>
      {q.error && <Alert tone="error">{errorText(q.error)}</Alert>}
      {d && (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {d.summary.map((b) => (
            <Card key={b.code}>
              <div className="flex items-center justify-between text-xs uppercase text-slate-500">
                <span>{fmt.local(b.label, b.labelGu)}</span>{b.npa && <Badge tone="red">{t('loans:npa')}</Badge>}
              </div>
              <div className="text-xl font-bold">{fmt.money(b.outstanding)}</div>
              <div className="text-xs text-slate-500">{t('loans:bucketSub', { count: b.count, days: fmt.num(b.minDpd), overdue: fmt.money(b.overdue) })}</div>
            </Card>
          ))}
        </div>
      )}
      {d && <p className="text-sm font-medium">{t('loans:npaSummary', { total: fmt.money(d.totalOutstanding), npa: fmt.money(d.npaOutstanding), percent: fmt.num(d.npaPercent, 2) })}</p>}
      <DataTable<OverdueRow> rows={d?.rows} loading={q.isLoading} rowKey={(r) => r.accountId} empty={t('loans:noRows')}
        onRowClick={(r) => navigate(`/loans/${r.accountId}`)} columns={[
          { key: 'no', header: t('loans:accountNo'), render: (r) => <div className="font-mono">{r.accountNo}<div className="text-xs text-slate-500">{r.product.code}</div></div> },
          { key: 'm', header: t('loans:borrower'), render: (r) => <div>{fmt.local(r.member.fullName, r.member.fullNameGu)}<div className="text-xs text-slate-500">{r.member.memberNo} · {r.member.mobile}</div></div> },
          { key: 'o', header: t('loans:outstanding'), align: 'right', render: (r) => fmt.money(r.principalOutstanding) },
          { key: 'op', header: t('loans:overduePrincipal'), align: 'right', render: (r) => fmt.money(r.overduePrincipal) },
          { key: 'oi', header: t('loans:overdueInterest'), align: 'right', render: (r) => fmt.money(r.overdueInterest) },
          { key: 'pc', header: t('loans:penalCharges'), align: 'right', render: (r) => <div>{fmt.money(r.penalDue)}<div className="text-xs text-slate-500">{fmt.money(r.chargesDue)}</div></div> },
          { key: 'd', header: t('loans:dpd'), render: (r) => <DpdBadge dpd={r.dpd} assetClass={r.assetClass} /> },
          { key: 'n', header: t('loans:nextDue'), render: (r) => fmt.date(r.nextDueDate) },
        ]} />
    </div>
  );
}

function GuarantorRegister() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const navigate = useNavigate();
  const branchId = useUi((s) => s.branchId);
  const [status, setStatus] = useState('ACTIVE');
  const q = useQuery({ queryKey: ['loan-guarantor-register', status, branchId], queryFn: () => api.get<GuarantorRow[]>('/loans/reports/guarantors', { status, branchId }) });
  return (
    <div className="space-y-3">
      <Field label={t('common:status')} className="max-w-xs">
        <Select value={status} onChange={(e) => setStatus(e.target.value)}>{LOAN_LINK_STATUSES.map((s) => <option key={s} value={s}>{t(`loans:linkStatuses.${s}`)}</option>)}</Select>
      </Field>
      <DataTable<GuarantorRow> rows={q.data} loading={q.isLoading} rowKey={(r) => r.id} empty={t('loans:noRows')} onRowClick={(r) => navigate(`/loans/${r.account.id}`)} columns={[
        { key: 'g', header: t('loans:guarantor'), render: (r) => <div>{fmt.local(r.guarantor.fullName, r.guarantor.fullNameGu)}<div className="text-xs text-slate-500">{r.guarantor.memberNo} · {r.guarantor.mobile}</div></div> },
        { key: 'a', header: t('loans:accountNo'), render: (r) => <span className="font-mono">{r.account.accountNo ?? r.account.applicationNo}</span> },
        { key: 'b', header: t('loans:borrower'), render: (r) => <div>{fmt.local(r.account.member.fullName, r.account.member.fullNameGu)}<div className="text-xs text-slate-500">{r.account.member.memberNo}</div></div> },
        { key: 'l', header: t('loans:amount'), align: 'right', render: (r) => fmt.money(r.account.loanAmount ?? r.account.requestedAmount) },
        { key: 'o', header: t('loans:outstanding'), align: 'right', render: (r) => fmt.money(r.account.principalOutstanding) },
        { key: 's', header: t('loans:loanStatus'), render: (r) => t(`loans:statuses.${r.account.status}`) },
        { key: 'c', header: t('loans:consentDate'), render: (r) => fmt.date(r.consentDate) },
      ]} />
    </div>
  );
}

function SecurityRegister() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const navigate = useNavigate();
  const branchId = useUi((s) => s.branchId);
  const [status, setStatus] = useState('ACTIVE');
  const [securityType, setSecurityType] = useState('');
  const q = useQuery({
    queryKey: ['loan-security-register', status, securityType, branchId],
    queryFn: () => api.get<{ rows: SecurityRow[]; totalValue: string }>('/loans/reports/securities', { status, securityType, branchId }),
  });
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-3">
        <Field label={t('common:status')}>
          <Select value={status} onChange={(e) => setStatus(e.target.value)}>{LOAN_LINK_STATUSES.map((s) => <option key={s} value={s}>{t(`loans:linkStatuses.${s}`)}</option>)}</Select>
        </Field>
        <Field label={t('loans:securityType')}>
          <Select value={securityType} onChange={(e) => setSecurityType(e.target.value)}>
            <option value="">{t('common:all')}</option>
            {LOAN_SECURITY_TYPES.map((s) => <option key={s} value={s}>{t(`loans:securityTypes.${s}`)}</option>)}
          </Select>
        </Field>
        {q.data && <div className="pb-2 text-sm font-medium">{t('loans:securityTotal', { count: q.data.rows.length, value: fmt.money(q.data.totalValue) })}</div>}
      </div>
      <DataTable<SecurityRow> rows={q.data?.rows} loading={q.isLoading} rowKey={(r) => r.id} empty={t('loans:noRows')} onRowClick={(r) => navigate(`/loans/${r.account.id}`)} columns={[
        { key: 't', header: t('loans:securityType'), render: (r) => t(`loans:securityTypes.${r.securityType}`) },
        {
          key: 'd', header: t('common:description'), render: (r) => (
            <div>{r.description}<div className="text-xs text-slate-500">{[r.referenceNo, r.netWeightGrams && t('loans:goldValue', { net: r.netWeightGrams, karat: r.purityKarat })].filter(Boolean).join(' · ')}</div></div>
          ),
        },
        { key: 'v', header: t('loans:securityValue'), align: 'right', render: (r) => fmt.money(r.value) },
        { key: 'a', header: t('loans:accountNo'), render: (r) => <span className="font-mono">{r.account.accountNo ?? r.account.applicationNo}</span> },
        { key: 'b', header: t('loans:borrower'), render: (r) => <div>{fmt.local(r.account.member.fullName, r.account.member.fullNameGu)}<div className="text-xs text-slate-500">{r.account.member.memberNo}</div></div> },
        { key: 'o', header: t('loans:outstanding'), align: 'right', render: (r) => fmt.money(r.account.principalOutstanding) },
        { key: 's', header: t('common:status'), render: (r) => <div>{t(`loans:linkStatuses.${r.status}`)}{r.releasedDate && <div className="text-xs text-slate-500">{fmt.date(r.releasedDate)}</div>}</div> },
      ]} />
    </div>
  );
}

export function LoanReportsPage() {
  const { t } = useTranslation();
  const [tab, setTab] = useState<'overdue' | 'guarantors' | 'securities'>('overdue');
  return (
    <div>
      <PageHeader title={t('loans:reportsTitle')} />
      <Tabs value={tab} onChange={setTab} tabs={[
        { key: 'overdue', label: t('loans:overdueReport') },
        { key: 'guarantors', label: t('loans:guarantorRegister') },
        { key: 'securities', label: t('loans:securityRegister') },
      ]} />
      <Card>
        {tab === 'overdue' && <OverdueReportTab />}
        {tab === 'guarantors' && <GuarantorRegister />}
        {tab === 'securities' && <SecurityRegister />}
      </Card>
    </div>
  );
}
