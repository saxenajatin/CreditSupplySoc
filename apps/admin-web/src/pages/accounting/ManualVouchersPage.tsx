import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Plus, Trash2 } from 'lucide-react';
import { MANUAL_VOUCHER_TYPES, manualVoucherSchema, sumPaise, type ManualVoucherType } from '@cssl/shared-validation';
import { api, newIdempotencyKey } from '../../lib/api';
import { useFmt, useNotifyError, type Paged } from '../../lib/hooks';
import { useAuth } from '../../stores/auth';
import { useUi } from '../../stores/ui';
import { Alert, Badge, Button, Card, DataTable, DescList, Field, Input, PageHeader, Select, Spinner, statusTone, Textarea, useSuccess } from '../../components/ui';
import { useAccounts } from './AccountsPage';
import { BranchPicker, todayIso, useFinancialYears } from './booksShared';

interface ManualVoucherRow {
  id: string; requestNo: string; voucherType: ManualVoucherType; branchId: string; valueDate: string; narration: string; totalAmount: string;
  approvalStatus: string; transactionStatus: string; approvalId: string | null; voucherId: string | null; voucherNo: string | null; createdAt: string;
}
interface ManualVoucherDetail extends Omit<ManualVoucherRow, 'voucherNo'> {
  lines: { accountId: string; drCr: 'DR' | 'CR'; amount: string; memberId: string | null; narration: string | null; account: { code: string; name: string; nameGu: string | null } | null }[];
  voucher: { id: string; voucherNo: string } | null;
}

const statusLabelKey = (r: { approvalStatus: string; transactionStatus: string }) =>
  r.transactionStatus === 'REVERSED' ? 'REVERSED' : r.approvalStatus === 'APPROVED' ? 'POSTED' : r.approvalStatus;

export function ManualVouchersPage() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const navigate = useNavigate();
  const can = useAuth((s) => s.can);
  const branchId = useUi((s) => s.branchId);
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState('');
  const rows = useQuery({
    queryKey: ['manual-vouchers', page, status, branchId],
    queryFn: () => api.get<Paged<ManualVoucherRow>>('/accounting/manual-vouchers', { page, pageSize: 25, status, branchId }),
  });
  return (
    <div>
      <PageHeader title={t('accounting:manual.title')} subtitle={t('accounting:manual.subtitle')}
        actions={<>
          {can('accounting.openingBalances.manage') && <Button variant="secondary" onClick={() => navigate('/accounting/manual-vouchers/new?type=OPENING')}>{t('accounting:manual.openingBalances')}</Button>}
          {can('accounting.vouchers.create') && <Button onClick={() => navigate('/accounting/manual-vouchers/new')}>{t('accounting:manual.new')}</Button>}
        </>} />
      <div className="mb-3 flex flex-wrap gap-2">
        <Select className="w-auto" aria-label={t('common:status')} value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
          <option value="">{t('common:all')}</option>
          {['SUBMITTED', 'APPROVED', 'REJECTED'].map((s) => <option key={s} value={s}>{t(`accounting:manual.statuses.${s === 'APPROVED' ? 'POSTED' : s}`)}</option>)}
        </Select>
      </div>
      <DataTable<ManualVoucherRow>
        rows={rows.data?.data} loading={rows.isLoading} rowKey={(r) => r.id} page={page} pageSize={25} total={rows.data?.total} onPage={setPage}
        onRowClick={(r) => navigate(`/accounting/manual-vouchers/${r.id}`)}
        columns={[
          { key: 'n', header: t('accounting:manual.requestNo'), render: (r) => <span className="font-mono">{r.requestNo}</span> },
          { key: 't', header: t('accounting:voucherType'), render: (r) => t(`accounting:voucherTypes.${r.voucherType}`) },
          { key: 'd', header: t('accounting:valueDate'), render: (r) => fmt.date(r.valueDate) },
          { key: 'x', header: t('accounting:narration'), render: (r) => <span className="line-clamp-2">{r.narration}</span> },
          { key: 'a', header: t('accounting:total'), align: 'right', render: (r) => fmt.money(r.totalAmount) },
          { key: 's', header: t('common:status'), render: (r) => <Badge tone={statusTone(statusLabelKey(r))}>{t(`accounting:manual.statuses.${statusLabelKey(r)}`)}</Badge> },
          { key: 'v', header: t('accounting:voucherNo'), render: (r) => (r.voucherNo ? <span className="font-mono">{r.voucherNo}</span> : '—') },
        ]}
      />
    </div>
  );
}

interface LineState { key: string; accountId: string; drCr: 'DR' | 'CR'; amount: string; narration: string }
const newLine = (drCr: 'DR' | 'CR'): LineState => ({ key: crypto.randomUUID(), accountId: '', drCr, amount: '', narration: '' });
const isAmount = (v: string) => /^\d{1,16}(\.\d{1,2})?$/.test(v.trim());

export function ManualVoucherFormPage() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const notifyError = useNotifyError();
  const success = useSuccess();
  const can = useAuth((s) => s.can);
  const me = useAuth((s) => s.me);
  const topBranch = useUi((s) => s.branchId);
  const [params] = useSearchParams();
  const opening = params.get('type') === 'OPENING';
  const fys = useFinancialYears();
  const firstFyStart = useMemo(() => fys.data?.map((f) => f.startDate).sort()[0] ?? '', [fys.data]);
  const accounts = useAccounts(true);

  const [type, setType] = useState<ManualVoucherType>(opening ? 'OPENING' : 'JOURNAL');
  const [branchId, setBranchId] = useState<string | null>(topBranch ?? (me?.branches.length === 1 ? me.branches[0].id : null));
  const [valueDate, setValueDate] = useState(opening ? '' : todayIso());
  const [narration, setNarration] = useState('');
  const [lines, setLines] = useState<LineState[]>([newLine('DR'), newLine('CR')]);
  const [errors, setErrors] = useState<string[]>([]);
  // One key per voucher being entered: a double click or retry never creates a second request.
  const [idemKey, setIdemKey] = useState(newIdempotencyKey);
  const date = opening && !valueDate ? firstFyStart : valueDate;

  const usable = (accounts.data ?? []).filter((a) => a.status === 'ACTIVE' && a.isPostable && (opening || a.allowManualPosting)
    && (!opening || !['INCOME', 'EXPENSE'].includes(a.nature)));
  // Offer on each line only the accounts the voucher type allows there (the server applies the same rule):
  // journal = no cash or bank, contra = only cash or bank, receipt = cash or bank debited, payment = cash or bank credited.
  const fitsLine = (acc: { isCash: boolean; isBank: boolean }, side: 'DR' | 'CR') => {
    const cashLike = acc.isCash || acc.isBank;
    if (opening) return true;
    if (type === 'JOURNAL') return !cashLike;
    if (type === 'CONTRA') return cashLike;
    if (type === 'RECEIPT') return side === 'DR' ? cashLike : !cashLike;
    if (type === 'PAYMENT') return side === 'DR' ? !cashLike : cashLike;
    return true;
  };
  const dr = sumPaise(lines.filter((l) => l.drCr === 'DR' && isAmount(l.amount)).map((l) => l.amount.trim()));
  const cr = sumPaise(lines.filter((l) => l.drCr === 'CR' && isAmount(l.amount)).map((l) => l.amount.trim()));
  const paiseStr = (p: bigint) => `${p < 0n ? '-' : ''}${(p < 0n ? -p : p) / 100n}.${String((p < 0n ? -p : p) % 100n).padStart(2, '0')}`;
  const diff = dr - cr;

  const submit = useMutation({
    mutationFn: (body: unknown) => api.post<{ status: string; approvalId: string; manualVoucherId: string }>(opening ? '/accounting/opening-balances' : '/accounting/manual-vouchers', body, idemKey),
    onSuccess: async (r) => {
      success(r.status === 'PENDING' ? t('common:submittedForApproval') : t('common:executedImmediately'));
      setIdemKey(newIdempotencyKey());
      await qc.invalidateQueries({ queryKey: ['manual-vouchers'] });
      navigate(`/accounting/manual-vouchers/${r.manualVoucherId}`);
    },
    onError: notifyError,
  });

  const onSubmit = () => {
    const body = {
      voucherType: opening ? 'OPENING' : type, branchId, valueDate: date, narration,
      lines: lines.filter((l) => l.accountId || l.amount).map((l) => ({ accountId: l.accountId, drCr: l.drCr, amount: l.amount.trim(), narration: l.narration || null })),
    };
    const parsed = manualVoucherSchema.safeParse(body);
    if (!parsed.success) {
      setErrors([...new Set(parsed.error.issues.map((i) => (i.message.includes(':') ? t(i.message, { min: 2 }) : t('validation:invalid'))))]);
      return;
    }
    setErrors([]);
    submit.mutate(parsed.data);
  };

  const update = (key: string, patch: Partial<LineState>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  if (!can(opening ? 'accounting.openingBalances.manage' : 'accounting.vouchers.create')) return <Alert tone="warning">{t('errors:FORBIDDEN')}</Alert>;
  if (accounts.isLoading) return <Spinner />;

  return (
    <div className="space-y-5">
      <PageHeader title={opening ? t('accounting:manual.openingBalances') : t('accounting:manual.new')} subtitle={opening ? t('accounting:manual.openingHint', { date: fmt.date(firstFyStart) }) : t(`accounting:manual.typeHints.${type}`)} />
      <Card>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {!opening && (
            <Field label={t('accounting:voucherType')} required>
              <Select value={type} onChange={(e) => setType(e.target.value as ManualVoucherType)}>
                {MANUAL_VOUCHER_TYPES.filter((x) => x !== 'OPENING').map((x) => <option key={x} value={x}>{t(`accounting:voucherTypes.${x}`)}</option>)}
              </Select>
            </Field>
          )}
          <BranchPicker value={branchId} onChange={setBranchId} allowAll={false} />
          <Field label={t('accounting:valueDate')} required>
            <Input type="date" value={date} disabled={opening} onChange={(e) => setValueDate(e.target.value)} />
          </Field>
          <Field label={t('accounting:narration')} required className="sm:col-span-2 lg:col-span-4">
            <Textarea rows={2} value={narration} onChange={(e) => setNarration(e.target.value)} maxLength={500} />
          </Field>
        </div>
      </Card>

      <Card title={t('accounting:manual.lines')} actions={<div className="flex gap-2">
        <Button variant="secondary" onClick={() => setLines((ls) => [...ls, newLine('DR')])}><Plus className="h-4 w-4" />{t('accounting:debit')}</Button>
        <Button variant="secondary" onClick={() => setLines((ls) => [...ls, newLine('CR')])}><Plus className="h-4 w-4" />{t('accounting:credit')}</Button>
      </div>}>
        <div className="space-y-2">
          {lines.map((l, i) => (
            <div key={l.key} className="grid grid-cols-12 items-end gap-2 rounded border border-slate-100 p-2">
              <Field label={t('accounting:manual.side')} className="col-span-4 sm:col-span-2">
                <Select value={l.drCr} onChange={(e) => update(l.key, { drCr: e.target.value as 'DR' | 'CR' })}>
                  <option value="DR">{t('accounting:debit')}</option>
                  <option value="CR">{t('accounting:credit')}</option>
                </Select>
              </Field>
              <Field label={t('accounting:account')} className="col-span-8 sm:col-span-5">
                <Select value={l.accountId} onChange={(e) => update(l.key, { accountId: e.target.value })} placeholder={t('common:selectPlaceholder')}>
                  {usable.filter((a) => fitsLine(a, l.drCr) || a.id === l.accountId).map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.code} · {fmt.local(a.name, a.nameGu)}{a.isCash ? ` (${t('accounting:manual.cashTag')})` : a.isBank ? ` (${t('accounting:manual.bankTag')})` : ''}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label={t('terms:amount')} className="col-span-6 sm:col-span-2">
                <Input inputMode="decimal" value={l.amount} onChange={(e) => update(l.key, { amount: e.target.value })} aria-invalid={!!l.amount && !isAmount(l.amount)} />
              </Field>
              <Field label={t('accounting:manual.lineNarration')} className="col-span-5 sm:col-span-2">
                <Input value={l.narration} onChange={(e) => update(l.key, { narration: e.target.value })} maxLength={300} />
              </Field>
              <div className="col-span-1 flex justify-end pb-1">
                <Button variant="ghost" disabled={lines.length <= 2} onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))} aria-label={`${t('common:remove')} ${i + 1}`}><Trash2 className="h-4 w-4" /></Button>
              </div>
            </div>
          ))}
        </div>
        <div className="mt-3 flex flex-wrap justify-end gap-6 text-sm font-semibold">
          <span>{t('accounting:debit')}: {fmt.money(paiseStr(dr))}</span>
          <span>{t('accounting:credit')}: {fmt.money(paiseStr(cr))}</span>
          <span className={diff === 0n ? 'text-green-700' : 'text-red-700'}>{diff === 0n ? t('accounting:manual.balanced') : t('accounting:manual.difference', { amount: fmt.money(paiseStr(diff < 0n ? -diff : diff)) })}</span>
        </div>
      </Card>

      {errors.length > 0 && <Alert tone="error"><ul className="list-disc pl-5">{errors.map((e) => <li key={e}>{e}</li>)}</ul></Alert>}
      <Alert>{t('accounting:manual.makerCheckerNote')}</Alert>
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={() => navigate('/accounting/manual-vouchers')}>{t('common:cancel')}</Button>
        <Button loading={submit.isPending} disabled={!branchId || !date || diff !== 0n || dr === 0n} onClick={onSubmit}>{t('common:submit')}</Button>
      </div>
    </div>
  );
}

export function ManualVoucherDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { t } = useTranslation();
  const fmt = useFmt();
  const q = useQuery({ queryKey: ['manual-voucher', id], queryFn: () => api.get<ManualVoucherDetail>(`/accounting/manual-vouchers/${id}`) });
  if (q.isLoading || !q.data) return <Spinner />;
  const m = q.data;
  const st = statusLabelKey(m);
  return (
    <div className="space-y-5">
      <PageHeader title={`${t(`accounting:voucherTypes.${m.voucherType}`)} ${m.requestNo}`} subtitle={<Badge tone={statusTone(st)}>{t(`accounting:manual.statuses.${st}`)}</Badge>}
        actions={<>
          {m.approvalId && <Link to={`/approvals/${m.approvalId}`}><Button variant="secondary">{t('accounting:manual.approval')}</Button></Link>}
          {m.voucher && <Link to={`/accounting/vouchers/${m.voucher.id}`}><Button>{t('accounting:voucher')} {m.voucher.voucherNo}</Button></Link>}
        </>} />
      <Card>
        <DescList items={[
          [t('accounting:valueDate'), fmt.date(m.valueDate)],
          [t('accounting:total'), fmt.money(m.totalAmount)],
          [t('approvals:requestedAt'), fmt.dateTime(m.createdAt)],
          [t('accounting:narration'), m.narration],
        ]} />
      </Card>
      <DataTable rows={m.lines} rowKey={(l) => `${l.accountId}-${l.drCr}-${l.amount}-${l.narration ?? ''}`} columns={[
        { key: 'a', header: t('accounting:account'), render: (l) => (l.account ? `${l.account.code} · ${fmt.local(l.account.name, l.account.nameGu)}` : l.accountId) },
        { key: 'n', header: t('accounting:manual.lineNarration'), render: (l) => l.narration ?? '' },
        { key: 'd', header: t('accounting:debit'), align: 'right', render: (l) => (l.drCr === 'DR' ? fmt.money(l.amount) : '') },
        { key: 'c', header: t('accounting:credit'), align: 'right', render: (l) => (l.drCr === 'CR' ? fmt.money(l.amount) : '') },
      ]} />
    </div>
  );
}
