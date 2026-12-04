import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api, newIdempotencyKey } from '../../lib/api';
import { useFmt, useNotifyError } from '../../lib/hooks';
import { useAuth } from '../../stores/auth';
import { Alert, Badge, Button, DataTable, Field, Modal, Spinner, Textarea, useSuccess } from '../../components/ui';
import { useBalance, useSignedMoney } from '../accounting/booksShared';

interface FyRef { id: string; code: string; status: string }
type Named = { code: string; name: string; nameGu: string | null };
interface Status {
  financialYear: { id: string; code: string; endDate: string; status: string };
  checks: { ended: boolean; periodsOpen: number; previousOpen: string | null; nextYear: string | null; surplusAccount: (Named & { id: string }) | null; pendingManualVouchers: number; ledgerBalanced: boolean };
  canClose: boolean;
  closing: { status: string; completedAt: string | null; netSurplus: string } | null;
}
interface CloseOutcome {
  netSurplus: string; voucherCount: number; carriedForward: number;
  vouchers: { id: string; voucherNo: string; valueDate: string; totalAmount: string; branch: Named | null; lines: { lineNo: number; drCr: 'DR' | 'CR'; amount: string; account: Named | null }[] }[];
}

/** Year-end closing: readiness checks, a dry-run preview and the request for approval (FY_CLOSING). */
export function FyClosingModal({ fy, onClose }: { fy: FyRef; onClose: () => void }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const can = useAuth((s) => s.can);
  const qc = useQueryClient();
  const notifyError = useNotifyError();
  const success = useSuccess();
  const signed = useSignedMoney();
  const [remarks, setRemarks] = useState('');
  const [idemKey] = useState(newIdempotencyKey);
  const [submitted, setSubmitted] = useState<{ status: string; approvalId: string } | null>(null);
  const closed = fy.status !== 'OPEN';
  const status = useQuery({ queryKey: ['fy-closing', fy.id], queryFn: () => api.get<Status>(`/financial-years/${fy.id}/closing`) });
  const result = useQuery({ queryKey: ['fy-closing-result', fy.id], queryFn: () => api.get<CloseOutcome>(`/financial-years/${fy.id}/closing/result`), enabled: closed && status.data?.closing?.status === 'COMPLETED' });
  const preview = useMutation({ mutationFn: () => api.post<CloseOutcome>(`/financial-years/${fy.id}/closing/preview`, {}), onError: notifyError });
  const request = useMutation({
    mutationFn: () => api.post<{ status: string; approvalId: string }>(`/financial-years/${fy.id}/closing`, { remarks: remarks || null }, idemKey),
    onSuccess: async (r) => {
      setSubmitted(r);
      success(r.status === 'EXECUTED' ? t('accounting:closing.completed') : t('accounting:closing.submitted'));
      await qc.invalidateQueries({ queryKey: ['financial-years'] });
      await qc.invalidateQueries({ queryKey: ['fy-closing', fy.id] });
    },
    onError: notifyError,
  });
  const s = status.data;
  const c = s?.checks;
  const check = (ok: boolean, label: string, warn = false) => (
    <li className="flex items-start gap-2 text-sm"><Badge tone={ok ? 'green' : warn ? 'amber' : 'red'}>{ok ? t('accounting:closing.ok') : warn ? t('accounting:closing.warn') : t('accounting:closing.notOk')}</Badge><span>{label}</span></li>
  );
  const shown = closed ? result.data : preview.data;
  return (
    <Modal open wide title={t('accounting:closing.title', { code: fy.code })} onClose={onClose}
      footer={<Button variant="secondary" onClick={onClose}>{t('common:close')}</Button>}>
      {status.isLoading || !s || !c ? <Spinner /> : (
        <div className="space-y-4">
          {closed ? <Alert tone="success">{t('accounting:closing.alreadyClosed', { date: s.closing?.completedAt ? fmt.dateTime(s.closing.completedAt) : '' })}</Alert> : (
            <>
              <Alert>{t('accounting:closing.hint')}</Alert>
              <ul className="space-y-1.5">
                {check(c.ended, t('accounting:closing.checkEnded', { date: fmt.date(s.financialYear.endDate) }))}
                {check(c.periodsOpen === 0, t('accounting:closing.checkPeriods', { count: c.periodsOpen }))}
                {check(!c.previousOpen, c.previousOpen ? t('accounting:closing.checkPreviousOpen', { code: c.previousOpen }) : t('accounting:closing.checkPreviousClosed'))}
                {check(!!c.surplusAccount, c.surplusAccount ? t('accounting:closing.checkSurplus', { account: `${c.surplusAccount.code} · ${fmt.local(c.surplusAccount.name, c.surplusAccount.nameGu)}` }) : t('accounting:closing.checkSurplusMissing'))}
                {check(c.ledgerBalanced, t('accounting:closing.checkLedger'))}
                {check(c.pendingManualVouchers === 0, t('accounting:closing.checkPendingManual', { count: c.pendingManualVouchers }), true)}
                {check(!!c.nextYear, c.nextYear ? t('accounting:closing.checkNextYear', { code: c.nextYear }) : t('accounting:closing.checkNextYearCreated'), true)}
              </ul>
              {can('financialYears.close') && (
                <div className="flex flex-wrap gap-2">
                  <Button variant="secondary" loading={preview.isPending} disabled={!s.canClose} onClick={() => preview.mutate()}>{t('accounting:closing.preview')}</Button>
                </div>
              )}
            </>
          )}
          {shown && (
            <div className="space-y-3">
              <div className="flex flex-wrap gap-6 text-sm">
                <div>{t('accounting:closing.netSurplus')}: <strong>{signed(shown.netSurplus)}</strong></div>
                <div>{t('accounting:closing.voucherCount')}: <strong>{fmt.num(shown.voucherCount)}</strong></div>
                {!closed && <div>{t('accounting:closing.carriedForward')}: <strong>{fmt.num(shown.carriedForward)}</strong></div>}
              </div>
              {shown.vouchers.map((v) => (
                <div key={v.id} className="rounded border border-slate-200">
                  <div className="flex justify-between bg-slate-50 px-3 py-1.5 text-sm font-medium">
                    <span>{v.branch ? `${v.branch.code} · ${fmt.local(v.branch.name, v.branch.nameGu)}` : ''}</span>
                    <span className="font-mono">{closed ? <Link className="text-brand-700 underline" to={`/accounting/vouchers/${v.id}`}>{v.voucherNo}</Link> : v.voucherNo}</span>
                  </div>
                  <table className="min-w-full text-sm"><tbody>
                    {v.lines.map((l) => (
                      <tr key={l.lineNo}>
                        <td className="px-3 py-1">{l.account ? `${l.account.code} · ${fmt.local(l.account.name, l.account.nameGu)}` : ''}</td>
                        <td className="num px-3 py-1 text-right">{l.drCr === 'DR' ? fmt.money(l.amount) : ''}</td>
                        <td className="num px-3 py-1 text-right">{l.drCr === 'CR' ? fmt.money(l.amount) : ''}</td>
                      </tr>
                    ))}
                  </tbody></table>
                </div>
              ))}
              {!closed && shown.vouchers.length === 0 && <Alert>{t('accounting:closing.noVouchers')}</Alert>}
            </div>
          )}
          {!closed && preview.data && can('financialYears.close') && (
            submitted ? (
              <Alert tone="success">
                {submitted.status === 'EXECUTED' ? t('accounting:closing.completed') : t('accounting:closing.submitted')}{' '}
                <Link className="underline" to={`/approvals/${submitted.approvalId}`}>{t('accounting:closing.viewApproval')}</Link>
              </Alert>
            ) : (
              <div className="space-y-2 border-t border-slate-200 pt-3">
                <Alert tone="warning">{t('accounting:closing.irreversible')}</Alert>
                <Field label={t('common:remarks')}><Textarea rows={2} value={remarks} onChange={(e) => setRemarks(e.target.value)} /></Field>
                <Button variant="danger" loading={request.isPending} onClick={() => request.mutate()}>{t('accounting:closing.requestClose')}</Button>
              </div>
            )
          )}
        </div>
      )}
    </Modal>
  );
}

interface OpeningRow { accountId: string; code: string; name: string; nameGu: string | null; nature: string; branchId: string; branchCode: string; balance: string }

/** Balances carried into a year by the previous year's closing, with the ledger cross-check. */
export function FyOpeningBalancesModal({ fy, onClose }: { fy: FyRef; onClose: () => void }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const bal = useBalance();
  const q = useQuery({ queryKey: ['fy-opening', fy.id], queryFn: () => api.get<{ rows: OpeningRow[]; mismatches: number }>(`/financial-years/${fy.id}/opening-balances`) });
  return (
    <Modal open wide title={t('accounting:closing.openingTitle', { code: fy.code })} onClose={onClose} footer={<Button variant="secondary" onClick={onClose}>{t('common:close')}</Button>}>
      {q.isLoading || !q.data ? <Spinner /> : (
        <div className="space-y-3">
          {q.data.rows.length === 0 ? <Alert>{t('accounting:closing.noOpening')}</Alert>
            : q.data.mismatches === 0 ? <Alert tone="success">{t('accounting:closing.openingMatches')}</Alert>
              : <Alert tone="error">{t('accounting:closing.openingMismatch', { count: q.data.mismatches })}</Alert>}
          {q.data.rows.length > 0 && (
            <DataTable rows={q.data.rows} rowKey={(r) => `${r.branchId}:${r.accountId}`} columns={[
              { key: 'b', header: t('nav:branch'), render: (r) => r.branchCode },
              { key: 'a', header: t('accounting:account'), render: (r) => `${r.code} · ${fmt.local(r.name, r.nameGu)}` },
              { key: 'v', header: t('accounting:books.balance'), align: 'right', render: (r) => bal(r.balance) },
            ]} />
          )}
        </div>
      )}
    </Modal>
  );
}
