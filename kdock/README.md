# KDock for DSH

A DSH plugin that integrates the [KDock](https://github.com/Kyin-code/KDock) embedded
workbench (v0.3.69, Apache-2.0) into the host Web UI as a single sidebar entry
and main panel. The host half replaces Tauri's desktop backend with Node.js and
Windows PowerShell implementations, while exposing thirteen `kdock_*` tools to the
DSH Agent.

## Layout

```text
index.js            Host plugin: /kdock HTTP surface, SSE hub, DSH Agent tools
client.js           Client plugin: sidebar icon, iframe panel, theme sync
cordis.patch.yml    Plugin mount patch
locale/             Plugin metadata (en / zh)
host/               Node.js & PowerShell bridge modules
web/                Vendored KDock 0.3.69 frontend + kdock-bridge.js shim
```

## Notes

- Data (UI preferences, command table, logs) defaults to `$DSH_HOME/kdock`
  (override with `DSH_KDOCK_DATA`).
- Portable firmware runtime analyzer (`resources/bingraph` from upstream KDock)
  is discovered from `DSH_KDOCK_BINGRAPH` or `$DSH_HOME/kdock/bingraph`.
- Licensed under Apache-2.0. See root `LICENSE` and `NOTICE`.
