import { useEffect, useState } from 'react';
import { Switch, View } from 'react-native';
import * as Application from 'expo-application';
import { useTranslation } from 'react-i18next';
import { Banner, Button, Card, Field, Input, ListItem, Row, Screen, Text } from '../components/ui';
import { API_URL, MAX_PIN_ATTEMPTS } from '../lib/config';
import { useErrorText } from '../lib/errors';
import { useFmt } from '../lib/format';
import { digitsOnly } from '../lib/logic';
import { checkPin } from '../lib/secure';
import { SessionError, biometricAvailable, lock, logout, setBiometric, useSession } from '../lib/session';
import type { StackProps, TabProps } from '../navigation';
import { LanguageSwitch, PIN_RE, PinForm } from './session/SessionScreens';
import { confirm } from './shared';

export function MoreScreen({ navigation }: TabProps<'More'>) {
  const { t } = useTranslation();
  const fmt = useFmt();
  const me = useSession((s) => s.me);
  const links = [
    { key: 'Profile', label: t('customer:more.profile'), hint: t('customer:more.profileHint') },
    { key: 'Receipts', label: t('customer:more.receipts'), hint: t('customer:more.receiptsHint') },
    { key: 'Statement', label: t('customer:more.statement'), hint: t('customer:more.statementHint') },
    { key: 'Maturities', label: t('customer:more.maturities'), hint: t('customer:more.maturitiesHint') },
    { key: 'Support', label: t('customer:more.support'), hint: t('customer:more.supportHint') },
    { key: 'Settings', label: t('customer:more.settings'), hint: t('customer:more.settingsHint') },
  ] as const;
  return (
    <Screen padded={false}>
      {me && (
        <View style={{ padding: 16 }}>
          <Text weight="bold" style={{ fontSize: 18 }}>{fmt.local(me.user.fullName, me.user.fullNameGu)}</Text>
          {me.user.mobile && <Text muted>{me.user.mobile}</Text>}
        </View>
      )}
      {links.map((l) => <ListItem key={l.key} title={l.label} subtitle={l.hint} onPress={() => navigation.navigate(l.key)} right={<Text muted>›</Text>} />)}
    </Screen>
  );
}

export function SettingsScreen({ navigation }: StackProps<'Settings'>) {
  const { t } = useTranslation();
  const errorText = useErrorText();
  const biometricEnabled = useSession((s) => s.biometricEnabled);
  const [canBio, setCanBio] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void biometricAvailable().then(setCanBio);
  }, []);
  const signOut = () =>
    confirm(t('customer:settings.signOutTitle'), t('customer:settings.signOutText'), t('customer:settings.signOut'), t('customer:common.cancel'), () => {
      setBusy(true);
      setError(null);
      logout().catch((e: unknown) => setError(errorText(e))).finally(() => setBusy(false));
    });
  return (
    <Screen>
      <Card title={t('customer:settings.language')}><LanguageSwitch /></Card>
      <Card title={t('customer:settings.security')}>
        {canBio && (
          <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 12 }}>
            <Text style={{ flex: 1 }}>{t('customer:session.useBiometric')}</Text>
            <Switch value={biometricEnabled} onValueChange={(v) => void setBiometric(v)} accessibilityLabel={t('customer:session.useBiometric')} />
          </View>
        )}
        <Button variant="secondary" title={t('customer:settings.changePin')} onPress={() => navigation.navigate('ChangePin')} />
      </Card>
      <Card title={t('customer:settings.account')}>
        {error && <Banner tone="red">{error}</Banner>}
        <Button variant="danger" title={t('customer:settings.signOut')} loading={busy} onPress={signOut} />
      </Card>
      <Card title={t('customer:settings.about')}>
        <Row label={t('customer:settings.version')} value={`${Application.nativeApplicationVersion ?? '—'} (${Application.nativeBuildVersion ?? '—'})`} />
        <Row label={t('customer:settings.server')} value={<Text style={{ fontSize: 12, flexShrink: 1, textAlign: 'right' }} selectable>{API_URL}</Text>} />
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
      <Card title={t('customer:settings.changePin')}>
        {verified ? <PinForm changing onDone={() => navigation.goBack()} /> : (
          <>
            {error && <Banner tone="red">{error}</Banner>}
            <Field label={t('customer:settings.currentPin')} required>
              <Input value={current} onChangeText={(v) => setCurrent(digitsOnly(v))} keyboardType="number-pad" secureTextEntry maxLength={6} autoFocus />
            </Field>
            <Button title={t('customer:common.continue')} disabled={!PIN_RE.test(current)} onPress={() => void verify()} />
          </>
        )}
      </Card>
    </Screen>
  );
}
