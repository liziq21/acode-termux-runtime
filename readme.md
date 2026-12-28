# Acode Termux Runtime

An Acode plugin that registers a Termux runtime provider for Acode's built-in CodeMirror LSP integration.

## Current scope

The plugin registers the Dart Analysis Server from Termux for Dart and Flutter projects. It uses the existing Jobians WebSocket LSP Bridge (wslsp), not Acode's built-in Alpine runtime.

This test build also includes temporary Inlay Hints diagnostics. It observes Acode's existing LSP client and reports whether the native editor sends `textDocument/inlayHint`, what Dart returns, and whether the request fails. It does not open a second LSP connection or modify Acode.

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

## Inlay Hints diagnostic test (0.1.5)

1. Install this test build and enable the plugin.
2. Ensure the Termux `wslsp` bridge is running.
3. Open a Dart file in a Flutter project and ensure the Dart LSP server is connected.
4. Enable Acode's Language Servers → Dart / Flutter (Termux) → Features → Inlay Hints.
5. Wait up to 15 seconds. The plugin displays an Acode alert with the diagnostic report. If Acode sends a native Inlay Hints request, the report includes its parameters, response count, and a short response preview.
6. Copy the alert contents and share them when reporting the test result.

The diagnostic temporarily wraps the active LSP client's `request()` method, forwards all calls unchanged, and restores the original method when the plugin is unloaded. It only records `textDocument/inlayHint` calls. The report may contain local document URIs and source snippets; review it before sharing.

This is a diagnostic experiment, not a permanent Inlay Hints implementation or a fix for Acode's rendering path.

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
