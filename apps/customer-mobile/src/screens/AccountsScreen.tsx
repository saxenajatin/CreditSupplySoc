import { View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Empty, ErrorView, ListItem, Loading, Screen, SectionTitle, Text } from '../components/ui';
import { useAccounts } from '../lib/data';
import { useErrorText } from '../lib/errors';
import { useFmt } from '../lib/format';
import type { TabProps } from '../navigation';
import { StatusBadge } from './shared';

/** All the member's accounts by type; closed ones stay listed (their statements and certificates remain available). */
export function AccountsScreen({ navigation }: TabProps<'Accounts'>) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const errorText = useErrorText();
  const q = useAccounts();
  const a = q.data;
  const amount = (v: string, status: string, ns: 'savings' | 'rd' | 'fd' | 'loans') => (
    <View style={{ alignItems: 'flex-end', gap: 4 }}>
      <Text weight="semibold">{fmt.money(v)}</Text>
      <StatusBadge ns={ns} status={status} />
    </View>
  );
  const none = a && !a.savings.length && !a.rd.length && !a.fd.length && !a.loans.length;
  return (
    <Screen refreshing={q.isRefetching} onRefresh={() => void q.refetch()}>
      {q.isLoading && <Loading />}
      {q.error && <ErrorView message={errorText(q.error)} retry={() => void q.refetch()} retryLabel={t('customer:common.retry')} />}
      {none && <Empty text={t('customer:accounts.none')} />}
      {a && a.savings.length > 0 && (
        <>
          <SectionTitle>{t('terms:savingsAccount')}</SectionTitle>
          {a.savings.map((r) => (
            <ListItem key={r.id} title={r.accountNo} subtitle={fmt.local(r.scheme.name, r.scheme.nameGu)} right={amount(r.balance, r.status, 'savings')}
              onPress={() => navigation.navigate('Savings', { id: r.id })} />
          ))}
        </>
      )}
      {a && a.rd.length > 0 && (
        <>
          <SectionTitle>{t('terms:recurringDeposit')}</SectionTitle>
          {a.rd.map((r) => (
            <ListItem key={r.id} title={r.accountNo}
              subtitle={`${fmt.local(r.scheme.name, r.scheme.nameGu)} · ${t('customer:accounts.installmentsPaid', { paid: r.paidInstallments, total: r.installmentCount })}`}
              right={amount(r.balance, r.status, 'rd')} onPress={() => navigation.navigate('Rd', { id: r.id })} />
          ))}
        </>
      )}
      {a && a.fd.length > 0 && (
        <>
          <SectionTitle>{t('terms:fixedDeposit')}</SectionTitle>
          {a.fd.map((r) => (
            <ListItem key={r.id} title={r.accountNo}
              subtitle={`${fmt.local(r.scheme.name, r.scheme.nameGu)} · ${t('customer:accounts.maturesOn', { date: fmt.date(r.maturityDate) })}`}
              right={amount(r.principal, r.status, 'fd')} onPress={() => navigation.navigate('Fd', { id: r.id })} />
          ))}
        </>
      )}
      {a && a.loans.length > 0 && (
        <>
          <SectionTitle>{t('terms:loan')}</SectionTitle>
          {a.loans.map((r) => (
            <ListItem key={r.id} title={r.accountNo}
              subtitle={`${fmt.local(r.product.name, r.product.nameGu)} · ${t('customer:accounts.outstanding')}`}
              right={amount(r.principalOutstanding, r.status, 'loans')} onPress={() => navigation.navigate('Loan', { id: r.id })} />
          ))}
        </>
      )}
      {a && (
        <>
          <SectionTitle>{t('customer:shares.title')}</SectionTitle>
          <ListItem title={t('customer:shares.title')} subtitle={t('customer:home.shareCount', { shares: a.shares.shares })}
            right={<Text weight="semibold">{fmt.money(a.shares.amount)}</Text>} onPress={() => navigation.navigate('Shares')} />
        </>
      )}
    </Screen>
  );
}
