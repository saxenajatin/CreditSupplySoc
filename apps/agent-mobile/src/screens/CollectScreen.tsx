import { useMemo, useRef, useState, type ComponentRef } from 'react';
import { ScrollView, Switch, View } from 'react-native';
import * as Crypto from 'expo-crypto';
import Decimal from 'decimal.js';
import { useTranslation } from 'react-i18next';
import type { CollectionPayload, QueueDisplay, QueueItem } from '@cssl/agent-sync';
import { SignaturePad } from '../components/SignaturePad';
import { Badge, Banner, Button, CacheNote, Card, Empty, Field, Input, Loading, Row, Screen, Segmented, Text, Title } from '../components/ui';
import { useAccounts, useAgent, useFeatures, type Allocation, type PaymentMode } from '../lib/data';
import { useErrorText } from '../lib/errors';
import { localToday, useFmt } from '../lib/format';
import { AMOUNT_RE, dec, str, unsentTotals } from '../lib/money';
import { forInput, hasDue, suggestedAmount } from '../lib/accounts';
import { deviceId } from '../lib/secure';
import { engine, syncNow, useSync } from '../lib/sync';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import type { StackParams, StackProps } from '../navigation';

interface Line {
  key: string;
  accountType: Allocation['accountType'];
  accountId: string;
  display: QueueDisplay;
  allocation: Allocation | null;
  selected: boolean;
  amount: string;
  lateFee: string;
}

function displayOf(a: Allocation): QueueDisplay {
  return {
    memberName: a.account?.memberName ?? '', memberNameGu: a.account?.memberNameGu ?? null, memberNo: a.account?.memberNo ?? null,
    accountNo: a.account?.accountNo ?? null, product: a.account?.product ?? null,
  };
}

function lineError(l: Line): { amount?: string; lateFee?: string } {
  const e: { amount?: string; lateFee?: string } = {};
  if (!AMOUNT_RE.test(l.amount) || !dec(l.amount).gt(0)) e.amount = 'validation:amountPositive';
  if (l.lateFee && !AMOUNT_RE.test(l.lateFee)) e.lateFee = 'validation:amount';
  return e;
}

/**
 * Record collections for one member: every allocated account of the member on one screen (multi-account),
 * one payment mode and one signature for the visit. Each account becomes its own queued transaction with its own
 * client UUID; nothing is shown as posted until the server acknowledges it.
 */
function CollectForm({ initial, edit, memberName }: { initial: Line[]; edit?: QueueItem; memberName: string }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const errorText = useErrorText();
  const features = useFeatures();
  const agentQ = useAgent();
  const items = useSync((s) => s.items);
  const [lines, setLines] = useState<Line[]>(initial);
  const [mode, setMode] = useState<PaymentMode>(edit?.payload.paymentMode ?? 'CASH');
  const [ref, setRef] = useState(edit?.payload.paymentRef ?? '');
  const [remarks, setRemarks] = useState(edit?.payload.remarks ?? '');
  const [signature, setSignature] = useState<string | null>(edit?.payload.signature ?? null);
  const [step, setStep] = useState<'form' | 'review'>('form');
  const [showErrors, setShowErrors] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const navigation = useNavigation<NativeStackNavigationProp<StackParams>>();

  const digital = !!features.data?.data.digitalCollectionsEnabled;
  const chosen = lines.filter((l) => l.selected);
  const errors = chosen.map(lineError);
  const refMissing = mode !== 'CASH' && !ref.trim();
  const valid = chosen.length > 0 && errors.every((e) => !e.amount && !e.lateFee) && !refMissing;
  const total = chosen.reduce((s, l) => s.plus(dec(l.amount)).plus(dec(l.lateFee)), new Decimal(0));

  // Cash limit warning (the server enforces the limit; this only warns before the agent takes the cash).
  const agent = agentQ.data?.data;
  const unsentCash = useMemo(() => unsentTotals(items.filter((i) => i.id !== edit?.id)).cash, [items, edit]);
  const overLimit = mode === 'CASH' && agent?.cashLimit && dec(agent.cashHeld).plus(dec(unsentCash)).plus(total).gt(dec(agent.cashLimit));

  const update = (key: string, patch: Partial<Line>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  // Where each account card and the payment card sit in the form, to scroll to the first error.
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const cardY = useRef<Record<string, number>>({});
  const review = () => {
    setShowErrors(true);
    if (valid) return setStep('review');
    const firstBad = chosen.find((_, i) => errors[i].amount || errors[i].lateFee);
    const y = firstBad ? cardY.current[firstBad.key] : refMissing ? cardY.current.payment : undefined;
    if (y !== undefined) scrollRef.current?.scrollTo({ y: Math.max(0, y - 8), animated: true });
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const device = await deviceId();
      const recordedAt = new Date().toISOString();
      const ids: string[] = [];
      for (const l of chosen) {
        const payload: CollectionPayload = {
          clientTxnId: Crypto.randomUUID(),
          accountType: l.accountType,
          accountId: l.accountId,
          amount: str(dec(l.amount)),
          lateFee: l.accountType === 'RD' && l.lateFee ? str(dec(l.lateFee)) : '0',
          valueDate: edit?.payload.valueDate ?? localToday(),
          paymentMode: mode,
          paymentRef: mode === 'CASH' ? null : ref.trim(),
          remarks: remarks.trim() || null,
          deviceId: device,
          signature,
          deviceRecordedAt: edit?.payload.deviceRecordedAt ?? recordedAt,
        };
        const item = edit ? await engine.replace(edit.id, payload, l.display) : await engine.enqueue(payload, l.display);
        ids.push(item.id);
      }
      void syncNow(true);
      navigation.replace('CollectDone', { ids });
    } catch (e) {
      setError(errorText(e));
      setSaving(false);
    }
  };

  if (step === 'review') {
    return (
      <Screen>
        <Title>{t('collect.reviewTitle')}</Title>
        <Card title={memberName}>
          {chosen.map((l) => (
            <View key={l.key} style={{ marginBottom: 6 }}>
              <Row label={`${t(`customers.types.${l.accountType}`)} ${l.display.accountNo ?? ''}`} value={fmt.money(str(dec(l.amount)))} />
              {dec(l.lateFee).gt(0) && <Row label={t('agents:lateFee')} value={fmt.money(str(dec(l.lateFee)))} />}
            </View>
          ))}
          <Row label={t('collect.total')} value={fmt.money(str(total))} bold />
          <Row label={t('collect.paymentMode')} value={t(`common:paymentModes.${mode}`)} />
          {mode !== 'CASH' && <Row label={t('collect.paymentRef')} value={ref} />}
          <Row label={t('collect.signature')} value={signature ? t('collect.signed') : t('collect.notSigned')} />
        </Card>
        {mode !== 'CASH' && <Banner tone="amber">{t('collect.digitalPending')}</Banner>}
        <Banner tone="blue">{t('collect.queueNote')}</Banner>
        {error && <Banner tone="red">{error}</Banner>}
        <Button title={t('collect.confirm', { amount: fmt.money(str(total)) })} loading={saving} onPress={() => void save()} />
        <Button variant="ghost" style={{ marginTop: 8 }} title={t('common.back')} disabled={saving} onPress={() => setStep('form')} />
      </Screen>
    );
  }

  return (
    <Screen scrollRef={scrollRef}>
      <Title>{memberName}</Title>
      {edit?.lastError && <Banner tone="red">{t('collect.editRefused')}</Banner>}
      <CacheNote fromCache={features.data?.fromCache} updatedAt={features.data?.updatedAt} fmt={fmt} />
      {lines.map((l, idx) => {
        const e = showErrors && l.selected ? errors[chosen.indexOf(l)] ?? {} : {};
        const a = l.allocation;
        return (
          <View key={l.key} onLayout={(ev) => { cardY.current[l.key] = ev.nativeEvent.layout.y; }}>
          <Card
            title={<View><Text weight="semibold">{t(`customers.types.${l.accountType}`)} {l.display.accountNo ?? ''}</Text><Text muted style={{ fontSize: 13 }}>{l.display.product}</Text></View>}
            right={!edit ? <Switch value={l.selected} onValueChange={(v) => update(l.key, { selected: v })} accessibilityLabel={t('collect.include', { n: idx + 1 })} /> : null}>
            {a?.due && dec(a.due.dueAmount).gt(0) && (
              <Row label={t('collect.dueNow', { count: a.due.dueCount })} value={<Badge tone="amber" label={fmt.money(a.due.dueAmount)} />} />
            )}
            {a?.due?.nextDueDate && <Row label={t('collect.nextDue', { date: fmt.date(a.due.nextDueDate) })} value={fmt.money(a.due.nextDueAmount)} />}
            {l.selected && (
              <>
                <Field label={l.accountType === 'SAVINGS' ? t('collect.deposit') : t('collect.amount')} required error={e.amount ? t(e.amount) : null}>
                  <Input value={l.amount} onChangeText={(v) => update(l.key, { amount: v.replace(/[^\d.]/g, '') })} keyboardType="decimal-pad" invalid={!!e.amount} />
                </Field>
                {l.accountType === 'RD' && (
                  <Field label={t('agents:lateFee')} error={e.lateFee ? t(e.lateFee) : null} hint={t('collect.lateFeeHint')}>
                    <Input value={l.lateFee} onChangeText={(v) => update(l.key, { lateFee: v.replace(/[^\d.]/g, '') })} keyboardType="decimal-pad" invalid={!!e.lateFee} />
                  </Field>
                )}
              </>
            )}
          </Card>
          </View>
        );
      })}

      <View onLayout={(ev) => { cardY.current.payment = ev.nativeEvent.layout.y; }}>
      <Card title={t('collect.payment')}>
        <Segmented<PaymentMode> value={mode} onChange={setMode} options={[
          { key: 'CASH', label: t('common:paymentModes.CASH') },
          ...(digital || mode !== 'CASH' ? [{ key: 'UPI' as const, label: t('common:paymentModes.UPI') }, { key: 'BANK_TRANSFER' as const, label: t('common:paymentModes.BANK_TRANSFER') }] : []),
        ]} />
        {!digital && <Text muted style={{ fontSize: 13, marginBottom: 8 }}>{t('collect.digitalOff')}</Text>}
        {mode !== 'CASH' && (
          <>
            <Field label={t('collect.paymentRef')} required error={showErrors && refMissing ? t('validation:paymentRefRequired') : null} hint={t('collect.paymentRefHint')}>
              <Input value={ref} onChangeText={setRef} autoCapitalize="characters" maxLength={100} invalid={showErrors && refMissing} />
            </Field>
            <Banner tone="amber">{t('collect.digitalPending')}</Banner>
          </>
        )}
        <Field label={t('collect.remarks')}>
          <Input value={remarks} onChangeText={setRemarks} maxLength={500} multiline style={{ minHeight: 64, textAlignVertical: 'top', paddingTop: 10 }} />
        </Field>
      </Card>
      </View>

      <Card title={t('collect.signature')}>
        <Text muted style={{ fontSize: 13, marginBottom: 8 }}>{t('collect.signatureHint')}</Text>
        <SignaturePad value={signature} onChange={setSignature} />
      </Card>

      {overLimit && <Banner tone="red">{t('collect.overLimit', { limit: fmt.money(agent?.cashLimit) })}</Banner>}
      {showErrors && chosen.length === 0 && <Banner tone="red">{t('collect.chooseAccount')}</Banner>}
      {/* The field errors can be off screen above: say so next to the button that was pressed. */}
      {showErrors && chosen.length > 0 && !valid && <Banner tone="red">{t('collect.fixErrors')}</Banner>}
      <Row label={t('collect.total')} value={fmt.money(str(total))} bold />
      <Button title={t('collect.review')} onPress={review} disabled={chosen.length === 0} style={{ marginTop: 8 }} />
    </Screen>
  );
}

export function CollectScreen({ route }: StackProps<'Collect'>) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const q = useAccounts();
  const { memberId, accountId } = route.params;
  const initial = useMemo<Line[]>(() => {
    const mine = (q.data?.data ?? []).filter((a) => a.account?.memberId === memberId);
    const anyDue = mine.some(hasDue);
    return mine.map((a) => ({
      key: a.id, accountType: a.accountType, accountId: a.accountId, display: displayOf(a), allocation: a,
      selected: accountId ? a.accountId === accountId : anyDue ? hasDue(a) : mine.length === 1,
      amount: forInput(suggestedAmount(a)), lateFee: '',
    }));
  }, [q.data, memberId, accountId]);
  if (q.isLoading) return <Loading />;
  if (!initial.length) return <Screen><Empty text={t('collect.noAccounts')} /></Screen>;
  const d = initial[0].display;
  return <CollectForm key={memberId} initial={initial} memberName={`${fmt.local(d.memberName, d.memberNameGu)}${d.memberNo ? ` · ${d.memberNo}` : ''}`} />;
}

/** Correct a collection the server refused and send it again as a new transaction (the refused one is kept as replaced). */
export function EditCollectionScreen({ route }: StackProps<'EditCollection'>) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const item = useSync((s) => s.items.find((i) => i.id === route.params.id));
  const q = useAccounts();
  if (!item) return <Screen><Empty text={t('queue.notFound')} /></Screen>;
  if (item.status !== 'FAILED') return <Screen><Banner tone="amber">{t('queue.notEditable')}</Banner></Screen>;
  const allocation = q.data?.data.find((a) => a.accountId === item.payload.accountId) ?? null;
  const line: Line = {
    key: item.id, accountType: item.payload.accountType, accountId: item.payload.accountId, display: item.display, allocation, selected: true,
    amount: forInput(item.payload.amount), lateFee: dec(item.payload.lateFee).gt(0) ? forInput(item.payload.lateFee) : '',
  };
  return <CollectForm key={item.id} initial={[line]} edit={item} memberName={fmt.local(item.display.memberName, item.display.memberNameGu)} />;
}
