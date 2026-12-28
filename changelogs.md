# Changelogs

## 0.1.5

- Work around Acode's unhandled dynamic Inlay Hints registration by advertising `textDocument.inlayHint.dynamicRegistration: false` for the Termux Dart client.
- Make Dart Analysis Server return the static `inlayHintProvider` capability so Acode can discover and request Inlay Hints.


## 0.1.4

- Add temporary Inlay Hints diagnostics by observing Acode's existing LSP client requests and responses.
- Report client capabilities, request parameters, response counts, and errors in an Acode alert.
- Restore wrapped LSP request methods when the plugin is unloaded.

## 0.1.3

- Translate Termux SAF tree/document URIs into validated Termux HOME file URIs using the document paths exposed by TermuxDocumentsProvider.
- Reject malformed, out-of-home, and out-of-tree paths instead of relying on Acode cache files.

## 0.1.2

- Show plugin initialization and runtime selection through visible Acode toast notifications.
- Display SAF URI and workspace diagnostics in an Acode alert dialog instead of requiring access to the web console.
- Keep the existing SAF-to-Termux path limitation explicit and avoid guessing filesystem paths.

## 0.1.1

- Recognize Termux SAF workspaces using Acode's workspace kind and URI context.
- Add runtime selection, URI resolution, and startup diagnostics for SAF path investigation.
- Report unsupported SAF-to-Termux path mapping explicitly instead of guessing from opaque content URIs.

## 0.1.0

- Add the initial Termux runtime provider.
- Register Dart Analysis Server through the Termux WebSocket LSP bridge.
