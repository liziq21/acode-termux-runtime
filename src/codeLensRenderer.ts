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
        void this.execute(this.command, this.args).catch(error => {
          console.error("[Termux Runtime] CodeLens command failed", {
            command: this.command,
            error: error instanceof Error ? error.message : String(error),
          });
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

      const position = validPosition(doc, item.range.start);
      if (position == null) continue;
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

      constructor(readonly editor: any) {
        this.documentUri = options.getDocumentUri(this.editor);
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
        } else if (update.docChanged && !received) {
          this.revision++;
          this.requestId++;
          this.decorations = Decoration.none;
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
        if (!uri) return;
        const client = this.findClient(uri);
        if (!client) {
          this.schedule(1000);
          return;
        }

        const provider = client.serverCapabilities?.codeLensProvider;
        if (!provider) {
          // The server explicitly has no CodeLens provider. Do not poll or
          // synthesize language-specific lenses behind the server's back.
          if (this.decorations !== Decoration.none) {
            this.editor.dispatch({ effects: setDecorations.of(Decoration.none) });
          }
          this.lastClient = client;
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
        let retry = false;

        try {
          client.sync();
          const response = await client.request("textDocument/codeLens", {
            textDocument: { uri },
          });
          if (this.destroyed || requestId !== this.requestId ||
              snapshotRevision !== this.revision ||
              options.getDocumentUri(this.editor) !== uri ||
              this.findClient(uri) !== client) return;

          let items: LspCodeLens[] = Array.isArray(response) ? response.slice(0, MAX_CODE_LENSES) : [];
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

          if (this.destroyed || requestId !== this.requestId ||
              snapshotRevision !== this.revision ||
              options.getDocumentUri(this.editor) !== uri ||
              this.findClient(uri) !== client) return;

          const decorations = buildDecorations(snapshotDoc, items, (command, args) =>
            this.execute(command, args));
          if (decorations == null) return;
          this.editor.dispatch({ effects: setDecorations.of(decorations) });
          this.lastClient = client;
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
