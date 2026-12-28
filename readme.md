# Acode Termux Runtime

An Acode plugin that registers a Termux runtime provider for Acode's built-in CodeMirror LSP integration.

## Current scope

The first milestone registers the Dart Analysis Server from Termux for Dart and Flutter projects. It uses the existing Jobians WebSocket LSP Bridge (wslsp), not Acode's built-in Alpine runtime.

This version expects the bridge to be running already. It does not yet launch or install Termux processes automatically.

## Requirements

- Acode with the plugin LSP Runtime Provider API.
- Termux installed separately.
- Dart SDK available in Termux (dart on PATH).
- Jobians WebSocket LSP Bridge installed and running in Termux by running: wslsp
- Open the project in Acode from Android shared storage, such as /storage/emulated/0/Dev/my_app.

## Build and install

Run:

    npm install
    npm run typecheck
    npm run build

Then install plugin.zip in Acode via Plugins → + → LOCAL.

## How it works

- Registers a runtime provider named termux.
- Handles projects located in Android shared storage.
- Maps file:///storage/emulated/0/... to Termux's ~/storage/shared/... URI.
- Connects Acode's LSP client to ws://127.0.0.1:3030/dart.
- Starts dart language-server --protocol=lsp through the bridge for Dart files.

The bridge URL and port are fixed to ws://127.0.0.1:3030 in this milestone. A settings UI and configurable endpoint will follow.

## Limitations

- Only Dart files are registered. Flutter code intelligence is provided by Dart Analysis Server when the project is a valid Flutter workspace.
- The bridge must remain running in Termux.
- Only shared-storage file URIs are supported. SAF content URIs and arbitrary private Termux paths are not handled yet.
- This milestone has not been tested on a physical device. Device-side validation is required.

## Development

    npm install
    npm run dev
    npm run typecheck
    npm run build
