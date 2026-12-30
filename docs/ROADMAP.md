# Dart / Flutter IDE Roadmap for Acode + Termux

This roadmap uses the official Dart-Code / Flutter VS Code extensions as a capability reference, not as a UI or implementation template. The target is Acode on Android with the Dart and Flutter SDKs remaining in Termux.

## Architecture principles

- Keep Acode's native CodeMirror LSP client. Do not create a parallel LSP client.
- Keep Dart Analysis Server responsible for language intelligence: completion, hover, diagnostics, navigation, Semantic Tokens, Inlay Hints, and supported code actions. Acode's native Dart grammar remains active as the base syntax layer; Semantic Tokens only add semantic decorations.
- Keep Flutter CLI, Flutter Daemon, Dart Debug Adapter / DAP, and DevTools as separate integrations with explicit process and protocol ownership.
- Treat Termux as the execution environment. Acode's Alpine executor is not a substitute for Termux.
- Use documented Acode plugin APIs (sidebar apps, commands, settings, editor extensions) before considering private internals.
- Do not pass arbitrary shell strings across a bridge. Future process execution must use a defined, validated argument protocol and explicit workspace boundaries.

## Termux process-channel architecture decision (0.1.25)

DSTerm is the selected unified Termux-side backend for command execution, LSP process sessions, and later PTY sessions. Acode's native Runtime Provider uses a short-lived, single-use, session-bound WebSocket ticket returned by authenticated HTTP control requests. The long-lived token is never placed in a WebSocket URL. Do not disable authentication to work around connection failures. The current topology and security boundaries are documented in [TERMUX_RUNTIME_ARCHITECTURE.md](TERMUX_RUNTIME_ARCHITECTURE.md); [DSTERM_COMPATIBILITY_SPIKE.md](DSTERM_COMPATIBILITY_SPIKE.md) remains as historical implementation evidence.

## Stage 1A — DSTerm connection spike (0.1.26)

Implemented an experimental sidebar panel with a loopback-only DSTerm HTTP client. It can call `GET /status` and run one fixed, read-only `POST /silent-exec` probe that reports the Termux PATH plus `command -v dart/flutter`. Requests have bounded timeouts and strict response validation. A DSTerm token is held only in the current UI memory and is never persisted or logged. Unauthenticated access is blocked unless the user explicitly checks the unsafe-mode acknowledgement. This stage does not start/install DSTerm, change Termux settings, migrate LSP, or enable arbitrary command entry.

**Manual acceptance:** with DSTerm already running on `127.0.0.1:8767`, open the Termux sidebar, enter its token, run **检查连接**, then **执行只读探测**. Verify the returned status JSON and command output. If the daemon has no token, the user must explicitly acknowledge the local cross-app risk for this test. Acode WebView CORS and Android loopback reachability still require device validation.

## Current baseline

- Acode Runtime Provider selects Termux for supported Termux SAF and shared-storage workspaces.
- SAF document URIs are validated and mapped to Termux file URIs.
- Dart Analysis Server connects through the authenticated DSTerm LSP session transport.
- Acode's static Inlay Hints capability workaround is enabled for the Termux Dart client.
- A persistent, bounded debug console is available in the Acode **Termux** sidebar app.

## Staged implementation

### Stage 1 — Runtime and project foundation

**0.1.22 implementation:** project discovery is split into `projectDiscovery.ts`, `projectClassifier.ts`, and `sdkDiscovery.ts`. The scanner performs bounded breadth-first traversal from Acode workspace folders (depth 5; maximum 500 directories and 100 project folders), preserves the original Acode URI when traversing Termux SAF trees, skips hidden/dependency/cache folders, and preserves a real package named `build`. Completed scans are cached briefly and invalidated on workspace and project metadata changes. Classification recognizes Dart/Flutter packages, Flutter SDK checkout markers, `flutter.create`, Pub Workspace roots, supported whole-folder `analysis_options.yaml` exclusions, and Bazel/Fuchsia/Dart SDK repository markers. The active package is kept distinct from its Pub Workspace root so a Flutter workspace member is not downgraded to Dart merely because the root package is Dart-only. Project-local SDK candidates are checked against marker files; Termux PATH and configured SDK commands remain deferred until a safe command channel exists.

- Stabilize workspace detection and SAF URI mapping, including clear handling of unsupported locations.
- Detect `pubspec.yaml`, Dart packages, Flutter applications, and Pub Workspace roots.
- Display SDK constraints from `pubspec.yaml`. Report installed Dart/Flutter SDK versions and resolve SDKs from Termux PATH after a dedicated command channel is implemented.
- Add settings for bridge endpoint, diagnostics verbosity, and safe startup behavior.
- Keep LSP lifecycle, reconnect, and diagnostics observable through the sidebar log console.

**Acceptance:** opening, switching, and reopening Dart/Flutter files reliably selects the right Termux workspace and server; project and SDK status is accurate.

### Stage 1B — Termux SDK discovery (0.1.28)

Implemented a fixed, read-only DSTerm probe that reads the actual Termux shell `PATH`, resolves `dart` and `flutter` with `command -v`, and validates each resolved executable by running its version command. The sidebar displays the resolved paths, versions, and precise validation failures; the active project card shows these runtime SDKs separately from project-local SDK candidates and declared SDK constraints.

The probe reuses the existing DSTerm HTTP client and its current authentication acknowledgement. It does not persist credentials, accept arbitrary shell commands, install or configure SDKs, or bypass the DSTerm authenticated LSP route. Discovery is explicitly user-triggered so the plugin does not store a long-lived token or silently execute privileged Termux commands.

**Manual acceptance:** install the 0.1.28 artifact, open the Termux sidebar, retain the same DSTerm connection settings, and select **发现 Termux SDK**. Confirm the PATH matches a Termux shell, both executable paths are resolved correctly, and the reported versions match `dart --version` and `flutter --version --machine` in Termux. Also confirm the active project card updates without switching files.

## Stage 2 — Flutter project commands

- Provide Flutter actions such as Doctor, Pub Get, Analyze, Format, Test, and project creation.
- Show command output, exit code, duration, cancellation, and progress in the sidebar.
- Detect dependency changes and offer or schedule `pub get` with explicit user control.
- Implement a dedicated Termux command-execution channel. The DSTerm LSP WebSocket endpoint is for language-server traffic; it must not be assumed to be a general shell/CLI API.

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

**0.1.20 diagnostics correction:** Acode directory entries may not expose a `name` field consistently; discovery now derives child names from entry URLs/stat metadata. The scanner also walks upward from the active file (up to 12 ancestors), so opening a Dart file directly does not depend on Acode reporting its project folder in `addedFolder`. A bounded summary reports directory listing and metadata-read failures rather than silently turning them into “no projects found”. The sidebar log viewer supports severity/module filters, search, selectable scrolling text, and copying the selection or filtered result. High-volume LSP packet logs are opt-in.




**0.1.20 SAF/UI correction:** directory enumeration continues to use each Acode child entry URL, but metadata probes are now built from the original granted SAF tree URI and its root path. This prevents a child document URI from being mistaken for a tree URI when checking sibling files such as `pubspec.yaml`. Scan diagnostics now distinguish unavailable probe URIs from discovered or empty pubspec files. The sidebar information card and log output use separate touch-scrollable regions with bounded flex sizing for mobile WebViews.


**0.1.21 SAF/sidebar correction:** project metadata is read from the exact file URLs returned by Acode `lsDir()` entries rather than constructing sibling SAF document URIs. The scan reports listed pubspec entries, missing entry URLs, successful reads, empty files, and read failures separately. The project information and log elements both use Acode's documented `scroll` class plus explicit overflow and max-height constraints.


**0.1.22 diagnostic/UI correction:** the project information card now supports text selection and has a dedicated copy action with a clipboard fallback for Android WebViews. Project scan summaries carry an explicit scanner version and bounded root-directory entry-name samples plus pubspec-like filename counts, allowing a missing pubspec entry to be distinguished from a SAF URL/name parsing mismatch.


**0.1.23 selection preservation:** the project status view now updates existing DOM rows in place. Periodic LSP status polling touches only the LSP row and does nothing when the status is unchanged, avoiding cancellation of Android WebView long-press text selection.


## Pub Workspace package-config lookup

The package-config lookup follows Dart-Code's `PackageMap.findPackagesFile()` model: use the resolved Pub Workspace root for members declaring `resolution: workspace`. On Acode/Termux SAF, enumerate the workspace root and `.dart_tool` directory with `lsDir()`, then read the exact `package_config.json` entry URL rather than probing a synthesized sibling URI. The status card and SDK metadata discovery share this lookup.


### 0.1.29 follow-up

Fixed the SDK probe/parser marker casing mismatch discovered during on-device testing. The device report confirmed that both executables were present in Termux PATH; the plugin had emitted lowercase marker labels while the parser expected uppercase labels. Re-test both discovered paths and parsed versions with the 0.1.29 artifact.


## Four-phase DSTerm migration track

This track is separate from the six-stage Flutter capability roadmap above. Its phases are: (1) DSTerm service connection — Acode detects service state and executes a simple command; (2) Termux SDK auto-discovery — read the real Termux PATH and validate Flutter/Dart versions; (3) LSP migration — DSTerm starts Dart LSP and Acode native completion, diagnostics, and Inlay Hints work; (4) process-session management — multiple independent sessions support output, input, and termination.

**Phase 3 progress (0.1.35):** authenticated HTTP LSP start/kill operations and a temporary-session control-plane smoke test are implemented. The Acode Runtime Provider now uses DSTerm directly. The session-bound one-time WebSocket ticket closes the authentication handoff without exposing the long-lived token. Continue physical-device validation of initialize, completion, diagnostics, and Inlay Hints.


## Widget Preview implementation — 0.1.193

The Acode Widget Preview sidebar is implemented as an adapter around Flutter's official `flutter widget-preview start --machine --web-server` CLI. It uses the authenticated DSTerm PTY ticket flow, consumes Flutter's `widget_preview.started` and `widget_preview.initializing` machine events, embeds only a validated loopback URL in an Acode iframe, and cleans up the announced preview child process plus its PTY on stop/unload. Flutter remains the source of truth for preview discovery and rendering.

The implementation now resolves the active Flutter package's Pub Workspace root, lazy-starts from the sidebar, synchronizes Acode theme values with the iframe, and supports optional local DTD/DevTools endpoint injection into Flutter's CLI. Acode still does not manage DTD/DevTools server lifecycles or provide a VS Code-style beside-editor tab. Physical Android validation remains required for the fish prompt handshake, iframe loopback access, theme updates, process cleanup, and workspace-root selection.
