/**
 * LSP CodeLens renderer for Acode's shared CodeMirror 6 editor.
 *
 * The language server owns the meaning and commands of each lens. This module
 * only requests, resolves, and renders standard LSP CodeLens items; it does
 * not infer Dart symbols or implement language-specific analysis.
 */
type CodeLensOptions = {
  getActiveClients: () => any[];
  getDocumentUri: (view: any) => string | null;
  getOutline: (uri: string) => any | null;
  invalidateOutline: (uri: string) => void;
  subscribeOutline: (listener: (uri: string) => void) => () => void;
  executeLocalCommand: (command: string, args: unknown[]) => Promise<void>;
  onCommandStart?: (title: string) => void;
  onCommandError?: (error: unknown) => void;
  serverId?: string;
};

type LspCodeLens = {
  range: { start: { line: number; character: number }; end: { line: number; character: number } };
  command?: { title: string; command: string; arguments?: unknown[] };
  data?: unknown;
};

const MAX_CODE_LENSES = 500;
const MAX_COMMAND_TITLE_LENGTH = 300;

export function createTermuxCodeLensExtension(options: CodeLensOptions): any {
  const acodeApi = (globalThis as any).acode;
  const state = acodeApi?.require?.("@codemirror/state");
  const view = acodeApi?.require?.("@codemirror/view");
  if (!state?.StateEffect || !state?.RangeSet ||
      !view?.Decoration?.widget || !view?.ViewPlugin ||
      !view?.WidgetType || !view?.EditorView) {
    throw new Error("Acode shared CodeMirror modules are unavailable; cannot install Dart CodeLens.");
  }

  const { StateEffect, RangeSet } = state;
  const { Decoration, EditorView, ViewPlugin, WidgetType } = view;
  const setDecorations = StateEffect.define();

  function validPosition(doc: any, position: any): number | null {
    if (!position || !Number.isInteger(position.line) ||
        !Number.isInteger(position.character) ||
        position.line < 0 || position.character < 0 ||
        position.line >= doc.lines) return null;
    const line = doc.line(position.line + 1);
    if (position.character > line.length) return null;
    return line.from + position.character;
  }

  function commandKey(item: LspCodeLens): string {
    const command = item.command;
    if (!command) return "";
    try {
      return JSON.stringify([command.title, command.command, command.arguments ?? []]);
    } catch {
      return command.command + ":" + command.title;
    }
  }

  class CodeLensWidget extends WidgetType {
    constructor(
      readonly title: string,
      readonly command: string,
      readonly args: unknown[],
      readonly execute: (command: string, args: unknown[]) => Promise<void>,
      readonly identity: string,
    ) { super(); }

    eq(other: CodeLensWidget): boolean {
      return this.identity === other.identity && this.title === other.title;
    }

    toDOM(): HTMLDivElement {
      const wrapper = document.createElement("div");
      wrapper.className = "cm-dart-code-lens-row";
      const button = document.createElement("button");
      button.type = "button";
      button.className = "cm-dart-code-lens";
      button.textContent = this.title;
      button.title = this.title;
      button.setAttribute("aria-label", this.title);
      button.addEventListener("click", event => {
        event.preventDefault();
        event.stopPropagation();
        button.disabled = true;
        options.onCommandStart?.(this.title);
        void this.execute(this.command, this.args).catch(error => {
          console.error("[Termux Runtime] CodeLens command failed", {
            command: this.command,
            error: error instanceof Error ? error.message : String(error),
          });
          options.onCommandError?.(error);
        }).finally(() => {
          if (button.isConnected) button.disabled = false;
        });
      });
      wrapper.append(button);
      return wrapper;
    }

    ignoreEvent(): boolean { return true; }
  }

  function buildDecorations(doc: any, items: LspCodeLens[], execute: CodeLensWidget["execute"]): any | null {
    if (!Array.isArray(items)) return null;
    const ranges: any[] = [];
    const seen = new Set<string>();

    for (const item of items.slice(0, MAX_CODE_LENSES)) {
      if (!item || !item.range || !item.command ||
          typeof item.command.title !== "string" ||
          typeof item.command.command !== "string" ||
          !item.command.command || !item.command.title.trim()) continue;

      const sourcePosition = validPosition(doc, item.range.start);
      if (sourcePosition == null) continue;
      // CodeLens is a line-level UI. CodeMirror block widgets must be anchored
      // at the beginning of the source line; using the LSP character offset
      // can insert the block after indentation or split a line's content.
      const position = doc.line(item.range.start.line + 1).from;
      const title = item.command.title.trim().slice(0, MAX_COMMAND_TITLE_LENGTH);
      const identity = position + ":" + commandKey(item);
      if (seen.has(identity)) continue;
      seen.add(identity);

      ranges.push(Decoration.widget({
        widget: new CodeLensWidget(
          title,
          item.command.command,
          Array.isArray(item.command.arguments) ? item.command.arguments : [],
          execute,
          identity,
        ),
        side: -1,
        block: true,
      }).range(position));
    }

    return ranges.length ? RangeSet.of(ranges, true) : Decoration.none;
  }


  type TestNameSegment = { name: string; isDynamic: boolean };
  type TestOutlineInfo = {
    isDynamic: boolean;
    segments: TestNameSegment[];
    isOutlineNodeNotFromMainFunction: boolean;
    fullName: string;
    isGroup: boolean;
    range: any;
  };

  const dartInterpolationPattern = /\$(?:[A-Za-z_]\w*|\{[\s\S]*?\})/;
  const regexEscapedInterpolationExpressionPattern = /(?:\\\$(?:[A-Za-z_]\w*|\\\{[\s\S]*?\\\}))+/g;

  function stripSourceQuotes(value: string): string {
    for (const quote of ["'''", '"""']) {
      if (value.startsWith(quote) && value.endsWith(quote) && value.length >= quote.length * 2) {
        return value.substring(quote.length, value.length - quote.length)
          .replace(/\r\n|\r/g, "\n").replace(/^[ \t]*\n/, "");
      }
    }
    if (value.startsWith("'''") || value.endsWith("'''") ||
        value.startsWith('"""') || value.endsWith('"""')) return value;
    for (const quote of ["'", '"']) {
      if (value.startsWith(quote) && value.endsWith(quote) && value.length >= quote.length * 2) {
        return value.substring(quote.length, value.length - quote.length);
      }
    }
    return value;
  }

  // Port of Dart-Code's parseTestNameFromOutline().
  function parseTestNameFromOutline(elementName: string): TestNameSegment | null {
    if (!elementName) return null;
    const openParen = elementName.indexOf("(");
    const closeParen = elementName.lastIndexOf(")");
    if (openParen === -1 || closeParen === -1 || openParen >= closeParen) return null;

    elementName = elementName.substring(openParen + 2, closeParen - 1);
    let unparenthesized = elementName;
    while (unparenthesized.startsWith("(") && unparenthesized.endsWith(")") && unparenthesized.length >= 2) {
      unparenthesized = unparenthesized.substring(1, unparenthesized.length - 1).trim();
    }
    const startsWithQuote = unparenthesized.startsWith("'") || unparenthesized.startsWith('"') ||
      unparenthesized.startsWith("r'") || unparenthesized.startsWith('r"');
    const endsWithQuote = unparenthesized.endsWith("'") || unparenthesized.endsWith('"');
    const minQuotedLength = unparenthesized.startsWith("r") ? 3 : 2;
    const hasSourceQuotes = startsWithQuote && endsWithQuote && unparenthesized.length >= minQuotedLength;
    elementName = stripSourceQuotes(elementName);
    return {
      isDynamic: hasSourceQuotes && dartInterpolationPattern.test(elementName),
      name: elementName,
    };
  }

  // Mirrors Dart-Code's TestOutlineVisitor. Compilation-unit and function
  // scopes are restored on exit, and invalid test nodes do not leak children.
  class TestOutlineVisitor {
    readonly tests: TestOutlineInfo[] = [];
    private readonly segments: TestNameSegment[] = [];
    private topLevelMain: any = undefined;
    private isInsideTopLevelMain = false;

    visit(outline: any): void {
      this.tests.length = 0;
      this.segments.length = 0;
      this.topLevelMain = undefined;
      this.isInsideTopLevelMain = false;
      this.visitNode(outline);
    }

    private visitChildren(outline: any): void {
      if (Array.isArray(outline?.children)) {
        for (const child of outline.children) this.visitNode(child);
      }
    }

    private visitNode(outline: any): void {
      switch (outline?.element?.kind) {
        case "COMPILATION_UNIT":
          this.topLevelMain = outline.children?.find((child: any) =>
            child?.element?.kind === "FUNCTION" && child.element.name === "main");
          this.visitChildren(outline);
          break;
        case "FUNCTION": {
          const wasInsideTopLevelMain = this.isInsideTopLevelMain;
          this.isInsideTopLevelMain = outline === this.topLevelMain;
          try {
            this.visitChildren(outline);
          } finally {
            this.isInsideTopLevelMain = wasInsideTopLevelMain;
          }
          break;
        }
        case "UNIT_TEST_TEST":
        case "UNIT_TEST_GROUP":
          this.addTest(outline);
          break;
        case "CLASS":
        case "CLASS_TYPE_ALIAS":
        case "CONSTRUCTOR":
        case "CONSTRUCTOR_INVOCATION":
        case "ENUM":
        case "ENUM_CONSTANT":
        case "EXTENSION":
        case "FIELD":
        case "FILE":
        case "FUNCTION_INVOCATION":
        case "FUNCTION_TYPE_ALIAS":
        case "GETTER":
        case "LABEL":
        case "LIBRARY":
        case "LOCAL_VARIABLE":
        case "METHOD":
        case "MIXIN":
        case "PARAMETER":
        case "PREFIX":
        case "SETTER":
        case "TOP_LEVEL_VARIABLE":
        case "TYPE_PARAMETER":
        case "TYPE_ALIAS":
          this.visitChildren(outline);
          break;
        case "UNKNOWN":
        default:
          // Dart-Code's OutlineVisitor delegates UNKNOWN nodes to
          // visitUnknown(), whose default implementation visits children.
          this.visitChildren(outline);
          break;
      }
    }

    private addTest(outline: any): void {
      const parsedName = parseTestNameFromOutline(outline?.element?.name ?? "");
      if (!parsedName?.name || !outline?.element?.range) return;

      this.segments.push(parsedName);
      const segments = this.segments.slice();
      const fullName = segments.map(segment => segment.name).join(" ");
      const isDynamic = segments.some(segment => segment.isDynamic);
      const isGroup = outline.element.kind === "UNIT_TEST_GROUP";
      const range = outline.codeRange || outline.range || outline.element.range;
      if (range?.start) {
        this.tests.push({
          isDynamic,
          segments,
          isOutlineNodeNotFromMainFunction: !this.isInsideTopLevelMain,
          fullName,
          isGroup,
          range,
        });
      }
      try {
        this.visitChildren(outline);
      } finally {
        this.segments.pop();
      }
    }
  }

  function isDartCodeTestFile(uri: string): boolean {
    let filePath = "";
    try { filePath = decodeURIComponent(new URL(uri).pathname); } catch { return false; }
    // Dart-Code's default isTestFile() rule: a _test.dart file must be
    // under test, integration_test, or test_driver.
    const pathSegments = filePath.split("/").filter(Boolean);
    const hasTestDirectory = pathSegments.slice(0, -1).some(segment =>
      ["test", "integration_test", "test_driver"].includes(segment.toLowerCase()));
    return filePath.toLowerCase().endsWith("_test.dart") && hasTestDirectory;
  }

  function buildOutlineCodeLenses(uri: string, outline: any, includeTests: boolean): LspCodeLens[] {
    if (!outline?.element || !Array.isArray(outline.children)) return [];
    const lenses: LspCodeLens[] = [];

    // Port of MainCodeLensProvider: anchor to the declaration codeRange.
    const mainFunction = outline.children.find((node: any) =>
      node?.element?.kind === "FUNCTION" && node.element.name === "main");
    if (mainFunction?.codeRange?.start) {
      lenses.push({
        range: mainFunction.codeRange,
        command: { title: "Run", command: "termuxRuntime.runMain", arguments: [{ uri }] },
      });
    }

    if (!includeTests || !isDartCodeTestFile(uri)) return lenses;

    const visitor = new TestOutlineVisitor();
    visitor.visit(outline);
    for (const test of visitor.tests) {
      if (!test.range?.start) continue;
      lenses.push({
        range: test.range,
        command: {
          title: "Run",
          command: "termuxRuntime.runTest",
          arguments: [{
            uri,
            segments: test.segments,
            isDynamic: test.isDynamic,
            isGroup: test.isGroup,
            isOutlineNodeNotFromMainFunction: test.isOutlineNodeNotFromMainFunction,
            name: test.fullName,
          }],
        },
      });
    }
    return lenses;
  }

  const editorExtension = [
    ViewPlugin.fromClass(class {
      decorations = Decoration.none;
      documentUri: string | null = null;
      revision = 0;
      requestId = 0;
      timer: ReturnType<typeof setTimeout> | null = null;
      destroyed = false;
      requestInFlight = false;
      refreshAfterRequest = false;
      lastClient: any = null;
      unsubscribeOutline: (() => void) | null = null;

      constructor(readonly editor: any) {
        this.documentUri = options.getDocumentUri(this.editor);
        this.unsubscribeOutline = options.subscribeOutline(uri => {
          if (uri === this.documentUri) this.schedule(0);
        });
        this.schedule(0);
      }

      update(update: any): void {
        let received = false;
        for (const transaction of update.transactions) {
          for (const effect of transaction.effects) {
            if (effect.is(setDecorations)) {
              this.decorations = effect.value;
              received = true;
            }
          }
        }

        const nextUri = options.getDocumentUri(this.editor);
        if (nextUri !== this.documentUri) {
          this.documentUri = nextUri;
          this.revision++;
          this.requestId++;
          this.decorations = Decoration.none;
          this.lastClient = null;
          this.schedule(0);
        } else if (update.docChanged) {
          // publishOutline carries no document version. Invalidate before
          // requesting another lens so an equal-length stale Outline cannot
          // be mistaken for the current document.
          if (this.documentUri) options.invalidateOutline(this.documentUri);
          this.revision++;
          this.requestId++;
          this.decorations = this.decorations.map(update.changes);
          this.schedule(300);
        }
      }

      schedule(delay = 300): void {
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
                !client?.connected) return false;
            const file = client.workspace?.getFile?.(uri);
            return !file?.getView || file.getView() === this.editor;
          });
          return match?.client ?? null;
        } catch {
          return null;
        }
      }

      async waitForOutline(
        uri: string,
        doc: any,
        requestId: number,
        revision: number,
        requireMatchingLength: boolean,
      ): Promise<any | null> {
        const deadline = Date.now() + 5000;
        while (!this.destroyed && requestId === this.requestId && revision === this.revision) {
          const outline = options.getOutline(uri);
          const end = outline?.range?.end ? validPosition(doc, outline.range.end) : null;
          if (outline && (!requireMatchingLength || end === doc.length)) return outline;
          if (Date.now() >= deadline) break;
          await new Promise(resolve => setTimeout(resolve, 50));
        }
        return null;
      }

      async execute(command: string, args: unknown[]): Promise<void> {
        const uri = this.documentUri;
        if (!uri || this.destroyed) return;
        const client = this.findClient(uri);
        if (!client) throw new Error("The active Dart LSP client is unavailable.");
        await client.request("workspace/executeCommand", {
          command,
          arguments: args,
        });
      }

      async fetch(): Promise<void> {
        if (this.destroyed) return;
        const uri = options.getDocumentUri(this.editor);
        if (!uri) {
          // Acode can create the shared EditorView before its active file is
          // fully attached. Retry instead of permanently losing CodeLens
          // until the next document edit.
          this.schedule(750);
          return;
        }
        const client = this.findClient(uri);
        if (!client) {
          this.schedule(2000);
          return;
        }

        const provider = client.serverCapabilities?.codeLensProvider;

        if (this.requestInFlight) {
          this.refreshAfterRequest = true;
          return;
        }

        this.requestInFlight = true;
        this.refreshAfterRequest = false;
        const requestId = ++this.requestId;
        const snapshotDoc = this.editor.state.doc;
        const snapshotRevision = this.revision;
        let retry = false;

        try {
          let items: LspCodeLens[] = [];
          if (provider) {
            const response = await client.request("textDocument/codeLens", {
              textDocument: { uri },
            });
            items = Array.isArray(response) ? response.slice(0, MAX_CODE_LENSES) : [];
            if (provider.resolveProvider === true) {
              items = await Promise.all(items.map(async item => {
                if (item?.command) return item;
                try {
                  return await client.request("codeLens/resolve", item) as LspCodeLens;
                } catch {
                  return item;
                }
              }));
            }
          }

          if (this.destroyed || requestId !== this.requestId ||
              snapshotRevision !== this.revision ||
              options.getDocumentUri(this.editor) !== uri ||
              this.findClient(uri) !== client) return;

          // MainCodeLensProvider uses waitForOutline() and does not require
          // a length match. TestCodeLensProvider independently waits for an
          // Outline whose end offset matches the current document exactly.
          const testOutlinePromise = isDartCodeTestFile(uri)
            ? this.waitForOutline(uri, snapshotDoc, requestId, snapshotRevision, true)
            : Promise.resolve(null);
          const outline = await this.waitForOutline(uri, snapshotDoc, requestId, snapshotRevision, false);
          if (this.destroyed || requestId !== this.requestId ||
              snapshotRevision !== this.revision ||
              options.getDocumentUri(this.editor) !== uri) return;
          const baseItems = items.concat(buildOutlineCodeLenses(uri, outline, false));
          const createDecorations = (lenses: LspCodeLens[]) => buildDecorations(snapshotDoc, lenses, (command, args) =>
            command.startsWith("termuxRuntime.")
              ? options.executeLocalCommand(command, args)
              : this.execute(command, args));
          const baseDecorations = createDecorations(baseItems);
          if (baseDecorations == null) return;
          this.editor.dispatch({ effects: setDecorations.of(baseDecorations) });
          this.lastClient = client;

          if (isDartCodeTestFile(uri)) {
            const testOutline = await testOutlinePromise;
            if (this.destroyed || requestId !== this.requestId ||
                snapshotRevision !== this.revision ||
                options.getDocumentUri(this.editor) !== uri) return;
            if (testOutline) {
              const testItems = items.concat(buildOutlineCodeLenses(uri, testOutline, true));
              const testDecorations = createDecorations(testItems);
              if (testDecorations != null) {
                this.editor.dispatch({ effects: setDecorations.of(testDecorations) });
              }
            }
          }
        } catch (error) {
          retry = true;
          console.warn("[Termux Runtime] Dart CodeLens request failed", {
            error: error instanceof Error ? error.message : String(error),
          });
        } finally {
          this.requestInFlight = false;
          if (this.destroyed) return;
          if (this.refreshAfterRequest || snapshotRevision !== this.revision) {
            this.refreshAfterRequest = false;
            this.schedule(0);
          } else if (retry) {
            this.schedule(1500);
          }
        }
      }

      destroy(): void {
        this.destroyed = true;
        this.requestId++;
        if (this.timer) clearTimeout(this.timer);
        this.timer = null;
        this.unsubscribeOutline?.();
        this.unsubscribeOutline = null;
      }
    }, { decorations: (plugin: any) => plugin.decorations }),

    EditorView.baseTheme({
      ".cm-dart-code-lens-row": {
        display: "block",
        height: "1.35em",
        lineHeight: "1.35em",
        whiteSpace: "nowrap",
        overflow: "hidden",
      },
      ".cm-dart-code-lens": {
        appearance: "none",
        pointerEvents: "auto",
        touchAction: "manipulation",
        border: "0",
        borderRadius: "3px",
        background: "transparent",
        color: "var(--cm-lsp-code-lens-color, #7a8490)",
        font: "inherit",
        fontSize: "0.78em",
        lineHeight: "1.35em",
        padding: "0 5px",
        margin: "0 4px 0 0",
        cursor: "pointer",
        textAlign: "left",
        opacity: "0.9",
      },
      ".cm-dart-code-lens:active": {
        background: "var(--cm-lsp-code-lens-active-bg, rgba(127,127,127,.16))",
      },
      ".cm-dart-code-lens:disabled": {
        opacity: "0.45",
        cursor: "wait",
      },
      ".cm-dart-code-lens:focus-visible": {
        outline: "1px solid currentColor",
        outlineOffset: "1px",
      },
      "&light .cm-dart-code-lens": { color: "#6a737d" },
      "&dark .cm-dart-code-lens": { color: "#858585" },
    }),
  ];

  return {
    clientCapabilities: {
      textDocument: {
        codeLens: {
          dynamicRegistration: false,
        },
      },
    },
    editorExtension,
  };
}
