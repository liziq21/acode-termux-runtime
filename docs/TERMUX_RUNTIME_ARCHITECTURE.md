## Widget Preview readiness parity correction — 0.1.234

Dart-Code's Widget Preview manager does not wait for `Analyzer.onInitialAnalysis`. The Analyzer connects to DTD when its LanguageClient enters `Running`; the Widget Preview server waits for the DTD URI and then launches Flutter. The previous Acode implementation incorrectly added a full Pub Workspace initial-analysis barrier before `dart/connectToDtd` and Flutter startup. On multi-package workspaces this delayed preview until the entire first analysis completed (the supplied device log showed approximately 95 seconds).

The current Acode path waits only for the active Dart LSP ClientState to be initialized and the matching DSTerm Analysis Server lifecycle to be ready. DTD startup runs concurrently with that readiness check; after both are ready, Acode sends `dart/connectToDtd` and starts Flutter. The shared `onInitialAnalysis` barrier remains available to CodeLens/Semantic Tokens and other features that truly require completed analysis. This avoids weakening Analysis Server readiness or introducing a guessed timeout.

# Current implementation corrections — 0.1.233

The current Widget Preview implementation uses DSTerm managed processes, not the historical PTY ticket/prompt flow described in the 0.1.193 section below. It starts Flutter with an executable plus argument array, consumes the managed-process event stream, records `widget_preview.initializing` child PIDs, and safely revalidates those PIDs before signaling them during cleanup. The parent managed-process group is then terminated. The current implementation has no fixed 90-second startup deadline: it waits for `widget_preview.started` or a process/transport failure, matching Dart-Code's process-lifecycle contract and allowing slow Termux Web builds to finish. Analysis readiness is event-driven through the shared `DartAnalysisLifecycle`; the old `dart/workspace/analysis/complete` RPC and temporary LSP timeout changes described in historical sections are no longer current.

## Dart Analysis Server lifecycle parity — 0.1.232
Dart-Code's shared `Analyzer` contract exposes `onInitialAnalysis`, `onCurrentAnalysisComplete`, `onNextAnalysisComplete`, and `onAnalysisStatusChange`. The Acode port implements the same completion-promise rotation in `DartAnalysisLifecycle`, scoped to the DSTerm process session and workspace root. The DSTerm transport observes raw `$/progress` notifications for the `ANALYZING` token and the legacy `$/analyzerStatus` notification before applying the independent UI debounce. Initial analysis resolves on the first completed-analysis event; later begin/end events update current/next completion state. Transient WebSocket reconnects preserve the process lifecycle, while invalidated sessions and Acode disposal reject pending waiters and require a fresh lifecycle on replacement. CodeLens, Semantic Tokens, and Widget Preview all wait on this shared event state; they no longer send `dart/workspace/analysis/complete` or change the LSP request timeout.

# Termux Runtime Architecture Decision
**Status:** DSTerm is the only plugin LSP backend; authenticated session-ticket transport is implemented. Continue physical-device regression validation.  
**Decision date:** 2026-12-29  
**Target:** Acode on Android + independently installed Termux.
## Decision
Use **DSTerm as the preferred unified Termux-side runtime daemon**. The server issues and consumes short-lived, session-bound WebSocket tickets for authenticated LSP sessions, and the plugin uses DSTerm as its sole native Runtime Provider path. Keep Acode's native LSP client. Do not make the plugin spawn commands through Acode Alpine or introduce a second LSP bridge.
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
This gives the plugin one authenticated control plane for commands and process sessions, rather than maintaining a separate LSP-only bridge.
Acode's documented Executor runs in Acode's Android/Alpine environment; it does not automatically execute inside the separate Termux app. Acode's documented System/Intent APIs do not expose a general direct call to Termux's RUN_COMMAND service from plugin JavaScript. A native Android bridge would be a separate project and is not the selected first implementation.
## Security and transport gate
DSTerm authenticates control-plane requests with `X-Dsterm-Loopback`. Its HTTP trace span records only method and path; it does not capture request headers or query strings. Authenticated `POST /lsp/start` returns a 30-second, single-use ticket bound to that exact session. The merged authentication middleware consumes the ticket only for the matching `GET /lsp/{id}` WebSocket upgrade. The long-lived token is never placed in the WebSocket URL. The plugin validates the returned path and ticket, and never logs the ticket-bearing URL.
The server-side ticket and redacted-tracing path is implemented, and the plugin uses DSTerm as its only LSP transport. Continue physical-device regression checks to ensure Acode's native Runtime Provider establishes the socket and initialize, completion, diagnostics, and Inlay Hints remain functional with the installed Termux DSTerm build. Failures must be surfaced directly; there is no secondary transport fallback.
Loopback binding is necessary but not sufficient: other local Android apps may be able to reach a loopback listener. DSTerm's unauthenticated mode explicitly exposes command/process/file surfaces to any process that can reach the port. Do not describe unauthenticated loopback mode as fully isolated or secure. Never use `-i` / LAN binding for this integration.
## Migration policy
- Keep DSTerm as the only LSP transport; surface connection failures rather than silently switching runtimes.
- Do not run both bridges for the same Acode LSP session.
- Do not change Termux configuration, install DSTerm, or start a daemon without explicit user approval.
- Bind only to `127.0.0.1`; never expose the command API to LAN.
- Treat every command as privileged user-level execution. Prefer fixed executable + argument arrays where possible; use a narrowly scoped command allowlist if shell execution is enabled.
## Implementation sequence
1. **Compatibility spike:** verify DSTerm health, authenticated HTTP command execution, LSP start/kill contract, WebSocket auth behavior, and Acode transport constraints. No production plugin routing changes.
2. **HTTP client:** implement health/status and bounded command calls with typed response validation.
3. **SDK discovery:** read actual Termux PATH, resolve executables, run version probes, and surface precise failure states.
4. **LSP migration:** start one DSTerm LSP session per Acode client lifecycle and connect the native LSP transport only after the authentication gate is closed.
5. **Session management:** add reconnect/cleanup and later PTY support.
6. **Maintain DSTerm-only operation:** keep authenticated session lifecycle, reconnect, and cleanup covered by CI and physical-device regression checks.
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
## Plugin progress — 0.1.36
The plugin's native Runtime Provider uses DSTerm exclusively. It sends an authenticated `POST /lsp/start`, includes the Termux project root as `cwd`, validates the returned session and one-time ticket, and returns the ticket-bearing WebSocket URL to Acode without logging it. The long-lived token remains in encrypted plugin Secret Storage and runtime memory only.
The remaining work is ongoing device regression validation of initialize, completion, diagnostics, and Inlay Hints on physical Android hardware.

## Flutter Widget Preview process ownership — 0.1.193

The Acode Widget Preview sidebar delegates discovery, compilation, and rendering to Flutter's official `flutter widget-preview start --machine --web-server` command. It does not create another Dart Analysis Server client and does not implement a preview renderer.

The project inspector resolves the active Flutter package and its Pub Workspace root; the resulting workspace/package root is used as the DSTerm PTY working directory. The plugin mints the normal short-lived single-use terminal WebSocket ticket over authenticated HTTP and connects without putting the long-lived token in the WebSocket URL. It waits for DSTerm's first `command_exit` prompt marker before sending Flutter's official CLI command. The Flutter machine protocol's `widget_preview.started` event supplies the preview URL; `widget_preview.initializing` supplies the child PID.

Before embedding, the URL is validated as HTTP loopback only (`127.0.0.1`, `localhost`, or `::1`). Stopping or unloading interrupts the foreground PTY command, asks DSTerm to terminate the announced child only if its current process arguments still identify `widget-preview`, then terminates the PTY. The PID check reduces the risk of signaling an unrelated process if a stale PID has been reused.

The preview is hosted in an Acode Sidebar Apps iframe and starts lazily when the sidebar is selected with a Dart editor active. Acode theme colors are passed as initial URL parameters and theme-change messages are posted to the preview frame. When no DTD URI is configured, the plugin starts a single `dart tooling-daemon --machine` process through DSTerm's authenticated managed-process API and passes its DTD WebSocket URI (including its path and auth query) to Flutter through `--dtd-url`. Dart-Code's `Analyzer` owns the `dart/connectToDtd` handshake: it sends the request whenever its LanguageClient enters `Running`, including after an Analysis Server restart. The Widget Preview manager only passes the same DTD URI to Flutter CLI; Flutter waits for the DTD `Lsp/initialized` event and then owns preview discovery and the web server. Acode does not expose Dart-Code's LanguageClient state-change hook to plugins, so this port performs the handshake after resolving Acode's initialized Dart ClientState and before launching Flutter. The request is serialized per client because Analysis Server permits only one active DTD connection. An already-connected error is not accepted as proof of success: the error does not identify which DTD URI is active. Before launching the CLI, the plugin waits for Acode's initialized Dart ClientState and the initial-analysis completion event emitted through LSP `$/progress` (with the legacy `$/analyzerStatus` fallback). The transport observes raw lifecycle notifications before the separate 300 ms progress-UI debounce, so short begin/end pairs cannot be lost. The lifecycle is owned by the DSTerm Analysis Server session, is shared by CodeLens, Semantic Tokens, and Widget Preview, and is disposed or failed when Acode replaces or loses that session. No extra readiness request or temporary global LSP timeout is used. The managed DTD starts concurrently with this event barrier, so its startup does not add to the analysis wait. The managed DTD remains alive while the plugin is loaded and is terminated on unload. An optional loopback `ws://` / `wss://` DTD URI can override the managed service; an optional DevTools HTTP(S) origin is passed through `--devtools-server-address`. Flutter Widget Preview is stable in Flutter 3.47 and newer; older SDKs report their CLI error through the sidebar. The VS Code-specific webview URL authentication and beside-editor tab surface are not directly portable to Acode. Physical-device validation is still required for PTY prompt timing, WebView embedding, theme updates, loopback access, and process cleanup.


## Widget Preview startup readiness — 0.1.225

Widget Preview follows Dart-Code's process ownership boundary: DTD is started as an independent managed process and its URI is handed to Flutter through `--dtd-url`. Dart-Code's Analyzer connects the Analysis Server to DTD on each LanguageClient Running transition; Flutter CLI waits for the DTD `Lsp/initialized` event and then owns preview discovery and the web server. Acode plugins do not receive the equivalent LanguageClient state-change callback, so this port connects the already initialized Acode Dart ClientState immediately before launching Flutter. While the preview is active, it polls Acode's public `getActiveClients()` snapshot for a replacement ClientState, waits for that client's initial workspace analysis, and reconnects it to the same DTD. This reproduces Dart-Code's reconnect-on-Running behavior without relying on private Acode events.

A Termux-specific readiness barrier runs before Flutter CLI startup. It obtains Acode's initialized `dart-termux` ClientState through `clientManager.getActiveClients()` and awaits `dart/workspace/analysis/complete`. This avoids overlapping Flutter CLI's fixed 30-second DTD LSP-service registration window with the potentially much longer initial analysis of a large workspace. DTD startup and the analysis barrier run concurrently. The Acode LSP client's `timeout` is temporarily raised to 180 seconds for this one-time initial-analysis request, then restored to 30 seconds for ordinary editor requests.

## Widget Preview Flutter SDK identity — 0.1.235

The Flutter package entry in `.dart_tool/package_config.json` is the authoritative SDK identity for a Flutter package. Resolve its `rootUri` together with `packageUri` (normally `lib/`) to obtain the Flutter SDK root; do not infer the SDK solely by stripping a suffix from `rootUri`. The project inspector, icon metadata loader, and Analysis Server runtime now share the same resolver. This prevents a multi-package Pub Workspace from falling back to a global standalone `dart` executable while Flutter CLI is launched from a different Flutter SDK. Widget Preview's DTD LSP handlers are SDK-provided, so the Analysis Server must come from the Flutter SDK that owns the active package.

A successful `dart/connectToDtd` response only confirms the Analysis Server's DTD connection. Dart SDK registers LSP services asynchronously after LSP initialization and then posts `Lsp/initialized`; Flutter CLI checks the required Widget Preview service methods and waits for that event. The plugin must not equate the request response with completed service registration.

## Flutter SDK resolution and Widget Preview DTD — 0.1.236
Widget Preview now fails before starting DTD or Flutter CLI if the active package's Flutter SDK cannot be identified. It does not silently fall back to independent PATH `dart` and `flutter` commands, because that can select an Analysis Server without the Widget Preview LSP handlers expected by Flutter CLI.

`package_config.json` is commonly read through Acode's Termux SAF adapter, so its own URI may be `content://com.termux.documents/...`. Dart package entries use file URIs and relative URI references. Resolve them against the canonical filesystem `file://` URI of `.dart_tool/package_config.json`, never against the SAF URI: URL resolution against a `content://` base preserves the wrong scheme and silently loses the SDK path. The package-config SDK path can point outside the selected SAF tree (for example the Termux prefix), so Acode's SAF `exists()` is not an authoritative check. The path is treated as metadata only; DSTerm performs the realpath boundary check and verifies both `bin/flutter` and `bin/cache/dart-sdk/bin/dart` are executable before the runtime uses it.

Widget Preview must use one coherent Flutter SDK identity: the Analysis Server, Tooling Daemon, and Flutter CLI are launched from the Flutter SDK owning the active package. Launching the Analysis Server with a standalone PATH `dart` while Flutter CLI uses the Flutter SDK can omit the Widget Preview LSP handlers from the DTD `Lsp` service, producing Flutter's `Timed out waiting for the Lsp service to be registered with DTD` failure.

Dart-Code reconnects the Analyzer to DTD on each LanguageClient `Running` transition. The Acode adapter now mirrors that lifecycle by waiting for the replacement LSP session's initialized lifecycle, not for the potentially long initial workspace analysis to finish.

## Widget Preview DTD registration and LSP reuse — 0.1.203

The plugin reuses the Acode-native Dart LanguageClient backed by DSTerm; it does not create another Analysis Server or run Dart/Flutter commands in Acode's Alpine environment. The same client is used by the Dart formatter (`textDocument/formatting`), Dart navigation commands, Dart test navigation, and the registered CodeLens, Inlay Hints, Semantic Tokens, Closing Labels, and Flutter UI Guides extensions. Widget Preview uses that same client to connect the existing Analysis Server to the DTD started through a DSTerm PTY.

Before calling `dart/connectToDtd`, Widget Preview verifies all three LSP handlers required by Flutter's DTD client: `dart/workspace/getFlutterWidgetPreviews`, `dart/textDocument/getFlutterWidgetPreviews` for the active Dart document, and `dart/workspace/analysis/complete`. The Acode-side LSP client must issue `dart/connectToDtd` after the DTD URI is available (matching Dart-Code's `Analyzer.connectToDtd` lifecycle). Acode's native `@acode.app/lsp-client` exposes `request(method, params)`; it does not expose VS Code's `sendRequest()`. The plugin therefore uses the same `ClientState.client.request()` API as its `dart/workspace/analysis/complete` barrier. The Dart SDK's `ConnectToDtdHandler` resolves only after it has connected to DTD and registered all services, so Flutter CLI can be launched after the request resolves. Flutter CLI then waits for the DTD `Lsp/initialized` event and owns preview discovery and the web server.

The plugin owns one shared DTD process for its lifetime, matching Dart-Code's extension-scoped DTD. It does not replace a live DTD merely because a different Flutter SDK is selected or its output WebSocket temporarily disconnects; the Analysis Server may still be connected to that endpoint. An exited DTD process is cleaned up before a replacement is started. The Analysis Server accepts only one active DTD connection per process; the plugin also serializes the connection request per Acode ClientState. A request that reports an existing connection is surfaced unless this plugin can prove that the same client has already completed a connection to the exact same URI. Physical-device validation of the complete DTD registration and Widget Preview startup sequence remains required.

## DTD credential handling — 0.1.204

DTD WebSocket URIs can contain an authentication code in their query string. The plugin retains the full URI only in memory for the DTD and Flutter CLI connections, but diagnostics must log only the loopback origin and redact full DTD URIs from error text. Project-specific Dart executable paths are also omitted from DTD reuse diagnostics. DTD's `registerService` protocol also permits only one client to own a service name such as `Lsp` at a time; reconnecting replacement Analysis Servers to one DTD therefore requires care around the previous connection's teardown. This is a protocol-level lifecycle risk to monitor, not proof that a particular timeout was caused by a registration collision.

## Project-local SDK fallback before pub get — 0.1.205

Analysis Server SDK selection no longer depends exclusively on `.dart_tool/package_config.json`. When that file is missing or does not yet identify a Flutter package, the Runtime Provider walks upward from the active document to the Termux workspace root and checks `.fvm/flutter_sdk`, `.flutter`, `vendor/flutter`, and the project/workspace roots. A candidate is accepted only when DSTerm confirms both `bin/flutter` and `bin/cache/dart-sdk/bin/dart` are executable. This mirrors the project inspector's local SDK candidates and prevents Widget Preview from using a project-local SDK while the Analysis Server silently uses an unrelated global Dart executable.

The Analysis Server itself permits only one active DTD connection per process. If a preview request resolves to a different Flutter SDK while the same Acode Dart ClientState is still active, the plugin preserves the existing DTD process and reports that Dart LSP must be restarted before switching SDKs; it does not terminate the current DTD and then attempt an unsupported second `dart/connectToDtd` call. Once Acode has disposed the old ClientState/process, the old managed DTD can be replaced for the new SDK.


## Widget Preview and shared LSP diagnostics — 0.1.206

Widget Preview logs each of its four LSP preflight stages independently (initial analysis completion, workspace preview handler, active-document preview handler, and `dart/connectToDtd`) with elapsed time and failure method. These diagnostics intentionally omit document URIs and DTD paths or authentication query parameters. The shared DSTerm LSP transport records Acode-to-Analysis-Server request methods and response latency, and periodically reports overdue requests together with WebSocket and outbound queue state. Request parameters, document contents, file paths, and JSON-RPC IDs are not logged. Widget Preview also marks the Flutter Web Server Debug Service wait stage, separating it from earlier DTD/LSP startup failures. DSTerm remains the process/transport backend; Acode continues to own the native LSP client and editor UI.
