import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { rdAgentSchema, rdClosureSchema, rdCollectionSchema } from '@cssl/shared-validation';
import { api, newIdempotencyKey } from '../../lib/api';
import { useErrorText, useFmt, useNotifyError } from '../../lib/hooks';
import { applyServerErrors, fieldError, useZodForm } from '../../lib/form';
import { useAuth } from '../../stores/auth';
import { Alert, Badge, Button, Card, Checkbox, DataTable, DescList, Field, Input, Modal, PageHeader, Select, Spinner, Textarea, useSuccess } from '../../components/ui';
import { PaymentFields } from '../members/shared';
import { installmentTone, RdStatusBadge, useRdAgents, useRdSchemes, type RdTerms } from './shared';

interface ScheduleLine {
  installmentNo: number; dueDate: string; amount: string; paidAmount: string; balance: string; status: string; paidDate: string | null;
  paidInAdvance: boolean; delayDays: number; lateFee: string;
}
interface Account {
  id: string; accountNo: string | null; status: string; frequency: string; installmentAmount: string; installmentCount: number; balance: string;
  totalDeposited: string; lateFeeCollected: string; paidInstallments: number; openedDate: string; firstDueDate: string | null;
  maturityDate: string | null; projectedMaturity: string | null; closureType: string | null; closedDate: string | null; statusReason: string | null;
  branchId: string; schemeId: string; terms: RdTerms; remarks: string | null;
  member: { id: string; memberNo: string | null; fullName: string; fullNameGu: string | null };
  scheme: { id: string; code: string; name: string; nameGu: string | null };
  branch: { code: string; name: string; nameGu: string | null } | null;
  agent: { id: string; fullName: string; fullNameGu: string | null } | null;
  renewedFrom: { id: string; accountNo: string | null } | null;
  renewal: { id: string; accountNo: string | null } | null;
  pendingApprovals: { id: string; actionCode: string }[];
  position: {
    asOf: string; dueNow: string; dueInstallments: number; nextDueDate: string | null; nextDueAmount: string | null; lateFeePayable: string;
    lateFeeAccruing: string; missedCount: number; isDefault: boolean;
  };
  schedule: ScheduleLine[];
}
interface Txn {
  id: string; txnType: string; amount: string; lateFee: string; penalty: string; cashAmount: string; balanceAfter: string; valueDate: string;
  paymentMode: string | null; paymentRef: string | null; remarks: string | null; voucherId: string; voucherNo: string;
}
interface Quote {
  closureType: 'MATURITY' | 'PREMATURE'; ratePercent: string; deposits: string; interest: string; penalty: string; lateFeeDue: string;
  lateFeeDeducted: string; lateFeeWaived: string; payout: string; missedInstallments: number;
}

type ModalKind = null | 'collect' | 'close' | 'agent';
const today = () => new Date().toISOString().slice(0, 10);

function useInvalidate(id: string) {
  const qc = useQueryClient();
  return () => Promise.all([
    qc.invalidateQueries({ queryKey: ['rd-account', id] }), qc.invalidateQueries({ queryKey: ['rd-txns', id] }),
    qc.invalidateQueries({ queryKey: ['rd-accounts'] }), qc.invalidateQueries({ queryKey: ['approvals-count'] }),
  ]);
}

function CollectForm({ a, onDone }: { a: Account; onDone: () => void }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const success = useSuccess();
  const errorText = useErrorText();
  const invalidate = useInvalidate(a.id);
  const [key] = useState(newIdempotencyKey);
  const [error, setError] = useState<string | null>(null);
  const due = a.position.dueNow !== '0.00' ? a.position.dueNow : a.installmentAmount;
  const form = useZodForm(rdCollectionSchema, {
    amount: due, lateFee: a.position.lateFeePayable, valueDate: today(), payment: { paymentMode: 'CASH', bankAccountId: '', paymentRef: '' }, remarks: '',
  });
  const onSubmit = form.handleSubmit(async (v) => {
    setError(null);
    try {
      await api.post(`/rd/accounts/${a.id}/collections`, v, key);
      success(t('rd:posted'));
      await invalidate();
      onDone();
    } catch (e) {
      if (!applyServerErrors(form, e)) setError(errorText(e));
    }
  });
  return (
    <form onSubmit={onSubmit} className="space-y-3" noValidate>
      {error && <Alert tone="error">{error}</Alert>}
      <Alert>{t('rd:collectNote', { due: fmt.money(a.position.dueNow) })}</Alert>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Field label={t('terms:amount')} required error={fieldError(form, 'amount')}><Input inputMode="decimal" autoFocus {...form.register('amount')} /></Field>
        <Field label={t('rd:lateFee')} error={fieldError(form, 'lateFee')} hint={t('rd:lateFeeHint', { amount: fmt.money(a.position.lateFeePayable) })}>
          <Input inputMode="decimal" {...form.register('lateFee')} />
        </Field>
        <Field label={t('rd:valueDate')} required error={fieldError(form, 'valueDate')}><Input type="date" {...form.register('valueDate')} /></Field>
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
  const schemes = useRdSchemes();
  const [key] = useState(newIdempotencyKey);
  const [error, setError] = useState<string | null>(null);
  const [renew, setRenew] = useState(false);
  const form = useZodForm(rdClosureSchema, {
    closureDate: today(), reason: '', waiveLateFee: false, payment: { paymentMode: 'CASH', bankAccountId: '', paymentRef: '' }, renewal: null,
  });
  const closureDate = form.watch('closureDate');
  const waive = !!form.watch('waiveLateFee');
  const quote = useQuery({
    queryKey: ['rd-quote', a.id, closureDate, waive],
    enabled: /^\d{4}-\d{2}-\d{2}$/.test(closureDate ?? ''),
    retry: false,
    queryFn: () => api.get<Quote>(`/rd/accounts/${a.id}/closure-quote`, { closureDate, waiveLateFee: waive ? 'true' : 'false' }),
  });
  const q = quote.data;
  const atMaturity = q?.closureType === 'MATURITY';
  const toggleRenew = (on: boolean) => {
    setRenew(on);
    form.setValue('renewal', on ? { schemeId: a.schemeId, installmentAmount: a.installmentAmount, installmentCount: String(a.installmentCount) } : null);
  };
  const onSubmit = form.handleSubmit(async (v) => {
    setError(null);
    try {
      const r = await api.post<{ status: string }>(`/rd/accounts/${a.id}/closure`, { ...v, renewal: renew && atMaturity ? v.renewal : null }, key);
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
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label={t('rd:closureDate')} required error={fieldError(form, 'closureDate')}><Input type="date" {...form.register('closureDate')} /></Field>
        <div className="flex items-end"><Checkbox label={t('rd:waiveLateFee')} {...form.register('waiveLateFee')} /></div>
      </div>
      {quote.error && <Alert tone="error">{errorText(quote.error)}</Alert>}
      {q && (
        <Card title={t('rd:settlement')}>
          <p className="mb-2 text-sm">{t('rd:settlementType', { type: t(`rd:closureTypes.${q.closureType}`), rate: fmt.num(q.ratePercent, 2) })}</p>
          <DescList items={[
            [t('rd:deposits'), fmt.money(q.deposits)],
            [t('rd:interest'), fmt.money(q.interest)],
            ...(q.penalty !== '0.00' ? [[t('rd:penalty'), `− ${fmt.money(q.penalty)}`] as [string, string]] : []),
            ...(q.lateFeeDeducted !== '0.00' ? [[t('rd:lateFeeDeducted'), `− ${fmt.money(q.lateFeeDeducted)}`] as [string, string]] : []),
            ...(q.lateFeeWaived !== '0.00' ? [[t('rd:lateFeeWaived'), fmt.money(q.lateFeeWaived)] as [string, string]] : []),
            [<b key="p">{t('rd:payout')}</b>, <b key="v">{fmt.money(q.payout)}</b>],
          ]} />
          {q.missedInstallments > 0 && <p className="mt-2 text-xs text-slate-600">{t('rd:missedInstallments', { count: q.missedInstallments })}</p>}
        </Card>
      )}
      {atMaturity && (
        <div className="space-y-2">
          <Checkbox label={t('rd:renew')} checked={renew} onChange={(e) => toggleRenew(e.target.checked)} />
          {renew && (
            <>
              <p className="text-xs text-slate-600">{t('rd:renewHint')}</p>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <Field label={t('rd:renewalScheme')} required error={fieldError(form, 'renewal.schemeId')}>
                  <Select {...form.register('renewal.schemeId')}>
                    {schemes.data?.filter((s) => s.status === 'ACTIVE').map((s) => <option key={s.id} value={s.id}>{s.code} · {fmt.local(s.name, s.nameGu)}</option>)}
                  </Select>
                </Field>
                <Field label={t('rd:installmentAmount')} required error={fieldError(form, 'renewal.installmentAmount')}><Input inputMode="decimal" {...form.register('renewal.installmentAmount')} /></Field>
                <Field label={t('rd:installmentCount')} required error={fieldError(form, 'renewal.installmentCount')}><Input inputMode="numeric" {...form.register('renewal.installmentCount')} /></Field>
              </div>
            </>
          )}
        </div>
      )}
      <Field label={t('common:reason')} required error={fieldError(form, 'reason')}><Textarea {...form.register('reason')} /></Field>
      <h3 className="text-sm font-semibold">{t('rd:payoutPayment')}</h3>
      <PaymentFields form={form} prefix="payment" branchId={a.branchId} />
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onDone}>{t('common:cancel')}</Button>
        <Button type="submit" variant={atMaturity ? 'primary' : 'danger'} disabled={!q} loading={form.formState.isSubmitting}>
          {atMaturity ? t('rd:closeAtMaturity') : t('rd:closeAccount')}
        </Button>
      </div>
    </form>
  );
}

function AgentForm({ a, onDone }: { a: Account; onDone: () => void }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const success = useSuccess();
  const errorText = useErrorText();
  const invalidate = useInvalidate(a.id);
  const agents = useRdAgents(a.branchId);
  const [error, setError] = useState<string | null>(null);
  const form = useZodForm(rdAgentSchema, { agentUserId: a.agent?.id ?? '', reason: '' });
  const onSubmit = form.handleSubmit(async (v) => {
    setError(null);
    try {
      await api.put(`/rd/accounts/${a.id}/agent`, v);
      success(t('rd:agentAssigned'));
      await invalidate();
      onDone();
    } catch (e) {
      if (!applyServerErrors(form, e)) setError(errorText(e));
    }
  });
  return (
    <form onSubmit={onSubmit} className="space-y-3" noValidate>
      {error && <Alert tone="error">{error}</Alert>}
      <Field label={t('rd:agent')} error={fieldError(form, 'agentUserId')}>
        <Select {...form.register('agentUserId')}>
          <option value="">{t('rd:noAgent')}</option>
          {agents.data?.map((u) => <option key={u.id} value={u.id}>{fmt.local(u.fullName, u.fullNameGu)}</option>)}
        </Select>
      </Field>
      <Field label={t('common:reason')} error={fieldError(form, 'reason')}><Textarea {...form.register('reason')} /></Field>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onDone}>{t('common:cancel')}</Button>
        <Button type="submit" loading={form.formState.isSubmitting}>{t('common:save')}</Button>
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

export function RdAccountDetailPage() {
  const { id = '' } = useParams<{ id: string }>();
  const { t } = useTranslation();
  const fmt = useFmt();
  const can = useAuth((s) => s.can);
  const notifyError = useNotifyError();
  const [modal, setModal] = useState<ModalKind>(null);
  const [pdfLang, setPdfLang] = useState('');
  const [pdf, setPdf] = useState<string | null>(null);
  const q = useQuery({ queryKey: ['rd-account', id], queryFn: () => api.get<Account>(`/rd/accounts/${id}`) });
  const txns = useQuery({ queryKey: ['rd-txns', id], queryFn: () => api.get<Txn[]>(`/rd/accounts/${id}/transactions`) });

  if (q.isLoading || !q.data) return <Spinner />;
  const a = q.data;
  const live = a.status === 'ACTIVE' || a.status === 'MATURED';
  // Closing on or after the maturity date is a maturity closure; collections stay open up to the maturity date itself.
  const matured = !!a.maturityDate && a.position.asOf >= a.maturityDate;
  const collectable = live && !!a.maturityDate && a.position.asOf <= a.maturityDate;
  const openPdf = async (doc: 'passbook' | 'certificate') => {
    try {
      setPdf(await api.blobUrl(`/rd/accounts/${a.id}/pdf/${doc}`, { lang: pdfLang || undefined }));
    } catch (e) {
      notifyError(e);
    }
  };
  const titles: Record<Exclude<ModalKind, null>, string> = {
    collect: t('rd:collect'), close: matured ? t('rd:closeAtMaturity') : t('rd:closeAccount'), agent: t('rd:assignAgent'),
  };
  const tm = a.terms;

  return (
    <div className="space-y-4">
      <PageHeader
        title={<span>{t('terms:recurringDeposit')} <span className="font-mono text-slate-600">{a.accountNo ?? '—'}</span></span>}
        subtitle={
          <span className="flex flex-wrap items-center gap-2">
            <RdStatusBadge status={a.status} isDefault={a.position.isDefault} />
            <Link className="text-brand-600 underline" to={`/members/${a.member.id}`}>{a.member.memberNo} · {fmt.local(a.member.fullName, a.member.fullNameGu)}</Link>
            {a.renewedFrom && <Link className="text-brand-600 underline" to={`/rd/accounts/${a.renewedFrom.id}`}>{t('rd:renewedFrom', { accountNo: a.renewedFrom.accountNo })}</Link>}
            {a.renewal && <Link className="text-brand-600 underline" to={`/rd/accounts/${a.renewal.id}`}>{t('rd:renewedAs', { accountNo: a.renewal.accountNo })}</Link>}
          </span>
        }
        actions={<>
          {can('rd.collect') && collectable && <Button onClick={() => setModal('collect')}>{t('rd:collect')}</Button>}
          {can('rd.agents.assign') && (live || a.status === 'PENDING_APPROVAL') && <Button variant="secondary" onClick={() => setModal('agent')}>{t('rd:assignAgent')}</Button>}
          {can('rd.close') && live && <Button variant={matured ? 'primary' : 'danger'} onClick={() => setModal('close')}>{titles.close}</Button>}
        </>}
      />
      {a.pendingApprovals.map((p) => (
        <Alert key={p.id} tone="warning"><Link className="underline" to={`/approvals/${p.id}`}>{t('members:pendingApproval', { action: t(`approvals:actionCodes.${p.actionCode}`) })}</Link></Alert>
      ))}
      {a.status === 'CLOSED' && a.closedDate && a.closureType && <Alert>{t('rd:closedOn', { date: fmt.date(a.closedDate), type: t(`rd:closureTypes.${a.closureType}`) })}</Alert>}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label={t('terms:balance')} value={fmt.money(a.balance)} sub={t('rd:progressValue', { paid: fmt.num(a.paidInstallments), count: fmt.num(a.installmentCount) })} />
        <Stat label={t('rd:dueNow')} value={fmt.money(a.position.dueNow)}
          sub={a.position.dueInstallments ? t('rd:dueInstallments', { count: a.position.dueInstallments })
            : a.position.nextDueDate ? `${t('rd:nextDue')}: ${t('rd:nextDueOn', { amount: fmt.money(a.position.nextDueAmount), date: fmt.date(a.position.nextDueDate) })}` : null} />
        <Stat label={t('rd:lateFeePayable')} value={fmt.money(a.position.lateFeePayable)}
          sub={a.position.lateFeeAccruing !== '0.00' ? t('rd:lateFeeAccruing', { amount: fmt.money(a.position.lateFeeAccruing) }) : null} />
        <Stat label={t('rd:maturityDate')} value={fmt.date(a.maturityDate)} sub={a.projectedMaturity ? `${t('rd:projectedMaturity')}: ${fmt.money(a.projectedMaturity)}` : null} />
      </div>

      <Card title={t('rd:accountDetails')}>
        <DescList items={[
          [t('rd:scheme'), `${a.scheme.code} · ${fmt.local(a.scheme.name, a.scheme.nameGu)}`],
          [t('nav:branch'), a.branch ? fmt.local(a.branch.name, a.branch.nameGu) : null],
          [t('rd:openingDate'), fmt.date(a.openedDate)],
          [t('rd:frequency'), t(`rd:frequencies.${a.frequency}`)],
          [t('rd:installmentAmount'), `${fmt.money(a.installmentAmount)} × ${fmt.num(a.installmentCount)}`],
          [t('terms:interestRate'), `${fmt.num(tm.interestRate, 2)}% · ${t(`rd:interestMethods.${tm.interestMethod}`)}`],
          [t('rd:terms.graceDays'), fmt.num(tm.graceDays)],
          [t('rd:terms.lateFeeType'), t(`rd:lateFeeTypes.${tm.lateFeeType}`)],
          [t('rd:missed'), fmt.num(a.position.missedCount)],
          [t('rd:agent'), a.agent ? fmt.local(a.agent.fullName, a.agent.fullNameGu) : t('rd:noAgent')],
          [t('common:remarks'), a.remarks],
        ]} />
        <p className="mt-3 text-xs text-slate-500">{t('rd:termsSnapshot')}</p>
      </Card>

      <Card title={t('rd:schedule')}>
        <DataTable<ScheduleLine> rows={a.schedule} rowKey={(r) => String(r.installmentNo)} columns={[
          { key: 'n', header: '#', align: 'right', render: (r) => fmt.num(r.installmentNo) },
          { key: 'd', header: t('rd:dueDate'), render: (r) => fmt.date(r.dueDate) },
          { key: 'a', header: t('terms:amount'), align: 'right', render: (r) => fmt.money(r.amount) },
          { key: 'p', header: t('rd:paid'), align: 'right', render: (r) => (r.paidAmount !== '0.00' ? fmt.money(r.paidAmount) : '') },
          { key: 'o', header: t('rd:paidOn'), render: (r) => (r.paidDate ? fmt.date(r.paidDate) : '') },
          { key: 's', header: t('common:status'), render: (r) => <Badge tone={installmentTone(r.status)}>{t(`rd:installmentStatuses.${r.status}`)}</Badge> },
          { key: 'l', header: t('rd:delay'), align: 'right', render: (r) => (r.delayDays ? fmt.num(r.delayDays) : '') },
          { key: 'f', header: t('rd:lateFee'), align: 'right', render: (r) => (r.lateFee !== '0.00' ? fmt.money(r.lateFee) : '') },
        ]} />
      </Card>

      <Card title={t('rd:transactions')} actions={a.accountNo && (
        <div className="flex flex-wrap items-center gap-1">
          <Select aria-label={t('members:pdfLanguage')} className="w-auto py-1.5" value={pdfLang} onChange={(e) => setPdfLang(e.target.value)}>
            <option value="">{t('members:pdfLanguage')}</option>
            {(['en', 'gu', 'en+gu'] as const).map((l) => <option key={l} value={l}>{t(`settings:docLang.${l}`)}</option>)}
          </Select>
          <Button variant="secondary" onClick={() => void openPdf('passbook')}>{t('terms:passbook')}</Button>
          <Button variant="secondary" onClick={() => void openPdf('certificate')}>{t('rd:certificate')}</Button>
        </div>
      )}>
        <DataTable<Txn> rows={txns.data} loading={txns.isLoading} rowKey={(r) => r.id} empty={t('rd:noTransactions')} columns={[
          { key: 'd', header: t('common:date'), render: (r) => fmt.date(r.valueDate) },
          { key: 'v', header: t('accounting:voucherNo'), render: (r) => <Link className="font-mono text-brand-600 underline" to={`/accounting/vouchers/${r.voucherId}`}>{r.voucherNo}</Link> },
          {
            key: 't', header: t('rd:txnType'), render: (r) => (
              <div>{t(`rd:txnTypes.${r.txnType}`)}
                <div className="text-xs text-slate-500">
                  {[
                    r.paymentMode && t(`common:paymentModes.${r.paymentMode}`), r.paymentRef,
                    Number(r.lateFee) ? `${t('rd:lateFee')} ${fmt.money(r.lateFee)}` : null,
                    Number(r.penalty) ? `${t('rd:penalty')} ${fmt.money(r.penalty)}` : null, r.remarks,
                  ].filter(Boolean).join(' · ')}
                </div>
              </div>
            ),
          },
          { key: 'dr', header: t('rd:debit'), align: 'right', render: (r) => (r.txnType === 'CLOSURE' ? fmt.money(r.amount) : '') },
          { key: 'cr', header: t('rd:credit'), align: 'right', render: (r) => (r.txnType !== 'CLOSURE' ? fmt.money(r.amount) : '') },
          { key: 'b', header: t('terms:balance'), align: 'right', render: (r) => fmt.money(r.balanceAfter) },
        ]} />
      </Card>

      <Modal open={modal !== null} wide title={modal ? titles[modal] : ''} onClose={() => setModal(null)}>
        {modal === 'collect' && <CollectForm a={a} onDone={() => setModal(null)} />}
        {modal === 'close' && <ClosureForm a={a} onDone={() => setModal(null)} />}
        {modal === 'agent' && <AgentForm a={a} onDone={() => setModal(null)} />}
      </Modal>
      <Modal open={!!pdf} title={t('common:view')} wide onClose={() => { if (pdf) URL.revokeObjectURL(pdf); setPdf(null); }}>
        {pdf && <iframe title="pdf" src={pdf} className="h-[70vh] w-full" />}
      </Modal>
    </div>
  );
}
