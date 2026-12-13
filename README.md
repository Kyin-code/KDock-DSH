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
  preferences, file helpers, native file dialogs, ADB, TFTP/FTP/FTPS, cshell and
  SVC1 device files, `.fw` validation plus serial (YMODEM) and network (SVC1)
  upgrades, external flashers, GDB, RIGOL SCPI, sigrok capture, the
  pybingraph/angr runtime analyzer, tshark/USBPcap monitoring, an embedded
  browser page, VNC + ffmpeg screen sharing, git snapshots and local commands.
- **Agent adaptation**: KDock's bundled Agent is replaced by the DSH Agent. The
  same live KDock session is exposed through eleven tools: `kdock_link`,
  `kdock_adb`, `kdock_firmware_info`, `kdock_tftp_server`, `kdock_flash`,
  `kdock_gdb`, `kdock_scope`, `kdock_device_files`, `kdock_runtime_analyze`,
  `kdock_screen` and `kdock_logic`.

![KDock panel inside DSH](docs/images/dsh-kdock-panel.png)

The panel keeps the upstream KDock layout; the DSH sidebar entry is on the left
and the transfer page is live — the statistics shown there are the same session
the DSH Agent can drive through `kdock_link`.

![KDock panel served by the installed plugin](docs/images/kdock-live-panel.png)

The second screenshot is the installed bundle answering on the running DSH host
(`node scripts/verify-live.mjs`); it checks the panel title, `dsh_ping`,
`env_scan` and the analyzer status in one pass.

## Layout

```text
index.js              Host shell: registers /kdock routes + DSH tools
host/app.mjs          HTTP surface, SSE hub, application wiring, DSH tools
host/link.mjs         Serial / TCP / UDP / SSH links, log, counters, framing
host/adb.mjs          adb.exe control plane + screenshot/frame mirroring
host/tftp.mjs         TFTP client and server
host/ftp.mjs          FTP / FTPS client for the Files page network mode
host/device-files.mjs cshell `ls` / `get -t base64` / `put -t base64` device files
host/ymodem.mjs       YMODEM sender (CRC16, retries, EOT)
host/ota.mjs          Serial `.fw` online upgrade (YMODEM + upgrade command)
host/scope.mjs        RIGOL DS1000Z SCPI: info, waveform, measurements, screenshot
host/flash.mjs        External flasher discovery, OpenOCD cfg library, live runs
host/debug.mjs        GDB (MI) and GDB Server process bridge
host/svc1.mjs         SVC1/SVR1 service channel: TCP device files + network OTA
host/runtime.mjs      pybingraph/angr analyzer process + local HTTP bridge
host/capture.mjs      Monitor page: tshark discovery/stream, USBPcap state
host/logic.mjs        Logic page: sigrok-cli device scan + raw capture
host/env.mjs          Environment page: toolchain detection (install stays manual)
host/vnc.mjs          Screen share: RFB 3.8 VNC client (JPEG frames, PNG snapshot)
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
| FTP / FTPS (explicit + implicit) sessions | Implemented |
| Device files over cshell (`ls` / `get base64` / `put base64`) | Implemented for serial links |
| Device files over TCP (SVC1 service channel) | Implemented |
| `.fw` firmware validation and packing | Implemented |
| Serial `.fw` online upgrade (YMODEM) | Implemented |
| Network `.fw` online upgrade (SVC1) | Implemented: offset writes, device CRC check, verify/apply/reboot/ping wait |
| Oscilloscope (RIGOL DS1000Z SCPI) | Implemented: info, waveform, measurements, screenshot, controls |
| External flashers (OpenOCD / J-Link / STM32CubeProgrammer / pyOCD / esptool / WCH-Link / AURIX) | Implemented: discovery, OpenOCD cfg library, live `flash://log` stream, stop |
| GDB (MI) + GDB Server processes | Implemented: start/stop, command console, line streaming |
| Embedded browser page | Implemented in the bridge: real iframe navigation, page tabs, same-origin DOM read/click/fill |
| Firmware runtime graph (pybingraph/angr) | Implemented by driving the installed analyzer (`DSH_KDOCK_BINGRAPH`, `$DSH_HOME/kdock/bingraph`, or a KDock resources copy) |
| Logic analyzer real-device capture (sigrok) | Implemented when `sigrok-cli` is installed: device/rate discovery, raw capture with unitsize inference |
| Network capture (tshark) | Implemented when Wireshark is installed: interface list + live `net://cap` records |
| USB capture (USBPcap) | Reports command/driver state; capturing needs the driver and an elevated DSH |
| Workflow multi-link (`extra_*`) | Implemented: independent connections with `seq://data` / `seq://closed` |
| Environment setup | Implemented as detection for 19 tools (Python, Git, OpenOCD, Arm GCC, GDB, sigrok, tshark…); installing stays a user action |
| Screen share (VNC) | Implemented: None/VNC auth, RAW/CopyRect/DesktopSize, pointer/key, JPEG frames, PNG+ASCII snapshot |
| Screen share (RTSP/RTMP/H.264) | Implemented via an ffmpeg child process (raw BGRA → JPEG frames) |
| KDock Agent | Replaced by the DSH Agent + eleven `kdock_*` tools |

The DSH Agent tools cover links, ADB, firmware validation, TFTP, flashers, GDB,
the oscilloscope, device files and the runtime analyzer (`kdock_link`,
`kdock_adb`, `kdock_firmware_info`, `kdock_tftp_server`, `kdock_flash`,
`kdock_gdb`, `kdock_scope`, `kdock_device_files`, `kdock_runtime_analyze`,
`kdock_screen`, `kdock_logic`).

Unimplemented desktop-only commands return a readable error that the KDock UI
shows as a notice; the rest of the page keeps working.

## Tests

The bridge is exercised against mock devices; no hardware is required.

```powershell
node scripts/dev-server.mjs 43135     # same Host app, no DSH
node scripts/test-bridge.mjs  http://127.0.0.1:43135   # links, digest, prefs
node scripts/test-ftp.mjs     http://127.0.0.1:43135   # FTP/FTPS + TFTP sessions
node scripts/test-device-files.mjs http://127.0.0.1:43135
node scripts/test-ota.mjs     http://127.0.0.1:43135   # YMODEM upgrade
node scripts/test-scope.mjs   http://127.0.0.1:43135   # SCPI scope
node scripts/test-flash.mjs   http://127.0.0.1:43135   # OpenOCD discovery, cfg library, streaming, stop
node scripts/test-debug.mjs   http://127.0.0.1:43135   # real gdb (MI) + GDB Server
node scripts/test-browser.mjs http://127.0.0.1:43135   # iframe browser page APIs
node scripts/test-svc.mjs     http://127.0.0.1:43135   # SVC1: TCP device files + network upgrade
node scripts/test-runtime.mjs http://127.0.0.1:43135   # pybingraph analyzer on a crafted ARM ELF
node scripts/test-extras.mjs  http://127.0.0.1:43135   # Workflow extra links + seq:// events
node scripts/test-capture.mjs http://127.0.0.1:43135   # Monitor info/errors (tshark, USBPcap)
node scripts/test-logic.mjs   http://127.0.0.1:43135   # sigrok device scan + capture (fake CLI on PATH)
node scripts/test-env.mjs     http://127.0.0.1:43135   # toolchain scan (real local installations)
node scripts/test-vnc.mjs     http://127.0.0.1:43135   # RFB handshake, JPEG frames, input, snapshot
node scripts/test-ffmpeg.mjs  http://127.0.0.1:43135   # RTSP/RTMP path with a fake ffmpeg on PATH
node scripts/test-tools.mjs                            # DSH tool schemas, flash + runtime probes
node scripts/test-ymodem.mjs                            # sender against mock receiver
```

`test-ota` and `test-device-files` exercise the **legacy serial protocols over
TCP** and need `KDOCK_OTA_YMODEM_OVER_TCP=1` /
`KDOCK_DEVICE_FILES_FORCE_CSHELL=1` on the dev server. On real hardware those
paths run over a serial link and need no flags.

## Install / run

The plugin is a normal DSH bundle:

```powershell
plugin_manager install_bundle F:\Kdock_DSH\kdock
```

For live bridge development, `kdock-dev*/` are local-only patch bundles (ignored
by git) that disable the packaged row and mount a development entry from the
workspace as a file URL. `scripts/dev-server.mjs` runs the same Host application
without DSH, so bridge work can be tested against a fresh process without
restarting the desktop app.

Plugin data (preferences, command table) lives in `$DSH_HOME/kdock`.

## License

The plugin code is Apache-2.0. `web/` is the upstream KDock 0.3.69 build, also
Apache-2.0; see the upstream LICENSE/NOTICE in the KDock repository.
