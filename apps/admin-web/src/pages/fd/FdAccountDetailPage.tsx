import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { FD_RENEWAL_MODES, fdClosureSchema, fdInterestPaymentSchema } from '@cssl/shared-validation';
import { api, newIdempotencyKey } from '../../lib/api';
import { useErrorText, useFmt, useNotifyError } from '../../lib/hooks';
import { applyServerErrors, fieldError, useZodForm } from '../../lib/form';
import { useAuth } from '../../stores/auth';
import { Alert, Badge, Button, Card, Checkbox, DataTable, DescList, Field, Input, Modal, PageHeader, Select, Spinner, Textarea, useSuccess } from '../../components/ui';
import { PaymentFields } from '../members/shared';
import { DepositFields, FdStatusBadge, PlanSummary, useFdSchemes, useInterestLabel, usePlanPreview, type FdInterestType, type FdTerms } from './shared';

interface Payout { id: string; payoutNo: number; payoutDate: string; interest: string; status: string; txnId: string | null }
interface Account {
  id: string; accountNo: string | null; status: string; interestType: FdInterestType; payoutFrequency: string | null; principal: string;
  interestRate: string; openedDate: string; tenureMonths: number; tenureDays: number; maturityDate: string; totalInterest: string;
  maturityAmount: string; balance: string; interestPayable: string; interestPosted: string; tdsDeducted: string; interestPaid: string;
  closureType: string | null; closedDate: string | null; statusReason: string | null; renewalMode: string | null; branchId: string; schemeId: string;
  terms: FdTerms; remarks: string | null;
  member: { id: string; memberNo: string | null; fullName: string; fullNameGu: string | null };
  scheme: { id: string; code: string; name: string; nameGu: string | null };
  branch: { code: string; name: string; nameGu: string | null } | null;
  renewedFrom: { id: string; accountNo: string | null } | null;
  renewal: { id: string; accountNo: string | null } | null;
  pendingApprovals: { id: string; actionCode: string }[];
  payouts: Payout[];
  position: {
    asOf: string; accruedFrom: string; accruedInterest: string; nextPayoutDate: string | null; nextPayoutAmount: string | null;
    duePayouts: number; daysToMaturity: number;
  };
}
interface Txn {
  id: string; txnType: string; amount: string; tdsAmount: string; recoveryAmount: string; payableAmount: string; transferAmount: string;
  cashAmount: string; balanceAfter: string; payableAfter: string; creditTo: string | null; valueDate: string; paymentMode: string | null;
  paymentRef: string | null; remarks: string | null; voucherId: string; voucherNo: string;
}
interface Quote {
  closureType: 'MATURITY' | 'PREMATURE'; completedDays: number; ratePercent: string; principal: string; interestPosted: string; interest: string;
  tds: string; recovery: string; deposit: string; interestPayable: string; payout: string;
  renewal: { mode: string; principal: string; payout: string } | null;
}

type ModalKind = null | 'pay' | 'close';
const today = () => new Date().toISOString().slice(0, 10);
const nonZero = (v: string | null | undefined) => !!v && v !== '0.00' && v !== '0';

function useInvalidate(id: string) {
  const qc = useQueryClient();
  return () => Promise.all([
    qc.invalidateQueries({ queryKey: ['fd-account', id] }), qc.invalidateQueries({ queryKey: ['fd-txns', id] }),
    qc.invalidateQueries({ queryKey: ['fd-accounts'] }), qc.invalidateQueries({ queryKey: ['approvals-count'] }),
  ]);
}

function PayInterestForm({ a, onDone }: { a: Account; onDone: () => void }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const success = useSuccess();
  const errorText = useErrorText();
  const invalidate = useInvalidate(a.id);
  const [key] = useState(newIdempotencyKey);
  const [error, setError] = useState<string | null>(null);
  const form = useZodForm(fdInterestPaymentSchema, {
    amount: a.interestPayable, valueDate: today(), payment: { paymentMode: 'CASH', bankAccountId: '', paymentRef: '' }, remarks: '',
  });
  const onSubmit = form.handleSubmit(async (v) => {
    setError(null);
    try {
      await api.post(`/fd/accounts/${a.id}/interest-payments`, v, key);
      success(t('fd:interestPaidDone'));
      await invalidate();
      onDone();
    } catch (e) {
      if (!applyServerErrors(form, e)) setError(errorText(e));
    }
  });
  return (
    <form onSubmit={onSubmit} className="space-y-3" noValidate>
      {error && <Alert tone="error">{error}</Alert>}
      <Alert>{t('fd:payInterestNote', { amount: fmt.money(a.interestPayable) })}</Alert>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label={t('terms:amount')} required error={fieldError(form, 'amount')}><Input inputMode="decimal" autoFocus {...form.register('amount')} /></Field>
        <Field label={t('fd:valueDate')} required error={fieldError(form, 'valueDate')}><Input type="date" {...form.register('valueDate')} /></Field>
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

function ClosureForm({ a, onDone }: { a: Account; onDone: () => void }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const success = useSuccess();
  const errorText = useErrorText();
  const invalidate = useInvalidate(a.id);
  const schemes = useFdSchemes();
  const [key] = useState(newIdempotencyKey);
  const [error, setError] = useState<string | null>(null);
  const [renew, setRenew] = useState(false);
  const defaultDate = a.position.asOf >= a.maturityDate ? a.maturityDate : today();
  const form = useZodForm(fdClosureSchema, {
    closureDate: defaultDate, reason: '', payment: { paymentMode: 'CASH', bankAccountId: '', paymentRef: '' }, renewal: null,
  });
  const closureDate = form.watch('closureDate');
  const renewal = form.watch('renewal') as Record<string, unknown> | null;
  const mode = renew && renewal ? String(renewal.mode ?? '') : '';
  const quote = useQuery({
    queryKey: ['fd-quote', a.id, closureDate, mode],
    enabled: /^\d{4}-\d{2}-\d{2}$/.test(closureDate ?? ''),
    retry: false,
    queryFn: () => api.get<Quote>(`/fd/accounts/${a.id}/closure-quote`, { closureDate, renewalMode: mode || undefined }),
  });
  const q = quote.data;
  const atMaturity = q?.closureType === 'MATURITY';
  const canRenew = atMaturity && a.terms.renewalAllowed;
  const renewalScheme = schemes.data?.find((s) => s.id === renewal?.schemeId);
  const renewalPreview = usePlanPreview(
    {
      memberId: a.member.id, openingDate: closureDate, principal: q?.renewal?.principal ?? '',
      schemeId: String(renewal?.schemeId ?? ''), tenureMonths: renewal?.tenureMonths, tenureDays: renewal?.tenureDays,
      interestType: String(renewal?.interestType ?? ''), payoutFrequency: renewal?.payoutFrequency,
    },
    renew && !!q?.renewal,
  );
  const toggleRenew = (on: boolean) => {
    setRenew(on);
    form.setValue('renewal', on
      ? { schemeId: a.schemeId, tenureMonths: String(a.tenureMonths), tenureDays: String(a.tenureDays), interestType: a.interestType,
          payoutFrequency: a.payoutFrequency ?? '', mode: 'PRINCIPAL_PLUS_INTEREST' } as never
      : null);
  };
  const onSubmit = form.handleSubmit(async (v) => {
    setError(null);
    try {
      const r = await api.post<{ status: string }>(`/fd/accounts/${a.id}/closure`, { ...v, renewal: renew && canRenew ? v.renewal : null }, key);
      success(r.status === 'PENDING' ? t('common:submittedForApproval') : t('common:executedImmediately'));
      await invalidate();
      onDone();
    } catch (e) {
      if (!applyServerErrors(form, e)) setError(errorText(e));
    }
  });
  const minus = (v: string) => `− ${fmt.money(v)}`;
  return (
    <form onSubmit={onSubmit} className="space-y-3" noValidate>
      {error && <Alert tone="error">{error}</Alert>}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label={t('fd:closureDate')} required error={fieldError(form, 'closureDate')}><Input type="date" {...form.register('closureDate')} /></Field>
      </div>
      {quote.error && <Alert tone="error">{errorText(quote.error)}</Alert>}
      {q && (
        <Card title={t('fd:settlement')}>
          <p className="mb-2 text-sm">{t('fd:settlementType', { type: t(`fd:closureTypes.${q.closureType}`), rate: fmt.num(q.ratePercent, 2), days: fmt.num(q.completedDays) })}</p>
          <DescList items={[
            [t('fd:deposit'), fmt.money(q.principal)],
            ...(nonZero(q.interestPosted) ? [[t('fd:interestPosted'), fmt.money(q.interestPosted)] as [string, string]] : []),
            [t('fd:interest'), fmt.money(q.interest)],
            ...(nonZero(q.tds) ? [[t('fd:tds'), minus(q.tds)] as [string, string]] : []),
            ...(nonZero(q.recovery) ? [[t('fd:recovery'), minus(q.recovery)] as [string, string]] : []),
            ...(nonZero(q.interestPayable) ? [[t('fd:interestPayable'), fmt.money(q.interestPayable)] as [string, string]] : []),
            [<b key="p">{t('fd:payout')}</b>, <b key="v">{fmt.money(q.payout)}</b>],
          ]} />
          {q.renewal && <p className="mt-2 text-sm font-medium">{t('fd:renewalSplit', { principal: fmt.money(q.renewal.principal), payout: fmt.money(q.renewal.payout) })}</p>}
        </Card>
      )}
      {canRenew && (
        <div className="space-y-2">
          <Checkbox label={t('fd:renew')} checked={renew} onChange={(e) => toggleRenew(e.target.checked)} />
          {renew && (
            <>
              <p className="text-xs text-slate-600">{t('fd:renewHint')}</p>
              <Field label={t('fd:renewalMode')} required error={fieldError(form, 'renewal.mode')}>
                <Select {...form.register('renewal.mode')}>{FD_RENEWAL_MODES.map((m) => <option key={m} value={m}>{t(`fd:renewalModes.${m}`)}</option>)}</Select>
              </Field>
              <DepositFields form={form} prefix="renewal." scheme={renewalScheme} />
              {renewalPreview.error && <Alert tone="error">{errorText(renewalPreview.error)}</Alert>}
              {renewalPreview.data && <PlanSummary plan={renewalPreview.data} />}
            </>
          )}
        </div>
      )}
      <Field label={t('common:reason')} required error={fieldError(form, 'reason')}><Textarea {...form.register('reason')} /></Field>
      <h3 className="text-sm font-semibold">{t('fd:payoutPayment')}</h3>
      <PaymentFields form={form} prefix="payment" branchId={a.branchId} />
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onDone}>{t('common:cancel')}</Button>
        <Button type="submit" variant={atMaturity ? 'primary' : 'danger'} disabled={!q} loading={form.formState.isSubmitting}>
          {atMaturity ? t('fd:closeAtMaturity') : t('fd:closeAccount')}
        </Button>
      </div>
    </form>
  );
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string | null }) {
  return (
    <Card>
      <div className="text-xs uppercase text-slate-500">{label}</div>
      <div className="text-2xl font-bold">{value}</div>
      {sub && <div className="text-xs text-slate-500">{sub}</div>}
    </Card>
  );
}

export function FdAccountDetailPage() {
  const { id = '' } = useParams<{ id: string }>();
  const { t } = useTranslation();
  const fmt = useFmt();
  const can = useAuth((s) => s.can);
  const notifyError = useNotifyError();
  const interestLabel = useInterestLabel();
  const [modal, setModal] = useState<ModalKind>(null);
  const [pdfLang, setPdfLang] = useState('');
  const [pdf, setPdf] = useState<string | null>(null);
  const q = useQuery({ queryKey: ['fd-account', id], queryFn: () => api.get<Account>(`/fd/accounts/${id}`) });
  const txns = useQuery({ queryKey: ['fd-txns', id], queryFn: () => api.get<Txn[]>(`/fd/accounts/${id}/transactions`) });

  if (q.isLoading || !q.data) return <Spinner />;
  const a = q.data;
  const live = a.status === 'ACTIVE' || a.status === 'MATURED';
  const matured = a.position.asOf >= a.maturityDate;
  const payout = a.interestType === 'NON_CUMULATIVE';
  const openPdf = async () => {
    try {
      setPdf(await api.blobUrl(`/fd/accounts/${a.id}/pdf/receipt`, { lang: pdfLang || undefined }));
    } catch (e) {
      notifyError(e);
    }
  };
  const titles: Record<Exclude<ModalKind, null>, string> = { pay: t('fd:payInterest'), close: matured ? t('fd:closeAtMaturity') : t('fd:closeAccount') };
  const tm = a.terms;

  return (
    <div className="space-y-4">
      <PageHeader
        title={<span>{t('terms:fixedDeposit')} <span className="font-mono text-slate-600">{a.accountNo ?? '—'}</span></span>}
        subtitle={
          <span className="flex flex-wrap items-center gap-2">
            <FdStatusBadge status={a.status} />
            <Link className="text-brand-600 underline" to={`/members/${a.member.id}`}>{a.member.memberNo} · {fmt.local(a.member.fullName, a.member.fullNameGu)}</Link>
            {a.renewedFrom && <Link className="text-brand-600 underline" to={`/fd/accounts/${a.renewedFrom.id}`}>{t('fd:renewedFrom', { accountNo: a.renewedFrom.accountNo })}</Link>}
            {a.renewal && <Link className="text-brand-600 underline" to={`/fd/accounts/${a.renewal.id}`}>{t('fd:renewedAs', { accountNo: a.renewal.accountNo })}</Link>}
          </span>
        }
        actions={<>
          {can('fd.interest.pay') && live && nonZero(a.interestPayable) && <Button onClick={() => setModal('pay')}>{t('fd:payInterest')}</Button>}
          {can('fd.close') && live && <Button variant={matured ? 'primary' : 'danger'} onClick={() => setModal('close')}>{titles.close}</Button>}
        </>}
      />
      {a.pendingApprovals.map((p) => (
        <Alert key={p.id} tone="warning"><Link className="underline" to={`/approvals/${p.id}`}>{t('members:pendingApproval', { action: t(`approvals:actionCodes.${p.actionCode}`) })}</Link></Alert>
      ))}
      {a.status === 'CLOSED' && a.closedDate && a.closureType && <Alert>{t('fd:closedOn', { date: fmt.date(a.closedDate), type: t(`fd:closureTypes.${a.closureType}`) })}</Alert>}
      {live && a.position.duePayouts > 0 && <Alert tone="warning">{t('fd:duePayouts', { count: a.position.duePayouts })}</Alert>}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label={t('terms:balance')} value={fmt.money(a.balance)} sub={`${t('fd:principal')}: ${fmt.money(a.principal)}`} />
        <Stat label={t('fd:interestPayable')} value={fmt.money(a.interestPayable)}
          sub={payout && a.position.nextPayoutDate ? t('fd:nextPayout', { amount: fmt.money(a.position.nextPayoutAmount), date: fmt.date(a.position.nextPayoutDate) }) : t('fd:interestPayableSub')} />
        <Stat label={t('fd:accruedInterest')} value={fmt.money(a.position.accruedInterest)} sub={live ? t('fd:accruedSince', { date: fmt.date(a.position.accruedFrom) }) : null} />
        <Stat label={t('fd:maturityDate')} value={fmt.date(a.maturityDate)}
          sub={`${t('fd:maturityAmount')}: ${fmt.money(a.maturityAmount)}${live && !matured ? ` · ${t('fd:daysToMaturity', { count: a.position.daysToMaturity })}` : ''}`} />
      </div>

      <Card title={t('fd:accountDetails')}>
        <DescList items={[
          [t('fd:scheme'), `${a.scheme.code} · ${fmt.local(a.scheme.name, a.scheme.nameGu)}`],
          [t('nav:branch'), a.branch ? fmt.local(a.branch.name, a.branch.nameGu) : null],
          [t('fd:openingDate'), fmt.date(a.openedDate)],
          [t('fd:tenure'), t('fd:tenureValue', { months: fmt.num(a.tenureMonths), days: fmt.num(a.tenureDays) })],
          [t('fd:interestType'), interestLabel(a.interestType, a.payoutFrequency)],
          [t('fd:contractedRate'), `${fmt.num(a.interestRate, 2)}%`],
          [t('fd:totalInterest'), fmt.money(a.totalInterest)],
          [t('fd:interestPosted'), fmt.money(a.interestPosted)],
          [t('fd:tdsDeducted'), fmt.money(a.tdsDeducted)],
          [t('fd:interestPaid'), fmt.money(a.interestPaid)],
          [t('fd:terms.prematureAllowed'), tm.prematureAllowed ? `${t('common:yes')} · ${t('fd:terms.lockInDays')}: ${fmt.num(tm.lockInDays)}` : t('common:no')],
          [t('fd:terms.tdsApplicable'), tm.tdsApplicable ? t('common:yes') : t('common:no')],
          ...(a.renewalMode ? [[t('fd:renewalMode'), t(`fd:renewalModes.${a.renewalMode}`)] as [string, string]] : []),
          [t('common:remarks'), a.remarks],
        ]} />
        <p className="mt-3 text-xs text-slate-500">{t('fd:termsSnapshot')}</p>
      </Card>

      {payout && a.payouts.length > 0 && (
        <Card title={t('fd:payouts')}>
          <DataTable<Payout> rows={a.payouts} rowKey={(r) => r.id} columns={[
            { key: 'n', header: '#', align: 'right', render: (r) => fmt.num(r.payoutNo) },
            { key: 'd', header: t('fd:payoutDate'), render: (r) => fmt.date(r.payoutDate) },
            { key: 'i', header: t('fd:interest'), align: 'right', render: (r) => fmt.money(r.interest) },
            { key: 's', header: t('common:status'), render: (r) => <Badge tone={r.status === 'POSTED' ? 'green' : r.status === 'CANCELLED' ? 'slate' : r.payoutDate <= a.position.asOf ? 'amber' : 'slate'}>{t(`fd:payoutStatuses.${r.status}`)}</Badge> },
          ]} />
        </Card>
      )}

      <Card title={t('fd:transactions')} actions={a.accountNo && (
        <div className="flex flex-wrap items-center gap-1">
          <Select aria-label={t('members:pdfLanguage')} className="w-auto py-1.5" value={pdfLang} onChange={(e) => setPdfLang(e.target.value)}>
            <option value="">{t('members:pdfLanguage')}</option>
            {(['en', 'gu', 'en+gu'] as const).map((l) => <option key={l} value={l}>{t(`settings:docLang.${l}`)}</option>)}
          </Select>
          <Button variant="secondary" onClick={() => void openPdf()}>{t('fd:receipt')}</Button>
        </div>
      )}>
        <DataTable<Txn> rows={txns.data} loading={txns.isLoading} rowKey={(r) => r.id} empty={t('fd:noTransactions')} columns={[
          { key: 'd', header: t('common:date'), render: (r) => fmt.date(r.valueDate) },
          { key: 'v', header: t('accounting:voucherNo'), render: (r) => <Link className="font-mono text-brand-600 underline" to={`/accounting/vouchers/${r.voucherId}`}>{r.voucherNo}</Link> },
          {
            key: 't', header: t('fd:txnType'), render: (r) => (
              <div>{t(`fd:txnTypes.${r.txnType}`)}
                <div className="text-xs text-slate-500">
                  {[
                    r.creditTo && t(`fd:creditTo.${r.creditTo}`),
                    nonZero(r.tdsAmount) ? `${t('fd:tds')} ${fmt.money(r.tdsAmount)}` : null,
                    nonZero(r.payableAmount) ? `${t('fd:interestPayable')} ${fmt.money(r.payableAmount)}` : null,
                    nonZero(r.recoveryAmount) ? `${t('fd:recovery')} ${fmt.money(r.recoveryAmount)}` : null,
                    nonZero(r.transferAmount) ? `${t('fd:renewalMode')} ${fmt.money(r.transferAmount)}` : null,
                    r.paymentMode && t(`common:paymentModes.${r.paymentMode}`), r.paymentRef, r.remarks,
                  ].filter(Boolean).join(' · ')}
                </div>
              </div>
            ),
          },
          { key: 'dr', header: t('fd:debit'), align: 'right', render: (r) => (r.txnType === 'CLOSURE' || r.txnType === 'INTEREST_PAYMENT' ? fmt.money(r.amount) : '') },
          { key: 'cr', header: t('fd:credit'), align: 'right', render: (r) => (r.txnType === 'DEPOSIT' || r.txnType === 'INTEREST' ? fmt.money(r.amount) : '') },
          { key: 'b', header: t('terms:balance'), align: 'right', render: (r) => fmt.money(r.balanceAfter) },
          { key: 'ip', header: t('fd:interestPayable'), align: 'right', render: (r) => fmt.money(r.payableAfter) },
        ]} />
      </Card>

      <Modal open={modal !== null} wide title={modal ? titles[modal] : ''} onClose={() => setModal(null)}>
        {modal === 'pay' && <PayInterestForm a={a} onDone={() => setModal(null)} />}
        {modal === 'close' && <ClosureForm a={a} onDone={() => setModal(null)} />}
      </Modal>
      <Modal open={!!pdf} title={t('common:view')} wide onClose={() => { if (pdf) URL.revokeObjectURL(pdf); setPdf(null); }}>
        {pdf && <iframe title="pdf" src={pdf} className="h-[70vh] w-full" />}
      </Modal>
    </div>
  );
}
