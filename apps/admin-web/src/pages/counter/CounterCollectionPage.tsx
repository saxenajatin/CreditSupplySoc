import { useMemo, useRef, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { counterCollectionSchema } from '@cssl/shared-validation';
import { api, ApiError, newIdempotencyKey } from '../../lib/api';
import { useErrorText, useFmt } from '../../lib/hooks';
import { applyServerErrors, fieldError, useZodForm } from '../../lib/form';
import { addAmounts } from '../../lib/money';
import { Alert, Badge, Button, Card, DescList, Field, Input, PageHeader, Spinner, Textarea, statusTone, useSuccess } from '../../components/ui';
import { MemberPicker, today } from '../loans/shared';
import { PaymentFields } from '../members/shared';
import { ReceiptPdfPicker, type CounterAccount, type CounterAccounts } from './shared';

const AMOUNT = /^\d+(\.\d{1,2})?$/;
const keyOf = (a: { accountType: string; accountId: string }) => `${a.accountType}:${a.accountId}`;
/** Sum of amounts typed so far; incomplete or invalid entries count as zero (the schema reports them on submit). */
const safeSum = (values: string[]) => addAmounts(...values.map((v) => (AMOUNT.test(v.trim()) ? v.trim() : '0')));

interface Entry { amount: string; lateFee: string }
interface Posted { id: string; receiptNo: string; totalAmount: string; lineCount: number }

/**
 * Branch counter: staff pick a member, enter what is paid into each of the member's accounts and post it all as one
 * transaction with one receipt. No agent takes part; cash goes to branch cash and bank receipts to the bank account.
 */
export function CounterCollectionPage() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const qc = useQueryClient();
  const success = useSuccess();
  const errorText = useErrorText();
  const [params, setParams] = useSearchParams();
  const memberId = params.get('memberId') ?? '';
  const [key, setKey] = useState(newIdempotencyKey);
  const [entries, setEntries] = useState<Record<string, Entry>>({});
  const [error, setError] = useState<string | null>(null);
  const [posted, setPosted] = useState<Posted | null>(null);
  /** Account of each submitted line, so `lines.N.*` errors show on the right row. */
  const submitted = useRef<string[]>([]);
  const form = useZodForm(counterCollectionSchema, {
    memberId, valueDate: today(), payment: { paymentMode: 'CASH', bankAccountId: '', paymentRef: '' }, remarks: '', lines: [],
  });

  const data = useQuery({
    queryKey: ['counter-accounts', memberId],
    enabled: !!memberId,
    queryFn: () => api.get<CounterAccounts>(`/counter/members/${memberId}/accounts`),
  });
  const accounts = data.data?.accounts ?? [];

  const pickMember = (id: string) => {
    setParams(id ? { memberId: id } : {}, { replace: true });
    form.setValue('memberId', id);
    setEntries({});
    setError(null);
  };
  const setEntry = (k: string, patch: Partial<Entry>) => setEntries((e) => ({ ...e, [k]: { ...(e[k] ?? { amount: '', lateFee: '' }), ...patch } }));

  const lines = useMemo(
    () => accounts
      .filter((a) => a.canCollect && (entries[keyOf(a)]?.amount ?? '').trim() !== '')
      .map((a) => ({ accountType: a.accountType, accountId: a.accountId, amount: entries[keyOf(a)].amount.trim(), lateFee: a.accountType === 'RD' ? (entries[keyOf(a)].lateFee ?? '').trim() || '0' : '0' })),
    [accounts, entries],
  );
  const total = safeSum(lines.flatMap((l) => [l.amount, l.lateFee]));

  const lineError = (a: CounterAccount, field: 'amount' | 'lateFee' | 'accountId') => {
    const i = submitted.current.indexOf(keyOf(a));
    return i < 0 ? undefined : fieldError(form, `lines.${i}.${field}`);
  };

  const submit = form.handleSubmit(async (v) => {
    setError(null);
    try {
      const r = await api.post<Posted>('/counter/collections', v, key);
      success(t('counter:collected', { receiptNo: r.receiptNo }));
      setPosted(r);
      setKey(newIdempotencyKey());
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['counter-accounts'] }),
        qc.invalidateQueries({ queryKey: ['counter-receipts'] }),
        qc.invalidateQueries({ queryKey: ['member'] }),
      ]);
    } catch (e) {
      if (e instanceof ApiError && e.details?.length) applyServerErrors(form, e);
      setError(errorText(e));
    }
  });
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!lines.length) {
      setError(t('counter:enterAmount'));
      return;
    }
    submitted.current = lines.map(keyOf);
    form.setValue('lines', lines);
    void submit();
  };
  const reset = () => {
    setPosted(null);
    setEntries({});
    setError(null);
    submitted.current = [];
    form.reset({ memberId, valueDate: today(), payment: { paymentMode: 'CASH', bankAccountId: '', paymentRef: '' }, remarks: '', lines: [] });
  };

  if (posted) {
    return (
      <div>
        <PageHeader title={t('counter:title')} />
        <Card title={t('counter:receiptDetail', { receiptNo: posted.receiptNo })}>
          <Alert tone="success">{t('counter:collected', { receiptNo: posted.receiptNo })}</Alert>
          <div className="my-4">
            <DescList items={[
              [t('counter:receiptNo'), <span className="font-mono">{posted.receiptNo}</span>],
              [t('counter:member'), data.data ? `${data.data.member.memberNo} · ${fmt.local(data.data.member.fullName, data.data.member.fullNameGu)}` : '—'],
              [t('counter:lines'), t('counter:lineCount', { count: posted.lineCount })],
              [t('counter:totalReceived'), fmt.money(posted.totalAmount)],
            ]} />
          </div>
          <ReceiptPdfPicker receiptId={posted.id} />
          <div className="mt-4 flex flex-wrap gap-2">
            <Button variant="secondary" onClick={reset}>{t('counter:anotherCollection')}</Button>
            <Button variant="ghost" onClick={() => { reset(); pickMember(''); }}>{t('counter:newCollection')}</Button>
            <Link to="/counter/receipts"><Button variant="ghost">{t('counter:receiptsTitle')}</Button></Link>
          </div>
        </Card>
      </div>
    );
  }

  const m = data.data?.member;
  return (
    <div>
      <PageHeader title={t('counter:title')} subtitle={t('counter:subtitle')} />
      <form onSubmit={onSubmit} className="space-y-4" noValidate>
        <Card>
          <MemberPicker label={t('counter:member')} value={memberId} onChange={(id) => pickMember(id)} error={fieldError(form, 'memberId')} />
          {m && (
            <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
              <Link className="font-medium text-brand-700 hover:underline" to={`/members/${m.id}`}>{m.memberNo} · {fmt.local(m.fullName, m.fullNameGu)}</Link>
              <Badge tone={statusTone(m.status)}>{t(`members:statuses.${m.status}`)}</Badge>
            </div>
          )}
        </Card>

        {memberId && (
          <Card title={t('counter:accounts')}>
            {data.isLoading ? <Spinner /> : data.isError ? <Alert tone="error">{errorText(data.error)}</Alert> : !accounts.length ? <p className="text-sm text-slate-600">{t('counter:noAccounts')}</p> : (
              <div className="overflow-x-auto">
                <table className="min-w-full text-sm">
                  <thead>
                    <tr className="border-b text-left text-xs uppercase text-slate-500">
                      <th className="px-2 py-2">{t('counter:account')}</th>
                      <th className="px-2 py-2">{t('counter:due')}</th>
                      <th className="px-2 py-2">{t('counter:amount')}</th>
                      <th className="px-2 py-2">{t('counter:lateFee')}</th>
                      <th className="px-2 py-2 text-right">{t('counter:lineTotal')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {accounts.map((a) => {
                      const k = keyOf(a);
                      const e = entries[k] ?? { amount: '', lateFee: '' };
                      const fill = a.due && a.due.dueCount > 0 ? a.due.dueAmount : a.installmentAmount;
                      return (
                        <tr key={k} className="border-b align-top last:border-0">
                          <td className="px-2 py-2">
                            <div className="font-medium">{t(`agents:accountTypes.${a.accountType}`)} · <span className="font-mono">{a.accountNo ?? '—'}</span></div>
                            <div className="text-xs text-slate-500">{fmt.local(a.product, a.productGu)}{a.status !== 'ACTIVE' ? ` · ${t(`savings:statuses.${a.status}`, { defaultValue: a.status })}` : ''}</div>
                            {a.installmentAmount && <div className="text-xs text-slate-500">{t('counter:installment')}: {fmt.money(a.installmentAmount)}</div>}
                            {!a.canCollect && <div className="text-xs text-amber-700">{t('counter:notAllowed')}</div>}
                            {lineError(a, 'accountId')?.message && <div className="text-xs text-red-700">{t(lineError(a, 'accountId')!.message!)}</div>}
                          </td>
                          <td className="px-2 py-2">
                            {a.due && a.due.dueCount > 0 ? (
                              <div>
                                <div className="font-medium">{fmt.money(a.due.dueAmount)}</div>
                                <div className="text-xs text-slate-500">{t('counter:dueCount', { count: a.due.dueCount })}</div>
                              </div>
                            ) : a.due?.nextDueDate && a.due.nextDueAmount ? (
                              <div className="text-xs text-slate-500">{t('counter:nextDue', { amount: fmt.money(a.due.nextDueAmount), date: fmt.date(a.due.nextDueDate) })}</div>
                            ) : <span className="text-xs text-slate-400">{a.accountType === 'SAVINGS' ? '—' : t('counter:nothingDue')}</span>}
                            {a.canCollect && fill && (
                              <button type="button" className="mt-1 text-xs text-brand-700 hover:underline" onClick={() => setEntry(k, { amount: fill })}>
                                {a.due && a.due.dueCount > 0 ? t('counter:fillDue') : t('counter:fillInstallment')}
                              </button>
                            )}
                          </td>
                          <td className="px-2 py-2 w-40">
                            <Field label={<span className="sr-only">{t('counter:amount')}</span>} error={lineError(a, 'amount')}>
                              <Input inputMode="decimal" disabled={!a.canCollect} value={e.amount} aria-label={t('counter:amount')} onChange={(ev) => setEntry(k, { amount: ev.target.value })} />
                            </Field>
                          </td>
                          <td className="px-2 py-2 w-32">
                            {a.accountType === 'RD' ? (
                              <Field label={<span className="sr-only">{t('counter:lateFee')}</span>} error={lineError(a, 'lateFee')}>
                                <Input inputMode="decimal" disabled={!a.canCollect} value={e.lateFee} aria-label={t('counter:lateFee')} onChange={(ev) => setEntry(k, { lateFee: ev.target.value })} />
                              </Field>
                            ) : <span className="text-slate-400">—</span>}
                          </td>
                          <td className="px-2 py-2 text-right font-medium">{e.amount.trim() ? fmt.money(safeSum([e.amount, a.accountType === 'RD' ? e.lateFee : '0'])) : '—'}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                  <tfoot>
                    <tr className="border-t-2">
                      <td className="px-2 py-3 font-semibold" colSpan={4}>{t('counter:total')}</td>
                      <td className="px-2 py-3 text-right text-lg font-semibold">{fmt.money(total)}</td>
                    </tr>
                  </tfoot>
                </table>
                {fieldError(form, 'lines')?.message && <p className="mt-2 text-sm text-red-700">{t(fieldError(form, 'lines')!.message!)}</p>}
              </div>
            )}
          </Card>
        )}

        {memberId && accounts.length > 0 && (
          <Card>
            <div className="space-y-3">
              <PaymentFields form={form} prefix="payment" branchId={m?.branchId} />
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <Field label={t('counter:valueDate')} required error={fieldError(form, 'valueDate')}>
                  <Input type="date" max={data.data?.today} {...form.register('valueDate')} />
                </Field>
              </div>
              <Field label={t('counter:remarks')} error={fieldError(form, 'remarks')}><Textarea {...form.register('remarks')} /></Field>
              {error && <Alert tone="error">{error}</Alert>}
              <div className="flex items-center justify-end gap-3">
                <span className="text-sm text-slate-600">{t('counter:total')}: <strong>{fmt.money(total)}</strong></span>
                <Button type="submit" loading={form.formState.isSubmitting} disabled={!lines.length}>{t('counter:collect')}</Button>
              </div>
            </div>
          </Card>
        )}
      </form>
    </div>
  );
}
