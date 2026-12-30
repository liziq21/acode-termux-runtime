## 0.1.140

- Fix recursive DSTerm transport listener fan-out so synthesized JSON-RPC responses reach Acode's LSP client.
- Adapt Dart server file:// locations and WorkspaceEdit URIs back to the user's selected Termux SAF tree URI at the Acode boundary; keep Dart Analysis Server's filesystem URIs unchanged.
- Restore cross-file navigation, references previews, rename and code-action file access through the existing SAF permission grant.
- Handle versioned multi-document workspace/applyEdit requests with strict version checks, workspace change mapping, range validation, and preflight validation before applying edits.
- Allow workspace edits while the user is viewing another file; do not require an active Dart editor.
- Restore Dart-Code's documented updateImportsOnRename default.
- Bump plugin, package, and lockfile versions together.

## 0.1.139

- Extend workspace/applyEdit to safely validate and apply unversioned text edits across multiple Dart files in the active Termux workspace.
- Advertise documentChanges support while explicitly advertising no resource operations; disable Dart class-file renames and willRename import updates in workspace configuration.
- Remove the unused server-definition workspaceConfiguration field; the custom DSTerm transport now owns and answers workspace/configuration directly.
- Bump plugin, package, and lockfile versions together.

## 0.1.138

- Implement Dart Analysis Server reverse requests in the DSTerm transport adapter: workspace/configuration, workspace/workspaceFolders, showMessageRequest, progress creation, and capability registration responses.
- Supply documented Dart workspace settings for snippets, function-call completion, full documentation, dependency symbols, inlay hints, and safe rename defaults.
- Match Dart-Code client capabilities for supportsWindowShowMessageRequest and dart.goToLocation only after implementing their handlers.
- Implement dart.goToLocation command execution through Acode's existing LSP workspace displayFile API, with strict URI/range validation and editor selection/scrolling.
- Enable and handle dart/openUri for supported Termux file URIs and external HTTP(S) links.
- Keep all LSP protocol adaptation inside acode-termux-runtime; DSTerm remains an independent standard transport.
- Bump plugin, package, and lockfile versions together.

## 0.1.137

- Preserve Acode's runtime-supported workspaceConfiguration field while remaining compatible with the published LSP type declarations that omit it.
- Bump plugin, package, and lockfile versions together.

## 0.1.136

- Refine Flutter UI Guides by removing the duplicate halo stroke and using a single finer, lower-contrast rounded guide layer.
- Begin Dart-Code workspace configuration parity: provide Dart analyzer settings through Acode's native workspace/configuration response using Dart-Code-compatible defaults.
- Align initialization options for unimported-library completions and project analysis scope with Dart-Code defaults.
- Keep client capability negotiation truthful: retain Acode's native workspace configuration, workspace-folder, snippet, code-action and applyEdit support; do not advertise unsupported VS Code-only requests or commands.
- Bump plugin, package, and lockfile versions together.

## 0.1.135

- Fix Flutter UI Guide indentation anchors: correctly detect the first non-whitespace character instead of falling back to the end of each line.
- Keep short rounded parent-to-child elbows while eliminating the unintended long horizontal spans caused by incorrect anchor positions.
- Soften guide strokes and halo for a quieter, less intrusive appearance.
- Bump plugin, package, and lockfile versions together.

## 0.1.134

- Replace inline Flutter UI Guide widgets with an SVG editor overlay that never participates in text layout, preserving exact tab and code alignment.
- Render subtle, rounded parent-to-child guide connectors with a low-contrast halo; refresh them on scrolling and editor geometry changes.
- Clear stale guides on document edits and retain bounded outline caching.
- Bump plugin, package, and lockfile versions together.

## 0.1.133

- Use a real CodeMirror WidgetType subclass for Flutter UI Guide decorations, ensuring correct widget lifecycle and DOM reuse semantics.
- Bump plugin, package, and lockfile versions together.

## 0.1.132

- Fix strict TypeScript narrowing for optional child positions in Flutter Outline traversal.
- Bump plugin, package, and lockfile versions together.

## 0.1.131

- Fix Flutter UI Guides decoration creation to use Acode's shared CodeMirror State RangeSet API.
- Remove an unused WidgetType construction and retain stable widget equality through the lightweight widget adapter.
- Correct the inclusive guide-column range so the final branch character is not dropped.
- Bump plugin, package, and lockfile versions together.

## 0.1.130

- Enable Dart Analysis Server document and Flutter outlines using Dart-Code-compatible initialization options.
- Add Flutter UI Guides based on the server-published `dart/textDocument/publishFlutterOutline` tree.
- Render widget nesting guides as zero-width CodeMirror decorations without changing source text or editor state.
- Reject stale/malformed outlines, clear decorations after edits, and bound outline caching and traversal.
- Keep Flutter widget structure analysis in Dart Analysis Server; the Acode plugin only renders the supplied outline.
- Bump plugin, package, and lockfile versions together.

## 0.1.129

- Add Dart-Code-compatible Closing Labels using Dart Analysis Server's `dart/textDocument/publishClosingLabels` notification and the modern `experimental.closingLabels` capability.
- Keep the legacy `initializationOptions.closingLabels` flag for compatibility with older Dart SDK versions.
- Render labels as lightweight CodeMirror decorations; clear stale positions on document edits and validate server ranges before display.
- Keep all Dart syntax and semantic analysis in Dart Analysis Server; the plugin only adapts server-provided labels to Acode's editor.
- Bump plugin, package, and lockfile versions together.

## 0.1.128

- Remove the project-wide initial-analysis and analyzing-state gate from Dart formatting. Formatting is a standard LSP request and must not depend on observing analyzer progress notifications.
- Keep formatting available as soon as the Dart LSP client is connected and advertises document formatting support; retain the existing request timeout and stale-edit protections.
- Remove the now-unused analysis-progress observer from the DSTerm/Acode transport adapter.

## 0.1.127

- Observe Dart Analysis Server `$/progress` and legacy `$/analyzerStatus` notifications at the DSTerm-to-Acode transport boundary, before Acode's built-in notification handler consumes them.
- Keep progress notifications unchanged when forwarding them to Acode; the plugin only mirrors analysis state for formatter readiness.
- Reset initial-analysis readiness when a new DSTerm LSP session starts, preventing stale readiness from a previous session.

## 0.1.126

- Track Dart Analysis Server's standard `$/progress` notification for the `ANALYZING` token, with compatibility handling for deprecated `$/analyzerStatus`.
- Skip format-on-save until initial analysis has completed and whenever analysis is active; show a throttled Acode toast explaining why formatting was skipped while preserving the normal save.
- Use LSP cancellation when a document changes, a save supersedes an in-flight format, or the 3-second save wait expires.
- Keep the per-file in-flight guard until the actual LSP request settles; do not create concurrent formatting requests after a local wait times out.
- Distinguish LSP-not-ready, initial-analysis, active-analysis, repeated-save, document-change, timeout, and formatting-error cases in logs and user feedback.
- Bump plugin, package, and lockfile versions together.

## 0.1.125

- Make Dart format-on-save fail open: skip formatting immediately unless the active Dart editor and connected LSP formatting capability are ready.
- Bound formatting waits to 3 seconds; timeouts, request errors, and invalid edits no longer reject Acode's native formatter callback or block ordinary file saving.
- Cancel the pending save wait when the document changes or another save invokes the formatter; discard stale responses and avoid concurrent formatting requests for the same file.
- Keep the in-flight guard until the underlying LSP request settles, so repeated saves do not create a queue of duplicate formatting requests.
- Bump plugin, package, and lockfile versions together.

## 0.1.124

- Register the Termux Dart Analysis Server as an Acode formatter for `.dart` files using Acode's native Formatter API.
- Let Acode's Settings → Editor → Format on Save setting control automatic formatting; remove the plugin-owned save/saveAs interception and duplicate format-on-save setting.
- Unregister the formatter when the plugin unloads.
- Remove the obsolete `src/formatOnSave.ts` implementation.
- Bump plugin, package, and lockfile versions together.

## 0.1.123

- Remove temporary Code Actions shortcut diagnostics and LSP request/response tracing now that Acode-owned shortcut dispatch is working.
- Stop logging every `textDocument/didChange` notification; normal typing no longer floods the captured console, rerenders the debug panel, or schedules repeated localStorage writes.
- Remove the 1.5-second project LSP status polling loop; refresh project status from existing editor, workspace, and SDK events instead.
- Remove the now-unused project LSP status polling UI updater and request-tracking metadata.
- Skip Flutter icon package, source, and font discovery while inline icon previews are disabled.
- Bump plugin, package, and lockfile versions together.

## 0.1.122

- Add privacy-safe diagnostics for the registered Code Actions command key reported by Acode's Commands API and command invocation.
- Keep shortcut ownership with Acode; do not add plugin-level keyboard listeners or override user bindings.
- Bump plugin, package, and lockfile versions together.

## 0.1.120

- Rename the Code Actions command registration lifecycle; this release did not yet remove the legacy shortcut listeners and is superseded by 0.1.121.
- Bump plugin, package, and lockfile versions together.

## 0.1.121

- Remove all plugin-owned document/editor `keydown` listeners, focus tracking, hard-coded shortcut matching, and event cancellation for Code Actions.
- Register the command only through Acode's Commands API and reuse Acode's native Selection Menu action; Acode owns shortcut dispatch and conflict resolution.
- Do not claim a default key combination. Users can bind `termuxRuntime.showCodeActions` in Acode's `.key-bindings.json` without overwriting existing shortcuts.
- Keep command registration and cleanup paired on plugin load/unload; leave the working LSP `workspace/applyEdit` bridge unchanged.
- Bump plugin, package, and lockfile versions together.

## 0.1.119

- Change the default Code Actions shortcut to `Ctrl + Shift + K`, which Acode QuickTools forwards through the active editor's `contentDOM`; keep `Ctrl + Shift + Enter` as a physical-keyboard alternative.
- Match the shortcut key case-insensitively so QuickTools' uppercase character events and physical keyboard events are both handled.
- Bump plugin, package, and lockfile versions together.

## 0.1.118

- Keep Code Actions available in Acode's command palette, but handle `Ctrl + Shift + Enter` with capture-phase keyboard listeners instead of the CodeMirror `bindKey` route.
- Listen on the document and active editor content element to handle physical keyboard events and non-bubbling QuickTools-dispatched events before CodeMirror.
- Remove shortcut listeners and the command on plugin teardown; no editor keymap entries are installed.

## 0.1.117

- Add a narrowly scoped `workspace/applyEdit` bridge for Dart code actions: advertise support alongside a handler that validates and applies unversioned text edits targeting only the active Dart document.
- Reject multi-document, versioned, resource-operation, out-of-range, and overlapping edits rather than partially applying them; report the result through the existing short diagnostic log.
- Replace the conflicting `Ctrl-Shift-A` default with `Ctrl-Shift-Enter`, which is absent from Acode's built-in keybinding table; the command remains rebindable through Acode.
- Bump plugin, package, and lockfile versions together.

## 0.1.116

- Replace the unusable `Alt-Enter` default with `Ctrl-Shift-A`, which can be invoked with Acode's mobile QuickTools Ctrl modifier and is also available from the Command Palette.
- Extend privacy-safe code-action diagnostics to observe server-originated `workspace/applyEdit` requests and their acceptance/rejection, LSP execute-command identifiers, and document-change metadata without recording source text, edit text, command arguments, or file paths.
- Preserve Acode's native code-action resolution and application path; do not patch LSP payloads or implement a second edit engine.
- Bump plugin, package, and lockfile versions together.

## 0.1.115

- Fix the Acode Selection Menu API type bridge by explicitly narrowing its runtime callable shape after the public API lookup.
- Keep the native Code Actions shortcut and privacy-safe request/response diagnostics from 0.1.114.
- Bump plugin, package, and lockfile versions together.

## 0.1.114

- Add a rebindable `Alt-Enter` command that opens Acode's native Dart Code Actions picker directly, reusing Acode's own fetch, resolve, and edit-application flow.
- Add privacy-safe LSP diagnostics for code-action requests, returned action metadata, resolution, and command execution; never log source text or edit contents.
- Keep the native long-press selection-menu behavior and the existing 10-minute Dart LSP idle grace period unchanged.
- Bump plugin, package, and lockfile versions together.

## 0.1.113

- Extend Acode's Dart LSP idle grace period from its 15-second default to 10 minutes, allowing the existing Analysis Server process and workspace analysis state to survive temporary switches to non-Dart files.
- Skip the plugin-startup LSP restart when Acode already has a connected Termux Dart client, avoiding an unnecessary stop/start cycle and duplicate initialization.
- Retain the existing reconnect and explicit cleanup behavior; no DSTerm changes are required.
- Bump plugin, package, and lockfile versions together.

## 0.1.112

- Read Termux ~/.termux/colors.properties and map its background, foreground, cursor, and full 16-color ANSI palette into Acode's xterm theme; fall back to a restrained black-background palette when the file is absent.
- Add persistent terminal appearance and behavior settings: theme, font size, optional font family, cursor shape, cursor blinking, and scrollback capacity.
- Apply terminal settings to newly created Termux sessions while leaving existing sessions untouched.
- Keep Acode's default terminal theme available as an alternative.
- Bump plugin, package, and lockfile versions together.

## 0.1.111

- Add an Acode-native local terminal tab that bridges xterm input/output to DSTerm PTY sessions, keeping shell execution in Termux rather than Acode's Alpine environment.
- Add authenticated PTY creation, resize, termination, and short-lived PID-bound WebSocket ticket requests; never place the long-lived DSTerm Token in the WebSocket URL.
- Open the Termux terminal from the existing sidebar panel and use the active Termux-backed file's directory as the initial working directory when available.
- Keep the Acode TerminalComponent integration behind runtime feature detection because its embedded xterm instance is not part of the documented public API.
- Bump plugin, package, and lockfile versions together.

## 0.1.110

- Add a Canvas View `WidgetType.toCanvas()` renderer for Flutter Material Icons and Material Symbols, drawing glyphs with their already-loaded font families instead of the editor's default text font.
- Preserve the existing DOM widget renderer and tooltip behavior for Acode's DOM renderer; keep the Canvas implementation isolated to the icon widget.
- Match the existing inline icon spacing and size, and derive the Canvas glyph color from the active editor theme.
- Bump plugin, package, and lockfile versions together.

## 0.1.109

- Request Dart Semantic Tokens immediately when the active editor URI changes; keep a short 100ms debounce for edits instead of the previous 240ms delay.
- Clear decorations and invalidate pending results on file switches so semantic marks from the previous tab cannot remain visible or be applied to the new document.
- Validate and decode token data in one pass, reuse mark decorations for repeated token type/modifier combinations, and skip decoration rebuilds when the same document receives identical token data.
- Keep full-token requests serialized per editor and preserve stale-response guards; no cross-file cache or document mutation is introduced.
- Bump plugin, package, and lockfile versions together.

## 0.1.108

- Reintroduce Dart Analysis Server Semantic Tokens as an additive CodeMirror decoration layer while keeping Acode's native Dart language mode intact.
- Negotiate Dart Analysis Server Semantic Tokens types/modifiers, request full tokens (no delta), and validate UTF-16 token ranges before rendering.
- Keep semantic rendering isolated from document state: no language-mode replacement, EditorState recreation, file/session mutation, or document-changing transactions.
- Preserve and map existing decorations during edits; discard stale responses and coalesce refreshes to avoid cross-document token application.
- Bump plugin, package, and lockfile versions together.

## 0.1.107

- Remove all LSP semantic-token highlighting and its CodeMirror renderer.
- Stop replacing Acode's native Dart language mode; restore native Dart syntax highlighting as the only syntax-coloring implementation.
- Keep Dart LSP language intelligence and Inlay Hints; remove only semantic syntax-highlighting capabilities and rendering.
- Bump plugin, package, and lockfile versions together.

## 0.1.106

- Remove forced `editorManager.reapplyActiveFile()` calls and delayed editor-state rebuilds from Dart mode switching. Let Acode's normal file lifecycle apply the invalidated language mode; do not force-recreate editor states during tab transitions or file loading.
- Keep Dart mode registration and cache invalidation, but do not manipulate the active document or its Session to refresh syntax highlighting.
- Bump plugin, package, and lockfile versions together.

## 0.1.105

- Guard active-editor language reapplication by verifying the CodeMirror document is the same document stored by the active file; never snapshot a previous tab's view into a newly selected file during Acode's switch transition.
- Retry active Dart language reapplication briefly after startup, tab switches, and file loads, stopping as soon as Acode's active view and file session are synchronized.
- Bump plugin, package, and lockfile versions together.

## 0.1.104

- Invalidate Acode's per-file language signature and cached preload when replacing the Dart mode under the unchanged `dart` language ID; the old native parser can no longer survive in a reused EditorState.
- Reapply the active Dart file through Acode's `editorManager.reapplyActiveFile()` without switching files, and reassert the LSP-only mode if a later file switch exposes an older loader.
- Bind semantic-token and Inlay Hints document URIs to the active pane's owning file, and reject stale editor/file combinations during tab transitions.
- Restore the original Dart mode and rebuild the active editor state when the plugin unloads.
- Bump plugin, package, and lockfile versions together.

## 0.1.103

- Use an empty CodeMirror `StreamLanguage` wrapped in `LanguageSupport` for Dart instead of an empty extension array. This keeps Acode's language facet satisfied without emitting syntax-highlight tokens, avoiding repeated language reconfiguration while preserving the `dart` LSP language ID.
- Bump plugin, package, and lockfile versions together.

## 0.1.102

- Replace Acode's Dart syntax mode with an empty CodeMirror language extension while preserving the canonical `dart` language ID, making LSP Semantic Tokens the primary and sole Dart syntax highlighter.
- Set LSP `augmentsSyntaxTokens` to false so Dart Analysis Server returns semantic tokens without assuming a separate syntax highlighter.
- Expand light/dark semantic-token styling to cover Dart strings, comments, numbers, operators, annotations, labels, symbols, and semantic modifiers.
- Restore Acode's original Dart mode when the plugin unloads.
- Bump plugin, package, and lockfile versions together.

## 0.1.101

- Replace the one-color semantic-token fallback with type- and modifier-aware Dart semantic highlighting; unclassified and placeholder tokens retain Acode's syntax colors.
- Advertise Dart Analysis Server's custom semantic token types and modifiers, and include privacy-safe per-type/modifier counts in the first response diagnostic.
- Keep nested syntax spans inheriting semantic colors only when a semantic category explicitly overrides the foreground.
- Bump plugin, package, and lockfile versions together.

## 0.1.98

- Keep semantic-token capability diagnostics to one record per editor session instead of repeating them after every document edit.
- Bump plugin, package, and lockfile versions together.

## 0.1.97

- Actually attach the semantic-token CodeMirror extension to Acode's active Dart editor with the supported `StateEffect.appendConfig` mechanism; Acode's LSP client manager does not automatically install server-provided `editorExtension` values.
- Re-attach safely after Dart file switches and editor-state restoration, using a state marker to prevent duplicate installation.
- Add low-noise lifecycle diagnostics for renderer attachment, Dart client discovery, semantic-token capability/legend, request failures, and the first rendered response; do not log source text or LSP payloads.
- Keep semantic-token client capability negotiation separate from editor-extension installation.
- Bump plugin, package, and lockfile versions together.

## 0.1.96

- Add Dart LSP semantic-token highlighting using the active Acode Dart client and Dart Analysis Server's full semantic-token response.
- Advertise semantic-token client capabilities and render token types/modifiers as CodeMirror marks layered over the existing syntax grammar.
- Keep ordinary syntax highlighting available while the LSP initializes; retry semantic-token discovery without blocking editor input.
- Refresh semantic tokens after document edits and map existing decorations during edits; discard stale responses after edits, file switches, or client replacement.
- Bump plugin, package, and lockfile versions together.

## 0.1.95

- Rework the sidebar hierarchy with explicit Project Status and Logs sections while retaining independent touch scrolling and selectable project details.
- Replace log-output full redraws on every event with prefix-checked incremental appends; filtered-out events update counts without touching selectable log text.
- Preserve scroll position when a filter requires a full redraw and keep automatic scrolling only when the viewer was already at the bottom.
- Validate persisted log records before loading, capture tagged DEBUG console messages, and bound individual log messages and module names.
- Bump plugin, package, and lockfile versions together.

## 0.1.94

- Stop probing Termux private HOME/PREFIX files through Acode SAF after the authenticated DSTerm read path; expected missing .dart_tool ancestor candidates no longer emit WARN logs.
- Cache successful and unsuccessful package-config lookups briefly to avoid repeating the same upward filesystem probes on editor refreshes; invalidate on Dart file and package-config events.
- Run Flutter icon metadata discovery only for active Dart files, not JS/TS or other workspace files.
- Demote the expected non-Dart-active-file/outside-Dart-package project state from WARN to INFO; retain WARN diagnostics for Dart files that genuinely fail project discovery.
- Bump plugin, package, and lockfile versions together.

## 0.1.93

- Remove the obsolete one-time migration that enabled Acode's native Inlay Hints for the Termux server; the plugin-owned renderer is now the sole renderer, avoiding duplicate decorations from a persisted native override.
- Remove the unused StateField import from the optimized renderer.
- Bump plugin, package, and lockfile versions together.

## 0.1.92

- Remove investigation-only Inlay Hints DOM/client polling and transport/editor instrumentation; keep normal LSP behavior free of diagnostic observers.
- Restore the Flutter icon inline-preview extension and reconnect its existing setting to the runtime lifecycle.
- Simplify Inlay Hints state: use the response effect directly to build decorations instead of maintaining a second per-edit hint-position StateField.
- Bound pending document-change history to 256 entries and discard responses for a document or LSP client that is no longer active.
- Bump plugin, package, and lockfile versions together.

## 0.1.91

- Replace Acode's native Inlay Hints renderer for the Termux Dart server with a plugin-owned copy adapted from Acode's MIT-licensed implementation.
- Use Acode's shared CodeMirror modules to avoid bundling duplicate CodeMirror state/view singletons.
- Map stored hint positions and existing decorations through every document change; map in-flight LSP results from the request snapshot into the current document and discard hints whose positions were deleted.
- Bump plugin, package, and lockfile versions together.

## 0.1.89

- Disable the Flutter icon CodeMirror extension entirely during Inlay Hints isolation; no icon-preview StateField, Compartment, or editor transactions are installed.
- Keep the existing icon-preview setting intact for restoration after the isolation test.
- Bump plugin, package, and lockfile versions together.

## 0.1.87

- Remove LSP transport method wrapping and listener unsubscribe/resubscribe instrumentation; transport diagnostics now observe active client state without intercepting messages or changing listener order.
- Bump plugin, package, and lockfile versions together.

## 0.1.86

- Remove all Inlay Hints request interception and the ClientManager extension-fetch hook; diagnostics now observe editor/client state and hint DOM mutations passively without changing LSP request timing or response values.
- Reduce passive client polling to 500ms and retain editor lifecycle snapshots.
- Bump plugin, package, and lockfile versions together.

## 0.1.85

- Remove per-document Inlay Hints request serialization and queued-request coalescing; forward each request directly to the existing LSP client while retaining diagnostics and stale-response checks.
- Bump plugin, package, and lockfile versions together.

## 0.1.84

- Add touch interaction for Flutter icon previews: tap an inline glyph to open its detailed preview and tap elsewhere to dismiss it.
- Preserve mouse hover behavior and prevent touch taps on preview glyphs from moving the editor cursor.
- Bump plugin, package, and lockfile versions together.

## 0.1.83

- Fix Flutter icon preview initialization: collect legacy decorations before installing the new StateField, avoiding a CodeMirror facet/field cyclic dependency.
- Preserve legacy icon positions across document edits while keeping migration deduplication outside StateField initialization.
- Append new log entries incrementally without replacing the entire log output, preserving scroll position during live updates.
- Flush pending debug logs synchronously when the plugin is destroyed so the final debounced batch is not lost.
- Bump plugin, package, and lockfile versions together.

## 0.1.82

- Use a per-plugin-instance identity for preview widgets so a reloaded plugin can recognize decorations retained by an earlier instance without mistaking its own widgets for legacy ones.
- Keep package, plugin, and lockfile versions synchronized.

## 0.1.80

- Keep the proven inline-flex icon preview rendering while adding a visual hover card with a larger glyph, full `Icons.*` / `Symbols.*` reference, font family, and Unicode code point.
- Position the hover card against the preview glyph and keep it inside the viewport; retain the accessible aria-label and avoid creating tooltip DOM for touch pointer events.
- Keep package, plugin, and lockfile versions synchronized.

## 0.1.79

- Restore the reliable inline-flex layout for Flutter icon glyphs while removing the decorative border/background that made previews look like duplicate boxed icons.
- Restore the native hover title with the icon reference, font family, and Unicode code point; remove the custom DOM tooltip that was unsuitable for touch-first Acode use.

## 0.1.78

- Remove the decorative box around inline Flutter icon previews so the editor shows only one unobtrusive glyph beside each `Icons.*` or `Symbols.*` reference.
- Replace the text-only native hover title with a visual tooltip containing a larger preview glyph, the full reference, font family, and Unicode code point.

## 0.1.77

- Improve inline previews for both Flutter `Icons.*` and `Symbols.*` references with a compact, theme-neutral glyph chip and richer accessible hover details (font family and Unicode code point).
- Recognize Material Symbols font families using either single- or double-quoted declarations and preserve the Outlined, Rounded, and Sharp variants.
- Ignore Dart line comments, nested block comments, and quoted/raw/triple-quoted strings when detecting icon references, preventing false previews in non-code text.

## 0.1.76

- Stop treating shell `test -r` as the file-read authority; attempt the bounded Base64 read directly so actual read errors are returned by the command.
- Separate non-regular-file detection from read failures and preserve the underlying Base64 command error in DSTerm diagnostics.
- Keep package, plugin manifest, and lockfile versions synchronized.

## 0.1.75

- Fix authenticated Termux file reads by validating canonical paths against the HOME reported by DSTerm and the canonical Termux PREFIX, rather than relying on shell HOME/PREFIX variables.
- Include silent-exec exit codes, timeout state, and bounded stdout/stderr details in file-read failures so command failures are diagnosable.
- Treat missing ancestor .dart_tool candidates as normal Pub Workspace lookup misses instead of repeatedly logging them as warnings.
- Keep package, plugin manifest, and lockfile versions synchronized.

## 0.1.74

- Read Flutter icon metadata and font assets from Termux HOME/PREFIX through the existing authenticated DSTerm command channel when Acode SAF cannot access Termux-private files.
- Restrict reads to canonical files under HOME/PREFIX and 4 MiB per file; keep Acode-granted SAF as a fallback for accessible files.
- Keep package, plugin manifest, and lockfile versions synchronized.

## 0.1.73

- Verify the DSTerm wire-protocol compatibility range and advertised LSP capability before starting a Dart LSP session; fail with an actionable message instead of using an incompatible daemon.
- Announce the plugin's supported DSTerm protocol level through the standard `X-DS-Protocol` request header.
- Keep package, plugin manifest, and lockfile versions synchronized.

## 0.1.72

- Remove the redundant DSTerm `/runtime/read-file` endpoint and its plugin client method; keep file access within Acode-granted SAF URIs rather than adding a parallel filesystem surface.
- Remove the unused first-generation SDK probe; retain the validated Termux PATH and version discovery flow through `/silent-exec`.
- Remove unused tooltip CSS that did not implement hover or completion previews.
- Keep package, plugin manifest, and lockfile versions synchronized.

## 0.1.71

- Prefer DSTerm's authenticated `/runtime/read-file` bridge for Flutter icon metadata and font assets, with Acode SAF as a fallback.
- Add binary-safe runtime file reads restricted to canonical files inside Termux HOME or PREFIX; the endpoint requires a configured loopback token and enforces the existing read-size limit.
- Fix malformed path-separator regular expressions that prevented TypeScript typechecking in 0.1.70.

## 0.1.70

- Fix icon metadata and font discovery on Android SAF by traversing directories with the exact child document URIs returned by Acode's `lsDir()`; never synthesize inaccessible sibling document URIs or fall back to Termux-private `file://` paths.
- Cache resolved SAF document URIs for the active workspace and expose actionable directory traversal / file read diagnostics.
- Bump plugin, package, manifest, and lockfile versions together.

## 0.1.69

- Add opt-in inline previews for Flutter `Icons.*` and `material_symbols_icons` `Symbols.*` references in Dart source using CodeMirror decorations; source text is never modified.
- Resolve icon codepoints and font files from the active Pub package configuration and Flutter SDK, and cache lookups for the current workspace.
- Keep inline rendering disabled by default and release loaded font resources when the plugin unloads.

## 0.1.68

- Add Dart format-on-save, enabled by default and configurable under Settings → Plugins → Termux Runtime.
- Request `textDocument/formatting` from the existing active `dart-termux` LSP client; no extra Dart process or LSP connection is created.
- Apply validated, non-overlapping LSP TextEdits to the existing CodeMirror document before calling Acode's original save/saveAs method.
- Skip stale responses if the editor view or document changes while formatting; enforce an 8-second formatting timeout.
- Formatting failures never block the normal file save. Save hooks are detached and original methods restored when files close or the plugin unloads.
- Bump plugin, package, manifest, and lockfile versions together.

## 0.1.67

- Retire the Jobians wslsp fallback entirely; DSTerm is now the only Runtime Provider transport for this plugin. Remove the obsolete opt-in switch and legacy localStorage route preference.
- Parse pubspec.yaml and analysis_options.yaml with a real YAML parser, correctly handling nested analyzer exclusions, dependency maps, SDK constraints, and Pub Workspace member lists.
- Match Dart-Code's package_config semantics when resolving the Flutter package's rootUri + packageUri, including root URIs without a trailing slash.
- Reuse SAF directory-entry URL/name resolution for package_config.json; preserve real packages named build while pruning generated build output, deduplicate queued folders, and enforce scan limits.
- Keep plugin, package, manifest, and lockfile versions synchronized.

## 0.1.66

- Fix the native plugin settings type mismatch that prevented the TypeScript typecheck from completing.
- Match the Acode Settings update signature, persist settings asynchronously, and remove legacy preferences only after the settings update succeeds.

## 0.1.65

- Move DSTerm route, loopback endpoint, security acknowledgements, and the verbose LSP logging preference from the Termux sidebar into Acode's native Settings → Plugins page.
- Keep the DSTerm token exclusively in Acode's encrypted plugin Secret Storage; the settings UI never reads back or displays the saved token and provides an explicit clear action.
- Persist non-secret runtime preferences through Acode plugin settings and migrate the previous route / header-redaction preferences on first load.
- Remove the DSTerm configuration and control-test panel from the sidebar; retain the Termux SDK discovery action alongside project status and useful runtime logs.
- Bump plugin, package, and lockfile versions together.

## 0.1.64

- Add a one-tap **复制关键日志** action that copies a compact, bounded diagnostic summary with lifecycle, LSP, Inlay, cancellation, warning, and error records while excluding source text and protocol payloads.
- Keep JSON-RPC request metadata briefly after completion so delayed responses can still be correlated with their original method; label unmatched responses explicitly.
- Classify expected LSP request cancellation and document-change responses (-32800 / -32801) as informational events instead of warnings.
- Bump plugin, package, and lockfile versions together.

## 0.1.63

- Wait for Acode to finish restoring the active Dart file and attach its EditorView before restarting LSP during plugin startup; avoid the silent no-op when `restartLsp()` runs while the file is still loading.
- Keep startup recovery active while Acode restores the editor, log readiness-state transitions, and cancel the pending wait cleanly when the plugin is unloaded.
- Guard explicit LSP restarts against unloaded or detached editor state so a no-op cannot be mistaken for a successful restart.
- Bump plugin, package, and lockfile versions together.

## 0.1.62

- Fix active Dart LSP startup and recovery on Acode builds that expose only the documented ClientManager.getActiveClients() API. Dispose matching ClientState instances through their dispose() method, then use editorManager.restartLsp() to trigger a fresh Runtime start and initialize handshake.
- Remove the unsupported clientManager.disposeServer() dependency from plugin startup, session recovery, and plugin shutdown.
- Wait for a replacement Dart ClientState and log its DSTerm Session ID before reporting restart success.
- Bump plugin, package, and lockfile versions together.

## 0.1.61

- Release any queued pre-initialize LSP messages only after Acode has processed the initialize response and sent its mandatory initialized notification.
- Bump plugin, package, and lockfile versions together.

## 0.1.60

- Install the Inlay request scheduler before reconfiguring an already-open Dart editor, ensuring the first native Inlay request is covered during plugin startup.
- Bump plugin, package, and lockfile versions together.

## 0.1.59

- Reconfigure an already-open Dart editor when the plugin registers its Runtime Provider, preventing a pre-existing ClientState from continuing on the old runtime until the file is reopened.
- Bump plugin, package, and lockfile versions together.

## 0.1.58

- Only restart the active editor after disposing Dart clients when a Dart file is actually active; do not disturb unrelated language servers during settings changes.
- Bump plugin, package, and lockfile versions together.

## 0.1.57

- Hook Acode's getExtensionsForFile lifecycle so the Inlay scheduler is installed after ClientState creation but before the native Inlay Hints extension can issue its first request.
- Bump plugin, package, and lockfile versions together.

## 0.1.56

- Pass the Acode LSP API into the Runtime Provider factory so automatic client restart and route changes can dispose the correct Dart clients.
- Bump plugin, package, and lockfile versions together.

## 0.1.55

- Recover the shared Dart LSP client when any Dart editor is active, not only the document that originally created the workspace client.
- Bump plugin, package, and lockfile versions together.

## 0.1.54

- Apply DSTerm route, endpoint, token, and local-access security changes to the active Dart LSP immediately by disposing the old Dart clients and asking Acode to initialize a fresh client.
- Keep wslsp/DSTerm route changes from leaving an old transport active until the user manually reopens a file.
- Bump plugin, package, and lockfile versions together.

## 0.1.53

- Dispose the affected Acode Dart server clients before calling restartLsp(), so a stale ClientState cannot be reused; automatically restart when its editor becomes active.
- Await Dart client disposal when the plugin unloads, and release queued Inlay request promises when their client is removed.
- Keep the DSTerm Session ID observable through Acode's wrapped transport, including safe pre-initialize Session replacement.
- Bump plugin, package, and lockfile versions together.

## 0.1.52

- Rebuild the Acode LSP client when the DSTerm server-side session expires; never attach an already-initialized client to a replacement Dart Analysis Server process.
- Gate outbound LSP traffic until the initialize response is received, preserve ordered bounded queuing, and fail closed when initialization is rejected, the server reports -32002, or the socket drops during an ambiguous initialize handshake.
- Serialize in-flight Inlay Hints requests per document and coalesce superseded queued requests, preventing viewport churn from piling up concurrent analysis requests.
- Restart the active Acode LSP client through editorManager.restartLsp() after a session becomes invalid, and log Runtime Provider start lifecycle context.
- Permit a replacement Session only when the old one expires before Acode has sent initialize; after initialization begins, require a full Client restart.
- Expose the active DSTerm Session ID in client and Inlay diagnostics so logs distinguish a real DSTerm transport from a stale or differently routed Dart client.
- Track multiple Dart clients independently in diagnostics and defer session recovery until the affected editor becomes active, then restart it automatically.
- Bump plugin, package, and lockfile versions together.

## 0.1.51

- Recover automatically when the DSTerm service itself restarts: if the previous LSP Session no longer exists, create a replacement Dart Analysis Server Session and reconnect Acode's existing transport.
- Keep reconnect attempts alive after the initial startup window until Acode disposes the transport, so restarting DSTerm later does not leave the editor permanently attached to a dead Session.
- Make LSP Session cleanup idempotent when DSTerm has already removed the Session.
- Classify normal LSP request cancellation and document-change responses as informational diagnostics; reduce routine pending-request warning noise.

## 0.1.50

- Bound both server-to-client and client-to-server reconnect buffers by message count and estimated bytes.
- Keep unsent server frames pending for replay on the next WebSocket connection instead of consuming and losing them on a failed send.

## 0.1.49

- Use Acode's custom LSP transport handle for DSTerm instead of the built-in one-shot WebSocket descriptor.
- Automatically reconnect transient WebSocket disconnects to the same Dart Analysis Server session, obtaining a fresh one-time ticket from `/lsp/reconnect`.
- Preserve outbound messages during reconnect with a bounded queue, surface queue overflow, and keep Acode-owned disposal responsible for terminating the process.

## 0.1.48

- Add an authenticated `/lsp/reconnect` client helper that requests a fresh session-scoped WebSocket ticket without starting a second Dart Analysis Server process.
- Keep the existing Acode-owned session disposal behavior; the reconnect helper is exposed for transport reconnection and does not override Acode's lifecycle.

## 0.1.47

- Record DSTerm LSP process-start and session-disposal durations to establish real startup and lifecycle timings.
- Make session disposal concurrency-safe and retryable: concurrent cleanup calls share one request, while failed cleanup can be retried instead of permanently marking the session disposed.
- Preserve Acode-owned LSP lifecycle semantics; this release does not yet keep Dart Analysis Server alive after its WebSocket disconnects.

## 0.1.46

- Bind DSTerm LSP process termination to Acode's runtime connection dispose hook, so replaced or closed LSP clients release their matching server-side session.
- Clean up the newly created DSTerm session if connection descriptor construction fails.

## 0.1.45

- Correct the diagnostics client registry type so removed-client cleanup can safely restore request wrappers and inspect connection state.

## 0.1.44

- Fix TypeScript errors in removed-client tracking and reuse the active-client snapshot for editor diagnostics.

## 0.1.43

- Restore the original LSP transport hooks and discard diagnostic pending-request state as soon as Acode removes/replaces a client, rather than retaining wrappers until plugin unload.
- Detach Inlay Hints request instrumentation from removed clients to prevent stale wrappers accumulating across client replacement.
- Serialize structured, circular, and Error-like diagnostic values without degrading ordinary error objects to `[object Object]`.

## 0.1.42

- Allow selecting multiple log modules at once instead of limiting module filtering to one scope.
- Keep severity filtering and text search composable with the selected module set.

## 0.1.41
- Persist the explicit acknowledgement that the DSTerm server redacts the `X-Dsterm-Loopback` header, so users do not need to re-confirm it whenever the settings panel or editor is reopened. The acknowledgement remains a user-controlled local preference; credentials continue to use Acode encrypted secret storage.
- Keep the acknowledgement unchecked unless the user explicitly confirms it.

## 0.1.40
- 增加 Dart LSP Server / Runtime 注册表快照，识别是否存在其他 Dart Server 抢先承载编辑器。
- 将活动 Dart LSP Client 发现信息提升为可见 INFO 日志。
- 项目状态卡显示所有活动 Dart LSP Server ID，避免只显示插件自有 Server 状态造成误判。

## 0.1.39
- 启用 DSTerm 时强制由 DSTerm Runtime 接管插件自有 Dart LSP；不再因 workspace 识别失败而让 Acode 静默选择其他 Runtime。
- DSTerm/Termux URI 映射失败时直接报错，阻止静默回退到 wslsp。
- 使用 Acode PluginContext 原生加密 Secret Storage 保存 DSTerm Token，跨插件/应用重启保留；不写入 localStorage。

## 0.1.38

- Persist only the non-secret DSTerm route preference so enabling DSTerm survives plugin/app restarts; authentication credentials remain memory-only and must be re-entered after restart.
- Never silently fall back to wslsp when DSTerm is enabled but its credentials or connection settings are missing; surface a clear configuration error instead.
- Record Runtime Provider registration and Dart server `canHandle` decisions in the plugin log, and retain those diagnostics instead of filtering them out.
- Use wslsp only when the DSTerm route is explicitly disabled.
- Bump plugin, package, and lockfile versions together.

## 0.1.37

- Explain that changing the experimental DSTerm route does not replace an already-running LSP connection and requires a new LSP start.
- Log the selected runtime route at each LSP start without exposing credentials or WebSocket tickets.
- Distinguish an intentionally disabled DSTerm route from an unconfigured route in diagnostics.
- Bump plugin, package, and lockfile versions together.

## 0.1.36

- Add an opt-in DSTerm LSP Runtime Provider route while retaining wslsp as the default fallback.
- Pass the Termux workspace directory and configured Dart command to DSTerm when creating an LSP session.
- Consume the short-lived, session-bound WebSocket ticket returned by authenticated `/lsp/start`; reject missing or malformed tickets and never log the ticket-bearing URL.
- Keep DSTerm credentials in transient plugin memory only, clear them when the plugin unloads, and require explicit acknowledgements for token logging and unauthenticated local access.
- Bump the plugin, package, and lockfile versions together.

## 0.1.35

- Add typed, authenticated DSTerm /lsp/start and /lsp/kill client operations with strict Session ID, response, and same-origin WebSocket path validation.
- Add a sidebar control-plane smoke test that starts and always attempts to stop a temporary Dart LSP process, without changing Acode's active LSP route or claiming WebSocket compatibility.
- Move connection and security settings into normal document flow; remove absolute positioning, overlay stacking, and overlay shadows so expanded settings cannot cover project details or logs.

## 0.1.34

- Correct malformed newline escapes introduced in the 0.1.33 UI-control styling changes; restore valid TypeScript syntax before running typecheck and build.

## 0.1.33

- Hide the connection-settings overlay completely while its disclosure is collapsed, preventing an invisible layer from intercepting taps.
- Apply compact sizing to the remaining LSP detailed-log checkbox.
- Give log filters, dropdown options, and toolbar buttons explicit theme-aware foreground and background colors instead of relying on Acode's bright default control styles.

## 0.1.32

- Keep the expanded connection settings overlay anchored inside the DSTerm panel so it remains visible within the sidebar's clipped layout.
- Use an inherited theme background fallback for the overlay rather than a fixed dark color, preserving readability across light and dark themes.

## 0.1.31

- Reduce native checkbox dimensions and apply the current theme accent color.
- Override the DSTerm action buttons' bright default fill with a transparent, theme-inheriting outlined treatment for dark and light themes.
- Render expanded connection settings as a bounded overlay above the sidebar content, so opening the disclosure no longer steals height from project details or the log viewer; the settings overlay scrolls independently when needed.

## 0.1.30

- Compact the DSTerm sidebar panel by collapsing connection credentials and safety acknowledgements into a disclosure while keeping SDK discovery visible.
- Rebalance the sidebar flex layout so project details can shrink and the log viewer receives the remaining height instead of being pushed below the viewport.
- Reduce mobile control widths and spacing while preserving independent touch scrolling.

## 0.1.29

- Fix SDK discovery marker casing: the shell probe now emits the uppercase Dart / Flutter marker names expected by the parser, so PATH-resolved executables are no longer incorrectly reported as missing.

## 0.1.28

- Add a dedicated DSTerm SDK discovery action that reads the actual Termux shell PATH and resolves Dart / Flutter with `command -v`.
- Validate discovered executables by running `dart --version` and `flutter --version --machine`; a path or executable bit alone is not treated as a valid SDK.
- Display Termux PATH, resolved executable paths, verified versions, and failure reasons in the SDK panel and active project card.
- Keep the command fixed and read-only, reuse the existing authenticated DSTerm HTTP client, and leave wslsp / Acode's LSP lifecycle unchanged.

## 0.1.27

- Fix the DSTerm sidebar panel DOM element type reported by TypeScript CI.
- Require explicit confirmation that the DSTerm server redacts `X-Dsterm-Loopback` before sending a token; the reviewed DSTerm source currently traces request headers.
- Keep the token in transient UI memory only and display the server-side header-logging risk prominently.

## 0.1.26

- Add a loopback-only DSTerm HTTP client with bounded `/status` and `/silent-exec` requests, response-shape validation, timeout handling, and explicit authentication.
- Add an experimental DSTerm sidebar panel for health checks and a fixed read-only Termux PATH / Dart / Flutter command probe.
- Keep the DSTerm token in transient UI memory only; require an explicit unsafe-mode acknowledgement before making unauthenticated requests.
- Do not change the existing wslsp LSP route; authenticated WebSocket compatibility remains a separate gate.

## 0.1.25

- Record the conditional decision to use DSTerm as the unified Termux-side command, LSP-session, and future PTY backend.
- Add a source/API compatibility spike documenting the DSTerm HTTP/LSP contracts, process lifecycle, authentication behavior, and a manual Termux HTTP smoke test.
- Keep the production LSP migration blocked until Acode can authenticate the DSTerm WebSocket upgrade safely; retain wslsp as the fallback.

## 0.1.24

- Match Dart-Code's shared Pub Workspace package-config lookup: read `.dart_tool/package_config.json` from the resolved workspace root, not the active member package.
- Resolve `.dart_tool` and `package_config.json` through Acode `lsDir()` entries and read the exact returned entry URL, avoiding unreliable synthesized SAF document URIs.
- Reuse the same package-config lookup for the project status card and Flutter SDK metadata discovery.

## 0.1.23

- Preserve Android WebView text selection in the project information card by reconciling detail rows in place instead of replacing all children on every project status update.
- Update only the LSP status row during polling, and skip the update entirely when the status has not changed. This prevents the 1.5-second LSP status timer from destroying active long-press selection handles.

## 0.1.22

- Make the project information card text selectable and add a dedicated **复制项目信息** action with clipboard fallback for Android WebViews.
- Tag project scan summaries with the scanner version and include bounded root-directory entry names plus pubspec-like filename counts. Match `pubspec.yaml` case-insensitively to distinguish an absent file from an entry-name/URI parsing mismatch.

## 0.1.21

- Read `pubspec.yaml` directly from the exact file URL returned by Acode's `lsDir()` entry instead of synthesizing a sibling SAF document URI. The scan now distinguishes listed pubspec entries, missing entry URLs, successful reads, empty files, and read failures.
- Detect `flutter.create` from the current directory listing and inspect Flutter SDK markers through the exact listed `bin` and `cache` directory URLs.
- Add Acode's documented `scroll` class to both the project information card and log output, while retaining explicit overflow and max-height constraints required for sidebar scrolling.

## 0.1.20

- Fix project metadata probes for nested SAF directories: keep using the original granted tree URI to construct sibling `pubspec.yaml` and marker-file URIs, while using each child entry URI only for directory enumeration.
- Extend the project scan summary with unavailable pubspec probe URI and discovered/empty pubspec counts, making silent URI-construction failures distinguishable from genuinely absent files.
- Fix the Termux sidebar layout for mobile: constrain the sidebar app and panel as flex containers, give the project information card its own touch-scrollable region, and give the log output an independently scrollable region with Android WebView momentum scrolling.

## 0.1.19

- Rebuild the sidebar log viewer with severity filtering (DEBUG/INFO/WARN/ERROR), module filtering, text search, scrollable selectable output, and copy-selected-or-filtered behavior.
- Make verbose LSP packet tracing opt-in; ordinary LSP traffic no longer floods INFO logs. Reduce client-manager polling from 250ms to 1500ms and demote routine transport snapshots to DEBUG.
- Reduce repeated project status logs and invalidate discovery cache only for workspace changes or relevant project metadata files.
- Fix project discovery when Acode directory entries omit `name`: derive the name from the entry URL/stat metadata.
- Search upward from the active Dart file (up to 12 ancestors) as well as downward from Acode workspace folders, covering projects opened as individual files or with incomplete workspace-folder metadata.
- Emit one bounded scan summary with roots, directory listing/read failures, entry-shape issues, discovered project paths, truncation state, and a small set of failure samples.
- Show actionable active-file/project-path diagnostics when a Dart file is outside all discovered packages.

## 0.1.18

- Replace active-file-only upward lookup with bounded breadth-first discovery from Acode workspace folders (depth 5, bounded directory count, and dependency/build-output exclusions).
- Split project discovery, Dart/Flutter classification, and project-local SDK validation into dedicated modules.
- Classify Flutter projects using Flutter SDK checkout markers and the `flutter.create` trigger, plus `flutter`, `flutter_test`, `flutter_goldens`, and `sky_engine` dependencies.
- Discover multiple Dart/Flutter projects, identify Pub Workspace roots for active members, and apply supported whole-folder `analysis_options.yaml` exclusions.
- Detect Bazel, Fuchsia, and Dart SDK repository markers in ancestor folders.
- Validate project-local Flutter/Dart SDK candidates, including FVM, `.flutter`, `vendor/flutter`, and Flutter paths referenced by `.dart_tool/package_config.json`.
- Cache completed workspace scans briefly and invalidate the cache on workspace and project metadata changes.
- Explicitly report that Termux PATH and configured SDK-command discovery remain pending a safe command channel; do not present unverified SDK paths as selected SDKs.

## 0.1.17

- Resolve Dart Pub Workspace roots instead of stopping at the first member package's `pubspec.yaml`.
- Follow `resolution: workspace` members upward to the nearest ancestor workspace root, including nested workspaces such as `packages/bilibili` with its own `bpi` member.
- Display workspace member patterns and inspect `.dart_tool/package_config.json` at the resolved workspace root.

## 0.1.16

- Add a Project Status section to the Termux sidebar, identifying the active Dart package or Flutter application from its `pubspec.yaml`.
- Display project name, project root, Dart/Flutter SDK constraints, dependency counts, `.dart_tool/package_config.json` presence, parsed package count, and active Dart LSP connection state.
- Detect project changes when the active file or Acode workspace folders change; refresh status after saving files.
- Read only project metadata through Acode's documented `fs` and `Url` APIs. No Termux shell commands, extra WebSocket connections, or source-file contents are used.


# Changelogs

## 0.1.100
- Ensure semantic-token foreground colors remain visible when CodeMirror syntax highlighting creates nested spans inside semantic marks.
- Extend the DOM probe to report the actual text-bearing descendant's computed color and its bounded ancestor style chain.
- Keep source text and token contents out of diagnostics.

## 0.1.99
- Serialize full-document Semantic Tokens requests per editor and coalesce document changes while a request is pending.
- Retry failed semantic-token requests with bounded exponential backoff, preserving existing decorations while recovering.
- Expand light/dark semantic-token styles to cover Dart Analysis Server token categories and provide a visible fallback style.
- Verify the first successful response at the CodeMirror DOM/computed-style layer so protocol success is not mistaken for visible highlighting.


## 0.1.15

- Trace active CodeMirror view identity and observe `EditorView.setState()` calls to identify EditorState restore/reset boundaries during tab switches.
- Observe effect-bearing `EditorView.dispatch()` calls with transaction metadata only (effect/change/selection presence and counts), avoiding per-keystroke log noise; never record transaction payloads or document text.
- Record editor DOM scroll events and viewport bounds to correlate user scrolling with subsequent Inlay Hints requests.
- Include stable per-runtime client instance IDs and the server's native Inlay Hints extension setting in LSP state diagnostics, so replacement clients are distinguishable even when server IDs and capabilities are unchanged.
- Keep all observations on the existing editor and LSP client; do not create another LSP connection or alter native Inlay Hints behavior.


## 0.1.14

- Correlate outgoing JSON-RPC requests with incoming responses using request IDs and record the original LSP method and elapsed time.
- Include JSON-RPC error codes and sanitized, 200-character error messages in transport diagnostics; never log error data, request parameters, or response payloads.
- Keep diagnostics on Acode's existing LSP transport; no second LSP connection or protocol-message modification is introduced.

 0.1.13

- Migrate the saved Acode per-server Inlay Hints override to `true` exactly once, because saved feature overrides take precedence over plugin manifest defaults.
- Persist the migration through Acode's public Settings API while preserving unrelated LSP and server settings.
- Record a plugin-scoped migration marker so later startups do not overwrite a user's subsequent choice to disable Inlay Hints.
- Report migration success or failure in the Termux debug console.


## 0.1.12

- Explicitly enable Acode's native Inlay Hints editor extension for the Termux Dart server; Acode defaults this extension to disabled unless `clientConfig.builtinExtensions.inlayHints` is true.
- Instrument the existing Acode LSP transport's `send` and receive path to log JSON-RPC message IDs/methods and result/error presence without recording message payloads.
- Poll the active client manager more frequently to catch short-lived client/transport replacements.
- Restore original transport methods and receive subscriptions when the plugin unloads.


## 0.1.11

- Add bounded inspection of the active Acode LSP client object graph to discover its WebSocket transport where exposed.
- Record WebSocket open/close/error events, outgoing/incoming frame metadata, ready state, buffered amount, and JSON-RPC method/ID metadata without logging document contents or full payloads.
- Track Inlay Hint requests that remain pending at 5s, 15s, and 30s, including concurrent pending counts, and log settlement.
- Restore wrapped WebSocket methods and remove diagnostic timers on plugin unload.


## 0.1.10

- Subscribe to Acode EditorManager file, tab, workspace, and update events rather than relying only on 500ms active-editor polling.
- Attach lifecycle listeners to open EditorFile tabs to record load, focus, blur, close, rename, save, and mode changes.
- Include active-tab and open-tab snapshots with file identity metadata; never capture document contents.
- Remove all event listeners when the plugin is unloaded.


## 0.1.9

- Guard native Inlay Hints responses against document/editor switches by filtering stale responses at the existing LSP client request boundary.
- Preserve Acode's native rendering and fail open when the active document URI cannot be verified.


## 0.1.8

- Add request/response snapshots with document URI, editor identity, document dimensions, and hint position summaries.
- Observe CodeMirror Inlay Hint DOM insertions/removals and active-editor changes to distinguish LSP responses from rendered decorations.
- Keep Inlay Hints request and rendering behavior unchanged; diagnostics only.


## 0.1.7

- Move the independent debug console into an Acode sidebar app; remove the floating button that overlapped the mobile QuickTools bar.
- Debounce local log persistence to reduce synchronous storage writes during frequent LSP activity.
- Add a staged roadmap for evolving the runtime toward Dart-Code / Flutter extension capabilities.


## 0.1.6

- Add an independent in-plugin debug console with bounded local storage, live viewing, copy, and clear actions.
- Replace the 15-second Inlay Hints popup with continuous LSP client and request/response diagnostics.
- Capture plugin-prefixed runtime console messages without relying on Acode private logging APIs.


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
