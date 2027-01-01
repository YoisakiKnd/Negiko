# Negiko 完整项目架构与实施计划

> **Negiko**（`Negi` 葱 + `Neko` 猫）：基于 **全栈 Rust + Longbridge NSH (`longbridge/nsh`)** 构建的跨端 AI 极速对话与本地多 CLI 协同工作台。
> 支持 **本机原生独立运行**、**多人 Web 云端共享部署**，以及 **网页端远程向本地下令 $\leftrightarrow$ 本地中间件接收指令操作自身 CLI 与本地程序** 的双向联动。

---

## v0.1.0-alpha.2（build 2）：双模式与共享终端

客户端版本显示为 `v0.1.0-alpha.2`，iOS 短版本为 `0.1.0`、构建号为 `2`。桌面采用石墨色界面，下面的视图与操作共享节点资源。

- **视图与进程分离**：`⌘⇧E` 在 **›_ 日常终端** 与 **✦ AI 工作台** 间切换。`TerminalPool` 按 `session_id` 复用同一 PTY，Studio 抽屉和 `⌥Space` Quake 下拉终端不另起进程。`⌘N` 三栏启动器依次选择机器、目录、程序，机器按 Cloud → 远端服务器（含 SSH）→ 本地电脑排列。
- **会话与命令块**：Node 的 `PtyManager` 区分 `shell`、`agent_native`、`agent_exec`，通过 `pty.list` 和 `pty.session_updated` 同步元数据。默认 zsh、bash、fish 可用临时启动脚本自动集成，不改用户配置；显式程序、SSH 和云端沙箱不注入。OSC 133 标记命令边界，`pty.blocks` 传递索引，`pty.block_query` 按需读取有上限的输出。`⌘K` 行内 AI 生成的幽灵命令经确认后用 `pty.paste` 粘贴，不附加回车。
- **原生 Agent**：`agent.native_catalog` 探测 CLI 与 `tui_command`，`agent.native_spawn` 建立 Agent UUID 与 PTY UUID 的关联。Claude Code、Codex 默认用 Native-PTY，结构化 ACP / Pi RPC 仍可选。本机用每会话令牌保护回环通知端点，按 `negikod notify` 钩子 → OSC 通知 → Congminal 屏幕识别的优先级发布 `agent.state`（含来源）。SSH 经 `ssh -tt` 运行，只用后两层。
- **权限边界**：Hub 依据 `agent.native_spawned` 注册 PTY 路由，不转发直接审批。`agent.native_decide` 限本机；手机通过 Ed25519 签名的 `mobile.decide` 回答 `native_agent` 审批卡。节点复核当前屏幕与一次性按键映射，不推测、不自动批准。云端租户白名单不包含 `agent.native_*`。

## Negiko Mobile 与三类工作主机

iOS / Android 共用 Inbox、Bots、Studio、Nodes 四个标签页。Studio 的终端快捷键栏和远程窗口预览使用当前选中的主机；手机本身不启动桌面 Node。

- **Cloud Server**：自托管 Hub 按已认证用户的 UUID 惰性创建独立的进程内 Node。外部 ID 统一为 `cloud-server`，路由、PTY 会话和事件按用户隔离。默认目录是 SQLite 文件旁的 `cloud-workspaces/<user_id>/`，内存数据库使用临时目录。可在 Hub 配置中设置 `cloud_workspaces_dir`，或用 `enable_cloud_workspace = false` 关闭。即使没有在线电脑，也可建目录、克隆仓库、运行命令和使用终端。FullTrust 仅免除本机确认；云端只接受工作区操作白名单，子进程依赖 macOS sandbox-exec 或 Linux bubblewrap，无沙箱不执行，不继承 Hub 密钥或桌面权限。
- **Desktop Node**：通过 Hub 反向连接或自行开启的 LAN Mobile Gateway 访问电脑。**Agentless SSH** 则沿用所选桌面节点的 SSH 配置，无需在远端安装 Node。
- **移动配对**：桌面生成五分钟有效的一次性二维码和六位 PIN。手机保存独立的 Ed25519 / X25519 身份；桌面仅保存手机公钥和会话令牌摘要。局域网网关提供配对 HTTP、PWA 和 `/ws/mobile`（256 帧重放）；控制帧可用 X25519 派生密钥和 ChaCha20-Poly1305 加密。配对 HTTP 和原始 PTY 二进制并非加密信封，跨不可信网络应使用 TLS。
- **Signed Pocket Approvals**：手机对设备、请求、选项与时间戳签名。只有在桌面授予高风险审批权、签名有效、时差不超过 120 秒且请求未兑换时，才可处理 ACP、原生 Agent、浏览器、电脑或 SSH 提示。撤销设备会立即终止其 LAN 连接。

## 目录

1. [产品定位与核心架构原则](#1-产品定位与核心架构原则)
2. [系统总体拓扑与三种运行形态](#2-系统总体拓扑与三种运行形态)
3. [工程目录结构与依赖选型矩阵](#3-工程目录结构与依赖选型矩阵)
4. [统一协议契约设计 (`negiko-protocol`)](#4-统一协议契约设计-negiko-protocol)
5. [三大 LLM API 引擎与双层密钥体系 (`negiko-llm`)](#5-三大-llm-api-引擎与双层密钥体系-negiko-llm)
6. [自研本地中间件内核设计 (`negiko-node` & `negikod`)](#6-自研本地中间件内核设计-negiko-node--negikod)
7. [零 DOM 跨端硬件加速终端 (`negiko-term`)](#7-零-dom-跨端硬件加速终端-negiko-term)
8. [多人 Web 云端网关与数据存储 (`negiko-hub`)](#8-多人-web-云端网关与数据存储-negiko-hub)
9. [NSH 混合前端双视图规格 (`negiko-nshm` + `app/`)](#9-nsh-混合前端双视图规格-negiko-nshm--app)
10. [配置文件规范 (`hub.toml` / `node.toml`)](#10-配置文件规范-hubtoml--nodetoml)
11. [分阶段实施计划与验收清单 (Roadmap)](#11-分阶段实施计划与验收清单-roadmap)
12. [v7 模块与信任边界](#12-v7-模块与信任边界)

---

## 1. 产品定位与核心架构原则

### 1.1 两大核心功能空间
1. **功能一：类 Grok Bot 极速对话空间 (`BotView`)**
   - 极简、秒开、零干扰的流式对话体验；
   - 原生对接业界最通用的三大标准 API 协议：**`POST /v1/responses`**、**`POST /v1/chat/completions`**、**`POST /v1/messages`**；
   - 支持多人网页端「管理员配置服务器共享池 + 用户个人自行配置（BYOK）」无缝混排与会话中途无损切模型；
   - 支持 **一键派发 (`Dispatch to Workspace`)**：在对话页聊清楚方案后，一键携带上下文派发给任意在线本地机器上的指定 CLI Agent 落地执行。
2. **功能二：多 CLI 与本地程序协同工作区 (`StudioView`)**
   - 统一纳管本机及多台配对远程电脑上的各类 AI Coding CLI（Claude Code、Codex、Gemini CLI、OpenCode 等）与传统命令行工具；
   - 同时具备受控操作目标机器本地程序的能力（唤起本地 IDE 并定位文件行列、浏览工作区目录与 Git 状态、执行本地自定义脚本/构建任务）。

### 1.2 四条架构铁律（避坑准则）
1. **区分结构化事件与终端画面**：聊天卡片使用 ACP 或 Pi RPC 的原生事件。Native-PTY 原样渲染 CLI 的 TUI，只识别运行状态与审批提示，不把 ANSI 字节重建成聊天记录。
2. **统一内部事件总线 (`UnifiedEvent`)**：三大 HTTP LLM API 的 SSE 流与本地结构化 CLI 的输出在底层全部收敛为同一套结构化事件流，前端 80% 以上的流式消息、思考块、工具状态组件直接复用。
3. **零 DOM 终端自绘**：不引入 `xterm.js` 等重 DOM 终端库，基于 NSH 原生提供的 **`GpuView` (`wgpu`) + 自研纯 Rust `negiko-term`（融合 Congminal VT/Grid/Reflow/Search/Links/OSC 7 & 133/Kitty 16 MiB RGBA 图形管线与共享资源预算）+ 1×1 透明光标跟随 IME 输入代理**，一套 Rust 渲染管线同时在桌面端（Metal/DX12/Vulkan）与 Web 端（WASM + WebGPU/WebGL2）实现 120FPS 终端渲染与断线秒恢复。
4. **内核与传输解耦**：本地中间件能力封装为独立库 `negiko-node`。原生桌面端可在进程内直接嵌入运行（开箱即用无需起后台），也可编译为几 MB 的单文件无头守护进程 `negikod` 反向连接云端 `negiko-hub` 接受网页端远程操控。

---

## 2. 系统总体拓扑与三种运行形态

```mermaid
flowchart TD
    subgraph Cloud["多人 Web 云端层 (negiko-hub + NSH Web)"]
        WebUI["NSH Web 前端 (TSX + negiko-nshm.wasm)"]
        Hub["negiko-hub (Axum 多租户网关)"]
        SharedKeys["管理员服务器共享 API 池 (密钥不出服务端)"]
        UserKeys["用户个人 API 配置 (BYOK 加密存储)"]
        SQLite[("SQLite (用户/会话/节点绑定)")]

        WebUI <-->|"HTTPS / WSS (单连接双帧)"| Hub
        Hub --> SharedKeys
        Hub --> UserKeys
        Hub --> SQLite
    end

    subgraph LocalHost["用户本地机器 (本机可用 + 接受网页远程下令)"]
        DesktopUI["NSH 原生桌面端 (TSX + QuickJS + negiko-nshm)"]
        NodeCore["negiko-node (自研本地中间件内核)"]
        LocalKeys["本机 API 配置 (~/.config/negiko)"]
        ACPHost["ACP 进程宿主 (stdio JSON-RPC)"]
        PTYHost["原生 PTY 引擎 (portable-pty + negiko-term 快照)"]
        LocalOps["本地程序与系统控制器 (带三级安全闸门)"]

        DesktopUI <-->|"进程内 Channel 或本地 IPC"| NodeCore
        NodeCore --> LocalKeys
        NodeCore --> ACPHost
        NodeCore --> PTYHost
        NodeCore --> LocalOps
    end

    NodeCore <-->|"反向加密 WSS 隧道 (配对凭证 + 双向指令/事件流)"| Hub
    SharedKeys -->|"negiko-llm"| APIs["/v1/responses | /v1/chat/completions | /v1/messages"]
    UserKeys -->|"negiko-llm"| APIs
    LocalKeys -->|"negiko-llm"| APIs
    ACPHost <-->|"stdio"| Agents["Claude Code / Codex / Gemini CLI / OpenCode"]
    PTYHost <-->|"PTY"| RawCLI["Shell / Native-PTY Agent / ACP 工具进程"]
    LocalOps -->|"OS Command"| NativeApps["Cursor / VS Code / Zed / Finder / Git / 本地脚本"]
```

### 三种运行形态说明
- **形态 A — 本机独立模式**：启动 `negiko` 原生桌面应用，`negiko-nshm` 在进程内直接拉起 `negiko-node` 与 `negiko-llm`。无需部署任何公网服务即可在本地使用 Grok Bot 对话与本地 CLI 工作区。
- **形态 B — 多人纯网页模式**：用户通过浏览器登录部署在服务器上的 `negiko-hub`，即使电脑未安装本地端，也可直接使用管理员配置的共享模型或个人配置的 API Key 进行高速对话。
- **形态 C — 网页 $\leftrightarrow$ 本地双向协同模式**：
  - 本地运行 `negikod` 守护进程（或在本地桌面端开启“接入云端 Hub”），主动出站建立 `wss://<hub-domain>/api/v1/bridge` 加密长连接（彻底规避 HTTPS 网页直连 `ws://127.0.0.1` 的浏览器混合内容与 PNA 拦截）；
  - **网页远控本地**：用户在外部浏览器或移动设备网页上选中自己在线的本地节点，远程创建本地 CLI 会话、审批文件写入、查看实时终端、触发本地程序；
  - **本地接管与主权控制**：本机可实时同步观察网页下发的会话并随时插手输入，同时本机保留最高权限开关（随时降级为“高危操作需本机二次确认”或一键切断远控）。

---

## 3. 工程目录结构与依赖选型矩阵

### 3.1 目录树规划

```text
negiko/
├── Cargo.toml                      # Workspace 根配置 (resolver = "2")
├── ARCHITECTURE.md                 # 本架构与实施计划文档
├── crates/
│   ├── negiko-protocol/            # [Native + WASM] 零 OS 依赖的纯协议与模型定义
│   │   └── src/
│   │       ├── lib.rs
│   │       ├── thread.rs           # CanonicalThread / Message / ContentBlock
│   │       ├── event.rs            # UnifiedEvent (收敛 3 类 API 与 ACP 事件)
│   │       ├── rpc.rs              # ControlFrame (Client <-> Hub <-> Node 信令)
│   │       ├── binary.rs           # BinaryFrame 编解码 ([1B type][16B uuid][bytes])
│   │       └── provider.rs         # ProviderProfile (ServerShared / UserPersonal)
│   │
│   ├── negiko-llm/                 # [Native] 三大 LLM API 请求构造与流式归一化引擎
│   │   └── src/
│   │       ├── lib.rs
│   │       ├── router.rs           # 统一分发 trait LlmDriver
│   │       ├── responses.rs        # OpenAI POST /v1/responses 适配器
│   │       ├── completions.rs      # OpenAI POST /v1/chat/completions 适配器
│   │       └── messages.rs         # Anthropic POST /v1/messages 适配器
│   │
│   ├── negiko-term/                # [Native + WASM] 纯 Rust Congminal VT/Grid/Reflow/Search/Links/Kitty 16 MiB RGBA + wgpu 渲染内核
│   │   └── src/
│   │       ├── lib.rs              # ScreenState 门面、快照编解码、选区、搜索、链接与 OSC 7/133
│   │       ├── vt.rs / term/       # 纯 Rust VT 解析器、紧凑网格、步进式历史重排与宽字符排版
│   │       ├── graphics/ / image/  # Kitty 16 MiB RGBA 内联图形与 PNG 解码
│   │       ├── resources/          # 共享内存准入账本 (Budget / Lease / Tracked)
│   │       └── gpu.rs              # wgpu 背景/字形/Kitty 图形单通道渲染管线 (Unifont + Nerd Fonts)
│   │
│   ├── negiko-monitor/             # [Native] 零 sysinfo 原生 (libc/Win32) 与单次 SSH 远端监控 (256 KiB 预算)
│   │   └── src/
│   │       ├── lib.rs              # LocalMonitor / Top-5 进程 / 网络吞吐增量 (100% 安全对外 API)
│   │       ├── native.rs / disk/   # 原生 CPU/内存/卷元数据采样
│   │       └── remote.rs           # 单次有界 ssh /proc + df + ps 远端 Linux 采样
│   │
│   ├── negiko-toksave/             # [Native + WASM] 缓存保活省流内核 (CLI/文件/Diff 压缩、SHA-256 读去重、LazyToolRegistry、TokenSavingsLedger)
│   │   └── src/
│   │       ├── lib.rs              # 统一压缩入口与 Token 账本快照
│   │       ├── lazy_tools.rs       # 延迟工具分组投影 (`activate_tool_group`) 与确定性排序
│   │       └── compress.rs         # 命令/代码/Diff 脱水与去重
│   │
│   ├── negiko-browser/             # [Native] 纯 Rust CDP 网页自动化引擎 (Ref-DSL `@b<N>`、同页 Delta、batch 宏、SSRF 隔离、CAPTCHA 硬停与本地审批闸门)
│   │   └── src/
│   │       └── lib.rs
│   │
│   ├── negiko-computer/            # [Native] 零抢焦后台桌面控制引擎 (macOS AX 8 级折叠、`@c<N>` Ref-DSL + Delta、batch 宏、单窗截图、防自篡改与本地审批闸门)
│   │   └── src/
│   │       └── lib.rs
│   │
│   ├── negiko-node/                # [Native] 自研本地中间件核心库 (#![forbid(unsafe_code)])
│   │   └── src/
│   │       ├── lib.rs
│   │       ├── config.rs           # node.toml 解析与安全策略
│   │       ├── acp_host.rs         # 基于 agent-client-protocol 的 stdio 宿主与 Diff/审批拦截
│   │       ├── pi_host.rs          # Pi --mode rpc 原生宿主
│   │       ├── browser.rs / computer.rs # BrowserUse / ComputerUse 会话池、本地一次性审批与账本记账
│   │       ├── pty_manager.rs      # portable-pty 进程池 + 背压限流 + 内核实时 CWD + 前台进程检测
│   │       ├── ssh.rs / sftp.rs / askpass.rs # 统一 SSH 通道、隔离 Askpass 与 2-worker/64-queue 可断点续传 SFTP v3
│   │       ├── mcp.rs              # 完整 MCP 客户端 (tools/resources/prompts、Header 脱敏、熔断器)
│   │       ├── local_ops.rs        # 本地应用唤起、安全沙箱目录树、Git/Worktree、自定义 Recipe
│   │       └── hub_connector.rs    # 反向 WSS 重连状态机 (`?resume_seq=` 断点补帧)、配对握手与心跳
│   │
│   ├── negiko-hub/                 # [Native Bin] 多人 Web 服务端网关
│   │   └── src/
│   │       ├── main.rs
│   │       ├── auth.rs             # 多用户登录/Session/JWT 与配对码签发
│   │       ├── db.rs               # SQLite 存储与 API Key AEAD 加密落盘
│   │       ├── llm_gateway.rs      # 共享池配额校验与 SSE 流转发
│   │       └── bridge_hub.rs       # User <-> Web Clients <-> Paired Local Nodes 路由表
│   │
│   ├── negikod/                    # [Native Bin] 无头本地守护进程与外部 CLI 省流工具
│   │   └── src/main.rs             # `negikod start` / `pair` / `status` / `exec` / `tok-stats` / `mcp-proxy` / `service`
│   │
│   └── negiko-nshm/                # [Native + WASM] NSH Rust 扩展模块
│       └── src/
│           ├── lib.rs
│           ├── transport.rs        # Desktop 进程内直连 vs Web WASM WebSocket 抽象
│           ├── store.rs            # 暴露给 TSX 的响应式会话与节点状态
│           └── gpu_terminal.rs     # 挂载 negiko-term 到 NSH GpuView 组件
│
└── app/                            # [NSH TSX 前端工程]
    ├── nsh.json
    └── src/
        ├── App.tsx                 # 全局布局、连接指示器、快捷键中枢
        ├── views/
        │   ├── BotView.tsx         # 类 Grok Bot 极速对话页 + 一键派发抽屉
        │   └── StudioView.tsx      # 多节点 CLI 分屏工作区
        └── components/
            ├── StreamMessage.tsx   # 通用流式消息组件 (BotView 与 AcpAgentPane 共用)
            ├── AcpAgentPane.tsx    # ACP 面板 (内联 Diff 对比 + [允许/拒绝] 审批卡)
            ├── TerminalPane.tsx    # GpuView 终端画布 + 1x1 透明光标跟随 IME 输入层
            ├── LocalActionDock.tsx # 远程/本地唤起 IDE、Git 变更速览、快捷脚本栏
            └── SettingsModal.tsx   # 共享模型列表、个人 BYOK 接口配置、节点配对管理
```

### 3.2 核心 Rust Crates 依赖选型

| 领域 | 选定 Crate | 选型理由与注意事项 |
| :--- | :--- | :--- |
| 跨端 UI 框架 | `longbridge/nsh` (`nsh-core`, `nsh_ui`, `nshm`) | TSX 布局热重载 + Rust `nshm` 原生扩展 + `GpuView` 自定义 `wgpu` 表面 |
| 异步与网络 | `tokio`, `axum`, `tokio-tungstenite`, `reqwest` | Rust 生态标准组合；注意 `negiko-protocol` 与 `negiko-term` 禁用 `tokio` 原生特性以保证 `wasm32` 编译纯净 |
| SSE 流解析 | `eventsource-stream` + `futures-util` | 稳定处理跨 chunk 拆包的 SSE `event:` 与 `data:` 帧 |
| ACP 协议 | `agent-client-protocol`, `agent-client-protocol-schema` | Zed 官方维护的 Rust 原生 ACP 标准实现，免手写底层 JSON-RPC 状态机 |
| 伪终端与解析 | `portable-pty`, `negiko-term` | `portable-pty` 跨 macOS/Linux/Win ConPTY 最稳；`negiko-term` 融合 Congminal 纯 Rust VT/Grid/Reflow/Search/Links/OSC 7 & 133/Kitty 图形引擎，零 OS 依赖可同时跑在服务端与 WASM |
| 系统监控 | `negiko-monitor` (`libc` / Win32 / `ssh`) | 零 `sysinfo`、256 KiB 共享预算，隔离全部 OS FFI 保持 `negiko-node` `#![forbid(unsafe_code)]`，支持本机原生与远端 Linux 单次 SSH 采样 |
| GPU 终端文字 | `wgpu`, `glyphon` (基于 `cosmic-text`) | `glyphon` 原生支持 CJK 宽字符排版、Fallback 字体与纹理图集缓存，极易嵌入 NSH `GpuView` |
| 数据库与加密 | `sqlx` (SQLite), `chacha20poly1305`, `argon2` | 单文件 SQLite 易于部署备份；服务端存储的共享/个人 API Key 必须经 AEAD 加密落盘 |
| 省流与缓存保活 | `negiko-toksave` | 零破坏 Prompt Cache 的工具输出脱水、SHA-256 读去重、`LazyToolRegistry` 延迟 Schema 与 `TokenSavingsLedger` 账本 |
| 网页与桌面控制 | `negiko-browser`, `negiko-computer` | 纯 Rust CDP Ref-DSL (`@b<N>`) 与后台零抢焦 macOS AX (`@c<N>`) 引擎，增量 Delta 补丁、批量宏、防自篡改与本地审批闸门 |
| 文件差异对比 | `similar` | 在 `negiko-node` 拦截 ACP 文件修改时，快速生成结构化 Unified Diff 行数据 |

---

## 4. 统一协议契约设计 (`negiko-protocol`)

### 4.1 协议无关的标准会话模型 (`CanonicalThread`)
为保证同一个对话中**可随时在 `responses`、`completions`、`messages` 之间切换模型**，且能**一键将历史上下文派发给本地 ACP CLI**，内部绝不直接存储某一家厂商的原始 JSON，而是存储以下标准结构：

```rust
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CanonicalMessage {
    pub id: Uuid,
    pub role: Role, // System | User | Assistant | Tool
    pub blocks: Vec<ContentBlock>,
    pub created_at_ms: i64,
    pub model_tag: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ContentBlock {
    Text { text: String },
    Thinking {
        text: String,
        /// Anthropic /v1/messages 多轮工具调用回传必填的签名；其他协议为 None
        signature: Option<String>,
    },
    Image { mime_type: String, data_base64: String },
    ToolUse { call_id: String, name: String, input_json: String },
    ToolResult { call_id: String, content: String, is_error: bool },
}
```

### 4.2 统一流式事件总线 (`UnifiedEvent`)
三大 API 适配器与本地 ACP 宿主全部向前端产出同一套事件枚举：

```rust
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum UnifiedEvent {
    TurnStarted { turn_id: Uuid, provider_or_agent: String },
    ThinkingDelta { text: String, signature_delta: Option<String> },
    TextDelta { text: String },
    ToolCallStarted { call_id: String, name: String, title: Option<String> },
    ToolCallArgsDelta { call_id: String, args_chunk: String },
    ToolCallStatus {
        call_id: String,
        status: ToolStatus, // Pending | Running | Completed | Failed | Rejected
        output_preview: Option<String>,
        locations: Vec<FileLocation>,
    },
    /// ACP 文件写入拦截生成的结构化前后对比
    DiffGenerated { call_id: String, path: String, unified_diff: String },
    /// ACP 权限请求或本地高危操作确认请求
    PermissionRequired {
        request_id: String,
        session_id: Uuid,
        title: String,
        detail: String,
        options: Vec<PermissionOption>, // AllowOnce | AllowSession | Deny
    },
    PermissionResolved { request_id: String, chosen_option_id: String, decided_by: String },
    TurnCompleted { usage: Option<TokenUsage>, stop_reason: String },
    Error { code: String, message: String },
}
```

### 4.3 单连接双帧多路复用协议 (`Web <-> Hub <-> Node`)
在单条 WebSocket 连接上按帧类型分流，兼顾开发便利性与终端吞吐性能：

1. **Text Frame（UTF-8 JSON 控制与结构化事件帧）**：
   ```json
   {
     "id": "req_01J...",
     "target_node_id": "node_macbook_pro",
     "payload": {
       "op": "acp.spawn",
       "agent": "codex",
       "cwd": "/Users/tenonsuzu/Documents/Codes/Negiko"
     }
   }
   ```
2. **Binary Frame（零编码损耗高速终端流）**：
   - 固定 17 字节包头 + 原始负载：`[1 Byte FrameKind][16 Bytes PtySessionUuid][Raw Bytes]`
   - `0x01`: `PtyStdin`（前端键盘/IME 输入发往本地 PTY）
   - `0x02`: `PtyStdout`（本地 PTY 输出流推往前端或用于增量更新）
   - `0x03`: `ScreenSnapshot`（重连时下发经压缩的 `negiko-term` 当前屏幕完整二维状态）

---

## 5. 三大 LLM API 引擎与双层密钥体系 (`negiko-llm`)

### 5.1 三大协议精确适配表

| 处理环节 | 1. OpenAI Responses (`POST /v1/responses`) | 2. Chat Completions (`POST /v1/chat/completions`) | 3. Anthropic Messages (`POST /v1/messages`) |
| :--- | :--- | :--- | :--- |
| **Endpoint 拼接** | `{base_url}/responses` | `{base_url}/chat/completions` | `{base_url}/messages` |
| **认证 Header** | `Authorization: Bearer <key>` | `Authorization: Bearer <key>` | 默认 `x-api-key: <key>` + `anthropic-version: 2023-06-01`；提供开关切换为 `Authorization: Bearer` 兼容第三方网关 |
| **上下文序列化** | 默认将 `CanonicalThread` 转为无状态 `input` 数组（保障中途切去其他协议不断档）；同渠道连续追问可选启用 `previous_response_id` | 转为标准 `messages` 数组；合并相邻同角色块；开启 `stream_options: {"include_usage": true}` | 抽离 `System` 为顶层 `system` 数组；严格保证 `user`/`assistant` 交替；自动在系统提示词与末尾倒数第二轮插入 `cache_control: {"type": "ephemeral"}` |
| **推理流提取** | 监听 `response.reasoning_summary_text.delta` 与 `response.reasoning_text.delta` | 同时兼容 `delta.reasoning_content`、`delta.reasoning`，并提供可选的首部 `<think>...</think>` 状态机剥离器 | 监听 `content_block_delta` 下的 `thinking_delta` **并同步累加 `signature_delta`** 存入 `CanonicalMessage` |
| **工具流提取** | `response.output_item.added` (`type == "function_call"`) + `response.function_call_arguments.delta` | 按 `delta.tool_calls[index]` 建槽位累加 `id`、`function.name` 与 `function.arguments` | `content_block_start` (`type == "tool_use"`) + `content_block_delta` (`input_json_delta`) |

### 5.2 多人端「管理员共享池 + 个人 BYOK」模型路由
- **`ProviderScope::ServerShared`（服务器共享）**：
  - 由管理员在 `hub.toml` 或后台录入，API Key 经服务端主密钥加密存储，**前端接口列表仅返回 `{ provider_id, display_name, protocol, models[], badge: "shared" }`，绝不向客户端暴露明文 Key**；
  - 支持配置可选的每用户每日请求数 / Token 限额。
- **`ProviderScope::UserPersonal`（个人自定义）**：
  - 用户在网页端自行添加个人的 `responses` / `completions` / `messages` 接口与 Key（加密绑定在该 `user_id` 名下；本机独立模式下则存于本地 `~/.config/negiko/providers.toml`）；
  - 在 Grok Bot 输入框的模型选择器中，`[共享]` 与 `[个人]` 模型合并展示、秒级切换。

---

## 6. 自研本地中间件内核设计 (`negiko-node` & `negikod`)

### 6.1 ACP 宿主模块 (`acp_host.rs`)
基于官方 `agent-client-protocol` crate 实现客户端宿主，无需关心各家 CLI 内部如何渲染 TUI：

- **内置开箱预设（同时支持 `node.toml` 自定义扩展）**：
  - `claude`: `npx -y @agentclientprotocol/claude-agent-acp`（若检测到全局已装二进制则直调，减少启动延迟）
  - `codex`: `npx -y @zed-industries/codex-acp`
  - `gemini`: `gemini --acp`
  - `opencode`: `opencode acp`
- **客户端侧回调能力实现（核心体验来源）**：
  1. **文件写入拦截与实时 Diff**：处理 ACP Agent 发来的文件修改请求时，先读取磁盘旧内容，用 `similar` 计算 Unified Diff 并向前端发出 `UnifiedEvent::DiffGenerated`，使网页端和桌面端都能看到媲美 IDE 的红绿变更卡片。
  2. **双端抢占式权限审批**：收到 Agent 的 `request_permission` 时，生成 `request_id` 并将 `oneshot::Sender` 存入挂起表，同时广播 `PermissionRequired`。用户在**远程网页**或**本机桌面**任意一端点击允许/拒绝，立即唤醒对应 `oneshot` 返回 JSON-RPC 响应并向另一端广播 `PermissionResolved` 消除弹窗。

### 6.2 原生 PTY 托管模块 (`pty_manager.rs`)
- 使用 `portable-pty` 拉起系统默认 Shell（macOS `zsh`、Linux `bash`、Windows PowerShell）或任意非 ACP 命令行程序，自动注入 `TERM=xterm-256color`、`COLORTERM=truecolor`。
- **双路输出管道**：PTY Master 读出的每一个字节块，一方面通过 Binary Frame `0x02` 实时推给正在订阅的前端，另一方面同步喂给常驻内存的 `negiko_term::ScreenState`（纯 Rust Congminal VT/Grid/Reflow 状态机，默认保留 5,000 行回滚缓冲与 OSC 7/133 语义追踪）。
- **断线重连零丢失**：网页关闭或刷新后再次点开该终端会话时，中间件先发送一帧 `0x03 ScreenSnapshot` 瞬间还原当前完整屏幕（含颜色、光标位置与 TUI 画面），再无缝衔接实时输出流。

### 6.3 本地程序与系统操作器 (`local_ops.rs`)
面向“网页远程操控本地程序”场景，提供结构化 RPC 能力与严格安全边界：

- **标准能力集**：
  - `local.open_app`：支持在本地机器上唤起编辑器/软件（如 `cursor --goto <file>:<line>`、`code --goto <file>:<line>`、`zed <path>`、系统文件管理器定位文件、默认浏览器打开本地开发端口）；
  - `local.fs`：受沙箱限制的目录树懒加载、轻量文本文件预览、工作区搜索；
  - `local.git`：读取指定目录的当前分支、`git status --porcelain` 变更列表、Worktree 列表与单文件 Diff；
  - `local.recipe`：一键触发用户在 `node.toml` 中登记的本地常用命令（如启动项目测试、打包构建、重启本地 Docker 服务），输出可绑定到一个 PTY 面板实时查看。
- **本机三级安全主权策略 (`SecurityMode`)**：
  1. `FullTrust`：允许同一账号认证通过的远程网页执行白名单目录内的所有 CLI 与程序操作；
  2. `PromptHighRisk`（默认推荐）：浏览目录、Git 状态与已授权会话对话直接放行；执行未登记的外部程序、访问白名单外目录或删除类高危操作时，必须在**本机**弹窗或命令行确认；
  3. `LocalOnly`：物理级一键断联开关，拒绝一切来自云端 Hub 的下行控制帧，仅服务本机 UI。

---

## 7. 零 DOM 跨端硬件加速终端 (`negiko-term`)

为了彻底摆脱 DOM 终端在刷日志时的节点爆炸与跨端割裂，在 `negiko-term` 中构建纯 Rust GPU 终端渲染器，并通过 `negiko-nshm` 接入 NSH 的 **`GpuView`**：

```mermaid
flowchart LR
    Stream["PTY Binary Frame / Snapshot"] --> Parser["negiko-term ScreenState (Congminal VT / Reflow / OSC 7 & 133 / Kitty 16 MiB RGBA)"]
    Parser --> BgPass["wgpu Pass 1: Instanced Quads (背景色块 / 光标 / 选区 / 搜索高亮)"]
    Parser --> TextPass["wgpu Pass 2: Bitmap Atlas + Kitty RGBA (Unifont BMP + Nerd Fonts + 内联图片)"]
    BgPass --> Surface["NSH GpuView (Desktop: Metal/DX12/Vulkan | Web: WebGPU/WebGL2)"]
    TextPass --> Surface
```

### 输入法（IME）、拖拽与剪贴板交互方案
- **光标跟随透明输入代理**：在 TSX 的 `<TerminalPane />` 组件中，`GpuView` 上层覆盖一个尺寸 `1px × 1px`、`opacity: 0` 的原生 NSH `TextInput`；
- 每当 `negiko-term` 光标位置 `(row, col)` 变化时，`negiko-nshm` 同步更新该隐藏输入框的相对像素偏移 `(col * cell_px_w, (row + 1) * cell_px_h)`；
- **效果**：无论是 macOS 原生窗口还是浏览器网页，敲中文时系统拼音候选框都会精准吸附在终端光标正下方；提交上屏字符串直接转为 `0x01 PtyStdin` 二进制帧发送；特殊按键（`Ctrl+C`、`Tab`、`Esc`、方向键）在 `onKeyDown` 层直接映射为标准 VT 转义序列。
- **鼠标选词复制、多行粘贴保护与文件拖拽**：完全在 Rust 网格层根据鼠标按下/拖拽/双击/三击的像素坐标换算 `(row, col)` 选区区间并高亮，复制时直接从 `negiko-term` 提取对应行文本写入剪贴板；支持 `Cmd/Ctrl+F` 全文搜索、多行粘贴确认守卫 (`PasteGuard`) 与本地文件/链接拖入 POSIX 单引号转义注入。

---

## 8. 多人 Web 云端网关与数据存储 (`negiko-hub`)

### 8.1 SQLite 核心表结构草案

```sql
-- 1. 用户表 (首个注册或配置文件指定者为 admin)
CREATE TABLE users (
    id TEXT PRIMARY KEY,
    username TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'member', -- 'admin' | 'member'
    daily_token_quota INTEGER,           -- NULL 表示不限额
    created_at INTEGER NOT NULL
);

-- 2. API 渠道配置表 (scope='shared' 为管理员配置；scope='personal' 归属具体 owner_user_id)
CREATE TABLE providers (
    id TEXT PRIMARY KEY,
    scope TEXT NOT NULL,                 -- 'shared' | 'personal'
    owner_user_id TEXT,                  -- shared 时为 NULL
    name TEXT NOT NULL,
    protocol TEXT NOT NULL,              -- 'openai_responses' | 'openai_completions' | 'anthropic_messages'
    base_url TEXT NOT NULL,
    encrypted_api_key BLOB NOT NULL,     -- ChaCha20-Poly1305 AEAD 加密存储
    extra_headers_json TEXT,             -- 如 Anthropic Bearer 模式或自定义 Header
    models_json TEXT NOT NULL,           -- 可用模型 ID 与能力标记列表
    enabled INTEGER NOT NULL DEFAULT 1
);

-- 3. 已配对的本地中间件节点表
CREATE TABLE paired_nodes (
    node_id TEXT PRIMARY KEY,
    owner_user_id TEXT NOT NULL REFERENCES users(id),
    display_name TEXT NOT NULL,
    device_token_hash TEXT NOT NULL,     -- 配对成功后签发的长期设备 Token 哈希
    os_info TEXT,
    last_seen_at INTEGER
);

-- 4. 云端对话会话与标准消息表 (驱动多人 Grok Bot 历史漫游)
CREATE TABLE threads (
    id TEXT PRIMARY KEY,
    owner_user_id TEXT NOT NULL REFERENCES users(id),
    title TEXT NOT NULL,
    active_provider_id TEXT,
    active_model TEXT,
    updated_at INTEGER NOT NULL
);

CREATE TABLE messages (
    id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    role TEXT NOT NULL,
    blocks_json TEXT NOT NULL,           -- 序列化后的 Vec<ContentBlock>
    created_at INTEGER NOT NULL
);
```

### 8.2 多租户节点配对与隔离机制
1. 用户登录网页端，点击「连接新本地电脑」，`negiko-hub` 生成一个 **5 分钟有效的一次性 6 位配对码**（内存中绑定 `code -> user_id`）。
2. 用户在本地运行 `negikod pair 839204 --hub https://negiko.example.com`（或在本地桌面端输入该配对码）。
3. `negikod` 换取专属高强度随机 `device_token` 存入 `~/.config/negiko/credentials.toml`，后续每次启动自动通过 `wss://.../api/v1/bridge` 认证上线。
4. **严格租户隔离**：`bridge_hub.rs` 中的连接路由表以 `(user_id, node_id)` 为复合键，任何来自网页端的指令在转发前强制校验 `session.user_id == node.owner_user_id`，从根源杜绝跨用户越权访问他人本地机器。

---

## 9. NSH 混合前端双视图规格 (`negiko-nshm` + `app/`)

### 9.1 视图一：`BotView.tsx`（v2 常驻 Bot 名册）
- 左栏按 Bot 而非按对话列出联系人；每个 Bot 绑定节点和独立目录，选择 API 模型或常驻 ACP CLI 会话。桌面名册保存在 `negiko.local.bots`，Hub 以用户隔离 `/api/v1/bots`。
- API 可启用工作区工具（列目录、读取、写入、执行命令、Git 状态），每次提问最多八轮。Node 对目录能力做二次收窄；写入前显示统一差异并校验版本，审批后原子替换。命令在 macOS sandbox-exec 或 Linux bubblewrap 内执行，不支持隔离时拒绝。macOS 下额外只读放行 `/opt/homebrew`、`/usr/local`、`/dev/urandom` 和 `/dev/random`。ACP 客户端文件回调检查工作区，CLI 本身需受信任。
- **极简中心化布局**：无会话时居中大输入框，开聊后平滑过渡为沉浸式瀑布流；
- **模型快切胶囊**：按 `[共享]` 与 `[个人]` 分组展示所有可用模型，标注底层协议图标（`Responses` / `Completions` / `Messages`），支持快捷键一键呼出过滤；
- **思考过程优雅折叠**：实时滚动推理摘要并计时，正文开始输出后自动收起为一行摘要条（可点击展开检查完整思维链）；
- **一键派发抽屉 (`Dispatch to CLI`)**：
  - 每条回复底部与输入框旁提供 **`派发到本地工作区 ->`** 按钮；
  - 点击后选择：**目标在线节点**（如 `本机` / `MacBook-Pro`） + **工作目录** + **目标 ACP Agent**（`Claude Code` / `Codex` / `Gemini` / `OpenCode`）；
  - 自动将当前讨论结论打包为结构化任务简报，切入 `StudioView` 并立即拉起该本地 CLI 开始干活。

### 9.2 视图二：`StudioView.tsx`（多 CLI 与本地程序工作区）
- **左侧工作区与会话树**：汇总固定项目、在线节点授权根及会话目录。按节点和路径边界筛选，启动和派发共用子目录选择器。根会话按“进行中 / 今天 / 昨天 / 过去 7 天 / 更早”排列，优先展示待批准任务，活动子会话保持父级可见，已完成子项默认折叠。
- **历史与生命周期**：桌面本机和不同 Hub 来源、账号分开保存固定项目与最近 300 条会话元数据（含父 ID、标题、时间）。不保存终端字节或 ACP 正文；重开创建新进程，不重放旧输入；重开配方会重新执行该配方。派生会话及 PTY 配方继承父目录与节点。
- **右侧动态分屏画布（支持单屏 / 左右双栏 / 田字四分屏）**：
  - 侧栏和嵌套分屏支持拖动调宽、调高，窄屏切换抽屉；底部动作栏可折叠。终端支持滚轮回溯、回到实时输出和缩放联动 PTY 尺寸；ACP 支持图文附件、文件引用、IDE 跳转与 DiffView 审阅。
  - 每个分屏槽位可任意挂载 **ACP 结构化 Agent 面板** 或 **原生 GPU 终端面板**；
  - 画布底部为焦点面板提供 **本地快捷动作栏 (`LocalActionDock`)**：查看当前目录未提交的 Git 变更数，一键点击「在目标电脑的 Cursor / VS Code / Zed 中打开」或运行预设构建脚本。

---

## 10. 配置文件规范 (`hub.toml` / `node.toml`)

### 10.1 本地中间件配置 `~/.config/negiko/node.toml`

```toml
node_name = "Tenon-MacBook"
security_mode = "prompt_high_risk" # "full_trust" | "prompt_high_risk" | "local_only"

# 允许远程网页浏览与启动 CLI 的根目录白名单
allowed_roots = [
  "/Users/tenonsuzu/Documents/Codes"
]

[hub]
enabled = true
url = "wss://negiko.example.com/api/v1/bridge"

# ACP Agent 启动命令注册表 (可覆盖内置预设或新增自研 Agent)
[acp_agents.claude]
label = "Claude Code"
command = "npx"
args = ["-y", "@agentclientprotocol/claude-agent-acp"]

[acp_agents.codex]
label = "Codex"
command = "npx"
args = ["-y", "@zed-industries/codex-acp"]

[acp_agents.gemini]
label = "Gemini CLI"
command = "gemini"
args = ["--acp"]

[acp_agents.opencode]
label = "OpenCode"
command = "opencode"
args = ["acp"]

# 允许网页一键触发的本地快捷动作
[[recipes]]
id = "cargo-check"
label = "运行 Cargo Check"
command = "cargo"
args = ["check", "--workspace"]
run_in_pty = true
```

### 10.2 多人服务端配置 `hub.toml`

```toml
bind_addr = "0.0.0.0:8787"
database_url = "sqlite://./negiko_hub.db?mode=rwc"
# 用于加密落盘 API Key 的 32 字节主密钥建议从环境变量 NEGIKO_MASTER_KEY 注入

# 管理员预置的服务器共享 API 池 (也可在网页管理面板动态增删)
[[shared_providers]]
id = "shared-responses"
name = "主力 Responses 接口"
protocol = "openai_responses"
base_url = "https://api.openai.com/v1"
api_key_env = "SHARED_OPENAI_API_KEY"
models = ["gpt-5", "o3"]

[[shared_providers]]
id = "shared-grok"
name = "Grok 极速通道"
protocol = "openai_completions"
base_url = "https://api.x.ai/v1"
api_key_env = "SHARED_XAI_API_KEY"
models = ["grok-4"]

[[shared_providers]]
id = "shared-claude"
name = "Claude Messages 接口"
protocol = "anthropic_messages"
base_url = "https://api.anthropic.com/v1"
api_key_env = "SHARED_ANTHROPIC_API_KEY"
auth_style = "x-api-key" # 或 "bearer"
models = ["claude-sonnet-4-5", "claude-opus-4-5"]
```

---

## 11. 分阶段实施计划与验收清单 (Roadmap)

建议严格按**自底向上、每层可独立命令行/脚本验收**的节奏推进，避免前端与底层同时铺开导致联调困难：

### Phase 1：协议底座与三大 API 归一化引擎 (`negiko-protocol` + `negiko-llm`)
- [ ] 初始化 Cargo Workspace，建立 `negiko-protocol`，确保同时通过 `cargo check` 与 `cargo check --target wasm32-unknown-unknown`。
- [ ] 实现 `CanonicalThread` 到 `openai_responses`、`openai_completions`、`anthropic_messages` 的请求转换器。
- [ ] 实现三套 SSE 状态机，涵盖文本流、推理思考流（含 Anthropic `signature_delta` 留存与 Completions `reasoning_content` 兼容）以及流式 Tool Call 拼装。
- **验收标准 (DoD)**：编写一个最小命令行集成测试，在**同一个 `CanonicalThread` 会话**中先用 `completions` 提问，第 2 轮切到 `messages` 追问，第 3 轮切到 `responses` 调用工具，全程输出干净一致的 `UnifiedEvent` 且上下文完全衔接。

### Phase 2：自研本地中间件内核与守护进程 (`negiko-node` + `negikod` + `negiko-term` 状态层)
- [ ] 在 `negiko-term` 中构建纯 Rust `ScreenState`，实现字节流喂入、历史重排、脏行标记与 `ScreenSnapshot` 序列化。
- [ ] 在 `negiko-node` 中接入 `portable-pty`，打通本地 WebSocket 二进制帧 `0x01/0x02/0x03` 读写与 `resize`。
- [ ] 在 `negiko-node` 中接入 `agent-client-protocol`，实现 `acp_host`（子进程管理、文件写入 `similar` Diff 拦截、`oneshot` 挂起权限审批）。
- [ ] 实现 `local_ops`（白名单目录校验、打开本地编辑器、Git 状态读取、三级安全模式拦截）并封装出 `negikod` CLI。
- **验收标准 (DoD)**：本地启动 `negikod`，用测试脚本连上本地 WS：① 能驱动 `codex-acp` / `claude-agent-acp` 跑完一次带文件修改审批的交互；② 启动 `zsh` 执行 `htop` 或彩色输出后断开重连，能通过 `ScreenSnapshot` 完整还原当前屏幕矩阵；③ 发送 `local.open_app` 能正常唤起本地编辑器。

### Phase 3：多人 Web 云端网关与反向隧道合龙 (`negiko-hub`)
- [ ] 使用 `axum` + `sqlx (SQLite)` 搭建用户注册/登录、管理员角色判定与 ChaCha20-Poly1305 密钥加密存取。
- [ ] 实现 `ServerShared` 共享模型池 + `UserPersonal` 个人模型合并查询接口及服务端 SSE 代理网关。
- [ ] 实现 6 位配对码握手接口与 `bridge_hub` 多租户 WebSocket 路由表，在 `negiko-node` 中完成 `hub_connector` 断线指数退避自动重连。
- **验收标准 (DoD)**：启动 `negiko-hub`，注册 User A 与 User B；`negikod pair` 绑定到 User A 后，User A 的连接可顺畅双向收发本地 ACP/PTY 帧，而 User B 尝试向该 `node_id` 发指令被网关 100% 拒绝。

### Phase 4：NSH 混合工程与类 Grok Bot 极速页 (`negiko-nshm` + `BotView.tsx`)
- [ ] 初始化 `app/` NSH TSX 工程与 `negiko-nshm` 扩展 crate，打通双模式 `Transport`（桌面端直连进程内 `negiko-node`，`--target web` 走浏览器 WebSocket 连 `negiko-hub`）。
- [ ] 完成 `SettingsModal.tsx`（共享模型展示、个人三协议接口增删、节点配对码生成）与通用 `<StreamMessage />` 组件。
- [ ] 完成 `BotView.tsx` 极速流式对话、思考折叠与会话中途切模型体验。
- **验收标准 (DoD)**：`nsh run`（原生桌面端）与 `nsh package --target web`（挂载到 `negiko-hub` 多人访问）均能流畅使用类 Grok Bot 页面对话。

### Phase 5：GPU 终端渲染、多 CLI 工作区与全链路收官 (`negiko-term` GPU 层 + `StudioView.tsx`)
- [x] 在 `negiko-term` 中基于 `wgpu` + `glyphon` 实现网格背景与等宽/CJK 字形图集渲染管线，并通过 `negiko-nshm` 注册为 NSH `GpuView` 组件。
- [x] 在 `TerminalPane.tsx` 中叠放 1×1 透明光标跟随输入框，调通中英文 IME 候选框定位、键盘快捷键转义与鼠标网格选词复制。
- [x] 完成 `AcpAgentPane.tsx`（内联 Diff 渲染 + 权限审批按钮）、左侧三态聚焦栏与分屏容器 `StudioView.tsx`，并接通 `BotView` 的「一键派发到本地 CLI 工作区」闭环。

### v3 全功能对标演进 (Stages 1–3)
- **Stage 1 — 双驱动 CLI 宿主 + 完整 ACP `0.9.5` + 持久化转录**：
  - `negiko-node` 新增登录 Shell `PATH` 发现（含 `pi` 与 `agy` 预设）、`pi --mode rpc` 宿主（严格 LF JSONL、`get_state`/`set_model`/`set_thinking_level`/`get_commands`/`get_session_stats`、流式 `steer`/`follow_up`、`write`/`edit` Diff 快照、`extension_ui_request` 审批、`compact`、`--session` 恢复）以及完整 ACP `0.9.5` `terminal/*`、`modes`、`config_options`、`Plan`、`load_session`。
  - 本地 `<config_dir>/studio_sessions/<id>.json` 与云端 `studio_sessions` 表实现多租户隔离的 Studio 会话全文转录存储与按需加载。
- **Stage 2 — Git/Worktree 生命周期 + SSRF Web 工具 + 项目规则 + MCP 客户端 + 子代理编排 + 配额遥测**：
  - 完整 Git Diff（含未跟踪文件合成 Diff 与 `-flag` 防注入）、Stage/Unstage、Commit、Branch/Checkout 以及 `.negiko/worktrees/<slug>` 并行隔离工作树生命周期（自动写入 `info/exclude`、脏树拦截、`merge --no-edit` 合并清理）与 SHA-256 防冲突文件 CRUD。
  - `negiko-llm::WebClient` 提供严格 IP/DNS 固定与重定向逐跳校验的 `fetch_url`/`web_search`（Node RPC + Hub REST）；`sandbox` 自动安全读取 `AGENTS.md`/`CLAUDE.md`；`mcp.rs` 实现 Stdio/HTTP MCP JSON-RPC 2.0 工具发现/调用并透传到 ACP 会话；`orchestrator.rs` 实现 `subagent.spawn` -> `subagent.completed` 父子协同与工作树隔离；Hub 暴露 `GET /api/v1/account/usage` 实时配额遥测。
- **Stage 3 — 桌面级前端全面重构 (`app/`)**：
  - `AcpAgentPane` 集成模型/思考/模式/配置控制条、上下文进度与费用胶囊、折叠式 `Plan` 清单、`/` 命令补全、Pi 流式 `Steer`/`Queue`、`Sub-agent Report` 汇报卡及历史转录全文恢复与原位 `Resume`。
  - Studio 新增右侧可折叠 `WorkspaceInspector`（内联文件树 + `Editor` 编辑保存、Git Diff/Stage/Commit/Worktrees、Recipes）、侧边栏右键 `ContextMenu`、`ToastStack` 后台提醒及工作树隔离/子代理派发。
  - `BotView` 新增多话题切换、`◀ 1 / N ▶` 非破坏性分支切换、Web/规则/MCP/子代理工具开关、`SettingsModal` 集成 `Pi RPC` 驱动与 `MCP Servers` 配置探测，并在底栏展示实时配额与在线节点数。

### v5 `Negiko × Congminal` 统一架构 (Stages M1–M4)
- **Stage M1 — 纯 Rust Congminal 终端引擎与 Pure-P2 项目树**：
  - `negiko-term` 全面升级为 Congminal 纯 Rust VT/Grid/步进式历史重排/全文搜索/URL 与文件路径链接/OSC 7 & 133 Shell 语义集成/Kitty 16 MiB RGBA 内联图形与共享内存准入账本。
  - Pure-P2 项目树侧边栏区分品牌化 Harness 图标（`agy`、`codex`、`claude`、`pi`、`gemini`、`opencode`）与 `>_` 原生终端，集成 `Cmd/Ctrl+F` 搜索胶囊、多行粘贴保护 (`PasteGuard`) 与 OSC 133 命令退出徽章（`✓` / `!`）。
- **Stage M2 — 统一 SSH/SFTP v3 通道、全局命令面板与前台任务防误关**：
  - `negiko-node` 新增 `ssh.rs`（防 `-flag` 注入校验、`~/.ssh/config` 发现、端口转发、远端 Git 只读状态/Diff 与零守护远端 Harness）与有界原子写 `sftp.rs`（SFTP v3 客户端）；Studio 项目树/检查器与 Bot 助手共享同一 SSH/SFTP 通道。
  - 新增 VS Code 风格全局命令面板 (`⌘P` / `F1`，带右侧等宽快捷键键帽) 与基于 `pty.foreground_query` 的前台进程防误关弹窗 (`CloseGuard`)。
- **Stage M3 — 零 `sysinfo` 原生/SSH 监控与跨窗格通知中心**：
  - 新增 `crates/negiko-monitor`（256 KiB 预算、零 `sysinfo`，封装 Unix `libc` / Win32 FFI 与单次有界 SSH Linux `/proc` + `df` + `ps` 采样，保持 `negiko-node` `#![forbid(unsafe_code)]` 且零后台常驻轮询）。
  - 右侧 `WorkspaceInspector` 新增 `监控` (`Monitor`) 标签页（CPU/内存/磁盘/网络吞吐 + Top-5 进程 + 可配置超限告警 + 隐藏/切页即停）与 `通知与脚本` 跨窗格通知中心（点击直达对应会话），侧边栏非焦点会话支持琥珀色未读输出提示点 (`•`)。
- **Stage M4 — 多标签页栏、任意嵌套混合分屏树、命名工作区模板与 GPL-3.0-only 许可同步**：
  - Studio 顶部 `42px` 标题栏集成可横向滚动的 Congminal 多标签页栏（双击重命名、中键关闭、固定标签防误关保护、`⌘⌥1..8` / `⌘⌥M` 最近标签切换、未读与退出状态微徽章），并保留 `Single`/`Split`/`Grid` 快捷切换兼容。
  - 基于递归二元 `SplitNode` 树支持任意深度 `Harness + Terminal` 混合嵌套分屏（`⌘D` 左右分屏、`⌘Enter` 上下分屏并自动继承 OSC 7 实时 `shell_cwd` 与 SSH 通道、`⌘⌥Z` 临时最大化还原、`⌘⌥+方向键` 相邻分屏跳转）、终端文件拖入 POSIX 引号转义以及命名工作区模板保存与一键恢复（`⌘⇧S` / `⌘P`）。
  - 全仓库统一采用 **`GPL-3.0-only`** 许可，根目录配齐 `LICENSE`、`NOTICE` 与 `assets/licenses/*` 第三方许可声明。

---

## 12. v7 模块与信任边界

### 12.1 设置中心与工作台

`app/src/components/SettingsModal.tsx` 按四组索引 13 页，支持按中英文关键词定位。页面组件在 `app/src/settings/`，`Workspace` 负责状态、持久化与连接选择。

| 分组 | 页面 | 主要实现 |
| --- | --- | --- |
| 核心与界面 | 通用、对话与工作台、外观与主题、快捷键 | `GeneralAndChatTab`、`theme.ts`、键位覆盖；10 套主题及终端调色板 |
| 模型与节点扩展 | 模型与供应商、节点与 CLI 扩展 | `ProvidersMasterDetail`、`NodesAndCliMasterDetail`；模型发现、流式探测、CLI / SSH / MCP 诊断 |
| 省流与自动化 | Token 节省器、浏览器自动化、桌面控制 | `EnginesTabs`；账本、驱动配置、应用授权与审计 |
| 智能增强与系统 | 提示词与技能、长期记忆、联网搜索与定时、密钥与账户数据 | `IntelligenceTabs`；本地知识、自动化与凭据管理 |

Bot 与 Studio 共享产物预览、引用、@ 提及和全局搜索。`resident.ts` 管理生成中的追加队列与目标循环；`WorkspaceInspector` 根据工作区请求 Git 提交摘要。窗口截图只在用户选定窗口后才作为图像附件加入输入框。

### 12.2 协议与路由

`negiko-protocol/src/{v7_engines,v7_intelligence,v7_collab}.rs` 定义数据结构，`rpc.rs` 的 `ControlOp` 定义消息。NSH 通过 `negiko-native` 的 `Protocol.encodeControl/decodeControl` 往返校验 JSON。请求以 `id` 关联回复，接收端同时核对连接和目标节点。

- **本机**：`Workspace.requestLocal` 走独立本机连接。节点按 `Origin::Local` 校验引擎配置、扩展令牌与启动、应用授权与隐私面板、快速截图、账本重置、设置、知识库、凭据、定时任务和诊断；即便已配对也不把 Hub 请求当作本机请求。
- **云端**：不带 `target_node_id` 的模型请求由 Hub 按账户解析供应商并计量。带目标的房间读写、账本查询和工作区操作经 `negiko-hub/src/relay.rs` 转到已授权节点。节点侧 `ai.assist` 不向 Hub 暴露本机供应商；Git 摘要可用 `heuristic` 在仓库所在节点完成。
- **流式兼容**：`TurnModel` 与 `TurnCompletion` 仅是 Rust 包装。线上 `bot.turn_start` 仍使用顶层 `model`、`fallback_targets`、`previous_response_id`；`turn_completed` 仍使用顶层 `response_id`、`ttft_ms`、`duration_ms`、`resolved_model`。可选字段缺失时旧帧仍可读取。

### 12.3 三大引擎

- **TokSave**：`negiko-toksave` 按来源汇总调用次数、原始/压缩/节省量和耗时，保留最近 50 条事件，不记录原始输入。`negiko-node/src/savings.rs` 持久化账本；`token.preview_compress` 对 `cli`、`file`、`diff` 做纯预览，不执行命令或累计节省量。快照包含向量，跨所有权边界按需借用或克隆。
- **BrowserUse**：默认隔离 CDP。可选 MV3 扩展通过带令牌的 `127.0.0.1` WebSocket 中继接入本机浏览器，仅操作扩展自己创建且仍在 Negiko 组内的标签页。两种驱动复用快照、引用、操作审批与验证码停机逻辑。`localhost` / `127.0.0.1` 仅按显式端口放行；Hub 不继承本机端口例外或登录态。扩展不能像隔离代理一样固定 DNS 解析结果，安装与限制见 [Browser README](crates/negiko-browser/README.md)。
- **ComputerUse**：`negiko-computer/src/policy.rs` 按应用身份检查授权，保留最近 100 条操作审计。应用授权不覆盖永久拒绝规则、高风险操作审批或 macOS TCC。`computer.open_privacy` 仅打开系统设置；`computer.capture_window_quick` 按 PID 和窗口 ID 校验并返回 PNG。

### 12.4 工作区智能、模型韧性与协作室

`negiko-node` 将工作区智能拆分为以下模块：

- `settings_store` 递归合并 `settings.patch` 并原子保存；`skills_manager` 发现个人、Claude、Codex 和项目技能，个人技能写入 `~/.agents/skills/`。`memory_fts` 用 SQLite FTS5 检索记忆，并聚合 Studio 会话与技能命中。
- `search_engines` 使用 `web_search` 配置选择 DuckDuckGo、Brave、Tavily 或 SearXNG。`secrets_vault` 加密保存凭据，列表仅返回元数据，配置使用 `${SECRET:NAME}` 引用。`cron_scheduler` 按五段式时间表在许可目录中运行命令或配方；`probes` 负责 CLI、SSH、搜索与本地端口诊断。

`negiko-llm/src/router.rs` 按模型匹配密钥路由，并应用供应商超时。仅对 429/502/503/504 状态做有界重试；一旦交付正文或工具事件，不再回退重放。公开的 `PublicProviderInfo` 只带路由 ID 与模式，不含密钥。`assist.rs` 提供无工具的短请求，包括模型探测、目标判定和房间发言。

`BotRoomView` 按 @ 提及或成员顺序发起回合。`rooms.*` 通过 `BotRoomRecord` 传递标题、成员、目标、轮数上限、预算、暂停状态与消息；`negiko-node/src/rooms.rs` 使用独立锁文件和原子替换保存 `bot_rooms.json`。模型调用与房间存储分离，消息使用 `author_*` 和 `created_at_ms`。

## 13. Studio、消息与桌面集成

`negiko-protocol/src/{v8_studio,v8_multimodal}.rs` 定义数据，`rpc.rs` 定义严格的 `ControlOp`。以下新增节点操作只接受本机客户端，不开放给 Hub 或云工作区租户。

- **多智能体任务板**：`missions.rs` 将任务图原子保存至 `missions.json`（无配置目录时仅驻内存）。模型不可用时按目标分句生成 DAG；检查依赖后以 1–6 路并行调度 CLI。独立 Git worktree 汇入上游提交，验证命令限制在任务目录内、最长 120 秒。`missions.event` 推送进度和差异统计，用户审阅后再合并到当前工作区。
- **SSH 常驻节点**：`ssh_upgrade.rs` 探测远端平台、二进制与用户进程。默认仅启动已有 `negikod`；缺失时由用户选择 Cargo 安装或预置的 `~/.negiko/install-negikod.sh`。优先使用 systemd 用户服务，否则以 `nohup` 启动。凭据从本机密钥库解析，经 SSH 标准输入传输，不拼入命令行。
- **指哪改哪**：`LivePreviewPane.tsx` 从 WebView 提取点击元素，`preview_inspect.rs` 在许可工作区内按源码位置、ID、样式类和文本排序，返回最多三处文件与行号；由用户选择是否将摘要插入 Agent 输入框。
- **外部消息与语音**：`channels.rs` 用密钥库引用连接 Telegram、Discord、飞书及 Webhook，支持定时任务通知。Telegram 入站仅接受明确授权的发送者，空白名单拒绝全部。`voice.rs` 提供本地 Whisper 或兼容 API 听写、系统或云端语音合成及 `tts_cache` 缓存。
- **桌面入口**：`negiko-computer/src/{linux,windows}.rs` 通过受控子进程接入 X11/XWayland、AT-SPI 或 Windows PowerShell，沿用应用授权与审批策略。`desktopShell.ts` 管理托盘、应用菜单、Dock 菜单和 `⌥Space` 快捷键，唤起 Quick Chat Spotlight；不支持桌面能力的平台跳过注册。
