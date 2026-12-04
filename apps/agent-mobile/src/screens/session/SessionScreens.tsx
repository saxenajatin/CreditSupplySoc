import { useEffect, useRef, useState, type ReactNode } from 'react';
import { KeyboardAvoidingView, Platform, Switch, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Banner, Button, Card, Field, Input, Screen, Segmented, Text, Title, colors, type InputRef } from '../../components/ui';
import { useSetup } from '../../lib/data';
import { useErrorText } from '../../lib/errors';
import { changeLanguage, type Lang } from '../../lib/i18n';
import { DEV_LOGIN } from '../../lib/config';
import { useFmt } from '../../lib/format';
import {
  biometricAvailable, changePassword, login, setupPin, unlockWithBiometric, unlockWithPin, useSession,
} from '../../lib/session';
import { useSync } from '../../lib/sync';

export const PIN_RE = /^\d{4,6}$/;

export function LanguageSwitch() {
  const { i18n, t } = useTranslation();
  const signedIn = useSession((s) => s.status === 'ready');
  return (
    <Segmented<Lang>
      value={i18n.language === 'gu' ? 'gu' : 'en'}
      onChange={(l) => void changeLanguage(l, signedIn)}
      options={[{ key: 'en', label: t('common.english') }, { key: 'gu', label: t('common.gujarati') }]}
    />
  );
}

function Shell({ children, title, subtitle }: { children: ReactNode; title: string; subtitle?: string }) {
  const fmt = useFmt();
  const setup = useSetup();
  const society = setup.data?.data.society;
  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <Screen>
        <View style={{ alignItems: 'center', marginTop: 32, marginBottom: 16 }}>
          {society && <Text weight="bold" style={{ fontSize: 18, color: colors.brand, textAlign: 'center' }}>{fmt.local(society.name, society.nameGu)}</Text>}
          <Title style={{ marginTop: 8, textAlign: 'center' }}>{title}</Title>
          {subtitle && <Text muted style={{ textAlign: 'center' }}>{subtitle}</Text>}
        </View>
        <LanguageSwitch />
        <Card>{children}</Card>
      </Screen>
    </KeyboardAvoidingView>
  );
}

export function useSubmit() {
  const errorText = useErrorText();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      return true;
    } catch (e) {
      setError(errorText(e));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, setError, run };
}

export function LoginScreen() {
  const { t } = useTranslation();
  const [username, setUsername] = useState(DEV_LOGIN.username);
  const [password, setPassword] = useState(DEV_LOGIN.password);
  const pwRef = useRef<InputRef>(null);
  const { busy, error, run } = useSubmit();
  const authRequired = useSync((s) => s.authRequired);
  const unsent = useSync((s) => s.counts.pending + s.counts.failed + s.counts.syncing);
  const submit = () => void run(() => login(username, password));
  return (
    <Shell title={t('session.signInTitle')} subtitle={t('session.signInSubtitle')}>
      {(authRequired || unsent > 0) && <Banner tone="amber">{t('session.signInToSync', { count: unsent })}</Banner>}
      {error && <Banner tone="red">{error}</Banner>}
      <Field label={t('session.username')} required>
        <Input value={username} onChangeText={setUsername} autoCapitalize="none" autoCorrect={false} autoComplete="username"
          returnKeyType="next" onSubmitEditing={() => pwRef.current?.focus()} />
      </Field>
      <Field label={t('session.password')} required>
        <Input ref={pwRef} value={password} onChangeText={setPassword} secureTextEntry autoComplete="password" returnKeyType="go" onSubmitEditing={submit} />
      </Field>
      <Button title={t('session.signIn')} onPress={submit} loading={busy} disabled={!username.trim() || !password} />
    </Shell>
  );
}

export function ChangePasswordScreen() {
  const { t } = useTranslation();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const { busy, error, setError, run } = useSubmit();
  const submit = () => {
    if (next !== confirm) {
      setError(t('session.passwordsDiffer'));
      return;
    }
    void run(() => changePassword(current, next));
  };
  return (
    <Shell title={t('session.changePasswordTitle')} subtitle={t('session.changePasswordSubtitle')}>
      {error && <Banner tone="red">{error}</Banner>}
      <Field label={t('session.currentPassword')} required><Input value={current} onChangeText={setCurrent} secureTextEntry /></Field>
      <Field label={t('session.newPassword')} required hint={t('session.passwordHint')}><Input value={next} onChangeText={setNext} secureTextEntry /></Field>
      <Field label={t('session.confirmPassword')} required><Input value={confirm} onChangeText={setConfirm} secureTextEntry /></Field>
      <Button title={t('session.changePassword')} onPress={submit} loading={busy} disabled={!current || !next || !confirm} />
      <Button variant="ghost" style={{ marginTop: 8 }} title={t('session.backToSignIn')} onPress={() => useSession.setState({ status: 'signedOut' })} />
    </Shell>
  );
}

/** Choose the PIN that unlocks the app (offline too) and, if the phone has it, the fingerprint. */
export function PinForm({ changing, onDone }: { changing?: boolean; onDone?: () => void }) {
  const { t } = useTranslation();
  const [pin, setPin] = useState('');
  const [confirm, setConfirm] = useState('');
  const [bio, setBio] = useState(false);
  const [canBio, setCanBio] = useState(false);
  const biometricEnabled = useSession((s) => s.biometricEnabled);
  const { busy, error, setError, run } = useSubmit();
  useEffect(() => {
    void biometricAvailable().then((ok) => {
      setCanBio(ok);
      setBio(ok && (changing ? biometricEnabled : true));
    });
  }, [changing, biometricEnabled]);
  const submit = () => {
    if (!PIN_RE.test(pin)) return setError(t('session.pinFormat'));
    if (pin !== confirm) return setError(t('session.pinsDiffer'));
    void run(async () => {
      await setupPin(pin, bio && canBio);
      onDone?.();
    });
  };
  return (
    <>
      {error && <Banner tone="red">{error}</Banner>}
      <Field label={t('session.pin')} required hint={t('session.pinFormat')}>
        <Input value={pin} onChangeText={(v) => setPin(v.replace(/\D/g, ''))} keyboardType="number-pad" secureTextEntry maxLength={6} />
      </Field>
      <Field label={t('session.confirmPin')} required>
        <Input value={confirm} onChangeText={(v) => setConfirm(v.replace(/\D/g, ''))} keyboardType="number-pad" secureTextEntry maxLength={6} />
      </Field>
      {canBio && (
        <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 12 }}>
          <Text style={{ flex: 1 }}>{t('session.useBiometric')}</Text>
          <Switch value={bio} onValueChange={setBio} accessibilityLabel={t('session.useBiometric')} />
        </View>
      )}
      <Button title={t('session.savePin')} onPress={submit} loading={busy} disabled={!pin || !confirm} />
    </>
  );
}

export function PinSetupScreen() {
  const { t } = useTranslation();
  return <Shell title={t('session.pinSetupTitle')} subtitle={t('session.pinSetupSubtitle')}><PinForm /></Shell>;
}

/** Unlock the stored session with the PIN or fingerprint (works without a network). */
export function LockScreen() {
  const { t } = useTranslation();
  const [pin, setPin] = useState('');
  const biometricEnabled = useSession((s) => s.biometricEnabled);
  const { busy, error, run } = useSubmit();
  const tried = useRef(false);
  const prompt = t('session.biometricPrompt');
  const cancel = t('common.cancel');
  useEffect(() => {
    if (!biometricEnabled || tried.current) return;
    tried.current = true;
    void biometricAvailable().then((ok) => (ok ? run(() => unlockWithBiometric(prompt, cancel)) : undefined));
  }, [biometricEnabled, prompt, cancel, run]);
  const submit = () => void run(async () => {
    try {
      await unlockWithPin(pin);
    } finally {
      setPin('');
    }
  });
  return (
    <Shell title={t('session.lockedTitle')} subtitle={t('session.lockedSubtitle')}>
      {error && <Banner tone="red">{error}</Banner>}
      <Field label={t('session.pin')} required>
        <Input value={pin} onChangeText={(v) => setPin(v.replace(/\D/g, ''))} keyboardType="number-pad" secureTextEntry maxLength={6} autoFocus={!biometricEnabled}
          returnKeyType="go" onSubmitEditing={submit} />
      </Field>
      <Button title={t('session.unlock')} onPress={submit} loading={busy} disabled={!PIN_RE.test(pin)} />
      {biometricEnabled && (
        <Button variant="secondary" style={{ marginTop: 8 }} title={t('session.useFingerprint')} disabled={busy}
          onPress={() => void run(() => unlockWithBiometric(prompt, cancel))} />
      )}
      <Button variant="ghost" style={{ marginTop: 8 }} title={t('session.usePassword')} onPress={() => useSession.setState({ status: 'signedOut' })} />
    </Shell>
  );
}
