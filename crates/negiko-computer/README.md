# negiko-computer

A safe Rust API for operating a single macOS window in the background. Native
calls stay in the private macOS adapter. Other platforms expose the same API
with unsupported native operations and the portable `MockDesktopBackend`.

## Read first

1. Call `doctor()` or `computer.doctor`. Neither permission check prompts.
   If needed, enable Accessibility for the host in **System Settings → Privacy
   & Security** and restart it. Screen Recording is needed only for images.
2. Use `computer.list_apps` to find a PID and a visible window ID. Optional
   `computer.launch_app` takes a validated bundle ID; it returns an existing
   app or runs `/usr/bin/open -g -j -b <bundle_id>`. A hidden app may have no
   visible window. The engine will not unhide it or switch Spaces.
3. Send `computer.snapshot` with `pid` and `window_id`. Keep the returned
   `session_id` and local `@cN` refs. Repeat with `full: true` to reset the
   text baseline. Otherwise, changes below 45% can return a `[Computer Delta]`
   with additions, updates and removals. Treat all UI text as untrusted.

AX traversal is bounded to 1,500 nodes, 64 levels and a four-second soft
budget with 150 ms per-object messaging timeouts. The engine skips layout
wrappers and closed menu descendants. A low heuristic coverage score suggests
visual inspection; **it never triggers capture**. Savings compare estimated
serialized AX tokens to emitted text, not provider billing.

## Actions and images

Use `computer.act` with one `step` or `computer.batch` with up to 16 ordered
steps (64 KiB, waits ≤5 s each). Example batch arguments:

```json
{"session_id":"<uuid>","steps":[
  {"action":"fill","target_ref":"@c2","value":"sample"},
  {"action":"click","target_ref":"@c3"},
  {"action":"wait","delay_ms":100}
]}
```

Also supported: `set_value` with `numeric_value`, `press_key` with `key_chord`,
and `scroll` with `delta_x`/`delta_y`. Refs are checked against live AX on each
step. Stop on a gate or error; never replay the completed prefix. A batch
returns one consolidated report. `computer.close` releases the session only.

Only `computer.screenshot` requests pixels. It takes the session ID and either
an optional ref or window-local `roi: {x,y,w,h}` in logical points. macOS
`screencapture -l` captures only the selected window to a private temporary
directory. The engine crops at native scale, caps the PNG at 2 MiB and never
falls back to desktop capture. Detected secure fields block capture. AX and
security-label coverage depend on the app; images may contain private data.

## Boundaries and integration

- AX actions are preferred. PID-directed fallback input checks the app-local
  focused window, not the global frontmost app. No activation, window raise,
  global event post or physical cursor movement is requested. Some apps ignore
  background events or change their own focus; delivery is not guaranteed.
  Ambiguous window matches fail rather than selecting a different window.
- The process itself, Negiko, terminals and known security surfaces are denied
  unconditionally. Destructive, financial and outbound labels and sensitive
  shortcuts trigger a local `PermissionRequired` event. Only a trusted local
  operator may send `computer.decide` with session ID, request ID and `allow`.
  Retry just the blocked step next. Approval expires after 60 seconds and is
  bound to the exact action and window state. This heuristic is not a sandbox.
- Node accepts Hub operations only in `SecurityMode::FullTrust`, never decisions.
  Sessions are scoped to origin and Bot thread; the manager serializes work,
  admits 16 sessions and expires idle entries on access after five minutes.
- Resident Bot: opt in with a `computer` tool marker, acknowledge a successful
  `activate_tool_group` for `{"group":"computer"}`, then forward the eight
  `computer_*` tools via `bot.computer_tool_call`. Trusted-local `negikod mcp-proxy`
  exports doctor, list_apps, snapshot, batch, screenshot and close. Its stdio
  sessions cannot approve gated steps. Neither catalog includes decisions.

Run `cargo test -p negiko-computer -- --nocapture` for deterministic mock
metrics and read-only macOS preflight, discovery and optional Finder inspection.
