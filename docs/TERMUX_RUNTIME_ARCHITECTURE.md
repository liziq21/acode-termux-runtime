# Termux Runtime Architecture Decision

**Status:** Proposed backend selected; security/transport compatibility gate remains open.  
**Decision date:** 2026-12-29  
**Target:** Acode on Android + independently installed Termux.

## Decision

Use **DSTerm as the preferred unified Termux-side runtime daemon**, subject to resolving authenticated WebSocket access before production integration. Keep Acode's native LSP client and Runtime Provider. Do not make the plugin spawn commands through Acode Alpine, and do not treat the existing Jobians `wslsp` endpoint as a general command API.

DSTerm is a candidate backend, not yet an approved secure deployment. Do not silently start it without the user's consent, expose it to the LAN, or disable authentication merely to make the WebSocket connect.

## Target topology

```text
Acode plugin
  ├─ Acode native LSP Runtime Provider
  ├─ DstermHttpClient
  │    ├─ health/status
  │    ├─ bounded command execution
  │    ├─ LSP session start/kill
  │    └─ terminal session lifecycle (later)
  └─ TermuxProcessManager
          │ HTTP + WebSocket, loopback only
          ▼
      DSTerm daemon (Termux, default port 8767)
        ├─ /status
        ├─ /silent-exec
        ├─ /lsp/start, /lsp/{id}, /lsp/kill
        └─ /terminals, /terminals/{pid}, resize, terminate
          │
          ▼
      Termux PATH / Dart / Flutter / project processes
```

The plugin should have one transport/client layer and one process/session manager. Feature modules must not construct ad-hoc HTTP or WebSocket requests independently.

## Responsibilities

- **DstermHttpClient:** base URL, request timeout, JSON validation, HTTP error normalization, auth handling, and health checks.
- **TermuxProcessManager:** stable session IDs, start/stop/reconnect, ownership, cleanup, and process state.
- **SDK discovery:** query the actual Termux shell environment through the shared DSTerm client; resolve `flutter` and `dart` using `command -v`; validate with real version commands, parseable version output, and exit codes. Keep runtime SDK results separate from project-local SDK candidates and pubspec constraints.
- **LSP Runtime Provider:** keep Acode's native LSP client. On provider start, request an LSP session from DSTerm and return the corresponding WebSocket endpoint; do not spawn a second LSP client.
- **Project inspector:** display discovered SDK information separately from project-declared SDK constraints and project-local SDK candidates.
- **Terminal UI:** defer until command execution and LSP session lifecycle are stable.

## Why DSTerm

The inspected DSTerm source/API (Cargo package version 1.13.1 at review time) provides a single daemon for command execution, process bridges, LSP, and PTY sessions. The LSP bridge has explicit start/kill endpoints and unique session IDs. The silent-exec API returns stdout, stderr, exit code, timeout state, and supports cwd/env. This is a closer fit than the current wslsp bridge, which only bridges LSP stdio and has no general command/session API.

Acode's documented Executor runs in Acode's Android/Alpine environment; it does not automatically execute inside the separate Termux app. Acode's documented System/Intent APIs do not expose a general direct call to Termux's RUN_COMMAND service from plugin JavaScript. A native Android bridge would be a separate project and is not the selected first implementation.

## Security gate — unresolved

DSTerm supports `--token`; authenticated requests must include `X-Dsterm-Loopback`. The reviewed upstream server source also enables `DefaultMakeSpan::default().include_headers(true)` on its HTTP TraceLayer, which may record request header values including this bearer token. Server-side header redaction (or disabling header capture) is a prerequisite before using a long-lived token. The middleware is applied to the merged router, including WebSocket upgrade routes. Acode's documented Runtime Provider WebSocket transport exposes a URL but does not document a custom request-header option. Therefore HTTP authentication is feasible with `fetch()`, but authenticated native LSP WebSocket connection is **not yet demonstrated**.

Required resolution, in order of preference:

1. Ask DSTerm upstream for a short-lived, single-use WebSocket ticket flow: authenticate `POST /lsp/start` with the header, receive a narrowly scoped ticket, and consume it exactly once during the matching WebSocket upgrade. Tickets must be short-lived, session-bound, non-reusable, and redacted from access logs.
2. Alternatively, verify that Acode exposes a supported WebSocket subprotocol/header hook that can carry credentials without private API patching.
3. If neither is available, keep the integration blocked or build a separately reviewed native bridge. Do not put the long-lived bearer token in a query string, logs, or plugin settings.

Loopback binding is necessary but not sufficient: other local Android apps may be able to reach a loopback listener. DSTerm's unauthenticated mode explicitly exposes command/process/file surfaces to any process that can reach the port. Do not describe unauthenticated loopback mode as fully isolated or secure. Never use `-i` / LAN binding for this integration.

## Migration policy

- Keep wslsp available as a temporary fallback until DSTerm LSP passes authenticated device tests.
- Do not run both bridges for the same Acode LSP session.
- Do not remove wslsp in the same change that first introduces DSTerm.
- Do not change Termux configuration, install DSTerm, or start a daemon without explicit user approval.
- Bind only to `127.0.0.1`; never expose the command API to LAN.
- Treat every command as privileged user-level execution. Prefer fixed executable + argument arrays where possible; use a narrowly scoped command allowlist if shell execution is enabled.

## Implementation sequence

1. **Compatibility spike:** verify DSTerm health, authenticated HTTP command execution, LSP start/kill contract, WebSocket auth behavior, and Acode transport constraints. No production plugin routing changes.
2. **HTTP client:** implement health/status and bounded command calls with typed response validation.
3. **SDK discovery:** read actual Termux PATH, resolve executables, run version probes, and surface precise failure states.
4. **LSP migration:** start one DSTerm LSP session per Acode client lifecycle and connect the native LSP transport only after the authentication gate is closed.
5. **Session management:** add reconnect/cleanup and later PTY support.
6. **Retire wslsp:** only after successful device validation and an explicit migration release.

## Acceptance criteria

- Acode can authenticate to HTTP endpoints without storing credentials in logs.
- Acode can connect to the matching LSP WebSocket session with authentication enabled.
- LSP initialize, completion, diagnostics, and Inlay Hints work on a physical Android device.
- Multiple session IDs remain isolated; closing/restarting a client cleans up only its own process.
- SDK discovery reports the real Termux PATH and validates both executables using exit status and output.
- No LAN listener, unauthenticated fallback, or silent Alpine fallback is introduced.


## SDK discovery implementation — 0.1.28

The first SDK discovery slice is implemented through the existing DSTerm HTTP client. It reads the real Termux command environment's PATH, resolves Dart and Flutter, and runs their version commands. A located executable is not considered valid unless its version command exits successfully and returns a recognizable version. Results are held in memory and reflected in the active project status card. The operation is user-triggered because the plugin does not persist the DSTerm credential; it uses a fixed read-only command and does not accept arbitrary shell input.

The implementation does not change the LSP transport, install SDKs, or mutate Termux configuration. The 60-second server command timeout and 65-second client timeout require confirmation against the installed DSTerm build on the user's device.


## Plugin progress — 0.1.35

The plugin now implements authenticated HTTP control-plane calls for POST /lsp/start and POST /lsp/kill. The sidebar smoke test starts a temporary dart language-server --protocol=lsp process, validates the returned id and same-origin /lsp/{id} path, and attempts cleanup of that exact session. This is not an LSP migration: Acode is not connected to the returned WebSocket, and the existing wslsp route remains active.

The WebSocket authentication gate is still open. Do not switch the Runtime Provider until a supported, short-lived credential handoff is available and physical-device protocol tests pass.
