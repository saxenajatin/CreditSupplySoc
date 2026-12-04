#!/usr/bin/env bash
# Local signed release build of the customer (member) app (Git Bash on Windows, or any Unix shell).
# Needs JDK 17, the Android SDK (ANDROID_HOME) and the upload key in ~/.gradle/gradle.properties
# (apps/agent-mobile/scripts/create-upload-keystore.sh: one society upload key signs both apps). See docs/modules/CUSTOMER_MOBILE.md.
#
#   bash scripts/build-android.sh apk [development|production]   signed APK to install directly (default development)
#   bash scripts/build-android.sh aab [production|development]   signed AAB for the Play Store (default production)
#
# Environment: EXPO_PUBLIC_API_URL (required, HTTPS, for production), APP_VERSION_CODE, APP_ANDROID_PACKAGE, APP_NAME.
set -euo pipefail

kind="${1:-}"
variant="${2:-}"
case "$kind" in
  apk) variant="${variant:-development}"; task=assembleRelease; built=android/app/build/outputs/apk/release/app-release.apk ;;
  aab) variant="${variant:-production}"; task=bundleRelease; built=android/app/build/outputs/bundle/release/app-release.aab ;;
  *) echo "usage: build-android.sh apk|aab [development|production]" >&2; exit 2 ;;
esac
case "$variant" in development|production) ;; *) echo "variant must be development or production" >&2; exit 2 ;; esac

cd "$(dirname "$0")/.."
# NODE_PATH: the hoisted Expo tooling must find the app's nested expo package (also used by Gradle's JS bundling step).
export NODE_PATH=./node_modules APP_VARIANT="$variant" NODE_ENV=production EXPO_NO_GIT_STATUS=1 CI=1

command -v java >/dev/null 2>&1 || { echo "Java not found: install JDK 17 and put it on PATH (or set JAVA_HOME)." >&2; exit 1; }
if [ -z "${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}" ]; then
  echo "ANDROID_HOME is not set: install the Android SDK (Android Studio or command-line tools) and set ANDROID_HOME." >&2
  exit 1
fi
props="${GRADLE_USER_HOME:-$HOME/.gradle}/gradle.properties"
if [ -z "${ORG_GRADLE_PROJECT_CSSL_UPLOAD_STORE_FILE:-}" ] && ! grep -q '^CSSL_UPLOAD_STORE_FILE=' "$props" 2>/dev/null; then
  echo "Upload key not configured in $props: run apps/agent-mobile/scripts/create-upload-keystore.sh first." >&2
  exit 1
fi

# Generate the native project from app.config.ts (android/ is not kept in the repository).
node_modules/.bin/expo prebuild --platform android --clean --no-install
(cd android && ./gradlew --no-daemon "$task")

version=$(node -p "require('./package.json').version")
mkdir -p dist
out="dist/cssl-member-${variant}-${version}-${APP_VERSION_CODE:-1}.${kind}"
cp "$built" "$out"
echo "Built $out"
