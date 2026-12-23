import { useState, type ReactNode } from 'react';
import { View } from 'react-native';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Badge, Banner, Button, Card, Empty, ErrorView, ListItem, Loading, Row, Screen, SectionTitle, Segmented, Text } from '../components/ui';
import { api } from '../lib/api';
import {
  useAccounts, useFd, useFdTxns, useLoan, useLoanTxns, useRd, useRdTxns, useSavings, useSavingsStatement, useShares, type Paged, type Receipt,
} from '../lib/data';
import { sharePdf } from '../lib/docs';
import { useErrorText } from '../lib/errors';
import { useFmt } from '../lib/format';
import type { StackParams, StackProps } from '../navigation';
import { dec } from '../lib/logic';
import { maturitiesOf } from './HomeScreen';
import { PdfButton, StatusBadge, usePeriod, useSubmit } from './shared';

type Query = { isLoading: boolean; isRefetching: boolean; error: unknown; refetch: () => unknown };

/** Loading, error (with retry) and pull to refresh around a detail screen. */
function Detail({ queries, children }: { queries: Query[]; children: ReactNode }) {
  const { t } = useTranslation();
  const errorText = useErrorText();
  const failed = queries.find((q) => q.error);
  return (
    <Screen refreshing={queries.some((q) => q.isRefetching)} onRefresh={() => queries.forEach((q) => void q.refetch())}>
      {failed ? <ErrorView message={errorText(failed.error)} retry={() => void failed.refetch()} retryLabel={t('customer:common.retry')} />
        : queries[0].isLoading ? <Loading /> : children}
    </Screen>
  );
}

/** One line of a statement or transaction list. */
function TxnRow({ title, date, amount, after, note }: { title: string; date: string; amount: string; after?: string; note?: string | null }) {
  return (
    <ListItem title={title} subtitle={note ? `${date} · ${note}` : date}
      right={<View style={{ alignItems: 'flex-end' }}><Text weight="semibold">{amount}</Text>{after && <Text muted style={{ fontSize: 12 }}>{after}</Text>}</View>} />
  );
}

/** Ask the society for something about this account (closure, a certified statement copy): raises a service request. */
function RequestLinks({ type, id, status, navigate }: {
  type: 'SAVINGS' | 'RD' | 'FD' | 'LOAN'; id: string; status: string; navigate: (r: StackParams['NewRequest']) => void;
}) {
  const { t } = useTranslation();
  const closable = type !== 'LOAN' && ['ACTIVE', 'FROZEN', 'MATURED'].includes(status);
  return (
    <Card title={t('customer:accounts.askSociety')}>
      <Button variant="secondary" title={t('customer:accounts.requestStatement')} onPress={() => navigate({ requestType: 'STATEMENT_COPY', accountType: type, accountId: id })} />
      {closable && (
        <Button variant="secondary" style={{ marginTop: 8 }} title={t('customer:accounts.requestClosure')}
          onPress={() => navigate({ requestType: 'ACCOUNT_CLOSURE', accountType: type, accountId: id })} />
      )}
    </Card>
  );
}

/** The account's statement PDF for the chosen period (opening, transactions, closing), in the app's language. */
function StatementPdf({ path, accountNo, range }: { path: string; accountNo: string; range: { from: string; to: string } }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  return (
    <Card>
      <Text muted style={{ marginBottom: 8 }}>{t('customer:accounts.statementPeriod', { from: fmt.date(range.from), to: fmt.date(range.to) })}</Text>
      <PdfButton path={path} name={`statement-${accountNo}-${range.from}-${range.to}`} query={range} title={t('customer:accounts.downloadStatement')} />
    </Card>
  );
}

// ── Savings ───────────────────────────────────────────────────────────────
export function SavingsScreen({ route, navigation }: StackProps<'Savings'>) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const { id } = route.params;
  const { range, picker } = usePeriod();
  const q = useSavings(id);
  const st = useSavingsStatement(id, range);
  const a = q.data;
  return (
    <Detail queries={[q, st]}>
      {a && (
        <>
          <Card title={a.accountNo} right={<StatusBadge ns="savings" status={a.status} />}>
            <Text muted style={{ marginBottom: 6 }}>{fmt.local(a.scheme.name, a.scheme.nameGu)}</Text>
            <Row label={t('customer:accounts.balance')} value={fmt.money(a.balance)} bold />
            {a.accruedInterest && <Row label={t('customer:accounts.accruedInterest')} value={fmt.money(a.accruedInterest)} />}
            <Row label={t('customer:accounts.interestRate')} value={fmt.pct(a.interestRate)} />
            {a.minBalance && <Row label={t('customer:accounts.minBalance')} value={fmt.money(a.minBalance)} />}
            <Row label={t('customer:accounts.openedOn')} value={fmt.date(a.openedDate)} />
            {a.lastTxnDate && <Row label={t('customer:accounts.lastTransaction')} value={fmt.date(a.lastTxnDate)} />}
            {a.closedDate && <Row label={t('customer:accounts.closedOn')} value={fmt.date(a.closedDate)} />}
            {a.freezeType && <Banner tone="amber">{t('customer:accounts.frozen', { type: t(`savings:freezeTypes.${a.freezeType}`) })}</Banner>}
          </Card>
          <Card title={t('customer:accounts.statement')}>
            {picker}
            {st.data && (
              <>
                <Row label={t('customer:accounts.opening')} value={fmt.money(st.data.opening)} />
                <Row label={t('customer:accounts.closing')} value={fmt.money(st.data.closing)} bold />
              </>
            )}
            <PdfButton path={`/customers/me/savings/${id}/pdf/statement`} name={`statement-${a.accountNo}-${range.from}-${range.to}`} query={range}
              title={t('customer:accounts.downloadStatement')} />
          </Card>
          {st.data && !st.data.lines.length && <Empty text={t('customer:accounts.noTransactions')} />}
          {st.data?.lines.map((l) => (
            <TxnRow key={l.id} title={t(`savings:txnTypes.${l.txnType}`)} date={fmt.date(l.valueDate)} amount={fmt.money(l.amount)}
              after={t('customer:accounts.balanceAfter', { amount: fmt.money(l.balance) })} note={l.voucherNo} />
          ))}
          <View style={{ height: 12 }} />
          <RequestLinks type="SAVINGS" id={id} status={a.status} navigate={(p) => navigation.navigate('NewRequest', p)} />
        </>
      )}
    </Detail>
  );
}

// ── Recurring deposit ─────────────────────────────────────────────────────
export function RdScreen({ route, navigation }: StackProps<'Rd'>) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const { id } = route.params;
  const [tab, setTab] = useState<'summary' | 'schedule' | 'transactions'>('summary');
  const { range, picker } = usePeriod('fy');
  const q = useRd(id);
  const tx = useRdTxns(id, range);
  const statementPath = `/customers/me/rd/${id}/pdf/statement`;
  const a = q.data;
  const p = a?.position;
  return (
    <Detail queries={[q, tx]}>
      {a && (
        <>
          <Card title={a.accountNo} right={<StatusBadge ns="rd" status={a.status} />}>
            <Text muted style={{ marginBottom: 6 }}>{fmt.local(a.scheme.name, a.scheme.nameGu)}</Text>
            <Row label={t('customer:accounts.balance')} value={fmt.money(a.balance)} bold />
            <Row label={t('customer:rd.installment')} value={`${fmt.money(a.installmentAmount)} · ${t(`rd:frequencies.${a.frequency}`)}`} />
            <Row label={t('customer:rd.paid')} value={t('customer:accounts.installmentsPaid', { paid: a.paidInstallments, total: a.installmentCount })} />
            <Row label={t('customer:accounts.maturityDate')} value={fmt.date(a.maturityDate)} />
            <Row label={t('customer:rd.projectedMaturity')} value={fmt.money(a.projectedMaturity)} />
          </Card>
          {p && a.status === 'ACTIVE' && (
            <>
              {p.dueInstallments > 0 && <Banner tone="amber">{t('customer:rd.dueNow', { installments: p.dueInstallments, amount: fmt.money(p.dueNow) })}</Banner>}
              {p.isDefault && <Banner tone="red">{t('customer:rd.default')}</Banner>}
            </>
          )}
          <Segmented value={tab} onChange={setTab} options={[
            { key: 'summary', label: t('customer:tabs.summary') },
            { key: 'schedule', label: t('customer:tabs.schedule') },
            { key: 'transactions', label: t('customer:tabs.transactions') },
          ]} />
          {tab === 'summary' && (
            <>
              <Card>
                {p?.nextDueDate && <Row label={t('customer:accounts.nextDue')} value={`${fmt.money(p.nextDueAmount)} · ${fmt.date(p.nextDueDate)}`} />}
                {p && <Row label={t('customer:rd.lateFeePayable')} value={fmt.money(p.lateFeePayable)} />}
                {p && p.advanceInstallments > 0 && <Row label={t('customer:rd.advance')} value={fmt.num(p.advanceInstallments)} />}
                <Row label={t('customer:rd.totalDeposited')} value={fmt.money(a.totalDeposited)} />
                {a.interestRate && <Row label={t('customer:accounts.interestRate')} value={fmt.pct(a.interestRate)} />}
                <Row label={t('customer:accounts.openedOn')} value={fmt.date(a.openedDate)} />
                {a.closedDate && <Row label={t('customer:accounts.closedOn')} value={fmt.date(a.closedDate)} />}
                {a.closureType && <Row label={t('customer:accounts.closure')} value={t(`rd:closureTypes.${a.closureType}`)} />}
                {a.renewal && <Row label={t('customer:accounts.renewedInto')} value={a.renewal.accountNo} />}
              </Card>
              <PdfButton path={`/customers/me/rd/${id}/pdf/passbook`} name={`passbook-${a.accountNo}`} title={t('customer:rd.passbook')} />
              <View style={{ height: 12 }} />
              <RequestLinks type="RD" id={id} status={a.status} navigate={(r) => navigation.navigate('NewRequest', r)} />
            </>
          )}
          {tab === 'schedule' && a.schedule.map((i) => (
            <ListItem key={i.installmentNo}
              title={`${t('customer:rd.installmentNo', { no: i.installmentNo })} · ${fmt.date(i.dueDate)}`}
              subtitle={i.paidDate ? t('customer:rd.paidOn', { date: fmt.date(i.paidDate) }) : undefined}
              right={<View style={{ alignItems: 'flex-end', gap: 4 }}>
                <Text weight="semibold">{fmt.money(i.amount)}</Text>
                <Badge tone={i.status === 'PAID' ? 'green' : i.status === 'OVERDUE' ? 'red' : i.status === 'DUE' || i.status === 'PARTIAL' ? 'amber' : 'slate'} label={t(`rd:installmentStatuses.${i.status}`)} />
              </View>} />
          ))}
          {tab === 'transactions' && (
            <>
              {picker}
              <StatementPdf path={statementPath} accountNo={a.accountNo} range={range} />
              {tx.data && !tx.data.length && <Empty text={t('customer:accounts.noTransactions')} />}
              {tx.data?.map((l) => (
                <TxnRow key={l.id} title={t(`rd:txnTypes.${l.txnType}`)} date={fmt.date(l.valueDate)} amount={fmt.money(l.amount)}
                  after={t('customer:accounts.balanceAfter', { amount: fmt.money(l.balanceAfter) })}
                  note={dec(l.lateFee).gt(0) ? t('customer:rd.lateFeePaid', { amount: fmt.money(l.lateFee) }) : l.voucherNo} />
              ))}
            </>
          )}
        </>
      )}
    </Detail>
  );
}

// ── Fixed deposit ─────────────────────────────────────────────────────────
export function FdScreen({ route, navigation }: StackProps<'Fd'>) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const { id } = route.params;
  const [tab, setTab] = useState<'summary' | 'payouts' | 'transactions'>('summary');
  const { range, picker } = usePeriod('fy');
  const q = useFd(id);
  const tx = useFdTxns(id, range);
  const statementPath = `/customers/me/fd/${id}/pdf/statement`;
  const a = q.data;
  const p = a?.position;
  return (
    <Detail queries={[q, tx]}>
      {a && (
        <>
          <Card title={a.accountNo} right={<StatusBadge ns="fd" status={a.status} />}>
            <Text muted style={{ marginBottom: 6 }}>{fmt.local(a.scheme.name, a.scheme.nameGu)}</Text>
            <Row label={t('customer:fd.principal')} value={fmt.money(a.principal)} bold />
            <Row label={t('customer:accounts.interestRate')} value={fmt.pct(a.interestRate)} />
            <Row label={t('customer:fd.interestType')} value={t(`fd:interestTypes.${a.interestType}`)} />
            {a.payoutFrequency && <Row label={t('customer:fd.payoutFrequency')} value={t(`fd:payoutFrequencies.${a.payoutFrequency}`)} />}
            <Row label={t('customer:accounts.maturityDate')} value={fmt.date(a.maturityDate)} />
            <Row label={t('customer:fd.maturityAmount')} value={fmt.money(a.maturityAmount)} bold />
          </Card>
          <Segmented value={tab} onChange={setTab} options={[
            { key: 'summary', label: t('customer:tabs.summary') },
            { key: 'payouts', label: t('customer:tabs.payouts') },
            { key: 'transactions', label: t('customer:tabs.transactions') },
          ]} />
          {tab === 'summary' && (
            <>
              <Card>
                <Row label={t('customer:accounts.openedOn')} value={fmt.date(a.openedDate)} />
                {p && a.status === 'ACTIVE' && <Row label={t('customer:fd.daysToMaturity')} value={fmt.num(p.daysToMaturity)} />}
                {p && a.status === 'ACTIVE' && <Row label={t('customer:accounts.accruedInterest')} value={fmt.money(p.accruedInterest)} />}
                <Row label={t('customer:fd.totalInterest')} value={fmt.money(a.totalInterest)} />
                <Row label={t('customer:fd.interestPosted')} value={fmt.money(a.interestPosted)} />
                <Row label={t('customer:fd.interestPaid')} value={fmt.money(a.interestPaid)} />
                {dec(a.interestPayable).gt(0) && <Row label={t('customer:fd.interestPayable')} value={fmt.money(a.interestPayable)} />}
                <Row label={t('customer:fd.tds')} value={fmt.money(a.tdsDeducted)} />
                {p?.nextPayoutDate && <Row label={t('customer:fd.nextPayout')} value={`${fmt.money(p.nextPayoutAmount)} · ${fmt.date(p.nextPayoutDate)}`} />}
                {a.renewalMode && <Row label={t('customer:fd.renewal')} value={t(`fd:renewalModes.${a.renewalMode}`)} />}
                {a.closedDate && <Row label={t('customer:accounts.closedOn')} value={fmt.date(a.closedDate)} />}
                {a.closureType && <Row label={t('customer:accounts.closure')} value={t(`fd:closureTypes.${a.closureType}`)} />}
                {a.renewal && <Row label={t('customer:accounts.renewedInto')} value={a.renewal.accountNo} />}
              </Card>
              <PdfButton path={`/customers/me/fd/${id}/pdf/receipt`} name={`fd-receipt-${a.accountNo}`} title={t('customer:fd.receipt')} />
              <View style={{ height: 12 }} />
              <RequestLinks type="FD" id={id} status={a.status} navigate={(r) => navigation.navigate('NewRequest', r)} />
            </>
          )}
          {tab === 'payouts' && (
            a.payouts.length ? a.payouts.map((x) => (
              <ListItem key={x.payoutNo} title={`${t('customer:fd.payoutNo', { no: x.payoutNo })} · ${fmt.date(x.payoutDate)}`}
                right={<View style={{ alignItems: 'flex-end', gap: 4 }}>
                  <Text weight="semibold">{fmt.money(x.interest)}</Text>
                  <Badge tone={x.status === 'POSTED' ? 'green' : x.status === 'CANCELLED' ? 'slate' : 'blue'} label={t(`fd:payoutStatuses.${x.status}`)} />
                </View>} />
            )) : <Empty text={t('customer:fd.noPayouts')} />
          )}
          {tab === 'transactions' && (
            <>
              {picker}
              <StatementPdf path={statementPath} accountNo={a.accountNo} range={range} />
              {tx.data && !tx.data.length && <Empty text={t('customer:accounts.noTransactions')} />}
              {tx.data?.map((l) => (
                <TxnRow key={l.id} title={t(`fd:txnTypes.${l.txnType}`)} date={fmt.date(l.valueDate)} amount={fmt.money(l.amount)}
                  after={dec(l.tdsAmount).gt(0) ? t('customer:fd.tdsLine', { amount: fmt.money(l.tdsAmount) }) : undefined} note={l.voucherNo} />
              ))}
            </>
          )}
        </>
      )}
    </Detail>
  );
}

// ── Loan (view only: loans are applied for and sanctioned at the society) ─
export function LoanScreen({ route, navigation }: StackProps<'Loan'>) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const { id } = route.params;
  const [tab, setTab] = useState<'summary' | 'schedule' | 'transactions'>('summary');
  const { range, picker } = usePeriod('fy');
  const q = useLoan(id);
  const tx = useLoanTxns(id, range);
  const statementPath = `/customers/me/loans/${id}/pdf/statement`;
  const a = q.data;
  const p = a?.position;
  return (
    <Detail queries={[q, tx]}>
      {a && (
        <>
          <Card title={a.accountNo} right={<StatusBadge ns="loans" status={a.status} />}>
            <Text muted style={{ marginBottom: 6 }}>{fmt.local(a.product.name, a.product.nameGu)}</Text>
            <Row label={t('customer:loan.outstanding')} value={fmt.money(a.principalOutstanding)} bold />
            <Row label={t('customer:loan.amount')} value={fmt.money(a.loanAmount)} />
            <Row label={t('customer:accounts.interestRate')} value={fmt.pct(a.interestRate)} />
            <Row label={t('customer:loan.emi')} value={`${fmt.money(a.installmentAmount)} × ${fmt.num(a.installmentCount)}`} />
            <Row label={t('customer:loan.disbursedOn')} value={fmt.date(a.disbursementDate)} />
            <Row label={t('customer:loan.lastDue')} value={fmt.date(a.maturityDate)} />
          </Card>
          {p && a.status === 'ACTIVE' && p.dpd > 0 && <Banner tone="red">{t('customer:loan.overdue', { days: p.dpd, amount: fmt.money(p.duesNow) })}</Banner>}
          <Segmented value={tab} onChange={setTab} options={[
            { key: 'summary', label: t('customer:tabs.summary') },
            { key: 'schedule', label: t('customer:tabs.schedule') },
            { key: 'transactions', label: t('customer:tabs.transactions') },
          ]} />
          {tab === 'summary' && (
            <>
              <Card>
                {p && a.status === 'ACTIVE' && (
                  <>
                    <Row label={t('customer:loan.duesNow')} value={fmt.money(p.duesNow)} bold />
                    {p.nextDueDate && <Row label={t('customer:accounts.nextDue')} value={`${fmt.money(p.nextDueAmount)} · ${fmt.date(p.nextDueDate)}`} />}
                    <Row label={t('customer:loan.overduePrincipal')} value={fmt.money(p.overduePrincipal)} />
                    <Row label={t('customer:loan.overdueInterest')} value={fmt.money(p.overdueInterest)} />
                    {dec(p.penalDue).gt(0) && <Row label={t('customer:loan.penalDue')} value={fmt.money(p.penalDue)} />}
                    {dec(p.chargesDue).gt(0) && <Row label={t('customer:loan.chargesDue')} value={fmt.money(p.chargesDue)} />}
                    {dec(p.advanceBalance).gt(0) && <Row label={t('customer:loan.advance')} value={fmt.money(p.advanceBalance)} />}
                    <Row label={t('customer:loan.totalOutstanding')} value={fmt.money(p.totalOutstanding)} />
                  </>
                )}
                <Row label={t('customer:loan.interestPaid')} value={fmt.money(a.interestReceived)} />
                {dec(a.penalReceived).gt(0) && <Row label={t('customer:loan.penalPaid')} value={fmt.money(a.penalReceived)} />}
                <Row label={t('customer:loan.processingFee')} value={fmt.money(a.processingFee)} />
                <Row label={t('customer:loan.netDisbursed')} value={fmt.money(a.netDisbursed)} />
                {a.closedDate && <Row label={t('customer:accounts.closedOn')} value={fmt.date(a.closedDate)} />}
              </Card>
              {a.status === 'CLOSED' && (
                <PdfButton path={`/customers/me/loans/${id}/pdf/closure-certificate`} name={`loan-closure-${a.accountNo}`} title={t('customer:loan.closureCertificate')} />
              )}
              <Text muted style={{ fontSize: 12, marginVertical: 8 }}>{t('customer:loan.applyAtSociety')}</Text>
              <RequestLinks type="LOAN" id={id} status={a.status} navigate={(r) => navigation.navigate('NewRequest', r)} />
            </>
          )}
          {tab === 'schedule' && a.schedule.map((i) => (
            <ListItem key={i.installmentNo}
              title={`${t('customer:rd.installmentNo', { no: i.installmentNo })} · ${fmt.date(i.dueDate)}`}
              subtitle={t('customer:loan.split', { principal: fmt.money(i.principal), interest: fmt.money(i.interest) })}
              right={<View style={{ alignItems: 'flex-end', gap: 4 }}>
                <Text weight="semibold">{fmt.money(i.amount)}</Text>
                {i.status && (
                  <Badge tone={i.status === 'PAID' ? 'green' : i.daysPastDue > 0 ? 'red' : i.status === 'PARTIALLY_PAID' ? 'amber' : 'slate'}
                    label={i.daysPastDue > 0 ? t('customer:loan.daysPastDue', { days: i.daysPastDue }) : t(`loans:installmentStatuses.${i.status}`)} />
                )}
              </View>} />
          ))}
          {tab === 'transactions' && (
            <>
              {picker}
              <StatementPdf path={statementPath} accountNo={a.accountNo} range={range} />
              {tx.data && !tx.data.length && <Empty text={t('customer:accounts.noTransactions')} />}
              {tx.data?.map((l) => (
                <TxnRow key={l.id} title={t(`loans:txnTypes.${l.txnType}`)} date={fmt.date(l.valueDate)} amount={fmt.money(l.amount)}
                  after={t('customer:loan.principalAfter', { amount: fmt.money(l.principalAfter) })}
                  note={l.txnType === 'DISBURSEMENT' ? l.voucherNo : t('customer:loan.split', { principal: fmt.money(l.principal), interest: fmt.money(l.interest) })} />
              ))}
            </>
          )}
        </>
      )}
    </Detail>
  );
}

// ── Share capital ─────────────────────────────────────────────────────────
export function SharesScreen() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const q = useShares();
  return (
    <Detail queries={[q]}>
      {q.data && (
        <>
          <Card title={t('customer:shares.title')}>
            <Row label={t('customer:shares.count')} value={fmt.num(q.data.holding.shares)} />
            <Row label={t('customer:shares.amount')} value={fmt.money(q.data.holding.amount)} bold />
          </Card>
          {!q.data.txns.length && <Empty text={t('customer:accounts.noTransactions')} />}
          {q.data.txns.map((x) => (
            <TxnRow key={x.id} title={t(`members:txnTypes.${x.txnType}`)} date={fmt.date(x.valueDate)} amount={fmt.money(x.amount)}
              after={t('customer:shares.countLine', { shares: x.shareCount })} note={x.certificateNo ? t('customer:shares.certificate', { no: x.certificateNo }) : null} />
          ))}
        </>
      )}
    </Detail>
  );
}

// ── Maturities ────────────────────────────────────────────────────────────
export function MaturitiesScreen({ navigation }: StackProps<'Maturities'>) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const q = useAccounts();
  // Every open deposit, earliest maturity first (a year and more ahead too).
  const rows = q.data ? maturitiesOf(q.data, 100 * 365) : [];
  return (
    <Detail queries={[q]}>
      <Text muted style={{ marginBottom: 8 }}>{t('customer:maturity.hint')}</Text>
      {q.data && !rows.length && <Empty text={t('customer:maturity.none')} />}
      {rows.map((m) => (
        <ListItem key={m.id} title={`${t(m.type === 'RD' ? 'terms:recurringDeposit' : 'terms:fixedDeposit')} ${m.accountNo ?? ''}`}
          subtitle={m.daysLeft > 0 ? t('customer:maturity.inDays', { days: m.daysLeft, date: fmt.date(m.maturityDate) }) : t('customer:maturity.matured', { date: fmt.date(m.maturityDate) })}
          right={<Text weight="semibold">{fmt.money(m.amount)}</Text>}
          onPress={() => navigation.navigate(m.type === 'RD' ? 'Rd' : 'Fd', { id: m.id })} />
      ))}
    </Detail>
  );
}

// ── Statements: every account's, and the member statement (all accounts) ──
const STATEMENT_GROUPS = [
  { key: 'savings', path: 'savings', screen: 'Savings', title: 'terms:savingsAccount', ns: 'savings' },
  { key: 'rd', path: 'rd', screen: 'Rd', title: 'terms:recurringDeposit', ns: 'rd' },
  { key: 'fd', path: 'fd', screen: 'Fd', title: 'terms:fixedDeposit', ns: 'fd' },
  { key: 'loans', path: 'loans', screen: 'Loan', title: 'terms:loan', ns: 'loans' },
] as const;

export function StatementScreen({ navigation }: StackProps<'Statement'>) {
  const { t } = useTranslation();
  const { range, picker } = usePeriod('fy');
  const fmt = useFmt();
  const q = useAccounts();
  const a = q.data;
  return (
    <Detail queries={[q]}>
      <Card>
        {picker}
        <Text>{t('customer:statement.period', { from: fmt.date(range.from), to: fmt.date(range.to) })}</Text>
      </Card>
      <Card title={t('customer:statement.title')}>
        <Text muted style={{ marginBottom: 12 }}>{t('customer:statement.hint')}</Text>
        <PdfButton path="/customers/me/pdf/statement" name={`member-statement-${range.from}-${range.to}`} query={range} />
      </Card>
      {a && (a.savings.length + a.rd.length + a.fd.length + a.loans.length > 0) && (
        <>
          <SectionTitle>{t('customer:statement.perAccount')}</SectionTitle>
          <Text muted style={{ marginBottom: 8 }}>{t('customer:statement.perAccountHint')}</Text>
        </>
      )}
      {a && STATEMENT_GROUPS.map((g) => {
        const rows: { id: string; accountNo: string; status: string; name: string }[] =
          g.key === 'loans' ? a.loans.map((r) => ({ ...r, name: fmt.local(r.product.name, r.product.nameGu) }))
            : a[g.key].map((r) => ({ ...r, name: fmt.local(r.scheme.name, r.scheme.nameGu) }));
        if (!rows.length) return null;
        return (
          <View key={g.key}>
            <SectionTitle>{t(g.title)}</SectionTitle>
            {rows.map((r) => (
              <ListItem key={r.id} title={r.accountNo} subtitle={r.name} right={<StatusBadge ns={g.ns} status={r.status} />}
                onPress={() => navigation.navigate(g.screen, { id: r.id })}
                footer={<View style={{ marginTop: 8 }}>
                  <PdfButton path={`/customers/me/${g.path}/${r.id}/pdf/statement`} name={`statement-${r.accountNo}-${range.from}-${range.to}`} query={range}
                    title={t('customer:accounts.downloadStatement')} />
                </View>} />
            ))}
          </View>
        );
      })}
    </Detail>
  );
}

// ── Receipts given by field agents ────────────────────────────────────────
const PAGE = 30;

export function ReceiptsScreen() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const errorText = useErrorText();
  const share = useSubmit();
  const q = useInfiniteQuery({
    queryKey: ['receipts'],
    initialPageParam: 1,
    queryFn: ({ pageParam }) => api.get<Paged<Receipt>>('/customers/me/receipts', { page: pageParam, pageSize: PAGE }),
    getNextPageParam: (last) => (last.page * last.pageSize < last.total ? last.page + 1 : undefined),
  });
  const rows = q.data?.pages.flatMap((p) => p.data) ?? [];
  return (
    <Screen refreshing={q.isRefetching} onRefresh={() => void q.refetch()}>
      {q.isLoading && <Loading />}
      {q.error && <ErrorView message={errorText(q.error)} retry={() => void q.refetch()} retryLabel={t('customer:common.retry')} />}
      {share.error && <Banner tone="red">{share.error}</Banner>}
      {q.data && !rows.length && <Empty text={t('customer:receipts.none')} />}
      {rows.map((r) => (
        <ListItem key={r.id}
          title={r.accountType ? `${t(`agents:accountTypes.${r.accountType}`)} ${r.accountNo ?? ''}` : t('customer:receipts.accountCount', { count: r.lines?.length ?? 0 })}
          subtitle={`${fmt.date(r.valueDate)} · ${r.receiptNo ?? '—'} · ${t(`common:paymentModes.${r.paymentMode}`)}`}
          right={<View style={{ alignItems: 'flex-end', gap: 4 }}>
            <Text weight="semibold">{fmt.money(r.total)}</Text>
            {r.status === 'PENDING_VERIFICATION' && <Badge tone="amber" label={t('agents:collectionStatuses.PENDING_VERIFICATION')} />}
          </View>}
          footer={<View style={{ marginTop: 8 }}>
            {r.kind === 'COUNTER' && r.lines && r.lines.length > 1 && r.lines.map((l, i) => (
              <Text key={i} muted style={{ fontSize: 12 }}>{`${t(`agents:accountTypes.${l.accountType}`)} ${l.accountNo ?? ''} · ${fmt.money(l.total)}`}</Text>
            ))}
            <Text muted style={{ fontSize: 12, marginBottom: 6 }}>
              {r.agent ? t('customer:receipts.collectedBy', { name: fmt.local(r.agent.fullName, r.agent.fullNameGu), code: r.agent.agentCode }) : t('customer:receipts.paidAtBranch')}
            </Text>
            {r.status === 'POSTED' && (
              <Button variant="secondary" title={t('customer:receipts.share')} disabled={share.busy}
                onPress={() => void share.run(() => sharePdf(`/customers/me/receipts/${r.id}/pdf`, `receipt-${r.receiptNo ?? r.id}`, { lang: fmt.lang }, t('customer:common.shareTitle')))} />
            )}
          </View>} />
      ))}
      {q.hasNextPage && <Button variant="ghost" title={t('customer:common.loadMore')} loading={q.isFetchingNextPage} onPress={() => void q.fetchNextPage()} />}
    </Screen>
  );
}
