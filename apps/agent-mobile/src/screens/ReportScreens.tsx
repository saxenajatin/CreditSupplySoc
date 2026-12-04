import { useMemo, useState } from 'react';
import { FlatList, View } from 'react-native';
import Decimal from 'decimal.js';
import { useTranslation } from 'react-i18next';
import { ReceiptActions } from '../components/QueueRow';
import { Badge, Banner, Button, CacheNote, Card, Empty, Input, ListItem, Loading, Row, Screen, Segmented, Text, colors } from '../components/ui';
import {
  useCollections, useCommissions, useSettlementPreview, useSettlements, type Collection, type PaymentMode,
} from '../lib/data';
import { useErrorText } from '../lib/errors';
import { localToday, useFmt } from '../lib/format';
import { dec, str, sum } from '../lib/money';
import { useSync } from '../lib/sync';

const statusTone = (s: Collection['status']) => (s === 'POSTED' ? 'green' : s === 'REJECTED' ? 'red' : 'amber');
const total = (c: Collection) => dec(c.amount).plus(dec(c.lateFee));

function daysAgo(n: number) {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return localToday(d);
}

function CollectionRow({ c, open, onPress }: { c: Collection; open: boolean; onPress: () => void }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  return (
    <ListItem
      onPress={onPress}
      title={c.account ? fmt.local(c.account.memberName, c.account.memberNameGu) : '—'}
      subtitle={`${t(`customers.types.${c.accountType}`)} ${c.account?.accountNo ?? ''} · ${t(`common:paymentModes.${c.paymentMode}`)} · ${fmt.dateTime(c.collectedAt)}`}
      right={
        <View style={{ alignItems: 'flex-end', gap: 4 }}>
          <Text weight="semibold">{fmt.money(str(total(c)))}</Text>
          <Badge tone={statusTone(c.status)} label={t(`agents:collectionStatuses.${c.status}`)} />
        </View>
      }
      footer={
        open ? (
          <View style={{ marginTop: 6 }}>
            {c.receiptNo && <Row label={t('queue.receipt')} value={c.receiptNo} />}
            {c.paymentRef && <Row label={t('collect.paymentRef')} value={c.paymentRef} />}
            {dec(c.lateFee).gt(0) && <Row label={t('agents:lateFee')} value={fmt.money(c.lateFee)} />}
            {c.rejectionReason && <Banner tone="red">{c.rejectionReason}</Banner>}
            {c.status === 'POSTED' && c.receiptNo && <ReceiptActions collectionId={c.id} receiptNo={c.receiptNo} />}
          </View>
        ) : null
      }
    />
  );
}

type Range = 'today' | 'week' | 'month';

/** Collections the server has recorded for the agent, with search and receipts. */
export function HistoryScreen() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const errorText = useErrorText();
  const [range, setRange] = useState<Range>('week');
  const [search, setSearch] = useState('');
  const [term, setTerm] = useState('');
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<string | null>(null);
  const from = range === 'today' ? localToday() : daysAgo(range === 'week' ? 6 : 29);
  const q = useCollections({ from, to: localToday(), q: term || undefined, page });
  const data = q.data?.data;
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <View style={{ padding: 16, paddingBottom: 4 }}>
        <Input value={search} onChangeText={setSearch} placeholder={t('history.search')} returnKeyType="search" accessibilityLabel={t('history.search')}
          onSubmitEditing={() => { setTerm(search.trim()); setPage(1); }} onBlur={() => { setTerm(search.trim()); setPage(1); }} style={{ marginBottom: 12 }} />
        <Segmented<Range> value={range} onChange={(r) => { setRange(r); setPage(1); }} options={[
          { key: 'today', label: t('history.today') }, { key: 'week', label: t('history.week') }, { key: 'month', label: t('history.month') },
        ]} />
        {q.error && <Banner tone="red">{errorText(q.error)}</Banner>}
        <CacheNote fromCache={q.data?.fromCache} updatedAt={q.data?.updatedAt} fmt={fmt} />
        {data?.totals && <Row label={t('history.total', { count: data.total })} value={fmt.money(str(dec(data.totals.amount).plus(dec(data.totals.lateFee))))} bold />}
      </View>
      {q.isLoading ? <Loading /> : (
        <FlatList
          data={data?.data ?? []}
          keyExtractor={(c) => c.id}
          refreshing={q.isFetching}
          onRefresh={() => void q.refetch()}
          renderItem={({ item }) => <CollectionRow c={item} open={open === item.id} onPress={() => setOpen(open === item.id ? null : item.id)} />}
          ListEmptyComponent={<Empty text={t('history.none')} />}
          ListFooterComponent={pages > 1 ? (
            <View style={{ flexDirection: 'row', gap: 8, padding: 16, alignItems: 'center' }}>
              <Button style={{ flex: 1 }} variant="secondary" title={t('common.previous')} disabled={page <= 1} onPress={() => setPage(page - 1)} />
              <Text muted>{t('common.pageOf', { page: fmt.num(page), pages: fmt.num(pages) })}</Text>
              <Button style={{ flex: 1 }} variant="secondary" title={t('common.next')} disabled={page >= pages} onPress={() => setPage(page + 1)} />
            </View>
          ) : undefined}
        />
      )}
    </View>
  );
}

const MODES: PaymentMode[] = ['CASH', 'UPI', 'BANK_TRANSFER'];

/** One day's collections: posted, awaiting verification and still on the phone, by payment mode and account type. */
export function ReportScreen() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const errorText = useErrorText();
  const [offset, setOffset] = useState(0);
  const date = daysAgo(offset);
  const q = useCollections({ from: date, to: date, pageSize: 200 });
  const items = useSync((s) => s.items);
  const rows = useMemo(() => q.data?.data.data ?? [], [q.data]);
  const unsent = items.filter((i) => i.payload.valueDate === date && i.status !== 'SYNCED');

  const by = (pred: (c: Collection) => boolean) => {
    const r = rows.filter(pred);
    return { count: r.length, amount: str(r.reduce((s, c) => s.plus(total(c)), new Decimal(0))) };
  };
  const posted = by((c) => c.status === 'POSTED');
  const pending = by((c) => c.status === 'PENDING_VERIFICATION');
  const rejected = by((c) => c.status === 'REJECTED');
  const lateFees = str(sum(rows.filter((c) => c.status !== 'REJECTED').map((c) => c.lateFee)));
  const unsentAmount = str(unsent.reduce((s, i) => s.plus(dec(i.payload.amount)).plus(dec(i.payload.lateFee)), new Decimal(0)));
  const truncated = (q.data?.data.total ?? 0) > rows.length;

  return (
    <Screen onRefresh={() => void q.refetch()} refreshing={q.isFetching}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 12 }}>
        <Button variant="secondary" title={t('report.prevDay')} onPress={() => setOffset(offset + 1)} />
        <Text weight="bold" style={{ flex: 1, textAlign: 'center', fontSize: 17 }}>{fmt.date(date)}</Text>
        <Button variant="secondary" title={t('report.nextDay')} onPress={() => setOffset(offset - 1)} disabled={offset === 0} />
      </View>
      {q.error && <Banner tone="red">{errorText(q.error)}</Banner>}
      <CacheNote fromCache={q.data?.fromCache} updatedAt={q.data?.updatedAt} fmt={fmt} />
      {q.isLoading ? <Loading /> : (
        <>
          <Card title={t('report.summary')}>
            <Row label={t('report.posted', { count: posted.count })} value={fmt.money(posted.amount)} bold />
            <Row label={t('report.awaitingVerification', { count: pending.count })} value={fmt.money(pending.amount)} />
            {rejected.count > 0 && <Row label={t('report.rejected', { count: rejected.count })} value={fmt.money(rejected.amount)} />}
            {unsent.length > 0 && <Row label={t('report.notSent', { count: unsent.length })} value={fmt.money(unsentAmount)} />}
            <Row label={t('report.lateFees')} value={fmt.money(lateFees)} />
          </Card>
          <Card title={t('report.byMode')}>
            {MODES.map((m) => {
              const r = by((c) => c.paymentMode === m && c.status !== 'REJECTED');
              return r.count ? <Row key={m} label={`${t(`common:paymentModes.${m}`)} (${fmt.num(r.count)})`} value={fmt.money(r.amount)} /> : null;
            })}
            {!rows.length && <Text muted>{t('report.none')}</Text>}
          </Card>
          <Card title={t('report.byType')}>
            {(['RD', 'LOAN', 'SAVINGS'] as const).map((k) => {
              const r = by((c) => c.accountType === k && c.status !== 'REJECTED');
              return r.count ? <Row key={k} label={`${t(`customers.types.${k}`)} (${fmt.num(r.count)})`} value={fmt.money(r.amount)} /> : null;
            })}
            {!rows.length && <Text muted>{t('report.none')}</Text>}
          </Card>
          {truncated && <Banner tone="amber">{t('report.truncated', { shown: fmt.num(rows.length) })}</Banner>}
          <Text muted style={{ fontSize: 13 }}>{t('report.note')}</Text>
        </>
      )}
    </Screen>
  );
}

/** End of day: the cash to hand in at the branch (staff record the settlement), and past settlements. */
export function SettlementScreen() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const errorText = useErrorText();
  const preview = useSettlementPreview();
  const history = useSettlements();
  // Select the stored array itself (a stable reference) and filter here: a selector that builds a new array on every
  // call makes the store look changed on each render, which loops ("Maximum update depth exceeded").
  const items = useSync((s) => s.items);
  const unsent = useMemo(() => items.filter((i) => i.status !== 'SYNCED' && i.payload.paymentMode === 'CASH'), [items]);
  const [show, setShow] = useState(false);
  // The spinner follows the pull itself. Reading isFetching of two queries in one condition (the second only read
  // while the first is idle) changes the result fields React Query tracks on each render and loops.
  const [pulling, setPulling] = useState(false);
  const refresh = () => {
    setPulling(true);
    void Promise.allSettled([preview.refetch(), history.refetch()]).finally(() => setPulling(false));
  };
  const p = preview.data?.data;
  return (
    <Screen onRefresh={refresh} refreshing={pulling}>
      {preview.error && <Banner tone="red">{errorText(preview.error)}</Banner>}
      <CacheNote fromCache={preview.data?.fromCache} updatedAt={preview.data?.updatedAt} fmt={fmt} />
      {unsent.length > 0 && <Banner tone="red">{t('settlement.unsentFirst', { count: unsent.length })}</Banner>}
      {preview.isLoading ? <Loading /> : p && (
        <Card title={t('settlement.toHandIn')}>
          <Text weight="bold" style={{ fontSize: 26, color: colors.brand, marginBottom: 4 }}>{fmt.money(p.expected)}</Text>
          <Text muted style={{ marginBottom: 8 }}>{t('settlement.collections', { count: p.count })}</Text>
          {dec(p.shortageOutstanding).gt(0) && <Row label={t('agents:shortageOutstanding')} value={<Text weight="semibold" style={{ color: colors.red }}>{fmt.money(p.shortageOutstanding)}</Text>} />}
          {p.pendingSettlement && (
            <Banner tone="amber">{t('settlement.pending', { no: p.pendingSettlement.settlementNo, amount: fmt.money(p.pendingSettlement.receivedAmount) })}</Banner>
          )}
          <Text muted style={{ fontSize: 13, marginBottom: 8 }}>{t('settlement.howTo')}</Text>
          {p.count > 0 && <Button variant="ghost" title={show ? t('settlement.hideList') : t('settlement.showList')} onPress={() => setShow(!show)} />}
          {show && p.collections.map((c) => (
            <Row key={c.id} label={`${c.receiptNo ?? ''} · ${c.account ? fmt.local(c.account.memberName, c.account.memberNameGu) : ''}`} value={fmt.money(str(total(c)))} />
          ))}
        </Card>
      )}
      <Card title={t('settlement.history')}>
        {history.isLoading && <Loading />}
        {history.data?.data.data.map((s) => (
          <View key={s.id} style={{ paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: colors.bg }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <Text weight="semibold" style={{ flex: 1 }}>{s.settlementNo} · {fmt.date(s.settlementDate)}</Text>
              <Badge tone={s.status === 'SETTLED' ? 'green' : s.status === 'REJECTED' ? 'red' : 'amber'} label={t(`agents:settlementStatuses.${s.status}`)} />
            </View>
            <Row label={t('settlement.expected')} value={fmt.money(s.expectedAmount)} />
            <Row label={t('settlement.received')} value={fmt.money(s.receivedAmount)} />
            {dec(s.shortage).gt(0) && <Row label={t('settlement.shortage')} value={fmt.money(s.shortage)} />}
            {dec(s.excess).gt(0) && <Row label={t('settlement.excess')} value={fmt.money(s.excess)} />}
          </View>
        ))}
        {history.data && !history.data.data.data.length && <Text muted>{t('settlement.none')}</Text>}
      </Card>
    </Screen>
  );
}

export function CommissionScreen() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const errorText = useErrorText();
  const q = useCommissions();
  return (
    <Screen onRefresh={() => void q.refetch()} refreshing={q.isFetching}>
      {q.error && <Banner tone="red">{errorText(q.error)}</Banner>}
      <CacheNote fromCache={q.data?.fromCache} updatedAt={q.data?.updatedAt} fmt={fmt} />
      {q.isLoading && <Loading />}
      {q.data?.data.map((c) => (
        <Card key={c.id} title={`${fmt.date(c.periodStart)} – ${fmt.date(c.periodEnd)}`}
          right={<Badge tone={c.status === 'PAID' ? 'green' : c.status === 'REJECTED' ? 'red' : 'amber'} label={t(`agents:commissionStatuses.${c.status}`)} />}>
          <Row label={t('commission.collection', { count: c.transactionCount })} value={fmt.money(c.totalCollection)} />
          <Row label={t('commission.earned')} value={fmt.money(c.commission)} bold />
          {dec(c.shortageRecovered).gt(0) && <Row label={t('commission.shortageRecovered')} value={fmt.money(c.shortageRecovered)} />}
          {c.status === 'PAID' && <Row label={t('commission.paid', { date: fmt.date(c.paidDate) })} value={fmt.money(c.paidAmount)} />}
        </Card>
      ))}
      {q.data && !q.data.data.length && <Empty text={t('commission.none')} />}
    </Screen>
  );
}
