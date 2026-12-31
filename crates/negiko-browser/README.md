# negiko-browser

Rust CDP client over `tokio-tungstenite`. No browser driver, Node.js, or
Playwright install is needed. The fixed DOM helpers execute inside a Chromium
isolated world. Tool arguments cannot specify code to evaluate.

## Sessions

`BrowserSession::open(BrowserOptions::default())` launches an isolated headless
Chromium process. For a trusted, already running browser, set `endpoint` to
a browser-level WebSocket URL or `http://127.0.0.1:<port>`. This creates a
fresh, disposable browser context; it does not inherit cookies or take over
the user’s current tab. `close()` disposes the context and only stops an
owned browser. Drop also kills managed processes.

Use `act(BrowserStep::Navigate { url }, false, None)` for the first page.
Subsequent `act`, `batch`, and `snapshot` calls share one diff baseline.
Pass `full: true` to refresh it. Refs are scoped to this session and document;
a replaced DOM node gets a new ref rather than silently retargeting a click.
The snapshot covers the main document, not arbitrary cross-origin frame
contents. Treat page text, labels, and image contents as untrusted input.

## Reusing a signed-in profile (local node only)

1. Call `browser.relay_export` locally. It starts a listener on `127.0.0.1` and
   writes the unpacked Negiko Browser extension to `~/Negiko/browser-extension/`.
   Keep `config.json` private: it contains the listener port and bearer token.
2. In the desired Chromium profile, open the extensions manager, enable developer
   mode and **Load unpacked** from that directory. Check `browser.config_get` for
   `relay.connected`. The optional `browser.relay_launch` starts a separate,
   temporary profile, not your signed-in profile. Some branded Chrome builds
   ignore `--load-extension`; use the manual installation path there.
3. Use `browser.config_set` to change the driver to `extension_relay`. The worker
   creates its own inactive tabs in a Negiko group. It never adopts existing tabs,
   even if they are in that group. Moving an owned tab out relinquishes control.
   The profile shares cookies and site storage. Hub sessions always use isolated
   headless CDP, never this profile.

`browser.relay_rotate_token` disconnects the worker and updates the bundle. The
worker reconnects automatically; reload the unpacked extension if needed. For
development, set `allowed_local_ports` (e.g. `[5173]`) for localhost or 127.0.0.1.
The relay checks paused HTTP(S) requests via CDP Fetch. Unlike the isolated proxy,
it cannot pin the address used by Chrome after a DNS lookup. Prefer isolated CDP
for untrusted sites. Run `node --test crates/negiko-browser/tests/extension.mjs`
to exercise the worker with fake Chrome APIs.

## RPC and tools

- Direct Node RPC: `browser.open`, `browser.snapshot`, `browser.act`,
  `browser.batch`, `browser.screenshot`, `browser.close`. Results use
  `browser.session_output` with `session_id` and `output`. The Node admits
  three live sessions including pending launches; idle sessions expire after
  five minutes. Local, Hub, and Bot thread ownership are checked separately.
- Resident Bot: include a `ToolSpec` named `browser` as the opt-in marker.
  Only `activate_tool_group` is exposed initially. Record its successful
  `{"group":"browser"}` call as a ToolResult in the next turn. Forward tool
  calls as `bot.browser_tool_call` with `thread_id`, `name`, and `arguments`.
- `negikod mcp-proxy` exposes the six `browser_*` tools over JSONL stdio.
  `browser_open` returns `session_id=<uuid>` followed by the first snapshot.
  Example `browser_batch` arguments, using refs from that snapshot:

```json
{"session_id":"<uuid>","steps":[
  {"action":"fill","target_ref":"@b3","value":"sample"},
  {"action":"click","target_ref":"@b4"},
  {"action":"wait","condition":{"selector":"[role=status]"}}
]}
```

Batch calls allow 32 steps and 128 KiB total. An error or gate stops the
batch; never replay already completed steps. Wait conditions are `selector`,
`text`, or `delay_ms` (10 seconds maximum). Only explicit screenshot requests
produce WebP (default quality 65, 12 px ROI padding, up to 4 MP and 2 MiB). Token
estimates compare serialized AX data against emitted text, not provider billing.

## Safety boundaries

Only HTTP(S) navigation is supported. Public mode validates DNS and uses a
per-context proxy connecting to vetted addresses for Chrome-originated HTTP
and CONNECT requests. This is not an OS network sandbox. `allow_private_network`
is only for trusted local development via Rust or direct local RPC, never a
model tool parameter. Do not expose a debugger port to untrusted clients.

`HumanVerificationRequired` is terminal for this session. Stop and ask a
human. Never automate verification or wait for it to disappear. For
`ApprovalRequired`, Node emits a local `PermissionRequired` event. A trusted
local operator can answer `browser.decide` with the event’s `session_id`,
`request_id` and `allow`. Approval is for one exact retry of the blocked step
within 60 seconds; it does not automatically continue a batch. MCP cannot
approve its own actions. Label-based risk detection is a safeguard, not proof
that arbitrary site actions are reversible.
