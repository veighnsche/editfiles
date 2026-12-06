# Windows

Status: build and packaging are configured. Interactive verification still needs a
Windows 10/11 machine or VM and a successful CI run. Do not claim it green before that.

## What is in place

- One Tauri codebase; Windows uses WebView2 and the custom title bar in `ShellBar.svelte`.
- Custom minimize, maximize and close controls for `decorations: false`.
- Keyboard shortcuts without the macOS menu bar: Ctrl+O, Ctrl+S, Ctrl+Z, Ctrl+Shift+Z,
  Ctrl+K, Ctrl+Shift+E and Ctrl+W.
- File associations for PDF, images (excluding macOS-only HEIC/HEIF), Office/EPUB documents, spreadsheets, text/code,
  archives, media and fonts. Explorer passes the file to the app; `heic`/`heif` are scoped to `tauri.macos.conf.json`.
- Startup arguments open real files. A second launch forwards its arguments to the
  running app through `tauri-plugin-single-instance`, so double-clicking a file while
  EditFiles is open focuses the existing process.
- The NSIS installer uses the WebView2 download bootstrapper and a per-user install.
- `.github/workflows/windows.yml` runs `cargo-deny`, pnpm license checks, type-check, frontend unit tests, Rust tests, the NSIS build, `scripts/audit-windows-release.py` (PE x64 + GPL-only `ffmpeg.exe` + `typst.exe` + `bsdtar.exe`, rejecting `ffprobe.exe`), and uploads the installer and portable executable.
- `.github/workflows/engines.yml` builds minimal GPL-3.0 `ffmpeg.exe` and `bsdtar.exe` (`libarchive`) from pinned sources on `windows-latest` MSYS2 MinGW64.
- `apps/desktop/scripts/fetch-engines.mjs` verifies `engines.lock.json` SHA-256 hashes (no `PATH` fallback in release builds). Sidecar invocations set `CREATE_NO_WINDOW` on Windows.
- `capabilities/default.json` includes `main`, `doc-*` and `generator`.

## Local build on Windows

```powershell
cd apps\desktop
pnpm install --frozen-lockfile
pnpm check
cd src-tauri
cargo test
cd ..
pnpm tauri build --bundles nsis
```

Output:

```
apps\desktop\src-tauri\target\release\bundle\nsis\EditFiles_1.0.0_x64-setup.exe
apps\desktop\src-tauri\target\release\editfiles.exe
```

## Cross-build from macOS

A Windows installer cannot be built reliably on macOS without a Windows toolchain.
The checked-in GitHub Actions workflow is the source of truth. Running
`cargo check --target x86_64-pc-windows-msvc` on macOS additionally needs the MSVC
linker and Windows SDK; do not treat a failed cross-check as an app failure, and do
not treat a passing cross-check as an installer test.

## Still to verify on Windows

Status: **externally blocked** — no git remote is configured on this host to trigger GitHub Actions, and no Windows 10/11 host or VM is available here. Do not call Windows green until a CI run and an interactive Windows 10/11 VM run are recorded below:

- Clean install, WebView2 bootstrap, first launch and uninstall.
- Custom title bar at 100% and 150% DPI, minimize/maximize/close.
- File associations, drag/drop, second-instance forwarding and startup arguments.
- Native dialogs, PDF.js rendering + text selection, Canvas, Table (including XLS), Archive and Generator.
- Media direct playback and proxy fallback; trim, crop, resize, rotate, speed,
  compress, working-copy undo/reset and export.
- Batch workspace from Home with no file open; multi-file and folder inputs,
  image resize/convert, media compress/resize/rotate/speed/convert, destination
  picker, progress, cancel, results and retry.
- Paths with spaces, Unicode and long paths.
- Verification that bundled `ffmpeg.exe` and `typst.exe` are x64 and resolved from the installed resources folder.
- SmartScreen and code signing (see `SIGNING.md`).

## Known platform gaps

- The native Windows menu bar is not used; File, workspace tabs and Help live in the 44px shell.
- HEIC decoding uses macOS ImageIO (`/usr/bin/sips`) and is currently unsupported on Windows; opening a HEIC on Windows returns an honest platform error.
- Windows installers and executables are unsigned. SmartScreen will warn until Authenticode or Azure Trusted Signing is configured in CI.
