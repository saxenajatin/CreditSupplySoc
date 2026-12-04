#!/usr/bin/env bash
# Create the upload key that signs release builds of the agent app (run once, in your own terminal: keytool asks
# for the password and the owner details). The keystore stays outside the repository; keep a backup of it and of
# its password somewhere safe: without them no update of the installed app can be built.
#
#   bash scripts/create-upload-keystore.sh [keystore-path]     default ~/.cssl/cssl-agent-upload.jks
set -euo pipefail

keystore="${1:-$HOME/.cssl/cssl-agent-upload.jks}"
alias_name=cssl-agent-upload

command -v keytool >/dev/null 2>&1 || { echo "keytool not found: install JDK 17 and put its bin folder on PATH." >&2; exit 1; }
if [ -e "$keystore" ]; then
  echo "$keystore already exists; not overwriting it." >&2
  exit 1
fi
mkdir -p "$(dirname "$keystore")"

# PKCS12: the key password is the keystore password.
keytool -genkeypair -v -storetype PKCS12 -keystore "$keystore" -alias "$alias_name" -keyalg RSA -keysize 2048 -validity 10000

path="$keystore"
command -v cygpath >/dev/null 2>&1 && path=$(cygpath -m "$keystore")
props="${GRADLE_USER_HOME:-$HOME/.gradle}/gradle.properties"
cat <<EOF

Keystore created: $path
Add these lines to $props (put the password you just chose in both password lines):

CSSL_UPLOAD_STORE_FILE=$path
CSSL_UPLOAD_KEY_ALIAS=$alias_name
CSSL_UPLOAD_STORE_PASSWORD=<keystore password>
CSSL_UPLOAD_KEY_PASSWORD=<keystore password>
EOF
