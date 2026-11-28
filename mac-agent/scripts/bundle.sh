#!/bin/sh
# Build Booper Remote.app, sign it with "BooperNet Local", and install it to
# ~/Applications. Usage: scripts/bundle.sh [--no-install]
set -eu
cd "$(dirname "$0")/.."
IDENTITY="BooperNet Local"
APP="build/Booper Remote.app"
DEST="$HOME/Applications/Booper Remote.app"

if ! security find-identity -p codesigning | grep -q "$IDENTITY"; then
  echo "Signing identity '$IDENTITY' not found. Run scripts/create-signing-identity.sh first." >&2
  exit 1
fi

swift build -c release 2>&1 | grep -E "error:" && exit 1
BIN="$(swift build -c release --show-bin-path)/BooperRemote"

rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS"
cp Resources/Info.plist "$APP/Contents/Info.plist"
cp "$BIN" "$APP/Contents/MacOS/BooperRemote"
codesign --force --options runtime --timestamp=none \
  --identifier dev.boopernet.phone-remote.agent --sign "$IDENTITY" "$APP"
codesign --verify --strict "$APP"
echo "Built $APP"
codesign -d -r- "$APP" 2>&1 | grep designated

if [ "${1:-}" != "--no-install" ]; then
  mkdir -p "$HOME/Applications"
  # Quit a running copy so the new binary is picked up.
  pkill -x BooperRemote 2>/dev/null && sleep 1 || true
  rm -rf "$DEST"
  cp -R "$APP" "$DEST"
  echo "Installed to $DEST"
fi
