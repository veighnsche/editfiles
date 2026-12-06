#!/usr/bin/env bash
# Signs, notarizes, staples and verifies the macOS EditFiles release app and DMG.
# Requires:
#   APPLE_SIGNING_IDENTITY="Developer ID Application: <Org> (<TEAMID>)"
#   APPLE_NOTARY_PROFILE="<keychain-profile-name>" (created via xcrun notarytool store-credentials)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APP="$ROOT/apps/desktop/src-tauri/target/release/bundle/macos/EditFiles.app"
ENTITLEMENTS="$ROOT/apps/desktop/src-tauri/Entitlements.plist"
RELEASE_VERSION="${EDITFILES_RELEASE_VERSION:-1.0.0-signed}"
export EDITFILES_RELEASE_VERSION="$RELEASE_VERSION"
DMG="$ROOT/dist/EditFiles-${RELEASE_VERSION}-aarch64.dmg"
ZIP="$ROOT/dist/EditFiles-${RELEASE_VERSION}-aarch64.zip"
SOURCE="$ROOT/dist/EditFiles-${RELEASE_VERSION}-source.tar.xz"

: "${APPLE_SIGNING_IDENTITY:?Set APPLE_SIGNING_IDENTITY to your Developer ID Application identity}"
: "${APPLE_NOTARY_PROFILE:?Set APPLE_NOTARY_PROFILE to your xcrun notarytool keychain profile}"

if [ ! -d "$APP" ]; then
  echo "App bundle not found: $APP" >&2
  exit 1
fi

python3 "$ROOT/scripts/audit-macos-release.py" "$APP"

echo "Signing bundled sidecars..."
for sidecar in "$APP/Contents/Resources/bin/ffmpeg" "$APP/Contents/Resources/bin/bsdtar" "$APP/Contents/Resources/bin/typst"; do
  codesign --force --options runtime --timestamp \
    --sign "$APPLE_SIGNING_IDENTITY" "$sidecar"
done

echo "Signing EditFiles.app..."
codesign --force --options runtime --timestamp \
  --entitlements "$ENTITLEMENTS" \
  --sign "$APPLE_SIGNING_IDENTITY" "$APP"

codesign --verify --deep --strict --verbose=2 "$APP"

mkdir -p "$ROOT/dist"
rm -f "$ZIP"
ditto -c -k --keepParent "$APP" "$ZIP"

echo "Notarizing EditFiles.app..."
xcrun notarytool submit "$ZIP" --keychain-profile "$APPLE_NOTARY_PROFILE" --wait
xcrun stapler staple "$APP"
spctl --assess --type execute --verbose=4 "$APP"

echo "Rebuilding signed ZIP and DMG..."
python3 "$ROOT/scripts/package-macos-release.py" --signed

echo "Signing and notarizing DMG..."
codesign --force --timestamp --sign "$APPLE_SIGNING_IDENTITY" "$DMG"
xcrun notarytool submit "$DMG" --keychain-profile "$APPLE_NOTARY_PROFILE" --wait
xcrun stapler staple "$DMG"
spctl --assess --type open --context context:primary-signature --verbose=4 "$DMG"

(cd "$ROOT/dist" && shasum -a 256 "EditFiles-${RELEASE_VERSION}-aarch64.dmg" "EditFiles-${RELEASE_VERSION}-aarch64.zip" "EditFiles-${RELEASE_VERSION}-source.tar.xz" EditFiles-Manual-Test-Kit.zip > SHA256SUMS)
cat "$ROOT/dist/SHA256SUMS"
echo "Signed and notarized release verified."
