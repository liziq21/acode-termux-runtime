# Acode Termux Runtime

An Acode plugin that registers a Termux runtime provider for Acode's built-in CodeMirror LSP integration.

## Current scope

The plugin registers the Dart Analysis Server from Termux for Dart and Flutter projects. It uses the existing Jobians WebSocket LSP Bridge (wslsp), not Acode's built-in Alpine runtime.

The plugin includes its own persistent debug console inside an Acode sidebar app named **Termux**. It observes Acode's existing LSP client without opening a second connection, stores bounded logs locally, and provides live viewing, copying, and clearing without a floating overlay.

## Requirements

- Acode with the plugin LSP Runtime Provider API.
- Termux installed separately.
- Dart SDK available in Termux (dart on PATH).
- Jobians WebSocket LSP Bridge installed and running in Termux by running: `wslsp`.
- Open the project in Acode from Android shared storage or a supported Termux SAF location.

## Build and install

Run:

    npm install
    npm run typecheck
    npm run build

Then install `plugin.zip` in Acode via Plugins → + → LOCAL.

## Inlay Hints compatibility workaround (0.1.5)

Acode's built-in Inlay Hints extension advertises `textDocument.inlayHint.dynamicRegistration: true`. However, Acode's current WebSocket transport auto-acknowledges `client/registerCapability` without forwarding the registration to its LSP client. The Termux Runtime therefore overrides this single client capability to `false`, making Dart Analysis Server advertise `inlayHintProvider` statically in the `initialize` response. This is a server-specific client capability override; it does not modify Acode, the Dart SDK, or the `wslsp` bridge.

The workaround has been validated on-device: the Dart server advertises `inlayHintProvider` and native Inlay Hints are displayed by Acode. Since 0.1.12, the plugin explicitly enables Acode's native Inlay Hints editor extension for this server (`clientConfig.builtinExtensions.inlayHints: true`); Acode otherwise defaults that extension to disabled.

## Debug console and diagnostics (0.1.12)

After enabling the plugin, open the Acode sidebar and select **Termux** to view the independent debug console. No floating button is added, so the mobile QuickTools bar remains unobstructed. Logs continue accumulating while the plugin is active; they are retained in a bounded in-memory ring buffer and persisted in WebView local storage when available. Use **Copy** to copy all logs or **Clear** to reset them. The console captures `[Termux Runtime]` messages and records LSP client state changes, Inlay Hints request/response counts, elapsed time, request document URIs, editor identity/state, and a small sample of hint positions and label lengths (not source text). It also observes `.cm-inlay-hint` DOM insertions/removals and active editor changes. Since 0.1.9, the existing LSP client's Inlay Hints responses are checked against the active document before being returned to Acode: responses belonging to a document that is no longer active are discarded, while normal responses continue through Acode's native rendering. If Acode does not expose a verifiable active document URI, the guard fails open. No Acode APK/source modification or private Acode logging API is required.

Since 0.1.11, diagnostics also inspect the active LSP client object graph for reachable WebSocket instances. When exposed, outgoing and incoming frame metadata, JSON-RPC method/ID, socket state, buffered amount, and open/close/error events are recorded without logging full frame payloads. Inlay Hint requests still pending after 5, 15, or 30 seconds are reported with the concurrent pending count. Some Acode transport implementations may keep the socket inside an inaccessible closure; in that case the log explicitly reports that no WebSocket was reachable, and this does not imply the bridge is disconnected.\n\nThe diagnostics observe Acode EditorManager events, including `switch-file`, `new-file`, `remove-file`, `file-loaded`, `rename-file`, `save-file`, `file-content-changed`, workspace-folder changes, and generic updates. For open EditorFile tabs, the plugin also subscribes to `loadStart`, `load`, `loadEnd`, `loadError`, `focus`, `blur`, `close`, `rename`, `save`, and `changeMode`. Logs include active/open tab snapshots and file identity metadata, but never document contents. The existing 500ms active-editor polling remains as a fallback. All event listeners are detached when the plugin is unloaded.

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
