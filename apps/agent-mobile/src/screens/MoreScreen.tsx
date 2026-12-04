import { useEffect, useState } from 'react';
import { Switch, View } from 'react-native';
import * as Application from 'expo-application';
import { useTranslation } from 'react-i18next';
import { confirm } from '../components/QueueRow';
import { Banner, Button, Card, Field, Input, ListItem, Row, Screen, Segmented, Text } from '../components/ui';
import { API_URL, MAX_PIN_ATTEMPTS } from '../lib/config';
import { useErrorText } from '../lib/errors';
import { checkPin, deviceId } from '../lib/secure';
import { SessionError, biometricAvailable, lock, logout, setBiometric, useSession } from '../lib/session';
import { useSync } from '../lib/sync';
import { useFmt } from '../lib/format';
import { RECEIPT_PAPER_CHOICES, type ReceiptPaper, getReceiptPaper, setReceiptPaper } from '../lib/receipt';
import type { StackProps, TabProps } from '../navigation';
import { LanguageSwitch, PIN_RE, PinForm } from './session/SessionScreens';

export function MoreScreen({ navigation }: TabProps<'More'>) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const me = useSession((s) => s.me);
  const links = [
    { key: 'History', label: t('more.history'), hint: t('more.historyHint') },
    { key: 'Report', label: t('more.report'), hint: t('more.reportHint') },
    { key: 'Settlement', label: t('more.settlement'), hint: t('more.settlementHint') },
    { key: 'Commission', label: t('more.commission'), hint: t('more.commissionHint') },
    { key: 'Settings', label: t('more.settings'), hint: t('more.settingsHint') },
  ] as const;
  return (
    <Screen padded={false}>
      {me && (
        <View style={{ padding: 16 }}>
          <Text weight="bold" style={{ fontSize: 18 }}>{fmt.local(me.user.fullName, me.user.fullNameGu)}</Text>
          <Text muted>{me.user.username}</Text>
        </View>
      )}
      {links.map((l) => <ListItem key={l.key} title={l.label} subtitle={l.hint} onPress={() => navigation.navigate(l.key)} />)}
    </Screen>
  );
}

export function SettingsScreen({ navigation }: StackProps<'Settings'>) {
  const { t } = useTranslation();
  const errorText = useErrorText();
  const biometricEnabled = useSession((s) => s.biometricEnabled);
  const counts = useSync((s) => s.counts);
  const [canBio, setCanBio] = useState(false);
  const [device, setDevice] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [paper, setPaper] = useState<ReceiptPaper | null>(null);
  useEffect(() => {
    void biometricAvailable().then(setCanBio);
    void deviceId().then(setDevice);
    void getReceiptPaper().then(setPaper);
  }, []);
  const choosePaper = (p: ReceiptPaper) => {
    setPaper(p);
    void setReceiptPaper(p);
  };
  const unsent = counts.pending + counts.syncing + counts.failed;
  const signOut = () =>
    confirm(t('settings.signOutTitle'), t('settings.signOutText'), t('settings.signOut'), t('common.cancel'), () => {
      setBusy(true);
      setError(null);
      logout().catch((e: unknown) => setError(errorText(e))).finally(() => setBusy(false));
    });
  return (
    <Screen>
      <Card title={t('settings.language')}><LanguageSwitch /></Card>
      <Card title={t('settings.security')}>
        {canBio && (
          <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 12 }}>
            <Text style={{ flex: 1 }}>{t('session.useBiometric')}</Text>
            <Switch value={biometricEnabled} onValueChange={(v) => void setBiometric(v)} accessibilityLabel={t('session.useBiometric')} />
          </View>
        )}
        <Button variant="secondary" title={t('settings.changePin')} onPress={() => navigation.navigate('ChangePin')} />
      </Card>
      <Card title={t('settings.printer')}>
        <Text style={{ marginBottom: 8 }}>{t('settings.receiptPaper')}</Text>
        {paper && (
          <Segmented<ReceiptPaper> value={paper} onChange={choosePaper} options={RECEIPT_PAPER_CHOICES.map((p) => ({ key: p, label: t(`settings.paper.${p}`) }))} />
        )}
        <Text muted style={{ fontSize: 12, marginTop: 8 }}>{t('settings.printerHint')}</Text>
      </Card>
      <Card title={t('settings.account')}>
        {unsent > 0 && <Banner tone="amber">{t('settings.unsentBlocksSignOut', { count: unsent })}</Banner>}
        {error && <Banner tone="red">{error}</Banner>}
        <Button variant="danger" title={t('settings.signOut')} loading={busy} disabled={unsent > 0} onPress={signOut} />
      </Card>
      <Card title={t('settings.about')}>
        <Row label={t('settings.version')} value={`${Application.nativeApplicationVersion ?? '—'} (${Application.nativeBuildVersion ?? '—'})`} />
        <Row label={t('settings.server')} value={<Text style={{ fontSize: 12, flexShrink: 1, textAlign: 'right' }} selectable>{API_URL}</Text>} />
        <Row label={t('settings.deviceId')} value={<Text style={{ fontSize: 12 }} selectable>{device}</Text>} />
      </Card>
    </Screen>
  );
}

/** A new PIN needs the current one first (someone holding an unlocked phone cannot take it over). */
export function ChangePinScreen({ navigation }: StackProps<'ChangePin'>) {
  const { t } = useTranslation();
  const errorText = useErrorText();
  const [current, setCurrent] = useState('');
  const [verified, setVerified] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const verify = async () => {
    setError(null);
    const r = await checkPin(current);
    setCurrent('');
    if (r.ok) return setVerified(true);
    if (r.attempts >= MAX_PIN_ATTEMPTS) return lock();
    setError(errorText(new SessionError('PIN_WRONG', { remaining: MAX_PIN_ATTEMPTS - r.attempts })));
  };
  return (
    <Screen>
      <Card title={t('settings.changePin')}>
        {verified ? <PinForm changing onDone={() => navigation.goBack()} /> : (
          <>
            {error && <Banner tone="red">{error}</Banner>}
            <Field label={t('settings.currentPin')} required>
              <Input value={current} onChangeText={(v) => setCurrent(v.replace(/\D/g, ''))} keyboardType="number-pad" secureTextEntry maxLength={6} autoFocus />
            </Field>
            <Button title={t('common.continue')} disabled={!PIN_RE.test(current)} onPress={() => void verify()} />
          </>
        )}
      </Card>
    </Screen>
  );
}
