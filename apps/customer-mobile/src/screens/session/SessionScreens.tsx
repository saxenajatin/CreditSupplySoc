import { useEffect, useRef, useState, type ReactNode } from 'react';
import { KeyboardAvoidingView, Platform, Switch, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Banner, Button, Card, Field, Input, Screen, Segmented, Text, Title, colors } from '../../components/ui';
import { DEV_MOBILE, OTP_RESEND_SECONDS } from '../../lib/config';
import { useFmt } from '../../lib/format';
import { changeLanguage, type Lang } from '../../lib/i18n';
import { digitsOnly } from '../../lib/logic';
import {
  biometricAvailable, finishOnboarding, sendCode, setupPin, signInWithCode, unlockWithBiometric, unlockWithPin, useSession,
} from '../../lib/session';
import { useSubmit } from '../shared';

export const PIN_RE = /^\d{4,6}$/;
const MOBILE_RE = /^[6-9]\d{9}$/;

export function LanguageSwitch() {
  const { i18n, t } = useTranslation();
  const signedIn = useSession((s) => s.status === 'ready');
  return (
    <Segmented<Lang>
      value={i18n.language === 'gu' ? 'gu' : 'en'}
      onChange={(l) => void changeLanguage(l, signedIn)}
      options={[{ key: 'en', label: t('customer:common.english') }, { key: 'gu', label: t('customer:common.gujarati') }]}
    />
  );
}

function Shell({ children, title, subtitle }: { children: ReactNode; title: string; subtitle?: string }) {
  const fmt = useFmt();
  const society = fmt.society;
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

/** First start on this phone: choose the language and see what the app offers. */
export function OnboardingScreen() {
  const { t } = useTranslation();
  const points = ['accounts', 'statements', 'receipts', 'requests', 'secure'] as const;
  return (
    <Shell title={t('customer:onboarding.title')} subtitle={t('customer:onboarding.subtitle')}>
      <Text weight="semibold" style={{ marginBottom: 8 }}>{t('customer:onboarding.chooseLanguage')}</Text>
      {points.map((p) => (
        <View key={p} style={{ flexDirection: 'row', gap: 8, marginBottom: 8 }}>
          <Text style={{ color: colors.brand }}>•</Text>
          <Text style={{ flex: 1 }}>{t(`customer:onboarding.points.${p}`)}</Text>
        </View>
      ))}
      <Button style={{ marginTop: 8 }} title={t('customer:onboarding.start')} onPress={() => void finishOnboarding()} />
    </Shell>
  );
}

/** Sign in with the mobile number registered with the society and a one-time code sent to it. */
export function LoginScreen() {
  const { t } = useTranslation();
  const [mobile, setMobile] = useState(DEV_MOBILE);
  const [code, setCode] = useState('');
  const [step, setStep] = useState<'mobile' | 'code'>('mobile');
  const [wait, setWait] = useState(0);
  const { busy, error, setError, run } = useSubmit();
  useEffect(() => {
    if (wait <= 0) return;
    const timer = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(timer);
  }, [wait]);
  const send = () => {
    if (!MOBILE_RE.test(mobile)) return setError(t('validation:mobile'));
    void run(async () => {
      await sendCode(mobile);
      setStep('code');
      setCode('');
      setWait(OTP_RESEND_SECONDS);
    });
  };
  const verify = () => void run(() => signInWithCode(mobile, code));
  return (
    <Shell title={t('customer:session.signInTitle')} subtitle={t('customer:session.signInSubtitle')}>
      {error && <Banner tone="red">{error}</Banner>}
      {step === 'mobile' ? (
        <>
          <Field label={t('customer:session.mobile')} required hint={t('customer:session.mobileHint')}>
            <Input value={mobile} onChangeText={(v) => setMobile(digitsOnly(v).slice(0, 10))} keyboardType="phone-pad" autoComplete="tel" maxLength={10}
              textContentType="telephoneNumber" returnKeyType="go" onSubmitEditing={send} />
          </Field>
          <Button title={t('customer:session.sendCode')} onPress={send} loading={busy} disabled={mobile.length !== 10} />
        </>
      ) : (
        <>
          <Banner tone="blue">{t('customer:session.codeSent', { mobile: `******${mobile.slice(-4)}` })}</Banner>
          <Field label={t('customer:session.code')} required>
            <Input value={code} onChangeText={(v) => setCode(digitsOnly(v).slice(0, 6))} keyboardType="number-pad" autoComplete="sms-otp"
              textContentType="oneTimeCode" maxLength={6} autoFocus returnKeyType="go" onSubmitEditing={verify} />
          </Field>
          <Button title={t('customer:session.verify')} onPress={verify} loading={busy} disabled={code.length < 4} />
          <Button variant="ghost" style={{ marginTop: 8 }} disabled={wait > 0 || busy}
            title={wait > 0 ? t('customer:session.resendIn', { seconds: wait }) : t('customer:session.resend')} onPress={send} />
          <Button variant="ghost" title={t('customer:session.changeMobile')} onPress={() => { setStep('mobile'); setError(null); }} />
        </>
      )}
    </Shell>
  );
}

/** Choose the PIN that unlocks the app and, if the phone has it, the fingerprint. */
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
    if (!PIN_RE.test(pin)) return setError(t('customer:session.pinFormat'));
    if (pin !== confirm) return setError(t('customer:session.pinsDiffer'));
    void run(async () => {
      await setupPin(pin, bio && canBio);
      onDone?.();
    });
  };
  return (
    <>
      {error && <Banner tone="red">{error}</Banner>}
      <Field label={t('customer:session.pin')} required hint={t('customer:session.pinFormat')}>
        <Input value={pin} onChangeText={(v) => setPin(digitsOnly(v))} keyboardType="number-pad" secureTextEntry maxLength={6} />
      </Field>
      <Field label={t('customer:session.confirmPin')} required>
        <Input value={confirm} onChangeText={(v) => setConfirm(digitsOnly(v))} keyboardType="number-pad" secureTextEntry maxLength={6} />
      </Field>
      {canBio && (
        <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 12 }}>
          <Text style={{ flex: 1 }}>{t('customer:session.useBiometric')}</Text>
          <Switch value={bio} onValueChange={setBio} accessibilityLabel={t('customer:session.useBiometric')} />
        </View>
      )}
      <Button title={t('customer:session.savePin')} onPress={submit} loading={busy} disabled={!pin || !confirm} />
    </>
  );
}

export function PinSetupScreen() {
  const { t } = useTranslation();
  return <Shell title={t('customer:session.pinSetupTitle')} subtitle={t('customer:session.pinSetupSubtitle')}><PinForm /></Shell>;
}

/** Unlock the stored session with the PIN or fingerprint. */
export function LockScreen() {
  const { t } = useTranslation();
  const [pin, setPin] = useState('');
  const biometricEnabled = useSession((s) => s.biometricEnabled);
  const { busy, error, run } = useSubmit();
  const tried = useRef(false);
  const prompt = t('customer:session.biometricPrompt');
  const cancel = t('customer:common.cancel');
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
    <Shell title={t('customer:session.lockedTitle')} subtitle={t('customer:session.lockedSubtitle')}>
      {error && <Banner tone="red">{error}</Banner>}
      <Field label={t('customer:session.pin')} required>
        <Input value={pin} onChangeText={(v) => setPin(digitsOnly(v))} keyboardType="number-pad" secureTextEntry maxLength={6} autoFocus={!biometricEnabled}
          returnKeyType="go" onSubmitEditing={submit} />
      </Field>
      <Button title={t('customer:session.unlock')} onPress={submit} loading={busy} disabled={!PIN_RE.test(pin)} />
      {biometricEnabled && (
        <Button variant="secondary" style={{ marginTop: 8 }} title={t('customer:session.useFingerprint')} disabled={busy}
          onPress={() => void run(() => unlockWithBiometric(prompt, cancel))} />
      )}
      <Button variant="ghost" style={{ marginTop: 8 }} title={t('customer:session.useOtp')} onPress={() => useSession.setState({ status: 'signedOut' })} />
    </Shell>
  );
}
