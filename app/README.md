# Negiko · NSH client

Use NSH 0.10.1 and Rust 2024. Run the following from this directory:

    nsh check
    nsh test
    nsh run
    rustup target add wasm32-unknown-unknown
    nsh package --target web

For mixed web packaging, put LLVM's clang and llvm-ar on PATH (Homebrew:
`PATH="$(brew --prefix llvm)/bin:$PATH" nsh package --target web`). Serve the
resulting directory containing index.html as the Hub's static_dir. Use HTTPS
outside loopback. On the web the Hub URL defaults to the page origin. The
network grant allows loopback development and HTTPS/WSS under /api/v1 on
user-selected servers, not raw TCP. Use a same-origin deployment for browsers.

## Local

The desktop app starts a Node on a random 127.0.0.1 port. It reads the same
configuration format as negikod. To use a separate directory, set
NEGIKO_CONFIG_DIR before launch, e.g. `NEGIKO_CONFIG_DIR=$(mktemp -d) nsh run`.
Do not run two clients with the same paired device credentials. A fresh Node
has no allowed directories. In Settings → Nodes, add absolute directories;
replacing the allowlist restarts the local listener, closing previous sessions.
Use Local only to cut the reverse connection. Prompt high risk denies actions
requiring local confirmation when no confirmation handler is attached.

Settings → Providers saves local credentials in the Node's private providers.toml.
Enter the base URL including the version prefix (e.g. https://api.openai.com/v1),
not the full operation path. Local models, prompts and history do not get sent
to a Hub when switching modes. Completed local threads use NSH Storage (5 MB).

## Cloud

Choose Cloud → Account to register or sign in. The first Hub account is admin.
Only the Hub origin is remembered between launches, not the login token. Use
Sign out to revoke the current session. Never log WebSocket query strings at
the reverse proxy. Providers lists public metadata for all available scopes.
Admins can add/remove shared providers and set per-user daily token quotas;
members manage their own personal providers. Select a model with Ctrl/Cmd+K.
The shared and personal pools use the same canonical cloud thread history.
Parse <think> requests the Completions driver's incremental tag parser.

Generate a pairing code under Nodes, then claim it on the intended machine
with negikod or the native app. Unpair removes the device on the Hub; Forget
local pairing stops the local tunnel and deletes the local credential file.
Dispatch selects a live node, allowed root and advertised agent. Phase 4 ends
at the visible Studio brief; it does not launch a CLI.

## Code and tests

App.tsx mounts src/Shell.tsx. src/Transport.ts multiplexes typed control and
binary messages. src/workspace.ts owns request correlation, cancellation,
history and the handoff. ext/negiko-native is its own Cargo workspace. Its
WASM build excludes the embedded server, credentials and Node dependencies.

    cargo check --manifest-path ext/negiko-native/Cargo.toml --target wasm32-unknown-unknown
    cargo clippy --manifest-path ext/negiko-native/Cargo.toml --all-targets -- -D warnings

App.test.tsx opens tests/Scenario.tsx with NSH's HTTP fixtures and a deterministic
socket peer. It uses the production UI, transport pump and native protocol
bindings. Rust tests exercise the actual loopback listener, persistence,
terminal and wire round trips. The root negiko-hub full_stack test covers
real pairing, relay, PTY snapshots, file operations and disconnection.
