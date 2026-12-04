import { useMemo } from 'react';
import { View } from 'react-native';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Badge, Banner, Button, CacheNote, Card, Loading, Row, Screen, Text, Title, colors } from '../components/ui';
import { api } from '../lib/api';
import { useAccounts, useAgent } from '../lib/data';
import { useErrorText } from '../lib/errors';
import { useFmt } from '../lib/format';
import { dec, str, sum, unsentTotals } from '../lib/money';
import { useSession } from '../lib/session';
import { syncNow, useSync } from '../lib/sync';
import type { TabProps } from '../navigation';

/** Sync state in one line, shared by Home and the queue. */
export function SyncBanner({ onOpen }: { onOpen?: () => void }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const { counts, online, syncing, lastRun, authRequired } = useSync();
  const unsent = counts.pending + counts.syncing;
  if (authRequired) return <Banner tone="red">{t('queue.waitingSignIn')}</Banner>;
  if (counts.failed > 0) {
    return <Banner tone="red" action={onOpen && <Button variant="ghost" title={t('common.open')} onPress={onOpen} />}>{t('sync.failed', { count: counts.failed })}</Banner>;
  }
  if (unsent > 0) {
    return (
      <Banner tone="amber" action={<Button variant="ghost" title={t('sync.syncNow')} loading={syncing} onPress={() => void syncNow(true)} />}>
        {online === false ? t('sync.offlineWaiting', { count: unsent }) : t('sync.waiting', { count: unsent })}
      </Banner>
    );
  }
  if (online === false) return <Banner tone="amber">{t('sync.offline')}</Banner>;
  return <Banner tone="green">{lastRun ? t('sync.allSentAt', { time: fmt.dateTime(lastRun) }) : t('sync.allSent')}</Banner>;
}

export function HomeScreen({ navigation }: TabProps<'Home'>) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const errorText = useErrorText();
  const qc = useQueryClient();
  const agentQ = useAgent();
  const accountsQ = useAccounts();
  const items = useSync((s) => s.items);
  const sessionOffline = useSession((s) => s.offline);
  const unsent = useMemo(() => unsentTotals(items), [items]);

  const attendance = useMutation({
    mutationFn: (kind: 'in' | 'out') => api.post(`/agents/me/check-${kind}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['agent'] }),
  });

  const refresh = () => {
    void qc.invalidateQueries();
    void syncNow(true);
  };

  if (agentQ.isLoading) return <Loading />;
  if (agentQ.error || !agentQ.data) {
    return <Screen onRefresh={refresh}><Banner tone="red">{errorText(agentQ.error)}</Banner><Button title={t('common.retry')} onPress={refresh} /></Screen>;
  }
  const { data: agent, fromCache, updatedAt } = agentQ.data;
  const today = agent.todaysCollections;
  const posted = today.filter((c) => c.status === 'POSTED');
  const pending = today.filter((c) => c.status === 'PENDING_VERIFICATION');
  const dueToday = (accountsQ.data?.data ?? []).filter((a) => a.due && dec(a.due.dueAmount).gt(0));
  const heldWithUnsent = dec(agent.cashHeld).plus(dec(unsent.cash));
  const overLimit = agent.cashLimit !== null && heldWithUnsent.gt(dec(agent.cashLimit));
  const att = agent.attendance;

  return (
    <Screen onRefresh={refresh} refreshing={agentQ.isFetching}>
      <Title style={{ marginBottom: 0 }}>{fmt.local(agent.user.fullName, agent.user.fullNameGu)}</Title>
      <Text muted style={{ marginBottom: 12 }}>{agent.agentCode} · {fmt.local(agent.branch.name, agent.branch.nameGu)} · {fmt.date(agent.today)}</Text>
      <CacheNote fromCache={fromCache || sessionOffline} updatedAt={updatedAt} fmt={fmt} />
      <SyncBanner onOpen={() => navigation.navigate('Queue')} />

      <Card title={t('home.attendance')} right={att ? <Badge tone={att.checkOutAt ? 'slate' : 'green'} label={t(`agents:attendanceStatuses.${att.status}`)} /> : null}>
        {att?.checkInAt && <Row label={t('home.checkedIn')} value={fmt.dateTime(att.checkInAt)} />}
        {att?.checkOutAt && <Row label={t('home.checkedOut')} value={fmt.dateTime(att.checkOutAt)} />}
        {attendance.error && <Banner tone="red">{errorText(attendance.error)}</Banner>}
        {!att?.checkInAt && <Button title={t('home.checkIn')} loading={attendance.isPending} disabled={fromCache} onPress={() => attendance.mutate('in')} />}
        {att?.checkInAt && !att.checkOutAt && <Button variant="secondary" title={t('home.checkOut')} loading={attendance.isPending} disabled={fromCache} onPress={() => attendance.mutate('out')} />}
      </Card>

      <Card title={t('home.today')}>
        <Row label={t('home.posted', { count: posted.reduce((n, c) => n + c.count, 0) })} value={fmt.money(str(sum(posted.map((c) => c.amount))))} />
        {pending.length > 0 && (
          <Row label={t('home.awaitingVerification', { count: pending.reduce((n, c) => n + c.count, 0) })} value={fmt.money(str(sum(pending.map((c) => c.amount))))} />
        )}
        {unsent.count > 0 && <Row label={t('home.notSent', { count: unsent.count })} value={fmt.money(unsent.amount)} />}
        <View style={{ flexDirection: 'row', gap: 8, marginTop: 8 }}>
          <Button style={{ flex: 1 }} title={t('home.collect')} onPress={() => navigation.navigate('Customers')} />
          <Button style={{ flex: 1 }} variant="secondary" title={t('home.dailyReport')} onPress={() => navigation.navigate('Report')} />
        </View>
      </Card>

      <Card title={t('home.cash')}>
        <Row label={t('home.cashHeld')} value={fmt.money(agent.cashHeld)} bold />
        {unsent.count > 0 && dec(unsent.cash).gt(0) && <Row label={t('home.cashNotSent')} value={fmt.money(unsent.cash)} />}
        <Row label={t('agents:cashLimit')} value={agent.cashLimit ? fmt.money(agent.cashLimit) : t('agents:noLimit')} />
        {overLimit && <Banner tone="red">{t('home.overLimit')}</Banner>}
        {dec(agent.shortageOutstanding).gt(0) && <Row label={t('agents:shortageOutstanding')} value={<Text weight="semibold" style={{ color: colors.red }}>{fmt.money(agent.shortageOutstanding)}</Text>} />}
        {agent.pendingSettlement && <Banner tone="amber">{t('home.settlementAwaiting', { no: agent.pendingSettlement.settlementNo, amount: fmt.money(agent.pendingSettlement.expectedAmount) })}</Banner>}
        <Button variant="secondary" title={t('home.settlement')} onPress={() => navigation.navigate('Settlement')} />
      </Card>

      <Card title={t('home.dueToday')}>
        <Row label={t('home.accountsDue', { count: dueToday.length })} value={fmt.money(str(sum(dueToday.map((a) => a.due?.dueAmount))))} />
        <Row label={t('agents:allocatedAccounts')} value={fmt.num(agent.allocatedAccounts)} />
        {agent.pendingDigital > 0 && <Row label={t('agents:pendingDigital')} value={fmt.num(agent.pendingDigital)} />}
      </Card>
    </Screen>
  );
}
