## 0.1.268
- Scale Flutter UI Guide widget glyphs in device pixels, matching CanvasView's DPR-scaled raster dimensions and font metrics.

## 0.1.267
- Align each Flutter UI guide glyph to its own CanvasView character cell instead of relying on whole-string Canvas text metrics.

## 0.1.266
- Keep Flutter UI Guides visually overlaid without reserving inline cells in CanvasView; retain the full offscreen raster width while cancelling its layout contribution.

## 0.1.265
- Prevent a deferred cached Flutter Outline from overwriting a newer Outline publication after an editor rebind; cached renders now obey the same generation ordering as other deferred guide updates.

## 0.1.264
- Flutter UI Guides settings now take effect immediately. The Analyzer Outline subscription and optional edit-position tracker are created and disposed by a runtime controller without restarting or re-registering the Dart Analysis Server.
- Keep a lightweight CodeMirror host installed with the Dart client while the actual UI Guides manager follows the live settings and shared Analyzer FileTracker.

- Move Flutter Outline ownership into a shared Dart Analyzer file tracker with `onFlutterOutline()` and `getFlutterOutlineFor()`, removing the renderer-local Outline cache and notification handler.
- Route Flutter Outline publications through the shared LSP notification layer, matching Dart-Code's Analyzer/FileTracker separation.

## 0.1.262
- Refresh the registered Dart LSP server definition when UI Guides settings change even if no Dart editor is active, so the next client connection receives the new extension configuration.

## 0.1.261
- Restore Dart-Code's exact behavior for Outlines whose document length does not match the current editor snapshot: clear tracking and skip the render without forcibly clearing existing decorations.

## 0.1.260
- Clear stale Flutter UI Guide decorations when a newly published Outline does not match the current document snapshot, instead of leaving guides from the previous Outline visible.

## 0.1.259
- Port Dart-Code's `previewFlutterUiGuides` master switch (default disabled) and keep custom tracking as its independent opt-in setting.
- Re-register the Dart LSP server definition before restarting after either UI Guides setting changes, ensuring the recreated client receives the updated extension configuration.

## 0.1.258
- Clear tracked Widget Guide endpoints and old decorations whenever an EditorView is rebound to a different document, preventing guides from the previous tab leaking into a document that has no cached Flutter Outline.

## 0.1.257
- Prevent deferred Flutter UI Guide renders from applying obsolete guide positions after a newer edit, Outline publication, editor rebind, or view destruction.
- Include newly created editor tabs in the Acode editor lifecycle notifications used to restore the active document's Flutter Outline.

## 0.1.256
- Rebuild Flutter UI Guides around Dart-Code's dedicated WidgetGuideTracker and SingleDocumentPositionTracker semantics, including endpoint invalidation and immediate optional custom tracking.
- Restore cached Flutter Outlines when Acode editor views attach or switch active files; observe switch-file/file-loaded and ignore inactive views.
- Match upstream guide masking semantics so source-line length cannot extend the decoration character array; align CanvasView font and theme-color resolution with the DOM renderer.
- Add the Dart-Code-compatible Flutter UI Guides custom-tracking setting (disabled by default).

## 0.1.255
- Keep Flutter UI Guide zero-width decorations mapped through editor transactions, matching Dart-Code's optional WidgetGuideTracker behavior instead of dropping/rebuilding guides from stale outline offsets after every edit.
- Restore Dart-Code's exact before-decoration horizontal margin.

## 0.1.254
- Match Dart-Code's zero-width Flutter UI Guide decoration semantics: DOM guides render with zero layout width and CanvasView guides reserve zero character cells, preventing guide strings from shifting source text.

## 0.1.253
- Replace the non-Dart-Code SVG Flutter UI Guides approximation with Dart-Code's per-line zero-width before decorations. Port its NEW_INSTANCE/direct-child extraction, Unicode tree composition, source-text masking, tab expansion, and document-snapshot validation; provide a CanvasView text-cell representation as well as DOM rendering.
- Read the active CodeMirror document tab-size facet when expanding guide columns.

## 0.1.252
- Place Dart CodeLens Run controls exactly at the indentation boundary instead of before the final indentation character, and reduce the trailing gap to a quarter-em in both DOM and CanvasView.
- Raise the Flutter UI Guides SVG overlay above the editor text/canvas stacking layer so its paths are not hidden behind the renderer.

## 0.1.251
- Fix CodeLens Canvas sizing by converting the DOM button's CSS-pixel dimensions into CanvasView character cells using the editor's measured font and cell width; use the same font family, font size, height, border and spacing as the DOM control.
- Remove completed DSTerm terminal tabs through the Acode EditorFile.remove() lifecycle. terminal.close(id) only disposes the component and intentionally leaves its tab in place; the file removal now triggers Acode's normal close handler, disposal, and tab-list removal.
- Synchronize package.json, package-lock.json, and plugin.json versions so Acode's plugin manifest advertises the actual release version.

## 0.1.250
- Keep Dart CodeLens Run controls aligned and similarly sized in Acode's DOM and CanvasView renderers; use the matching light/dark CodeLens colors and preserve click-to-run through CanvasView's lazy DOM event forwarding.
- Make Flutter icon previews behave consistently in CanvasView: preserve the loaded icon font drawing, open the touch tooltip at the forwarded tap coordinates, and allow repeated taps or outside taps to dismiss it.
- Preserve Flutter UI Guides as an editor-coordinate SVG overlay; CanvasView exposes the same `dom`, `scrollDOM`, and `coordsAtPos()` geometry used by the DOM editor, so the guide paths remain renderer-independent.
- Close the Acode terminal tab when its DSTerm PTY exits; the tab-removal observer releases the bridge and terminal resources.

## 0.1.249
- Close the Acode terminal tab when its DSTerm PTY exits; the existing tab-removal lifecycle releases the bridge and terminal resources.
- Render Dart CodeLens Run actions through Acode's CanvasView widget contract as well as the DOM renderer, preserving the same inline indentation anchor and outlined label.

## 0.1.248
- Fix TypeScript definite-assignment failure in DSTerm terminal UI setup by initializing the optional sidebar restoration callback before the guarded Acode UI creation call.

## 0.1.247
- Match Dart-Code Widget Preview theme handling by selecting Acode surface/text colors per preview location (editor/Beside versus sidebar), observing the resolved Acode theme, and synchronizing only when the relevant surface background changes. Remove the incorrect shared sidebar-palette mapping and iframe background override.

## 0.1.246
- Move the Beside preview close action into Acode's native editor-pane tab/action strip; remove the duplicate close control from the preview content area. Use a native tile with keyboard activation and preserve the preview service when closing the pane.

## 0.1.245
- Close Beside with Acode's native editorManager.closePane() API, closing the whole editor window and allowing Acode to move any tabs opened there into an adjacent pane. Keep Acode's native pane tab/action strip visible.
- Preflight DSTerm status, PTY allocation, and terminal ticket before creating Acode's terminal tab. Hide the sidebar immediately before terminal.createLocal(); call hide(true) for docked/tablet mode. Restore the sidebar and clean up the PTY if Acode cannot create the terminal UI.

## 0.1.244
- Make the Beside preview close action explicitly close the preview view, restore the source editor pane, and close the dedicated pane only when it is still empty. Preserve any file/tab another Acode feature has opened there.
- Close Acode's sidebar after the Termux terminal has successfully opened, using the actual `#sidebar.hide()` method provided by Acode rather than the `sidebarApps` registry (which has no visibility API).

## 0.1.243
- Complete the Acode-side Widget Preview state restoration for sidebar recreation: preserve the last actionable status and expose retry after startup failures without losing the current session state.
- Launch Flutter Widget Preview with the selected package Flutter SDK's `FLUTTER_ROOT` and the Acode `FLUTTER_HOST` marker, matching Dart-Code's tool-environment setup without impersonating VS Code.
- Redact the DTD WebSocket URI (including its auth code) from the process-launch diagnostic arguments.

## 0.1.242
- Complete Widget Preview theme synchronization against Acode's actual theme model: read the active `--secondary-color` / `--secondary-text-color` palette and resolved `body[theme-type]`, rather than unrelated CSS variable/class guesses.
- Track Acode theme application and System-theme changes, and send the Dart-Code-compatible `editor.themeChanged` message to both Sidebar and Beside previews. Reapply the latest theme after iframe navigation so updates are not lost during loading.

## 0.1.241
- Add the Dart-Code `flutter.flutterWidgetPreviewLocation` equivalent: Widget Preview can open in an Acode-native Beside editor pane or remain in the sidebar.
- Reuse the existing DSTerm-managed Flutter process, DTD connection, and preview URL; Beside creates only an iframe host, and closing the pane never stops the preview server.
- Restore empty-pane editor state on close/unload, detect panes closed externally, keep preview interaction isolated from Acode gestures, and adapt narrow/touch layouts to a vertical split.

## 0.1.240
- Add the Dart-Code-compatible `flutter.showWidgetPreview` command using Acode's native command registry; it reveals the existing Widget Preview sidebar instead of creating a duplicate preview surface.

## 0.1.239
- Serialize Widget Preview session teardown with retries and manual restarts. A replacement Flutter process now waits for the previous managed process group and announced child processes to finish cleanup; teardown failures are contained and logged instead of causing unhandled rejections.

## 0.1.238
- Match Dart-Code's Widget Preview process lifecycle during DSTerm outages: keep Flutter and DTD managed processes alive while their output WebSocket reconnects, and only treat a positively observed process exit as termination.
- Replace finite output-stream reconnect attempts with bounded exponential backoff, periodic managed-process status checks, and rate-limited diagnostics; user stop and plugin disposal still cancel retries immediately.

## 0.1.237
- Resolve the Flutter SDK for the Analysis Server through the exact `.dart_tool/package_config.json` document URL returned by Acode's SAF directory listing. Do not synthesize a SAF document URI and trust `exists()`, which can report false for readable listed documents.
- Reuse the same package-config reader and Flutter SDK URI resolver as project inspection, ensuring the Analysis Server, DTD, and Widget Preview CLI select the same SDK.
- Log whether the workspace package config was found and the exact Flutter package URI used for SDK resolution; preserve fail-closed behavior when the package config identifies an invalid SDK.

## 0.1.236
- Refuse to launch Widget Preview with a PATH fallback when the active Flutter package SDK cannot be identified; avoid pairing a standalone Dart Analysis Server with a different Flutter CLI.
- Resolve relative Flutter package URIs against the canonical filesystem `file://` URI, including when Acode supplies the package config through Termux SAF `content://`; accept the SDK path from package metadata and validate the actual executables through DSTerm instead of incorrectly statting paths outside the SAF grant.
- Use the resolved Flutter SDK's bundled Dart executable for both Analysis Server and the shared Tooling Daemon, so Flutter Widget Preview and Analysis Server expose matching LSP-over-DTD handlers.
- Match Dart-Code's Analyzer lifecycle on DTD reconnect: reconnect as soon as the replacement LSP session is initialized, without waiting for the full workspace initial analysis.
- Add SDK-resolution diagnostics that include the Flutter package root URI and package URI when resolution fails.

## 0.1.235
- Resolve the Flutter SDK from `package_config.json` using the package's actual `packageUri`, matching the project inspector and Flutter icon resolver; do not silently start Analysis Server with a different global Dart SDK when the Flutter package map identifies the SDK.
- Keep Flutter Widget Preview on the Flutter project's bundled Dart Analysis Server so its DTD LSP service can expose the required Widget Preview handlers. Clarify that `dart/connectToDtd` establishes the DTD connection while the SDK asynchronously registers LSP services and publishes `Lsp/initialized`.

## 0.1.234
- Remove the unnecessary full-workspace initial-analysis barrier from Widget Preview startup. Match Dart-Code: wait for the initialized Analysis Server/LSP session, start or reuse DTD concurrently, connect the Analyzer to DTD, then launch Flutter; do not wait for every Pub Workspace package to finish its first analysis.
- Keep the shared initial-analysis lifecycle barrier for features that actually require completed analysis (such as CodeLens and Semantic Tokens).

## 0.1.233
- Match Dart-Code's Widget Preview process lifecycle: remove the fixed 90-second startup failure and wait for the authoritative `widget_preview.started` event or process/transport failure.
- Track `widget_preview.initializing` child PIDs and safely revalidate/terminate those child processes before terminating the DSTerm managed-process group.
- Correct current Widget Preview lifecycle documentation: DSTerm managed-process transport and event-driven Analysis Server readiness are authoritative; prior PTY and analysis-RPC descriptions are historical.

## 0.1.232
- Replace the timed `dart/workspace/analysis/complete` request with Dart-Code's Analyzer lifecycle semantics: observe raw `$/progress` / `$/analyzerStatus` notifications and resolve the shared initial-analysis barrier on the completion event.
- Track current and next analysis completion, per-workspace lifecycle ownership, transport failure, and disposal; reset the lifecycle when Acode creates a replacement Analysis Server session.
- Keep raw lifecycle events independent from the 300 ms UI progress debounce, so short initial-analysis events are never lost.

## 0.1.231
- Fix initial Analysis Server readiness timing out on large Pub workspaces: increase the bounded analysis-complete request timeout to five minutes and retry once after a request timeout.
- Keep concurrent CodeLens, Semantic Tokens, and Widget Preview callers on one shared readiness task, and restore the Acode LSP client's exact previous timeout after completion or failure.

## 0.1.230
- Follow Dart-Code's actual lifecycle: Analysis Server connects to DTD when its LanguageClient enters Running and reconnects after server restarts; Flutter CLI waits for the DTD Lsp/initialized event and owns preview discovery.
- Serialize dart/connectToDtd requests per Acode Dart ClientState so concurrent preview startup paths share one in-flight request.
- Do not treat an arbitrary -32015 already-connected error as success: it does not prove the active DTD URI is the requested endpoint. Surface endpoint conflicts instead of launching Flutter against an unverified DTD.
- Correct stale architecture and README descriptions of DTD handshake ownership.
- Keep one shared DTD endpoint for the plugin lifetime across project/Flutter SDK switches and transient output-stream disconnects; replace it only after the DTD process is confirmed exited.
- While Widget Preview is running, watch Acode's public active-client snapshot for Analysis Server replacement, wait for the new client's initial workspace analysis, and reconnect it to the same DTD as Dart-Code does on LanguageClient Running.

## 0.1.229
- Reuse an existing Dart Analysis Server DTD connection when the server reports its specific already-connected response, instead of aborting Widget Preview startup. Other DTD connection errors still fail startup.

## 0.1.228
- Preserve structured non-Error failures from Acode, DSTerm, and Flutter startup instead of collapsing them to "[object Object]".
- Include the exact Widget Preview startup stage and bounded structured error details in diagnostics, and log the Flutter CLI launch arguments before starting the managed process.

## 0.1.227
- Use Acode's actual LSPClient.request() API for dart/connectToDtd; remove the incompatible sendRequest() assumption and select the same initialized ClientState shape used by the Analysis Server readiness barrier.
- Treat a successful dart/connectToDtd response as completion of DTD Lsp service registration before launching Flutter CLI.
- Make the running preview's “重新启动” button actionable and allow selecting the sidebar again to retry after startup failure.

## 0.1.226
- Connect the existing Acode Dart Analysis Server to the editor-owned DTD with dart/connectToDtd before launching Flutter Widget Preview. Flutter CLI cannot initiate this LSP request; it only waits for the DTD Lsp/initialized event.
- Follow Dart-Code ownership: Acode initiates and deduplicates the LSP-to-DTD handshake; Flutter CLI owns preview discovery and the web server.

## 0.1.225
- Wait for Acode's initialized Dart LSP client and initial workspace analysis before launching Flutter Widget Preview, while starting the independent DTD process in parallel; this prevents Flutter's 30-second LSP service-registration timeout from racing large workspace analysis.
- Configure the LSP client's initial request timeout to cover large-workspace analysis, then restore the normal 30-second timeout after the one-time analysis-complete barrier.
- Keep Flutter CLI as the sole owner of the Analysis Server `dart/connectToDtd` handshake, following Dart-Code's DTD URI handoff and process lifecycle.

## 0.1.224
- Let Flutter Widget Preview CLI own the Analysis Server `dart/connectToDtd` handshake; the plugin now only starts/reuses the DTD process and passes its URI to Flutter, preventing duplicate DTD connections.
- Clear persisted debug-console entries when a new plugin runtime starts so logs from an earlier plugin load are not presented as current-session output.
- Reject dot-segment traversal in Termux LSP/PTY working directories and executable paths.
- Resolve SDK executable symlinks and accept only binaries whose canonical paths remain under Termux HOME or PREFIX, preventing project SDK metadata from redirecting executable checks outside the Termux runtime.

## 0.1.223
- Stop retaining locally handled workspace/applyEdit request IDs in the generic server-response tracker; cap outstanding server-request diagnostic bookkeeping at 256 entries when a peer fails to respond.

## 0.1.222
- Use fish-compatible quoting for Flutter Widget Preview and Dart Tooling Daemon startup commands sent through the interactive Termux PTY; avoid POSIX quote escapes that fish parses differently.

## 0.1.221
- Keep DSTerm request deadlines active until response bodies are fully consumed and cap control-plane response bodies at 16 MiB.
- Reject HTTP redirects on DSTerm requests so the long-lived loopback token cannot be forwarded to another origin.
- Serialize encrypted token writes to prevent a delayed set operation from undoing a later token clear.

## 0.1.220
- Keep pending Outline waiters independent from LRU cache eviction; eviction now removes only the cached snapshot and does not emit a clear event or resolve waiters.

## 0.1.219
- Index Outline waiters by document URI, so publishing or clearing one file only visits that file's waiters instead of scanning all pending waiters.

## 0.1.218
- Remove redundant state resets from the one-shot TestOutlineVisitor; each Outline traversal creates a fresh visitor, so these resets did no work.

## 0.1.217
- Reuse the Test Outline CodeLens result across the early test render and final combined render, avoiding a second full Outline traversal and duplicate lens construction per refresh.

## 0.1.216
- Remove the unused CodeLens client reference; it retained no state used by rendering or request scheduling.

## 0.1.215
- Reduce Inlay Hints decoration rebuild allocations by constructing CodeMirror ranges directly instead of creating a temporary one-element array for each hint.

## 0.1.214
- Semantic Tokens: concurrent editor views for the same Dart LSP client and document now share one in-flight full-token request; completed results are not cached, so subsequent document updates still fetch fresh semantic data.

## 0.1.213

- Coalesce concurrent Flutter icon metadata loads and SAF document-URI directory walks, preventing duplicate filesystem traversal and font/metadata loading during overlapping editor refreshes.
- Let test-file CodeLens apply Test Outline results independently of the main CodeLens request, so a missing or slow test Outline does not hold the request lock for up to ten seconds; cancel superseded Outline waiters.

## 0.1.212

- Reduce idle Widget Preview DTD lifecycle polling from 750 ms to 2 seconds while retaining automatic reconnection when Acode replaces the active Dart Analysis Server client.

## 0.1.211

- Coalesce Widget Preview PTY log DOM updates to one animation frame and skip log rendering while the collapsible output panel is closed; cancel pending renders on stop, failure, and disposal.
- Serialize Inlay Hint LSP requests per editor. Scroll/edit events arriving during a slow request now request one follow-up refresh instead of allowing overlapping requests to invalidate one another and compete for the Analysis Server.

## 0.1.210

- Make outstanding-request diagnostics event-driven: the five-second watchdog is scheduled only while Acode-to-Analysis-Server requests remain pending, eliminating periodic idle WebView wakeups for every LSP session.
- Preserve slow-request reporting and clear the pending diagnostic timer when the transport is disposed.

## 0.1.209

- Reduce Acode WebView work during normal Dart editing by removing per-response success logging from the hot LSP path; only failed or slow responses are reported.
- Remove cancelled LSP requests from transport diagnostics instead of letting abandoned requests inflate pending-request counts.
- Wait through DSTerm's full 30-second reconnect grace before treating repeated HTTP 409 responses as a stale LSP session and restarting Analysis Server.
- Lower the Dart completion result ceiling from 1000 to 200 to reduce large completion payloads on constrained Termux devices.
- Cache project analysis exclusions and special workspace marker scans for 60 seconds, invalidating metadata when relevant project files or workspace roots change.
- Keep Widget Preview startup logs collapsed by default so the preview gets more vertical space; make the iframe explicitly focusable and interactive inside the Acode sidebar.

## 0.1.208

- Wait up to ~2.5 minutes for Analysis Server initial analysis on large Termux workspaces instead of failing after three short request timeouts.
- Keep an already-ready preview iframe alive if the DSTerm PTY control socket cannot be restored; log WebSocket close code/reason and retry service recovery for ~30 seconds.
- Treat DSTerm `404 not_found` during terminal cleanup as an already-terminated PTY, avoiding noisy cleanup failures after natural exit or service restart.

## 0.1.207

- Retry the Flutter-required Analysis Server initial-analysis barrier when a slow Termux workspace causes a transient LSP request timeout; do not require users to restart Widget Preview manually.
- Reconnect the existing authenticated DSTerm PTY WebSocket after transient transport closure using a fresh PID-bound one-time ticket, preserving the running Flutter CLI instead of immediately tearing down the preview session.
- Strip PTY ANSI/OSC control sequences and support CR-only line endings before parsing Flutter machine events, so initialization/started notifications are not silently skipped.
- Capture Flutter's machine-protocol warning/error messages and key startup milestones in the plugin log, and include recent Flutter/Termux output when PTY recovery ultimately fails.

## 0.1.206

- Add per-stage Widget Preview DTD/LSP handshake diagnostics, including method names and elapsed times without logging document URIs or DTD credentials.
- Track outstanding Acode-to-Analysis-Server requests over the shared DSTerm LSP transport; report overdue methods, queue state, and response latency without logging request parameters or identifiers.
- Record when Flutter Web Server reaches its Debug Service connection wait so Widget Preview startup failures can be distinguished from earlier DTD handshake failures.

## 0.1.205

- Resolve the Analysis Server's bundled Dart SDK from `package_config.json` when available, but also search the active document's ancestor directories for `.fvm/flutter_sdk`, `.flutter`, and `vendor/flutter` when package configuration has not been generated.
- Validate both the selected Flutter executable and its bundled Dart executable through DSTerm before selecting the project SDK for Analysis Server.
- Preserve an active DTD session when its Analysis Server is still alive; report that an LSP restart is required before switching the connected Analysis Server to a different DTD SDK.

## 0.1.204

- Redact DTD WebSocket paths and authentication query parameters from Widget Preview diagnostics and handshake errors.

## 0.1.203

- Verify all three Flutter-required Analysis Server LSP methods before connecting Widget Preview to DTD, including the active document's `dart/textDocument/getFlutterWidgetPreviews` handler.
- Keep the active document URI current when reconnecting a replacement Analysis Server to the shared DTD.
- Serialize concurrent DTD startup requests so previews for different Flutter SDKs cannot accidentally share the first project's DTD process.
- Clarify that `dart/connectToDtd` confirms the DTD connection but DTD Lsp service registration completes asynchronously; Flutter CLI waits for the SDK's `Lsp/initialized` event.

## 0.1.202

- Start the managed Widget Preview DTD with the active Flutter project's bundled Dart executable when available, using DSTerm's PTY rather than the global Termux PATH Dart.
- Verify the project Dart executable through DSTerm before launching DTD; keep the selected executable with the shared DTD session and recreate the session when the active project SDK changes.

## 0.1.201

- Publish the active preview project only after its project-specific Flutter SDK discovery finishes, preventing startup with a fallback Flutter executable while SDK resolution is still pending.

- Match Dart-Code's LSP Running barrier using the documented `dart/workspace/analysis/complete` request before connecting Analysis Server to DTD.
- Preflight the exact Flutter Widget Preview LSP workspace method so unsupported or mismatched Analysis Server SDKs fail with an actionable error instead of timing out in Flutter CLI.
- Reconnect replacement Acode Dart LSP clients to the shared DTD while the preview DTD is active, using Acode's public active-client API.
- Resolve the Flutter SDK from the project's `.dart_tool/package_config.json`; launch both Analysis Server and Flutter Widget Preview with that project's bundled Dart/Flutter SDK when available.
- Verify the resolved Flutter Dart executable through DSTerm before starting the Analysis Server.

## 0.1.199

- Fix the ANSI CSI intermediate-byte range so the scrollable log renderer passes TypeScript parsing.

- Choose the newest initialized, connected Acode Dart LSP client when multiple matching client records are present; log the DTD request completion and number of matching clients for diagnosis.
- Remove a stale Widget Preview sidebar registration before adding the current instance to prevent duplicate entries after interrupted plugin reloads.
- Add a scrollable, selectable startup-output panel to the Widget Preview sidebar and strip ANSI/OSC terminal control sequences for readable diagnostics.

## 0.1.197

- Fix Flutter Widget Preview's DTD handshake by using Acode's actual LSP `client.request()` API instead of the VS Code-only `sendRequest()` API.
- Wait for the active Dart Analysis Server's `serverCapabilities` (the completed initialize response) before sending `dart/connectToDtd`, matching Dart-Code's lifecycle and preserving the existing Analysis Server process.
- Stop swallowing DTD request failures; report the actual Analysis Server response/error instead of misdiagnosing every failure as an uninitialized LSP.
- Retain the shared authenticated DTD PTY and pass its complete WebSocket URI to Flutter's official `--dtd-url` argument.

## 0.1.196

- Start and own a single Dart Tooling Daemon for Widget Preview through an authenticated DSTerm PTY.
- Connect Acode's existing Dart Analysis Server to DTD with `dart/connectToDtd`, then pass the same authenticated DTD WebSocket URI to Flutter's `--dtd-url`; do not launch a second Analysis Server or LSP client.
- Preserve complete loopback DTD WebSocket paths and auth query parameters; terminate the managed DTD PTY when the plugin unloads.

## 0.1.195

- Remove the optional Flutter Widget Preview command registration; the sidebar entry no longer depends on Acode's Commands API.
- Use the exact icon name accepted by Acode's SidebarApp implementation (`remove_red_eyevisibility`) and verify that the icon is present in the documented sidebar DOM.
- Keep the Termux sidebar independent from Widget Preview registration failures.

## 0.1.193

- Resolve the active Flutter package's Pub Workspace root before launching Widget Preview, matching Dart-Code's working-directory selection.
- Auto-start the preview lazily when the Widget Preview sidebar is selected and a Dart editor is active; keep explicit retry available after failures.
- Synchronize Acode theme colors with the preview iframe and send theme-change messages.
- Add optional, loopback-only DTD and DevTools endpoint settings and pass them to Flutter's official CLI.
- Preserve authenticated DSTerm PTY tickets, loopback URL validation, and child-process cleanup.

## 0.1.192

- Add an Acode Widget Preview sidebar and Flutter: Show Widget Preview command.
- Start Flutter's official `flutter widget-preview start --machine --web-server` process in Termux through DSTerm's authenticated PTY ticket flow.
- Parse Flutter's `widget_preview.started` machine event and embed the loopback preview server in an Acode iframe.
- Validate the preview URL as HTTP loopback and terminate the preview PTY when stopped or when the plugin unloads.
- Keep Flutter responsible for preview discovery, compilation, and rendering; no parallel renderer or LSP client is introduced.

## 0.1.191

- Complete Dart test navigation workflows: Go to Test/Implementation now creates a missing mapped test after explicit confirmation.
- Add Dart: Go to Tests command as a direct test-navigation entry point.
- Generate official-style Dart or Flutter test templates and select the TODO implementation placeholder after opening the new file.
- Create missing mapped parent directories safely through Acode's File System API.
- Find Test/Implementation now falls back to Acode's native File Browser when mapped filename search finds no result.

## 0.1.190

- Replace hard-coded test/implementation path conversion with a Dart-Code-style bidirectional test-file mapping resolver.
- Support custom mapping rules, one-to-many targets, ${"${dir}"} and ${"${name}"} captures, leading **/ patterns, reverse resolution, and rule-specificity precedence.
- Add an Acode setting for dart.testFileMappings JSON; changes apply immediately without restarting Dart LSP.
- Search matching candidate files within bounded package directories while excluding generated and VCS folders.

## 0.1.189

- Add Dart-Code-style Go to Test/Implementation File and Find Test/Implementation File commands for Dart and Flutter packages.
- Map the standard lib/ ↔ test/ and lib/ ↔ integration_test/ conventions, detect the nearest Pub package root, and navigate through Acode's existing SAF-aware Dart location handler.
- Bound recursive fallback search and exclude generated/build directories.

## 0.1.188

- Render Main/Test CodeLens actions as explicit Run buttons instead of a standalone triangle that can be mistaken for a folding control.
- Keep the Run button visually anchored immediately after indentation and before the declaration's first code character.

## 0.1.187

- Add Dart-Code-style Pub Upgrade Packages and Check Outdated Packages commands for both Dart and Flutter projects, selecting the SDK from the package's Flutter SDK dependency.
- Keep package commands in the nearest Pub project root and preserve pure Dart behavior when Flutter is installed globally.

## 0.1.186

- Fix CodeLens decoration placement metadata scope so inline Run widgets compile and retain their after-indentation anchor.

## 0.1.185

- Render Run CodeLens with a high-contrast text play glyph and anchor it after the final indentation character, avoiding SVG paint and inline token-boundary issues in Acode's CodeMirror editor.
- Replace the Flutter-only package command with the Dart-Code-style `Pub: Get Packages`: detect Flutter SDK dependencies from the nearest `pubspec.yaml`, use `flutter pub get` only for Flutter projects, and use `dart pub get` for pure Dart packages.

## 0.1.184

- Restore the complete CodeLens renderer after correcting the Git blob reference used for the previous commit; retain the new inline icon placement and styling.

## 0.1.183

- Render Run CodeLens actions as compact accessible play icons after the full indentation prefix, with a one-character gap before code; no block rows or line-height changes.
- Port Flutter Pub Get and Flutter Doctor command-palette actions, executing in the active project's Termux context and cleaning up registrations on unload.

## 0.1.182

- Run run-test-file launch templates as whole-file tests instead of attempting to launch test files as applications.
- Keep run-test templates filtered to their selected test/group, while run-test-file templates run the complete test file.

## 0.1.181

- Remove an obsolete fragment left by the initial launch-command insertion; restore valid TypeScript syntax.

## 0.1.180

- Correct glob matching for launch.json CodeLens path filters, including **/ patterns.
- Preserve custom test launch CodeLens when Main and Test Outline updates race to apply decorations.

## 0.1.179

- Port practical Dart-Code launch.json CodeLens templates for run-file, run-test-file, and run-test.
- Hide the default Run action when a matching custom Run template is present.
- Support JSONC comments, trailing commas, path filters, and short-lived launch.json caching to reduce repeated SAF I/O.
- Execute supported run templates in Termux with cwd, environment variables, Dart VM arguments, tool arguments, script arguments, and Flutter profile/release mode.
- Do not advertise Debug actions until Acode has a usable Dart Debug Adapter integration.

## 0.1.178

- Replace block CodeLens widgets with compact inline controls that do not add editor rows or shift vertical layout.
- Group multiple CodeLens actions on the same declaration line into one widget to reduce decoration and DOM overhead.

## 0.1.177

- Apply Test Outline-backed CodeLens as soon as its independent waiter resolves, without waiting for the Main Outline waiter.

## 0.1.176

- Reuse the package configuration already read during project inspection instead of repeating SAF reads during SDK discovery.
- Validate independent project-local SDK candidates concurrently.
- Read project analysis options in bounded batches and inspect workspace roots concurrently to reduce file-switch latency.

## 0.1.175

- Render server-provided CodeLens immediately without waiting for Dart Outline; merge Outline-backed lenses when the Outline arrives.
- Avoid duplicate CodeLens refreshes when the active request already waits for an Outline publication.
- Resolve server CodeLens items in bounded batches to avoid unbounded parallel LSP requests.

## 0.1.174

- Make Main and Test Outline waits independently cancellable and event-driven through DartOutlineTracker.
- Keep waiters alive when an Outline is invalidated; resolve only on fresh publication, explicit clear, cancellation, or timeout.

## 0.1.173

- Render Dart CodeLens block widgets above their declaration line instead of after it; keep the corrected declaration-line association.

## 0.1.172

- Correct the Outline waiter's generic typing after the initial 0.1.171 CI typecheck caught a compile-time error.

## 0.1.171

- Correct CodeLens block-widget side association so each lens belongs to its declaration line, not the preceding line.
- Clear stale block decorations on document edits instead of mapping them across line changes.
- Replace the Outline cache with an event-driven, independently cancellable waiter tracker and explicit per-URI invalidation/clear notifications.

## 0.1.170

- Separate Dart-specific Outline discovery, test-name parsing, and test visitor logic from the generic Acode CodeMirror CodeLens renderer.
- Keep Outline lifecycle tracking in its own bounded tracker module, with document-edit invalidation preventing stale same-length Outline reuse.
- Fix the xterm clearing type against Acode's runtime-provided terminal instance.

## 0.1.169

- Refactor Dart Outline caching into a dedicated tracker and invalidate cached Outlines synchronously on document edits, preventing stale equal-length Outlines from producing missing or misplaced Run lenses.
- Match Dart-Code's OutlineVisitor behavior for UNKNOWN nodes by traversing their children; restrict Main Run discovery to a top-level FUNCTION named `main`.
- Retry CodeLens activation while Acode is still attaching the active document instead of silently abandoning the initial request.
- Clear Acode's local-terminal placeholder through the exact xterm instance returned by `createLocal()`, including its scrollback, before attaching DSTerm output.

## 0.1.168

- Replace POSIX shell argument quoting with fish-native single-quote escaping for file paths and test-name filters, preventing apostrophes and backslashes from corrupting Run commands.

## 0.1.167

- Clear Acode's built-in `createLocal()` placeholder banner before attaching the DSTerm PTY stream, so the terminal displays the actual Termux shell rather than the local-output welcome text.

## 0.1.166

- Anchor block CodeLens widgets at the beginning of the declaration line after validating the original LSP position, matching VS Code's line-level CodeLens placement and avoiding mid-line block insertion.

## 0.1.165

- Wait for main and test Outlines concurrently, matching Dart-Code's independent providers without doubling the maximum Outline wait time on test files.

## 0.1.164

- Separate main and test Outline readiness to match Dart-Code's providers: main Run waits for any Outline, while test Run waits for an Outline matching the current document length.
- Render main CodeLens immediately while waiting for a fresh test Outline, preventing test-file startup latency from hiding the main entry point.

## 0.1.163

- Match Dart-Code's default test-file eligibility rules: only `_test.dart` files under `test`, `integration_test`, or `test_driver` receive test CodeLens.
- Make Outline visitor traversal explicit for the node kinds supported by Dart-Code; unknown node kinds are not recursively interpreted.

## 0.1.162

- Port Dart-Code's Outline visitor semantics for main/test CodeLens, including compilation-unit discovery, nested function scope restoration, test-group name stacks, and declaration code ranges.
- Match Dart-Code's FileTracker behavior by waiting for a document-length-matched Outline (50ms polling, up to 5 seconds) before rendering.
- Forward xterm's Primary Device Attribute reply while auto-run waits for the shell prompt, avoiding fish's 10-second startup timeout.

## 0.1.161

- Correct the test-name regex escaping used by Outline-backed test CodeLens filters.
- Match Dart-Code's top-level-main scope handling when traversing nested functions in test Outlines.

## 0.1.160

- Align Outline-backed Run CodeLens discovery with Dart-Code: recognize Flutter testWidgets, nested groups, dynamic test names, and only top-level main declarations.
- Preserve Outline snapshots across edits, map existing CodeLens decorations, and refresh from server Outline notifications instead of deleting the cache on every keystroke.
- Submit auto-run commands only after DSTerm reports the first shell prompt ready, preventing command echo from mixing with login and welcome output.

## 0.1.159

- Correct the escaped-string matcher used for Dart test and group Outline names so ordinary descriptions are recognized consistently.

## 0.1.158

- Generate test CodeLens names from the Dart Analysis Server's documented Outline element-name format and safely support escaped string literals.
- Use fish-compatible command syntax for Run CodeLens actions so commands do not remain as failed interactive input.
- Invalidate stale Outline snapshots on document edits, remove the overly strict whole-document range check, and avoid redundant LSP synchronization during CodeLens refreshes.

## 0.1.157

- Make Outline-backed main CodeLens discovery recursive and fall back to the Outline range when an executable code range is unavailable.
- Show immediate feedback when a Run CodeLens is tapped and surface execution errors in Acode instead of leaving failed actions silent.
- Explicitly preserve pointer interaction for CodeLens controls in Acode's DOM-backed block widgets.

## 0.1.156

- Route the main CodeLens in `*_test.dart` files to the package test runner instead of trying to launch the test file as an application.
- Bound the Outline cache to 200 documents to prevent unbounded growth in long editing sessions.

## 0.1.155

- Fix TypeScript narrowing for Outline-backed CodeLens command arguments.

## 0.1.154

- Route Outline-backed Run CodeLens through the existing DSTerm PTY bridge, ensuring commands execute in the actual Termux environment rather than Acode's unrelated terminal backend.
- Queue the initial shell command until the authenticated DSTerm WebSocket is ready; retain the existing terminal lifecycle, theme, resize, and cleanup behavior.
- Correct Outline test-name extraction to support the Dart Analysis Server's normal unquoted range representation while skipping dynamic/interpolated names.

## 0.1.153

- Add Dart-Code-style Outline-backed CodeLens for top-level `main()` and statically named Dart tests/groups, driven by `dart/textDocument/publishOutline` notifications.
- Run actions open Acode's supported Terminal API and execute `dart run`, `flutter run`, `dart test`, or `flutter test` from the nearest package root with shell-quoted file and test arguments.
- Keep Run actions separate from Debug: Acode's current plugin integration has no Dart debug adapter, so no misleading Debug CodeLens is shown.
- Reject stale outlines by checking their document end offset, refresh lenses when Outline notifications arrive, and clear the cache when the Dart LSP server is unregistered.

## 0.1.152

- Add standard LSP CodeLens support to the Acode CodeMirror editor: request and resolve lenses, render clickable links above their source lines, and execute server commands through workspace/executeCommand.
- Synchronize the document before requests, discard stale results after edits or file switches, and clean up decorations and pending work with the editor lifecycle.
- Keep CodeLens generation server-owned; do not emulate Dart-Code's outline-backed Run/Debug lenses when the Dart Analysis Server does not advertise a CodeLens provider.

## 0.1.151

- Add Dart-Code-compatible navigation commands for Go to Super, Go to Imports, Go to Augmented, and Go to Augmentation using Dart Analysis Server's documented custom LSP requests.
- Synchronize the active document before each position-sensitive request, reuse the existing Termux URI navigation path, and let users choose among multiple Import targets.

## 0.1.150

- Align Dart Analysis Server client capabilities with current Dart-Code by advertising experimental closing-label support while retaining the legacy initialization option.
- Match Dart-Code's default local workspace completion limit with `maxCompletionItems: 1000`.

## 0.1.149

- Fix cross-file Dart Rename opening of unopened documents by preserving percent-encoded Termux SAF URI components across Acode's whole-URI decode in `workspace.displayFile()`.
- Keep navigation URI handling unchanged and preserve canonical LSP URIs for documents already tracked by Acode.

## 0.1.148

- Tighten WorkspaceEdit URI mapper types for the cross-file Rename and Code Action fix.

## 0.1.147

- Fix cross-file Dart Rename and Code Actions by mapping only unopened WorkspaceEdit documents to Acode SAF URIs while preserving canonical LSP URIs for open documents. This follows Acode's native workspace lookup and file-opening flow.

## 0.1.146

- Fix Dart Rename and Code Action edits by preserving canonical LSP document URIs in WorkspaceEdit responses. SAF URIs remain limited to Acode file-opening/navigation paths; they must not replace LSP workspace document identity keys.

## 0.1.145

- Resolve Dart Analysis Server file locations through the active Acode-granted Termux SAF workspace using Acode's public `Url.join()` API.
- Convert server file paths to workspace-relative paths only after validating that they are inside the granted workspace root; do not construct provider authorities or document IDs.
- Return Acode-resolvable SAF document URIs for definition, declaration, implementation, type-definition, references, rename, code-action and workspace-symbol results.
- Use the same Acode URI resolution for Dart navigation commands and server-initiated WorkspaceEdit, preserving the existing workspace document identity for LSP synchronization.
- Leave files outside the granted workspace unresolved instead of guessing a URI or bypassing Acode permissions.
- Align package, plugin manifest and lockfile root versions.

## 0.1.144

- Fix the root cause of unchanged cross-file navigation and rename: never convert Dart file:// locations to com.termux.documents content:// URIs. Acode's LSP workspace uses canonical file:// URIs and its core URI normalizer does not recognize the Termux DocumentsProvider scheme.
- Keep definition, type-definition, declaration, implementation, references, rename, code-action and workspace-symbol results in the canonical Termux file URI namespace.
- Open closed target documents through Acode's existing workspace displayFile path using the same canonical file:// URI used by the LSP client.
- Remove redundant didOpen/didClose URI tracking from the transport.
- Bump plugin, package, and lockfile versions together.

## 0.1.143

- Preserve file:// URIs for documents already open in Acode so navigation, references, and WorkspaceEdit continue to use Acode's live workspace identity and WorkspaceMapping.
- Translate only closed Termux files to the selected SAF tree URI, allowing Acode to open them through its existing permission grant.
- Reuse existing editor views for navigation and workspace edits instead of reopening already-open files.
- Track didOpen/didClose document URIs in the transport and pass the live set to the response URI adapter.
- Bump plugin, package, and lockfile versions together.

## 0.1.142

- Restore the complete npm lockfile (lockfileVersion 3) after correcting an accidental plugin-manifest copy; align package.json, plugin.json, and both lockfile version fields.
- Bump plugin, package, and lockfile versions together.

## 0.1.141

- Fix the static Acode dart/openUri notification handler to resolve the matching SAF tree grant from the active Termux workspace instead of referencing a per-session variable outside its scope.
- Bound the cached Termux SAF root mappings to 64 workspace roots.
- Bump plugin, package, and lockfile versions together.

{
  "name": "acode-termux-runtime",
  "version": "0.1.140",
  "lockfileVersion": 3,
  "requires": true,
  "packages": {
    "": {
      "name": "acode-termux-runtime",
      "version": "0.1.140",
      "license": "MIT",
      "dependencies": {
        "acode-plugin-types": "^1.12.9",
        "html-tag-js": "^2.4.15",
        "yaml": "^2.9.1"
      },
      "devDependencies": {
        "esbuild": "^0.27.2",
        "jszip": "^3.10.1",
        "typescript": "^5.9.3"
      }
    },
    "node_modules/@codemirror/autocomplete": {
      "version": "6.20.3",
      "resolved": "https://registry.npmjs.org/@codemirror/autocomplete/-/autocomplete-6.20.3.tgz",
      "integrity": "sha512-tlosUqb+3BbxCxZdu4tKeRghPFC+QM7q4X5YhKV2eCmPG+1r2F3f4AaSz5sCrFqUtX4Jh20VFTKecl16MgiV9g==",
      "license": "MIT",
      "dependencies": {
        "@codemirror/language": "^6.0.0",
        "@codemirror/state": "^6.0.0",
        "@codemirror/view": "^6.17.0",
        "@lezer/common": "^1.0.0"
      }
    },
    "node_modules/@codemirror/commands": {
      "version": "6.11.0",
      "resolved": "https://registry.npmjs.org/@codemirror/commands/-/commands-6.11.0.tgz",
      "integrity": "sha512-/K4Rl5BN0OtTiPWmJCdqODu38XnDMsDxKY5rgrPnCkutPTJf2wVbkoixLfealF5Kwse/s8P8M5jAiURiwSwnFA==",
      "license": "MIT",
      "dependencies": {
        "@codemirror/language": "^6.0.0",
        "@codemirror/state": "^6.7.0",
        "@codemirror/view": "^6.27.0",
        "@lezer/common": "^1.1.0"
      }
    },
    "node_modules/@codemirror/language": {
      "version": "6.12.4",
      "resolved": "https://registry.npmjs.org/@codemirror/language/-/language-6.12.4.tgz",
      "integrity": "sha512-1q4PaT+o6PbgpkJt4Q8Fv5XJxTy4FUZ4MWETtyiDw3J0Pyr9E2vqcKL+k9wcvjNTIsauxvE7OfmWj3FRPHQ76A==",
      "license": "MIT",
      "dependencies": {
        "@codemirror/state": "^6.0.0",
        "@codemirror/view": "^6.23.0",
        "@lezer/common": "^1.5.0",
        "@lezer/highlight": "^1.0.0",
        "@lezer/lr": "^1.0.0",
        "style-mod": "^4.0.0"
      }
    },
    "node_modules/@codemirror/lint": {
      "version": "6.9.7",
      "resolved": "https://registry.npmjs.org/@codemirror/lint/-/lint-6.9.7.tgz",
      "integrity": "sha512-28/+iWLYxKxsvGYhSYL7zaCZqLz5+FFFDq9tVsvGv9kv8RY4fFAchJ5WX9M3YrrRlTIsECjsXPqeNgnSmNP2dg==",
      "license": "MIT",
      "dependencies": {
        "@codemirror/state": "^6.0.0",
        "@codemirror/view": "^6.42.0",
        "crelt": "^1.0.5"
      }
    },
    "node_modules/@codemirror/search": {
      "version": "6.7.1",
      "resolved": "https://registry.npmjs.org/@codemirror/search/-/search-6.7.1.tgz",
      "integrity": "sha512-uMe5UO6PamJtSHrXhhHOzSX3ReWtiJrva6GnPMwSOrZtiExb5X5eExhr2OUZQVvdxPsKpY3Ro2mFbQadpPWmHA==",
      "license": "MIT",
      "dependencies": {
        "@codemirror/state": "^6.0.0",
        "@codemirror/view": "^6.37.0",
        "crelt": "^1.0.5"
      }
    },
    "node_modules/@codemirror/state": {
      "version": "6.7.1",
      "resolved": "https://registry.npmjs.org/@codemirror/state/-/state-6.7.1.tgz",
      "integrity": "sha512-9QzNDgE4EYDnAHfrTlR2lwiPciiOymLtwKK+8yHQzCc7GXhAP9xdEbEJFy2IWB1j9UGUl9BsgMmTo/ImA02T7A==",
      "license": "MIT",
      "dependencies": {
        "@marijn/find-cluster-break": "^1.0.0"
      }
    },
    "node_modules/@codemirror/view": {
      "version": "6.43.9",
      "resolved": "https://registry.npmjs.org/@codemirror/view/-/view-6.43.9.tgz",
      "integrity": "sha512-sTuUzTpPMFebRhg6dawChoKKgndIwfjmJgKVxBefPElcU2NwQ6AFroupk0SFqEerQyZOGRfDNnSN8Dw/lMAsXw==",
      "license": "MIT",
      "dependencies": {
        "@codemirror/state": "^6.7.0",
        "crelt": "^1.0.6",
        "style-mod": "^4.1.0",
        "w3c-keyname": "^2.2.4"
      }
    },
    "node_modules/@esbuild/aix-ppc64": {
      "version": "0.27.2",
      "resolved": "https://registry.npmjs.org/@esbuild/aix-ppc64/-/aix-ppc64-0.27.2.tgz",
      "integrity": "sha512-GZMB+a0mOMZs4MpDbj8RJp4cw+w1WV5NYD6xzgvzUJ5Ek2jerwfO2eADyI6ExDSUED+1X8aMbegahsJi+8mgpw==",
      "cpu": [
        "ppc64"
      ],
      "dev": true,
      "license": "MIT",
      "optional": true,
      "os": [
        "aix"
      ],
      "engines": {
        "node": ">=18"
      }
    },
    "node_modules/@esbuild/android-arm": {
      "version": "0.27.2",
      "resolved": "https://registry.npmjs.org/@esbuild/android-arm/-/android-arm-0.27.2.tgz",
      "integrity": "sha512-DVNI8jlPa7Ujbr1yjU2PfUSRtAUZPG9I1RwW4F4xFB1Imiu2on0ADiI/c3td+KmDtVKNbi+nffGDQMfcIMkwIA==",
      "cpu": [
        "arm"
      ],
      "dev": true,
      "license": "MIT",
      "optional": true,
      "os": [
        "android"
      ],
      "engines": {
        "node": ">=18"
      }
    },
    "node_modules/@esbuild/android-arm64": {
      "version": "0.27.2",
      "resolved": "https://registry.npmjs.org/@esbuild/android-arm64/-/android-arm64-0.27.2.tgz",
      "integrity": "sha512-pvz8ZZ7ot/RBphf8fv60ljmaoydPU12VuXHImtAs0XhLLw+EXBi2BLe3OYSBslR4rryHvweW5gmkKFwTiFy6KA==",
      "cpu": [
        "arm64"
      ],
      "dev": true,
      "license": "MIT",
      "optional": true,
      "os": [
        "android"
      ],
      "engines": {
        "node": ">=18"
      }
    },
    "node_modules/@esbuild/android-x64": {
      "version": "0.27.2",
      "resolved": "https://registry.npmjs.org/@esbuild/android-x64/-/android-x64-0.27.2.tgz",
      "integrity": "sha512-z8Ank4Byh4TJJOh4wpz8g2vDy75zFL0TlZlkUkEwYXuPSgX8yzep596n6mT7905kA9uHZsf/o2OJZubl2l3M7A==",
      "cpu": [
        "x64"
      ],
      "dev": true,
      "license": "MIT",
      "optional": true,
      "os": [
        "android"
      ],
      "engines": {
        "node": ">=18"
      }
    },
    "node_modules/@esbuild/darwin-arm64": {
      "version": "0.27.2",
      "resolved": "https://registry.npmjs.org/@esbuild/darwin-arm64/-/darwin-arm64-0.27.2.tgz",
      "integrity": "sha512-davCD2Zc80nzDVRwXTcQP/28fiJbcOwvdolL0sOiOsbwBa72kegmVU0Wrh1MYrbuCL98Omp5dVhQFWRKR2ZAlg==",
      "cpu": [
        "arm64"
      ],
      "dev": true,
      "license": "MIT",
      "optional": true,
      "os": [
        "darwin"
      ],
      "engines": {
        "node": ">=18"
      }
    },
    "node_modules/@esbuild/darwin-x64": {
      "version": "0.27.2",
      "resolved": "https://registry.npmjs.org/@esbuild/darwin-x64/-/darwin-x64-0.27.2.tgz",
      "integrity": "sha512-ZxtijOmlQCBWGwbVmwOF/UCzuGIbUkqB1faQRf5akQmxRJ1ujusWsb3CVfk/9iZKr2L5SMU5wPBi1UWbvL+VQA==",
      "cpu": [
        "x64"
      ],
      "dev": true,
      "license": "MIT",
      "optional": true,
      "os": [
        "darwin"
      ],
      "engines": {
        "node": ">=18"
      }
    },
    "node_modules/@esbuild/freebsd-arm64": {
      "version": "0.27.2",
      "resolved": "https://registry.npmjs.org/@esbuild/freebsd-arm64/-/freebsd-arm64-0.27.2.tgz",
      "integrity": "sha512-lS/9CN+rgqQ9czogxlMcBMGd+l8Q3Nj1MFQwBZJyoEKI50XGxwuzznYdwcav6lpOGv5BqaZXqvBSiB/kJ5op+g==",
      "cpu": [
        "arm64"
      ],
      "dev": true,
      "license": "MIT",
      "optional": true,
      "os": [
        "freebsd"
      ],
      "engines": {
        "node": ">=18"
      }
    },
    "node_modules/@esbuild/freebsd-x64": {
      "version": "0.27.2",
      "resolved": "https://registry.npmjs.org/@esbuild/freebsd-x64/-/freebsd-x64-0.27.2.tgz",
      "integrity": "sha512-tAfqtNYb4YgPnJlEFu4c212HYjQWSO/w/h/lQaBK7RbwGIkBOuNKQI9tqWzx7Wtp7bTPaGC6MJvWI608P3wXYA==",
      "cpu": [
        "x64"
      ],
      "dev": true,
      "license": "MIT",
      "optional": true,
      "os": [
        "freebsd"
      ],
      "engines": {
        "node": ">=18"
      }
    },
    "node_modules/@esbuild/linux-arm": {
      "version": "0.27.2",
      "resolved": "https://registry.npmjs.org/@esbuild/linux-arm/-/linux-arm-0.27.2.tgz",
      "integrity": "sha512-vWfq4GaIMP9AIe4yj1ZUW18RDhx6EPQKjwe7n8BbIecFtCQG4CfHGaHuh7fdfq+y3LIA2vGS/o9ZBGVxIDi9hw==",
      "cpu": [
        "arm"
      ],
      "dev": true,
      "license": "MIT",
      "optional": true,
      "os": [
        "linux"
      ],
      "engines": {
        "node": ">=18"
      }
    },
    "node_modules/@esbuild/linux-arm64": {
      "version": "0.27.2",
      "resolved": "https://registry.npmjs.org/@esbuild/linux-arm64/-/linux-arm64-0.27.2.tgz",
      "integrity": "sha512-hYxN8pr66NsCCiRFkHUAsxylNOcAQaxSSkHMMjcpx0si13t1LHFphxJZUiGwojB1a/Hd5OiPIqDdXONia6bhTw==",
      "cpu": [
        "arm64"
      ],
      "dev": true,
      "license": "MIT",
      "optional": true,
      "os": [
        "linux"
      ],
      "engines": {
        "node": ">=18"
      }
    },
    "node_modules/@esbuild/linux-ia32": {
      "version": "0.27.2",
      "resolved": "https://registry.npmjs.org/@esbuild/linux-ia32/-/linux-ia32-0.27.2.tgz",
      "integrity": "sha512-MJt5BRRSScPDwG2hLelYhAAKh9imjHK5+NE/tvnRLbIqUWa+0E9N4WNMjmp/kXXPHZGqPLxggwVhz7QP8CTR8w==",
      "cpu": [
        "ia32"
      ],
      "dev": true,
      "license": "MIT",
      "optional": true,
      "os": [
        "linux"
      ],
      "engines": {
        "node": ">=18"
      }
    },
    "node_modules/@esbuild/linux-loong64": {
      "version": "0.27.2",
      "resolved": "https://registry.npmjs.org/@esbuild/linux-loong64/-/linux-loong64-0.27.2.tgz",
      "integrity": "sha512-lugyF1atnAT463aO6KPshVCJK5NgRnU4yb3FUumyVz+cGvZbontBgzeGFO1nF+dPueHD367a2ZXe1NtUkAjOtg==",
      "cpu": [
        "loong64"
      ],
      "dev": true,
      "license": "MIT",
      "optional": true,
      "os": [
        "linux"
      ],
      "engines": {
        "node": ">=18"
      }
    },
    "node_modules/@esbuild/linux-mips64el": {
      "version": "0.27.2",
      "resolved": "https://registry.npmjs.org/@esbuild/linux-mips64el/-/linux-mips64el-0.27.2.tgz",
      "integrity": "sha512-nlP2I6ArEBewvJ2gjrrkESEZkB5mIoaTswuqNFRv/WYd+ATtUpe9Y09RnJvgvdag7he0OWgEZWhviS1OTOKixw==",
      "cpu": [
        "mips64el"
      ],
      "dev": true,
      "license": "MIT",
      "optional": true,
      "os": [
        "linux"
      ],
      "engines": {
        "node": ">=18"
      }
    },
    "node_modules/@esbuild/linux-ppc64": {
      "version": "0.27.2",
      "resolved": "https://registry.npmjs.org/@esbuild/linux-ppc64/-/linux-ppc64-0.27.2.tgz",
      "integrity": "sha512-C92gnpey7tUQONqg1n6dKVbx3vphKtTHJaNG2Ok9lGwbZil6DrfyecMsp9CrmXGQJmZ7iiVXvvZH6Ml5hL6XdQ==",
      "cpu": [
        "ppc64"
      ],
      "dev": true,
      "license": "MIT",
      "optional": true,
      "os": [
        "linux"
      ],
      "engines": {
        "node": ">=18"
      }
    },
    "node_modules/@esbuild/linux-riscv64": {
      "version": "0.27.2",
      "resolved": "https://registry.npmjs.org/@esbuild/linux-riscv64/-/linux-riscv64-0.27.2.tgz",
      "integrity": "sha512-B5BOmojNtUyN8AXlK0QJyvjEZkWwy/FKvakkTDCziX95AowLZKR6aCDhG7LeF7uMCXEJqwa8Bejz5LTPYm8AvA==",
      "cpu": [
        "riscv64"
      ],
      "dev": true,
      "license": "MIT",
      "optional": true,
      "os": [
        "linux"
      ],
      "engines": {
        "node": ">=18"
      }
    },
    "node_modules/@esbuild/linux-s390x": {
      "version": "0.27.2",
      "resolved": "https://registry.npmjs.org/@esbuild/linux-s390x/-/linux-s390x-0.27.2.tgz",
      "integrity": "sha512-p4bm9+wsPwup5Z8f4EpfN63qNagQ47Ua2znaqGH6bqLlmJ4bx97Y9JdqxgGZ6Y8xVTixUnEkoKSHcpRlDnNr5w==",
      "cpu": [
        "s390x"
      ],
      "dev": true,
      "license": "MIT",
      "optional": true,
      "os": [
        "linux"
      ],
      "engines": {
        "node": ">=18"
      }
    },
    "node_modules/@esbuild/linux-x64": {
      "version": "0.27.2",
      "resolved": "https://registry.npmjs.org/@esbuild/linux-x64/-/linux-x64-0.27.2.tgz",
      "integrity": "sha512-uwp2Tip5aPmH+NRUwTcfLb+W32WXjpFejTIOWZFw/v7/KnpCDKG66u4DLcurQpiYTiYwQ9B7KOeMJvLCu/OvbA==",
      "cpu": [
        "x64"
      ],
      "dev": true,
      "license": "MIT",
      "optional": true,
      "os": [
        "linux"
      ],
      "engines": {
        "node": ">=18"
      }
    },
    "node_modules/@esbuild/netbsd-arm64": {
      "version": "0.27.2",
      "resolved": "https://registry.npmjs.org/@esbuild/netbsd-arm64/-/netbsd-arm64-0.27.2.tgz",
      "integrity": "sha512-Kj6DiBlwXrPsCRDeRvGAUb/LNrBASrfqAIok+xB0LxK8CHqxZ037viF13ugfsIpePH93mX7xfJp97cyDuTZ3cw==",
      "cpu": [
        "arm64"
      ],
      "dev": true,
      "license": "MIT",
      "optional": true,
      "os": [
        "netbsd"
      ],
      "engines": {
        "node": ">=18"
      }
    },
    "node_modules/@esbuild/netbsd-x64": {
      "version": "0.27.2",
      "resolved": "https://registry.npmjs.org/@esbuild/netbsd-x64/-/netbsd-x64-0.27.2.tgz",
      "integrity": "sha512-HwGDZ0VLVBY3Y+Nw0JexZy9o/nUAWq9MlV7cahpaXKW6TOzfVno3y3/M8Ga8u8Yr7GldLOov27xiCnqRZf0tCA==",
      "cpu": [
        "x64"
      ],
      "dev": true,
      "license": "MIT",
      "optional": true,
      "os": [
        "netbsd"
      ],
      "engines": {
        "node": ">=18"
      }
    },
    "node_modules/@esbuild/openbsd-arm64": {
      "version": "0.27.2",
      "resolved": "https://registry.npmjs.org/@esbuild/openbsd-arm64/-/openbsd-arm64-0.27.2.tgz",
      "integrity": "sha512-DNIHH2BPQ5551A7oSHD0CKbwIA/Ox7+78/AWkbS5QoRzaqlev2uFayfSxq68EkonB+IKjiuxBFoV8ESJy8bOHA==",
      "cpu": [
        "arm64"
      ],
      "dev": true,
      "license": "MIT",
      "optional": true,
      "os": [
        "openbsd"
      ],
      "engines": {
        "node": ">=18"
      }
    },
    "node_modules/@esbuild/openbsd-x64": {
      "version": "0.27.2",
      "resolved": "https://registry.npmjs.org/@esbuild/openbsd-x64/-/openbsd-x64-0.27.2.tgz",
      "integrity": "sha512-/it7w9Nb7+0KFIzjalNJVR5bOzA9Vay+yIPLVHfIQYG/j+j9VTH84aNB8ExGKPU4AzfaEvN9/V4HV+F+vo8OEg==",
      "cpu": [
        "x64"
      ],
      "dev": true,
      "license": "MIT",
      "optional": true,
      "os": [
        "openbsd"
      ],
      "engines": {
        "node": ">=18"
      }
    },
    "node_modules/@esbuild/openharmony-arm64": {
      "version": "0.27.2",
      "resolved": "https://registry.npmjs.org/@esbuild/openharmony-arm64/-/openharmony-arm64-0.27.2.tgz",
      "integrity": "sha512-LRBbCmiU51IXfeXk59csuX/aSaToeG7w48nMwA6049Y4J4+VbWALAuXcs+qcD04rHDuSCSRKdmY63sruDS5qag==",
      "cpu": [
        "arm64"
      ],
      "dev": true,
      "license": "MIT",
      "optional": true,
      "os": [
        "openharmony"
      ],
      "engines": {
        "node": ">=18"
      }
    },
    "node_modules/@esbuild/sunos-x64": {
      "version": "0.27.2",
      "resolved": "https://registry.npmjs.org/@esbuild/sunos-x64/-/sunos-x64-0.27.2.tgz",
      "integrity": "sha512-kMtx1yqJHTmqaqHPAzKCAkDaKsffmXkPHThSfRwZGyuqyIeBvf08KSsYXl+abf5HDAPMJIPnbBfXvP2ZC2TfHg==",
      "cpu": [
        "x64"
      ],
      "dev": true,
      "license": "MIT",
      "optional": true,
      "os": [
        "sunos"
      ],
      "engines": {
        "node": ">=18"
      }
    },
    "node_modules/@esbuild/win32-arm64": {
      "version": "0.27.2",
      "resolved": "https://registry.npmjs.org/@esbuild/win32-arm64/-/win32-arm64-0.27.2.tgz",
      "integrity": "sha512-Yaf78O/B3Kkh+nKABUF++bvJv5Ijoy9AN1ww904rOXZFLWVc5OLOfL56W+C8F9xn5JQZa3UX6m+IktJnIb1Jjg==",
      "cpu": [
        "arm64"
      ],
      "dev": true,
      "license": "MIT",
      "optional": true,
      "os": [
        "win32"
      ],
      "engines": {
        "node": ">=18"
      }
    },
    "node_modules/@esbuild/win32-ia32": {
      "version": "0.27.2",
      "resolved": "https://registry.npmjs.org/@esbuild/win32-ia32/-/win32-ia32-0.27.2.tgz",
      "integrity": "sha512-Iuws0kxo4yusk7sw70Xa2E2imZU5HoixzxfGCdxwBdhiDgt9vX9VUCBhqcwY7/uh//78A1hMkkROMJq9l27oLQ==",
      "cpu": [
        "ia32"
      ],
      "dev": true,
      "license": "MIT",
      "optional": true,
      "os": [
        "win32"
      ],
      "engines": {
        "node": ">=18"
      }
    },
    "node_modules/@esbuild/win32-x64": {
      "version": "0.27.2",
      "resolved": "https://registry.npmjs.org/@esbuild/win32-x64/-/win32-x64-0.27.2.tgz",
      "integrity": "sha512-sRdU18mcKf7F+YgheI/zGf5alZatMUTKj/jNS6l744f9u3WFu4v7twcUI9vu4mknF4Y9aDlblIie0IM+5xxaqQ==",
      "cpu": [
        "x64"
      ],
      "dev": true,
      "license": "MIT",
      "optional": true,
      "os": [
        "win32"
      ],
      "engines": {
        "node": ">=18"
      }
    },
    "node_modules/@lezer/common": {
      "version": "1.5.2",
      "resolved": "https://registry.npmjs.org/@lezer/common/-/common-1.5.2.tgz",
      "integrity": "sha512-sxQE460fPZyU3sdc8lafxiPwJHBzZRy/udNFynGQky1SePYBdhkBl1kOagA9uT3pxR8K09bOrmTUqA9wb/PjSQ==",
      "license": "MIT"
    },
    "node_modules/@lezer/highlight": {
      "version": "1.2.3",
      "resolved": "https://registry.npmjs.org/@lezer/highlight/-/highlight-1.2.3.tgz",
      "integrity": "sha512-qXdH7UqTvGfdVBINrgKhDsVTJTxactNNxLk7+UMwZhU13lMHaOBlJe9Vqp907ya56Y3+ed2tlqzys7jDkTmW0g==",
      "license": "MIT",
      "dependencies": {
        "@lezer/common": "^1.3.0"
      }
    },
    "node_modules/@lezer/lr": {
      "version": "1.4.10",
      "resolved": "https://registry.npmjs.org/@lezer/lr/-/lr-1.4.10.tgz",
      "integrity": "sha512-rnCpTIBafOx4mRp43xOxDJbFipJm/c0cia/V5TiGlhmMa+wsSdoGmUN3w5Bqrks/09Q/D4tNAmWaT8p6NRi77A==",
      "license": "MIT",
      "dependencies": {
        "@lezer/common": "^1.0.0"
      }
    },
    "node_modules/@marijn/find-cluster-break": {
      "version": "1.0.3",
      "resolved": "https://registry.npmjs.org/@marijn/find-cluster-break/-/find-cluster-break-1.0.3.tgz",
      "integrity": "sha512-FY+MKLBoTsLNJF/eLWaOsXGdz6uh3Iu1axjPf6TUq92IYumcTcXWHoS747JARLkcdlJ/Waiaxc5wQfFO8jC6NA==",
      "license": "MIT"
    },
    "node_modules/acode-plugin-types": {
      "version": "1.12.9",
      "resolved": "https://registry.npmjs.org/acode-plugin-types/-/acode-plugin-types-1.12.9.tgz",
      "integrity": "sha512-5dkDmsz0YTvsEDmSck0lG0qqC4N/M+tfs0c5hW0JlNyZEdrglrcrJjzLXpLq32TLFuedGx6qJF8nDpCdERVfAA==",
      "license": "MIT",
      "dependencies": {
        "@codemirror/autocomplete": "^6.20.3",
        "@codemirror/commands": "^6.10.3",
        "@codemirror/language": "^6.12.3",
        "@codemirror/lint": "^6.9.7",
        "@codemirror/search": "^6.7.0",
        "@codemirror/state": "^6.6.0",
        "@codemirror/view": "^6.41.0",
        "@lezer/highlight": "^1.2.3"
      }
    },
    "node_modules/core-util-is": {
      "version": "1.0.3",
      "resolved": "https://registry.npmjs.org/core-util-is/-/core-util-is-1.0.3.tgz",
      "integrity": "sha512-ZQBvi1DcpJ4GDqanjucZ2Hj3wEO5pZDS89BWbkcrvdxksJorwUDDZamX9ldFkp9aw2lmBDLgkObEA4DWNJ9FYQ==",
      "dev": true,
      "license": "MIT"
    },
    "node_modules/crelt": {
      "version": "1.0.7",
      "resolved": "https://registry.npmjs.org/crelt/-/crelt-1.0.7.tgz",
      "integrity": "sha512-aK6BbWfhf4U/wCcLHKPJl/xa6VkVstRaPywWtMKGwuOLc/wZTyQYuoxgvZnNsBvv7Kg3YTBQYYBCggcviQczuA==",
      "license": "MIT"
    },
    "node_modules/esbuild": {
      "version": "0.27.2",
      "resolved": "https://registry.npmjs.org/esbuild/-/esbuild-0.27.2.tgz",
      "integrity": "sha512-HyNQImnsOC7X9PMNaCIeAm4ISCQXs5a5YasTXVliKv4uuBo1dKrG0A+uQS8M5eXjVMnLg3WgXaKvprHlFJQffw==",
      "dev": true,
      "hasInstallScript": true,
      "license": "MIT",
      "bin": {
        "esbuild": "bin/esbuild"
      },
      "engines": {
        "node": ">=18"
      },
      "optionalDependencies": {
        "@esbuild/aix-ppc64": "0.27.2",
        "@esbuild/android-arm": "0.27.2",
        "@esbuild/android-arm64": "0.27.2",
        "@esbuild/android-x64": "0.27.2",
        "@esbuild/darwin-arm64": "0.27.2",
        "@esbuild/darwin-x64": "0.27.2",
        "@esbuild/freebsd-arm64": "0.27.2",
        "@esbuild/freebsd-x64": "0.27.2",
        "@esbuild/linux-arm": "0.27.2",
        "@esbuild/linux-arm64": "0.27.2",
        "@esbuild/linux-ia32": "0.27.2",
        "@esbuild/linux-loong64": "0.27.2",
        "@esbuild/linux-mips64el": "0.27.2",
        "@esbuild/linux-ppc64": "0.27.2",
        "@esbuild/linux-riscv64": "0.27.2",
        "@esbuild/linux-s390x": "0.27.2",
        "@esbuild/linux-x64": "0.27.2",
        "@esbuild/netbsd-arm64": "0.27.2",
        "@esbuild/netbsd-x64": "0.27.2",
        "@esbuild/openbsd-arm64": "0.27.2",
        "@esbuild/openbsd-x64": "0.27.2",
        "@esbuild/openharmony-arm64": "0.27.2",
        "@esbuild/sunos-x64": "0.27.2",
        "@esbuild/win32-arm64": "0.27.2",
        "@esbuild/win32-ia32": "0.27.2",
        "@esbuild/win32-x64": "0.27.2"
      }
    },
    "node_modules/html-tag-js": {
      "version": "2.4.16",
      "resolved": "https://registry.npmjs.org/html-tag-js/-/html-tag-js-2.4.16.tgz",
      "integrity": "sha512-emVNouMF3t2yXpnnjgxCgkMY2W1ZrVC47qsHIJpPKgaH94Nqv355T7E1ZRkV6mWa3vLImHklH7vEcSURDhfq/A==",
      "license": "MIT"
    },
    "node_modules/immediate": {
      "version": "3.0.6",
      "resolved": "https://registry.npmjs.org/immediate/-/immediate-3.0.6.tgz",
      "integrity": "sha512-XXOFtyqDjNDAQxVfYxuF7g9Il/IbWmmlQg2MYKOH8ExIT1qg6xc4zyS3HaEEATgs1btfzxq15ciUiY7gjSXRGQ==",
      "dev": true,
      "license": "MIT"
    },
    "node_modules/inherits": {
      "version": "2.0.4",
      "resolved": "https://registry.npmjs.org/inherits/-/inherits-2.0.4.tgz",
      "integrity": "sha512-k/vGaX4/Yla3WzyMCvTQOXYeIHvqOKtnqBduzTHpzpQZzAskKMhZ2K+EnBiSM9zGSoIFeMpXKxa4dYeZIQqewQ==",
      "dev": true,
      "license": "ISC"
    },
    "node_modules/isarray": {
      "version": "1.0.0",
      "resolved": "https://registry.npmjs.org/isarray/-/isarray-1.0.0.tgz",
      "integrity": "sha512-VLghIWNM6ELQzo7zwmcg0NmTVyWKYjvIeM83yjp0wRDTmUnrM678fQbcKBo6n2CJEF0szoG//ytg+TKla89ALQ==",
      "dev": true,
      "license": "MIT"
    },
    "node_modules/jszip": {
      "version": "3.10.1",
      "resolved": "https://registry.npmjs.org/jszip/-/jszip-3.10.1.tgz",
      "integrity": "sha512-xXDvecyTpGLrqFrvkrUSoxxfJI5AH7U8zxxtVclpsUtMCq4JQ290LY8AW5c7Ggnr/Y/oK+bQMbqK2qmtk3pN4g==",
      "dev": true,
      "license": "(MIT OR GPL-3.0-or-later)",
      "dependencies": {
        "lie": "~3.3.0",
        "pako": "~1.0.2",
        "readable-stream": "~2.3.6",
        "setimmediate": "^1.0.5"
      }
    },
    "node_modules/lie": {
      "version": "3.3.0",
      "resolved": "https://registry.npmjs.org/lie/-/lie-3.3.0.tgz",
      "integrity": "sha512-UaiMJzeWRlEujzAuw5LokY1L5ecNQYZKfmyZ9L7wDHb/p5etKaxXhohBcrw0EYby+G/NA52vRSN4N39dxHAIwQ==",
      "dev": true,
      "license": "MIT",
      "dependencies": {
        "immediate": "~3.0.5"
      }
    },
    "node_modules/pako": {
      "version": "1.0.11",
      "resolved": "https://registry.npmjs.org/pako/-/pako-1.0.11.tgz",
      "integrity": "sha512-4hLB8Py4zZce5s4yd9XzopqwVv/yGNhV1Bl8NTmCq1763HeK2+EwVTv+leGeL13Dnh2wfbqowVPXCIO0z4taYw==",
      "dev": true,
      "license": "(MIT AND Zlib)"
    },
    "node_modules/process-nextick-args": {
      "version": "2.0.1",
      "resolved": "https://registry.npmjs.org/process-nextick-args/-/process-nextick-args-2.0.1.tgz",
      "integrity": "sha512-3ouUOpQhtgrbOa17J7+uxOTpITYWaGP7/AhoR3+A+/1e9skrzelGi/dXzEYyvbxubEF6Wn2ypscTKiKJFFn1ag==",
      "dev": true,
      "license": "MIT"
    },
    "node_modules/readable-stream": {
      "version": "2.3.8",
      "resolved": "https://registry.npmjs.org/readable-stream/-/readable-stream-2.3.8.tgz",
      "integrity": "sha512-8p0AUk4XODgIewSi0l8Epjs+EVnWiK7NoDIEGU0HhE7+ZyY8D1IMY7odu5lRrFXGg71L15KG8QrPmum45RTtdA==",
      "dev": true,
      "license": "MIT",
      "dependencies": {
        "core-util-is": "~1.0.0",
        "inherits": "~2.0.3",
        "isarray": "~1.0.0",
        "process-nextick-args": "~2.0.0",
        "safe-buffer": "~5.1.1",
        "string_decoder": "~1.1.1",
        "util-deprecate": "~1.0.1"
      }
    },
    "node_modules/safe-buffer": {
      "version": "5.1.2",
      "resolved": "https://registry.npmjs.org/safe-buffer/-/safe-buffer-5.1.2.tgz",
      "integrity": "sha512-Gd2UZBJDkXlY7GbJxfsE8/nvKkUEU1G38c1siN6QP6a9PT9MmHB8GnpscSmMJSoF8LOIrt8ud/wPtojys4G6+g==",
      "dev": true,
      "license": "MIT"
    },
    "node_modules/setimmediate": {
      "version": "1.0.5",
      "resolved": "https://registry.npmjs.org/setimmediate/-/setimmediate-1.0.5.tgz",
      "integrity": "sha512-MATJdZp8sLqDl/68LfQmbP8zKPLQNV6BIZoIgrscFDQ+RsvK/BxeDQOgyxKKoh0y/8h3BqVFnCqQ/gd+reiIXA==",
      "dev": true,
      "license": "MIT"
    },
    "node_modules/string_decoder": {
      "version": "1.1.1",
      "resolved": "https://registry.npmjs.org/string_decoder/-/string_decoder-1.1.1.tgz",
      "integrity": "sha512-n/ShnvDi6FHbbVfviro+WojiFzv+s8MPMHBczVePfUpDJLwoLT0ht1l4YwBCbi8pJAveEEdnkHyPyTP/mzRfwg==",
      "dev": true,
      "license": "MIT",
      "dependencies": {
        "safe-buffer": "~5.1.0"
      }
    },
    "node_modules/style-mod": {
      "version": "4.1.3",
      "resolved": "https://registry.npmjs.org/style-mod/-/style-mod-4.1.3.tgz",
      "integrity": "sha512-i/n8VsZydrugj3Iuzll8+x/00GH2vnYsk1eomD8QiRrSAeW6ItbCQDtfXCeJHd0iwiNagqjQkvpvREEPtW3IoQ==",
      "license": "MIT"
    },
    "node_modules/typescript": {
      "version": "5.9.3",
      "resolved": "https://registry.npmjs.org/typescript/-/typescript-5.9.3.tgz",
      "integrity": "sha512-jl1vZzPDinLr9eUt3J/t7V6FgNEw9QjvBPdysz9KfQDD41fQrC2Y4vKQdiaUpFT4bXlb1RHhLpp8wtm6M5TgSw==",
      "dev": true,
      "license": "Apache-2.0",
      "bin": {
        "tsc": "bin/tsc",
        "tsserver": "bin/tsserver"
      },
      "engines": {
        "node": ">=14.17"
      }
    },
    "node_modules/util-deprecate": {
      "version": "1.0.2",
      "resolved": "https://registry.npmjs.org/util-deprecate/-/util-deprecate-1.0.2.tgz",
      "integrity": "sha512-EPD5q1uXyFxJpCrLnCc1nHnq3gOa6DZBocAIiI2TaSCA7VCJ1UJDMagCzIkXNsUYfD1daK//LTEQ8xiIbrHtcw==",
      "dev": true,
      "license": "MIT"
    },
    "node_modules/w3c-keyname": {
      "version": "2.2.8",
      "resolved": "https://registry.npmjs.org/w3c-keyname/-/w3c-keyname-2.2.8.tgz",
      "integrity": "sha512-dpojBhNsCNN7T82Tm7k26A6G9ML3NkhDsnw9n/eoxSRlVBB4CEtIQ/KTCLI2Fwf3ataSXRhYFkQi3SlnFwPvPQ==",
      "license": "MIT"
    },
    "node_modules/yaml": {
      "version": "2.9.1",
      "resolved": "https://registry.npmjs.org/yaml/-/yaml-2.9.1.tgz",
      "integrity": "sha512-3NxN8+78OdzbT7C/WjGsyfPAtJaN3FNDsWxv7Y7mcDsT/oOmgW8BpyQQFFBnvZE3j9Y2Sdz1ULFLezL7Eb2yFw==",
      "bin": {
        "yaml": "bin.mjs"
      },
      "engines": {
        "node": ">= 14.6"
      },
      "funding": {
        "url": "https://github.com/sponsors/eemeli"
      }
    }
  }
}
