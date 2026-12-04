import { useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  LOAN_CHARGE_TYPES, LOAN_DOCUMENT_TYPES, LOAN_RISK_GRADES, LOAN_SECURITY_TYPES, loanAgreementSchema, loanAssessmentSchema, loanChargeSchema,
  loanDisbursementSchema, loanForeclosureSchema, loanGuarantorSchema, loanPartPaymentSchema, loanReasonSchema, loanRemarksSchema, loanRepaymentSchema,
  loanSecuritySchema, type LoanTerms,
} from '@cssl/shared-validation';
import { api, newIdempotencyKey } from '../../lib/api';
import { useErrorText, useFmt, useNotifyError } from '../../lib/hooks';
import { applyServerErrors, fieldError, useZodForm, type AnyForm } from '../../lib/form';
import { useAuth } from '../../stores/auth';
import {
  Alert, Badge, Button, Card, DataTable, DescList, Field, FileButton, Input, Modal, PageHeader, Select, Spinner, Textarea, useSuccess,
} from '../../components/ui';
import { PaymentFields } from '../members/shared';
import { DpdBadge, LoanStatusBadge, MemberPicker, PlanSummary, nonZero, today, usePlanPreview, type LoanCategory, type LoanMember } from './shared';

interface Guarantor { id: string; status: string; consentDate: string | null; releasedDate: string | null; remarks: string | null; guarantor: LoanMember & { status: string } }
interface Security {
  id: string; securityType: string; description: string; referenceNo: string | null; value: string; valuationDate: string; valuerName: string | null;
  grossWeightGrams: string | null; netWeightGrams: string | null; purityKarat: number | null; fileId: string | null; status: string; releasedDate: string | null;
}
interface Doc {
  id: string; documentType: string; fileId: string; status: 'PENDING' | 'VERIFIED' | 'REJECTED'; remarks: string | null; uploadedBy: string;
  uploadedAt: string; verifiedAt: string | null; verificationRemarks: string | null;
}
interface Charge { id: string; chargeType: string; amount: string; chargeDate: string; remarks: string | null }
interface Revision { id: string; revision: number; reason: string; mode: string | null; effectiveDate: string; outstandingBefore: string; outstandingAfter: string; newInstallmentAmount: string; remainingInstallments: number }
interface ClassChange { id: string; asOfDate: string; fromClass: string | null; toClass: string; dpd: number }
interface Installment {
  id: string; installmentNo: number; dueDate: string; opening: string; principal: string; interest: string; amount: string; closing: string;
  principalPaid: string; interestPaid: string; settledDate: string | null;
}
interface PositionRow { installmentNo: number; status: string; principalUnpaid: string; interestUnpaid: string; daysPastDue: number }
interface Position {
  asOf: string; dpd: number; overduePrincipal: string; overdueInterest: string; penalDue: string; chargesDue: string; advanceBalance: string;
  duesNow: string; totalOutstanding: string; nextDueDate: string | null; nextDueAmount: string | null; installments: PositionRow[];
}
interface Check { code: string; passed: boolean; params?: Record<string, unknown> }
interface Account {
  id: string; applicationNo: string; accountNo: string | null; status: string; category: LoanCategory; terms: LoanTerms; applicationDate: string;
  requestedAmount: string; requestedInstallments: number; purpose: string; monthlyIncome: string | null; otherMonthlyObligations: string | null;
  riskGrade: string | null; assessmentRemarks: string | null; assessedAt: string | null; loanAmount: string | null; interestRate: string | null;
  installmentCount: number | null; recommendedAt: string | null; sanctionDate: string | null; agreementDate: string | null; agreementNo: string | null;
  disbursementDate: string | null; firstDueDate: string | null; maturityDate: string | null; installmentAmount: string | null;
  scheduledInterest: string | null; processingFee: string; feeTax: string; netDisbursed: string | null; scheduleRevision: number;
  principalOutstanding: string; interestReceived: string; penalReceived: string; chargesReceived: string; advanceBalance: string; dpd: number;
  assetClass: string | null; closureType: string | null; closedDate: string | null; statusReason: string | null; remarks: string | null; branchId: string;
  member: LoanMember & { status: string };
  product: { id: string; code: string; name: string; nameGu: string | null };
  branch: { code: string; name: string; nameGu: string | null } | null;
  guarantors: Guarantor[]; collaterals: Security[]; documents: Doc[]; charges: Charge[]; revisions: Revision[]; classifications: ClassChange[];
  pendingApprovals: { id: string; actionCode: string }[];
  installments: Installment[];
  eligibility: { eligible: boolean; checks: Check[] } | null;
  position: Position | null;
}
interface Txn {
  id: string; txnType: string; valueDate: string; amount: string; principal: string; interest: string; penal: string; charges: string; advance: string;
  prepaidPrincipal: string; fee: string; foreclosureCharge: string; feeTax: string; principalAfter: string; paymentMode: string | null;
  paymentRef: string | null; remarks: string | null; voucherId: string; voucherNo: string;
}
interface Quote {
  foreclosureDate: string; outstandingPrincipal: string; duePrincipal: string; futurePrincipal: string; dueInterest: string; accruedInterest: string;
  penalDue: string; chargesDue: string; foreclosureCharge: string; taxOnCharge: string; advanceAdjusted: string; totalPayable: string;
}

type ModalKind = null | 'assess' | 'recommend' | 'cancel' | 'agreement' | 'disburse' | 'repay' | 'part' | 'foreclose' | 'charge' | 'guarantor' | 'security';
const PAYMENT = { paymentMode: 'CASH', bankAccountId: '', paymentRef: '' };

function useInvalidate(id: string) {
  const qc = useQueryClient();
  return () => Promise.all([
    qc.invalidateQueries({ queryKey: ['loan-account', id] }), qc.invalidateQueries({ queryKey: ['loan-txns', id] }),
    qc.invalidateQueries({ queryKey: ['loan-accounts'] }), qc.invalidateQueries({ queryKey: ['approvals-count'] }),
  ]);
}

/** Submit helper shared by the forms: idempotency key per form instance, server errors onto fields, toast + refresh. */
function useSubmit(a: Account, onDone: () => void) {
  const success = useSuccess();
  const errorText = useErrorText();
  const invalidate = useInvalidate(a.id);
  const [key] = useState(newIdempotencyKey);
  const [error, setError] = useState<string | null>(null);
  // `values` are the schema-parsed form values (what the API validates with the same schema).
  const run = (form: AnyForm, call: (key: string, values: Record<string, unknown>) => Promise<string>) =>
    form.handleSubmit(async (values) => {
      setError(null);
      try {
        success(await call(key, values));
        await invalidate();
        onDone();
      } catch (e) {
        if (!applyServerErrors(form, e)) setError(errorText(e));
      }
    });
  return { run, error };
}

function FormButtons({ form, onDone, label, danger }: { form: AnyForm; onDone: () => void; label?: string; danger?: boolean }) {
  const { t } = useTranslation();
  return (
    <div className="flex justify-end gap-2">
      <Button type="button" variant="secondary" onClick={onDone}>{t('common:cancel')}</Button>
      <Button type="submit" variant={danger ? 'danger' : 'primary'} loading={form.formState.isSubmitting}>{label ?? t('common:submit')}</Button>
    </div>
  );
}

const approvalText = (t: (k: string) => string, status: string) => (status === 'PENDING' ? t('common:submittedForApproval') : t('common:executedImmediately'));

// ── Origination forms ───────────────────────────────────────────────────────
function AssessForm({ a, onDone }: { a: Account; onDone: () => void }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const errorText = useErrorText();
  const { run, error } = useSubmit(a, onDone);
  const form = useZodForm(loanAssessmentSchema, {
    monthlyIncome: a.monthlyIncome ?? '', otherMonthlyObligations: a.otherMonthlyObligations ?? '0', riskGrade: a.riskGrade ?? 'MEDIUM',
    recommendedAmount: a.loanAmount ?? a.requestedAmount, recommendedRatePercent: a.interestRate ?? a.terms.minRatePercent,
    recommendedInstallments: String(a.installmentCount ?? a.requestedInstallments), remarks: a.assessmentRemarks ?? '',
  });
  const v = form.watch();
  const preview = usePlanPreview({
    productId: a.product.id, branchId: a.branchId, amount: v.recommendedAmount, installments: v.recommendedInstallments, ratePercent: v.recommendedRatePercent,
    disbursementDate: today(),
  });
  const onSubmit = run(form, async (_key, v) => {
    await api.put(`/loans/accounts/${a.id}/assessment`, v);
    return t('loans:assessed');
  });
  const tm = a.terms;
  return (
    <form onSubmit={onSubmit} className="space-y-3" noValidate>
      {error && <Alert tone="error">{error}</Alert>}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Field label={t('loans:monthlyIncome')} required error={fieldError(form, 'monthlyIncome')}><Input inputMode="decimal" autoFocus {...form.register('monthlyIncome')} /></Field>
        <Field label={t('loans:otherObligations')} required error={fieldError(form, 'otherMonthlyObligations')} hint={t('loans:otherObligationsHint')}>
          <Input inputMode="decimal" {...form.register('otherMonthlyObligations')} />
        </Field>
        <Field label={t('loans:riskGrade')} required error={fieldError(form, 'riskGrade')}>
          <Select {...form.register('riskGrade')}>{LOAN_RISK_GRADES.map((g) => <option key={g} value={g}>{t(`loans:riskGrades.${g}`)}</option>)}</Select>
        </Field>
        <Field label={t('loans:recommendedAmount')} required error={fieldError(form, 'recommendedAmount')}><Input inputMode="decimal" {...form.register('recommendedAmount')} /></Field>
        <Field label={t('loans:recommendedRate')} required error={fieldError(form, 'recommendedRatePercent')}
          hint={`${fmt.num(tm.minRatePercent, 2)}% – ${fmt.num(tm.maxRatePercent, 2)}%`}>
          <Input inputMode="decimal" {...form.register('recommendedRatePercent')} />
        </Field>
        <Field label={t('loans:recommendedInstallments')} required error={fieldError(form, 'recommendedInstallments')}
          hint={`${fmt.num(tm.minInstallments)} – ${fmt.num(tm.maxInstallments)}`}>
          <Input inputMode="numeric" {...form.register('recommendedInstallments')} />
        </Field>
      </div>
      {preview.error && <Alert tone="error">{errorText(preview.error)}</Alert>}
      {preview.data && <PlanSummary plan={preview.data} />}
      <Field label={t('loans:assessmentRemarks')} required error={fieldError(form, 'remarks')}><Textarea {...form.register('remarks')} /></Field>
      <FormButtons form={form} onDone={onDone} label={t('common:save')} />
    </form>
  );
}

function RecommendForm({ a, onDone }: { a: Account; onDone: () => void }) {
  const { t } = useTranslation();
  const { run, error } = useSubmit(a, onDone);
  const form = useZodForm(loanRemarksSchema, { remarks: '' });
  const onSubmit = run(form, async (key, v) => {
    const r = await api.post<{ status: string }>(`/loans/accounts/${a.id}/recommend`, v, key);
    return approvalText(t, r.status);
  });
  return (
    <form onSubmit={onSubmit} className="space-y-3" noValidate>
      {error && <Alert tone="error">{error}</Alert>}
      <Alert>{t('loans:recommendNote')}</Alert>
      <Field label={t('common:remarks')}><Textarea autoFocus {...form.register('remarks')} /></Field>
      <FormButtons form={form} onDone={onDone} label={t('loans:recommend')} />
    </form>
  );
}

function CancelForm({ a, onDone }: { a: Account; onDone: () => void }) {
  const { t } = useTranslation();
  const { run, error } = useSubmit(a, onDone);
  const form = useZodForm(loanReasonSchema, { reason: '' });
  const onSubmit = run(form, async (_key, v) => {
    await api.post(`/loans/accounts/${a.id}/cancel`, v);
    return t('loans:cancelled');
  });
  return (
    <form onSubmit={onSubmit} className="space-y-3" noValidate>
      {error && <Alert tone="error">{error}</Alert>}
      <Field label={t('common:reason')} required error={fieldError(form, 'reason')}><Textarea autoFocus {...form.register('reason')} /></Field>
      <FormButtons form={form} onDone={onDone} label={t('loans:cancelApplication')} danger />
    </form>
  );
}

function AgreementForm({ a, onDone }: { a: Account; onDone: () => void }) {
  const { t } = useTranslation();
  const { run, error } = useSubmit(a, onDone);
  const form = useZodForm(loanAgreementSchema, { agreementDate: a.agreementDate ?? today(), agreementNo: a.agreementNo ?? '', remarks: '' });
  const onSubmit = run(form, async (_key, v) => {
    await api.put(`/loans/accounts/${a.id}/agreement`, v);
    return t('common:savedSuccessfully');
  });
  return (
    <form onSubmit={onSubmit} className="space-y-3" noValidate>
      {error && <Alert tone="error">{error}</Alert>}
      <Alert>{t('loans:agreementNote')}</Alert>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label={t('loans:agreementDate')} required error={fieldError(form, 'agreementDate')}><Input type="date" {...form.register('agreementDate')} /></Field>
        <Field label={t('loans:agreementNo')} error={fieldError(form, 'agreementNo')}><Input {...form.register('agreementNo')} /></Field>
      </div>
      <Field label={t('common:remarks')}><Textarea {...form.register('remarks')} /></Field>
      <FormButtons form={form} onDone={onDone} label={t('common:save')} />
    </form>
  );
}

function DisburseForm({ a, onDone }: { a: Account; onDone: () => void }) {
  const { t } = useTranslation();
  const errorText = useErrorText();
  const { run, error } = useSubmit(a, onDone);
  const form = useZodForm(loanDisbursementSchema, { disbursementDate: today(), firstDueDate: '', payment: PAYMENT, remarks: '' });
  const v = form.watch();
  const preview = usePlanPreview({
    productId: a.product.id, branchId: a.branchId, amount: a.loanAmount, installments: a.installmentCount, ratePercent: a.interestRate,
    disbursementDate: v.disbursementDate, firstDueDate: v.firstDueDate,
  });
  const onSubmit = run(form, async (key, v) => {
    const r = await api.post<{ status: string }>(`/loans/accounts/${a.id}/disbursement`, v, key);
    return approvalText(t, r.status);
  });
  return (
    <form onSubmit={onSubmit} className="space-y-3" noValidate>
      {error && <Alert tone="error">{error}</Alert>}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label={t('loans:disbursementDate')} required error={fieldError(form, 'disbursementDate')}><Input type="date" {...form.register('disbursementDate')} /></Field>
        <Field label={t('loans:firstDueDate')} error={fieldError(form, 'firstDueDate')} hint={t('loans:firstDueDateHint')}><Input type="date" {...form.register('firstDueDate')} /></Field>
      </div>
      {preview.error && <Alert tone="error">{errorText(preview.error)}</Alert>}
      {preview.data && <PlanSummary plan={preview.data} />}
      <h3 className="text-sm font-semibold">{t('loans:payoutPayment')}</h3>
      <PaymentFields form={form} prefix="payment" branchId={a.branchId} />
      <Field label={t('common:remarks')}><Textarea {...form.register('remarks')} /></Field>
      <FormButtons form={form} onDone={onDone} label={t('loans:requestDisbursement')} />
    </form>
  );
}

function GuarantorForm({ a, onDone }: { a: Account; onDone: () => void }) {
  const { t } = useTranslation();
  const { run, error } = useSubmit(a, onDone);
  const form = useZodForm(loanGuarantorSchema, { guarantorMemberId: '', consentDate: today(), remarks: '' });
  const onSubmit = run(form, async (_key, v) => {
    await api.post(`/loans/accounts/${a.id}/guarantors`, v);
    return t('loans:guarantorAdded');
  });
  const existing = [a.member.id, ...a.guarantors.filter((g) => g.status === 'ACTIVE').map((g) => g.guarantor.id)];
  return (
    <form onSubmit={onSubmit} className="space-y-3" noValidate>
      {error && <Alert tone="error">{error}</Alert>}
      <MemberPicker label={t('loans:guarantor')} value={form.watch('guarantorMemberId')} error={fieldError(form, 'guarantorMemberId')} exclude={existing}
        onChange={(id) => form.setValue('guarantorMemberId', id, { shouldValidate: true })} />
      <Field label={t('loans:consentDate')} error={fieldError(form, 'consentDate')}><Input type="date" {...form.register('consentDate')} /></Field>
      <Field label={t('common:remarks')}><Textarea {...form.register('remarks')} /></Field>
      <FormButtons form={form} onDone={onDone} label={t('loans:addGuarantor')} />
    </form>
  );
}

function SecurityForm({ a, onDone }: { a: Account; onDone: () => void }) {
  const { t } = useTranslation();
  const notifyError = useNotifyError();
  const { run, error } = useSubmit(a, onDone);
  const types = a.category === 'GOLD' ? (['GOLD'] as const) : LOAN_SECURITY_TYPES;
  const form = useZodForm(loanSecuritySchema, {
    securityType: types[0], description: '', referenceNo: '', value: '', valuationDate: today(), valuerName: '', grossWeightGrams: '', netWeightGrams: '',
    purityKarat: '', fileId: '', remarks: '',
  });
  const [fileName, setFileName] = useState<string | null>(null);
  const gold = form.watch('securityType') === 'GOLD';
  const onSubmit = run(form, async (_key, v) => {
    await api.post(`/loans/accounts/${a.id}/securities`, v);
    return t('loans:securityAdded');
  });
  return (
    <form onSubmit={onSubmit} className="space-y-3" noValidate>
      {error && <Alert tone="error">{error}</Alert>}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Field label={t('loans:securityType')} required error={fieldError(form, 'securityType')}>
          <Select {...form.register('securityType')}>{types.map((s) => <option key={s} value={s}>{t(`loans:securityTypes.${s}`)}</option>)}</Select>
        </Field>
        <Field label={t('loans:securityValue')} required error={fieldError(form, 'value')} hint={t('loans:securityValueHint')}><Input inputMode="decimal" {...form.register('value')} /></Field>
        <Field label={t('loans:valuationDate')} required error={fieldError(form, 'valuationDate')}><Input type="date" {...form.register('valuationDate')} /></Field>
        <Field label={t('common:description')} required error={fieldError(form, 'description')} className="sm:col-span-3"><Textarea rows={2} {...form.register('description')} /></Field>
        <Field label={t('loans:referenceNo')} error={fieldError(form, 'referenceNo')}><Input {...form.register('referenceNo')} /></Field>
        <Field label={t('loans:valuerName')} error={fieldError(form, 'valuerName')}><Input {...form.register('valuerName')} /></Field>
        {gold && <>
          <Field label={t('loans:grossWeight')} error={fieldError(form, 'grossWeightGrams')}><Input inputMode="decimal" {...form.register('grossWeightGrams')} /></Field>
          <Field label={t('loans:netWeight')} required error={fieldError(form, 'netWeightGrams')}><Input inputMode="decimal" {...form.register('netWeightGrams')} /></Field>
          <Field label={t('loans:purity')} required error={fieldError(form, 'purityKarat')}><Input inputMode="numeric" {...form.register('purityKarat')} /></Field>
        </>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <FileButton label={t('loans:attachValuation')} accept="application/pdf,image/*" purpose="loan-document" onError={notifyError}
          onUploaded={(f) => { form.setValue('fileId', f.id); setFileName(f.originalName); }} />
        {fileName && <span className="text-sm text-slate-600">{fileName}</span>}
      </div>
      <Field label={t('common:remarks')}><Textarea {...form.register('remarks')} /></Field>
      <FormButtons form={form} onDone={onDone} label={t('loans:addSecurity')} />
    </form>
  );
}

// ── Servicing forms ─────────────────────────────────────────────────────────
function RepayForm({ a, onDone }: { a: Account; onDone: () => void }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const { run, error } = useSubmit(a, onDone);
  const pos = a.position;
  const due = pos && nonZero(pos.duesNow) ? pos.duesNow : pos?.nextDueAmount ?? '';
  const form = useZodForm(loanRepaymentSchema, { amount: due, valueDate: today(), payment: PAYMENT, remarks: '' });
  const onSubmit = run(form, async (key, v) => {
    const r = await api.post<{ principal: string; interest: string; penal: string; charges: string; advance: string; closed: boolean }>(
      `/loans/accounts/${a.id}/repayments`, v, key);
    return r.closed ? t('loans:repaidClosed') : t('loans:repaidDone', {
      principal: fmt.money(r.principal), interest: fmt.money(r.interest), other: fmt.money(addMoney(r.penal, r.charges)), advance: fmt.money(r.advance),
    });
  });
  return (
    <form onSubmit={onSubmit} className="space-y-3" noValidate>
      {error && <Alert tone="error">{error}</Alert>}
      {pos && <Alert>{t('loans:repayNote', {
        dues: fmt.money(pos.duesNow), next: pos.nextDueDate ? fmt.date(pos.nextDueDate) : '—', nextAmount: fmt.money(pos.nextDueAmount),
        order: a.terms.allocationOrder.map((c) => t(`loans:components.${c}`)).join(' → '),
      })}</Alert>}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label={t('terms:amount')} required error={fieldError(form, 'amount')}><Input inputMode="decimal" autoFocus {...form.register('amount')} /></Field>
        <Field label={t('loans:valueDate')} required error={fieldError(form, 'valueDate')}><Input type="date" {...form.register('valueDate')} /></Field>
      </div>
      {a.terms.allowAdvance && <p className="text-xs text-slate-600">{t('loans:advanceNote')}</p>}
      <PaymentFields form={form} prefix="payment" branchId={a.branchId} />
      <Field label={t('common:remarks')}><Textarea {...form.register('remarks')} /></Field>
      <FormButtons form={form} onDone={onDone} label={t('loans:collect')} />
    </form>
  );
}

/** Two money strings added exactly (paise as BigInt); display only. */
function addMoney(x: string, y: string) {
  const paise = (v: string) => {
    const neg = v.startsWith('-');
    const [i, f = ''] = v.replace('-', '').split('.');
    const n = BigInt(i) * 100n + BigInt((f + '00').slice(0, 2));
    return neg ? -n : n;
  };
  const s = paise(x) + paise(y);
  const abs = s < 0n ? -s : s;
  return `${s < 0n ? '-' : ''}${abs / 100n}.${String(abs % 100n).padStart(2, '0')}`;
}

function PartPaymentForm({ a, onDone }: { a: Account; onDone: () => void }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const { run, error } = useSubmit(a, onDone);
  const modes = a.terms.partPaymentModes;
  const form = useZodForm(loanPartPaymentSchema, { amount: '', valueDate: today(), mode: modes[0] ?? 'REDUCE_TENURE', payment: PAYMENT, remarks: '' });
  const onSubmit = run(form, async (key, v) => {
    const r = await api.post<{ newInstallmentAmount: string; remainingInstallments: number; outstandingAfter: string }>(
      `/loans/accounts/${a.id}/part-payments`, v, key);
    return t('loans:partPaidDone', { installment: fmt.money(r.newInstallmentAmount), count: r.remainingInstallments, outstanding: fmt.money(r.outstandingAfter) });
  });
  return (
    <form onSubmit={onSubmit} className="space-y-3" noValidate>
      {error && <Alert tone="error">{error}</Alert>}
      <Alert>{t('loans:partPaymentNote', { dues: fmt.money(a.position?.duesNow ?? '0') })}</Alert>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Field label={t('terms:amount')} required error={fieldError(form, 'amount')}
          hint={a.terms.partPaymentMinAmount ? t('loans:minimum', { amount: fmt.money(a.terms.partPaymentMinAmount) }) : undefined}>
          <Input inputMode="decimal" autoFocus {...form.register('amount')} />
        </Field>
        <Field label={t('loans:valueDate')} required error={fieldError(form, 'valueDate')}><Input type="date" {...form.register('valueDate')} /></Field>
        <Field label={t('loans:partPaymentMode')} required error={fieldError(form, 'mode')}>
          <Select {...form.register('mode')}>{modes.map((m) => <option key={m} value={m}>{t(`loans:partPaymentModes.${m}`)}</option>)}</Select>
        </Field>
      </div>
      <PaymentFields form={form} prefix="payment" branchId={a.branchId} />
      <Field label={t('common:remarks')}><Textarea {...form.register('remarks')} /></Field>
      <FormButtons form={form} onDone={onDone} label={t('loans:collect')} />
    </form>
  );
}

function ForeclosureForm({ a, onDone }: { a: Account; onDone: () => void }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const errorText = useErrorText();
  const { run, error } = useSubmit(a, onDone);
  const form = useZodForm(loanForeclosureSchema, { foreclosureDate: today(), reason: '', payment: PAYMENT });
  const date = form.watch('foreclosureDate');
  const quote = useQuery({
    queryKey: ['loan-quote', a.id, date],
    enabled: /^\d{4}-\d{2}-\d{2}$/.test(date ?? ''),
    retry: false,
    queryFn: () => api.get<Quote>(`/loans/accounts/${a.id}/foreclosure-quote`, { date }),
  });
  const q = quote.data;
  const onSubmit = run(form, async (key, v) => {
    const r = await api.post<{ status: string }>(`/loans/accounts/${a.id}/foreclosure`, v, key);
    return approvalText(t, r.status);
  });
  const line = (label: string, v: string, minus = false): [ReactNode, ReactNode] => [label, minus ? `− ${fmt.money(v)}` : fmt.money(v)];
  return (
    <form onSubmit={onSubmit} className="space-y-3" noValidate>
      {error && <Alert tone="error">{error}</Alert>}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label={t('loans:foreclosureDate')} required error={fieldError(form, 'foreclosureDate')}><Input type="date" {...form.register('foreclosureDate')} /></Field>
      </div>
      {quote.error && <Alert tone="error">{errorText(quote.error)}</Alert>}
      {q && (
        <Card title={t('loans:foreclosureQuote')}>
          <DescList items={[
            line(t('loans:outstandingPrincipal'), q.outstandingPrincipal),
            line(t('loans:interestDue'), q.dueInterest),
            line(t('loans:accruedInterest'), q.accruedInterest),
            ...(nonZero(q.penalDue) ? [line(t('loans:penalDue'), q.penalDue)] : []),
            ...(nonZero(q.chargesDue) ? [line(t('loans:chargesDue'), q.chargesDue)] : []),
            ...(nonZero(q.foreclosureCharge) ? [line(t('loans:foreclosureCharge'), q.foreclosureCharge)] : []),
            ...(nonZero(q.taxOnCharge) ? [line(t('loans:taxOnCharge'), q.taxOnCharge)] : []),
            ...(nonZero(q.advanceAdjusted) ? [line(t('loans:advanceAdjusted'), q.advanceAdjusted, true)] : []),
            [<b key="k">{t('loans:totalPayable')}</b>, <b key="v">{fmt.money(q.totalPayable)}</b>],
          ]} />
        </Card>
      )}
      <Field label={t('common:reason')} required error={fieldError(form, 'reason')}><Textarea {...form.register('reason')} /></Field>
      <PaymentFields form={form} prefix="payment" branchId={a.branchId} />
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onDone}>{t('common:cancel')}</Button>
        <Button type="submit" variant="danger" disabled={!q} loading={form.formState.isSubmitting}>{t('loans:foreclose')}</Button>
      </div>
    </form>
  );
}

function ChargeForm({ a, onDone }: { a: Account; onDone: () => void }) {
  const { t } = useTranslation();
  const { run, error } = useSubmit(a, onDone);
  const form = useZodForm(loanChargeSchema, { chargeType: 'CHEQUE_BOUNCE', amount: '', chargeDate: today(), remarks: '' });
  const onSubmit = run(form, async (key, v) => {
    await api.post(`/loans/accounts/${a.id}/charges`, v, key);
    return t('loans:chargeLevied');
  });
  return (
    <form onSubmit={onSubmit} className="space-y-3" noValidate>
      {error && <Alert tone="error">{error}</Alert>}
      <Alert>{t('loans:chargeNote')}</Alert>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Field label={t('loans:chargeType')} required error={fieldError(form, 'chargeType')}>
          <Select {...form.register('chargeType')}>{LOAN_CHARGE_TYPES.map((c) => <option key={c} value={c}>{t(`loans:chargeTypes.${c}`)}</option>)}</Select>
        </Field>
        <Field label={t('terms:amount')} required error={fieldError(form, 'amount')}><Input inputMode="decimal" {...form.register('amount')} /></Field>
        <Field label={t('loans:chargeDate')} required error={fieldError(form, 'chargeDate')}><Input type="date" {...form.register('chargeDate')} /></Field>
      </div>
      <Field label={t('common:remarks')}><Textarea {...form.register('remarks')} /></Field>
      <FormButtons form={form} onDone={onDone} label={t('loans:levyCharge')} />
    </form>
  );
}

// ── Sections ────────────────────────────────────────────────────────────────
function useCheckDetail() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const range = (min: unknown, max: unknown, f: (v: string) => string = (v) => v) =>
    max === null || max === undefined ? `${f(String(min))}+` : `${f(String(min))} – ${f(String(max))}`;
  return (c: Check): string => {
    const p = c.params ?? {};
    switch (c.code) {
      case 'PRODUCT_ENABLED': return t(`loans:categories.${String(p.category)}`);
      case 'MEMBER_ACTIVE': return t(`members:statuses.${String(p.status)}`);
      case 'AGE': return t('loans:checkDetail.AGE', { age: p.age, range: range(p.min, p.max) });
      case 'MEMBERSHIP_PERIOD': return t('loans:checkDetail.MEMBERSHIP_PERIOD', { days: fmt.num(p.days as number), min: fmt.num(p.min as number) });
      case 'ACTIVE_LOANS': return t('loans:checkDetail.ACTIVE_LOANS', { count: p.count, max: p.max });
      case 'AMOUNT_RANGE': return t('loans:checkDetail.AMOUNT_RANGE', { amount: fmt.money(String(p.amount)), range: range(p.min, p.max, fmt.money) });
      case 'TENURE_RANGE': return t('loans:checkDetail.TENURE_RANGE', { installments: p.installments, range: range(p.min, p.max) });
      case 'RATE_RANGE': return t('loans:checkDetail.RATE_RANGE', { rate: fmt.num(String(p.rate), 2), range: range(p.min, p.max, (v) => fmt.num(v, 2)) });
      case 'SHARE_MULTIPLE': return t('loans:checkDetail.SHARE_MULTIPLE', { limit: fmt.money(String(p.limit)), shareCapital: fmt.money(String(p.shareCapital)), multiple: p.multiple });
      case 'REPAYMENT_CAPACITY':
        return p.reason === 'NOT_ASSESSED' ? t('loans:checkDetail.NOT_ASSESSED')
          : t('loans:checkDetail.REPAYMENT_CAPACITY', { ratio: p.ratioPercent ?? '—', max: p.max, monthly: fmt.money(String(p.monthlyRepayment)) });
      case 'GUARANTORS': return t('loans:checkDetail.GUARANTORS', { count: p.count, range: range(p.min, p.max) });
      case 'SECURITY': return t('loans:checkDetail.SECURITY', { value: fmt.money(String(p.value)), limit: fmt.money(String(p.limit)), ltv: p.maxLtvPercent });
      case 'DOCUMENTS': {
        const missing = (p.missing as string[] | undefined) ?? [];
        return missing.length ? t('loans:checkDetail.DOCUMENTS', { list: missing.map((d) => t(`loans:documentTypes.${d}`)).join(', ') }) : t('loans:checkDetail.DOCUMENTS_OK');
      }
      default: return '';
    }
  };
}

function EligibilityCard({ e }: { e: NonNullable<Account['eligibility']> }) {
  const { t } = useTranslation();
  const detail = useCheckDetail();
  return (
    <Card title={t('loans:eligibility')} actions={<Badge tone={e.eligible ? 'green' : 'red'}>{e.eligible ? t('loans:eligible') : t('loans:notEligible')}</Badge>}>
      <ul className="grid gap-1 text-sm sm:grid-cols-2">
        {e.checks.map((c) => (
          <li key={c.code} className="flex items-start gap-2">
            <span className={c.passed ? 'text-green-700' : 'text-red-700'} aria-hidden>{c.passed ? '✓' : '✗'}</span>
            <span><span className="font-medium">{t(`loans:checks.${c.code}`)}</span>{detail(c) && <span className="text-slate-600"> · {detail(c)}</span>}</span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function DocumentsCard({ a, editable }: { a: Account; editable: boolean }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const can = useAuth((s) => s.can);
  const me = useAuth((s) => s.me);
  const notifyError = useNotifyError();
  const success = useSuccess();
  const invalidate = useInvalidate(a.id);
  const [type, setType] = useState<string>(a.terms.requiredDocuments.find((d) => !a.documents.some((x) => x.documentType === d && x.status !== 'REJECTED')) ?? 'APPLICATION_FORM');
  const [preview, setPreview] = useState<string | null>(null);
  const add = useMutation({
    mutationFn: (fileId: string) => api.post(`/loans/accounts/${a.id}/documents`, { documentType: type, fileId }),
    onSuccess: async () => { success(t('loans:documentAdded')); await invalidate(); },
    onError: notifyError,
  });
  const verify = useMutation({
    mutationFn: (x: { docId: string; status: 'VERIFIED' | 'REJECTED' }) => api.put(`/loans/accounts/${a.id}/documents/${x.docId}/verify`, { status: x.status }),
    onSuccess: async () => { success(t('common:savedSuccessfully')); await invalidate(); },
    onError: notifyError,
  });
  const required = a.terms.requiredDocuments;
  return (
    <Card title={t('loans:documents')} actions={editable && can('loans.apply') && (
      <div className="flex flex-wrap items-center gap-2">
        <Select aria-label={t('loans:documentType')} className="w-auto py-1.5" value={type} onChange={(e) => setType(e.target.value)}>
          {LOAN_DOCUMENT_TYPES.map((d) => <option key={d} value={d}>{t(`loans:documentTypes.${d}`)}</option>)}
        </Select>
        <FileButton label={t('loans:uploadDocument')} accept="application/pdf,image/*" purpose="loan-document" onError={notifyError} onUploaded={(f) => add.mutate(f.id)} />
      </div>
    )}>
      {required.length > 0 && (
        <p className="mb-2 text-xs text-slate-600">{t('loans:requiredDocuments', { list: required.map((d) => t(`loans:documentTypes.${d}`)).join(', ') })}</p>
      )}
      <DataTable<Doc> rows={a.documents} rowKey={(d) => d.id} empty={t('loans:noDocuments')} columns={[
        { key: 't', header: t('loans:documentType'), render: (d) => t(`loans:documentTypes.${d.documentType}`) },
        { key: 'u', header: t('loans:uploadedAt'), render: (d) => fmt.dateTime(d.uploadedAt) },
        { key: 's', header: t('common:status'), render: (d) => <Badge tone={d.status === 'VERIFIED' ? 'green' : d.status === 'REJECTED' ? 'red' : 'amber'}>{t(`loans:documentStatuses.${d.status}`)}</Badge> },
        {
          key: 'x', header: '', render: (d) => (
            <div className="flex flex-wrap gap-1">
              <Button variant="ghost" onClick={async () => { try { setPreview(await api.blobUrl(`/files/${d.fileId}`)); } catch (e) { notifyError(e); } }}>{t('common:view')}</Button>
              {can('loans.documents.verify') && d.status === 'PENDING' && d.uploadedBy !== me?.user.id && <>
                <Button variant="ghost" onClick={() => verify.mutate({ docId: d.id, status: 'VERIFIED' })}>{t('loans:verify')}</Button>
                <Button variant="ghost" onClick={() => verify.mutate({ docId: d.id, status: 'REJECTED' })}>{t('loans:rejectDocument')}</Button>
              </>}
            </div>
          ),
        },
      ]} />
      <Modal open={!!preview} title={t('common:view')} wide onClose={() => { if (preview) URL.revokeObjectURL(preview); setPreview(null); }}>
        {preview && <iframe title="document" src={preview} className="h-[70vh] w-full" />}
      </Modal>
    </Card>
  );
}

function Stat({ label, value, sub }: { label: string; value: ReactNode; sub?: ReactNode }) {
  return (
    <Card>
      <div className="text-xs uppercase text-slate-500">{label}</div>
      <div className="text-2xl font-bold">{value}</div>
      {sub && <div className="text-xs text-slate-500">{sub}</div>}
    </Card>
  );
}

export function LoanDetailPage() {
  const { id = '' } = useParams<{ id: string }>();
  const { t } = useTranslation();
  const fmt = useFmt();
  const can = useAuth((s) => s.can);
  const notifyError = useNotifyError();
  const success = useSuccess();
  const invalidate = useInvalidate(id);
  const [modal, setModal] = useState<ModalKind>(null);
  const [pdfLang, setPdfLang] = useState('');
  const [pdf, setPdf] = useState<string | null>(null);
  const q = useQuery({ queryKey: ['loan-account', id], queryFn: () => api.get<Account>(`/loans/accounts/${id}`) });
  const txns = useQuery({ queryKey: ['loan-txns', id], enabled: !!q.data?.disbursementDate, queryFn: () => api.get<Txn[]>(`/loans/accounts/${id}/transactions`) });
  const removeLink = useMutation({
    mutationFn: (path: string) => api.del(`/loans/accounts/${id}/${path}`),
    onSuccess: async () => { success(t('common:savedSuccessfully')); await invalidate(); },
    onError: notifyError,
  });

  if (q.isLoading || !q.data) return <Spinner />;
  const a = q.data;
  const tm = a.terms;
  const pos = a.position;
  const applied = a.status === 'APPLIED';
  const sanctioned = a.status === 'SANCTIONED';
  const active = a.status === 'ACTIVE';
  const pending = a.pendingApprovals.length > 0;
  const openPdf = async (doc: string) => {
    try {
      setPdf(await api.blobUrl(`/loans/accounts/${a.id}/pdf/${doc}`, { lang: pdfLang || undefined }));
    } catch (e) {
      notifyError(e);
    }
  };
  const titles: Record<Exclude<ModalKind, null>, string> = {
    assess: t('loans:assess'), recommend: t('loans:recommend'), cancel: t('loans:cancelApplication'), agreement: t('loans:recordAgreement'),
    disburse: t('loans:requestDisbursement'), repay: t('loans:repay'), part: t('loans:partPayment'), foreclose: t('loans:foreclose'),
    charge: t('loans:levyCharge'), guarantor: t('loans:addGuarantor'), security: t('loans:addSecurity'),
  };
  const btn = (kind: Exclude<ModalKind, null>, show: boolean, variant: 'primary' | 'secondary' | 'danger' = 'secondary', disabled = false) =>
    show && <Button key={kind} variant={variant} disabled={disabled} onClick={() => setModal(kind)}>{titles[kind]}</Button>;
  const rowsByNo = new Map(pos?.installments.map((r) => [r.installmentNo, r]) ?? []);
  const docs: [string, boolean][] = [['sanction-letter', !!a.sanctionDate], ['agreement', !!a.agreementDate], ['closure-certificate', a.status === 'CLOSED']];
  const amount = a.loanAmount ?? a.requestedAmount;

  return (
    <div className="space-y-4">
      <PageHeader
        title={<span>{t('loans:loan')} <span className="font-mono text-slate-600">{a.accountNo ?? a.applicationNo}</span></span>}
        subtitle={
          <span className="flex flex-wrap items-center gap-2">
            <LoanStatusBadge status={a.status} />
            {active && <DpdBadge dpd={pos?.dpd ?? a.dpd} assetClass={a.assetClass} />}
            <Link className="text-brand-600 underline" to={`/members/${a.member.id}`}>{a.member.memberNo} · {fmt.local(a.member.fullName, a.member.fullNameGu)}</Link>
            {a.accountNo && <span className="text-xs text-slate-500">{t('loans:applicationNoValue', { no: a.applicationNo })}</span>}
          </span>
        }
        actions={<>
          {btn('assess', applied && can('loans.assess'))}
          {btn('recommend', applied && can('loans.assess') && !pending, 'primary', !a.riskGrade || !a.eligibility?.eligible)}
          {btn('agreement', sanctioned && can('loans.apply'))}
          {btn('disburse', sanctioned && can('loans.disburse') && !pending, 'primary', !a.agreementDate)}
          {btn('cancel', (applied || sanctioned) && can('loans.apply') && !pending, 'danger')}
          {btn('repay', active && can('loans.repay'), 'primary')}
          {btn('part', active && can('loans.repay') && tm.partPaymentAllowed)}
          {btn('charge', active && can('loans.charges.manage'))}
          {btn('foreclose', active && can('loans.foreclose') && tm.foreclosureAllowed && !pending, 'danger')}
        </>}
      />
      {a.pendingApprovals.map((p) => (
        <Alert key={p.id} tone="warning"><Link className="underline" to={`/approvals/${p.id}`}>{t('members:pendingApproval', { action: t(`approvals:actionCodes.${p.actionCode}`) })}</Link></Alert>
      ))}
      {applied && !a.riskGrade && <Alert>{t('loans:nextAssess')}</Alert>}
      {applied && a.riskGrade && !a.eligibility?.eligible && <Alert tone="warning">{t('loans:nextEligibility')}</Alert>}
      {sanctioned && !a.agreementDate && <Alert>{t('loans:nextAgreement')}</Alert>}
      {a.status === 'CLOSED' && a.closedDate && a.closureType && <Alert tone="success">{t('loans:closedOn', { date: fmt.date(a.closedDate), type: t(`loans:closureTypes.${a.closureType}`) })}</Alert>}
      {(a.status === 'REJECTED' || a.status === 'CANCELLED') && a.statusReason && <Alert tone="warning">{a.statusReason}</Alert>}

      {active && pos && (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Stat label={t('loans:outstandingPrincipal')} value={fmt.money(a.principalOutstanding)} sub={`${t('loans:loanAmount')}: ${fmt.money(amount)}`} />
          <Stat label={t('loans:duesNow')} value={fmt.money(pos.duesNow)}
            sub={[nonZero(pos.penalDue) && `${t('loans:penalDue')} ${fmt.money(pos.penalDue)}`, nonZero(pos.chargesDue) && `${t('loans:chargesDue')} ${fmt.money(pos.chargesDue)}`].filter(Boolean).join(' · ') || null} />
          <Stat label={t('loans:nextDue')} value={pos.nextDueDate ? fmt.date(pos.nextDueDate) : '—'} sub={pos.nextDueAmount ? fmt.money(pos.nextDueAmount) : null} />
          <Stat label={t('loans:totalOutstanding')} value={fmt.money(pos.totalOutstanding)}
            sub={nonZero(pos.advanceBalance) ? `${t('loans:advanceHeld')} ${fmt.money(pos.advanceBalance)}` : t('loans:positionAsOf', { date: fmt.date(pos.asOf) })} />
        </div>
      )}

      {a.eligibility && a.status !== 'ACTIVE' && <EligibilityCard e={a.eligibility} />}

      <Card title={t('loans:loanDetails')} actions={docs.some(([, ok]) => ok) && (
        <div className="flex flex-wrap items-center gap-1">
          <Select aria-label={t('members:pdfLanguage')} className="w-auto py-1.5" value={pdfLang} onChange={(e) => setPdfLang(e.target.value)}>
            <option value="">{t('members:pdfLanguage')}</option>
            {(['en', 'gu', 'en+gu'] as const).map((l) => <option key={l} value={l}>{t(`settings:docLang.${l}`)}</option>)}
          </Select>
          {docs.filter(([, ok]) => ok).map(([d]) => <Button key={d} variant="secondary" onClick={() => void openPdf(d)}>{t(`loans:pdf.${d}`)}</Button>)}
        </div>
      )}>
        <DescList items={[
          [t('loans:product'), `${a.product.code} · ${fmt.local(a.product.name, a.product.nameGu)} (${t(`loans:categories.${a.category}`)})`],
          [t('nav:branch'), a.branch ? fmt.local(a.branch.name, a.branch.nameGu) : null],
          [t('loans:applicationDate'), fmt.date(a.applicationDate)],
          [t('loans:requested'), t('loans:requestedValue', { amount: fmt.money(a.requestedAmount), count: a.requestedInstallments })],
          [t('loans:purpose'), a.purpose],
          [t('loans:sanctionTerms'), a.loanAmount
            ? t('loans:termsValue', { amount: fmt.money(a.loanAmount), rate: fmt.num(a.interestRate, 2), count: a.installmentCount ?? 0, frequency: t(`loans:frequencies.${tm.repaymentFrequency}`) })
            : null],
          [t('loans:method'), t(`loans:methods.${tm.method}`)],
          ...(a.riskGrade ? [
            [t('loans:monthlyIncome'), fmt.money(a.monthlyIncome)] as [string, string],
            [t('loans:riskGrade'), t(`loans:riskGrades.${a.riskGrade}`)] as [string, string],
            [t('loans:assessmentRemarks'), a.assessmentRemarks] as [string, string | null],
          ] : []),
          ...(a.sanctionDate ? [[t('loans:sanctionDate'), fmt.date(a.sanctionDate)] as [string, string]] : []),
          ...(a.agreementDate ? [[t('loans:agreementDate'), `${fmt.date(a.agreementDate)}${a.agreementNo ? ` · ${a.agreementNo}` : ''}`] as [string, string]] : []),
          ...(a.disbursementDate ? [
            [t('loans:disbursementDate'), fmt.date(a.disbursementDate)] as [string, string],
            [t('loans:installmentAmount'), fmt.money(a.installmentAmount)] as [string, string],
            [t('loans:maturityDate'), fmt.date(a.maturityDate)] as [string, string],
            [t('loans:processingFee'), `${fmt.money(a.processingFee)}${nonZero(a.feeTax) ? ` + ${fmt.money(a.feeTax)} ${t('loans:tax')}` : ''}`] as [string, string],
            [t('loans:netDisbursed'), fmt.money(a.netDisbursed)] as [string, string],
            [t('loans:received'), t('loans:receivedValue', { interest: fmt.money(a.interestReceived), penal: fmt.money(a.penalReceived), charges: fmt.money(a.chargesReceived) })] as [string, string],
          ] : []),
          [t('common:remarks'), a.remarks],
        ]} />
        <p className="mt-3 text-xs text-slate-500">{t('loans:termsSnapshot')}</p>
      </Card>

      {(tm.maxGuarantors > 0 || a.guarantors.length > 0) && (
        <Card title={t('loans:guarantors')} actions={applied && can('loans.apply') && <Button variant="secondary" onClick={() => setModal('guarantor')}>{t('loans:addGuarantor')}</Button>}>
          <p className="mb-2 text-xs text-slate-600">{t('loans:guarantorsRequired', { min: tm.minGuarantors, max: tm.maxGuarantors })}</p>
          <DataTable<Guarantor> rows={a.guarantors.filter((g) => g.status !== 'REMOVED')} rowKey={(g) => g.id} empty={t('loans:noGuarantors')} columns={[
            { key: 'm', header: t('loans:guarantor'), render: (g) => <Link className="text-brand-600 underline" to={`/members/${g.guarantor.id}`}>{g.guarantor.memberNo} · {fmt.local(g.guarantor.fullName, g.guarantor.fullNameGu)}</Link> },
            { key: 'c', header: t('loans:consentDate'), render: (g) => fmt.date(g.consentDate) },
            { key: 's', header: t('common:status'), render: (g) => <Badge tone={g.status === 'ACTIVE' ? 'green' : 'slate'}>{t(`loans:linkStatuses.${g.status}`)}</Badge> },
            { key: 'x', header: '', render: (g) => applied && can('loans.apply') && g.status === 'ACTIVE' && (
              <Button variant="ghost" loading={removeLink.isPending && removeLink.variables === `guarantors/${g.id}`} onClick={() => removeLink.mutate(`guarantors/${g.id}`)}>{t('common:remove')}</Button>
            ) },
          ]} />
        </Card>
      )}

      {a.category !== 'PERSONAL' && (
        <Card title={t('loans:securities')} actions={applied && can('loans.apply') && <Button variant="secondary" onClick={() => setModal('security')}>{t('loans:addSecurity')}</Button>}>
          {tm.maxLoanToValuePercent && <p className="mb-2 text-xs text-slate-600">{t('loans:ltvNote', { ltv: fmt.num(tm.maxLoanToValuePercent, 2) })}</p>}
          <DataTable<Security> rows={a.collaterals.filter((s) => s.status !== 'REMOVED')} rowKey={(s) => s.id} empty={t('loans:noSecurities')} columns={[
            { key: 't', header: t('loans:securityType'), render: (s) => t(`loans:securityTypes.${s.securityType}`) },
            {
              key: 'd', header: t('common:description'), render: (s) => (
                <div>{s.description}
                  <div className="text-xs text-slate-500">{[s.referenceNo, s.netWeightGrams && t('loans:goldValue', { net: s.netWeightGrams, karat: s.purityKarat }), s.valuerName].filter(Boolean).join(' · ')}</div>
                </div>
              ),
            },
            { key: 'v', header: t('loans:securityValue'), align: 'right', render: (s) => fmt.money(s.value) },
            { key: 'vd', header: t('loans:valuationDate'), render: (s) => fmt.date(s.valuationDate) },
            { key: 's', header: t('common:status'), render: (s) => <Badge tone={s.status === 'ACTIVE' ? 'green' : 'slate'}>{t(`loans:linkStatuses.${s.status}`)}</Badge> },
            { key: 'x', header: '', render: (s) => applied && can('loans.apply') && s.status === 'ACTIVE' && (
              <Button variant="ghost" loading={removeLink.isPending && removeLink.variables === `securities/${s.id}`} onClick={() => removeLink.mutate(`securities/${s.id}`)}>{t('common:remove')}</Button>
            ) },
          ]} />
        </Card>
      )}

      <DocumentsCard a={a} editable={['APPLIED', 'RECOMMENDED', 'SANCTIONED'].includes(a.status)} />

      {a.installments.length > 0 && (
        <Card title={a.scheduleRevision > 1 ? t('loans:scheduleRevision', { revision: a.scheduleRevision }) : t('loans:schedule')}>
          <DataTable<Installment> rows={a.installments} rowKey={(r) => r.id} columns={[
            { key: 'n', header: '#', align: 'right', render: (r) => fmt.num(r.installmentNo) },
            { key: 'd', header: t('loans:dueDate'), render: (r) => fmt.date(r.dueDate) },
            { key: 'p', header: t('loans:principal'), align: 'right', render: (r) => fmt.money(r.principal) },
            { key: 'i', header: t('loans:interest'), align: 'right', render: (r) => fmt.money(r.interest) },
            { key: 'a', header: t('loans:installment'), align: 'right', render: (r) => fmt.money(r.amount) },
            { key: 'b', header: t('loans:balance'), align: 'right', render: (r) => fmt.money(r.closing) },
            {
              key: 's', header: t('common:status'), render: (r) => {
                const p = rowsByNo.get(r.installmentNo);
                if (!p) return r.settledDate ? <Badge tone="green">{t('loans:installmentStatuses.PAID')}</Badge> : null;
                const tone = p.status === 'PAID' ? 'green' : p.daysPastDue > 0 ? 'red' : p.status === 'PARTIALLY_PAID' ? 'amber' : 'slate';
                return (
                  <div>
                    <Badge tone={tone}>{t(`loans:installmentStatuses.${p.status}`)}</Badge>
                    {p.daysPastDue > 0 && <div className="text-xs text-red-700">{t('loans:dpdValue', { count: p.daysPastDue, days: fmt.num(p.daysPastDue) })}</div>}
                  </div>
                );
              },
            },
          ]} />
        </Card>
      )}

      {a.disbursementDate && (
        <Card title={t('loans:transactions')}>
          <DataTable<Txn> rows={txns.data} loading={txns.isLoading} rowKey={(r) => r.id} empty={t('loans:noTransactions')} columns={[
            { key: 'd', header: t('common:date'), render: (r) => fmt.date(r.valueDate) },
            { key: 'v', header: t('accounting:voucherNo'), render: (r) => <Link className="font-mono text-brand-600 underline" to={`/accounting/vouchers/${r.voucherId}`}>{r.voucherNo}</Link> },
            {
              key: 't', header: t('loans:txnType'), render: (r) => (
                <div>{t(`loans:txnTypes.${r.txnType}`)}
                  <div className="text-xs text-slate-500">
                    {[
                      nonZero(r.fee) && `${t('loans:processingFee')} ${fmt.money(r.fee)}`,
                      nonZero(r.foreclosureCharge) && `${t('loans:foreclosureCharge')} ${fmt.money(r.foreclosureCharge)}`,
                      nonZero(r.feeTax) && `${t('loans:tax')} ${fmt.money(r.feeTax)}`,
                      nonZero(r.prepaidPrincipal) && `${t('loans:prepaid')} ${fmt.money(r.prepaidPrincipal)}`,
                      r.paymentMode && t(`common:paymentModes.${r.paymentMode}`), r.paymentRef, r.remarks,
                    ].filter(Boolean).join(' · ')}
                  </div>
                </div>
              ),
            },
            { key: 'a', header: t('terms:amount'), align: 'right', render: (r) => (nonZero(r.amount) ? fmt.money(r.amount) : '') },
            { key: 'p', header: t('loans:principal'), align: 'right', render: (r) => (nonZero(r.principal) ? fmt.money(r.principal) : '') },
            { key: 'i', header: t('loans:interest'), align: 'right', render: (r) => (nonZero(r.interest) ? fmt.money(r.interest) : '') },
            { key: 'o', header: t('loans:penalCharges'), align: 'right', render: (r) => (nonZero(r.penal) || nonZero(r.charges) ? fmt.money(addMoney(r.penal, r.charges)) : '') },
            { key: 'ad', header: t('loans:advance'), align: 'right', render: (r) => (nonZero(r.advance) ? fmt.money(r.advance) : '') },
            { key: 'b', header: t('loans:principalAfter'), align: 'right', render: (r) => fmt.money(r.principalAfter) },
          ]} />
        </Card>
      )}

      {(a.charges.length > 0 || a.revisions.length > 1 || a.classifications.length > 0) && (
        <div className="grid gap-4 lg:grid-cols-3">
          {a.charges.length > 0 && (
            <Card title={t('loans:charges')}>
              <ul className="divide-y divide-slate-100 text-sm">
                {a.charges.map((c) => (
                  <li key={c.id} className="flex justify-between gap-2 py-1.5">
                    <span>{fmt.date(c.chargeDate)} · {t(`loans:chargeTypes.${c.chargeType}`)}{c.remarks ? ` · ${c.remarks}` : ''}</span>
                    <span className="num font-medium">{fmt.money(c.amount)}</span>
                  </li>
                ))}
              </ul>
            </Card>
          )}
          {a.revisions.length > 1 && (
            <Card title={t('loans:revisions')}>
              <ul className="divide-y divide-slate-100 text-sm">
                {a.revisions.filter((r) => r.revision > 1).map((r) => (
                  <li key={r.id} className="py-1.5">
                    {t('loans:revisionValue', {
                      revision: r.revision, date: fmt.date(r.effectiveDate), mode: r.mode ? t(`loans:partPaymentModes.${r.mode}`) : '',
                      before: fmt.money(r.outstandingBefore), after: fmt.money(r.outstandingAfter), installment: fmt.money(r.newInstallmentAmount), count: r.remainingInstallments,
                    })}
                  </li>
                ))}
              </ul>
            </Card>
          )}
          {a.classifications.length > 0 && (
            <Card title={t('loans:classificationHistory')}>
              <ul className="divide-y divide-slate-100 text-sm">
                {a.classifications.map((c) => (
                  <li key={c.id} className="py-1.5">{fmt.date(c.asOfDate)} · {c.fromClass ?? '—'} → <b>{c.toClass}</b> ({t('loans:dpdValue', { count: c.dpd, days: fmt.num(c.dpd) })})</li>
                ))}
              </ul>
            </Card>
          )}
        </div>
      )}

      <Modal open={modal !== null} wide title={modal ? titles[modal] : ''} onClose={() => setModal(null)}>
        {modal === 'assess' && <AssessForm a={a} onDone={() => setModal(null)} />}
        {modal === 'recommend' && <RecommendForm a={a} onDone={() => setModal(null)} />}
        {modal === 'cancel' && <CancelForm a={a} onDone={() => setModal(null)} />}
        {modal === 'agreement' && <AgreementForm a={a} onDone={() => setModal(null)} />}
        {modal === 'disburse' && <DisburseForm a={a} onDone={() => setModal(null)} />}
        {modal === 'repay' && <RepayForm a={a} onDone={() => setModal(null)} />}
        {modal === 'part' && <PartPaymentForm a={a} onDone={() => setModal(null)} />}
        {modal === 'foreclose' && <ForeclosureForm a={a} onDone={() => setModal(null)} />}
        {modal === 'charge' && <ChargeForm a={a} onDone={() => setModal(null)} />}
        {modal === 'guarantor' && <GuarantorForm a={a} onDone={() => setModal(null)} />}
        {modal === 'security' && <SecurityForm a={a} onDone={() => setModal(null)} />}
      </Modal>
      <Modal open={!!pdf} title={t('common:view')} wide onClose={() => { if (pdf) URL.revokeObjectURL(pdf); setPdf(null); }}>
        {pdf && <iframe title="pdf" src={pdf} className="h-[70vh] w-full" />}
      </Modal>
    </div>
  );
}
