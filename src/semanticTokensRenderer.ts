/**
 * Dart LSP semantic-token renderer for Acode's shared CodeMirror 6 runtime.
 *
 * Semantic tokens refine the editor's existing Dart syntax highlighting. The
 * ordinary syntax layer remains active while the Dart Analysis Server starts
 * and whenever semantic-token requests are unavailable.
 */
type SemanticRendererOptions = {
  getActiveClients: () => any[];
  getDocumentUri: (view: any) => string | null;
  serverId?: string;
};

type SemanticTokenLegend = {
  tokenTypes: string[];
  tokenModifiers: string[];
};

const TOKEN_TYPES = [
  "namespace", "type", "class", "enum", "interface", "struct",
  "typeParameter", "parameter", "variable", "property", "enumMember",
  "event", "function", "method", "macro", "keyword", "modifier",
  "comment", "string", "number", "regexp", "operator", "decorator",
  // Dart Analysis Server custom semantic token types.
  "annotation", "boolean", "label", "source",
];

const TOKEN_MODIFIERS = [
  "declaration", "definition", "readonly", "static", "deprecated",
  "abstract", "async", "modification", "documentation", "defaultLibrary",
  // Dart Analysis Server custom semantic token modifiers.
  "annotation", "control", "importPrefix", "label", "constructor",
  "wildcard", "escape", "interpolation", "instance", "void",
];

function tokenClassName(value: string): string {
  return value.replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .toLowerCase().replace(/[^a-z0-9-]/g, "-");
}

function isSemanticTokensResponse(value: unknown): value is { data: number[] } {
  if (!value || typeof value !== "object") return false;
  const data = (value as { data?: unknown }).data;
  return Array.isArray(data) && data.length % 5 === 0 && data.every(item =>
    Number.isInteger(item) && item >= 0 && item <= 0xffffffff);
}

export function createTermuxSemanticTokensExtension(options: SemanticRendererOptions): any {
  const acodeApi = (globalThis as any).acode;
  const state = acodeApi?.require?.("@codemirror/state");
  const view = acodeApi?.require?.("@codemirror/view");
  if (!state?.StateEffect || !state?.StateField || !state?.RangeSet ||
      !view?.Decoration || !view?.ViewPlugin || !view?.EditorView) {
    throw new Error("Acode shared CodeMirror modules are unavailable; cannot install Dart semantic highlighting.");
  }

  const { StateEffect, StateField, RangeSet } = state;
  const { Decoration, EditorView, ViewPlugin } = view;
  const setSemanticDecorations = StateEffect.define();
  const installedMarker = StateField.define({
    create: () => true,
    update: (value: boolean) => value,
  });

  function buildDecorations(
    doc: any,
    data: number[],
    legend: SemanticTokenLegend,
  ): {
    decorations: any;
    count: number;
    tokenTypeCounts: Record<string, number>;
    tokenModifierCounts: Record<string, number>;
  } {
    if (!data.length || data.length % 5 !== 0 ||
        !Array.isArray(legend.tokenTypes) || !Array.isArray(legend.tokenModifiers)) {
      return {
        decorations: Decoration.none,
        count: 0,
        tokenTypeCounts: {},
        tokenModifierCounts: {},
      };
    }

    const ranges: any[] = [];
    const tokenTypeCounts: Record<string, number> = {};
    const tokenModifierCounts: Record<string, number> = {};
    let lineNumber = 0;
    let character = 0;
    const tokenLimit = Math.min(data.length / 5, 100_000);

    for (let index = 0; index < tokenLimit * 5; index += 5) {
      const deltaLine = data[index];
      const deltaStart = data[index + 1];
      const length = data[index + 2];
      const typeIndex = data[index + 3];
      const modifierBits = data[index + 4];

      if (![deltaLine, deltaStart, length, typeIndex, modifierBits].every(Number.isInteger) ||
          deltaLine < 0 || deltaStart < 0 || length <= 0) continue;

      if (deltaLine > 0) {
        lineNumber += deltaLine;
        character = deltaStart;
      } else {
        character += deltaStart;
      }

      if (lineNumber < 0 || lineNumber >= doc.lines ||
          typeIndex < 0 || typeIndex >= legend.tokenTypes.length) continue;

      const line = doc.line(lineNumber + 1);
      const from = line.from + character;
      const to = Math.min(line.to, from + length);
      if (from < line.from || from >= line.to || to <= from || to > doc.length) continue;

      const tokenType = legend.tokenTypes[typeIndex];
      const type = tokenClassName(tokenType);
      tokenTypeCounts[tokenType] = (tokenTypeCounts[tokenType] ?? 0) + 1;
      const classes = ["cm-dart-semantic-token", `cm-dart-semantic-${type}`];
      for (let bit = 0; bit < legend.tokenModifiers.length && bit < 32; bit++) {
        if ((modifierBits & (1 << bit)) !== 0) {
          const modifier = legend.tokenModifiers[bit];
          tokenModifierCounts[modifier] = (tokenModifierCounts[modifier] ?? 0) + 1;
          classes.push(`cm-dart-semantic-mod-${tokenClassName(modifier)}`);
        }
      }
      ranges.push(Decoration.mark({ class: classes.join(" ") }).range(from, to));
    }

    return {
      decorations: ranges.length ? RangeSet.of(ranges, true) : Decoration.none,
      count: ranges.length,
      tokenTypeCounts,
      tokenModifierCounts,
    };
  }

  const editorExtension = [
    ViewPlugin.fromClass(class {
      decorations = Decoration.none;
      timer: ReturnType<typeof setTimeout> | null = null;
      requestId = 0;
      revision = 0;
      destroyed = false;
      retryDelay = 1000;
      requestInFlight = false;
      refreshAfterRequest = false;
      lastStatus = "";
      hasLoggedProvider = false;
      hasLoggedFirstResponse = false;

      constructor(readonly editor: any) {
        console.info("[Termux Runtime] Semantic-token renderer started", {
          documentLength: editor.state.doc.length,
          documentLines: editor.state.doc.lines,
        });
        this.schedule(0);
      }

      reportStatus(key: string, message: string, details: Record<string, unknown> = {}): void {
        if (this.lastStatus === key) return;
        this.lastStatus = key;
        console.info("[Termux Runtime] " + message, details);
      }

      update(update: any): void {
        let receivedDecorations = false;
        let nextDecorations: any = Decoration.none;
        for (const transaction of update.transactions) {
          for (const effect of transaction.effects) {
            if (effect.is(setSemanticDecorations)) {
              receivedDecorations = true;
              nextDecorations = effect.value;
            }
          }
        }

        if (receivedDecorations) {
          this.decorations = nextDecorations;
        } else if (update.docChanged) {
          // Keep existing token positions aligned while a fresh semantic
          // response is being computed for the changed document.
          this.decorations = this.decorations.map(update.changes);
        }

        if (update.docChanged) this.revision++;
        if (update.docChanged) this.schedule();
      }

      schedule(delay = 220): void {
        if (this.destroyed) return;
        if (this.requestInFlight) {
          this.refreshAfterRequest = true;
          return;
        }
        if (this.timer) clearTimeout(this.timer);
        this.timer = setTimeout(() => {
          this.timer = null;
          void this.fetch();
        }, delay);
      }

      findClient(uri: string): any | null {
        const serverId = options.serverId ?? "dart-termux";
        try {
          const states = options.getActiveClients() ?? [];
          const state = states.find((candidate: any) => {
            const client = candidate?.client;
            if (candidate?.server?.id !== serverId || !client?.connected ||
                !client.serverCapabilities?.semanticTokensProvider) return false;
            const file = client.workspace?.getFile?.(uri);
            return !file?.getView || file.getView() === this.editor;
          });
          return state?.client ?? null;
        } catch {
          return null;
        }
      }

      async fetch(): Promise<void> {
        if (this.destroyed) return;
        const uri = options.getDocumentUri(this.editor);
        if (!uri) return;

        const client = this.findClient(uri);
        if (!client) {
          const states = options.getActiveClients() ?? [];
          const ownState = states.find((candidate: any) =>
            candidate?.server?.id === (options.serverId ?? "dart-termux")
          );
          const provider = ownState?.client?.serverCapabilities?.semanticTokensProvider;
          const reason = !ownState ? "client-not-created"
            : !ownState.client?.connected ? "client-not-connected"
            : !provider ? "provider-not-advertised"
            : "client-not-attached-to-editor";
          this.reportStatus(reason, "Semantic-token renderer is waiting for a usable Dart LSP client", {
            activeClientCount: states.length,
            matchingClient: !!ownState,
            connected: !!ownState?.client?.connected,
            providerAdvertised: !!provider,
            documentUri: uri,
          });
          // The editor extension can be created before LSP initialization has
          // completed. Retry without blocking typing or creating another client.
          this.schedule(this.retryDelay);
          return;
        }

        const provider = client.serverCapabilities.semanticTokensProvider;
        const full = provider?.full;
        const legend = provider?.legend as SemanticTokenLegend | undefined;
        if (!full) {
          this.reportStatus("full-request-unsupported", "Dart LSP does not advertise full semantic-token requests", {
            providerType: typeof provider,
            fullRequest: full ?? null,
            rangeRequest: provider?.range ?? null,
          });
          return;
        }
        if (!legend?.tokenTypes?.length || !Array.isArray(legend.tokenModifiers)) {
          this.reportStatus("legend-invalid", "Dart LSP semantic-token legend is missing or invalid", {
            tokenTypeCount: legend?.tokenTypes?.length ?? 0,
            tokenModifierCount: legend?.tokenModifiers?.length ?? 0,
          });
          return;
        }
        if (!this.hasLoggedProvider) {
          this.hasLoggedProvider = true;
          console.info("[Termux Runtime] Dart LSP semantic-token capability detected", {
            fullRequest: typeof full === "object" ? ("delta" in full ? "delta" : "full") : full,
            tokenTypeCount: legend.tokenTypes.length,
            tokenModifierCount: legend.tokenModifiers.length,
          });
        }

        // Acode's request timeout is relatively long. Do not let rapid edits
        // queue multiple full-document requests behind one another.
        if (this.requestInFlight) {
          this.refreshAfterRequest = true;
          return;
        }
        this.requestInFlight = true;
        this.refreshAfterRequest = false;
        const requestId = ++this.requestId;
        const snapshotDoc = this.editor.state.doc;
        const snapshotRevision = this.revision;
        let shouldRetry = false;
        try {
          client.sync();
          const response = await client.request("textDocument/semanticTokens/full", {
            textDocument: { uri },
          });

          if (this.destroyed || requestId !== this.requestId ||
              snapshotRevision !== this.revision ||
              options.getDocumentUri(this.editor) !== uri ||
              this.findClient(uri) !== client) {
            return;
          }

          if (!isSemanticTokensResponse(response)) {
            this.reportStatus("malformed-response", "Dart LSP returned an invalid semantic-token response", {
              responseType: response === null ? "null" : typeof response,
            });
            return;
          }

          const result = buildDecorations(snapshotDoc, response.data, legend);
          this.editor.dispatch({ effects: setSemanticDecorations.of(result.decorations) });
          this.retryDelay = 1000;
          if (!this.hasLoggedFirstResponse) {
            this.hasLoggedFirstResponse = true;
            console.info("[Termux Runtime] Semantic-token response applied to CodeMirror", {
              tokenCount: response.data.length / 5,
              decorationCount: result.count,
              tokenTypeCounts: result.tokenTypeCounts,
              tokenModifierCounts: result.tokenModifierCounts,
              documentLength: snapshotDoc.length,
              documentLines: snapshotDoc.lines,
            });
            // Verify that CodeMirror actually emitted the decorated spans and
            // that the browser computed a visible foreground color.
            setTimeout(() => {
              if (this.destroyed) return;
              try {
                const element = this.editor.dom?.querySelector?.(".cm-dart-semantic-token");
                const walker = element?.ownerDocument?.createTreeWalker?.(element, 4);
                const textNode = walker?.nextNode?.() as Text | null;
                const textElement = textNode?.parentElement ?? null;
                const ancestorStyles: Array<{ tag: string; classes: string; color: string }> = [];
                let current = textElement;
                while (current && element?.contains(current) && ancestorStyles.length < 6) {
                  const currentStyle = typeof getComputedStyle === "function"
                    ? getComputedStyle(current)
                    : null;
                  ancestorStyles.push({
                    tag: current.tagName.toLowerCase(),
                    classes: current.className?.toString?.().slice(0, 180) ?? "",
                    color: currentStyle?.color ?? "",
                  });
                  if (current === element) break;
                  current = current.parentElement;
                }
                const style = element && typeof getComputedStyle === "function"
                  ? getComputedStyle(element)
                  : null;
                const textStyle = textElement && typeof getComputedStyle === "function"
                  ? getComputedStyle(textElement)
                  : null;
                console.info("[Termux Runtime] Semantic-token DOM visibility probe", {
                  spanFound: !!element,
                  classNames: element?.className?.toString?.().slice(0, 240) ?? null,
                  computedColor: style?.color ?? null,
                  textElementFound: !!textElement,
                  textElementClasses: textElement?.className?.toString?.().slice(0, 180) ?? null,
                  textComputedColor: textStyle?.color ?? null,
                  ancestorStyles,
                  computedOpacity: textStyle?.opacity ?? style?.opacity ?? null,
                  editorThemeClasses: this.editor.dom?.className?.toString?.().slice(0, 160) ?? null,
                });
              } catch (error) {
                console.warn("[Termux Runtime] Semantic-token DOM visibility probe failed", {
                  error: error instanceof Error ? error.message.slice(0, 160) : String(error).slice(0, 160),
                });
              }
            }, 0);
          }
          this.lastStatus = "response-rendered";
        } catch (error) {
          shouldRetry = true;
          const message = error instanceof Error ? error.message : String(error);
          this.reportStatus("request-error:" + message, "Dart semantic-token request failed", {
            error: message.slice(0, 240),
            retryInMs: this.retryDelay,
          });
        } finally {
          this.requestInFlight = false;
          if (this.destroyed) return;
          if (this.refreshAfterRequest || snapshotRevision !== this.revision) {
            this.refreshAfterRequest = false;
            this.schedule(0);
          } else if (shouldRetry) {
            const delay = this.retryDelay;
            this.retryDelay = Math.min(this.retryDelay * 2, 8000);
            this.schedule(delay);
          }
        }
      }

      destroy(): void {
        this.destroyed = true;
        this.requestId++;
        if (this.timer) clearTimeout(this.timer);
        this.timer = null;
      }
    }, { decorations: (plugin: any) => plugin.decorations }),

    EditorView.baseTheme({
      ".cm-dart-semantic-token": { fontWeight: "inherit" },
      "&light .cm-dart-semantic-class, &light .cm-dart-semantic-type, &light .cm-dart-semantic-interface, &light .cm-dart-semantic-enum, &light .cm-dart-semantic-struct, &light .cm-dart-semantic-type-parameter, &light .cm-dart-semantic-namespace": { color: "#267f99" },
      "&light .cm-dart-semantic-function, &light .cm-dart-semantic-method, &light .cm-dart-semantic-event, &light .cm-dart-semantic-macro": { color: "#795e26" },
      "&light .cm-dart-semantic-parameter": { color: "#001080" },
      "&light .cm-dart-semantic-variable": { color: "#0070c1" },
      "&light .cm-dart-semantic-property, &light .cm-dart-semantic-enum-member": { color: "#af00db" },
      "&light .cm-dart-semantic-boolean, &light .cm-dart-semantic-number": { color: "#098658" },
      "&light .cm-dart-semantic-string": { color: "#a31515" },
      "&light .cm-dart-semantic-comment": { color: "#008000", fontStyle: "italic" },
      "&light .cm-dart-semantic-regexp": { color: "#d16969" },
      "&light .cm-dart-semantic-keyword, &light .cm-dart-semantic-modifier": { color: "#0000ff" },
      "&light .cm-dart-semantic-operator": { color: "#383838" },
      "&light .cm-dart-semantic-decorator, &light .cm-dart-semantic-annotation": { color: "#795e26", fontWeight: "600" },
      "&light .cm-dart-semantic-label": { color: "#267f99" },
      "&dark .cm-dart-semantic-class, &dark .cm-dart-semantic-type, &dark .cm-dart-semantic-interface, &dark .cm-dart-semantic-enum, &dark .cm-dart-semantic-struct, &dark .cm-dart-semantic-type-parameter, &dark .cm-dart-semantic-namespace": { color: "#4ec9b0" },
      "&dark .cm-dart-semantic-function, &dark .cm-dart-semantic-method, &dark .cm-dart-semantic-event, &dark .cm-dart-semantic-macro": { color: "#dcdcaa" },
      "&dark .cm-dart-semantic-parameter": { color: "#9cdcfe" },
      "&dark .cm-dart-semantic-variable": { color: "#4fc1ff" },
      "&dark .cm-dart-semantic-property": { color: "#9cdcfe" },
      "&dark .cm-dart-semantic-enum-member, &dark .cm-dart-semantic-boolean, &dark .cm-dart-semantic-number": { color: "#b5cea8" },
      "&dark .cm-dart-semantic-string": { color: "#ce9178" },
      "&dark .cm-dart-semantic-comment": { color: "#6a9955", fontStyle: "italic" },
      "&dark .cm-dart-semantic-regexp": { color: "#d16969" },
      "&dark .cm-dart-semantic-keyword, &dark .cm-dart-semantic-modifier": { color: "#569cd6" },
      "&dark .cm-dart-semantic-operator": { color: "#d4d4d4" },
      "&dark .cm-dart-semantic-decorator, &dark .cm-dart-semantic-annotation": { color: "#dcdcaa", fontWeight: "600" },
      "&dark .cm-dart-semantic-label": { color: "#4ec9b0" },
      "&light .cm-dart-semantic-mod-declaration, &light .cm-dart-semantic-mod-definition, &light .cm-dart-semantic-mod-static, &dark .cm-dart-semantic-mod-declaration, &dark .cm-dart-semantic-mod-definition, &dark .cm-dart-semantic-mod-static": { fontWeight: "600" },
      "&light .cm-dart-semantic-mod-readonly, &light .cm-dart-semantic-mod-abstract, &light .cm-dart-semantic-mod-async, &dark .cm-dart-semantic-mod-readonly, &dark .cm-dart-semantic-mod-abstract, &dark .cm-dart-semantic-mod-async": { fontStyle: "italic" },
      "&light .cm-dart-semantic-mod-deprecated, &dark .cm-dart-semantic-mod-deprecated": { textDecoration: "line-through" },
      "&light .cm-dart-semantic-mod-constructor": { color: "#267f99", fontWeight: "600" },
      "&dark .cm-dart-semantic-mod-constructor": { color: "#4ec9b0", fontWeight: "600" },
      "&light .cm-dart-semantic-mod-control, &light .cm-dart-semantic-mod-void": { color: "#0000ff" },
      "&dark .cm-dart-semantic-mod-control, &dark .cm-dart-semantic-mod-void": { color: "#569cd6" },
      "&light .cm-dart-semantic-mod-annotation, &dark .cm-dart-semantic-mod-annotation": { fontWeight: "600" },
      "&light .cm-dart-semantic-mod-import-prefix": { color: "#267f99" },
      "&dark .cm-dart-semantic-mod-import-prefix": { color: "#4ec9b0" },
      "&light .cm-dart-semantic-mod-escape": { color: "#d16969", fontWeight: "600" },
      "&dark .cm-dart-semantic-mod-escape": { color: "#d7ba7d", fontWeight: "600" },
      "&light .cm-dart-semantic-mod-interpolation": { color: "#795e26" },
      "&dark .cm-dart-semantic-mod-interpolation": { color: "#dcdcaa" },
      "&light .cm-dart-semantic-mod-wildcard, &dark .cm-dart-semantic-mod-wildcard": { opacity: "0.72" },
    }),,
  ];

  const attachToEditor = (editor: any): boolean => {
    if (!editor?.state || typeof editor.dispatch !== "function") return false;
    try {
      if (editor.state.field(installedMarker, false)) return false;
      editor.dispatch({
        effects: StateEffect.appendConfig.of([installedMarker, editorExtension]),
      });
      return true;
    } catch (error) {
      console.error("[Termux Runtime] Could not attach semantic-token editor extension", {
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  };

  return {
    attachToEditor,
    getDocumentUri: options.getDocumentUri,
    clientCapabilities: {
      textDocument: {
        semanticTokens: {
          dynamicRegistration: false,
          requests: { range: false, full: { delta: false } },
          tokenTypes: TOKEN_TYPES,
          tokenModifiers: TOKEN_MODIFIERS,
          formats: ["relative"],
          overlappingTokenSupport: true,
          multilineTokenSupport: false,
          augmentsSyntaxTokens: false,
        },
      },
    },
    editorExtension,
  };
}


/**
 * Install the CodeMirror renderer on Acode's active Dart editor.
 *
 * Acode's LspClientManager consumes clientCapabilities from server extensions,
 * but does not forward a server extension's editorExtension into the editor
 * state. Attach it through CodeMirror's supported appendConfig effect instead.
 * Re-check after file switches and editor state restoration because Acode
 * replaces EditorState when changing tabs.
 */
export function startTermuxSemanticTokensEditorExtension(extension: {
  attachToEditor: (editor: any) => boolean;
  getDocumentUri: (editor: any) => string | null;
}): () => void {
  const manager = (globalThis as any).editorManager;
  if (!manager) {
    console.error("[Termux Runtime] Cannot install semantic-token renderer: editorManager is unavailable");
    return () => {};
  }

  let disposed = false;
  const attach = (): void => {
    if (disposed) return;

    const editor = manager.editor;
    const pane = manager.activePane;
    const file = pane?.activeFile ?? manager.activeFile;
    if (!editor || !file || file.type !== "editor" || file.loading || file.loaded === false) return;
    if (pane?.editor && pane.editor !== editor) return;
    if (pane?.activeFile?.id && pane.activeFile.id !== file.id) return;
    if (manager.activeFile?.id && manager.activeFile.id !== file.id) return;

    // Re-check after reading the active file: an event callback may have been
    // queued for the previous tab while Acode is applying the next EditorState.
    const documentUri = extension.getDocumentUri(editor);
    if (!documentUri || manager.editor !== editor ||
        manager.activeFile?.id !== file.id ||
        manager.activePane?.activeFile?.id !== file.id) return;

    const attached = extension.attachToEditor(editor);
    if (attached) {
      console.info("[Termux Runtime] Semantic-token editor extension attached", {
        documentUri,
        documentLength: editor.state.doc.length,
      });
    }
  };
  const scheduleAttach = (): void => {
    setTimeout(attach, 0);
    setTimeout(attach, 120);
  };

  manager.on?.("switch-file", scheduleAttach);
  manager.on?.("file-loaded", scheduleAttach);
  // Acode may restore a cached EditorState without emitting a second
  // file-loaded event. The marker field makes these checks inexpensive:
  // appendConfig is dispatched only when the current state lacks the renderer.
  const timer = setInterval(attach, 900);
  scheduleAttach();

  return () => {
    disposed = true;
    clearInterval(timer);
    manager.off?.("switch-file", scheduleAttach);
    manager.off?.("file-loaded", scheduleAttach);
  };
}
