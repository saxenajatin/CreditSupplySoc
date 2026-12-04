import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { readStatement, type StatementRow } from '../../lib/csv';
import { useFmt, useNotifyError } from '../../lib/hooks';
import { useAuth } from '../../stores/auth';
import { Alert, Badge, Button, Card, DataTable, DescList, Field, Input, Modal, PageHeader, Select, Spinner, Tabs, useSuccess } from '../../components/ui';
import { useBankAccounts } from './BankAccountsPage';
import { todayIso, useBalance } from './booksShared';

type Tab = 'statement' | 'lines' | 'import';
/** Decimal strings compared without regard to trailing zeros ('45000' = '45000.00'). */
const norm = (v: string) => (v.includes('.') ? v.replace(/.?0+$/, '') : v);
const nz = (v: string) => norm(v) !== '0' && norm(v) !== '-0';
interface Line {
  id: string; txnDate: string; description: string; reference: string | null; debit: string; credit: string; balance: string | null;
  status: 'UNMATCHED' | 'MATCHED' | 'IGNORED'; matchedEntry: { valueDate: string; voucherNo: string } | null;
}
interface OpenEntry { id: string; valueDate: string; voucherNo: string; narration: string; debit: string; credit: string }
interface Recon {
  asOf: string; bookBalance: string; depositsNotCredited: string; paymentsNotDebited: string; bankCreditsNotInBooks: string; bankDebitsNotInBooks: string;
  computedBankBalance: string; statementBalance: string | null; statementBalanceDate: string | null; difference: string | null;
  bookItems: OpenEntry[]; bankItems: { id: string; txnDate: string; description: string; debit: string; credit: string; status: string }[];
}
interface ImportRow { id: string; fileName: string; lineCount: number; skippedCount: number; fromDate: string; toDate: string; createdAt: string }

export function BankReconciliationPage() {
  const { t } = useTranslation();
  const banks = useBankAccounts();
  const [bankId, setBankId] = useState('');
  const [tab, setTab] = useState<Tab>('statement');
  const selected = bankId || banks.data?.[0]?.id || '';
  return (
    <div>
      <PageHeader title={t('accounting:bankRecon.title')} subtitle={t('accounting:bankRecon.subtitle')} />
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <Field label={t('accounting:bankAccounts')} className="w-auto">
          <Select className="w-auto" value={selected} onChange={(e) => setBankId(e.target.value)}>
            {banks.data?.map((b) => <option key={b.id} value={b.id}>{b.bankName} · {b.accountNo}</option>)}
          </Select>
        </Field>
      </div>
      {banks.isLoading ? <Spinner /> : !selected ? <Alert>{t('accounting:bankRecon.noBank')}</Alert> : (
        <>
          <Tabs<Tab> value={tab} onChange={setTab} tabs={[
            { key: 'statement', label: t('accounting:bankRecon.reconciliation') },
            { key: 'lines', label: t('accounting:bankRecon.statementLines') },
            { key: 'import', label: t('accounting:bankRecon.import') },
          ]} />
          {tab === 'statement' ? <ReconView bankId={selected} /> : tab === 'lines' ? <LinesView bankId={selected} /> : <ImportView bankId={selected} onDone={() => setTab('lines')} />}
        </>
      )}
    </div>
  );
}

function ReconView({ bankId }: { bankId: string }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const bal = useBalance();
  const [asOf, setAsOf] = useState(todayIso());
  const q = useQuery({ queryKey: ['bank-recon', bankId, asOf], queryFn: () => api.get<Recon>('/accounting/bank-reconciliation/statement', { bankAccountId: bankId, asOf }), enabled: !!asOf });
  return (
    <div className="space-y-4">
      <Field label={t('accounting:books.asOf')} className="w-auto"><Input type="date" className="w-auto" value={asOf} onChange={(e) => setAsOf(e.target.value)} /></Field>
      {q.isLoading || !q.data ? <Spinner /> : (
        <>
          <Card title={t('accounting:bankRecon.reconciliation')}
            actions={q.data.difference === null ? <Badge>{t('accounting:bankRecon.noStatementBalance')}</Badge>
              : <Badge tone={!nz(q.data.difference) ? 'green' : 'red'}>{!nz(q.data.difference) ? t('accounting:bankRecon.reconciled') : t('accounting:bankRecon.differenceOf', { amount: fmt.money(q.data.difference) })}</Badge>}>
            <table className="min-w-full text-sm">
              <tbody>
                {([
                  ['bookBalance', bal(q.data.bookBalance), true],
                  ['depositsNotCredited', `− ${fmt.money(q.data.depositsNotCredited)}`, false],
                  ['paymentsNotDebited', `+ ${fmt.money(q.data.paymentsNotDebited)}`, false],
                  ['bankCreditsNotInBooks', `+ ${fmt.money(q.data.bankCreditsNotInBooks)}`, false],
                  ['bankDebitsNotInBooks', `− ${fmt.money(q.data.bankDebitsNotInBooks)}`, false],
                  ['computedBankBalance', bal(q.data.computedBankBalance), true],
                ] as [string, string, boolean][]).map(([k, v, bold]) => (
                  <tr key={k} className={bold ? 'font-semibold' : ''}><td className="px-3 py-1.5">{t(`accounting:bankRecon.${k}`)}</td><td className="num px-3 py-1.5 text-right">{v}</td></tr>
                ))}
                <tr className="border-t border-slate-200"><td className="px-3 py-1.5">{t('accounting:bankRecon.statementBalance')}{q.data.statementBalanceDate && ` (${fmt.date(q.data.statementBalanceDate)})`}</td>
                  <td className="num px-3 py-1.5 text-right">{q.data.statementBalance === null ? '—' : bal(q.data.statementBalance)}</td></tr>
              </tbody>
            </table>
          </Card>
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <Card title={t('accounting:bankRecon.bookItems')}>
              <DataTable rows={q.data.bookItems} rowKey={(e) => e.id} columns={[
                { key: 'd', header: t('accounting:valueDate'), render: (e) => fmt.date(e.valueDate) },
                { key: 'n', header: t('accounting:voucherNo'), render: (e) => <span className="font-mono">{e.voucherNo}</span> },
                { key: 'dr', header: t('accounting:bankRecon.deposit'), align: 'right', render: (e) => (nz(e.debit) ? fmt.money(e.debit) : '') },
                { key: 'cr', header: t('accounting:bankRecon.withdrawal'), align: 'right', render: (e) => (nz(e.credit) ? fmt.money(e.credit) : '') },
              ]} />
            </Card>
            <Card title={t('accounting:bankRecon.bankItems')}>
              <DataTable rows={q.data.bankItems} rowKey={(e) => e.id} columns={[
                { key: 'd', header: t('common:date'), render: (e) => fmt.date(e.txnDate) },
                { key: 'x', header: t('common:description'), render: (e) => <span>{e.description} {e.status === 'IGNORED' && <Badge>{t('accounting:bankRecon.statuses.IGNORED')}</Badge>}</span> },
                { key: 'cr', header: t('accounting:bankRecon.deposit'), align: 'right', render: (e) => (nz(e.credit) ? fmt.money(e.credit) : '') },
                { key: 'dr', header: t('accounting:bankRecon.withdrawal'), align: 'right', render: (e) => (nz(e.debit) ? fmt.money(e.debit) : '') },
              ]} />
            </Card>
          </div>
        </>
      )}
    </div>
  );
}

function LinesView({ bankId }: { bankId: string }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const can = useAuth((s) => s.can);
  const qc = useQueryClient();
  const notifyError = useNotifyError();
  const success = useSuccess();
  const [status, setStatus] = useState('');
  const [tolerance, setTolerance] = useState('3');
  const [matching, setMatching] = useState<Line | null>(null);
  const manage = can('accounting.bankReconciliation.manage');
  const lines = useQuery({ queryKey: ['bank-lines', bankId, status], queryFn: () => api.get<Line[]>('/accounting/bank-statements/lines', { bankAccountId: bankId, status }) });
  const entries = useQuery({ queryKey: ['bank-open-entries', bankId], queryFn: () => api.get<OpenEntry[]>('/accounting/bank-reconciliation/unmatched-entries', { bankAccountId: bankId }), enabled: !!matching });
  const refresh = () => qc.invalidateQueries({ predicate: (x) => String(x.queryKey[0]).startsWith('bank-') });
  const auto = useMutation({
    mutationFn: () => api.post<{ matched: number }>('/accounting/bank-reconciliation/auto-match', { bankAccountId: bankId, toleranceDays: Number(tolerance) }),
    onSuccess: async (r) => { success(t('accounting:bankRecon.autoMatched', { count: r.matched })); await refresh(); },
    onError: notifyError,
  });
  const act = useMutation({
    mutationFn: (v: { id: string; action: string }) => api.post(`/accounting/bank-statements/lines/${v.id}/status`, { action: v.action }),
    onSuccess: refresh,
    onError: notifyError,
  });
  const match = useMutation({
    mutationFn: (ledgerEntryId: string) => api.post('/accounting/bank-reconciliation/matches', { statementLineId: matching!.id, ledgerEntryId }),
    onSuccess: async () => { setMatching(null); await refresh(); },
    onError: notifyError,
  });
  const deposit = !!matching && nz(matching.credit);
  const candidates = entries.data?.filter((e) => (deposit ? norm(e.debit) === norm(matching!.credit) : norm(e.credit) === norm(matching!.debit))) ?? [];
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-3">
        <Field label={t('common:status')} className="w-auto">
          <Select className="w-auto" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">{t('common:all')}</option>
            {['UNMATCHED', 'MATCHED', 'IGNORED'].map((s) => <option key={s} value={s}>{t(`accounting:bankRecon.statuses.${s}`)}</option>)}
          </Select>
        </Field>
        {manage && <>
          <Field label={t('accounting:bankRecon.toleranceDays')} className="w-auto"><Input type="number" min={0} max={15} className="w-24" value={tolerance} onChange={(e) => setTolerance(e.target.value)} /></Field>
          <Button loading={auto.isPending} onClick={() => auto.mutate()}>{t('accounting:bankRecon.autoMatch')}</Button>
        </>}
      </div>
      <DataTable<Line> rows={lines.data} loading={lines.isLoading} rowKey={(l) => l.id} columns={[
        { key: 'd', header: t('common:date'), render: (l) => fmt.date(l.txnDate) },
        { key: 'x', header: t('common:description'), render: (l) => <div>{l.description}{l.reference && <div className="text-xs text-slate-500">{l.reference}</div>}</div> },
        { key: 'cr', header: t('accounting:bankRecon.deposit'), align: 'right', render: (l) => (nz(l.credit) ? fmt.money(l.credit) : '') },
        { key: 'dr', header: t('accounting:bankRecon.withdrawal'), align: 'right', render: (l) => (nz(l.debit) ? fmt.money(l.debit) : '') },
        { key: 's', header: t('common:status'), render: (l) => (
          <div><Badge tone={l.status === 'MATCHED' ? 'green' : l.status === 'IGNORED' ? 'slate' : 'amber'}>{t(`accounting:bankRecon.statuses.${l.status}`)}</Badge>
            {l.matchedEntry && <div className="text-xs text-slate-500">{l.matchedEntry.voucherNo} · {fmt.date(l.matchedEntry.valueDate)}</div>}</div>
        ) },
        { key: 'a', header: '', render: (l) => manage && (
          <div className="flex justify-end gap-1">
            {l.status === 'UNMATCHED' && <><Button variant="secondary" onClick={() => setMatching(l)}>{t('accounting:bankRecon.match')}</Button><Button variant="ghost" onClick={() => act.mutate({ id: l.id, action: 'IGNORE' })}>{t('accounting:bankRecon.ignore')}</Button></>}
            {l.status === 'MATCHED' && <Button variant="ghost" onClick={() => act.mutate({ id: l.id, action: 'UNMATCH' })}>{t('accounting:bankRecon.unmatch')}</Button>}
            {l.status === 'IGNORED' && <Button variant="ghost" onClick={() => act.mutate({ id: l.id, action: 'RESTORE' })}>{t('accounting:bankRecon.restore')}</Button>}
          </div>
        ) },
      ]} />
      <Modal open={!!matching} wide title={t('accounting:bankRecon.matchTitle')} onClose={() => setMatching(null)}>
        {matching && <DescList items={[[t('common:date'), fmt.date(matching.txnDate)], [t('common:description'), matching.description], [t('terms:amount'), fmt.money(deposit ? matching.credit : matching.debit)]]} />}
        <div className="mt-4">
          {entries.isLoading ? <Spinner /> : candidates.length === 0 ? <Alert>{t('accounting:bankRecon.noCandidates')}</Alert> : (
            <DataTable rows={candidates} rowKey={(e) => e.id} onRowClick={(e) => match.mutate(e.id)} columns={[
              { key: 'd', header: t('accounting:valueDate'), render: (e) => fmt.date(e.valueDate) },
              { key: 'n', header: t('accounting:voucherNo'), render: (e) => <span className="font-mono">{e.voucherNo}</span> },
              { key: 'x', header: t('accounting:narration'), render: (e) => <span className="line-clamp-2">{e.narration}</span> },
            ]} />
          )}
        </div>
      </Modal>
    </div>
  );
}

function ImportView({ bankId, onDone }: { bankId: string; onDone: () => void }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const can = useAuth((s) => s.can);
  const qc = useQueryClient();
  const notifyError = useNotifyError();
  const success = useSuccess();
  const ref = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<{ name: string; rows: StatementRow[]; badLines: number[]; missingColumns: string[] } | null>(null);
  const imports = useQuery({ queryKey: ['bank-imports', bankId], queryFn: () => api.get<ImportRow[]>('/accounting/bank-statements', { bankAccountId: bankId }) });
  const upload = useMutation({
    mutationFn: () => api.post<ImportRow>('/accounting/bank-statements', { bankAccountId: bankId, fileName: file!.name, lines: file!.rows }),
    onSuccess: async (r) => {
      success(t('accounting:bankRecon.imported', { count: r.lineCount, skipped: r.skippedCount }));
      setFile(null);
      await qc.invalidateQueries({ predicate: (x) => String(x.queryKey[0]).startsWith('bank-') });
      onDone();
    },
    onError: notifyError,
  });
  return (
    <div className="space-y-4">
      {can('accounting.bankReconciliation.manage') && (
        <Card title={t('accounting:bankRecon.import')}>
          <p className="mb-3 text-sm text-slate-600">{t('accounting:bankRecon.importHint')}</p>
          <input ref={ref} type="file" accept=".csv,text/csv" className="hidden" onChange={async (e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) setFile({ name: f.name, ...readStatement(await f.text()) });
          }} />
          <Button variant="secondary" onClick={() => ref.current?.click()}>{t('accounting:bankRecon.chooseFile')}</Button>
          {file && (
            <div className="mt-3 space-y-2">
              {file.missingColumns.length > 0 && <Alert tone="error">{t('accounting:bankRecon.missingColumns', { columns: file.missingColumns.join(', ') })}</Alert>}
              {file.badLines.length > 0 && <Alert tone="warning">{t('accounting:bankRecon.badLines', { lines: file.badLines.slice(0, 20).join(', ') })}</Alert>}
              {file.rows.length > 0 && <>
                <Alert>{t('accounting:bankRecon.readyToImport', { count: file.rows.length, file: file.name })}</Alert>
                <Button loading={upload.isPending} disabled={file.badLines.length > 0} onClick={() => upload.mutate()}>{t('accounting:bankRecon.importNow')}</Button>
              </>}
            </div>
          )}
        </Card>
      )}
      <DataTable<ImportRow> rows={imports.data} loading={imports.isLoading} rowKey={(r) => r.id} columns={[
        { key: 'f', header: t('accounting:bankRecon.file'), render: (r) => r.fileName },
        { key: 'p', header: t('accounting:bankRecon.period'), render: (r) => `${fmt.date(r.fromDate)} – ${fmt.date(r.toDate)}` },
        { key: 'n', header: t('accounting:bankRecon.lineCount'), align: 'right', render: (r) => fmt.num(r.lineCount) },
        { key: 's', header: t('accounting:bankRecon.skipped'), align: 'right', render: (r) => fmt.num(r.skippedCount) },
        { key: 'c', header: t('common:createdAt'), render: (r) => fmt.dateTime(r.createdAt) },
      ]} />
    </div>
  );
}
