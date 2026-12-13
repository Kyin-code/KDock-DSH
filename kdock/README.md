# KDock for DeepSeek Harness

A DSH plugin that brings the [KDock](https://github.com/Kyin-code/KDock) embedded
workbench into the Harness Web UI as one left-sidebar entry and one main panel.
The panel hosts the real KDock application (upstream Vite build, vendored under
`web/`) and a host bridge that replaces the Tauri desktop backend with Node and
Windows PowerShell implementations.

## Layout

```text
index.js            Host plugin: /kdock HTTP surface, SSE event hub, lifecycle
host/static.mjs     Serves the vendored application under /kdock/
host/link.mjs       Serial / TCP / UDP / SSH links, session log, counters
host/commands.mjs   Tauri-compatible command table (transfer, files, dialogs…)
host/*.ps1          Serial relay, port enumeration, native file dialog
web/                KDock upstream build (Apache-2.0) + kdock-bridge.js shim
client.js           Sidebar icon + main panel (iframe) + locale
locale/             Plugin-manager metadata (en / zh)
```

## Using it

1. Open DSH and click the KDock icon in the left sidebar (Debug panel list).
2. The panel loads KDock's own navigation: Transfer, Terminal, Devices,
   Firmware, Runtime graph, Instruments, Settings, Help.
3. Connections created in the Transfer page are real: serial ports, TCP
   client/server, UDP, and SSH (Windows OpenSSH). They live in the Host process,
   so switching DSH panels keeps them open until you disconnect.

## Capability map

| KDock area | DSH plugin status |
| --- | --- |
| Serial / TCP / UDP / SSH links | Implemented (`host/link.mjs`) |
| Transfer log, counters, save/load/export | Implemented |
| Preferences, window/locale plumbing | Implemented |
| File read/write/digest, native file dialogs | Implemented |
| ADB (devices, shell, files, install, mirror) | Implemented when `adb.exe` / `scrcpy.exe` exist |
| TFTP client + server | Implemented (`host/tftp.mjs`) |
| FTP / FTPS (explicit + implicit) | Implemented (`host/ftp.mjs`) |
| Device files over cshell | Implemented for serial links (`host/device-files.mjs`) |
| Device files over TCP (SVC1) | Implemented (`host/svc1.mjs`) |
| `.fw` validation/packing | Implemented (`host/firmware.mjs`) |
| Serial `.fw` online upgrade | Implemented, YMODEM (`host/ota.mjs`, `host/ymodem.mjs`) |
| Network `.fw` online upgrade | Implemented, SVC1 (`host/svc1.mjs`, `host/ota.mjs`) |
| Oscilloscope (RIGOL DS1000Z SCPI) | Implemented (`host/scope.mjs`) |
| External flashers (OpenOCD / J-Link / pyOCD / esptool / …) | Implemented discovery + live run (`host/flash.mjs`) |
| GDB (MI) and GDB Server | Implemented (`host/debug.mjs`) |
| Embedded browser page | Implemented in the bridge as a real iframe layer |
| Firmware runtime graph | Implemented via the installed pybingraph/angr analyzer (`host/runtime.mjs`) |
| Network/USB capture (tshark, USBPcap) | tshark discovery + live records; USBPcap state reporting (`host/capture.mjs`) |
| Logic analyzer capture (sigrok) | Device scan, samplerates, raw capture (`host/logic.mjs`) |
| Environment setup | Toolchain detection for 19 tools (`host/env.mjs`); installs stay manual |
| Workflow multi-link (`extra_*`) | Implemented in `host/link.mjs` |
| Screen share (VNC + RTSP/RTMP/H.264) | Implemented (`host/vnc.mjs`), ffmpeg child for streams |
| KDock's built-in Agent | Replaced by the DSH Agent + eleven `kdock_*` tools |

## Notes

- `web/` is the upstream KDock 0.3.69 build, Apache-2.0. Its `/assets/` URLs are
  rewritten to document-relative paths at serve time; `kdock-bridge.js` and a
  small host stylesheet are injected into the document head.
- The bridge implements `__TAURI_INTERNALS__.invoke`, event listen/emit, window
  metadata, the dialog and fs plugin commands. Unsupported desktop-only
  commands reject with a readable message so the rest of the UI continues.
- Data (preferences, command table) lives in `$DSH_HOME/kdock`.
