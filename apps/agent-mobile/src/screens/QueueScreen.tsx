import { useMemo, useState } from 'react';
import Decimal from 'decimal.js';
import { FlatList, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { QueueRow, ReceiptActions, confirm, useQueueStatus } from '../components/QueueRow';
import { Banner, Button, Card, Empty, Row, Screen, Segmented, Text, colors } from '../components/ui';
import { useErrorText, useQueueErrorText } from '../lib/errors';
import { useFmt } from '../lib/format';
import { itemTotal, str } from '../lib/money';
import { engine, syncNow, useSync } from '../lib/sync';
import type { StackProps, TabProps } from '../navigation';
import { SyncBanner } from './HomeScreen';

type View_ = 'pending' | 'synced' | 'failed';

/** The offline queue: what is waiting on the phone, what the server acknowledged, what it refused. */
export function QueueScreen({ navigation }: TabProps<'Queue'>) {
  const { t } = useTranslation();
  const { items, counts, syncing } = useSync();
  const [view, setView] = useState<View_>(counts.failed > 0 ? 'failed' : 'pending');
  const rows = useMemo(() => {
    const pick = { pending: ['PENDING', 'SYNCING'], synced: ['SYNCED'], failed: ['FAILED'] }[view];
    return items.filter((i) => pick.includes(i.status)).sort((a, b) => (view === 'pending' ? a.createdAt - b.createdAt : b.updatedAt - a.updatedAt));
  }, [items, view]);
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <View style={{ padding: 16, paddingBottom: 4 }}>
        <SyncBanner />
        <Segmented<View_> value={view} onChange={setView} options={[
          { key: 'pending', label: t('queue.tabs.pending', { count: counts.pending + counts.syncing }) },
          { key: 'synced', label: t('queue.tabs.synced', { count: counts.synced }) },
          { key: 'failed', label: t('queue.tabs.failed', { count: counts.failed }) },
        ]} />
        {view === 'pending' && rows.length > 0 && <Button title={t('sync.syncNow')} loading={syncing} onPress={() => void syncNow(true)} style={{ marginBottom: 12 }} />}
        {view === 'synced' && <Text muted style={{ fontSize: 13, marginBottom: 8 }}>{t('queue.syncedNote')}</Text>}
      </View>
      <FlatList
        data={rows}
        keyExtractor={(i) => i.id}
        renderItem={({ item }) => <QueueRow item={item} onPress={() => navigation.navigate('QueueItem', { id: item.id })} />}
        ListEmptyComponent={<Empty text={t(`queue.empty.${view}`)} />}
      />
    </View>
  );
}

export function QueueItemScreen({ route, navigation }: StackProps<'QueueItem'>) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const errorText = useErrorText();
  const reasonText = useQueueErrorText();
  const item = useSync((s) => s.items.find((i) => i.id === route.params.id));
  const status = useQueueStatus();
  const [error, setError] = useState<string | null>(null);
  if (!item) return <Screen><Empty text={t('queue.notFound')} /></Screen>;
  const st = status(item);
  const p = item.payload;
  const act = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(errorText(e));
    }
  };
  const reason = item.status === 'SYNCED' ? null : reasonText(item.lastError);
  return (
    <Screen>
      <Card title={fmt.local(item.display.memberName, item.display.memberNameGu)}>
        <Row label={t('queue.statusLabel')} value={st.label} bold />
        {reason && <Banner tone={item.status === 'FAILED' ? 'red' : 'amber'}>{reason}</Banner>}
        {item.display.memberNo && <Row label={t('queue.memberNo')} value={item.display.memberNo} />}
        <Row label={t(`customers.types.${p.accountType}`)} value={item.display.accountNo ?? '—'} />
        {item.display.product && <Row label={t('queue.product')} value={item.display.product} />}
        <Row label={t('collect.amount')} value={fmt.money(p.amount)} />
        {p.accountType === 'RD' && <Row label={t('agents:lateFee')} value={fmt.money(p.lateFee)} />}
        <Row label={t('collect.total')} value={fmt.money(str(itemTotal(item)))} bold />
        <Row label={t('collect.paymentMode')} value={t(`common:paymentModes.${p.paymentMode}`)} />
        {p.paymentRef && <Row label={t('collect.paymentRef')} value={p.paymentRef} />}
        {p.remarks && <Row label={t('collect.remarks')} value={p.remarks} />}
        <Row label={t('queue.valueDate')} value={fmt.date(p.valueDate)} />
        <Row label={t('queue.recordedAt')} value={fmt.dateTime(item.createdAt)} />
        <Row label={t('collect.signature')} value={p.signature ? t('collect.signed') : t('collect.notSigned')} />
        <Row label={t('queue.attempts')} value={fmt.num(item.attempts)} />
        {item.result?.receiptNo && <Row label={t('queue.receipt')} value={item.result.receiptNo} />}
        {item.result?.postedAt && <Row label={t('queue.postedAt')} value={fmt.dateTime(item.result.postedAt)} />}
        <Text muted style={{ fontSize: 12, marginTop: 8 }} selectable>{t('queue.txnId', { id: item.id })}</Text>
      </Card>
      {item.result?.status === 'PENDING_VERIFICATION' && <Banner tone="amber">{t('collect.digitalPending')}</Banner>}
      {item.result?.status === 'POSTED' && item.result.receiptNo && <ReceiptActions collectionId={item.result.collectionId} receiptNo={item.result.receiptNo} />}
      {error && <Banner tone="red">{error}</Banner>}
      {item.status === 'FAILED' && (
        <View style={{ gap: 8, marginTop: 8 }}>
          <Button title={t('queue.edit')} onPress={() => navigation.navigate('EditCollection', { id: item.id })} />
          <Button variant="secondary" title={t('queue.retry')} onPress={() => void act(async () => { await engine.retry(item.id); await syncNow(true); })} />
          <Button variant="danger" title={t('queue.discard')}
            onPress={() => confirm(t('queue.discardTitle'), t('queue.discardText'), t('queue.discard'), t('common.cancel'),
              () => void act(async () => { await engine.discard(item.id); navigation.goBack(); }))} />
        </View>
      )}
      {item.status === 'PENDING' && <Button style={{ marginTop: 8 }} title={t('sync.syncNow')} onPress={() => void syncNow(true)} />}
    </Screen>
  );
}

/** After saving: the collections just recorded, with their live status and receipts once posted. */
export function CollectDoneScreen({ route, navigation }: StackProps<'CollectDone'>) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const all = useSync((s) => s.items);
  const syncing = useSync((s) => s.syncing);
  const online = useSync((s) => s.online);
  const items = all.filter((i) => route.params.ids.includes(i.id));
  const total = items.reduce((s, i) => s.plus(itemTotal(i)), new Decimal(0));
  const allPosted = items.length > 0 && items.every((i) => i.status === 'SYNCED' && i.result?.status === 'POSTED');
  const waiting = items.some((i) => i.status === 'PENDING' || i.status === 'SYNCING');
  return (
    <Screen>
      {allPosted ? <Banner tone="green">{t('done.posted')}</Banner>
        : waiting ? <Banner tone="amber">{online === false ? t('done.savedOffline') : t('done.sending')}</Banner>
          : <Banner tone="blue">{t('done.checkEach')}</Banner>}
      <Card title={t('done.title')} right={<Text weight="bold">{fmt.money(str(total))}</Text>}>
        {items.map((i) => (
          <View key={i.id} style={{ marginHorizontal: -14 }}>
            <QueueRow item={i} onPress={() => navigation.navigate('QueueItem', { id: i.id })} />
            {i.result?.status === 'POSTED' && i.result.receiptNo && (
              <View style={{ paddingHorizontal: 14, paddingBottom: 8 }}><ReceiptActions collectionId={i.result.collectionId} receiptNo={i.result.receiptNo} /></View>
            )}
          </View>
        ))}
      </Card>
      {waiting && <Button variant="secondary" title={t('sync.syncNow')} loading={syncing} onPress={() => void syncNow(true)} style={{ marginBottom: 8 }} />}
      <Button title={t('done.next')} onPress={() => navigation.navigate('Tabs', { screen: 'Customers' })} />
    </Screen>
  );
}
