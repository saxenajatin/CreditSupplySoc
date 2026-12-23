import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { loanApplicationSchema, type LoanFeatures, type LoanTerms } from '@cssl/shared-validation';
import { api, newIdempotencyKey } from '../../lib/api';
import { useErrorText, useFmt, type Paged } from '../../lib/hooks';
import { applyServerErrors, fieldError, useZodForm } from '../../lib/form';
import { Alert, Badge, Button, DataTable, Field, Input, Select, Textarea, useSuccess } from '../../components/ui';

export type LoanCategory = 'PERSONAL' | 'SECURED' | 'GOLD';

export interface LoanProduct {
  id: string; code: string; name: string; nameGu: string | null; description: string | null; category: LoanCategory;
  status: 'ACTIVE' | 'INACTIVE'; terms: LoanTerms; accountCount: number;
}

export interface LoanMember { id: string; memberNo: string | null; fullName: string; fullNameGu: string | null; mobile?: string }

export interface LoanRow {
  id: string; applicationNo: string; accountNo: string | null; status: string; category: LoanCategory; applicationDate: string;
  requestedAmount: string; loanAmount: string | null; interestRate: string | null; installmentCount: number | null;
  disbursementDate: string | null; maturityDate: string | null; principalOutstanding: string; dpd: number; assetClass: string | null;
  branchId: string; closureType: string | null;
  member: LoanMember;
  product: { id: string; code: string; name: string; nameGu: string | null };
}

export interface PlanRow { installmentNo: number; dueDate: string; opening: string; principal: string; interest: string; amount: string; closing: string }
export interface LoanPlan {
  installmentAmount: string; totalInterest: string; totalPayable: string; processingFee: string; feeTax: string; netDisbursed: string;
  firstDueDate: string; maturityDate: string; rows: PlanRow[]; ratePercent?: string; amount?: string;
}

export const useLoanProducts = () => useQuery({ queryKey: ['loan-products'], queryFn: () => api.get<LoanProduct[]>('/loans/products') });
export const useLoanFeatures = () => useQuery({ queryKey: ['loan-features'], queryFn: () => api.get<LoanFeatures>('/loans/features') });

/** Secured and gold products need the society's feature flag (setting `loan.features`). */
export function useCategoryEnabled() {
  const features = useLoanFeatures();
  return (c: LoanCategory) =>
    c === 'PERSONAL' || (c === 'GOLD' ? !!features.data?.goldLoansEnabled : !!features.data?.collateralLoansEnabled);
}

export function LoanStatusBadge({ status }: { status: string }) {
  const { t } = useTranslation();
  const tone = status === 'ACTIVE' ? 'green'
    : status === 'APPLIED' || status === 'RECOMMENDED' || status === 'SANCTIONED' ? 'amber'
      : status === 'REJECTED' ? 'red' : status === 'CLOSED' ? 'blue' : 'slate';
  return <Badge tone={tone}>{t(`loans:statuses.${status}`)}</Badge>;
}

export interface AssetClass { code: string; label: string; labelGu: string | null; npa: boolean }
/** The society's asset classification buckets (setting `loan.classification`), for their labels. */
export const useAssetClasses = () =>
  useQuery({ queryKey: ['loan-asset-classes'], queryFn: () => api.get<AssetClass[]>('/loans/asset-classes'), staleTime: 5 * 60_000 });

/** Days past due with the asset-classification bucket, shown by its configured label. */
export function DpdBadge({ dpd, assetClass }: { dpd: number; assetClass: string | null }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const classes = useAssetClasses();
  const bucket = assetClass ? classes.data?.find((c) => c.code === assetClass) : undefined;
  // A code no longer in the setting still shows as recorded rather than disappearing.
  const label = bucket ? fmt.local(bucket.label, bucket.labelGu) : assetClass;
  if (!dpd && (!assetClass || assetClass === 'STANDARD')) return <Badge tone="green">{label ?? t('loans:current')}</Badge>;
  return <Badge tone={dpd > 90 ? 'red' : 'amber'}>{t('loans:dpdValue', { count: dpd, days: fmt.num(dpd) })}{label ? ` · ${label}` : ''}</Badge>;
}

export const isoDate = (v: unknown) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
export const today = () => new Date().toISOString().slice(0, 10);
export const nonZero = (v: string | null | undefined) => !!v && !/^0(\.0+)?$/.test(v);
const AMOUNT = /^\d+(\.\d{1,2})?$/;
const RATE = /^\d{1,3}(\.\d{1,4})?$/;

/** Product limits as one line: amount, installments and rate ranges. */
export function useProductHint() {
  const { t } = useTranslation();
  const fmt = useFmt();
  return (p: LoanProduct | undefined) => {
    if (!p) return undefined;
    const tm = p.terms;
    const amount = tm.maxAmount ? `${fmt.money(tm.minAmount)} – ${fmt.money(tm.maxAmount)}` : t('loans:fromAmount', { amount: fmt.money(tm.minAmount) });
    const rate = tm.minRatePercent === tm.maxRatePercent ? `${fmt.num(tm.minRatePercent, 2)}%` : `${fmt.num(tm.minRatePercent, 2)}% – ${fmt.num(tm.maxRatePercent, 2)}%`;
    return t('loans:productHint', {
      amount, rate, min: fmt.num(tm.minInstallments), max: fmt.num(tm.maxInstallments), frequency: t(`loans:frequencies.${tm.repaymentFrequency}`),
    });
  };
}

/** Repayment schedule, fee and net disbursement for the given terms (server-side engine; nothing is stored). */
export function usePlanPreview(input: {
  productId?: string; branchId?: string; amount?: unknown; installments?: unknown; ratePercent?: unknown; disbursementDate?: string; firstDueDate?: unknown;
}, enabled = true) {
  const amount = String(input.amount ?? '');
  const installments = String(input.installments ?? '');
  const rate = String(input.ratePercent ?? '');
  const first = String(input.firstDueDate ?? '');
  const ok = enabled && !!input.productId && !!input.branchId && AMOUNT.test(amount) && /^\d+$/.test(installments)
    && isoDate(input.disbursementDate) && (!rate || RATE.test(rate)) && (!first || isoDate(first));
  const body = ok
    ? {
        productId: input.productId, branchId: input.branchId, amount, installments: Number(installments), ratePercent: rate || null,
        disbursementDate: input.disbursementDate, firstDueDate: first || null,
      }
    : null;
  return useQuery({ queryKey: ['loan-preview', body], enabled: !!body, retry: false, queryFn: () => api.post<LoanPlan>('/loans/preview', body) });
}

export function ScheduleTable({ rows }: { rows: PlanRow[] }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  return (
    <DataTable<PlanRow> rows={rows} rowKey={(r) => String(r.installmentNo)} columns={[
      { key: 'n', header: '#', align: 'right', render: (r) => fmt.num(r.installmentNo) },
      { key: 'd', header: t('loans:dueDate'), render: (r) => fmt.date(r.dueDate) },
      { key: 'p', header: t('loans:principal'), align: 'right', render: (r) => fmt.money(r.principal) },
      { key: 'i', header: t('loans:interest'), align: 'right', render: (r) => fmt.money(r.interest) },
      { key: 'a', header: t('loans:installment'), align: 'right', render: (r) => fmt.money(r.amount) },
      { key: 'c', header: t('loans:balance'), align: 'right', render: (r) => fmt.money(r.closing) },
    ]} />
  );
}

export function PlanSummary({ plan }: { plan: LoanPlan }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const [open, setOpen] = useState(false);
  return (
    <div className="space-y-2 rounded-md border border-slate-200 bg-slate-50 p-3 text-sm">
      <div className="font-semibold">{t('loans:preview')}</div>
      <p>{t('loans:previewSummary', {
        count: plan.rows.length, installment: fmt.money(plan.installmentAmount), first: fmt.date(plan.firstDueDate), last: fmt.date(plan.maturityDate),
        interest: fmt.money(plan.totalInterest), total: fmt.money(plan.totalPayable),
      })}</p>
      <p className="text-xs text-slate-600">{t('loans:previewFee', {
        fee: fmt.money(plan.processingFee), tax: fmt.money(plan.feeTax), net: fmt.money(plan.netDisbursed),
      })}</p>
      <Button type="button" variant="ghost" className="px-0" onClick={() => setOpen((v) => !v)}>{open ? t('loans:hideSchedule') : t('loans:showSchedule')}</Button>
      {open && <ScheduleTable rows={plan.rows} />}
    </div>
  );
}

interface MemberOption { id: string; memberNo: string | null; fullName: string; fullNameGu: string | null; branchId: string }

/** Member picker: search box + select (active members only). */
export function MemberPicker({ value, onChange, error, label, hint, exclude }: {
  value: string; onChange: (id: string, m?: MemberOption) => void; error?: ReturnType<typeof fieldError>; label: string; hint?: string; exclude?: string[];
}) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const [search, setSearch] = useState('');
  const members = useQuery({
    queryKey: ['loan-member-search', search.trim().length >= 2 ? search.trim() : ''],
    queryFn: () => api.get<Paged<MemberOption>>('/members', { q: search.trim().length >= 2 ? search.trim() : undefined, status: 'ACTIVE', pageSize: 50 }),
  });
  const options = (members.data?.data ?? []).filter((m) => !exclude?.includes(m.id));
  return (
    <Field label={label} required error={error} hint={hint ?? t('loans:memberSearchHint')}>
      <div className="space-y-2">
        <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t('nav:globalSearch')} aria-label={t('nav:globalSearch')} />
        <Select value={value} onChange={(e) => onChange(e.target.value, options.find((m) => m.id === e.target.value))} placeholder={t('common:selectPlaceholder')}>
          {options.map((m) => <option key={m.id} value={m.id}>{m.memberNo} · {fmt.local(m.fullName, m.fullNameGu)}</option>)}
        </Select>
      </div>
    </Field>
  );
}

/** New loan application with a live repayment preview. With `memberId` the member is fixed (opened from the member page). */
export function ApplyLoanForm({ memberId, onDone }: { memberId?: string; onDone: (accountId?: string) => void }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const success = useSuccess();
  const errorText = useErrorText();
  const qc = useQueryClient();
  const products = useLoanProducts();
  const enabled = useCategoryEnabled();
  const productHint = useProductHint();
  const [key] = useState(newIdempotencyKey);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<MemberOption | undefined>();
  const form = useZodForm(loanApplicationSchema, {
    memberId: memberId ?? '', productId: '', applicationDate: today(), requestedAmount: '', requestedInstallments: '', purpose: '', remarks: '',
  });
  const fixed = useQuery({ queryKey: ['member', memberId], enabled: !!memberId, queryFn: () => api.get<MemberOption>(`/members/${memberId}`) });
  const member = fixed.data ?? picked;
  const v = form.watch();
  const product = products.data?.find((p) => p.id === v.productId);
  const preview = usePlanPreview({
    productId: product?.id, branchId: member?.branchId, amount: v.requestedAmount, installments: v.requestedInstallments, disbursementDate: today(),
  });
  const available = (products.data ?? []).filter((p) => p.status === 'ACTIVE' && enabled(p.category));

  const onSubmit = form.handleSubmit(async (values) => {
    setError(null);
    try {
      const r = await api.post<{ id: string }>('/loans/accounts', values, key);
      success(t('loans:applied'));
      await qc.invalidateQueries({ queryKey: ['loan-accounts'] });
      onDone(r.id);
    } catch (e) {
      if (!applyServerErrors(form, e)) setError(errorText(e));
    }
  });

  return (
    <form onSubmit={onSubmit} className="space-y-3" noValidate>
      {error && <Alert tone="error">{error}</Alert>}
      {memberId ? (
        <Field label={t('loans:borrower')}><div className="text-sm font-medium">{member ? `${member.memberNo ?? ''} · ${fmt.local(member.fullName, member.fullNameGu)}` : '…'}</div></Field>
      ) : (
        <MemberPicker label={t('loans:borrower')} value={v.memberId} error={fieldError(form, 'memberId')}
          onChange={(id, m) => { form.setValue('memberId', id, { shouldValidate: true }); setPicked(m); }} />
      )}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Field label={t('loans:product')} required error={fieldError(form, 'productId')} className="sm:col-span-2" hint={productHint(product)}>
          <Select {...form.register('productId')} placeholder={t('common:selectPlaceholder')}>
            {available.map((p) => <option key={p.id} value={p.id}>{p.code} · {fmt.local(p.name, p.nameGu)}</option>)}
          </Select>
        </Field>
        <Field label={t('loans:applicationDate')} required error={fieldError(form, 'applicationDate')}><Input type="date" {...form.register('applicationDate')} /></Field>
        <Field label={t('loans:requestedAmount')} required error={fieldError(form, 'requestedAmount')}><Input inputMode="decimal" {...form.register('requestedAmount')} /></Field>
        <Field label={t('loans:requestedInstallments')} required error={fieldError(form, 'requestedInstallments')}><Input inputMode="numeric" {...form.register('requestedInstallments')} /></Field>
      </div>
      <Field label={t('loans:purpose')} required error={fieldError(form, 'purpose')}><Textarea rows={2} {...form.register('purpose')} /></Field>
      {preview.error && <Alert tone="error">{errorText(preview.error)}</Alert>}
      {preview.data && <PlanSummary plan={preview.data} />}
      {product && <p className="text-xs text-slate-600">{t('loans:previewRateNote', { rate: fmt.num(product.terms.minRatePercent, 2) })}</p>}
      <Field label={t('common:remarks')}><Textarea {...form.register('remarks')} /></Field>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={() => onDone()}>{t('common:cancel')}</Button>
        <Button type="submit" loading={form.formState.isSubmitting}>{t('common:submit')}</Button>
      </div>
    </form>
  );
}
