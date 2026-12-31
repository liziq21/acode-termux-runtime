# Acode Termux Runtime

An Acode plugin that registers a Termux runtime provider for Acode's built-in CodeMirror LSP integration.

## Current scope

The plugin registers the Dart Analysis Server from Termux for Dart and Flutter projects. It keeps Acode's native LSP client and uses DSTerm as its only LSP process and transport backend. The legacy Jobians WebSocket bridge and its fallback path have been removed.

The DSTerm route authenticates HTTP control requests with the long-lived token and uses a short-lived, single-use, session-bound ticket for the native WebSocket upgrade. The token is never placed in the WebSocket URL or plugin logs.

The plugin includes its own persistent debug console inside an Acode sidebar app named **Termux**. It observes Acode's existing LSP client without opening a second connection, stores bounded logs locally, and provides live viewing, copying, and clearing without a floating overlay.

## Project status (0.1.67)

Project discovery scans down from Acode workspace folders and also walks upward from the active file (up to 12 ancestors). The second path is important when Acode opens an individual Dart file or does not expose a usable added-folder root. Directory entries are handled whether Acode supplies a `name` field or only a URL/stat object. The scan is bounded (depth 5, 500 directories, 100 project folders) and emits one summary containing the roots used, directories visited/listed, listing and metadata read failures, discovered project paths, and a small number of failure samples.

Project metadata is read using the exact file URLs returned by Acode's directory listing; the scanner does not synthesize sibling SAF document URIs. Diagnostics are tagged with the scanner version and distinguish listed pubspec entries, missing entry URLs, successful reads, empty files, and read failures; bounded root-entry name samples and pubspec-like filename counts help identify Acode SAF entry-name mismatches. The active package remains distinct from its Pub Workspace root. Dart/Flutter classification, supported folder exclusions, special workspace markers, and project-local SDK marker checks remain as described below. Termux `PATH` and configured SDK-command discovery still require a dedicated safe command channel.

## Dart formatter

The plugin registers `Dart (DSTerm)` in Acode's native **Settings → Formatter** list for `.dart` files. Select it as the Dart formatter, then enable Acode's **Settings → Editor → Format on Save** option if automatic formatting is desired. Acode owns the save lifecycle and invokes the selected formatter. The DSTerm LSP transport debounces Dart Analysis Server's short-lived `$/progress` notification for the `ANALYZING` token (and the deprecated `$/analyzerStatus` fallback): analysis indicators are shown only when analysis lasts at least 300 ms, and hidden promptly when it ends. This affects only the advisory progress indicator; all other LSP notifications and formatting requests pass through normally. The format request has a 3-second save-wait limit and is cancelled best-effort if it times out, the document changes, or another save arrives. A timed-out request remains guarded until the underlying LSP request settles, preventing duplicate concurrent requests. Stale results are discarded, and formatter errors never prevent saving. The plugin does not intercept `save` / `saveAs` or maintain a separate format-on-save switch. The formatter is unregistered when the plugin unloads.
## Flutter icon previews (0.1.79)

The Dart / Flutter settings include an opt-in inline icon preview. When enabled, the plugin resolves Flutter's built-in `Icons.*` glyphs from the Flutter SDK and `Symbols.*` glyphs from the project's `material_symbols_icons` package, then renders them as inline-flex CodeMirror decorations after the reference, preserving glyph visibility in Acode. The preview has no decorative border or background; its native title exposes the icon reference, font family, and Unicode code point. The source document is not changed, and the feature reuses Acode's active editor rather than opening another LSP connection. The preview reads SDK/package metadata and fonts through the authenticated DSTerm command channel (bounded to canonical files under the HOME reported by DSTerm or Termux PREFIX), with Acode-granted SAF retained as a fallback for accessible files. Missing ancestor `.dart_tool` candidates are treated as normal while resolving a Pub Workspace root.

## DSTerm LSP Runtime (0.1.67)

Open **Settings → Plugins → Termux Runtime** to configure the loopback DSTerm endpoint, set the token, and acknowledge the server-side header-redaction requirement. DSTerm is always the selected runtime; there is no legacy transport toggle. The token is stored only in Acode encrypted plugin Secret Storage; it is never written to ordinary plugin settings or displayed after saving.

When enabled, the native Acode Runtime Provider requests `POST /lsp/start` through the authenticated HTTP client, passes the Termux project root as the process working directory, and connects to the returned `/lsp/{id}` WebSocket using the short-lived, single-use `ticket` query parameter. The long-lived token is never placed in the WebSocket URL or logged. DSTerm must be running with `--token`; do not enable the unauthenticated local-access option except when you explicitly accept its cross-app risk.

Closing the Acode LSP WebSocket lets DSTerm clean up the owned Dart process. The 30-second ticket is scoped to its session and cannot be reused. DSTerm is now the sole transport implementation. Continue validating completion, diagnostics, and Inlay Hints on the physical device; failures must be surfaced rather than hidden by a fallback.

## Logs and diagnostics (0.1.23)

The project information card supports text selection, preserves the selection while LSP status polling runs, and has its own **复制项目信息** action. The **Termux** sidebar includes severity filters (DEBUG, INFO, WARN, ERROR), module/scope filtering, text search, a touch-scrollable log viewer with selectable text, and a copy action. Copy uses selected text when a selection exists; otherwise it copies the currently filtered results. The project information card and log output have independent scrollable regions using Acode's documented `scroll` class and explicit overflow/max-height constraints. The default view shows INFO and above.

High-volume LSP packet traces are disabled by default. Enable **LSP 详细日志** under **Settings → Plugins → Termux Runtime** only while diagnosing protocol traffic; packet summaries contain method/ID metadata, not source text or full payloads. Routine client polling is reduced to 1500 ms, and repeated project status snapshots are suppressed. Project scanning logs one aggregate diagnostic record rather than one record per directory.

## Requirements

- Acode with the plugin LSP Runtime Provider API.
- Termux installed separately.
- Dart SDK available in Termux (dart on PATH).
- DSTerm running on loopback with the configured authentication mode.
- Open the project in Acode from Android shared storage or a supported Termux SAF location.

## Build and install

Run:

    npm install
    npm run typecheck
    npm run build

Then install `plugin.zip` in Acode via Plugins → + → LOCAL.

## Inlay Hints compatibility workaround (0.1.5)

Acode's built-in Inlay Hints extension advertises `textDocument.inlayHint.dynamicRegistration: true`. However, Acode's current WebSocket transport auto-acknowledges `client/registerCapability` without forwarding the registration to its LSP client. The Termux Runtime therefore overrides this single client capability to `false`, making Dart Analysis Server advertise `inlayHintProvider` statically in the `initialize` response. This is a server-specific client capability override; it does not modify Acode or the Dart SDK.

The Dart server advertises `inlayHintProvider` statically because the Termux WebSocket transport does not forward dynamic `client/registerCapability` registrations to the LSP client. Since 0.1.91, the plugin disables Acode's native Inlay Hints renderer for `dart-termux` and installs a plugin-owned renderer adapted from Acode's MIT-licensed implementation. It obtains `@codemirror/state` and `@codemirror/view` from Acode's shared module registry rather than bundling duplicate CodeMirror instances.\n\nThe renderer maps stored hint positions and existing decorations through each document transaction. In-flight LSP results are interpreted against the synchronized document snapshot for that request, then mapped through subsequent local edits before display.

## Inlay Hints settings migration (0.1.13)

Acode stores per-server feature switches separately from the plugin's server manifest. A previously saved `inlayHints: false` override therefore takes precedence over the manifest's `true` default. On the first startup after 0.1.13, the plugin uses Acode's public Settings API to enable Inlay Hints for `dart-termux` only, preserving every other LSP/server setting. A plugin-scoped migration marker prevents this migration from running again, so a later manual change in Acode is respected. The migration result is recorded in the Termux debug console.

## Debug console and diagnostics (0.1.15)

The Termux sidebar console now correlates outgoing JSON-RPC requests with incoming responses by request ID. When a server returns a JSON-RPC error, the log includes its error code, a sanitized message truncated to 200 characters, the originating LSP method, and request duration. It does not log error data, request parameters, source text, or response payloads. Requests and responses are observed on Acode's existing transport; the plugin does not create another LSP connection.

The 0.1.15 diagnostics add a focused view-lifecycle trace for investigating delayed Inlay Hints after switching tabs. They record active CodeMirror view identity changes, calls to `EditorView.setState()` (including before/after document dimensions), metadata-only summaries of effect-bearing `EditorView.dispatch()` calls (avoiding per-keystroke log noise), and editor DOM scroll events with viewport bounds. LSP snapshots also include a per-runtime client instance ID and whether the server's native Inlay Hints extension is enabled. These observations can establish the timing relationship between editor-state restoration, LSP client replacement, editor transactions, scrolling, and actual Inlay Hints requests. They do not directly observe the private InlayHints extension's internal provider lookup or early-return branch, and therefore do not by themselves prove that branch was taken. No document text, transaction payload, LSP payload, or additional LSP connection is recorded.

## Debug console and diagnostics (0.1.13)

After enabling the plugin, open the Acode sidebar and select **Termux** to view the independent debug console. No floating button is added, so the mobile QuickTools bar remains unobstructed. Logs continue accumulating while the plugin is active; they are retained in a bounded in-memory ring buffer and persisted in WebView local storage when available. Use **Copy** to copy all logs or **Clear** to reset them. The console captures `[Termux Runtime]` messages and records LSP client state changes, Inlay Hints request/response counts, elapsed time, request document URIs, editor identity/state, and a small sample of hint positions and label lengths (not source text). It also observes `.cm-inlay-hint` DOM insertions/removals and active editor changes. Since 0.1.9, the existing LSP client's Inlay Hints responses are checked against the active document before being returned to Acode: responses belonging to a document that is no longer active are discarded, while normal responses continue through Acode's native rendering. If Acode does not expose a verifiable active document URI, the guard fails open. No Acode APK/source modification or private Acode logging API is required.

Since 0.1.12, diagnostics instrument the existing Acode LSP transport directly. Outgoing and incoming JSON-RPC message IDs/methods, and whether responses contain results or errors, are recorded without logging message payloads. Since 0.1.14, response IDs are correlated with their originating request method and duration, and JSON-RPC error code/message details are logged with a 200-character limit. The transport is not replaced and no second connection is created. Inlay Hint requests still pending after 5, 15, or 30 seconds are reported with the concurrent pending count. The client manager is polled every 1500ms to catch client and transport replacement; full packet summaries are disabled by default and can be enabled temporarily with the sidebar **LSP 详细日志** toggle.\n\nThe diagnostics observe Acode EditorManager events, including `switch-file`, `new-file`, `remove-file`, `file-loaded`, `rename-file`, `save-file`, `file-content-changed`, workspace-folder changes, and generic updates. For open EditorFile tabs, the plugin also subscribes to `loadStart`, `load`, `loadEnd`, `loadError`, `focus`, `blur`, `close`, `rename`, `save`, and `changeMode`. Logs include active/open tab snapshots and file identity metadata, but never document contents. The existing 500ms active-editor polling remains as a fallback. All event listeners are detached when the plugin is unloaded.

**Privacy:** copied logs can include local file URIs and filenames. Review them before sharing. Document contents and source snippets are not recorded by the lifecycle diagnostics.

See [docs/ROADMAP.md](docs/ROADMAP.md) for the staged plan to expand this runtime into a fuller Dart / Flutter development experience.

## How it works

- Registers a runtime provider named `termux`.
- Maps Android shared-storage and supported Termux SAF document URIs to Termux file URIs.
- Connects Acode's LSP client to `ws://127.0.0.1:3030/dart`.
- Starts `dart language-server --protocol=lsp` through the bridge for Dart files.

## Limitations

- Only Dart files are registered. Flutter code intelligence is provided by Dart Analysis Server when the project is a valid Flutter workspace.
- The bridge must remain running in Termux.
- The bridge URL and port are fixed to `ws://127.0.0.1:3030`.
- LSP request diagnostics depend on Acode exposing `clientManager.getActiveClients()` and allowing the client request method to be wrapped at runtime.
- Physical-device validation is required.

## Development

    npm install
    npm run dev
    npm run typecheck
    npm run build


## Pub Workspace package config (0.1.24)

For Pub Workspace members, the shared `.dart_tool/package_config.json` is read from the resolved workspace root (for example, `bili/.dart_tool/package_config.json`), not expected inside each member such as `bili/app/.dart_tool/`. Lookup follows Dart-Code's ancestor/workspace-root behavior and uses the exact Acode `lsDir()` entry URLs for SAF compatibility.


## DSTerm runtime architecture decision (0.1.25)

DSTerm is the selected unified Termux-side daemon for command execution, LSP process sessions, and later PTY sessions. The authenticated WebSocket handoff is implemented with a short-lived, session-bound ticket; the long-lived token is never placed in a WebSocket URL. See [the architecture decision](docs/TERMUX_RUNTIME_ARCHITECTURE.md) for the current topology and security constraints.


### Experimental DSTerm connection (0.1.26)

The Termux sidebar now includes a loopback-only DSTerm connection panel. It can check `/status` and run a fixed read-only probe for Termux PATH, Dart, and Flutter using `/silent-exec`. The token is held only in memory; sending it also requires explicit confirmation that the running DSTerm build redacts request headers, because the reviewed upstream source currently traces headers. Unauthenticated mode requires explicit acknowledgement of its security risk. This milestone initially added only the HTTP control plane; the LSP transport was migrated later. See [DSTerm compatibility spike](docs/DSTERM_COMPATIBILITY_SPIKE.md).


## Termux SDK discovery (0.1.30)

The DSTerm sidebar now has a **发现 Termux SDK** action. It uses the existing DSTerm connection and the actual Termux shell environment to read `PATH`, resolve `dart` and `flutter` with `command -v`, and execute their version commands. Dart is validated with `dart --version`; Flutter is validated with `flutter --version --machine`. Merely finding a path or executable file is not enough to mark an SDK valid.

The results show the Termux PATH, executable paths, versions, and validation failures. They are also reflected in the active project's status card, separately from project-local SDK candidates and the SDK constraints declared by `pubspec.yaml`. The probe is a fixed read-only script; it does not accept arbitrary commands, change Termux configuration, install SDKs, or start another LSP connection. The DSTerm credentials remain transient in the sidebar and are not persisted.

The first discovery is user-triggered from the sidebar because the plugin intentionally does not persist the DSTerm token or silently make privileged command requests. Re-run discovery after changing Termux PATH or updating either SDK.


### 0.1.29 SDK discovery fix

Corrected the mismatch between the SDK probe's shell marker labels and the parser. Dart and Flutter paths and version output are now emitted with consistent uppercase marker names. This fixes false "not found" results when the executables are present in Termux PATH.


## DSTerm LSP migration progress (0.1.35)

The DSTerm client now exposes authenticated /lsp/start and /lsp/kill control operations. The sidebar action **验证 DSTerm LSP 会话** starts a temporary Dart Analysis Server process, validates the returned session ID and same-origin WebSocket path, and attempts to terminate that exact session in a finally cleanup path. This verifies only the HTTP control plane; it does not connect Acode to the returned WebSocket; the production Runtime Provider now uses that authenticated DSTerm session.

The production migration was completed after DSTerm added the session-bound one-time WebSocket ticket. DSTerm is now the only Runtime Provider transport. Connection settings now live in Acode's native plugin settings page.

## Flutter icon previews (0.1.80)

When **Inline Flutter icon previews** is enabled, recognized `Icons.name` and `Symbols.name` references receive a small glyph immediately after the reference. Hovering the glyph with a mouse or pen displays a larger preview together with its reference name, font family, and Unicode code point. The editor decoration does not replace or alter the Dart source text.


## Flutter Widget Preview (0.1.195)

The **Widget Preview** sidebar delegates discovery, compilation, and rendering to Flutter's official `flutter widget-preview start --machine --web-server` CLI. The sidebar entry uses an icon class confirmed in Acode's icon stylesheet and is checked against the live sidebar DOM. The plugin uses the authenticated DSTerm PTY ticket flow, listens for Flutter's `widget_preview.started` and `widget_preview.initializing` events, embeds only an HTTP loopback preview URL, and cleans up the announced child process and PTY on stop/unload.

Open a Dart file in a Flutter project and select the **Widget Preview** sidebar. The view starts lazily and resolves the active package's Pub Workspace root (or package root) through the project inspector before launching Flutter. The iframe receives Acode theme parameters and theme-change messages. Flutter 3.47 or newer is required for the stable Widget Preview CLI.

When no DTD URI is configured, the plugin starts one Dart Tooling Daemon through DSTerm's authenticated managed-process API, obtains its complete WebSocket URI (including the DTD authentication query), and passes it to Flutter through `--dtd-url`. The existing Acode-native Dart LSP client performs the `dart/connectToDtd` handshake after initialization; this request establishes the DTD connection, while the Analysis Server asynchronously registers its LSP services and publishes `Lsp/initialized`. Flutter CLI checks the required Widget Preview methods before discovery. The Analysis Server, Tooling Daemon, and Flutter CLI are selected from the same Flutter SDK identified by the active package's `package_config.json`. SAF `content://` package-config URIs are converted to their canonical filesystem base before resolving relative package URIs, and DSTerm verifies the SDK executables because the SDK may live outside the selected SAF tree. Reconnecting a replacement Analysis Server follows its initialized LSP lifecycle, not full workspace analysis. Before launching Flutter, the plugin waits only for the active Dart LSP client and its Analysis Server session to reach the initialized/ready state; it does not wait for the full Pub Workspace initial analysis. DTD startup runs concurrently with this initialization check, then Acode connects the Analyzer to DTD before launching Flutter. The shared initial-analysis event barrier remains available to features that require completed analysis, such as CodeLens and Semantic Tokens; no extra readiness RPC or temporary global LSP timeout is used. The optional **Widget Preview · DTD 地址** setting can override the managed DTD; it accepts a loopback `ws://` / `wss://` URI and preserves its path and query. The optional **DevTools 地址** remains a loopback HTTP(S) origin. The managed DTD process is retained for the plugin lifetime and terminated on unload. The Flutter CLI process is managed by DSTerm; `widget_preview.initializing` child PIDs are tracked and safely revalidated before cleanup. Startup waits for Flutter's authoritative `widget_preview.started` event or process failure/exit rather than failing after an arbitrary 90-second deadline, since Web builds can take longer on Termux. The long-lived DSTerm token is never placed in a WebSocket URL.

The **Widget Preview · 显示位置** setting selects **侧边栏** or **编辑器旁（Beside）**. Beside uses Acode's native EditorManager pane API and opens only after Flutter has published the preview URL. Desktop layouts use a left/right split; narrow viewports use an upper/lower split to avoid Acode's mobile rule that otherwise hides inactive panes. The pane hosts a sandboxed loopback iframe and does not start another Flutter CLI, DTD, or Analysis Server. Closing the pane leaves the shared preview session running; invoking `flutter.showWidgetPreview` again reopens it without restarting Flutter. Plugin unload closes the owned empty pane and restores the original editor-pane state. This uses Acode's runtime EditorManager API, so the adapter checks the required methods and reports an incompatibility instead of silently falling back to a broken view. Physical-device validation is still required for Acode WebView interaction, mobile split sizing, theme updates, and process cleanup.
