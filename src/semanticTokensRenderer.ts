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
  return Array.isArray(data) && data.every(item =>
    Number.isInteger(item) && item >= 0 && item <= 0xffffffff);
}

export function createTermuxSemanticTokensExtension(options: SemanticRendererOptions): any {
  const acodeApi = (globalThis as any).acode;
  const state = acodeApi?.require?.("@codemirror/state");
  const view = acodeApi?.require?.("@codemirror/view");
  if (!state?.StateEffect || !state?.RangeSet || !state?.MapMode ||
      !view?.Decoration || !view?.ViewPlugin || !view?.EditorView) {
    throw new Error("Acode shared CodeMirror modules are unavailable; cannot install Dart semantic highlighting.");
  }

  const { StateEffect, RangeSet, MapMode } = state;
  const { Decoration, EditorView, ViewPlugin } = view;
  const setSemanticDecorations = StateEffect.define();

  function buildDecorations(doc: any, data: number[], legend: SemanticTokenLegend): any {
    if (!data.length || data.length % 5 !== 0 ||
        !Array.isArray(legend.tokenTypes) || !Array.isArray(legend.tokenModifiers)) {
      return Decoration.none;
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

    return ranges.length ? RangeSet.of(ranges, true) : Decoration.none;
  }

  const editorExtension = [
    ViewPlugin.fromClass(class {
      decorations = Decoration.none;
      timer: ReturnType<typeof setTimeout> | null = null;
      requestId = 0;
      revision = 0;
      destroyed = false;
      retryDelay = 900;

      constructor(readonly editor: any) {
        this.schedule(0);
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
        if (update.docChanged || update.viewportChanged) this.schedule();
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
          // The editor extension can be created before LSP initialization has
          // completed. Retry without blocking typing or creating another client.
          this.schedule(this.retryDelay);
          return;
        }

        const provider = client.serverCapabilities.semanticTokensProvider;
        const full = provider?.full;
        if (!full) return;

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
            // Empty data is a valid response; malformed payloads are ignored.
            return;
          }

          const legend = provider.legend as SemanticTokenLegend | undefined;
          if (!legend?.tokenTypes?.length || !Array.isArray(legend.tokenModifiers)) return;

          const decorations = buildDecorations(snapshotDoc, response.data, legend);
          this.editor.dispatch({ effects: setSemanticDecorations.of(decorations) });
          this.retryDelay = 900;
        } catch {
          // Semantic highlighting is optional; a failed request must never
          // interrupt editing, completion, diagnostics, or the normal grammar.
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

  return {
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
