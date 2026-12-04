import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api, newIdempotencyKey } from '../../lib/api';
import { useFmt, useNotifyError } from '../../lib/hooks';
import { useAuth } from '../../stores/auth';
import { Alert, Badge, Button, Card, DataTable, DescList, Field, PageHeader, Spinner, statusTone, Textarea, useSuccess } from '../../components/ui';
import type { ApprovalRow } from './ApprovalsPage';

interface Detail extends ApprovalRow {
  makerRemarks: string | null;
  actions: { id: string; level: number; checkerId: string; decision: string; remarks: string | null; decidedAt: string }[];
  users: { id: string; fullName: string; username: string }[];
}

const MONEY_KEYS = new Set(['total', 'amount', 'refund', 'payout', 'installmentAmount', 'projectedMaturity', 'deposits', 'interest', 'penalty', 'lateFee',
  'maturityAmount', 'principal', 'tds', 'recovery', 'renewalAmount', 'processingFee', 'tax', 'netDisbursed', 'outstandingPrincipal', 'penal', 'charges',
  'foreclosureCharge', 'advance', 'payable', 'expected', 'received', 'shortage', 'excess', 'totalCollection', 'commission', 'netSurplus']);
const DATE_KEYS = new Set(['maturityDate', 'firstDueDate', 'disbursementDate', 'foreclosureDate', 'settlementDate', 'valueDate']);

export function ApprovalDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { t } = useTranslation();
  const fmt = useFmt();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const notifyError = useNotifyError();
  const success = useSuccess();
  const me = useAuth((s) => s.me);
  const [remarks, setRemarks] = useState('');
  // One key per decision attempt: a double click or network retry never executes twice.
  const [idemKey] = useState(newIdempotencyKey);
  const q = useQuery({ queryKey: ['approval', id], queryFn: () => api.get<Detail>(`/approvals/${id}`) });
  const decide = useMutation({
    mutationFn: (decision: 'APPROVE' | 'REJECT') => api.post<{ status: string }>(`/approvals/${id}/decision`, { decision, remarks: remarks || null }, `${idemKey}-${decision}`),
    onSuccess: async (r, decision) => {
      success(decision === 'REJECT' ? t('approvals:rejected') : r.status === 'APPROVED' ? t('approvals:approved') : t('approvals:levelRecorded'));
      await qc.invalidateQueries();
      navigate('/approvals');
    },
    onError: notifyError,
  });
  const withdraw = useMutation({
    mutationFn: () => api.post(`/approvals/${id}/cancel`),
    onSuccess: async () => {
      success(t('approvals:withdrawn'));
      await qc.invalidateQueries();
      navigate('/approvals');
    },
    onError: notifyError,
  });

  if (q.isLoading || !q.data) return <Spinner />;
  const a = q.data;
  const userName = (uid: string) => a.users.find((u) => u.id === uid)?.fullName ?? uid;
  const summaryValue = (k: string, v: unknown) => {
    if (v === null || v === undefined) return '—';
    if (MONEY_KEYS.has(k)) return fmt.money(String(v));
    if (k === 'paymentMode') return t(`common:paymentModes.${v}`);
    if (k === 'action') return a.actionCode === 'SAVINGS_STATUS_CHANGE' ? t(`savings:statusActions.${v}`) : t(`members:statusActions.${v}`);
    if (k === 'freezeType') return t(`savings:freezeTypes.${v}`);
    if (k === 'voucherType') return t(`accounting:voucherTypes.${v}`);
    if (k === 'txnType') return t(`members:txnTypes.${v}`);
    if (DATE_KEYS.has(k)) return fmt.date(String(v));
    if (k === 'riskGrade') return t(`loans:riskGrades.${v}`);
    if (k === 'frequency') return t(`rd:frequencies.${v}`);
    if (k === 'closureType') return t(`${a.actionCode === 'FD_CLOSURE' ? 'fd' : 'rd'}:closureTypes.${v}`);
    if (k === 'interestType') return t(`fd:interestTypes.${v}`);
    if (k === 'payoutFrequency') return t(`fd:payoutFrequencies.${v}`);
    if (k === 'ratePercent') return `${fmt.num(String(v), 2)}%`;
    return String(v);
  };
  const entityLink = !a.entityId ? null
    : a.entityType === 'MEMBER' ? `/members/${a.entityId}`
      : a.entityType === 'VOUCHER' ? `/accounting/vouchers/${a.entityId}`
        : a.entityType === 'SAVINGS_ACCOUNT' ? `/savings/accounts/${a.entityId}`
          : a.entityType === 'RD_ACCOUNT' ? `/rd/accounts/${a.entityId}`
            : a.entityType === 'FD_ACCOUNT' ? `/fd/accounts/${a.entityId}`
              : a.entityType === 'LOAN_ACCOUNT' ? `/loans/${a.entityId}`
                : a.entityType === 'AGENT_SETTLEMENT' ? `/agents/settlements/${a.entityId}`
                  : a.entityType === 'AGENT_COMMISSION' ? '/agents/commissions'
                    : a.entityType === 'MANUAL_VOUCHER' ? `/accounting/manual-vouchers/${a.entityId}`
                      : a.entityType === 'FINANCIAL_YEAR' ? '/admin/financial-years' : null;

  return (
    <div className="space-y-5">
      <PageHeader title={t(`approvals:actionCodes.${a.actionCode}`)} subtitle={<Badge tone={statusTone(a.status)}>{t(`approvals:statuses.${a.status}`)}</Badge>}
        actions={entityLink && <Link to={entityLink}><Button variant="secondary">{t('common:details')}</Button></Link>} />
      <Card title={t('approvals:summary')}>
        <DescList items={[
          [t('approvals:maker'), userName(a.makerId)],
          [t('approvals:requestedAt'), fmt.dateTime(a.createdAt)],
          [t('approvals:amount'), a.amount ? fmt.money(a.amount) : '—'],
          ['', t('approvals:level', { current: a.approvedLevels, required: a.requiredLevels })],
          ...Object.entries(a.summary).map(([k, v]) => [t(`approvals:summaryKeys.${k}`), summaryValue(k, v)] as [string, string]),
          [t('common:remarks'), a.makerRemarks],
        ]} />
      </Card>
      {a.actions.length > 0 && (
        <Card title={t('approvals:decisions')}>
          <DataTable rows={a.actions} rowKey={(r) => r.id} columns={[
            { key: 'l', header: '#', render: (r) => r.level },
            { key: 'c', header: t('users:who'), render: (r) => userName(r.checkerId) },
            { key: 'd', header: t('approvals:action'), render: (r) => <Badge tone={r.decision === 'APPROVE' ? 'green' : 'red'}>{r.decision === 'APPROVE' ? t('approvals:approve') : t('approvals:reject')}</Badge> },
            { key: 'r', header: t('common:remarks'), render: (r) => r.remarks },
            { key: 'w', header: t('users:when'), render: (r) => fmt.dateTime(r.decidedAt) },
          ]} />
        </Card>
      )}
      {a.status === 'PENDING' && a.canDecide && (
        <Card>
          <Field label={t('approvals:decisionRemarks')}><Textarea value={remarks} onChange={(e) => setRemarks(e.target.value)} /></Field>
          <div className="mt-3 flex gap-2">
            <Button loading={decide.isPending && decide.variables === 'APPROVE'} onClick={() => decide.mutate('APPROVE')}>{t('approvals:approve')}</Button>
            <Button variant="danger" disabled={!remarks.trim()} loading={decide.isPending && decide.variables === 'REJECT'} onClick={() => decide.mutate('REJECT')}>{t('approvals:reject')}</Button>
          </div>
        </Card>
      )}
      {a.status === 'PENDING' && !a.canDecide && a.makerId !== me?.user.id && <Alert tone="info">{t('approvals:cannotDecide')}</Alert>}
      {a.status === 'PENDING' && a.makerId === me?.user.id && (
        <Card><Button variant="secondary" loading={withdraw.isPending} onClick={() => withdraw.mutate()}>{t('approvals:withdraw')}</Button></Card>
      )}
    </div>
  );
}
