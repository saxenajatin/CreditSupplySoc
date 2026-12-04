import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { SAVINGS_FREEZE_TYPES, savingsClosureSchema, savingsStatusChangeSchema, savingsTxnSchema } from '@cssl/shared-validation';
import { api, newIdempotencyKey } from '../../lib/api';
import { useErrorText, useFmt, useNotifyError } from '../../lib/hooks';
import { applyServerErrors, fieldError, useZodForm } from '../../lib/form';
import { useAuth } from '../../stores/auth';
import { Alert, Button, Card, DataTable, DescList, Field, Input, Modal, PageHeader, Select, Spinner, Textarea, useSuccess } from '../../components/ui';
import { PaymentFields } from '../members/shared';
import { SavingsStatusBadge, type SavingsTerms } from './shared';

interface Account {
  id: string; accountNo: string | null; status: string; freezeType: string | null; statusReason: string | null; balance: string;
  openedDate: string; closedDate: string | null; interestCreditedToDate: string | null; lastTxnDate: string | null; branchId: string;
  terms: SavingsTerms; remarks: string | null;
  member: { id: string; memberNo: string | null; fullName: string; fullNameGu: string | null; mobile: string };
  scheme: { id: string; code: string; name: string; nameGu: string | null };
  branch: { code: string; name: string; nameGu: string | null } | null;
  pendingApprovals: { id: string; actionCode: string }[];
  accruedInterest: { fromDate: string; toDate: string; amount: string } | null;
}
interface Txn {
  id: string; txnType: string; amount: string; balanceAfter: string; valueDate: string; paymentMode: string | null; paymentRef: string | null;
  remarks: string | null; interestFromDate: string | null; interestToDate: string | null; voucherId: string; voucherNo: string;
}

type ModalKind = null | 'deposit' | 'withdraw' | 'status' | 'close';
const today = () => new Date().toISOString().slice(0, 10);

function useInvalidate(id: string) {
  const qc = useQueryClient();
  return () => Promise.all([
    qc.invalidateQueries({ queryKey: ['savings-account', id] }), qc.invalidateQueries({ queryKey: ['savings-txns', id] }),
    qc.invalidateQueries({ queryKey: ['savings-accounts'] }), qc.invalidateQueries({ queryKey: ['approvals-count'] }),
  ]);
}

function TxnForm({ a, kind, onDone }: { a: Account; kind: 'deposit' | 'withdraw'; onDone: () => void }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const success = useSuccess();
  const errorText = useErrorText();
  const invalidate = useInvalidate(a.id);
  const [key] = useState(newIdempotencyKey);
  const [error, setError] = useState<string | null>(null);
  const form = useZodForm(savingsTxnSchema, { amount: '', valueDate: today(), payment: { paymentMode: 'CASH', bankAccountId: '', paymentRef: '' }, remarks: '' });
  const onSubmit = form.handleSubmit(async (v) => {
    setError(null);
    try {
      const r = await api.post<{ status?: string }>(`/savings/accounts/${a.id}/${kind === 'deposit' ? 'deposits' : 'withdrawals'}`, v, key);
      success(r.status === 'PENDING' ? t('common:submittedForApproval') : t('savings:posted'));
      await invalidate();
      onDone();
    } catch (e) {
      if (!applyServerErrors(form, e)) setError(errorText(e));
    }
  });
  return (
    <form onSubmit={onSubmit} className="space-y-3" noValidate>
      {error && <Alert tone="error">{error}</Alert>}
      {kind === 'withdraw' && (
        <Alert>{t('savings:withdrawNote', { balance: fmt.money(a.balance), minBalance: fmt.money(a.terms.minBalance) })}
          {a.terms.withdrawalApprovalAbove && ` ${t('savings:approvalAboveNote', { amount: fmt.money(a.terms.withdrawalApprovalAbove) })}`}</Alert>
      )}
      <div className="grid grid-cols-2 gap-3">
        <Field label={t('terms:amount')} required error={fieldError(form, 'amount')}><Input inputMode="decimal" autoFocus {...form.register('amount')} /></Field>
        <Field label={t('savings:valueDate')} required error={fieldError(form, 'valueDate')}><Input type="date" {...form.register('valueDate')} /></Field>
      </div>
      <PaymentFields form={form} prefix="payment" branchId={a.branchId} />
      <Field label={t('common:remarks')}><Textarea {...form.register('remarks')} /></Field>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onDone}>{t('common:cancel')}</Button>
        <Button type="submit" loading={form.formState.isSubmitting}>{t('common:submit')}</Button>
      </div>
    </form>
  );
}

function StatusForm({ a, onDone }: { a: Account; onDone: () => void }) {
  const { t } = useTranslation();
  const success = useSuccess();
  const errorText = useErrorText();
  const invalidate = useInvalidate(a.id);
  const [key] = useState(newIdempotencyKey);
  const [error, setError] = useState<string | null>(null);
  const action = a.status === 'FROZEN' ? 'UNFREEZE' : 'FREEZE';
  const form = useZodForm(savingsStatusChangeSchema, { action, freezeType: action === 'FREEZE' ? 'DEBIT' : '', reason: '' });
  const onSubmit = form.handleSubmit(async (v) => {
    setError(null);
    try {
      const r = await api.post<{ status: string }>(`/savings/accounts/${a.id}/status-change`, v, key);
      success(r.status === 'PENDING' ? t('common:submittedForApproval') : t('common:executedImmediately'));
      await invalidate();
      onDone();
    } catch (e) {
      if (!applyServerErrors(form, e)) setError(errorText(e));
    }
  });
  return (
    <form onSubmit={onSubmit} className="space-y-3" noValidate>
      {error && <Alert tone="error">{error}</Alert>}
      {action === 'FREEZE' && (
        <Field label={t('savings:freezeType')} required error={fieldError(form, 'freezeType')}>
          <Select {...form.register('freezeType')}>{SAVINGS_FREEZE_TYPES.map((f) => <option key={f} value={f}>{t(`savings:freezeTypes.${f}`)}</option>)}</Select>
        </Field>
      )}
      <Field label={t('common:reason')} required error={fieldError(form, 'reason')}><Textarea {...form.register('reason')} /></Field>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onDone}>{t('common:cancel')}</Button>
        <Button type="submit" variant={action === 'FREEZE' ? 'danger' : 'primary'} loading={form.formState.isSubmitting}>{t(`savings:statusActions.${action}`)}</Button>
      </div>
    </form>
  );
}

function ClosureForm({ a, onDone }: { a: Account; onDone: () => void }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const success = useSuccess();
  const errorText = useErrorText();
  const invalidate = useInvalidate(a.id);
  const [key] = useState(newIdempotencyKey);
  const [error, setError] = useState<string | null>(null);
  const form = useZodForm(savingsClosureSchema, { closureDate: today(), reason: '', payment: { paymentMode: 'CASH', bankAccountId: '', paymentRef: '' } });
  const onSubmit = form.handleSubmit(async (v) => {
    setError(null);
    try {
      const r = await api.post<{ status: string }>(`/savings/accounts/${a.id}/closure`, v, key);
      success(r.status === 'PENDING' ? t('common:submittedForApproval') : t('common:executedImmediately'));
      await invalidate();
      onDone();
    } catch (e) {
      if (!applyServerErrors(form, e)) setError(errorText(e));
    }
  });
  return (
    <form onSubmit={onSubmit} className="space-y-3" noValidate>
      {error && <Alert tone="error">{error}</Alert>}
      <Alert tone="warning">
        {t('savings:closeNote', { balance: fmt.money(a.balance) })}
        {a.terms.interestOnClosure && a.accruedInterest && ` ${t('savings:closeInterestNote', { amount: fmt.money(a.accruedInterest.amount) })}`}
      </Alert>
      <Field label={t('savings:closureDate')} required error={fieldError(form, 'closureDate')}><Input type="date" {...form.register('closureDate')} /></Field>
      <Field label={t('common:reason')} required error={fieldError(form, 'reason')}><Textarea {...form.register('reason')} /></Field>
      <h3 className="text-sm font-semibold">{t('savings:payoutPayment')}</h3>
      <PaymentFields form={form} prefix="payment" branchId={a.branchId} />
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onDone}>{t('common:cancel')}</Button>
        <Button type="submit" variant="danger" loading={form.formState.isSubmitting}>{t('savings:closeAccount')}</Button>
      </div>
    </form>
  );
}

export function SavingsAccountDetailPage() {
  const { id = '' } = useParams<{ id: string }>();
  const { t } = useTranslation();
  const fmt = useFmt();
  const can = useAuth((s) => s.can);
  const notifyError = useNotifyError();
  const [modal, setModal] = useState<ModalKind>(null);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [pdfLang, setPdfLang] = useState('');
  const [pdf, setPdf] = useState<string | null>(null);
  const q = useQuery({ queryKey: ['savings-account', id], queryFn: () => api.get<Account>(`/savings/accounts/${id}`) });
  const txns = useQuery({ queryKey: ['savings-txns', id, from, to], queryFn: () => api.get<Txn[]>(`/savings/accounts/${id}/transactions`, { from, to }) });

  if (q.isLoading || !q.data) return <Spinner />;
  const a = q.data;
  const live = a.status === 'ACTIVE' || a.status === 'FROZEN';
  const canDeposit = live && !(a.status === 'FROZEN' && a.freezeType === 'TOTAL');
  const openPdf = async (doc: 'statement' | 'passbook') => {
    try {
      setPdf(await api.blobUrl(`/savings/accounts/${a.id}/pdf/${doc}`, { lang: pdfLang || undefined, from: doc === 'statement' ? from : undefined, to: doc === 'statement' ? to : undefined }));
    } catch (e) {
      notifyError(e);
    }
  };
  const limit = (v: string | null) => (v ? fmt.money(v) : t('savings:noLimit'));
  const titles: Record<Exclude<ModalKind, null>, string> = {
    deposit: t('savings:deposit'), withdraw: t('savings:withdraw'), close: t('savings:closeAccount'),
    status: t(`savings:statusActions.${a.status === 'FROZEN' ? 'UNFREEZE' : 'FREEZE'}`),
  };

  return (
    <div className="space-y-4">
      <PageHeader
        title={<span>{t('terms:savingsAccount')} <span className="font-mono text-slate-600">{a.accountNo ?? '—'}</span></span>}
        subtitle={<span className="flex flex-wrap items-center gap-2"><SavingsStatusBadge status={a.status} freezeType={a.freezeType} />
          <Link className="text-brand-600 underline" to={`/members/${a.member.id}`}>{a.member.memberNo} · {fmt.local(a.member.fullName, a.member.fullNameGu)}</Link></span>}
        actions={<>
          {can('savings.deposit') && canDeposit && <Button onClick={() => setModal('deposit')}>{t('savings:deposit')}</Button>}
          {can('savings.withdraw') && a.status === 'ACTIVE' && <Button variant="secondary" onClick={() => setModal('withdraw')}>{t('savings:withdraw')}</Button>}
          {can('savings.freeze') && live && <Button variant="secondary" onClick={() => setModal('status')}>{titles.status}</Button>}
          {can('savings.close') && a.status === 'ACTIVE' && <Button variant="danger" onClick={() => setModal('close')}>{t('savings:closeAccount')}</Button>}
        </>}
      />
      {a.pendingApprovals.map((p) => (
        <Alert key={p.id} tone="warning"><Link className="underline" to={`/approvals/${p.id}`}>{t('members:pendingApproval', { action: t(`approvals:actionCodes.${p.actionCode}`) })}</Link></Alert>
      ))}
      {a.status === 'FROZEN' && a.statusReason && <Alert tone="warning">{t('savings:frozenBecause', { reason: a.statusReason })}</Alert>}
      <div className="grid gap-3 sm:grid-cols-3">
        <Card><div className="text-xs uppercase text-slate-500">{t('terms:balance')}</div><div className="text-2xl font-bold">{fmt.money(a.balance)}</div></Card>
        <Card>
          <div className="text-xs uppercase text-slate-500">{t('savings:accruedInterest')}</div>
          <div className="text-2xl font-bold">{a.accruedInterest ? fmt.money(a.accruedInterest.amount) : '—'}</div>
          {a.accruedInterest && <div className="text-xs text-slate-500">{t('savings:accruedSince', { date: fmt.date(a.accruedInterest.fromDate) })}</div>}
        </Card>
        <Card><div className="text-xs uppercase text-slate-500">{t('savings:interestCreditedTo')}</div><div className="text-2xl font-bold">{fmt.date(a.interestCreditedToDate)}</div></Card>
      </div>
      <Card title={t('savings:accountDetails')}>
        <DescList items={[
          [t('savings:scheme'), `${a.scheme.code} · ${fmt.local(a.scheme.name, a.scheme.nameGu)}`],
          [t('nav:branch'), a.branch ? fmt.local(a.branch.name, a.branch.nameGu) : null],
          [t('savings:openingDate'), fmt.date(a.openedDate)],
          [t('savings:closureDate'), a.closedDate ? fmt.date(a.closedDate) : null],
          [t('terms:interestRate'), `${fmt.num(a.terms.interestRate, 2)}% · ${t(`savings:methods.${a.terms.interestMethod}`)}`],
          [t('savings:terms.postingFrequency'), t(`savings:frequencies.${a.terms.postingFrequency}`)],
          [t('savings:terms.minBalance'), fmt.money(a.terms.minBalance)],
          [t('savings:terms.maxWithdrawalPerTxn'), limit(a.terms.maxWithdrawalPerTxn)],
          [t('savings:terms.maxWithdrawalsPerMonth'), a.terms.maxWithdrawalsPerMonth ? fmt.num(a.terms.maxWithdrawalsPerMonth) : t('savings:noLimit')],
          [t('savings:terms.withdrawalApprovalAbove'), limit(a.terms.withdrawalApprovalAbove)],
          [t('common:remarks'), a.remarks],
        ]} />
        <p className="mt-3 text-xs text-slate-500">{t('savings:termsSnapshot')}</p>
      </Card>
      <Card title={t('savings:transactions')} actions={a.accountNo && (
        <div className="flex flex-wrap items-center gap-1">
          <Select aria-label={t('members:pdfLanguage')} className="w-auto py-1.5" value={pdfLang} onChange={(e) => setPdfLang(e.target.value)}>
            <option value="">{t('members:pdfLanguage')}</option>
            {(['en', 'gu', 'en+gu'] as const).map((l) => <option key={l} value={l}>{t(`settings:docLang.${l}`)}</option>)}
          </Select>
          <Button variant="secondary" onClick={() => void openPdf('statement')}>{t('terms:statement')}</Button>
          <Button variant="secondary" onClick={() => void openPdf('passbook')}>{t('terms:passbook')}</Button>
        </div>
      )}>
        <div className="mb-3 flex flex-wrap gap-2">
          <Input type="date" className="w-auto" aria-label={t('common:from')} value={from} onChange={(e) => setFrom(e.target.value)} />
          <Input type="date" className="w-auto" aria-label={t('common:to')} value={to} onChange={(e) => setTo(e.target.value)} />
        </div>
        <DataTable<Txn> rows={txns.data} loading={txns.isLoading} rowKey={(r) => r.id} empty={t('savings:noTransactions')} columns={[
          { key: 'd', header: t('common:date'), render: (r) => fmt.date(r.valueDate) },
          { key: 'v', header: t('accounting:voucherNo'), render: (r) => <Link className="font-mono text-brand-600 underline" to={`/accounting/vouchers/${r.voucherId}`}>{r.voucherNo}</Link> },
          {
            key: 't', header: t('savings:txnType'), render: (r) => (
              <div>{t(`savings:txnTypes.${r.txnType}`)}
                <div className="text-xs text-slate-500">
                  {r.interestFromDate && r.interestToDate ? `${fmt.date(r.interestFromDate)} – ${fmt.date(r.interestToDate)}` : [r.paymentMode && t(`common:paymentModes.${r.paymentMode}`), r.paymentRef, r.remarks].filter(Boolean).join(' · ')}
                </div>
              </div>
            ),
          },
          { key: 'w', header: t('savings:withdrawalCol'), align: 'right', render: (r) => (r.txnType === 'WITHDRAWAL' || r.txnType === 'CLOSURE' ? fmt.money(r.amount) : '') },
          { key: 'c', header: t('savings:depositCol'), align: 'right', render: (r) => (r.txnType === 'DEPOSIT' || r.txnType === 'INTEREST' ? fmt.money(r.amount) : '') },
          { key: 'b', header: t('terms:balance'), align: 'right', render: (r) => fmt.money(r.balanceAfter) },
        ]} />
      </Card>

      <Modal open={modal !== null} wide title={modal ? titles[modal] : ''} onClose={() => setModal(null)}>
        {(modal === 'deposit' || modal === 'withdraw') && <TxnForm a={a} kind={modal} onDone={() => setModal(null)} />}
        {modal === 'status' && <StatusForm a={a} onDone={() => setModal(null)} />}
        {modal === 'close' && <ClosureForm a={a} onDone={() => setModal(null)} />}
      </Modal>
      <Modal open={!!pdf} title={t('common:view')} wide onClose={() => { if (pdf) URL.revokeObjectURL(pdf); setPdf(null); }}>
        {pdf && <iframe title="pdf" src={pdf} className="h-[70vh] w-full" />}
      </Modal>
    </div>
  );
}
