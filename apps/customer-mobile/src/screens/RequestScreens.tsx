import { useMemo, useState } from 'react';
import { View } from 'react-native';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import * as Crypto from 'expo-crypto';
import { CLOSABLE_ACCOUNT_TYPES, SERVICE_REQUEST_TYPES, formErrorMap, serviceRequestCreateSchema } from '@cssl/shared-validation';
import { Badge, Banner, Button, Card, Empty, ErrorView, Field, Input, ListItem, Loading, Row, Screen, SectionTitle, Text, colors } from '../components/ui';
import { api } from '../lib/api';
import { useAccounts, useRequest, useRequests, type ServiceRequest, type ServiceRequestDetail } from '../lib/data';
import { useErrorText } from '../lib/errors';
import { useFmt } from '../lib/format';
import { CLOSED_REQUEST, requestTone } from '../lib/logic';
import type { RequestPrefill, StackProps, TabProps } from '../navigation';
import { confirm, usePeriod, useSubmit } from './shared';

type RequestType = (typeof SERVICE_REQUEST_TYPES)[number];
type AccountType = 'SAVINGS' | 'RD' | 'FD' | 'LOAN';
const NEEDS_ACCOUNT: RequestType[] = ['ACCOUNT_CLOSURE', 'STATEMENT_COPY'];
const CLOSABLE_STATUS = ['ACTIVE', 'FROZEN', 'MATURED'];
const TYPE_TERMS: Record<AccountType, string> = { SAVINGS: 'terms:savingsAccount', RD: 'terms:recurringDeposit', FD: 'terms:fixedDeposit', LOAN: 'terms:loan' };

export function RequestsScreen({ navigation }: TabProps<'Requests'>) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const errorText = useErrorText();
  const q = useRequests();
  const row = (r: ServiceRequest) => (
    <ListItem key={r.id} title={r.subject}
      subtitle={`${r.requestNo} · ${t(`serviceRequests:types.${r.requestType}`)}${r.accountNo ? ` · ${r.accountNo}` : ''}\n${fmt.dateTime(r.updatedAt)}`}
      right={<Badge tone={requestTone(r.status)} label={t(`serviceRequests:statuses.${r.status}`)} />}
      onPress={() => navigation.navigate('Request', { id: r.id })} />
  );
  const open = q.data?.filter((r) => !CLOSED_REQUEST.includes(r.status)) ?? [];
  const closed = q.data?.filter((r) => CLOSED_REQUEST.includes(r.status)) ?? [];
  return (
    <Screen refreshing={q.isRefetching} onRefresh={() => void q.refetch()}>
      <Button title={t('customer:requests.new')} onPress={() => navigation.navigate('NewRequest')} />
      <Text muted style={{ fontSize: 12, marginVertical: 8 }}>{t('customer:requests.hint')}</Text>
      {q.isLoading && <Loading />}
      {q.error && <ErrorView message={errorText(q.error)} retry={() => void q.refetch()} retryLabel={t('customer:common.retry')} />}
      {q.data && !q.data.length && <Empty text={t('customer:requests.none')} />}
      {open.length > 0 && <SectionTitle>{t('customer:requests.open')}</SectionTitle>}
      {open.map(row)}
      {closed.length > 0 && <SectionTitle>{t('customer:requests.closed')}</SectionTitle>}
      {closed.map(row)}
    </Screen>
  );
}

/** Raise a request: support, complaint, closure of an account or a statement copy. The society acts on it. */
export function NewRequestScreen({ route, navigation }: StackProps<'NewRequest'>) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const qc = useQueryClient();
  const prefill: RequestPrefill = route.params ?? {};
  const [type, setType] = useState<RequestType>(prefill.requestType ?? 'SUPPORT');
  const [account, setAccount] = useState<{ type: AccountType; id: string } | null>(
    prefill.accountType && prefill.accountId ? { type: prefill.accountType, id: prefill.accountId } : null,
  );
  const [subject, setSubject] = useState('');
  const [description, setDescription] = useState('');
  // One key per form: a double tap or a retry after a lost answer never raises the request twice.
  const [idemKey] = useState(() => Crypto.randomUUID());
  const { range, picker } = usePeriod('fy');
  const accounts = useAccounts();
  const { busy, error, setError, run } = useSubmit();

  const choices = useMemo(() => {
    const a = accounts.data;
    if (!a) return [];
    const all = [
      ...a.savings.map((r) => ({ type: 'SAVINGS' as const, id: r.id, no: r.accountNo, status: r.status })),
      ...a.rd.map((r) => ({ type: 'RD' as const, id: r.id, no: r.accountNo, status: r.status })),
      ...a.fd.map((r) => ({ type: 'FD' as const, id: r.id, no: r.accountNo, status: r.status })),
      ...a.loans.map((r) => ({ type: 'LOAN' as const, id: r.id, no: r.accountNo, status: r.status })),
    ];
    return type === 'ACCOUNT_CLOSURE'
      ? all.filter((r) => (CLOSABLE_ACCOUNT_TYPES as readonly string[]).includes(r.type) && CLOSABLE_STATUS.includes(r.status))
      : all;
  }, [accounts.data, type]);
  const needsAccount = NEEDS_ACCOUNT.includes(type);
  const chosen = needsAccount && account && choices.some((c) => c.id === account.id) ? account : null;

  const submit = () => {
    const body = {
      requestType: type,
      accountType: chosen?.type ?? null,
      accountId: chosen?.id ?? null,
      fromDate: type === 'STATEMENT_COPY' ? range.from : null,
      toDate: type === 'STATEMENT_COPY' ? range.to : null,
      subject: subject.trim(),
      description: description.trim(),
    };
    const parsed = serviceRequestCreateSchema.safeParse(body, { errorMap: formErrorMap });
    if (!parsed.success) {
      return setError([...new Set(parsed.error.issues.map((i) => t(i.message.includes(':') ? i.message : `validation:${i.message}`)))].join('\n'));
    }
    void run(async () => {
      const created = await api.post<{ id: string }>('/customers/me/service-requests', parsed.data, idemKey);
      await qc.invalidateQueries({ queryKey: ['requests'] });
      navigation.replace('Request', { id: created.id });
    });
  };

  return (
    <Screen>
      {error && <Banner tone="red">{error}</Banner>}
      <SectionTitle>{t('customer:requests.type')}</SectionTitle>
      <View style={{ borderRadius: 10, overflow: 'hidden', marginBottom: 12 }}>
        {SERVICE_REQUEST_TYPES.map((k) => (
          <ListItem key={k} title={t(`serviceRequests:types.${k}`)} subtitle={t(`customer:requests.typeHints.${k}`)}
            right={<Text weight="bold" style={{ color: type === k ? colors.brand : colors.border, fontSize: 20 }}>{type === k ? '●' : '○'}</Text>}
            onPress={() => setType(k)} />
        ))}
      </View>

      {needsAccount && (
        <>
          <SectionTitle>{t('customer:requests.account')}</SectionTitle>
          {accounts.isLoading && <Loading />}
          {accounts.data && !choices.length && <Banner tone="amber">{t('customer:requests.noAccounts')}</Banner>}
          <View style={{ borderRadius: 10, overflow: 'hidden', marginBottom: 12 }}>
            {choices.map((c) => (
              <ListItem key={c.id} title={c.no} subtitle={t(TYPE_TERMS[c.type])}
                right={<Text weight="bold" style={{ color: chosen?.id === c.id ? colors.brand : colors.border, fontSize: 20 }}>{chosen?.id === c.id ? '●' : '○'}</Text>}
                onPress={() => setAccount({ type: c.type, id: c.id })} />
            ))}
          </View>
        </>
      )}
      {type === 'STATEMENT_COPY' && (
        <Card title={t('customer:requests.period')}>
          {picker}
          <Text>{t('customer:statement.period', { from: fmt.date(range.from), to: fmt.date(range.to) })}</Text>
        </Card>
      )}
      {type === 'ACCOUNT_CLOSURE' && <Banner tone="amber">{t('customer:requests.closureNote')}</Banner>}

      <Card>
        <Field label={t('serviceRequests:subject')} required>
          <Input value={subject} onChangeText={setSubject} maxLength={150} />
        </Field>
        <Field label={t('serviceRequests:description')} required>
          <Input value={description} onChangeText={setDescription} maxLength={2000} multiline numberOfLines={5} style={{ minHeight: 110, textAlignVertical: 'top', paddingTop: 10 }} />
        </Field>
        <Button title={t('customer:requests.submit')} onPress={submit} loading={busy} disabled={!subject.trim() || !description.trim() || (needsAccount && !chosen)} />
      </Card>
    </Screen>
  );
}

export function RequestScreen({ route }: StackProps<'Request'>) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const errorText = useErrorText();
  const qc = useQueryClient();
  const { id } = route.params;
  const q = useRequest(id);
  const [message, setMessage] = useState('');
  const [msgKey, setMsgKey] = useState(() => Crypto.randomUUID());
  const send = useSubmit();
  const cancel = useSubmit();
  const update = async (r: ServiceRequestDetail) => {
    qc.setQueryData(['request', id], r);
    await qc.invalidateQueries({ queryKey: ['requests'] });
  };
  const r = q.data;
  const closed = r ? CLOSED_REQUEST.includes(r.status) : true;
  const postMessage = () => void send.run(async () => {
    await update(await api.post<ServiceRequestDetail>(`/customers/me/service-requests/${id}/messages`, { body: message.trim() }, msgKey));
    setMessage('');
    setMsgKey(Crypto.randomUUID());
  });
  const cancelRequest = () =>
    confirm(t('customer:requests.cancelTitle'), t('customer:requests.cancelText'), t('customer:requests.cancel'), t('customer:common.back'), () => {
      void cancel.run(async () => update(await api.post<ServiceRequestDetail>(`/customers/me/service-requests/${id}/cancel`, {}, `${id}-cancel`)));
    });
  return (
    <Screen refreshing={q.isRefetching} onRefresh={() => void q.refetch()}>
      {q.isLoading && <Loading />}
      {q.error && <ErrorView message={errorText(q.error)} retry={() => void q.refetch()} retryLabel={t('customer:common.retry')} />}
      {r && (
        <>
          <Card title={r.requestNo} right={<Badge tone={requestTone(r.status)} label={t(`serviceRequests:statuses.${r.status}`)} />}>
            <Text weight="semibold" style={{ marginBottom: 4 }}>{r.subject}</Text>
            <Text style={{ marginBottom: 8 }}>{r.description}</Text>
            <Row label={t('serviceRequests:type')} value={t(`serviceRequests:types.${r.requestType}`)} />
            {r.accountNo && <Row label={t('serviceRequests:account')} value={r.accountNo} />}
            {r.fromDate && <Row label={t('serviceRequests:period')} value={`${fmt.date(r.fromDate)} – ${fmt.date(r.toDate)}`} />}
            <Row label={t('serviceRequests:raisedOn')} value={fmt.dateTime(r.createdAt)} />
            {r.closedAt && <Row label={t('serviceRequests:closedOn')} value={fmt.dateTime(r.closedAt)} />}
          </Card>
          {r.resolution && <Banner tone={r.status === 'RESOLVED' ? 'green' : 'amber'}>{`${t('serviceRequests:resolution')}: ${r.resolution}`}</Banner>}

          <SectionTitle>{t('serviceRequests:conversation')}</SectionTitle>
          {!r.messages.length && <Empty text={t('customer:requests.noMessages')} />}
          {r.messages.map((m) => {
            const staff = m.authorType === 'STAFF';
            return (
              <View key={m.id} style={{
                alignSelf: staff ? 'flex-start' : 'flex-end', maxWidth: '88%', marginBottom: 8, padding: 10, borderRadius: 10,
                backgroundColor: staff ? colors.card : colors.brandLight, borderWidth: 1, borderColor: colors.border,
              }}>
                <Text muted style={{ fontSize: 12 }}>
                  {staff ? fmt.local(m.authorName, m.authorNameGu) || t('serviceRequests:staff') : t('serviceRequests:you')} · {fmt.dateTime(m.createdAt)}
                </Text>
                {m.statusTo && <Text weight="semibold" style={{ fontSize: 13 }}>{t('serviceRequests:statusChangedTo', { status: t(`serviceRequests:statuses.${m.statusTo}`) })}</Text>}
                {m.body && <Text>{m.body}</Text>}
              </View>
            );
          })}

          {!closed && (
            <Card>
              {send.error && <Banner tone="red">{send.error}</Banner>}
              <Field label={t('customer:requests.addMessage')}>
                <Input value={message} onChangeText={setMessage} maxLength={2000} multiline style={{ minHeight: 80, textAlignVertical: 'top', paddingTop: 10 }} />
              </Field>
              <Button title={t('serviceRequests:send')} onPress={postMessage} loading={send.busy} disabled={!message.trim()} />
              {cancel.error && <Banner tone="red">{cancel.error}</Banner>}
              <Button variant="ghost" style={{ marginTop: 8 }} title={t('customer:requests.cancel')} loading={cancel.busy} onPress={cancelRequest} />
            </Card>
          )}
          {closed && <Text muted style={{ textAlign: 'center', marginTop: 8 }}>{t('serviceRequests:closedNote')}</Text>}
        </>
      )}
    </Screen>
  );
}
