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

After installing 0.1.5, restart the `dart-termux` language server and check Language Servers → Dart / Flutter (Termux) → LSP Info. The Server Capabilities should contain `inlayHintProvider`. Keep the Acode Inlay Hints feature enabled, then reopen a Dart file and check whether hints appear. The temporary diagnostic report still records native `textDocument/inlayHint` requests and responses.

## Built-in debug console (0.1.6)

After enabling the plugin, open the Acode sidebar and select **Termux** to view the independent debug console. No floating button is added, so the mobile QuickTools bar remains unobstructed. Logs continue accumulating while the plugin is active; they are retained in a bounded in-memory ring buffer and persisted in WebView local storage when available. Use **Copy** to copy all logs or **Clear** to reset them. The console captures `[Termux Runtime]` messages and records LSP client state changes, Inlay Hints request/response counts, elapsed time, and errors. It deliberately omits source snippets and full document URIs from request logs. No Acode APK/source modification or private Acode logging API is required.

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
- Inlay Hints diagnostics depend on Acode exposing `clientManager.getActiveClients()` and allowing the client request method to be wrapped at runtime.
- Physical-device validation is required.

## Development

    npm install
    npm run dev
    npm run typecheck
    npm run build
