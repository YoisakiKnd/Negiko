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
Hub URLs require TLS. Cleartext is permitted on loopback, RFC 1918 IPv4,
100.64.0.0/10 and .local/.lan names. Only use it on trusted networks: anyone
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
Each has a separate context, prompt, approvals, and API or CLI backend. Use
Ctrl/Cmd+K to switch contacts and models or agents. In Settings, choose Dark
(default), Light or System, edit a provider and fetch models, or open CLI &
Recipes to manage the selected Node's live definitions. Leaving an existing
key blank preserves it. A native folder dialog selects directories for root
grants; Linux requires zenity. Folder attachments use NSH's file picker.

API workspace tools are opt-in. The model sees only the selected workspace.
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

Choose a machine to check its latency and set the default launch target.
Sessions keep their own machine and workspace when Bot changes modes. Single,
Split and Grid show one, two or four panes. Choosing a hidden session replaces
the focused tile when full. The dock targets the focused pane: Git changes and
worktrees, a file browser with 64 KiB previews, editor actions and recipes.
Only the Node runs commands. Configure agents and recipes there, not in the Hub.

ACP permissions stay under Needs Input until resolved; Quick approve chooses
an advertised allow-once option only. Ordinary shells use raw PTY bytes, never
ACP messages. Click the grid to type, drag across cells then Copy selection,
or open Transcript for visible text and font licenses. Reconnecting requests a
fresh screen snapshot for each open terminal. Sessions live in memory; a full
app restart restores the account, not running panes or missed ACP events.

negiko-term's optional gpu feature combines wgpu quads and a glyphon mask
atlas backed by embedded Unifont BMP and Nerd Fonts Octicons. The NSH
GpuView uses native backends and a WebGpuViews adapter for browser WebGPU
and WebGL2. Only the buffer ID, repaint revision and selection cross the
view boundary. Non-BMP characters use a replacement glyph in the GPU view.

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
after approval, reads rendered pixels, and forces a WebSocket reconnect.
