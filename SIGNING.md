# Signing and notarization

Status: **not signed**. The current macOS release is an unsigned local build. Windows
artifacts are unsigned too. Signing needs certificates and accounts that are not on
this machine.

## macOS

Prerequisites:

- Apple Developer Program membership.
- A `Developer ID Application` certificate in the login keychain.
- An app-specific password or App Store Connect API key for notarization.

Sign the app after the Tauri build (Tauri can also do this through
`bundle.macOS.signingIdentity`):

```bash
codesign --force --deep --options runtime \
  --sign "Developer ID Application: Your Name (TEAMID)" \
  "apps/desktop/src-tauri/target/release/bundle/macos/EditFiles.app"

ditto -c -k --keepParent \
  "apps/desktop/src-tauri/target/release/bundle/macos/EditFiles.app" \
  "EditFiles.zip"

xcrun notarytool submit "EditFiles.zip" \
  --apple-id "you@example.com" --team-id TEAMID \
  --password "@keychain:AC_PASSWORD" --wait

xcrun stapler staple "apps/desktop/src-tauri/target/release/bundle/macos/EditFiles.app"
spctl --assess --type execute --verbose=4 \
  "apps/desktop/src-tauri/target/release/bundle/macos/EditFiles.app"
```

For the DMG, sign and notarize the disk image as well, then staple it.

Until then, macOS Gatekeeper will warn on first open. Use right-click → Open, or
System Settings → Privacy & Security → Open Anyway.

## Windows

Sign the NSIS installer and the portable `editfiles.exe` with Azure Trusted Signing
or an EV certificate in CI. Tauri supports `signCommand` and certificate thumbprints
in `bundle.windows`. Never commit a certificate or password; use CI secrets.

Unsigned installers trigger SmartScreen. That is expected until signing is configured.

## Checklist before calling a release public

- [ ] macOS Developer ID signature and notarization pass `spctl`.
- [ ] DMG is signed, notarized and stapled.
- [ ] Windows installer and portable executable are signed and timestamped.
- [ ] SHA-256 checksums are published next to the artifacts.
- [ ] A clean-machine install is tested offline with the bundled engines.
- [ ] The Windows CI workflow and a Windows VM run are green.
