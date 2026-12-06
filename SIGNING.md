# Signing and notarization

Status: **externally blocked (not signed)**. The current macOS release is intentionally named **`1.0.0-unsigned`** and is not signed or notarized. Windows is out of scope for v1. No `Developer ID Application` certificate or App Store Connect notarization credentials are present on this machine.

## macOS

Prerequisites:

- Apple Developer Program membership.
- A `Developer ID Application` certificate in the login keychain.
- A `notarytool` keychain profile (`xcrun notarytool store-credentials`).

Repeatable signing and notarization scripts are checked in:

- Entitlements: `apps/desktop/src-tauri/Entitlements.plist` (hardened runtime, no network entitlements).
- Packaging: `python3 scripts/package-macos-release.py` builds the DMG via `hdiutil` (bypassing the Tauri Finder AppleScript timeout), the `.zip`, the manual test kit archive and `dist/SHA256SUMS`.
- Signing & notarization:

```bash
APPLE_SIGNING_IDENTITY="Developer ID Application: Your Org (TEAMID)" \
APPLE_NOTARY_PROFILE="editfiles-notary" \
./scripts/sign-macos-release.sh
```

The script signs the bundled `ffmpeg`, `bsdtar` and `typst` sidecars first with `--options runtime --timestamp`, signs `EditFiles.app` with `Entitlements.plist`, notarizes and staples the app, rebuilds the DMG, signs/notarizes/staples the DMG, verifies both with `spctl --assess`, and refreshes `dist/SHA256SUMS`. For a signed build it defaults to `EDITFILES_RELEASE_VERSION=1.0.0-signed`; the unsigned v1 uses `1.0.0-unsigned`.

Until a Developer ID build is produced, macOS Gatekeeper will warn on first open. Use right-click → Open, or System Settings → Privacy & Security → Open Anyway.

## Windows

Sign the NSIS installer and the portable `editfiles.exe` with Azure Trusted Signing or an EV certificate in CI with RFC 3161 timestamping. Tauri supports `signCommand` and certificate thumbprints in `bundle.windows`. Never commit a certificate or password; use CI secrets.

Unsigned installers trigger SmartScreen. That is expected until signing is configured.

## Updater decision

`STACK.md` lists a signed updater as a later packaging option. It is **not implemented** in `1.0.0-unsigned` because EditFiles currently maintains a strict zero-network runtime and has no signing keys or release host configured. Revisit only after code signing and a founder decision to permit opt-in update checks.

## Checklist before calling a release public

- [ ] macOS Developer ID signature and notarization pass `spctl --assess`.
- [ ] DMG is signed, notarized and stapled.
- [x] SHA-256 checksums (`dist/SHA256SUMS`) are generated next to artifacts.
- [ ] A clean-machine install is tested offline with the bundled engines.
- [ ] Windows signing and VM verification (v1.1, out of scope for v1).
