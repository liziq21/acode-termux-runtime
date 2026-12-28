# DSTerm Compatibility Spike

**Status:** HTTP client and sidebar smoke-test UI implemented; device runtime test pending. Token use is gated on server-side header redaction.  
**Reviewed:** 2026-12-29  
**DSTerm source reviewed:** `darkian-studio/dsterm`, Cargo version `1.13.1` at review time.

This is a deliberately small compatibility check. It is not a claim that DSTerm has been installed or run on the user's phone.

## Contract results

| Capability | DSTerm contract | Acode integration assessment |
|---|---|---|
| Health | `GET /status` | HTTP `fetch()` compatible in principle |
| One-shot command | `POST /silent-exec` | HTTP compatible; parse `stdout`, `stderr`, `exit_code`, `timed_out` |
| Streaming command | `GET /silent-exec-stream` WebSocket | Browser WebSocket compatible in principle; auth header remains a blocker |
| Start LSP | `POST /lsp/start` with `id`, `command`, `args`, optional `cwd`/`env` | HTTP compatible in principle |
| LSP transport | `GET /lsp/{id}` WebSocket, Content-Length framed LSP | Wire protocol fits a WebSocket LSP transport; auth header remains a blocker |
| Stop LSP | `POST /lsp/kill` with `id` | HTTP compatible in principle |
| PTY | `POST /terminals`, WebSocket `/terminals/{pid}`, resize/terminate endpoints | Suitable for a later terminal feature |
| Authentication | `X-Dsterm-Loopback` on all routes, including WebSocket upgrades | **Not compatible with the documented Acode Runtime Provider transport unless Acode supports custom WS headers or DSTerm adds a ticket/subprotocol mechanism** |

### Important implementation details

- The LSP bridge uses the shared process bridge. Start requests accept `id`, `command`, `args`, `cwd`, and `env`; the response returns `id` and `ws_path`.
- A WebSocket disconnect kills the associated LSP child and removes its session. Reconnection therefore requires creating a new LSP session; it is not a transparent reconnect to a retained process.
- `/lsp/kill` expects an ID or an explicit `all: true`; an empty body is not documented as “kill all”.
- Silent execution runs a shell command and returns a structured result. The optional `exec.allowlist` config can reject commands, so SDK probes must account for a configured allowlist.
- DSTerm's global authentication middleware protects the HTTP routes and WebSocket upgrades. Supplying `--token` means the request must include `X-Dsterm-Loopback`; the documented Acode WebSocket Runtime Provider contract currently provides a URL but no documented custom headers.
- Unauthenticated loopback mode is not considered secure isolation. DSTerm itself warns that any local process able to reach the listener can execute commands and access exposed file/process surfaces.

## Minimal manual HTTP smoke test (run in Termux)

Only run this after the user has deliberately installed/started DSTerm and chosen the security configuration. Keep the listener loopback-only; do not pass `-i`.

With a token-enabled daemon, set the same token in the shell:

```sh
export DSTERM_TOKEN='the-token-configured-for-this-daemon'
BASE='http://127.0.0.1:8767'
AUTH_HEADER="X-Dsterm-Loopback: $DSTERM_TOKEN"

# 1. Health/status (authenticated)
curl --fail-with-body -sS "$BASE/status" -H "$AUTH_HEADER"

# 2. Command execution contract (authenticated)
curl --fail-with-body -sS "$BASE/silent-exec" \
  -H "$AUTH_HEADER" -H 'Content-Type: application/json' \
  -d '{"id":"acode-smoke-1","command":"printf \"DSTERM_OK\\n\"; command -v dart; command -v flutter","cwd":"'"$HOME"'","timeout_ms":15000}'

# 3. LSP session creation contract (authenticated)
curl --fail-with-body -sS "$BASE/lsp/start" \
  -H "$AUTH_HEADER" -H 'Content-Type: application/json' \
  -d '{"id":"acode-smoke-lsp","command":"dart","args":["language-server","--protocol=lsp"],"cwd":"'"$HOME"'"}'

# 4. Clean up the test process (authenticated)
curl --fail-with-body -sS "$BASE/lsp/kill" \
  -H "$AUTH_HEADER" -H 'Content-Type: application/json' \
  -d '{"id":"acode-smoke-lsp"}'
```

Expected observations:
- `/status` returns a successful JSON status response.
- `/silent-exec` returns `type=silent_exec_result`, the same request ID, `DSTERM_OK` in stdout, command paths (if installed), an integer `exit_code`, and `timed_out=false`.
- `/lsp/start` returns `id=acode-smoke-lsp` and `ws_path=/lsp/acode-smoke-lsp`.
- `/lsp/kill` returns a `killed` array containing that ID.

This checks the HTTP contract only. It does **not** prove Acode can authenticate a WebSocket upgrade or speak LSP over it.

## WebSocket authentication gate

Before production use, test the LSP WebSocket upgrade with authentication enabled. The expected server behavior is:
- missing/wrong `X-Dsterm-Loopback`: HTTP 401 before upgrade;
- valid credential: HTTP 101 upgrade, then bidirectional Content-Length framed LSP messages.

The Acode Runtime Provider's documented WebSocket result does not expose a custom header field. Do not work around this by placing the long-lived token in a query parameter. Preferred upstream solution: an authenticated `POST /lsp/start` issues a short-lived, single-use, session-bound WebSocket ticket consumed at `/lsp/{id}`; redact tickets from logs and reject expired/replayed tickets.

## Result

**HTTP contract:** structurally compatible; requires the manual Termux smoke test for runtime confirmation.  
**LSP WebSocket protocol:** structurally compatible.  
**Authenticated Acode WebSocket:** unresolved blocker.  
**Overall:** DSTerm remains the preferred backend candidate, but production migration is not approved until the WebSocket authentication gate and physical-device LSP tests pass.


## Plugin implementation status — 0.1.26

The first implementation slice adds `src/dstermClient.ts` and an experimental sidebar panel:

- `GET /status` with a 5-second timeout and JSON object validation.
- `POST /silent-exec` with an 18-second client timeout, 15-second server timeout, request ID correlation, and strict response-shape validation.
- The only executable command is a fixed read-only probe printing PATH and resolving `dart` / `flutter`; the UI does not accept arbitrary shell input.
- Base URL validation allows only `http://127.0.0.1`, `http://localhost`, or IPv6 loopback. The token remains in transient UI memory and is never logged or persisted.
- Unauthenticated calls require an explicit unsafe-mode checkbox; this is a user acknowledgement, not a claim that loopback is isolated from other Android apps.
- Existing wslsp LSP startup remains unchanged. No LSP process is started by this spike.

This code is ready for a physical-device check, but has not been run on the user's Termux/Acode installation. In particular, WebView CORS, Android loopback access, and the actual DSTerm build's route behavior must still be confirmed on-device.


## Additional credential logging finding

The reviewed DSTerm `src/terminal/mod.rs` configures `TraceLayer::new_for_http().make_span_with(DefaultMakeSpan::default().include_headers(true))`. This includes request headers in tracing spans. Because `X-Dsterm-Loopback` is the bearer credential, the current upstream configuration may expose it in server logs. Until this is verified/fixed, do not send a long-lived token. The plugin now requires a separate explicit checkbox confirming that the running server build redacts this header before it will attach the token. A preferred server-side mitigation is to disable request-header capture for this TraceLayer (or use a custom make-span implementation that omits/redacts `X-Dsterm-Loopback`). This is a precautionary gate; it does not claim that a patched server is already installed.


## Plugin implementation status — 0.1.28 (Termux SDK discovery)

The plugin now uses the already validated DSTerm HTTP channel for a dedicated fixed SDK probe:

- Read the actual Termux shell `PATH` from the same non-interactive command environment used by DSTerm.
- Resolve `dart` and `flutter` through `command -v`, and verify the resolved path is executable.
- Execute `dart --version` and `flutter --version --machine`; only a successful command with a parseable version is marked valid.
- Parse and display the Termux PATH, executable paths, versions, exit state, and validation errors.
- Publish the in-memory result to the active project inspector, which displays Termux runtime SDKs separately from project-local candidates and pubspec constraints.

The command is fixed in plugin code and contains no user-supplied shell fragments. The client allows up to 60 seconds for the server command and 65 seconds for the HTTP request to accommodate first-run Flutter initialization. It reuses the existing DSTerm client and does not create another connection or alter the wslsp LSP route.

The sidebar action is user-triggered: credentials are deliberately not persisted, so the plugin cannot silently rediscover SDKs after restart. Re-run it after changing PATH or upgrading an SDK. Physical-device validation is still required for the actual DSTerm build's timeout behavior, Flutter first-run behavior, and the exact PATH returned by its command execution environment.


## On-device finding — 0.1.29

The first device run returned a valid Termux PATH and a successful command, and the existing read-only probe independently resolved both `/data/data/com.termux/files/home/bin/dart` and `/data/data/com.termux/files/home/bin/flutter`. The SDK discovery parser nevertheless reported both as missing. Root cause: the probe emitted lowercase marker labels (`dart` / `flutter`) while the parser expected uppercase (`DART` / `FLUTTER`). The 0.1.29 fix makes the shell probe emit uppercase labels consistently. Device re-validation of parsed SDK versions remains pending.


## Plugin implementation status — 0.1.35 (LSP control plane)

The plugin now has typed authenticated HTTP operations for /lsp/start and /lsp/kill. The sidebar **验证 DSTerm LSP 会话** action starts a temporary Dart Analysis Server session, validates the returned session ID and same-origin WebSocket path, then attempts to terminate the same session in cleanup. If cleanup fails, the session ID is surfaced in the sidebar and logs for manual investigation.

This smoke test does not open the WebSocket, send LSP initialize, or validate completion, diagnostics, or Inlay Hints. It therefore does not satisfy the four-phase Stage 3 acceptance criteria. The Acode Runtime Provider still uses wslsp until the authenticated WebSocket handoff is resolved.
