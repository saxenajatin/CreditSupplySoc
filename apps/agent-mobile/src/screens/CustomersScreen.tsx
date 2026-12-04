import { useMemo, useState } from 'react';
import { FlatList, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Badge, Banner, CacheNote, Empty, Input, ListItem, Loading, Segmented, Text, colors } from '../components/ui';
import { useAccounts, type AccountType } from '../lib/data';
import { useErrorText } from '../lib/errors';
import { localToday, useFmt } from '../lib/format';
import { dec } from '../lib/money';
import { groupByMember } from '../lib/accounts';
import { useSync } from '../lib/sync';
import type { TabProps } from '../navigation';

type Filter = 'due' | 'all';
type TypeFilter = 'ALL' | AccountType;

export function CustomersScreen({ navigation }: TabProps<'Customers'>) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const errorText = useErrorText();
  const q = useAccounts();
  const items = useSync((s) => s.items);
  const [filter, setFilter] = useState<Filter>('due');
  const [type, setType] = useState<TypeFilter>('ALL');
  const [search, setSearch] = useState('');

  // Accounts already collected today on this phone (sent or not): shown so the agent does not collect twice.
  const collectedToday = useMemo(() => {
    const today = localToday();
    return new Set(items.filter((i) => i.payload.valueDate === today && i.status !== 'FAILED').map((i) => i.payload.accountId));
  }, [items]);

  const groups = useMemo(() => {
    const term = search.trim().toLowerCase();
    const rows = (q.data?.data ?? []).filter((a) => type === 'ALL' || a.accountType === type);
    return groupByMember(rows)
      .filter((g) => filter === 'all' || dec(g.due).gt(0))
      .filter((g) => !term || [g.memberName, g.memberNameGu, g.memberNo, ...g.accounts.map((a) => a.account?.accountNo)].some((v) => v?.toLowerCase().includes(term)))
      .sort((a, b) => (filter === 'due' ? dec(b.due).cmp(dec(a.due)) : 0) || a.memberName.localeCompare(b.memberName));
  }, [q.data, filter, type, search]);

  if (q.isLoading) return <Loading />;
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <View style={{ padding: 16, paddingBottom: 4 }}>
        {q.error && <Banner tone="red">{errorText(q.error)}</Banner>}
        <CacheNote fromCache={q.data?.fromCache} updatedAt={q.data?.updatedAt} fmt={fmt} />
        <Input value={search} onChangeText={setSearch} placeholder={t('customers.search')} autoCorrect={false} style={{ marginBottom: 12 }} accessibilityLabel={t('customers.search')} />
        <Segmented<Filter> value={filter} onChange={setFilter} options={[{ key: 'due', label: t('customers.dueToday') }, { key: 'all', label: t('customers.all') }]} />
        <Segmented<TypeFilter> value={type} onChange={setType} options={[
          { key: 'ALL', label: t('customers.allTypes') }, { key: 'RD', label: t('customers.types.RD') }, { key: 'LOAN', label: t('customers.types.LOAN') }, { key: 'SAVINGS', label: t('customers.types.SAVINGS') },
        ]} />
      </View>
      <FlatList
        data={groups}
        keyExtractor={(g) => g.memberId}
        refreshing={q.isFetching}
        onRefresh={() => void q.refetch()}
        ListEmptyComponent={<Empty text={filter === 'due' ? t('customers.noneDue') : t('customers.none')} />}
        renderItem={({ item: g }) => {
          const done = g.accounts.some((a) => collectedToday.has(a.accountId));
          return (
            <ListItem
              onPress={() => navigation.navigate('Collect', { memberId: g.memberId })}
              title={fmt.local(g.memberName, g.memberNameGu)}
              subtitle={[g.memberNo, ...g.accounts.map((a) => `${t(`customers.types.${a.accountType}`)} ${a.account?.accountNo ?? ''}`)].filter(Boolean).join(' · ')}
              right={
                <View style={{ alignItems: 'flex-end', gap: 4 }}>
                  {dec(g.due).gt(0) ? <Text weight="semibold" style={{ color: colors.amber }}>{fmt.money(g.due)}</Text> : <Text muted>{t('customers.nothingDue')}</Text>}
                  {done && <Badge tone="green" label={t('customers.collectedToday')} />}
                </View>
              }
            />
          );
        }}
      />
    </View>
  );
}
