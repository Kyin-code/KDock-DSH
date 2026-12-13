<div align="center">

<img src="kdock/web/kdock-logo.png" width="96" alt="KDock" />

# KDock for DSH

**把 [KDock](https://github.com/Kyin-code/KDock) 装进 DSH 侧边栏的嵌入式调试插件。**

复用上游 KDock（v0.3.69）前端，将桌面端 Tauri 后端改为宿主进程里的 Node.js / PowerShell 桥接，Agent 部分交由 DSH 驱动。

[![Upstream](https://img.shields.io/badge/upstream-KDock%200.3.69-24C8DB)](https://github.com/Kyin-code/KDock)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)
![Platform](https://img.shields.io/badge/platform-Windows%20x64-lightgrey)

**中文** ｜ [English](README.en.md)

</div>

## 和桌面版的区别

- **嵌在 DSH 侧栏**：只占一个 `kdock` 入口，隐藏桌面窗口栏、托盘、自更新和重复的设置按钮，自动跟随宿主亮 / 暗主题与语言。
- **连接常驻宿主**：串口、TCP/UDP、SSH、文件传输、烧录、调试和仪器都在宿主进程运行，切到别的 DSH 页面不会断开连接。
- **复用 DSH Agent**：隐藏 KDock 自带的 Agent，通过 13 个 `kdock_*` 工具把当前工作台会话暴露给 DSH Agent 调用。

## 安装与使用

需要 Windows x64 和 Node.js 18+。

```powershell
git clone https://github.com/Kyin-code/KDock-DSH.git
cd KDock-DSH

# 在 DSH 中安装插件目录（替换为本地路径）
plugin_manager install_bundle <path-to-repo>\kdock
```

安装后从 DSH 左侧栏打开 **KDock 工作台**。配置和命令表默认存在 `$DSH_HOME/kdock`（可用 `DSH_KDOCK_DATA` 指定）。

不启动 DSH 也可以单独跑本地开发服调试：

```powershell
npm ci
node scripts/dev-server.mjs 43135
# 浏览器打开 http://127.0.0.1:43135/kdock/?lang=zh
```

## 支持的功能

| 类别 | 能力 |
| --- | --- |
| 连接与传输 | 串口（PowerShell 中继）、TCP/UDP、SSH、日志存档与 CSV 导出、tshark / USBPcap 抓包 |
| 设备与文件 | TFTP 服务端/客户端、FTP/FTPS、串口 cshell 与 TCP SVC1 设备文件、ADB |
| 固件与烧录 | `.fw` 解析/打包、串口 YMODEM / 网络 SVC1 升级、OpenOCD / J-Link / STM32 CLI / pyOCD / esptool / WCH-Link / AURIX |
| 分析与调试 | GDB (MI) + GDB Server、ELF/BIN 运行结构分析（pybingraph / angr） |
| 仪器与工具 | RIGOL DS1000Z 示波器、sigrok 逻辑分析仪、VNC / FFmpeg 屏幕共享、内嵌浏览器、图表、编排、批量文本、计算器 |
| 网络与诊断 | 顶栏本机 IP（点击复制）、公网归属地（仅记录地区与运营商，不保存原始 IP）、权限/驱动/USB 诊断 |

**DSH Agent 工具（13 个）**：`kdock_link`、`kdock_adb`、`kdock_firmware_info`、`kdock_tftp_server`、`kdock_flash`、`kdock_gdb`、`kdock_scope`、`kdock_device_files`、`kdock_runtime_analyze`、`kdock_screen`、`kdock_logic`、`kdock_net`、`kdock_system`。

> 固件运行结构分析需将上游构建的便携 `bingraph` 目录放到 `$DSH_HOME/kdock/bingraph` 或通过 `DSH_KDOCK_BINGRAPH` 指定。
> OpenOCD、GDB、ADB、Wireshark/tshark、USBPcap、sigrok-cli、FFmpeg 等均调用本机已安装程序，不内置下载器；USBPcap 抓包需要驱动和管理员权限。

## 界面预览

> 面板内按 `F1` 查看当前页帮助。

| 传输工作台（亮色） | 烧录与器件库（暗色） |
| --- | --- |
| ![传输工作台](docs/images/kdock-live-panel.png) | ![烧录与器件库](docs/images/kdock-flash.png) |

## 项目结构

```text
kdock/                  可安装的 DSH 插件包
  index.js              宿主入口（/kdock 路由与 13 个 DSH 工具）
  client.js             前端入口（侧边栏图标、iframe 面板、主题同步）
  host/                 Node.js / PowerShell 桥接模块与命令表
  web/                  上游 KDock 0.3.69 构建产物 + kdock-bridge.js
scripts/                本地开发服与集成测试脚本
```

## 测试

测试全部使用内置 mock，不依赖真实硬件：

```powershell
node scripts/dev-server.mjs 43135

# 按需运行集成测试
node scripts/test-bridge.mjs   http://127.0.0.1:43135
node scripts/test-flash.mjs    http://127.0.0.1:43135
node scripts/test-scope.mjs    http://127.0.0.1:43135
node scripts/test-svc.mjs      http://127.0.0.1:43135
node scripts/test-runtime.mjs  http://127.0.0.1:43135
node scripts/test-net.mjs      http://127.0.0.1:43135
node scripts/test-ui-theme.mjs http://127.0.0.1:43135
node scripts/test-vnc.mjs      http://127.0.0.1:43135

# 独立测试（无需 dev-server）
node scripts/test-tools.mjs
node scripts/test-ymodem.mjs
node scripts/test-packaged.mjs ./kdock
```

> `test-ota.mjs` 与 `test-device-files.mjs` 需在启动 `dev-server.mjs` 时设置 `KDOCK_OTA_YMODEM_OVER_TCP=1` 和 `KDOCK_DEVICE_FILES_FORCE_CSHELL=1`；`test-logic.mjs` 与 `test-ffmpeg.mjs` 需先用 `gcc -std=c99` 编译 `scripts/fixtures/` 下的模拟 CLI 加入 `PATH`。

## 许可

插件代码与内嵌的上游 KDock 0.3.69 前端均采用 [Apache-2.0](LICENSE)，第三方声明见 [NOTICE](NOTICE)。
