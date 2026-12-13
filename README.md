<div align="center">

<img src="kdock/web/kdock-logo.png" width="96" alt="KDock" />

# KDock for DSH

**把串口调试、烧录、固件分析与仪器工作台直接集成进 DSH 侧边栏。**

基于开源桌面工作台 [KDock](https://github.com/Kyin-code/KDock)（v0.3.69，Apache-2.0）构建的 DSH 插件版本：保留完整嵌入式调试前端，并将桌面端 Tauri 后端替换为运行在宿主进程中的 Node.js / PowerShell 桥接层，同时将内置 Agent 能力无缝交由 DSH Agent 驱动。

[![Upstream](https://img.shields.io/badge/upstream-KDock%200.3.69-24C8DB)](https://github.com/Kyin-code/KDock)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)
![Platform](https://img.shields.io/badge/platform-Windows%20x64-lightgrey)
![Runtime](https://img.shields.io/badge/runtime-Node.js%2018%2B-339933)

**中文** ｜ [English](README.en.md)

</div>

## 为什么是 KDock for DSH

- **单入口嵌入工作台**：在 DSH 左侧栏注册一个 `kdock` 入口与主面板，自动跟随宿主亮 / 暗主题与语言，并支持顶栏一键切换主题和实时桥接状态提示。
- **一条链路贯穿调试现场**：串口、TCP/UDP、SSH、设备文件、`.fw` 升级、外部烧录器、GDB、示波器、逻辑分析仪与固件运行结构共享同一套宿主会话，切换面板不断链。
- **面向 DSH Agent 开放真实设备工具**：隐藏已由宿主替代的独立 Agent 入口，将实时工作台能力通过 13 个 `kdock_*` 工具暴露给 DSH Agent，实现对话与硬件现场联动。

## 快速开始

### 1. 安装插件包

通过 DSH 插件管理器安装仓库中的 `kdock/` 目录：

```powershell
git clone https://github.com/Kyin-code/KDock-DSH.git
cd KDock-DSH

# 在 DSH 中安装本地插件目录（将路径替换为实际克隆位置）
plugin_manager install_bundle <path-to-repo>\kdock
```

安装完成后，在 DSH 左侧边栏点击 **KDock 工作台** 即可进入。插件配置与命令表默认保存在 `$DSH_HOME/kdock`（可通过环境变量 `DSH_KDOCK_DATA` 自定义）。

### 2. 无宿主本地开发调试

无需重启 DSH，可直接启动独立桥接服务调试前端面板与全部宿主接口：

```powershell
npm ci
node scripts/dev-server.mjs 43135
```

然后在浏览器打开 `http://127.0.0.1:43135/kdock/?lang=zh`（支持 `theme=light` 或 `theme=dark` 参数预览主题）。

## 能做什么

| 场景 | 能力 | 宿主实现状态 |
| --- | --- | --- |
| 连接与传输 | 串口（PowerShell 中继）、TCP 客户端/服务端、UDP、SSH（OpenSSH）、日志存档与 CSV 导出 | 已实现 |
| 设备与文件 | TFTP 客户端/服务端、FTP/FTPS（显式/隐式）、cshell 串口设备文件、SVC1 TCP 设备文件 | 已实现 |
| 固件与烧录 | `.fw` 解析/打包、串口 YMODEM 升级、SVC1 网络升级、OpenOCD/J-Link/STM32 CLI/pyOCD/esptool/WCH-Link/AURIX | 已实现 |
| 调试与分析 | GDB (MI) + GDB Server、ELF/BIN 运行结构分析（pybingraph / angr） | 已实现（分析器需配置目录） |
| 仪器与采集 | RIGOL DS1000Z 示波器（SCPI）、sigrok 逻辑分析仪、tshark 抓包、USBPcap 抓包（需管理员与驱动） | 已实现（依赖本机已装外部工具） |
| 画面与工具 | VNC（RFB 3.8）远程控屏、RTSP/RTMP/H.264（FFmpeg）、内嵌浏览器、实时图表、中控编排、批量文本、计算器、数据计算 | 已实现 |
| 网络与诊断 | 顶栏「本机 IP」徽标（点击复制）、公网 IP 归属地（只存国家/城市/运营商）、权限/驱动/设备诊断面板 | 已实现 |
| Agent 协同 | 通过 13 个 DSH 工具共享同一实时工作台会话 | 已由 DSH Agent 接管 |

> 固件运行结构分析器需准备便携版 `bingraph` 目录（来自上游 KDock 的 `resources/bingraph`），放入 `$DSH_HOME/kdock/bingraph` 或通过环境变量 `DSH_KDOCK_BINGRAPH` 指定路径。
>
> ADB、OpenOCD、J-Link、GDB、Wireshark/tshark、USBPcap、sigrok-cli、FFmpeg 等为可选外部工具，插件仅调用用户本机已安装的程序，不内置下载器。

### 暴露给 DSH Agent 的工具

| 工具名 | 用途 |
| --- | --- |
| `kdock_link` | 枚举串口、建立/关闭串口或 TCP/UDP/SSH 连接、收发数据、读取日志与统计 |
| `kdock_adb` | ADB 设备枚举、shell、推拉文件、APK 安装/卸载、包列表、截图与无线配对 |
| `kdock_firmware_info` | 校验并解析 `.fw` 固件包头部、版本、板型与 CRC32 |
| `kdock_tftp_server` | 启动、停止与查询内置 TFTP 服务端 |
| `kdock_flash` | 发现外部烧录器、枚举 OpenOCD 器件配置库、执行与中止烧录 |
| `kdock_gdb` | 启停 GDB (MI) 与 GDB Server、执行调试命令 |
| `kdock_scope` | RIGOL DS1000Z SCPI 连接、波形采集、自动测量、参数控制与截屏 |
| `kdock_device_files` | 通过串口 cshell 或 TCP SVC1 浏览、拉取与上传设备文件 |
| `kdock_runtime_analyze` | 调用便携 pybingraph/angr 分析器解析 ELF/BIN 函数调用图 |
| `kdock_screen` | 打开 VNC 或 FFmpeg 视频流、截取 PNG 与文本预览、发送键鼠事件 |
| `kdock_logic` | 枚举 sigrok-cli 逻辑分析仪设备并执行原始波形采集 |
| `kdock_net` | 查询本机 IPv4/IPv6、网卡、默认网关与 DNS；查询/刷新公网 IP 归属地（不返回原始公网地址） |
| `kdock_system` | 权限、驱动服务、USB 探针、串口、防火墙、TFTP 端口与外部工具的能力矩阵 |

### 本地 IP 与系统诊断

- 顶栏「本机 192.168.x.x」徽标直接来自 `os.networkInterfaces()`，鼠标悬停可看全部地址、网关与 DNS，点击复制；不读取 MAC 地址或主机名。
- 顶栏盾牌按钮打开「系统与权限诊断」：运行权限、本机 IPv4/网关、串口数量、每项功能的可用状态、驱动服务、USB 设备与注意事项。
- 公网 IP 只用于顶栏归属地显示：仅保存国家/城市/地区和运营商，**不保存原始公网 IP**，每日最多查询 100 次。
- Agent 侧可用 `kdock_net` 与 `kdock_system` 完成同样的查询，不需要调用 shell。

### 权限与驱动矩阵

| 场景 | 标准用户 | 说明 |
| --- | --- | --- |
| 串口、TCP/UDP/SSH、FTP/FTPS、TFTP、VNC、示波器 | 可用 | TFTP 69 端口可绑定，但 Windows 防火墙可能拦截设备主动连接 |
| ADB | 工具已装时可用 | Android USB 驱动需提前安装（厂商驱动或 Google USB Driver） |
| OpenOCD / J-Link / pyOCD / STM32 CLI | 工具已装时可用 | 探头需要 WinUSB/libusbK 或厂商驱动；无需管理员 |
| sigrok 逻辑分析仪 | 工具已装时可用 | Saleae/DSLogic 等需要 WinUSB/libusbK 驱动 |
| FFmpeg 屏幕流 | 可用 | 仅网络与 ffmpeg，无需管理员 |
| USBPcap 抓包 | 需管理员 | 需要 USBPcap 驱动服务 + 管理员权限；插件会尝试枚举 `\\.\USBPcapN` 并给出明确错误 |
| 安装/更新 USB 驱动、修改防火墙入站规则 | 需管理员 | 建议在 DSH 外部用管理员权限完成一次安装，再回到 DSH |

插件不内置下载器，也不会静默提权；权限不足时相关命令返回可读原因，面板诊断页会标出「需要管理员 / 缺少驱动 / 缺少工具」。

## 界面展示

> 截图仅展示脱敏后的独立运行界面；实际操作可在面板内按 `F1` 查看上下文帮助。

| 亮色传输工作台 | 暗色传输工作台 |
| --- | --- |
| ![亮色传输工作台](docs/images/kdock-live-panel.png) | ![暗色传输工作台](docs/images/kdock-panel-dark.png) |

| 烧录与 OpenOCD 器件库 | 固件运行结构分析 |
| --- | --- |
| ![烧录器件库](docs/images/kdock-flash.png) | ![固件运行结构](docs/images/kdock-runtime.png) |

## 架构与桥接原理

桌面版 KDock 前端通过 `window.__TAURI_INTERNALS__` 与后端通信。插件在响应 `/kdock/` 时自动注入 `web/kdock-bridge.js` 与嵌入样式表：

- `invoke(cmd, args)` → 转发至 `POST /kdock/api/invoke`（由 `host/commands.mjs` 分发，同时兼容 Tauri 2 的 camelCase 与 snake_case 参数）。
- `listen / emit / unlisten` → 订阅 `GET /kdock/api/events`（SSE 实时事件流）。
- 内嵌优化：隐藏桌面窗口控制按钮、缩放把手、系统托盘/自启项、应用内自更新以及已被 DSH 取代的独立 Agent 导航，并在顶栏提供 DSH 桥接状态指示与亮/暗主题一键切换。

## 项目结构

```text
kdock/                  可安装的 DSH 插件包根目录
  index.js              宿主入口：注册 /kdock 路由与 13 个 DSH Agent 工具
  client.js             前端入口：侧边栏图标、主面板 iframe、主题同步与加载态
  cordis.patch.yml      插件挂载补丁声明
  locale/               中英文插件元信息
  host/                 Node.js / PowerShell 桥接模块
    app.mjs             HTTP 接口、SSE 事件中心、工具装配与生命周期管理
    commands.mjs        Tauri 兼容命令表
    link.mjs            串口 / TCP / UDP / SSH 会话、计数、日志与工作流扩展链路
    adb.mjs             ADB 控制与截屏镜像
    tftp.mjs / ftp.mjs  TFTP 服务端/客户端、FTP/FTPS 客户端
    device-files.mjs    串口 cshell 设备文件访问
    svc1.mjs            TCP SVC1 服务通道（设备文件 + 网络升级）
    ymodem.mjs / ota.mjs YMODEM 协议与在线固件升级
    firmware.mjs        .fw 固件包解析与打包
    flash.mjs           外部烧录器发现、OpenOCD 器件库与日志流
    debug.mjs           GDB (MI) 与 GDB Server 进程桥接
    scope.mjs           RIGOL DS1000Z SCPI 示波器桥接
    runtime.mjs         pybingraph/angr 便携固件分析器桥接
    capture.mjs         tshark / USBPcap 监听桥接（含 USBPcap pcap 解析）
    logic.mjs           sigrok-cli 逻辑分析仪桥接
    vnc.mjs             RFB 3.8 VNC 客户端与 FFmpeg 流解码
    env.mjs             本机 19 项工具链并发检测
    net.mjs             本机网络地址、网关/DNS 与公网归属地
    sysinfo.mjs         权限、驱动服务、USB 设备与能力矩阵诊断
    static.mjs          静态资源托管与嵌入式 UI 样式注入
    prefs.mjs           原子写入 UI 偏好存储
    *.ps1               Windows 串口中继、端口枚举与原生文件对话框
  web/                  上游 KDock 0.3.69 前端构建产物 + kdock-bridge.js
scripts/                本地开发服务、前端路径补丁与自动化测试脚本
docs/images/            文档界面截图
```

## 测试验证

所有桥接与协议测试均基于内置模拟设备运行，无需连接真实硬件：

```powershell
# 1. 启动本地开发桥接服务
node scripts/dev-server.mjs 43135

# 2. 在另一终端按需运行集成测试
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
node scripts/test-net.mjs          http://127.0.0.1:43135
node scripts/test-ui-theme.mjs http://127.0.0.1:43135  # light/dark embedded UI
node scripts/test-vnc.mjs          http://127.0.0.1:43135

# 3. 无需启动 dev-server 的独立测试
node scripts/test-tools.mjs
node scripts/test-ymodem.mjs
node scripts/test-packaged.mjs ./kdock
```

- `test-ota.mjs` 与 `test-device-files.mjs` 通过 TCP 模拟串口旧协议，启动 `dev-server.mjs` 前需设置环境变量 `KDOCK_OTA_YMODEM_OVER_TCP=1` 与 `KDOCK_DEVICE_FILES_FORCE_CSHELL=1`（真实硬件走串口时无需设置）。
- `test-logic.mjs` 与 `test-ffmpeg.mjs` 可配合 `scripts/fixtures/` 下的模拟 CLI（使用 `gcc -std=c99` 编译后加入 `PATH`）进行无硬件回归测试。

## 脱敏与隐私

- 仓库内容不含账号、口令、Token、API Key、个人邮箱、真实姓名或本机绝对路径；示例地址一律使用 `127.0.0.1` 与保留网段。
- 面板只读取本机网卡地址、网关与 DNS；**不读取 MAC 地址、主机名、用户名、设备序列号**。
- 公网 IP 归属地只持久化国家/城市/地区/运营商，不落盘原始公网地址；每日查询上限 100 次。
- 诊断结果只包含驱动服务名、设备友好名和 VID:PID，不包含设备实例路径。
- 文档截图已按独立运行界面截取并检查，未包含账号、会话标题、个人目录或令牌信息。

## 开源依赖与许可

本项目与内嵌的上游 KDock 0.3.69 前端均采用 [Apache-2.0](LICENSE) 协议，详情见 [NOTICE](NOTICE)。

| 项目 | 用途 | 许可 |
| --- | --- | --- |
| [KDock](https://github.com/Kyin-code/KDock) | 上游嵌入式工作台前端（v0.3.69） | Apache-2.0 |
| [uPlot](https://github.com/leeoniya/uPlot) | 实时曲线 | MIT |
| [jpeg-js](https://github.com/jpeg-js/jpeg-js) | VNC / 视频流 JPEG 帧编码 | BSD-3-Clause |
| [des.js](https://github.com/indutny/des.js) | RFB VNC 认证加密 | MIT |
| [pybingraph](https://github.com/manelfx/pybingraph) / [angr](https://angr.io/) | 可选外部便携固件分析器（独立 Python 子进程） | BSD-2-Clause |

外部调试与采集工具（OpenOCD、J-Link、GDB、ADB、Wireshark/tshark、USBPcap、sigrok、FFmpeg 等）均由用户自行安装，本插件仅调用其命令行接口，不打包或再许可第三方程序。
