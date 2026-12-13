# KDock for DeepSeek Harness

KDock brings serial, network, SSH, device, firmware and instrument work into one
DSH sidebar panel. This plugin embeds the real [KDock](https://github.com/Kyin-code/KDock)
web application (vendored Apache-2.0 build) and replaces its Tauri desktop
backend with a Node/PowerShell bridge that lives inside the Harness Host.

- **One left-sidebar entry**, one main panel, keyed `kdock`.
- **The upstream UI is intact**: Transfer, Monitor, Firmware, Flash, Files,
  Runtime graph, Environment setup, Commands, Browser, ADB, Debug, Scope, Logic
  analyzer, Screen share, Charts, Workflow, Batch text, Calculator, Data calcs,
  Settings and Help.
- **Real host capabilities**: serial (via the Windows PowerShell serial relay),
  TCP client/server, UDP, SSH (Windows OpenSSH), session logs and export,
  preferences, file helpers, native file dialogs, ADB, a TFTP server, `.fw`
  package validation, git snapshots and local command execution.
- **Agent adaptation**: KDock's bundled Agent is replaced by the DSH Agent. The
  panel's Agent page reports that replacement, and the same live KDock session
  is exposed to the DSH Agent through four tools: `kdock_link`, `kdock_adb`,
  `kdock_firmware_info` and `kdock_tftp_server`.

![KDock panel inside DSH](docs/images/dsh-kdock-panel.png)

The panel keeps the upstream KDock layout; the DSH sidebar entry is on the left
and the transfer page is live — the statistics shown there are the same session
the DSH Agent can drive through `kdock_link`.

## Layout

```text
index.js              Host shell: registers /kdock routes + DSH tools
host/app.mjs          HTTP surface, SSE hub, application wiring, DSH tools
host/link.mjs         Serial / TCP / UDP / SSH links, log, counters, framing
host/adb.mjs          adb.exe control plane + screenshot/frame mirroring
host/tftp.mjs         TFTP client and server
host/firmware.mjs     .fw package parser/packer (64-byte header + CRC32)
host/commands.mjs     Tauri-compatible command table
host/static.mjs       Serves the vendored app under /kdock/
host/prefs.mjs        Atomic ui-prefs store
host/serial-relay.ps1 PowerShell/C# serial relay (stdin/stdout line protocol)
host/list-ports.ps1   Serial port enumeration
host/file-dialog.ps1  Native open/save/folder picker
web/                  KDock 0.3.69 build (upstream) + kdock-bridge.js shim
client.js             Sidebar icon, main panel iframe, locale, loading state
locale/               Plugin metadata (en / zh)
```

## How the bridge works

The desktop KDock calls Tauri commands through `window.__TAURI_INTERNALS__`.
`web/kdock-bridge.js` runs before the app modules and implements that surface:

- `invoke(cmd, args)` → `POST /kdock/api/invoke` handled by `host/commands.mjs`
- `listen/emit/unlisten` → a local listener table fed by `/kdock/api/events` (SSE)
- window/webview metadata, dialog and fs plugin commands
- ADB mirror frames are transcoded PNG → JPEG in the page before dispatch

Because the vendored build was compiled for `/`, `scripts/patch-web.mjs` rewrites
the Vite dependency map to live under `/kdock/assets/`, and `host/static.mjs`
rewrites `index.html` at serve time, injects the bridge, and hides the desktop
window chrome.

## Capability map

| Area | Status |
| --- | --- |
| Serial, TCP client/server, UDP, SSH links | Implemented |
| Transfer log, counters, save/load JSONL, CSV export | Implemented |
| Preferences, connection names, command table | Implemented |
| File read/write/size/digest, native dialogs | Implemented |
| ADB (devices, shell, push/pull, install, packages, screenshots, mirror) | Implemented when `adb.exe` is installed |
| TFTP server and client | Implemented |
| `.fw` firmware validation | Implemented (packing helper included) |
| Serial/network `.fw` online upgrade | Not ported (device protocol) |
| FTP/FTPS device file sessions | Not ported |
| Firmware runtime graph (bundled Python/angr) | Not ported |
| Logic analyzer real-device capture (sigrok) | UI decoders work; capture not ported |
| Oscilloscope SCPI, screen share/VNC, embedded browser | Not ported (native backends) |
| External flashers (OpenOCD/J-Link/pyOCD/…), GDB | Not ported |
| KDock Agent | Replaced by the DSH Agent + `kdock_*` tools |

Unimplemented desktop-only commands return a readable error that the KDock UI
shows as a notice; the rest of the page keeps working.

## Install / run

The plugin is a normal DSH bundle:

```powershell
plugin_manager install_bundle F:\Kdock_DSH\kdock
```

For live bridge development, `kdock-dev/` is a local-only patch bundle (ignored
by git) that disables the packaged row and mounts `kdock/index.js` as a file URL
with a cache-busting query; disabling/enabling that row reloads the current
`host/app.mjs`. `scripts/dev-server.mjs` runs the same Host application without
DSH, and the scripts under `scripts/` exercise the bridge and every page with a
headless Edge.

Plugin data (preferences, command table) lives in `$DSH_HOME/kdock`.

## License

The plugin code is Apache-2.0. `web/` is the upstream KDock 0.3.69 build, also
Apache-2.0; see the upstream LICENSE/NOTICE in the KDock repository.
