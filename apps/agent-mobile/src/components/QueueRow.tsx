import { useState } from 'react';
import { Alert, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import type { QueueItem } from '@cssl/agent-sync';
import { Badge, Banner, Button, ListItem, Text, colors } from './ui';
import { useErrorText, useQueueErrorText } from '../lib/errors';
import { useFmt } from '../lib/format';
import { itemTotal, str } from '../lib/money';
import { printReceipt, shareReceipt, type ReceiptLang } from '../lib/receipt';

type Tone = 'green' | 'amber' | 'red' | 'blue' | 'slate';

/**
 * The status the agent sees. "Posted" only after the server acknowledged the collection as posted; a digital
 * payment acknowledged as PENDING_VERIFICATION stays "awaiting verification" (rules §13).
 */
export function useQueueStatus() {
  const { t } = useTranslation();
  return (i: QueueItem): { label: string; tone: Tone } => {
    if (i.status === 'PENDING') return { label: t('queue.status.PENDING'), tone: 'amber' };
    if (i.status === 'SYNCING') return { label: t('queue.status.SYNCING'), tone: 'blue' };
    if (i.status === 'FAILED') return { label: t('queue.status.FAILED'), tone: 'red' };
    const s = i.result?.status ?? 'PENDING_VERIFICATION';
    return { label: t(`agents:collectionStatuses.${s}`), tone: s === 'POSTED' ? 'green' : s === 'REJECTED' ? 'red' : 'amber' };
  };
}

export function QueueRow({ item, onPress }: { item: QueueItem; onPress?: () => void }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const status = useQueueStatus()(item);
  const reason = useQueueErrorText()(item.status === 'SYNCED' ? null : item.lastError);
  return (
    <ListItem
      onPress={onPress}
      title={fmt.local(item.display.memberName, item.display.memberNameGu)}
      subtitle={`${t(`customers.types.${item.payload.accountType}`)} ${item.display.accountNo ?? ''} · ${t(`common:paymentModes.${item.payload.paymentMode}`)} · ${fmt.dateTime(item.createdAt)}`}
      right={
        <View style={{ alignItems: 'flex-end', gap: 4 }}>
          <Text weight="semibold">{fmt.money(str(itemTotal(item)))}</Text>
          <Badge tone={status.tone} label={status.label} />
        </View>
      }
      footer={
        <>
          {item.result?.receiptNo && <Text muted style={{ fontSize: 13, marginTop: 4 }}>{t('queue.receiptNo', { no: item.result.receiptNo })}</Text>}
          {reason && <Text style={{ fontSize: 13, marginTop: 4, color: item.status === 'FAILED' ? colors.red : colors.amber }}>{reason}</Text>}
        </>
      }
    />
  );
}

/** Share or print the server's receipt; offered only for a collection the server has posted. */
export function ReceiptActions({ collectionId, receiptNo }: { collectionId: string; receiptNo: string }) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const errorText = useErrorText();
  const [busy, setBusy] = useState<'share' | 'print' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const lang: ReceiptLang = fmt.lang;
  const run = async (kind: 'share' | 'print') => {
    setBusy(kind);
    setError(null);
    try {
      if (kind === 'share') await shareReceipt(collectionId, receiptNo, lang, t('receipt.shareTitle'));
      else await printReceipt(collectionId, receiptNo, lang);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };
  return (
    <View style={{ marginTop: 8 }}>
      {error && <Banner tone="red">{error}</Banner>}
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <Button style={{ flex: 1 }} variant="secondary" title={t('receipt.share')} loading={busy === 'share'} disabled={!!busy} onPress={() => void run('share')} />
        <Button style={{ flex: 1 }} variant="secondary" title={t('receipt.print')} loading={busy === 'print'} disabled={!!busy} onPress={() => void run('print')} />
      </View>
    </View>
  );
}

/** Ask before an irreversible action. */
export function confirm(title: string, message: string, ok: string, cancel: string, onOk: () => void) {
  Alert.alert(title, message, [{ text: cancel, style: 'cancel' }, { text: ok, style: 'destructive', onPress: onOk }]);
}
