import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { useFmt } from '../../lib/hooks';
import { useUi } from '../../stores/ui';
import { Alert, Button, Card, DataTable, Field, PageHeader, Select, Spinner, Tabs } from '../../components/ui';
import { useAccounts } from './AccountsPage';
import { useBankAccounts } from './BankAccountsPage';
import { BranchPicker, PeriodFields, useBalance, usePeriod } from './booksShared';

type Book = 'day' | 'cash' | 'bank' | 'ledger';

interface DayBook {
  data: { id: string; voucherNo: string; voucherType: string; valueDate: string; narration: string; totalAmount: string;
    lines: { id: string; drCr: 'DR' | 'CR'; amount: string; account: { code: string; name: string; nameGu: string | null } | null }[] }[];
  total: number; page: number; pageSize: number; totalAmount: string;
}
interface Ledger {
  account: { code: string; name: string; nameGu: string | null } | null;
  opening: string; debit: string; credit: string; closing: string; total: number; page: number; pageSize: number;
  data: { id: string; valueDate: string; voucherId: string; voucherNo: string; voucherType: string; narration: string; counterAccounts: { code: string; name: string; nameGu: string | null }[]; debit: string; credit: string; balance: string }[];
}

export function BooksPage() {
  const { t } = useTranslation();
  const [tab, setTab] = useState<Book>('day');
  const period = usePeriod();
  const topBranch = useUi((s) => s.branchId);
  const [branchId, setBranchId] = useState<string | null>(topBranch);
  const [accountId, setAccountId] = useState('');
  const [bankAccountId, setBankAccountId] = useState('');
  const fmt = useFmt();
  const accounts = useAccounts(false);
  const banks = useBankAccounts();
  return (
    <div>
      <PageHeader title={t('accounting:books.title')} actions={<Button variant="secondary" onClick={() => window.print()}>{t('common:print')}</Button>} />
      <Tabs<Book> value={tab} onChange={setTab} tabs={[
        { key: 'day', label: t('accounting:books.dayBook') },
        { key: 'cash', label: t('accounting:books.cashBook') },
        { key: 'bank', label: t('accounting:books.bankBook') },
        { key: 'ledger', label: t('accounting:books.generalLedger') },
      ]} />
      <div className="mb-4 flex flex-wrap items-end gap-3 no-print">
        <PeriodFields period={period} />
        {tab !== 'bank' && <BranchPicker value={branchId} onChange={setBranchId} />}
        {tab === 'bank' && (
          <Field label={t('accounting:bankAccounts')} className="w-auto">
            <Select className="w-auto" value={bankAccountId} onChange={(e) => setBankAccountId(e.target.value)} placeholder={t('common:selectPlaceholder')}>
              {banks.data?.map((b) => <option key={b.id} value={b.id}>{b.bankName} · {b.accountNo}</option>)}
            </Select>
          </Field>
        )}
        {tab === 'ledger' && (
          <Field label={t('accounting:account')} className="min-w-[16rem]">
            <Select value={accountId} onChange={(e) => setAccountId(e.target.value)} placeholder={t('common:selectPlaceholder')}>
              {accounts.data?.filter((a) => a.isPostable).map((a) => <option key={a.id} value={a.id}>{a.code} · {fmt.local(a.name, a.nameGu)}</option>)}
            </Select>
          </Field>
        )}
      </div>
      {!period.ready ? <Alert>{t('accounting:books.choosePeriod')}</Alert>
        : tab === 'day' ? <DayBookView from={period.from} to={period.to} branchId={branchId} />
          : tab === 'cash' ? <LedgerView query={{ book: 'CASH', from: period.from, to: period.to, branchId }} />
            : tab === 'bank' ? (bankAccountId ? <LedgerView query={{ book: 'BANK', bankAccountId, from: period.from, to: period.to }} /> : <Alert>{t('accounting:books.chooseBank')}</Alert>)
              : accountId ? <LedgerView query={{ book: 'ACCOUNT', accountId, from: period.from, to: period.to, branchId }} /> : <Alert>{t('accounting:books.chooseAccount')}</Alert>}
    </div>
  );
}

function DayBookView({ from, to, branchId }: { from: string; to: string; branchId: string | null }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const [page, setPage] = useState(1);
  const q = useQuery({ queryKey: ['day-book', from, to, branchId, page], queryFn: () => api.get<DayBook>('/accounting/books/day-book', { from, to, branchId, page, pageSize: 50 }) });
  if (q.isLoading || !q.data) return <Spinner />;
  type Row = { key: string; first: boolean; v: DayBook['data'][number]; l: DayBook['data'][number]['lines'][number] };
  const rows: Row[] = q.data.data.flatMap((v) => v.lines.map((l, i) => ({ key: l.id, first: i === 0, v, l })));
  return (
    <div className="space-y-3">
      <DataTable<Row> rows={rows} rowKey={(r) => r.key} page={page} pageSize={50} total={q.data.total} onPage={setPage}
        columns={[
          { key: 'd', header: t('accounting:valueDate'), render: (r) => (r.first ? fmt.date(r.v.valueDate) : '') },
          { key: 'n', header: t('accounting:voucherNo'), render: (r) => (r.first ? <Link className="font-mono text-brand-700 underline" to={`/accounting/vouchers/${r.v.id}`}>{r.v.voucherNo}</Link> : '') },
          { key: 't', header: t('accounting:voucherType'), render: (r) => (r.first ? t(`accounting:voucherTypes.${r.v.voucherType}`) : '') },
          { key: 'a', header: t('accounting:account'), render: (r) => (r.l.account ? `${r.l.account.code} · ${fmt.local(r.l.account.name, r.l.account.nameGu)}` : '') },
          { key: 'x', header: t('accounting:narration'), render: (r) => (r.first ? <span className="line-clamp-2">{r.v.narration}</span> : '') },
          { key: 'dr', header: t('accounting:debit'), align: 'right', render: (r) => (r.l.drCr === 'DR' ? fmt.money(r.l.amount) : '') },
          { key: 'cr', header: t('accounting:credit'), align: 'right', render: (r) => (r.l.drCr === 'CR' ? fmt.money(r.l.amount) : '') },
        ]} />
      <div className="text-right text-sm font-semibold">{t('accounting:books.periodTotal')}: {fmt.money(q.data.totalAmount)}</div>
    </div>
  );
}

function LedgerView({ query }: { query: Record<string, string | null> }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const bal = useBalance();
  const [page, setPage] = useState(1);
  const q = useQuery({ queryKey: ['ledger', query, page], queryFn: () => api.get<Ledger>('/accounting/books/ledger', { ...query, page, pageSize: 100 }) });
  if (q.isLoading || !q.data) return <Spinner />;
  const d = q.data;
  return (
    <div className="space-y-3">
      <Card>
        <div className="flex flex-wrap justify-between gap-4 text-sm">
          {d.account && <div className="font-semibold">{d.account.code} · {fmt.local(d.account.name, d.account.nameGu)}</div>}
          <div>{t('accounting:books.opening')}: <span className="font-semibold">{bal(d.opening)}</span></div>
          <div>{t('accounting:debit')}: <span className="font-semibold">{fmt.money(d.debit)}</span></div>
          <div>{t('accounting:credit')}: <span className="font-semibold">{fmt.money(d.credit)}</span></div>
          <div>{t('accounting:books.closing')}: <span className="font-semibold">{bal(d.closing)}</span></div>
        </div>
      </Card>
      <DataTable rows={d.data} rowKey={(e) => e.id} page={page} pageSize={100} total={d.total} onPage={setPage} columns={[
        { key: 'd', header: t('accounting:valueDate'), render: (e) => fmt.date(e.valueDate) },
        { key: 'n', header: t('accounting:voucherNo'), render: (e) => <Link className="font-mono text-brand-700 underline" to={`/accounting/vouchers/${e.voucherId}`}>{e.voucherNo}</Link> },
        { key: 'p', header: t('accounting:books.particulars'), render: (e) => (
          <div>
            <div>{e.counterAccounts.map((a) => `${a.code} · ${fmt.local(a.name, a.nameGu)}`).join(', ')}</div>
            <div className="text-xs text-slate-500 line-clamp-2">{e.narration}</div>
          </div>
        ) },
        { key: 'dr', header: t('accounting:debit'), align: 'right', render: (e) => (e.debit !== '0.00' ? fmt.money(e.debit) : '') },
        { key: 'cr', header: t('accounting:credit'), align: 'right', render: (e) => (e.credit !== '0.00' ? fmt.money(e.credit) : '') },
        { key: 'b', header: t('accounting:books.balance'), align: 'right', render: (e) => bal(e.balance) },
      ]} />
    </div>
  );
}
