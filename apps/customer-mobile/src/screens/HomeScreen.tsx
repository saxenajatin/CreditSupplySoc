import { View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Banner, Card, ErrorView, ListItem, Loading, Row, Screen, SectionTitle, Text, colors } from '../components/ui';
import { MATURITY_WINDOW_DAYS } from '../lib/config';
import { useAccounts, type Accounts } from '../lib/data';
import { useErrorText } from '../lib/errors';
import { useFmt } from '../lib/format';
import { localToday, upcomingMaturities } from '../lib/logic';
import { useSession } from '../lib/session';
import type { TabProps } from '../navigation';

export function maturitiesOf(a: Accounts, windowDays: number) {
  return upcomingMaturities(
    a.rd.map((r) => ({ id: r.id, accountNo: r.accountNo, status: r.status, maturityDate: r.maturityDate, amount: r.projectedMaturity })),
    a.fd.map((r) => ({ id: r.id, accountNo: r.accountNo, status: r.status, maturityDate: r.maturityDate, amount: r.maturityAmount })),
    a.asOf ?? localToday(),
    windowDays,
  );
}

export function HomeScreen({ navigation }: TabProps<'Home'>) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const errorText = useErrorText();
  const me = useSession((s) => s.me);
  const q = useAccounts();
  const a = q.data;
  const overdueRd = a?.rd.filter((r) => r.status === 'ACTIVE' && r.overdueInstallments > 0) ?? [];
  const overdueLoans = a?.loans.filter((l) => l.status === 'ACTIVE' && l.dpd > 0) ?? [];
  const maturities = a ? maturitiesOf(a, MATURITY_WINDOW_DAYS) : [];
  const links = [
    { key: 'Receipts', label: t('customer:more.receipts') },
    { key: 'Statement', label: t('customer:more.statement') },
    { key: 'NewRequest', label: t('customer:requests.new') },
    { key: 'Support', label: t('customer:more.support') },
  ] as const;
  return (
    <Screen refreshing={q.isRefetching} onRefresh={() => void q.refetch()}>
      <Text muted>{t('customer:home.greeting')}</Text>
      <Text weight="bold" style={{ fontSize: 22, marginBottom: 12 }}>{fmt.local(me?.user.fullName, me?.user.fullNameGu)}</Text>
      {q.isLoading && <Loading />}
      {q.error && <ErrorView message={errorText(q.error)} retry={() => void q.refetch()} retryLabel={t('customer:common.retry')} />}
      {a && (
        <>
          <Card title={t('customer:home.summary')}>
            <Row label={t('customer:home.totalDeposits')} value={fmt.money(a.totals.deposits)} bold />
            <Row label={t('terms:savingsAccount')} value={fmt.money(a.totals.savings)} />
            <Row label={t('terms:recurringDeposit')} value={fmt.money(a.totals.rd)} />
            <Row label={t('terms:fixedDeposit')} value={fmt.money(a.totals.fd)} />
            <View style={{ height: 1, backgroundColor: colors.border, marginVertical: 6 }} />
            <Row label={t('customer:home.loanOutstanding')} value={fmt.money(a.totals.loans)} bold />
            <Row label={t('customer:home.shareCapital')} value={`${fmt.money(a.shares.amount)} (${t('customer:home.shareCount', { shares: a.shares.shares })})`} />
            <Text muted style={{ fontSize: 12, marginTop: 6 }}>{t('customer:home.asOf', { date: fmt.date(a.asOf) })}</Text>
          </Card>

          {overdueRd.map((r) => (
            <Banner key={r.id} tone="amber">{t('customer:home.rdOverdue', { accountNo: r.accountNo, installments: r.overdueInstallments })}</Banner>
          ))}
          {overdueLoans.map((l) => (
            <Banner key={l.id} tone="red">{t('customer:home.loanOverdue', { accountNo: l.accountNo, days: l.dpd })}</Banner>
          ))}

          {maturities.length > 0 && (
            <Card title={t('customer:maturity.title')}>
              {maturities.slice(0, 3).map((m) => (
                <Row key={m.id}
                  label={`${t(m.type === 'RD' ? 'terms:recurringDeposit' : 'terms:fixedDeposit')} ${m.accountNo ?? ''}`}
                  value={<View style={{ alignItems: 'flex-end' }}>
                    <Text weight="semibold">{fmt.money(m.amount)}</Text>
                    <Text muted style={{ fontSize: 12 }}>{m.daysLeft > 0 ? t('customer:maturity.inDays', { days: m.daysLeft, date: fmt.date(m.maturityDate) }) : t('customer:maturity.matured', { date: fmt.date(m.maturityDate) })}</Text>
                  </View>} />
              ))}
              {maturities.length > 3 && <ListItem title={t('customer:common.seeAll')} onPress={() => navigation.navigate('Maturities')} />}
            </Card>
          )}
        </>
      )}
      <SectionTitle>{t('customer:home.quickLinks')}</SectionTitle>
      <View style={{ borderRadius: 10, overflow: 'hidden' }}>
        {links.map((l) => <ListItem key={l.key} title={l.label} onPress={() => navigation.navigate(l.key)} right={<Text muted>›</Text>} />)}
      </View>
    </Screen>
  );
}
