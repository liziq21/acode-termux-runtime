# Dart / Flutter IDE Roadmap for Acode + Termux

This roadmap uses the official Dart-Code / Flutter VS Code extensions as a capability reference, not as a UI or implementation template. The target is Acode on Android with the Dart and Flutter SDKs remaining in Termux.

## Architecture principles

- Keep Acode's native CodeMirror LSP client. Do not create a parallel LSP client.
- Keep Dart Analysis Server responsible for language intelligence: completion, hover, diagnostics, navigation, semantic tokens, Inlay Hints, and supported code actions.
- Keep Flutter CLI, Flutter Daemon, Dart Debug Adapter / DAP, and DevTools as separate integrations with explicit process and protocol ownership.
- Treat Termux as the execution environment. Acode's Alpine executor is not a substitute for Termux.
- Use documented Acode plugin APIs (sidebar apps, commands, settings, editor extensions) before considering private internals.
- Do not pass arbitrary shell strings across a bridge. Future process execution must use a defined, validated argument protocol and explicit workspace boundaries.

## Current baseline

- Acode Runtime Provider selects Termux for supported Termux SAF and shared-storage workspaces.
- SAF document URIs are validated and mapped to Termux file URIs.
- Dart Analysis Server connects through the existing `wslsp` WebSocket bridge.
- Acode's static Inlay Hints capability workaround is enabled for the Termux Dart client.
- A persistent, bounded debug console is available in the Acode **Termux** sidebar app.

## Staged implementation

### Stage 1 — Runtime and project foundation

**0.1.17 implementation:** project detection resolves Dart Pub Workspace roots. When an active file belongs to a package declaring `resolution: workspace`, detection continues upward to the nearest ancestor `pubspec.yaml` that declares workspace members. This handles the repository root workspace and nested workspaces such as `packages/bilibili` containing `bpi`. The sidebar displays workspace member patterns and reads `.dart_tool/package_config.json` from the resolved workspace root. Actual installed SDK version probing remains deferred until a safe Termux command channel exists.

- Stabilize workspace detection and SAF URI mapping, including clear handling of unsupported locations.
- Detect `pubspec.yaml`, Dart packages, Flutter applications, and Pub Workspace roots (searches up to 12 parent levels and follows `resolution: workspace` members to their nearest declared workspace root).
- Display SDK constraints from `pubspec.yaml`. Report installed Dart/Flutter SDK versions and validate CLI resolution after a dedicated Termux command channel is implemented.
- Add settings for bridge endpoint, diagnostics verbosity, and safe startup behavior.
- Keep LSP lifecycle, reconnect, and diagnostics observable through the sidebar log console.

**Acceptance:** opening, switching, and reopening Dart/Flutter files reliably selects the right Termux workspace and server; project and SDK status is accurate.

### Stage 2 — Flutter project commands

- Provide Flutter actions such as Doctor, Pub Get, Analyze, Format, Test, and project creation.
- Show command output, exit code, duration, cancellation, and progress in the sidebar.
- Detect dependency changes and offer or schedule `pub get` with explicit user control.
- Implement a dedicated Termux command-execution channel. The existing `wslsp` LSP WebSocket endpoint is for language-server traffic; it must not be assumed to be a general shell/CLI API.

**Acceptance:** commands execute in the correct Termux project directory, stream output, can be cancelled, and never silently fall back to Acode's Alpine environment.

### Stage 3 — Flutter-aware editing

- Prefer Dart Analysis Server code actions and refactorings where they already provide the feature.
- Add editor decorations only where Acode/CodeMirror does not already provide an equivalent.
- Explore closing labels, Flutter UI Guides, Widget-aware refactorings, and inline previews (for example, icon/color previews) as separate, testable features.
- Avoid duplicating diagnostics, completion, or refactoring logic already owned by the language server.

**Acceptance:** each editor feature has a clear source of truth, does not duplicate LSP behavior, and remains responsive on mobile.

### Stage 4 — Devices and Flutter run lifecycle

- Integrate Flutter Daemon for device discovery, target selection, run sessions, hot reload, hot restart, and logs.
- Model daemon/process lifecycle explicitly, including disconnect, cancellation, and restart.
- Surface connected Termux-visible devices only; do not imply Android emulator support where the Termux environment cannot access it.

**Acceptance:** run sessions and device state remain synchronized with the actual Flutter process and daemon.

### Stage 5 — Debugging and DevTools

- Investigate Dart Debug Adapter / DAP support and its compatibility with the Android/Termux process environment.
- Add breakpoints, stepping, variables, and Flutter hot reload only after a working DAP transport is proven.
- Integrate DevTools through supported browser/WebView routes, including Widget Inspector and performance tools where reachable.

**Acceptance:** debugging features are based on verified protocol support and real-device tests, not UI placeholders.

### Stage 6 — Testing and package explorer

- Discover Dart and Flutter tests.
- Run, debug, and display test results and coverage.
- Build a dependency/package view from Pub metadata and `.dart_tool/package_config.json`.
- Keep package workspace and dependency resolution consistent with the selected Flutter/Dart SDK.

**Acceptance:** test discovery and package state agree with `dart` / `flutter` CLI results.

## Reference capability set

The official Dart-Code / Flutter extensions provide a useful benchmark:
- Dart editing, navigation, diagnostics, refactoring, and formatting.
- Flutter widget refactoring, closing labels, and UI guides.
- SDK and Pub package management.
- Flutter devices, run/debug, hot reload, and hot restart.
- Test discovery, execution, and coverage.
- Widget Preview, Property Editor, Widget Inspector, and DevTools.

Not all VS Code capabilities can be ported directly: VS Code APIs, extension-host services, DAP integration, and desktop device workflows have no automatic equivalent in Acode. Each capability must be mapped to an Acode API or implemented through a verified Termux protocol.

## Upstream references

- Dart-Code repository: https://github.com/Dart-Code/Dart-Code
- Flutter extension README: https://github.com/Dart-Code/Dart-Code/tree/master/extensions/flutter
- Acode plugin documentation: https://docs.acode.app/docs/getting-started/intro
- Acode Sidebar Apps API: https://docs.acode.app/docs/interface-apis/sidebar-apps
- Acode Commands API: https://docs.acode.app/docs/utilities/commands
