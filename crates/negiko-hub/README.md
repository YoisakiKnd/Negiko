# negiko-hub

Run one hub process per SQLite database. Use the shared provider configuration in
[ARCHITECTURE.md §10.2](../../ARCHITECTURE.md), plus optional `static_dir` and
`public_url = "https://chat.example.org"` (external origin behind a TLS proxy).

```sh
cargo run -p negiko-hub -- --bind 127.0.0.1:8787
```

The CLI loads `./hub.toml` if present. `--bind` overrides the file. It defaults to
`./negiko-hub-data/` for SQLite, workspaces and an auto-generated `hub.master.key`.
Back up this key, or supply the same `NEGIKO_MASTER_KEY` (32 bytes, hex or base64)
on every start. Library callers still need to provide a key. Losing it makes stored credentials
unreadable. Prefer `api_key_env` over keys in the file. A configured shared ID
is upserted on startup; removing it from the file does not delete the SQLite row.
Serve only public assets from `static_dir`, never the database or configuration.
Missing web routes serve `index.html`. Unknown API routes do not
serve the SPA. File databases use SQLite WAL and a five-second busy timeout.

## Deployment boundaries

- Bootstrap the admin before exposing registration. Registration is open and
  quotas default to unlimited. Restrict registration and rate-limit login and
  pairing at the reverse proxy for a private deployment.
- Terminate TLS in front of the hub. Prefer Authorization headers. Redact query
  strings from access logs when using browser WebSocket token authentication.
- Personal providers make outbound HTTP(S) requests to user-selected origins.
  Restrict hub egress at the network boundary to approved destinations; exclude
  internal services and metadata endpoints. Use HTTPS for upstream credentials.
- Live sockets, pairing codes, session-to-node routing, cancellation and quota
  synchronization are process-local. Do not load-balance across hub instances.

## Client conventions

Endpoints are relative to `/api/v1`. Register or log in with a JSON username
and password; send the returned token as `Authorization: Bearer <token>`.
`GET /auth/me` returns the user directly. Logout revokes that session only.
WebSockets also support `?token=`. Both sockets use `negiko-protocol` frames.
Inbound messages and frames are limited to 4 MiB. Relayed control replies and
events identify their originating machine via `target_node_id`.

Provider POST bodies take `name`, `protocol`, `base_url`, `api_key`,
optional `id`, `models` (strings or descriptors), `extra_headers`, `auth_style`
and `enabled`. POST with the same ID replaces an owned profile. Scope and
owner come from the authenticated route, never the body. Provider responses
contain only `PublicProviderInfo`.

`POST /threads` accepts e.g. `{"title":"New chat"}`. A turn can also supply a
fresh thread UUID; the first user text supplies its title (up to 48 characters).
Rename it with `PATCH /threads/{id}` and a `title` of 1–200 characters.
Send new messages, or replay history with stable message IDs.
The hub appends unseen IDs to stored history. Completion is sent after committing
messages and usage. Failed and cancelled turns never commit partial messages.

Admins list users with `GET /admin/users` and set `daily_token_quota` to a
nonnegative integer or null via `PATCH /admin/users/{id}/quota`.
Shared turns serialize per user across sockets. Admission checks consumed UTC-day
usage, and caps requested output by remaining tokens. A turn's input can take the
final total over budget; subsequent turns are denied. The charge is upstream
input plus output, with a size estimate for missing usage or interrupted streams.
Personal turns are excluded.

For tests, set `HubConfig::dev_master_key` explicitly in Rust (not TOML) and
`bind_addr` to `127.0.0.1:0`. Await `start_hub_server(config)`, then call
`handle.shutdown().await` on the returned handle to drain the server.
