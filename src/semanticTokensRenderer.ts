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
];

const TOKEN_MODIFIERS = [
  "declaration", "definition", "readonly", "static", "deprecated",
  "abstract", "async", "modification", "documentation", "defaultLibrary",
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
  ): { decorations: any; count: number } {
    if (!data.length || data.length % 5 !== 0 ||
        !Array.isArray(legend.tokenTypes) || !Array.isArray(legend.tokenModifiers)) {
      return { decorations: Decoration.none, count: 0 };
    }

    const ranges: any[] = [];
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

      const type = tokenClassName(legend.tokenTypes[typeIndex]);
      const classes = ["cm-dart-semantic-token", `cm-dart-semantic-${type}`];
      for (let bit = 0; bit < legend.tokenModifiers.length && bit < 32; bit++) {
        if ((modifierBits & (1 << bit)) !== 0) {
          classes.push(`cm-dart-semantic-mod-${tokenClassName(legend.tokenModifiers[bit])}`);
        }
      }
      ranges.push(Decoration.mark({ class: classes.join(" ") }).range(from, to));
    }

    return {
      decorations: ranges.length ? RangeSet.of(ranges, true) : Decoration.none,
      count: ranges.length,
    };
  }

  const editorExtension = [
    ViewPlugin.fromClass(class {
      decorations = Decoration.none;
      timer: ReturnType<typeof setTimeout> | null = null;
      requestId = 0;
      revision = 0;
      destroyed = false;
      retryDelay = 900;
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

        const requestId = ++this.requestId;
        const snapshotDoc = this.editor.state.doc;
        const snapshotRevision = this.revision;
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
          this.retryDelay = 900;
          if (!this.hasLoggedFirstResponse) {
            this.hasLoggedFirstResponse = true;
            console.info("[Termux Runtime] Semantic-token response rendered", {
              tokenCount: response.data.length / 5,
              decorationCount: result.count,
              documentLength: snapshotDoc.length,
              documentLines: snapshotDoc.lines,
            });
          }
          this.lastStatus = "response-rendered";
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          this.reportStatus("request-error:" + message, "Dart semantic-token request failed", {
            error: message.slice(0, 240),
          });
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
      "&light .cm-dart-semantic-class, &light .cm-dart-semantic-type, &light .cm-dart-semantic-interface, &light .cm-dart-semantic-enum, &light .cm-dart-semantic-struct": { color: "#267f99" },
      "&light .cm-dart-semantic-function, &light .cm-dart-semantic-method": { color: "#795e26" },
      "&light .cm-dart-semantic-parameter": { color: "#001080" },
      "&light .cm-dart-semantic-property, &light .cm-dart-semantic-variable": { color: "#001080" },
      "&light .cm-dart-semantic-enum-member, &light .cm-dart-semantic-namespace": { color: "#267f99" },
      "&light .cm-dart-semantic-mod-readonly": { fontStyle: "italic" },
      "&light .cm-dart-semantic-mod-deprecated": { textDecoration: "line-through" },
      "&dark .cm-dart-semantic-class, &dark .cm-dart-semantic-type, &dark .cm-dart-semantic-interface, &dark .cm-dart-semantic-enum, &dark .cm-dart-semantic-struct": { color: "#4ec9b0" },
      "&dark .cm-dart-semantic-function, &dark .cm-dart-semantic-method": { color: "#dcdcaa" },
      "&dark .cm-dart-semantic-parameter": { color: "#9cdcfe" },
      "&dark .cm-dart-semantic-property, &dark .cm-dart-semantic-variable": { color: "#9cdcfe" },
      "&dark .cm-dart-semantic-enum-member, &dark .cm-dart-semantic-namespace": { color: "#4ec9b0" },
      "&dark .cm-dart-semantic-mod-readonly": { fontStyle: "italic" },
      "&dark .cm-dart-semantic-mod-deprecated": { textDecoration: "line-through" },
    }),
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
          augmentsSyntaxTokens: true,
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
    if (!editor || !extension.getDocumentUri(editor)) return;
    const attached = extension.attachToEditor(editor);
    if (attached) {
      console.info("[Termux Runtime] Semantic-token editor extension attached", {
        documentUri: extension.getDocumentUri(editor),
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
