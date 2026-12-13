<div align="center">

<img src="kdock/web/kdock-logo.png" width="96" alt="KDock" />

# KDock for DSH

**Serial debugging, flashing, firmware analysis, and instruments integrated directly into the DSH sidebar.**

A DSH plugin adaptation of the open-source [KDock](https://github.com/Kyin-code/KDock) workbench (v0.3.69, Apache-2.0). It embeds the full KDock web frontend, replaces its Tauri desktop backend with a Node.js / PowerShell host bridge, and hands AI automation directly to the DSH Agent.

[![Upstream](https://img.shields.io/badge/upstream-KDock%200.3.69-24C8DB)](https://github.com/Kyin-code/KDock)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)
![Platform](https://img.shields.io/badge/platform-Windows%20x64-lightgrey)
![Runtime](https://img.shields.io/badge/runtime-Node.js%2018%2B-339933)

[中文](README.md) ｜ **English**

</div>

## Why KDock for DSH

- **Single sidebar entry, native embedded UX**: registers one `kdock` sidebar entry and main panel, automatically follows the host light/dark theme and language, and adds a live bridge status pill plus a one-click theme toggle.
- **One live session across the debug loop**: serial, TCP/UDP, SSH, device files, `.fw` upgrades, external flashers, GDB, oscilloscope, logic analyzer, and firmware runtime graphs share state inside the host process — switching panels keeps connections open.
- **Driven by the DSH Agent**: replaces KDock's standalone Agent UI with thirteen `kdock_*` tools so the DSH Agent operates the exact live workbench session the user sees.

## Quick start

### 1. Install the plugin bundle

Install the `kdock/` directory from this repository through the DSH plugin manager:

```powershell
git clone https://github.com/Kyin-code/KDock-DSH.git
cd KDock-DSH

# Install the local bundle (replace with your actual clone path)
plugin_manager install_bundle <path-to-repo>\kdock
```

Open **KDock workbench** from the DSH left sidebar. Preferences and command tables are stored in `$DSH_HOME/kdock` (override with `DSH_KDOCK_DATA`).

### 2. Local standalone development

Run the exact same host bridge without starting DSH:

```powershell
npm ci
node scripts/dev-server.mjs 43135
```

Open `http://127.0.0.1:43135/kdock/?lang=en` (optional `theme=light` or `theme=dark`).

## Capabilities

| Area | Capabilities | Host bridge status |
| --- | --- | --- |
| Links & transfer | Serial (PowerShell relay), TCP client/server, UDP, SSH (OpenSSH), JSONL session save/load, CSV export | Implemented |
| Files & protocols | TFTP client/server, FTP/FTPS (explicit & implicit), cshell serial device files, SVC1 TCP device files | Implemented |
| Firmware & flashing | `.fw` parse/pack, serial YMODEM OTA, SVC1 network OTA, OpenOCD / J-Link / STM32 CLI / pyOCD / esptool / WCH-Link / AURIX | Implemented |
| Debug & analysis | GDB (MI) + GDB Server, ELF/BIN runtime call graph (pybingraph / angr) | Implemented (external analyzer path) |
| Instruments & capture | RIGOL DS1000Z oscilloscope (SCPI), sigrok logic analyzer, tshark capture, USBPcap status | Implemented (uses user-installed tools) |
| Screen & utilities | VNC (RFB 3.8) remote control, RTSP/RTMP/H.264 (FFmpeg), embedded browser, live charts, workflow, batch text, calculator, data calcs | Implemented |
| Agent automation | Thirteen `kdock_*` tools sharing the live panel session | Powered by DSH Agent |

> For firmware runtime graphs, place a portable `bingraph` directory (built from upstream KDock's `resources/bingraph`) under `$DSH_HOME/kdock/bingraph` or point `DSH_KDOCK_BINGRAPH` to it.
>
> Optional external tools (ADB, OpenOCD, J-Link, GDB, Wireshark/tshark, USBPcap, sigrok-cli, FFmpeg) are invoked from your local installation; this plugin does not bundle installers.

### DSH Agent tools

| Tool | Purpose |
| --- | --- |
| `kdock_link` | Enumerate serial ports, open/close serial/TCP/UDP/SSH links, write payloads, read logs and stats |
| `kdock_adb` | List devices, run shell commands, push/pull files, install/uninstall APKs, capture screenshots, wireless pair/connect |
| `kdock_firmware_info` | Validate and inspect `.fw` headers, versions, board metadata, and CRC32 |
| `kdock_tftp_server` | Start, stop, and query the built-in TFTP server |
| `kdock_flash` | Discover external flashers, browse OpenOCD `.cfg` targets, run and stop flashing |
| `kdock_gdb` | Start/stop GDB (MI) and GDB Server processes, send console/MI commands |
| `kdock_scope` | Control RIGOL DS1000Z scopes over SCPI: info, waveforms, measurements, settings, screenshots |
| `kdock_device_files` | List, pull, and upload device files over serial cshell or TCP SVC1 |
| `kdock_runtime_analyze` | Run the portable pybingraph/angr analyzer on ELF/BIN firmware images |
| `kdock_screen` | Open VNC or FFmpeg streams, capture PNG + ASCII snapshots, send pointer/key input |
| `kdock_logic` | Scan sigrok-cli devices and capture raw logic samples |
| `kdock_net` | Local IPv4/IPv6, gateways, DNS; cached public-IP geolocation (raw public address is never returned) |
| `kdock_system` | Privilege, driver/service, USB probe, serial, firewall, TFTP-port and toolchain capability matrix |

## Screenshots

> Standalone sanitized UI previews. Press `F1` inside the panel for contextual help.

| Light theme workbench | Dark theme workbench |
| --- | --- |
| ![Light workbench](docs/images/kdock-live-panel.png) | ![Dark workbench](docs/images/kdock-panel-dark.png) |

| Flasher & OpenOCD library | Firmware runtime graph |
| --- | --- |
| ![Flasher library](docs/images/kdock-flash.png) | ![Runtime graph](docs/images/kdock-runtime.png) |

## How the bridge works

Upstream KDock calls Tauri commands via `window.__TAURI_INTERNALS__`. When serving `/kdock/`, `host/static.mjs` injects `web/kdock-bridge.js` and an embedded stylesheet:

- `invoke(cmd, args)` → `POST /kdock/api/invoke` dispatched by `host/commands.mjs` (accepting both Tauri 2 camelCase and snake_case parameters).
- `listen / emit / unlisten` → local event registry fed by `GET /kdock/api/events` (SSE).
- Embedded polish: hides desktop window controls, resize grips, tray/autostart options, in-app updater, and the replaced standalone Agent navigation, while adding a live DSH bridge indicator and one-click theme toggle.

## Project layout

```text
kdock/                  Installable DSH plugin bundle
  index.js              Host entry: registers /kdock routes and 13 DSH Agent tools
  client.js             Client entry: sidebar icon, iframe panel, host theme sync
  cordis.patch.yml      Plugin mount declaration
  locale/               Plugin metadata (en / zh)
  host/                 Node.js / PowerShell host bridge modules
  web/                  Vendored upstream KDock 0.3.69 build + kdock-bridge.js
scripts/                Dev server, asset rebase script, and integration tests
docs/images/            Documentation screenshots
```

## Tests

The test suite exercises the bridge against mock devices without requiring physical hardware:

```powershell
node scripts/dev-server.mjs 43135

node scripts/test-bridge.mjs       http://127.0.0.1:43135
node scripts/test-ftp.mjs          http://127.0.0.1:43135
node scripts/test-scope.mjs        http://127.0.0.1:43135
node scripts/test-flash.mjs        http://127.0.0.1:43135
node scripts/test-debug.mjs        http://127.0.0.1:43135
node scripts/test-browser.mjs      http://127.0.0.1:43135
node scripts/test-svc.mjs          http://127.0.0.1:43135
node scripts/test-runtime.mjs      http://127.0.0.1:43135
node scripts/test-extras.mjs       http://127.0.0.1:43135
node scripts/test-capture.mjs      http://127.0.0.1:43135
node scripts/test-env.mjs          http://127.0.0.1:43135
node scripts/test-vnc.mjs          http://127.0.0.1:43135

# Standalone checks (no dev-server needed)
node scripts/test-tools.mjs
node scripts/test-ymodem.mjs
node scripts/test-packaged.mjs ./kdock
```

- `test-ota.mjs` and `test-device-files.mjs` test legacy serial protocols over TCP and require `KDOCK_OTA_YMODEM_OVER_TCP=1` and `KDOCK_DEVICE_FILES_FORCE_CSHELL=1` on the dev server.
- `test-logic.mjs` and `test-ffmpeg.mjs` can run against the mock C fixtures in `scripts/fixtures/` (compiled with `gcc -std=c99` and placed on `PATH`).

## Privacy

- No account names, passwords, tokens, API keys, personal e-mail addresses or absolute local paths are stored in this repository; examples use `127.0.0.1` and reserved ranges.
- The panel reads local addresses, gateways and DNS only. It does **not** read MAC addresses, host names, user names or device serial numbers.
- Public-IP lookups persist country/city/region/ISP only; the raw public address is never written to disk. At most 100 lookups per day.
- Diagnostics expose driver service names, friendly device names and VID:PID, never USB instance paths.
- Screenshots are taken from the standalone panel and checked for account/session/path/token leaks.

## License

Both the plugin code and the vendored upstream KDock 0.3.69 web build are licensed under [Apache-2.0](LICENSE). See [NOTICE](NOTICE) for third-party attributions.
