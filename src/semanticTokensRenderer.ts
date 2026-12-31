/**
 * Dart Analysis Server Semantic Tokens renderer for Acode's shared CodeMirror 6.
 * Semantic marks augment Acode's native Dart grammar; they never replace a mode
 * or mutate document content / EditorState.
 */
type SemanticRendererOptions = {
  getActiveClients: () => any[];
  getDocumentUri: (view: any) => string | null;
  serverId?: string;
  waitForAnalysisComplete: (client: any, uri: string, source: string) => Promise<void>;
};
type SemanticTokenLegend = { tokenTypes: string[]; tokenModifiers: string[] };

// Acode may mount more than one CodeMirror view for the same workspace file.
// Share only in-flight requests for the same live LSP client + URI: completed
// data is deliberately not cached because the server document version changes
// independently of editor-view lifetimes.
const semanticTokenRequests = new WeakMap<object, Map<string, Promise<any>>>();

function requestSemanticTokens(client: any, uri: string): Promise<any> {
  let requests = semanticTokenRequests.get(client);
  if (!requests) {
    requests = new Map<string, Promise<any>>();
    semanticTokenRequests.set(client, requests);
  }
  const existing = requests.get(uri);
  if (existing) return existing;

  const request = Promise.resolve().then(() => {
    client.sync();
    return client.request("textDocument/semanticTokens/full", {
      textDocument: { uri },
    });
  });
  requests.set(uri, request);
  void request.finally(() => {
    if (requests?.get(uri) === request) requests.delete(uri);
  }).catch(() => { /* The caller handles the request rejection. */ });
  return request;
}

const TOKEN_TYPES = [
  "namespace", "type", "class", "enum", "interface", "struct", "typeParameter",
  "parameter", "variable", "property", "enumMember", "event", "function",
  "method", "macro", "keyword", "modifier", "comment", "string", "number",
  "regexp", "operator", "decorator", "label", "annotation", "boolean", "source",
];
const TOKEN_MODIFIERS = [
  "declaration", "definition", "readonly", "static", "deprecated", "abstract",
  "async", "modification", "documentation", "defaultLibrary", "annotation",
  "constructor", "control", "escape", "extension", "extensionType",
  "functionTypeAlias", "importPrefix", "instance", "interpolation", "label",
  "mixin", "source", "tearOff", "typeAlias", "void", "wildcard",
];

function semanticClassName(value: string): string {
  return value.replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .toLowerCase().replace(/[^a-z0-9-]/g, "-");
}
export function createTermuxSemanticTokensExtension(options: SemanticRendererOptions): any {
  const acodeApi = (globalThis as any).acode;
  const state = acodeApi?.require?.("@codemirror/state");
  const view = acodeApi?.require?.("@codemirror/view");
  if (!state?.StateEffect || !state?.RangeSet ||
      !view?.Decoration?.mark || !view?.ViewPlugin || !view?.EditorView) {
    throw new Error("Acode shared CodeMirror modules are unavailable; cannot install Dart Semantic Tokens.");
  }
  const { StateEffect, RangeSet } = state;
  const { Decoration, EditorView, ViewPlugin } = view;
  const setDecorations = StateEffect.define();

  function buildDecorations(doc: any, data: number[], legend: SemanticTokenLegend): any | null {
    if (!Array.isArray(data) || data.length % 5 !== 0 || data.length > 500_000) return null;
    if (!data.length) return Decoration.none;
    const ranges: any[] = [];
    const marks = new Map<string, any>();
    let lineNumber = 0;
    let character = 0;
    let previousEnd = -1;
    for (let index = 0; index < data.length; index += 5) {
      const deltaLine = data[index];
      const deltaStart = data[index + 1];
      const length = data[index + 2];
      const typeIndex = data[index + 3];
      const modifierBits = data[index + 4];
      // Validate in the decoding pass; avoid a separate full-array .every().
      if (!Number.isInteger(deltaLine) || deltaLine < 0 || deltaLine > 0xffffffff ||
          !Number.isInteger(deltaStart) || deltaStart < 0 || deltaStart > 0xffffffff ||
          !Number.isInteger(length) || length < 0 || length > 0xffffffff ||
          !Number.isInteger(typeIndex) || typeIndex < 0 || typeIndex > 0xffffffff ||
          !Number.isInteger(modifierBits) || modifierBits < 0 || modifierBits > 0xffffffff) {
        return null;
      }
      if (deltaLine > 0) {
        lineNumber += deltaLine;
        character = deltaStart;
      } else {
        character += deltaStart;
      }
      if (length === 0 || lineNumber >= doc.lines || typeIndex >= legend.tokenTypes.length) continue;
      // LSP positions and CodeMirror offsets both use UTF-16 code units.
      // Never clamp malformed tokens into a different source range.
      const line = doc.line(lineNumber + 1);
      if (character + length > line.length) continue;
      const from = line.from + character;
      const to = from + length;
      // Dart Analysis Server promises single-line, non-overlapping tokens.
      if (from < previousEnd || to > doc.length) continue;
      const key = typeIndex + ":" + modifierBits;
      let mark = marks.get(key);
      if (!mark) {
        const classes = [
          "cm-dart-semantic-token",
          "cm-dart-semantic-" + semanticClassName(legend.tokenTypes[typeIndex]),
        ];
        for (let bit = 0; bit < legend.tokenModifiers.length && bit < 32; bit++) {
          if (((modifierBits >>> bit) & 1) !== 0) {
            classes.push("cm-dart-semantic-mod-" + semanticClassName(legend.tokenModifiers[bit]));
          }
        }
        mark = Decoration.mark({ class: classes.join(" ") });
        marks.set(key, mark);
      }
      ranges.push(mark.range(from, to));
      previousEnd = to;
    }
    return ranges.length ? RangeSet.of(ranges, true) : Decoration.none;
  }

  const editorExtension = [
    ViewPlugin.fromClass(class {
      decorations = Decoration.none;
      timer: ReturnType<typeof setTimeout> | null = null;
      revision = 0;
      requestId = 0;
      documentUri: string | null;
      lastRenderedDoc: any = null;
      lastRenderedData: number[] | null = null;
      destroyed = false;
      requestInFlight = false;
      refreshAfterRequest = false;
      retryDelay = 1000;
      lastStatus = "";

      constructor(readonly editor: any) {
        this.documentUri = options.getDocumentUri(this.editor);
        this.schedule(0);
      }

      update(update: any): void {
        let received = false;
        let next: any = Decoration.none;
        for (const transaction of update.transactions) {
          for (const effect of transaction.effects) {
            if (effect.is(setDecorations)) {
              received = true;
              next = effect.value;
            }
          }
        }
        if (received) this.decorations = next;
        else if (update.docChanged) this.decorations = this.decorations.map(update.changes);

        const nextUri = options.getDocumentUri(this.editor);
        const uriChanged = nextUri !== this.documentUri;
        if (uriChanged) {
          this.documentUri = nextUri;
          this.revision++;
          this.requestId++;
          this.decorations = Decoration.none;
          this.lastRenderedDoc = null;
          this.lastRenderedData = null;
          // File switches are latency-sensitive: do not inherit edit debounce.
          this.schedule(0);
        } else if (update.docChanged) {
          this.revision++;
          this.lastRenderedDoc = null;
          this.lastRenderedData = null;
          this.schedule(100);
        }
      }

      schedule(delay = 100): void {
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
        const serverId = (options.serverId ?? "dart-termux").toLowerCase();
        try {
          const states = options.getActiveClients() ?? [];
          const match = states.find((candidate: any) => {
            const client = candidate?.client;
            if (String(candidate?.server?.id ?? "").toLowerCase() !== serverId ||
                !client?.connected || !client.serverCapabilities?.semanticTokensProvider) return false;
            const file = client.workspace?.getFile?.(uri);
            return !file?.getView || file.getView() === this.editor;
          });
          return match?.client ?? null;
        } catch {
          return null;
        }
      }

      hasSameRenderedData(doc: any, data: number[]): boolean {
        const previous = this.lastRenderedData;
        if (this.lastRenderedDoc !== doc || !previous || previous.length !== data.length) return false;
        for (let index = 0; index < data.length; index++) {
          if (previous[index] !== data[index]) return false;
        }
        return true;
      }

      reportOnce(key: string, message: string, details: Record<string, unknown> = {}): void {
        if (this.lastStatus === key) return;
        this.lastStatus = key;
        console.warn("[Termux Runtime] " + message, details);
      }

      async fetch(): Promise<void> {
        if (this.destroyed) return;
        const uri = options.getDocumentUri(this.editor);
        if (!uri) {
          this.schedule(this.retryDelay);
          return;
        }
        const client = this.findClient(uri);
        if (!client) {
          this.schedule(this.retryDelay);
          return;
        }
        const provider = client.serverCapabilities?.semanticTokensProvider;
        const legend = provider?.legend as SemanticTokenLegend | undefined;
        if (!provider?.full || !Array.isArray(legend?.tokenTypes) ||
            !Array.isArray(legend?.tokenModifiers) || legend.tokenTypes.length === 0) {
          this.reportOnce("provider-unavailable",
            "Dart LSP has not advertised a usable full Semantic Tokens provider", {
              fullSupported: !!provider?.full,
              tokenTypeCount: legend?.tokenTypes?.length ?? 0,
              tokenModifierCount: legend?.tokenModifiers?.length ?? 0,
            });
          this.schedule(this.retryDelay);
          return;
        }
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
          await options.waitForAnalysisComplete(client, uri, "Semantic Tokens");
          if (this.destroyed || requestId !== this.requestId ||
              snapshotRevision !== this.revision ||
              options.getDocumentUri(this.editor) !== uri) return;
          const response = await requestSemanticTokens(client, uri);
          if (this.destroyed || requestId !== this.requestId ||
              snapshotRevision !== this.revision ||
              options.getDocumentUri(this.editor) !== uri ||
              this.findClient(uri) !== client) return;

          const data = response == null ? [] :
            typeof response === "object" && Array.isArray((response as any).data)
              ? (response as { data: number[] }).data : null;
          if (data === null) {
            this.reportOnce("malformed-response", "Dart LSP returned malformed Semantic Tokens data");
            return;
          }
          if (this.hasSameRenderedData(snapshotDoc, data)) return;
          const decorations = buildDecorations(snapshotDoc, data, legend);
          if (decorations === null) {
            this.reportOnce("malformed-response", "Dart LSP returned malformed Semantic Tokens data");
            return;
          }
          this.lastRenderedDoc = snapshotDoc;
          this.lastRenderedData = data;
          // A private StateEffect refreshes decorations only; it carries no
          // document changes, selection changes, or EditorState replacement.
          this.editor.dispatch({ effects: setDecorations.of(decorations) });
          this.retryDelay = 1000;
          this.lastStatus = "rendered";
        } catch (error) {
          shouldRetry = true;
          const message = error instanceof Error ? error.message : String(error);
          this.reportOnce("request-error:" + message, "Dart Semantic Tokens request failed", {
            error: message.slice(0, 200),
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
      "&light .cm-dart-semantic-class, &light .cm-dart-semantic-class *, &light .cm-dart-semantic-type, &light .cm-dart-semantic-type *, &light .cm-dart-semantic-interface, &light .cm-dart-semantic-interface *, &light .cm-dart-semantic-enum, &light .cm-dart-semantic-enum *, &light .cm-dart-semantic-struct, &light .cm-dart-semantic-struct *, &light .cm-dart-semantic-type-parameter, &light .cm-dart-semantic-type-parameter *, &light .cm-dart-semantic-namespace, &light .cm-dart-semantic-namespace *": { color: "#267f99" },
      "&light .cm-dart-semantic-function, &light .cm-dart-semantic-function *, &light .cm-dart-semantic-method, &light .cm-dart-semantic-method *, &light .cm-dart-semantic-event, &light .cm-dart-semantic-event *, &light .cm-dart-semantic-macro, &light .cm-dart-semantic-macro *": { color: "#795e26" },
      "&light .cm-dart-semantic-parameter, &light .cm-dart-semantic-parameter *": { color: "#001080" },
      "&light .cm-dart-semantic-variable, &light .cm-dart-semantic-variable *": { color: "#0070c1" },
      "&light .cm-dart-semantic-property, &light .cm-dart-semantic-property *, &light .cm-dart-semantic-enum-member, &light .cm-dart-semantic-enum-member *": { color: "#af00db" },
      "&light .cm-dart-semantic-boolean, &light .cm-dart-semantic-boolean *, &light .cm-dart-semantic-number, &light .cm-dart-semantic-number *": { color: "#098658" },
      "&light .cm-dart-semantic-string, &light .cm-dart-semantic-string *": { color: "#a31515" },
      "&light .cm-dart-semantic-comment, &light .cm-dart-semantic-comment *": { color: "#008000", fontStyle: "italic" },
      "&light .cm-dart-semantic-regexp, &light .cm-dart-semantic-regexp *": { color: "#d16969" },
      "&light .cm-dart-semantic-keyword, &light .cm-dart-semantic-keyword *, &light .cm-dart-semantic-modifier, &light .cm-dart-semantic-modifier *": { color: "#0000ff" },
      "&light .cm-dart-semantic-operator, &light .cm-dart-semantic-operator *": { color: "#383838" },
      "&light .cm-dart-semantic-decorator, &light .cm-dart-semantic-decorator *, &light .cm-dart-semantic-annotation, &light .cm-dart-semantic-annotation *": { color: "#795e26", fontWeight: "600" },
      "&light .cm-dart-semantic-label, &light .cm-dart-semantic-label *": { color: "#267f99" },
      "&dark .cm-dart-semantic-class, &dark .cm-dart-semantic-class *, &dark .cm-dart-semantic-type, &dark .cm-dart-semantic-type *, &dark .cm-dart-semantic-interface, &dark .cm-dart-semantic-interface *, &dark .cm-dart-semantic-enum, &dark .cm-dart-semantic-enum *, &dark .cm-dart-semantic-struct, &dark .cm-dart-semantic-struct *, &dark .cm-dart-semantic-type-parameter, &dark .cm-dart-semantic-type-parameter *, &dark .cm-dart-semantic-namespace, &dark .cm-dart-semantic-namespace *": { color: "#4ec9b0" },
      "&dark .cm-dart-semantic-function, &dark .cm-dart-semantic-function *, &dark .cm-dart-semantic-method, &dark .cm-dart-semantic-method *, &dark .cm-dart-semantic-event, &dark .cm-dart-semantic-event *, &dark .cm-dart-semantic-macro, &dark .cm-dart-semantic-macro *": { color: "#dcdcaa" },
      "&dark .cm-dart-semantic-parameter, &dark .cm-dart-semantic-parameter *": { color: "#9cdcfe" },
      "&dark .cm-dart-semantic-variable, &dark .cm-dart-semantic-variable *": { color: "#4fc1ff" },
      "&dark .cm-dart-semantic-property, &dark .cm-dart-semantic-property *": { color: "#9cdcfe" },
      "&dark .cm-dart-semantic-enum-member, &dark .cm-dart-semantic-enum-member *, &dark .cm-dart-semantic-boolean, &dark .cm-dart-semantic-boolean *, &dark .cm-dart-semantic-number, &dark .cm-dart-semantic-number *": { color: "#b5cea8" },
      "&dark .cm-dart-semantic-string, &dark .cm-dart-semantic-string *": { color: "#ce9178" },
      "&dark .cm-dart-semantic-comment, &dark .cm-dart-semantic-comment *": { color: "#6a9955", fontStyle: "italic" },
      "&dark .cm-dart-semantic-regexp, &dark .cm-dart-semantic-regexp *": { color: "#d16969" },
      "&dark .cm-dart-semantic-keyword, &dark .cm-dart-semantic-keyword *, &dark .cm-dart-semantic-modifier, &dark .cm-dart-semantic-modifier *": { color: "#569cd6" },
      "&dark .cm-dart-semantic-operator, &dark .cm-dart-semantic-operator *": { color: "#d4d4d4" },
      "&dark .cm-dart-semantic-decorator, &dark .cm-dart-semantic-decorator *, &dark .cm-dart-semantic-annotation, &dark .cm-dart-semantic-annotation *": { color: "#dcdcaa", fontWeight: "600" },
      "&dark .cm-dart-semantic-label, &dark .cm-dart-semantic-label *": { color: "#4ec9b0" },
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
    }),
  ];

  return {
    clientCapabilities: {
      textDocument: {
        semanticTokens: {
          dynamicRegistration: false,
          requests: { range: true, full: { delta: false } },
          tokenTypes: TOKEN_TYPES,
          tokenModifiers: TOKEN_MODIFIERS,
          formats: ["relative"],
          overlappingTokenSupport: false,
          multilineTokenSupport: false,
          augmentsSyntaxTokens: true,
        },
      },
    },
    editorExtension,
  };
}
