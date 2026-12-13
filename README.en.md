<div align="center">

<img src="kdock/web/kdock-logo.png" width="96" alt="KDock" />

# KDock for DSH

**Embedded debugging workbench plugin bringing [KDock](https://github.com/Kyin-code/KDock) into the DSH sidebar.**

Embeds the upstream KDock (v0.3.69) web frontend, replaces its Tauri backend with a Node.js / PowerShell host bridge, and hands Agent control to DSH.

[![Upstream](https://img.shields.io/badge/upstream-KDock%200.3.69-24C8DB)](https://github.com/Kyin-code/KDock)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)
![Platform](https://img.shields.io/badge/platform-Windows%20x64-lightgrey)

[中文](README.md) ｜ **English**

</div>

## Differences from desktop KDock

- **Single sidebar panel**: mounts one `kdock` entry, removes desktop window chrome, tray/autostart options, and in-app updates, and follows the host light/dark theme and locale.
- **Persistent host sessions**: serial, TCP/UDP, SSH, transfers, flashing, GDB, and instruments run in the host process, so switching DSH panels keeps connections open.
- **Driven by DSH Agent**: KDock's built-in Agent is hidden and replaced by 13 `kdock_*` tools sharing the live workbench session.

## Setup

Requires Windows x64 and Node.js 18+.

```powershell
git clone https://github.com/Kyin-code/KDock-DSH.git
cd KDock-DSH

# Install the local bundle in DSH (replace with your local path)
plugin_manager install_bundle <path-to-repo>\kdock
```

Open **KDock workbench** from the DSH sidebar. Preferences and command tables are stored in `$DSH_HOME/kdock` (override with `DSH_KDOCK_DATA`).

To run the standalone bridge without DSH:

```powershell
npm ci
node scripts/dev-server.mjs 43135
# Open http://127.0.0.1:43135/kdock/?lang=en
```

## Capabilities

| Area | Capabilities |
| --- | --- |
| Links & transfer | Serial (PowerShell relay), TCP/UDP, SSH, session save/load & CSV export, tshark / USBPcap capture |
| Devices & files | TFTP server/client, FTP/FTPS, serial cshell & TCP SVC1 device files, ADB |
| Firmware & flash | `.fw` check/pack, serial YMODEM & network SVC1 upgrades, OpenOCD / J-Link / STM32 CLI / pyOCD / esptool / WCH-Link / AURIX |
| Analysis & debug | GDB (MI) + GDB Server, ELF/BIN runtime graph (pybingraph / angr) |
| Instruments & tools | RIGOL DS1000Z SCPI scope, sigrok logic analyzer, VNC / FFmpeg screen share, embedded browser, charts, workflow, batch text, calculator |
| Network & diagnostics | Topbar local IP (click to copy), public geolocation (region/org only, raw IP not stored), privilege/driver/USB diagnostics |

**DSH Agent tools (13)**: `kdock_link`, `kdock_adb`, `kdock_firmware_info`, `kdock_tftp_server`, `kdock_flash`, `kdock_gdb`, `kdock_scope`, `kdock_device_files`, `kdock_runtime_analyze`, `kdock_screen`, `kdock_logic`, `kdock_net`, `kdock_system`.

> For runtime analysis, place the portable `bingraph` bundle in `$DSH_HOME/kdock/bingraph` or set `DSH_KDOCK_BINGRAPH`.
> External tools (OpenOCD, GDB, ADB, Wireshark/tshark, USBPcap, sigrok-cli, FFmpeg) are invoked from local installations; USBPcap capture requires its driver and administrator privileges.

## Screenshots

> Press `F1` inside the panel for contextual help.

| Transfer workbench (Light) | Flasher & target library (Dark) |
| --- | --- |
| ![Transfer workbench](docs/images/kdock-live-panel.png) | ![Flasher library](docs/images/kdock-flash.png) |

## Layout

```text
kdock/                  Installable DSH plugin bundle
  index.js              Host entry (/kdock routes + 13 DSH tools)
  client.js             Client entry (sidebar icon, iframe panel, theme sync)
  host/                 Node.js / PowerShell bridge modules & command table
  web/                  Upstream KDock 0.3.69 build + kdock-bridge.js
scripts/                Local dev server and integration tests
```

## Tests

All tests use mock devices and need no physical hardware:

```powershell
node scripts/dev-server.mjs 43135

node scripts/test-bridge.mjs   http://127.0.0.1:43135
node scripts/test-flash.mjs    http://127.0.0.1:43135
node scripts/test-scope.mjs    http://127.0.0.1:43135
node scripts/test-svc.mjs      http://127.0.0.1:43135
node scripts/test-runtime.mjs  http://127.0.0.1:43135
node scripts/test-net.mjs      http://127.0.0.1:43135
node scripts/test-ui-theme.mjs http://127.0.0.1:43135
node scripts/test-vnc.mjs      http://127.0.0.1:43135

# Standalone checks
node scripts/test-tools.mjs
node scripts/test-ymodem.mjs
node scripts/test-packaged.mjs ./kdock
```

> `test-ota.mjs` and `test-device-files.mjs` require `KDOCK_OTA_YMODEM_OVER_TCP=1` and `KDOCK_DEVICE_FILES_FORCE_CSHELL=1` on the dev server. `test-logic.mjs` and `test-ffmpeg.mjs` use the mock CLI fixtures in `scripts/fixtures/` (compiled with `gcc -std=c99`) on `PATH`.

## License

Plugin code and the vendored KDock 0.3.69 frontend are licensed under [Apache-2.0](LICENSE). See [NOTICE](NOTICE) for third-party attributions.
