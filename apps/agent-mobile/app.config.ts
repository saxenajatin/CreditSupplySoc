import type { ExpoConfig } from 'expo/config';

/**
 * Agent app configuration. Values come from the environment at build time:
 *   APP_VARIANT           development (default) | production
 *                           development: package <id>.dev, name "… (Dev)", plain HTTP allowed (LAN / emulator API);
 *                                        installs next to the production app on the same phone.
 *                           production:  HTTPS API required, cleartext HTTP blocked.
 *   EXPO_PUBLIC_API_URL   API base, e.g. https://api.<society-domain>/api/v1. Required (HTTPS) for production.
 *   APP_ANDROID_PACKAGE   Android application id (default org.cssl.agent; permanent once on the Play Store).
 *   APP_NAME              Name under the icon (default "CSSL Agent").
 *   APP_VERSION_CODE      Android versionCode, a whole number raised on every release build (default 1).
 */
const variant = process.env.APP_VARIANT === 'production' ? 'production' : 'development';
const production = variant === 'production';
const DEV_API = 'http://10.0.2.2:3100/api/v1'; // Android emulator → this PC

const apiUrl = (process.env.EXPO_PUBLIC_API_URL ?? '').trim() || (production ? '' : DEV_API);
if (production && !/^https:\/\/[^/\s]+/.test(apiUrl)) {
  throw new Error('APP_VARIANT=production needs EXPO_PUBLIC_API_URL set to the HTTPS API address, e.g. https://api.example.org/api/v1');
}
const basePackage = process.env.APP_ANDROID_PACKAGE ?? 'org.cssl.agent';
if (!/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/.test(basePackage)) {
  throw new Error(`APP_ANDROID_PACKAGE "${basePackage}" is not a valid Android application id (lower-case, dot separated)`);
}
const baseName = process.env.APP_NAME ?? 'CSSL Agent';
const versionCode = Number(process.env.APP_VERSION_CODE ?? '1');
if (!Number.isInteger(versionCode) || versionCode < 1) throw new Error('APP_VERSION_CODE must be a whole number from 1');

const config: ExpoConfig = {
  name: production ? baseName : `${baseName} (Dev)`,
  slug: 'cssl-agent',
  version: '0.1.0',
  orientation: 'portrait',
  icon: './assets/icon.png',
  userInterfaceStyle: 'light',
  android: {
    package: production ? basePackage : `${basePackage}.dev`,
    versionCode,
    adaptiveIcon: {
      backgroundColor: '#1e3a5f',
      foregroundImage: './assets/android-icon-foreground.png',
      backgroundImage: './assets/android-icon-background.png',
      monochromeImage: './assets/android-icon-monochrome.png',
    },
    // Collections and receipts must never land in a cloud backup of the device.
    allowBackup: false,
    permissions: ['android.permission.USE_BIOMETRIC', 'android.permission.USE_FINGERPRINT'],
    predictiveBackGestureEnabled: false,
  },
  ios: { supportsTablet: false, bundleIdentifier: process.env.APP_IOS_BUNDLE ?? basePackage },
  plugins: [
    // The offline queue lives in SQLite encrypted with SQLCipher; the key is kept in the Android Keystore (secure store).
    ['expo-sqlite', { useSQLCipher: true }],
    'expo-secure-store',
    ['expo-local-authentication', { faceIDPermission: 'Unlock the agent app with Face ID.' }],
    'expo-font',
    'expo-localization',
    ['expo-splash-screen', { image: './assets/splash-icon.png', imageWidth: 160, resizeMode: 'contain', backgroundColor: '#1e3a5f' }],
    // Production talks to the API over HTTPS only; development builds may use plain HTTP to an API on the LAN.
    // useLegacyPackaging: native libraries compressed inside the APK (about half the download size).
    ['expo-build-properties', { android: { usesCleartextTraffic: !production, useLegacyPackaging: true } }],
    // Release builds are signed with the society's upload key (local builds; see docs/modules/AGENT_MOBILE.md).
    './plugins/withReleaseSigning',
  ],
  extra: { apiUrl, variant },
};

export default config;
