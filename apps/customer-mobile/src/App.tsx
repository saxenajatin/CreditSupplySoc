import './lib/i18n';
import { useEffect, useRef, useState } from 'react';
import { AppState, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import * as SplashScreen from 'expo-splash-screen';
import { useFonts } from 'expo-font';
// Only the three weights the app uses (importing the package index would bundle all nine).
import { NotoSansGujarati_400Regular } from '@expo-google-fonts/noto-sans-gujarati/400Regular';
import { NotoSansGujarati_600SemiBold } from '@expo-google-fonts/noto-sans-gujarati/600SemiBold';
import { NotoSansGujarati_700Bold } from '@expo-google-fonts/noto-sans-gujarati/700Bold';
import { QueryClient, QueryClientProvider, focusManager, useQueryClient } from '@tanstack/react-query';
import { DefaultTheme, NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import { ChatIcon, HomeIcon, MenuIcon, WalletIcon } from './components/icons';
import { Banner, Button, Loading, Screen, colors, fonts } from './components/ui';
import { ApiError } from './lib/api';
import { LOCK_AFTER_MS } from './lib/config';
import { useErrorText } from './lib/errors';
import { restoreLanguage } from './lib/i18n';
import { bootSession, lock, useSession } from './lib/session';
import type { StackParams, TabParams } from './navigation';
import {
  FdScreen, LoanScreen, MaturitiesScreen, RdScreen, ReceiptsScreen, SavingsScreen, SharesScreen, StatementScreen,
} from './screens/AccountScreens';
import { AccountsScreen } from './screens/AccountsScreen';
import { HomeScreen } from './screens/HomeScreen';
import { ChangePinScreen, MoreScreen, SettingsScreen } from './screens/MoreScreen';
import { NomineesScreen, ProfileScreen, SupportScreen } from './screens/ProfileScreens';
import { NewRequestScreen, RequestScreen, RequestsScreen } from './screens/RequestScreens';
import { LockScreen, LoginScreen, OnboardingScreen, PinSetupScreen } from './screens/session/SessionScreens';

void SplashScreen.preventAutoHideAsync().catch(() => undefined);

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      retry: (count, err) => !(err instanceof ApiError && err.status < 500) && count < 1,
    },
    mutations: { retry: false },
  },
});

// Coming back to the app counts as focus: stale answers (e.g. a staff reply to a request) are fetched again.
focusManager.setEventListener((setFocused) => {
  const sub = AppState.addEventListener('change', (s) => setFocused(s === 'active'));
  return () => sub.remove();
});

const Stack = createNativeStackNavigator<StackParams>();
const Tabs = createBottomTabNavigator<TabParams>();

const theme = { ...DefaultTheme, colors: { ...DefaultTheme.colors, primary: colors.brand, background: colors.bg } };

function TabsNav() {
  const { t } = useTranslation();
  return (
    <Tabs.Navigator screenOptions={{
      tabBarActiveTintColor: colors.brand, tabBarInactiveTintColor: colors.muted,
      tabBarLabelStyle: { fontFamily: fonts.semibold, fontSize: 12 }, headerTitleStyle: { fontFamily: fonts.bold },
    }}>
      <Tabs.Screen name="Home" component={HomeScreen} options={{ title: t('customer:tabs.home'), tabBarIcon: ({ color }) => <HomeIcon color={color} /> }} />
      <Tabs.Screen name="Accounts" component={AccountsScreen} options={{ title: t('customer:tabs.accounts'), tabBarIcon: ({ color }) => <WalletIcon color={color} /> }} />
      <Tabs.Screen name="Requests" component={RequestsScreen} options={{ title: t('customer:tabs.requests'), tabBarIcon: ({ color }) => <ChatIcon color={color} /> }} />
      <Tabs.Screen name="More" component={MoreScreen} options={{ title: t('customer:tabs.more'), tabBarIcon: ({ color }) => <MenuIcon color={color} /> }} />
    </Tabs.Navigator>
  );
}

function AppNav() {
  const { t } = useTranslation();
  return (
    <NavigationContainer theme={theme}>
      <Stack.Navigator screenOptions={{ headerTitleStyle: { fontFamily: fonts.bold }, headerBackButtonDisplayMode: 'minimal' }}>
        <Stack.Screen name="Tabs" component={TabsNav} options={{ headerShown: false }} />
        <Stack.Screen name="Savings" component={SavingsScreen} options={{ title: t('terms:savingsAccount') }} />
        <Stack.Screen name="Rd" component={RdScreen} options={{ title: t('terms:recurringDeposit') }} />
        <Stack.Screen name="Fd" component={FdScreen} options={{ title: t('terms:fixedDeposit') }} />
        <Stack.Screen name="Loan" component={LoanScreen} options={{ title: t('terms:loan') }} />
        <Stack.Screen name="Shares" component={SharesScreen} options={{ title: t('customer:shares.title') }} />
        <Stack.Screen name="Receipts" component={ReceiptsScreen} options={{ title: t('customer:more.receipts') }} />
        <Stack.Screen name="Maturities" component={MaturitiesScreen} options={{ title: t('customer:more.maturities') }} />
        <Stack.Screen name="Statement" component={StatementScreen} options={{ title: t('customer:more.statement') }} />
        <Stack.Screen name="Profile" component={ProfileScreen} options={{ title: t('customer:more.profile') }} />
        <Stack.Screen name="Nominees" component={NomineesScreen} options={{ title: t('customer:nominees.title') }} />
        <Stack.Screen name="Support" component={SupportScreen} options={{ title: t('customer:more.support') }} />
        <Stack.Screen name="NewRequest" component={NewRequestScreen} options={{ title: t('customer:requests.new') }} />
        <Stack.Screen name="Request" component={RequestScreen} options={{ title: t('customer:requests.title') }} />
        <Stack.Screen name="Settings" component={SettingsScreen} options={{ title: t('customer:more.settings') }} />
        <Stack.Screen name="ChangePin" component={ChangePinScreen} options={{ title: t('customer:settings.changePin') }} />
      </Stack.Navigator>
    </NavigationContainer>
  );
}

/** Lock the app after it has been in the background for a while (the PIN or fingerprint unlocks it). */
function useAutoLock() {
  const since = useRef<number | null>(null);
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'background') since.current = Date.now();
      if (s === 'active') {
        if (since.current !== null && Date.now() - since.current > LOCK_AFTER_MS) lock();
        since.current = null;
      }
    });
    return () => sub.remove();
  }, []);
}

function Root() {
  const { t } = useTranslation();
  const errorText = useErrorText();
  const qc = useQueryClient();
  const status = useSession((s) => s.status);
  const [bootError, setBootError] = useState<unknown>(null);
  const wasReady = useRef(false);
  useAutoLock();
  const boot = () => {
    setBootError(null);
    restoreLanguage().then(bootSession).catch(setBootError);
  };
  useEffect(boot, []);
  // Signed out: drop every answer held in memory, so the next member on this phone never sees the previous one's data.
  useEffect(() => {
    if (status === 'signedOut') qc.removeQueries({ predicate: (q) => q.queryKey[0] !== 'setup' });
  }, [status, qc]);
  if (bootError) {
    return <Screen><View style={{ marginTop: 64 }}><Banner tone="red">{errorText(bootError)}</Banner><Button title={t('customer:common.retry')} onPress={boot} /></View></Screen>;
  }
  // An auto-lock covers the app instead of unmounting it, so the screen the member was on survives the unlock.
  if (status === 'ready') wasReady.current = true;
  else if (status !== 'locked') wasReady.current = false;
  if (status === 'ready' || (status === 'locked' && wasReady.current)) {
    return (
      <View style={{ flex: 1 }}>
        {/* While locked the covered screens stay mounted but are hidden from screen readers and accessibility services. */}
        <View style={{ flex: 1 }} collapsable={false} importantForAccessibility={status === 'locked' ? 'no-hide-descendants' : 'auto'} accessibilityElementsHidden={status === 'locked'}>
          <AppNav />
        </View>
        {status === 'locked' && <View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: colors.bg }}><LockScreen /></View>}
      </View>
    );
  }
  switch (status) {
    case 'starting': return <Loading />;
    case 'onboarding': return <OnboardingScreen />;
    case 'signedOut': return <LoginScreen />;
    case 'pinSetup': return <PinSetupScreen />;
    default: return <LockScreen />;
  }
}

export default function App() {
  const [fontsLoaded, fontError] = useFonts({ NotoSansGujarati_400Regular, NotoSansGujarati_600SemiBold, NotoSansGujarati_700Bold });
  const ready = fontsLoaded || !!fontError;
  useEffect(() => {
    if (ready) void SplashScreen.hideAsync().catch(() => undefined);
  }, [ready]);
  if (!ready) return null;
  return (
    <SafeAreaProvider>
      <QueryClientProvider client={queryClient}>
        <StatusBar style="dark" />
        <View style={{ flex: 1, backgroundColor: colors.bg }}>
          <Root />
        </View>
      </QueryClientProvider>
    </SafeAreaProvider>
  );
}
