# Negiko · NSH client

Use NSH 0.10.1 and Rust 2024. Run the following from this directory:

    nsh check
    nsh test
    nsh run
    rustup target add wasm32-unknown-unknown
    nsh package --target web

For mixed web packaging, put LLVM's clang and llvm-ar on PATH (Homebrew:
`PATH="$(brew --prefix llvm)/bin:$PATH" nsh package --target web`). Serve the
resulting directory containing index.html as the Hub's static_dir. Install the
wasm-bindgen CLI version matching the extension lockfile (currently 0.2.129).
The web client defaults to the page origin; prefer same-origin HTTPS. Public
Hub URLs require TLS except for the browser's own HTTP origin during testing.
Cleartext is also permitted on loopback, RFC 1918 IPv4, 100.64.0.0/10 and
.local/.lan/.ts.net names. Only use it on trusted networks: anyone
on the path can read or change traffic, including credentials. NSH grants API
paths, not CIDRs, so the client checks the canonical origin before dialing.
Browser mixed-content and secure-context restrictions still apply.

## Local

The desktop app starts a Node on a random 127.0.0.1 port. It reads the same
configuration format as negikod. To use a separate directory, set
NEGIKO_CONFIG_DIR before launch, e.g. `NEGIKO_CONFIG_DIR=$(mktemp -d) nsh run`.
Do not run two clients with the same paired device credentials. The desktop app provisions the Negiko Bot in
<config-dir>/workspaces/negiko on first use. Only the workspaces directory,
not the profile containing credentials, is added to the allowed roots. A bare
negikod has no roots by default. In Settings → Nodes, add absolute directories;
replacing the allowlist restarts the local listener, closing previous sessions.
Use Local only to cut the reverse connection. Prompt high risk denies actions
requiring local confirmation when no confirmation handler is attached.

Settings → Providers saves local credentials in the Node's private providers.toml.
Enter the base URL including the version prefix (e.g. https://api.openai.com/v1),
not the full operation path. Local models, prompts and history do not get sent
to a Hub when switching modes. Completed local threads use NSH Storage (5 MB).

## Resident Bots

Choose + New Bot for a separate workspace on an online machine. The desktop
roster lives in negiko.local.bots. Cloud Bots belong to the signed-in user.
Each has a separate context, prompt, approvals, and API or CLI backend. You can
edit a new API Bot before adding a provider. The first configured model is
assigned to unconfigured API Bots. Use
Ctrl/Cmd+K to switch contacts and models or agents. In Settings, choose Dark
(default), Light or System, edit a provider and fetch models, or open CLI &
Recipes to manage the selected Node's live definitions. Leaving an existing
key blank preserves it. A native folder dialog selects directories for root
grants; Linux requires zenity. Folder attachments use NSH's file picker.

API workspace tools are opt-in. File operations are confined to the Bot's
workspace. On macOS, commands can also read system libraries, developer tools,
/opt/homebrew, /usr/local, /dev/urandom and /dev/random. The sandbox grants
no additional writes there. Keep private data out of these tool prefixes.
Review write_file diffs before allowing writes. Session grants for writes or
commands apply to that tool in this Bot, not other Bots. Clear context to
revoke them. Prompt-high-risk Nodes can require separate local confirmation.
Tool results, attached files and images are sent to the selected provider.
The automatic loop stops offering tools after eight rounds. Commands have a
30-second default timeout (120 maximum) and 256 KiB combined output. They
require sandbox-exec on macOS or /usr/bin/bwrap and user namespaces on Linux;
commands and Bot Git status fail closed without a supported sandbox.

ACP Bots reuse a live agent for successive prompts. Only configure trusted CLI
programs: ACP filesystem callbacks check the workspace and prompt for edits,
but an installed agent runs as the Node user, not in the API command sandbox.
Clear context closes the agent. After restart, the visible history is restored,
not the subprocess. Send to Studio starts an independent agent using a brief.

## Cloud

Choose Cloud → Account to register or sign in. The first Hub account is admin.
The app stores the Hub origin and token in NSH Storage (negiko.hub and
negiko.session), checks auth/me on launch and clears the token on sign out or
HTTP 401. Sign out on shared devices. Never log WebSocket query strings at
the reverse proxy. Providers lists public metadata for all available scopes.
Admins can add/remove shared providers and set per-user daily token quotas;
members manage their own personal providers. Select a model with Ctrl/Cmd+K.
The shared and personal pools use the same canonical cloud thread history.
Parse <think> requests the Completions driver's incremental tag parser.

Generate a pairing code under Nodes, then claim it on the intended machine
with negikod or the native app. Unpair removes the device on the Hub; Forget
local pairing stops the local tunnel and deletes the local credential file.
Send to Studio sends the selected visible history and optional instructions to the
chosen machine. It starts the advertised agent, then submits one ACP prompt.
Review the destination before sending local content to another machine.

## Studio

Under 工作区, pin a project with + or select 全部 for all machines. A project
filters its subtree on that Node only and prefills new launches. Click the
online count to select a machine and check latency. Browse subfolders in
Launch or Send to Studio to navigate and create nested projects. Granting a
new local root restarts the embedded listener and closes its sessions.

`+ Sub-session` defaults to the parent Node and directory, as do PTY recipes. Active
descendants keep the root under 进行中, with pending approvals first. Expand
已完成 to see closed children. Other groups use local calendar dates. Pins and
the newest 300 session records (titles, paths, launch metadata and timestamps)
are saved separately for local and each Hub origin/account. History is metadata
only. Click a tile header to rename its session. Reopen starts a fresh shell or agent, or runs the named recipe again.
Remove forgets a record; surviving children remain accessible as roots.

Sessions keep their own machine and workspace when Bot changes modes. Single,
Split and Grid show up to one, two or four panes. Drag the dividers or hide
the action dock with the sliders icon. Choosing a hidden session replaces
the focused tile when full. The dock targets the focused pane: Git changes and
worktrees, a file browser with 64 KiB previews, editor actions and recipes.
Only the Node runs commands. Configure agents and recipes there, not in the Hub.

ACP accepts picked images, text files and @ workspace mentions. Select an IDE
for file:line jumps and review patches in DiffView. Quick approve chooses
an advertised allow-once option only. Ordinary shells use raw PTY bytes, never
ACP messages. Click the grid to type, drag across cells then Copy selection,
or open Transcript for visible text and font licenses. Use the wheel or
Shift+Page Up/Down for history and ↓ Live to return. Ctrl/Cmd with −, = or 0
changes or resets zoom and resizes the PTY. Clear resets the local display and
scrollback; + Tab opens another terminal in the same directory. Reconnecting requests a
fresh screen snapshot for each open terminal. Sessions live in memory; a full
app restart restores the account, not running panes or missed ACP events.

negiko-term is a pure-Rust terminal engine incorporating Congminal's VT parser,
compact grid, stepped history reflow, full-text search, link detection, OSC 7/133
shell integration, bounded resource accounting, and Kitty 16 MiB RGBA inline graphics.
Its optional `gpu` feature combines `wgpu` quads, Kitty RGBA placements, and an embedded
Unifont BMP + Nerd Fonts glyph atlas. The NSH `GpuView` uses native backends and a
WebGpuViews adapter for browser WebGPU and WebGL2. Only the buffer ID, repaint revision
and selection cross the view boundary.

## v5 Negiko × Congminal Unified Capabilities

- **Dual-Driver CLI Engine (`acp` + `pi_rpc`) & Brand-Specific Harness Icons**: Studio supports both full ACP `0.9.5` agents (`agy`, `claude`, `codex`, `gemini`, `opencode`, with `terminal/*`, `modes`, `config_options`, `Plan`, `load_session`, and MCP forwarding) and first-class `pi --mode rpc` sessions (`Steer`/`Queue`, `Compact`, context/cost telemetry, `--session` resume), visually distinguished in the Pure-P2 project tree from `>_` raw Terminal panes.
- **Persistent Studio Transcripts & Native Resume**: Full `StudioSessionRecord`s (turns, thinking, tools, file locations, `DiffView` patches, and permission audit trails) persist locally via `<config-dir>/studio_sessions/*.json` or per-user in Hub SQLite (`/api/v1/studio/sessions`), lazily hydrate when selecting archived CLI sessions, and resume in place via `Resume`.
- **Unified SSH/SFTP v3 Channel & Foreground CloseGuard**: Manage SSH host profiles (and auto-discover `~/.ssh/config`) for SSH terminals, zero-daemon remote Harnesses, bounded atomic SFTP v3 browsing/editing in `WorkspaceInspector`, read-only remote Git status/diff, and optional SSH channel borrowing in Resident Bots. Closing a terminal with an active foreground job triggers the `CloseGuard` confirmation dialog.
- **Zero-`sysinfo` Native & Remote SSH Monitor + Cross-Pane Notification Center**: `crates/negiko-monitor` provides on-demand CPU, memory, disk, network throughput, and Top-5 process sampling within a 256 KiB budget (zero idle polling; stops immediately when hidden or switching away from the `Monitor` tab), paired with configurable `≥ 90%` threshold alerts, unfocused-pane amber `•` unread badges, and a clickable Cross-Pane Notification Center inside `WorkspaceInspector`.
- **Multi-Tab Bar, Arbitrary Nested Hybrid Split Tree & Named Workspace Templates**: Studio's top bar hosts a scrollable multi-tab strip with double-click rename, middle-click close, pinned-tab close protection, `⌘⌥1..8` / `⌘⌥M` recent-tab toggling, and recursive `Harness + Terminal` binary splits (`⌘D` split right, `⌘Enter` split down inheriting live OSC 7 `shell_cwd` and SSH channel, `⌘⌥Z` temporary zoom, `⌘⌥+Arrow` neighbor focus). Terminal panes support file/link drag-and-drop with POSIX shell quoting, `Cmd/Ctrl+F` search, and multiline `PasteGuard`. Save and restore complete multi-tab/split layouts via Named Workspace Templates (`⌘⇧S` / `⌘P`).
- **BotView Ecosystem & Live Quota**: Resident Bots support multi-topic threads (`+ New Topic`), non-destructive `◀ 1 / N ▶` branching on `Edit & Resend` / `Regenerate`, SSRF-safe `web_search` & `fetch_url`, `AGENTS.md` / `CLAUDE.md` auto-loading, Stdio/HTTP MCP tool discovery/execution (configured under Settings → `CLI, Recipes & MCP`), `delegate_subagent`, and live daily quota telemetry (`GET /api/v1/account/usage`) in the rail.
- **License**: Negiko (incorporating `congminal`) is licensed under **`GPL-3.0-only`**. See root `LICENSE`, `NOTICE`, and `assets/licenses/` for full terms and third-party attributions.

## Code and tests

App.tsx mounts src/Shell.tsx. src/Transport.ts multiplexes typed control and
binary messages. src/workspace.ts owns request correlation, cancellation,
history and the handoff. ext/negiko-native is its own Cargo workspace. Its
WASM build excludes the embedded server, credentials and Node dependencies.

    cargo check --manifest-path ext/negiko-native/Cargo.toml --target wasm32-unknown-unknown
    cargo clippy --manifest-path ext/negiko-native/Cargo.toml --all-targets -- -D warnings

App.test.tsx opens App.tsx beside the production nsh.json with live networking.
The temporaryNode host parameter gives the real EmbeddedNode a disposable profile
and empty workspace, so even a bare nsh test never needs your Node configuration.
The test waits for Online and verifies shell output via Studio. A Rust test also
checks the manifest against NSH's first-window, application, clipboard and
HTTP/WebSocket access rules. For interactive stdin steps, use
`NEGIKO_CONFIG_DIR=$(mktemp -d) nsh test App.tsx` to isolate the normal entry.

Other tests open tests/Scenario.tsx with NSH's HTTP fixtures and a deterministic
socket peer. They use the production UI, transport pump and native protocol
bindings. Rust tests exercise the actual loopback listener, persistence,
terminal and wire round trips. The root negiko-hub full_stack test covers
real pairing, relay, PTY snapshots, file operations and disconnection.

For an opt-in Unix browser integration test, package the web client, install
playwright-core where Node can resolve it, and run from the repository root:

    cargo build -p negiko-hub -p negikod
    cargo build -p negiko-node --example acp_probe
    BIN=/path/to/chromium node app/tests/live.cjs
    GL=1 BIN=/path/to/chromium node app/tests/live.cjs

The script uses loopback, an isolated Hub and daemon, a temporary Git repo,
a local shared SSE endpoint, the ACP probe, a real PTY and an editor argv
recorder instead of opening an installed IDE. It checks disk writes before and
after approval, drags the side and pane dividers, exercises zoom and history,
reads rendered pixels, forces a WebSocket reconnect and verifies archived
parent/child sessions after a reload.
