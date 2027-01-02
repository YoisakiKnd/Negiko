# Negiko

**把同一个项目带到电脑、手机和自托管服务器上。** 在 Bot 里交代任务，在 Studio 里看终端、改代码、审 Diff。电脑关机后，也可以登录自己的 Hub，直接使用服务器上的云端工作区。

当前测试版：**v0.1.0-alpha.4**（build 4） · [下载预发布包](https://github.com/YoisakiKnd/Negiko/releases) · [架构与协议](ARCHITECTURE.md) · [客户端手册](app/README.md)

## 双模式，共用一个终端

按 **⌘⇧E** 在 **日常终端** 与 **AI 工作台** 之间切换。两种模式、工作区抽屉和 **⌥Space** 呼出的 Quake 下拉终端共用节点上的 Negiko PTY 会话池。切换视图不会重启 Shell，正在跑的命令可以继续执行。

1. **选择运行位置**：按 **⌘N** 打开三栏启动器，依次选机器、目录和要启动的程序。机器按 **Cloud → 远端服务器（含 SSH）→ 本地电脑** 分组。Cloud 租户只开放受隔离的工作区能力，不运行原生 Agent。
2. **处理失败的命令**：本机默认 Shell 为 zsh、bash 或 fish 时，自动集成会用 OSC 133 标出命令、输出与退出状态。选中命令块后按 **⌘K** 让 AI 分析；接受灰色预览只会通过 `pty.paste` 粘贴建议，不发送回车。检查后自行执行。
3. **运行 CLI 智能体**：在支持的节点上，Claude Code 和 Codex 默认使用 Native-PTY，直接显示原生 TUI；需要结构化对话时可切换驱动。节点按 `negikod notify` 钩子、OSC 通知、屏幕识别的顺序判断状态。涉及权限时由你在本机决定，或在已授权的手机上签名审批，不会自动批准。

## 先选一种用法

| 目标 | 需要什么 | 工作实际在哪里执行 |
| --- | --- | --- |
| 只在电脑上用 | macOS 桌面端，选择 Local | 内嵌 Node，只访问授权目录；不要求 Hub 账号 |
| 浏览器或手机独立使用 | 一台运行 `negiko-hub` 的机器 | ☁️ Cloud Server，按用户分配持久目录 |
| 出门继续操作常驻电脑 | Hub + 已配对的桌面端或 `negikod` | 电脑主动反连 Hub，不必开放电脑的入站端口 |
| 手机直连电脑 | 电脑开启 LAN 网关，手机与电脑网络互通 | 已配对的电脑，不经过公网 Hub |
| 免安装 SSH | 有 SSH 配置的在线桌面节点 | 经该节点访问 SSH 主机，目标机不需要安装 Negiko |

### Bot + Studio

- **Bot**：常驻助手各有工作目录、模型、上下文与工具权限。可连接模型 API，也可使用节点上已有的 CLI 智能体。需要手动接管时，把任务交给 Studio。
- **Studio**：在同一工作区切换 Agent、文件、Git 和分屏终端。**Negiko 终端**（`negiko-term`）用 GPU 渲染终端；移动端提供扩展键盘，便于输入修饰键、方向键和控制序列。
- **三大省流与自动化引擎**：TokSave 压缩命令输出、按需加载工具并记录节省量；BrowserUse 用网页快照、元素引用和增量变化驱动浏览器；ComputerUse 在获授权的电脑上读取画面、操作桌面。优先用结构化工具，仅在需要时使用截图与桌面控制。

`negiko-hub` 管理账号、共享供应商、会话及 WebSocket 中继，并可直接托管 Web UI。`negikod` 是机器节点，不是另一个 HTTP 网站。**云端目录和电脑目录不会自动同步**；打开终端或应用补丁前，先核对当前机器与路径。

## 1. 部署远端服务器 + 网页端

> **先限制访问，再注册首个账号。** 首位注册者自动成为管理员，后续注册默认开放，成员可能使用共享额度和云端算力。首次启动请只允许自己的 IP、内网或 Tailscale 访问。公网长期使用应开启 HTTPS、限制注册和出站访问，并给用户设置配额。不要直接把 Alpha 服务暴露给不受信任的用户。

### 方案 A：下载即跑

在 Releases 中选择 `negiko-server-linux-x86_64.tar.gz`（Linux x86-64）或 `negiko-server-macos-arm64.tar.gz`（Apple Silicon）。压缩包已包含两个可执行文件、`web/` 和配置示例，不需要另装前端开发环境。

```sh
mkdir -p negiko && cd negiko
tar -xzf ../negiko-server-linux-x86_64.tar.gz
./negiko-hub --version
./negiko-hub --bind 0.0.0.0:8787
```

在另一终端执行 `curl -fsS http://127.0.0.1:8787/api/v1/health`，应看到 `ok: true`、`version: "0.1.0-alpha.4"` 和 `cloud_workspace: true`。仅在服务器本机或通过同机反代使用时，省略 `--bind` 即可只监听 `127.0.0.1:8787`。请保持进程运行，常驻部署用服务管理器固定工作目录和数据目录。

### 方案 B：Docker Compose

在源码仓库根目录执行（首次会编译 Rust 和 WebAssembly，需要联网）：

```sh
docker compose up -d
docker compose ps
docker compose logs -f negiko-hub
```

默认发布 `8787:8787`，以非 root 用户运行，命名卷 `negiko-data` 挂到 `/data`。升级用 `docker compose up -d --build`；不要用 `down -v` 删除数据。使用同机反代时，把端口改成 `127.0.0.1:8787:8787`，在服务下加 `command: ["--public-url", "https://hub.example.com"]`。需要配置文件时将自己的 `hub.toml` 只读挂载到 `/app/hub.toml`。

### 打开 Web UI，完成首次测试

1. 浏览器访问 `http://服务器地址:8787/`，不要把 `0.0.0.0` 当作访问地址。桌面浏览器会显示 **Negiko Web Hub**，默认填入当前站点。可切换中文 / EN，输入用户名和独立强密码，点 **注册账号**。已有账号点 **登录**。
2. 管理员进入 **设置 → 模型与供应商 → 全服共享**，选择协议，填写包含版本前缀的 Base URL（如 `https://api.openai.com/v1`）、API Key 与模型 ID，保存并测试。成员也能添加个人供应商。到 **账户与团队** 管理每日额度。
3. 在机器列表选择 **☁️ Cloud Server**，创建项目目录或克隆可信仓库，进入 Studio，开终端运行 `pwd`。也可以新建 API Bot，选好模型和目录，发一条测试消息。无需先配对电脑。
4. Linux 执行云端命令需要 Git、`/usr/bin/bwrap`（bubblewrap）及可用的用户命名空间；macOS 需要 `sandbox-exec`。容器内即使安装了 bwrap，宿主策略仍可能阻止嵌套沙箱。此时命令会被拒绝，健康接口只表示工作区已启用。优先改用支持沙箱的主机直接部署，不要为此开启特权容器。CLI Agent 也须安装在实际执行任务的机器上。

**HTTP 只用于受控测试。** Web 允许访问浏览器当前页面的同源 HTTP Hub；其他公网 HTTP 地址仍会被拒绝。局域网、回环、`100.64.0.0/10` 及 `.local`、`.lan`、`.ts.net` 可用于私网测试，例如 `http://box.tail1234.ts.net:8787`。请确认实际连接经过可信网络；HTTP 本身不保护密码和令牌。浏览器混合内容、跨域策略、系统网络权限仍然生效，建议始终由同一域名提供网页和 API。

### 持久化和配置

无需配置即可启动。需要调整时将 [hub.example.toml](hub.example.toml) 复制为工作目录下的 `hub.toml`，或传 `--config <FILE>`。相对路径按工作目录解析。

| 参数 | 默认行为 |
| --- | --- |
| `--bind <SOCKET_ADDR>` | 覆盖 `bind_addr`，默认 `127.0.0.1:8787` |
| `--data-dir <DIR>` | 默认 `./negiko-hub-data`；含 `negiko_hub.db`、`workspaces/<用户 UUID>/` 和自动生成的 `hub.master.key`。显式配置的数据库及工作区路径优先 |
| `--static-dir <DIR>` | 覆盖 `static_dir`；否则依次查找工作目录和可执行文件旁含 `index.html` 的 `web/`。未找到时只提供 API。可单独解压 `Negiko-web.tar.gz` |
| `--public-url <URL>` | 覆盖 `public_url`，告诉节点实际可访问的外部地址，反代时必须正确设置 |

**备份**：停止服务后备份整个数据目录及另行配置的路径。未设置 `NEGIKO_MASTER_KEY` 时，CLI 首次原子生成 32 字节主密钥（Unix 文件权限 `0600`）。也可在每次启动时注入同一个 32 字节 hex/base64 密钥。丢失或更换主密钥会导致已有供应商凭据无法解密。不要将数据库、密钥、配置或私有仓库放在静态目录中。一个数据库只运行一个 Hub。可用 `enable_cloud_workspace = false` 关闭内置工作区。

### HTTPS 反向代理

将域名指向服务器，开放 80/443，Hub 启动为 `./negiko-hub --bind 127.0.0.1:8787 --public-url https://hub.example.com`。代理整个站点，包含 WebSocket；不要记录带令牌的查询字符串。下例假设管理员已注册，并关闭外部注册，如需邀请成员可临时调整限制。

**Caddyfile**（自动申请证书）：

```caddyfile
hub.example.com {
    respond /api/v1/auth/register 403
    reverse_proxy 127.0.0.1:8787
}
```

**Nginx**（已有证书，放在 `http` 上下文中）：

```nginx
map $http_upgrade $connection_upgrade {
    default upgrade;
    ''      close;
}
server {
    listen 443 ssl;
    server_name hub.example.com;
    ssl_certificate     /etc/letsencrypt/live/hub.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/hub.example.com/privkey.pem;
    access_log off;
    location = /api/v1/auth/register { return 403; }
    location / {
        proxy_pass http://127.0.0.1:8787;
        proxy_http_version 1.1;
        proxy_set_header Host $http_host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
        proxy_read_timeout 1h;
        proxy_buffering off;
    }
}
```

## 2. 把常驻电脑接入 Hub

**桌面端**：解压 `Negiko-macos.app.zip`，打开 Negiko，在 **设置 → 账户与团队** 登录同一 Hub。到 **节点与 CLI 扩展** 生成 6 位配对码，在目标电脑填写 Hub 地址和配对码，选择「连接本机到云端」，仅授权需要的项目目录。登录账号不等于授权电脑。选择「仅限本机」可立即断开远控。

**无头机器**：在已登录的 Web UI 生成配对码，在目标机器上解压相应服务器包，运行：

```sh
./negikod pair 123456 --hub https://hub.example.com  # 123456 换成本次配对码
./negikod status
# 编辑 ~/.config/negiko/node.toml，例如 allowed_roots = ["/srv/projects"]
./negikod start
```

`pair` 仅保存凭据；`start` 才会保持在线。默认没有授权目录，目录需预先存在。默认高危操作需要本机确认；无交互终端时可能拒绝。不要与桌面端共用正在运行的节点身份。SSH 目标机无需安装 `negikod`：在受信桌面节点配置 SSH 主机并核对指纹，再从客户端选该主机。

## 3. 手机端实测（iOS / Android）

| 入口 | 操作 |
| --- | --- |
| 浏览器 / PWA | Safari 或 Chrome 打开 Hub，点 **设备 → 登录**，再选 Cloud Server。用「分享 → 添加到主屏幕」或浏览器安装菜单创建快捷入口；完整 PWA 能力通常需要 HTTPS |
| Android（arm64-v8a） | 下载 `Negiko-android.apk`，核对来源后允许当前安装器安装，安装完成后关闭该权限。`.aab` 是分发包，不是直装包；测试签名变化时可能要先卸载旧版，注意本机数据 |
| iOS 真机 | 下载 `Negiko-ios-unsigned.ipa`，使用 AltStore / SideStore 导入，或用 Sideloadly 连接设备重新签名安装。也可用 Xcode 配置开发团队、证书和描述文件后按下文从源码签名打包。按系统提示启用开发者模式并信任自己的签名。未签名 IPA 不能直接安装；`Negiko-ios-simulator.app.zip` 仅供模拟器 |

**两条独立的连接路径**：

1. **远端 Hub**：手机登录同一账号，进入「设备」，选 Cloud Server 或已在线电脑，创建目录，进入「工作台」。电脑离线时仍可用云端工作区。
2. **电脑直连**：桌面端 **设置 → 账户与团队** 开启局域网手机直连网关，确认防火墙仅允许可信网络。浏览器打开 `http://电脑局域网IP:18420/`，也可直接用手机 App。此端口是手机网关，不是 `8787` Hub。网关需找到 Web 资源才能显示 PWA：源码环境可把 `Negiko-web.tar.gz` 中的 `web/` 内容放在 `app/.nsh/out/Negiko/`（以 `index.html` 为准），或配置网关的 `static_web_dir`；缺少网页资源仍可用 App 配对。
3. 桌面点「生成手机扫码配对码」，手机进入 **设备 → 扫码 / 配对电脑**，扫描二维码并按需粘贴 `negiko://pair` 链接，或输入地址、票据 ID 和 6 位 PIN。票据约五分钟有效。配对后控制帧可端到端加密；配对 HTTP、原始 PTY 二进制不等于全链路加密，请使用可信局域网或 Tailscale。
4. **验证**：在电脑上单独授予可信手机高风险审批权。触发一次待确认的文件修改，在手机「待办」检查目标路径和 Diff 后批准或拒绝；再用 **Negiko Mobile** 的扩展键盘测试 Ctrl、Tab 和方向键。手机遗失时立即在桌面撤销设备，并退出 Hub 会话。

## 4. BrowserUse：Chrome / Edge MV3 扩展

默认隔离式 CDP 不需要扩展。只有需要复用本机浏览器登录态时才接入扩展：

1. 在桌面 **设置 → 浏览器自动化** 选择「浏览器扩展桥接」，点「导出/刷新扩展目录」，生成 `~/Negiko/browser-extension/` 和本机专属 `config.json`。Release 的 `Negiko-browser-extension.zip` 是不含令牌的静态文件，单独解压不能连接；建议直接加载导出目录。
2. 进入 `chrome://extensions` 或 `edge://extensions`，打开开发者模式，选择「加载已解压的扩展程序」，指向含 `manifest.json` 和本机配置的目录。检查已连接状态。
3. 扩展只控制自己创建的 Negiko 标签组中的页面。移出标签可停止控制。不要分享 `config.json`；泄露时轮换令牌。详见 [BrowserUse 手册](crates/negiko-browser/README.md)。

## 5. 从源码构建

使用近期稳定版 Rust（Edition 2024）、平台编译工具链、NSH 0.10.1。在仓库根目录：

```sh
export NSH_VERSION=v0.10.1
curl -fsSL https://github.com/longbridge/nsh/releases/download/v0.10.1/install.sh | sh
export PATH="$HOME/.local/bin:$PATH"
cargo build --release -p negiko-hub -p negikod
(cd app && nsh check && nsh test && nsh build)
# 交互式桌面开发：(cd app && nsh run)

# Web：先安装 LLVM 的 clang 和 llvm-ar（macOS 可用 brew install llvm）
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.129 --locked
./scripts/package-mobile.sh web
./target/release/negiko-hub --static-dir app/.nsh/out/web/Negiko
```

平台产物位于 `app/.nsh/out/<target>/`。在 macOS 安装完整 Xcode 并选择对应 SDK；Android 需 JDK 17、SDK 35、Build Tools 35.0.1、NDK 28.2.13676358 和 `ANDROID_HOME`。

```sh
# macOS / iOS
rustup target add aarch64-apple-ios aarch64-apple-ios-sim
./scripts/package-mobile.sh macos
./scripts/package-mobile.sh ios-simulator
IOS_SIGN_IDENTITY='Apple Development: YOUR NAME' IOS_PROFILE=/path/to/profile.mobileprovision ./scripts/package-mobile.sh ios

# Android（APK 和 AAB 默认只构建 arm64-v8a）
rustup target add aarch64-linux-android
./scripts/package-mobile.sh android
./scripts/package-mobile.sh android-aab

# 可选：同时支持 32 位 ARM（android-aab 也可使用相同的 ANDROID_ABI）
rustup target add armv7-linux-androideabi
ANDROID_ABI=arm64-v8a,armeabi-v7a ./scripts/package-mobile.sh android
```

Rust 回归检查：`cargo fmt --all -- --check`、`cargo clippy --workspace --all-targets -- -D warnings`、`cargo test --workspace`。发布标签与 About 使用 `v0.1.0-alpha.4`；iOS 的短版本为纯数字 `0.1.0`、构建号 `4`。

许可证：[GPL-3.0-only](LICENSE) · [第三方声明](NOTICE)
