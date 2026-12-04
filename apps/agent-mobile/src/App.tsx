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
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { DefaultTheme, NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import { HomeIcon, MenuIcon, PeopleIcon, SyncIcon } from './components/icons';
import { Banner, Button, Loading, Screen, colors, fonts } from './components/ui';
import { ApiError } from './lib/api';
import { LOCK_AFTER_MS } from './lib/config';
import { useErrorText } from './lib/errors';
import { restoreLanguage } from './lib/i18n';
import { bootSession, lock, useSession } from './lib/session';
import { startSync, useSync } from './lib/sync';
import type { StackParams, TabParams } from './navigation';
import { CollectScreen, EditCollectionScreen } from './screens/CollectScreen';
import { CustomersScreen } from './screens/CustomersScreen';
import { HomeScreen } from './screens/HomeScreen';
import { ChangePinScreen, MoreScreen, SettingsScreen } from './screens/MoreScreen';
import { CollectDoneScreen, QueueItemScreen, QueueScreen } from './screens/QueueScreen';
import { CommissionScreen, HistoryScreen, ReportScreen, SettlementScreen } from './screens/ReportScreens';
import { ChangePasswordScreen, LockScreen, LoginScreen, PinSetupScreen } from './screens/session/SessionScreens';

void SplashScreen.preventAutoHideAsync().catch(() => undefined);

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // Run offline too: the screens fall back to the encrypted device copy when there is no network.
      networkMode: 'always',
      staleTime: 30_000,
      retry: (count, err) => !(err instanceof ApiError && err.status < 500) && count < 1,
    },
    mutations: { networkMode: 'always', retry: false },
  },
});

const Stack = createNativeStackNavigator<StackParams>();
const Tabs = createBottomTabNavigator<TabParams>();

const theme = { ...DefaultTheme, colors: { ...DefaultTheme.colors, primary: colors.brand, background: colors.bg } };

function TabsNav() {
  const { t } = useTranslation();
  const counts = useSync((s) => s.counts);
  const unsent = counts.pending + counts.syncing + counts.failed;
  return (
    <Tabs.Navigator screenOptions={{
      tabBarActiveTintColor: colors.brand, tabBarInactiveTintColor: colors.muted,
      tabBarLabelStyle: { fontFamily: fonts.semibold, fontSize: 12 }, headerTitleStyle: { fontFamily: fonts.bold },
    }}>
      <Tabs.Screen name="Home" component={HomeScreen} options={{ title: t('tabs.home'), tabBarIcon: ({ color }) => <HomeIcon color={color} /> }} />
      <Tabs.Screen name="Customers" component={CustomersScreen} options={{ title: t('tabs.customers'), tabBarIcon: ({ color }) => <PeopleIcon color={color} /> }} />
      <Tabs.Screen name="Queue" component={QueueScreen} options={{
        title: t('tabs.queue'), tabBarIcon: ({ color }) => <SyncIcon color={color} />,
        tabBarBadge: unsent > 0 ? unsent : undefined, tabBarBadgeStyle: { backgroundColor: counts.failed > 0 ? colors.red : colors.amber },
      }} />
      <Tabs.Screen name="More" component={MoreScreen} options={{ title: t('tabs.more'), tabBarIcon: ({ color }) => <MenuIcon color={color} /> }} />
    </Tabs.Navigator>
  );
}

function AppNav() {
  const { t } = useTranslation();
  useEffect(() => {
    void startSync();
  }, []);
  return (
    <NavigationContainer theme={theme}>
      <Stack.Navigator screenOptions={{ headerTitleStyle: { fontFamily: fonts.bold }, headerBackButtonDisplayMode: 'minimal' }}>
        <Stack.Screen name="Tabs" component={TabsNav} options={{ headerShown: false }} />
        <Stack.Screen name="Collect" component={CollectScreen} options={{ title: t('titles.collect') }} />
        <Stack.Screen name="EditCollection" component={EditCollectionScreen} options={{ title: t('titles.editCollection') }} />
        <Stack.Screen name="CollectDone" component={CollectDoneScreen} options={{ title: t('titles.collectDone'), headerBackVisible: false, gestureEnabled: false }} />
        <Stack.Screen name="QueueItem" component={QueueItemScreen} options={{ title: t('titles.queueItem') }} />
        <Stack.Screen name="History" component={HistoryScreen} options={{ title: t('more.history') }} />
        <Stack.Screen name="Report" component={ReportScreen} options={{ title: t('more.report') }} />
        <Stack.Screen name="Settlement" component={SettlementScreen} options={{ title: t('more.settlement') }} />
        <Stack.Screen name="Commission" component={CommissionScreen} options={{ title: t('more.commission') }} />
        <Stack.Screen name="Settings" component={SettingsScreen} options={{ title: t('more.settings') }} />
        <Stack.Screen name="ChangePin" component={ChangePinScreen} options={{ title: t('settings.changePin') }} />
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
  const status = useSession((s) => s.status);
  const [bootError, setBootError] = useState<unknown>(null);
  const wasReady = useRef(false);
  useAutoLock();
  const boot = () => {
    setBootError(null);
    restoreLanguage().then(bootSession).catch(setBootError);
  };
  useEffect(boot, []);
  if (bootError) {
    return <Screen><View style={{ marginTop: 64 }}><Banner tone="red">{errorText(bootError)}</Banner><Button title={t('common.retry')} onPress={boot} /></View></Screen>;
  }
  // An auto-lock covers the app instead of unmounting it, so a half-filled collection survives the unlock.
  if (status === 'ready') wasReady.current = true;
  else if (status !== 'locked') wasReady.current = false;
  if (status === 'ready' || (status === 'locked' && wasReady.current)) {
    return (
      <View style={{ flex: 1 }}>
        {/* While locked, screen readers must not reach the collection screens under the lock. */}
        <View style={{ flex: 1 }} collapsable={false} importantForAccessibility={status === 'locked' ? 'no-hide-descendants' : 'auto'} accessibilityElementsHidden={status === 'locked'}>
          <AppNav />
        </View>
        {status === 'locked' && <View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: colors.bg }}><LockScreen /></View>}
      </View>
    );
  }
  switch (status) {
    case 'starting': return <Loading />;
    case 'signedOut': return <LoginScreen />;
    case 'changePassword': return <ChangePasswordScreen />;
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
