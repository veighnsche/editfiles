# Windows

Status: build and packaging are configured. Interactive verification still needs a
Windows 10/11 machine or VM and a successful CI run. Do not claim it green before that.

## What is in place

- One Tauri codebase; Windows uses WebView2 and the custom title bar in `ShellBar.svelte`.
- Custom minimize, maximize and close controls for `decorations: false`.
- Keyboard shortcuts without the macOS menu bar: Ctrl+O, Ctrl+S, Ctrl+Z, Ctrl+Shift+Z,
  Ctrl+K, Ctrl+Shift+E and Ctrl+W.
- File associations for PDF, images, Office/EPUB documents, spreadsheets, text/code,
  archives, media and fonts. Finder and Explorer pass the file to the app.
- Startup arguments open real files. A second launch forwards its arguments to the
  running app through `tauri-plugin-single-instance`, so double-clicking a file while
  EditFiles is open focuses the existing process.
- The NSIS installer uses the WebView2 download bootstrapper and a per-user install.
- `.github/workflows/windows.yml` runs type-check, Rust tests, the NSIS build, and
  uploads the installer and portable executable.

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
apps\desktop\src-tauri\target\release\bundle\nsis\EditFiles_0.1.0_x64-setup.exe
apps\desktop\src-tauri\target\release\editfiles.exe
```

## Cross-build from macOS

A Windows installer cannot be built reliably on macOS without a Windows toolchain.
The checked-in GitHub Actions workflow is the source of truth. Running
`cargo check --target x86_64-pc-windows-msvc` on macOS additionally needs the MSVC
linker and Windows SDK; do not treat a failed cross-check as an app failure, and do
not treat a passing cross-check as an installer test.

## Still to verify on Windows

- Install, first launch, WebView2 bootstrap on a clean machine.
- Real dialogs, drag/drop, file associations, single-instance forwarding.
- PDF.js rendering, media playback codecs, and the custom title bar at 100% and 150% DPI.
- SmartScreen and code signing. Signing is B09 and is not done yet.

## Known platform gaps

- The native Windows menu bar is not used; File and Help live in the shell tabs.
- ffmpeg and Typst are resolved from the system until B09 bundles sidecars.
- Windows installers are unsigned. SmartScreen will warn until signing is added.
