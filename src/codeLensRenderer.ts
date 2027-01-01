import { buildDartOutlineCodeLenses, isDartCodeTestFile } from "./dartCodeLensOutline";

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
  getLaunchTemplates?: (uri: string) => Promise<Array<{ target: string; title: string; config: Record<string, any>; workspacePath: string }>>;
  getOutline: (uri: string) => any | null;
  waitForOutline: (uri: string, options: { timeoutMs?: number; signal?: AbortSignal; isMatch?: (outline: any) => boolean }) => Promise<any | null>;
  invalidateOutline: (uri: string) => void;
  subscribeOutline: (listener: (uri: string) => void) => () => void;
  executeLocalCommand: (command: string, args: unknown[]) => Promise<void>;
  onCommandStart?: (title: string) => void;
  onCommandError?: (error: unknown) => void;
  serverId?: string;
  waitForAnalysisComplete: (client: any, uri: string, source: string) => Promise<void>;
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

  type CodeLensAction = {
    title: string;
    command: string;
    args: unknown[];
  };

  class CodeLensWidget extends WidgetType {
    constructor(
      readonly actions: CodeLensAction[],
      readonly execute: (command: string, args: unknown[]) => Promise<void>,
      readonly identity: string,
    ) { super(); }

    eq(other: CodeLensWidget): boolean {
      return this.identity === other.identity;
    }

    toDOM(): HTMLSpanElement {
      const wrapper = document.createElement("span");
      wrapper.className = "cm-dart-code-lens-inline";
      wrapper.style.cssText = "display:inline-flex;align-items:center;vertical-align:-0.12em;margin-right:1ch;white-space:nowrap;line-height:1";
      for (const action of this.actions) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "cm-dart-code-lens";
        button.title = action.title;
        button.setAttribute("aria-label", action.title);
        button.style.cssText = "display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box;min-width:2.5em;height:1.35em;padding:0 .35em;margin:0;border:1px solid currentColor;border-radius:3px;background:transparent;color:var(--cm-lsp-code-lens-color,#858585);font:inherit;font-size:.68em;font-weight:600;letter-spacing:.01em;opacity:.78;cursor:pointer;vertical-align:middle;line-height:1";
        // Use an explicit Run label instead of a lone play triangle. A triangle
        // beside the gutter can be mistaken for CodeMirror's fold control.
        // Plain text also avoids SVG rendering issues in Acode's embedded editor.
        button.textContent = "Run";
        button.addEventListener("mouseenter", () => { button.style.opacity = "1"; });
        button.addEventListener("mouseleave", () => { button.style.opacity = button.disabled ? "0.4" : "0.72"; });
        button.addEventListener("focus", () => { button.style.opacity = "1"; });
        button.addEventListener("blur", () => { button.style.opacity = button.disabled ? "0.4" : "0.72"; });
        button.addEventListener("click", event => {
          event.preventDefault();
          event.stopPropagation();
          button.disabled = true;
          options.onCommandStart?.(action.title);
          void this.execute(action.command, action.args).catch(error => {
            console.error("[Termux Runtime] CodeLens command failed", {
              command: action.command,
              error: error instanceof Error ? error.message : String(error),
            });
            options.onCommandError?.(error);
          }).finally(() => {
            if (button.isConnected) button.disabled = false;
          });
        });
        wrapper.append(button);
      }
      return wrapper;
    }

    toCanvas(view: any): any {
      // Acode's CanvasView asks widgets for a canvas representation instead
      // of calling toDOM(). Keep the same compact outlined Run affordance in
      // both renderers; the CodeLens remains anchored after the declaration's
      // leading indentation by the shared decoration position below.
      let color = "#7a8490";
      try {
        if (view?.dom) {
          const cssColor = getComputedStyle(view.dom).getPropertyValue("--cm-lsp-code-lens-color").trim();
          const darkFacet = EditorView.darkTheme;
          const isDark = darkFacet && view?.state?.facet
            ? !!view.state.facet(darkFacet)
            : !!view.dom.classList?.contains("cm-dark");
          color = cssColor || (isDark ? "#858585" : "#6a737d");
        }
      } catch { /* Retain the CodeMirror CodeLens base-theme fallback. */ }
      const actionCount = Math.max(1, this.actions.length);
      let fontSize = 14;
      let fontFamily = "monospace";
      let cellWidth = 8.4;
      let lineHeight = 18;
      try {
        if (view?.dom) {
          const style = getComputedStyle(view.contentDOM ?? view.dom);
          fontSize = Number.parseFloat(style.fontSize) || fontSize;
          fontFamily = style.fontFamily || fontFamily;
          cellWidth = Number(view.defaultCharacterWidth) || cellWidth;
          lineHeight = Number(view.defaultLineHeight) || lineHeight;
        }
      } catch { /* Keep safe editor-metric fallbacks for detached views. */ }
      // DOM CSS: button font-size=.68em, min-width=2.5em and
      // height=1.35em; wrapper margin-right=1ch. Canvas cells are
      // character cells, not CSS ems, so convert measured CSS pixels.
      const buttonFontSize = fontSize * 0.68;
      const buttonWidth = buttonFontSize * 2.5;
      const buttonHeight = buttonFontSize * 1.35;
      const trailingWidth = cellWidth;
      const totalWidth = buttonWidth * actionCount + trailingWidth;
      const totalCells = totalWidth / cellWidth;
      return {
        text: "",
        cells: totalCells,
        key: "dart-code-lens:" + color + ":" + fontFamily + ":" + fontSize + ":" + cellWidth + ":" + this.identity,
        draw: (cx: any, width: number, height: number) => {
          const scale = width / totalWidth;
          const actionWidth = buttonWidth * scale;
          const boxHeight = Math.max(1, buttonHeight * scale);
          const boxY = (height - boxHeight) / 2;
          cx.save();
          cx.strokeStyle = color;
          cx.fillStyle = color;
          cx.lineWidth = Math.max(1, scale);
          cx.globalAlpha = 0.78;
          cx.font = "600 " + buttonFontSize * scale + "px " + fontFamily;
          cx.textAlign = "center";
          cx.textBaseline = "middle";
          for (let index = 0; index < actionCount; index++) {
            const boxX = index * actionWidth;
            if (typeof cx.roundRect === "function") {
              cx.beginPath();
              cx.roundRect(boxX + scale / 2, boxY, Math.max(1, actionWidth - scale), boxHeight, 3 * scale);
              cx.stroke();
            } else {
              cx.strokeRect(boxX + scale / 2, boxY, Math.max(1, actionWidth - scale), boxHeight);
            }
            cx.fillText("Run", boxX + actionWidth / 2, height / 2);
          }
          cx.restore();
        },
      };
    }

    ignoreEvent(): boolean { return true; }
  }

  function buildDecorations(doc: any, items: LspCodeLens[], execute: CodeLensWidget["execute"]): any | null {
    if (!Array.isArray(items)) return null;
    const byLine = new Map<number, { widgetPosition: number; widgetSide: number; actions: CodeLensAction[]; identities: Set<string> }>();

    for (const item of items.slice(0, MAX_CODE_LENSES)) {
      if (!item || !item.range || !item.command ||
          typeof item.command.title !== "string" ||
          typeof item.command.command !== "string" ||
          !item.command.command || !item.command.title.trim()) continue;

      if (validPosition(doc, item.range.start) == null) continue;
      const line = doc.line(item.range.start.line + 1);
      // Insert after all leading spaces/tabs and before the declaration.
      // The widget contributes exactly one character-width of trailing gap.
      const firstCodeCharacter = line.text.search(/\S/);
      if (firstCodeCharacter < 0) continue;
      const position = line.from + firstCodeCharacter;
      // Place the widget at the end of indentation, immediately before the
      // first code character. For indented declarations, anchoring after the
      // final indentation character avoids Acode's inline syntax-span boundary
      // swallowing the widget at the token start while preserving this visual position.
      const widgetPosition = firstCodeCharacter > 0 ? position - 1 : position;
      const widgetSide = firstCodeCharacter > 0 ? 1 : -1;
      const title = item.command.title.trim().slice(0, MAX_COMMAND_TITLE_LENGTH);
      const action: CodeLensAction = {
        title,
        command: item.command.command,
        args: Array.isArray(item.command.arguments) ? item.command.arguments : [],
      };
      let group = byLine.get(position);
      if (!group) {
        group = { widgetPosition, widgetSide, actions: [], identities: new Set<string>() };
        byLine.set(position, group);
      }
      const identity = commandKey(item);
      if (group.identities.has(identity)) continue;
      group.identities.add(identity);
      group.actions.push(action);
    }

    const ranges: any[] = [];
    for (const [position, group] of byLine) {
      const identity = position + ":" + group.actions.map(action =>
        JSON.stringify([action.title, action.command, action.args])).join("|");
      ranges.push(Decoration.widget({
        widget: new CodeLensWidget(group.actions, execute, identity),
        // Inline widgets share the declaration's text line. They do not create
        // a block row, change document height, or consume an extra gutter line.
        side: group.widgetSide,
      }).range(group.widgetPosition));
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
      unsubscribeOutline: (() => void) | null = null;
      mainOutlineWait: AbortController | null = null;
      testOutlineWait: AbortController | null = null;

      constructor(readonly editor: any) {
        this.documentUri = options.getDocumentUri(this.editor);
        this.unsubscribeOutline = options.subscribeOutline(uri => {
          // An active fetch already waits for the Outline publication. Scheduling
          // another fetch here duplicates the LSP CodeLens request immediately
          // after the current waiter resolves.
          if (uri === this.documentUri && !this.requestInFlight) this.schedule(0);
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
          this.mainOutlineWait?.abort();
          this.testOutlineWait?.abort();
          this.mainOutlineWait = null;
          this.testOutlineWait = null;
          this.decorations = Decoration.none;
          this.schedule(0);
        } else if (update.docChanged) {
          // publishOutline carries no document version. Invalidate before
          // requesting another lens so an equal-length stale Outline cannot
          // be mistaken for the current document.
          if (this.documentUri) options.invalidateOutline(this.documentUri);
          this.revision++;
          this.requestId++;
          this.mainOutlineWait?.abort();
          this.testOutlineWait?.abort();
          this.mainOutlineWait = null;
          this.testOutlineWait = null;
          // Do not map block widgets across edits: side association can leave a lens\n          // attached to the preceding line. Rebuild against the fresh Outline.\n          this.decorations = Decoration.none;\n          this.schedule(300);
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
        signal: AbortSignal,
      ): Promise<any | null> {
        return options.waitForOutline(uri, {
          timeoutMs: 10000,
          signal,
          isMatch: outline => {
            if (this.destroyed || signal.aborted ||
                requestId !== this.requestId || revision !== this.revision) return false;
            if (!requireMatchingLength) return true;
            const end = outline?.range?.end ? validPosition(doc, outline.range.end) : null;
            return end === doc.length;
          },
        });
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
            await options.waitForAnalysisComplete(client, uri, "CodeLens");
            if (this.destroyed || requestId !== this.requestId ||
                snapshotRevision !== this.revision ||
                options.getDocumentUri(this.editor) !== uri) return;
            const response = await client.request("textDocument/codeLens", {
              textDocument: { uri },
            });
            items = Array.isArray(response) ? response.slice(0, MAX_CODE_LENSES) : [];
            if (provider.resolveProvider === true) {
              // Avoid flooding the server with hundreds of simultaneous resolve
              // requests on large files. Small batches keep the UI responsive
              // while retaining parallelism.
              const resolved: LspCodeLens[] = [];
              for (let index = 0; index < items.length; index += 8) {
                if (this.destroyed || requestId !== this.requestId ||
                    snapshotRevision !== this.revision) break;
                const batch = items.slice(index, index + 8);
                resolved.push(...await Promise.all(batch.map(async item => {
                  if (item?.command) return item;
                  try {
                    return await client.request("codeLens/resolve", item) as LspCodeLens;
                  } catch {
                    return item;
                  }
                })));
              }
              if (resolved.length === items.length) items = resolved;
            }
          }

          if (this.destroyed || requestId !== this.requestId ||
              snapshotRevision !== this.revision ||
              options.getDocumentUri(this.editor) !== uri ||
              this.findClient(uri) !== client) return;

          // MainCodeLensProvider uses waitForOutline() and does not require
          // a length match. TestCodeLensProvider independently waits for an
          // Outline whose end offset matches the current document exactly.
          // A new fetch supersedes any background Outline waiter left by
          // the previous fetch. Its result is no longer authoritative.
          this.mainOutlineWait?.abort();
          this.testOutlineWait?.abort();
          this.mainOutlineWait = new AbortController();
          this.testOutlineWait = isDartCodeTestFile(uri) ? new AbortController() : null;
          const createDecorations = (lenses: LspCodeLens[]) => buildDecorations(snapshotDoc, lenses, (command, args) =>
            command.startsWith("termuxRuntime.")
              ? options.executeLocalCommand(command, args)
              : this.execute(command, args));
          const applyDecorations = (lenses: LspCodeLens[]) => {
            const decorations = createDecorations(lenses);
            if (decorations != null && !this.destroyed &&
                requestId === this.requestId && snapshotRevision === this.revision &&
                options.getDocumentUri(this.editor) === uri) {
              this.editor.dispatch({ effects: setDecorations.of(decorations) });
            }
          };

          // Keep Main and Test Outline work independent. A slow/missing Main
          // Outline must not hold back already-ready test CodeLens.
          const launchTemplatesPromise = (options.getLaunchTemplates?.(uri) ?? Promise.resolve([])).catch(error => {
            console.warn("[Termux Runtime] Could not load launch.json CodeLens templates", error);
            return [];
          });
          let latestTestItems: LspCodeLens[] = [];
          const testOutlinePromise = this.testOutlineWait
            ? this.waitForOutline(uri, snapshotDoc, requestId, snapshotRevision, true, this.testOutlineWait.signal)
            : Promise.resolve(null);
          const testOutlineApplyPromise = testOutlinePromise.then(async testOutline => {
            if (!testOutline || this.destroyed || requestId !== this.requestId ||
                snapshotRevision !== this.revision ||
                options.getDocumentUri(this.editor) !== uri) return;
            latestTestItems = buildDartOutlineCodeLenses(
              uri, testOutline, true, await launchTemplatesPromise,
            ).filter(item =>
              item.command?.command === "termuxRuntime.runTest" ||
              (item.command?.command === "termuxRuntime.runLaunchConfig" &&
                !!(item.command.arguments as any[] | undefined)?.[0]?.test));
            applyDecorations(items.concat(latestTestItems));
          });

          // Server-provided CodeLens does not depend on Dart Outline. Render it
          // as soon as the LSP response is ready instead of holding it behind
          // the Outline wait (which may take up to ten seconds).
          if (items.length) applyDecorations(items);

          const outline = await this.waitForOutline(
            uri, snapshotDoc, requestId, snapshotRevision, false, this.mainOutlineWait.signal,
          );
          if (this.destroyed || requestId !== this.requestId ||
              snapshotRevision !== this.revision ||
              options.getDocumentUri(this.editor) !== uri) return;
          const launchTemplates = await launchTemplatesPromise;
          const mainItems = buildDartOutlineCodeLenses(uri, outline, false, launchTemplates);
          applyDecorations(items.concat(mainItems, latestTestItems));
          // Test Outline is independent of the main Outline. Let its
          // result apply when available without holding the CodeLens request
          // lock (and delaying subsequent edits) for the full wait timeout.
          void testOutlineApplyPromise.catch(error => {
            console.warn("[Termux Runtime] Could not apply test CodeLens Outline", error);
          });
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
        this.mainOutlineWait?.abort();
        this.testOutlineWait?.abort();
        this.mainOutlineWait = null;
        this.testOutlineWait = null;
        if (this.timer) clearTimeout(this.timer);
        this.timer = null;
        this.unsubscribeOutline?.();
        this.unsubscribeOutline = null;
      }
    }, { decorations: (plugin: any) => plugin.decorations }),

    EditorView.baseTheme({
      ".cm-dart-code-lens-inline": {
        display: "inline-flex",
        alignItems: "baseline",
        verticalAlign: "baseline",
        whiteSpace: "nowrap",
        marginRight: "0.45em",
        gap: "0.35em",
        maxWidth: "min(45%, 22em)",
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
        fontSize: "0.72em",
        lineHeight: "1",
        padding: "0.12em 0.38em",
        margin: "0",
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
