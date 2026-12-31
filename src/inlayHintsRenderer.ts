/**
 * Plugin-owned LSP Inlay Hints renderer.
 *
 * Adapted from Acode Foundation's src/cm/lsp/inlayHints.ts.
 * Copyright 2020 Foxdebug (Ajit Kumar), MIT License.
 * https://github.com/Acode-Foundation/Acode/blob/main/src/cm/lsp/inlayHints.ts
 *
 * CodeMirror modules are obtained from Acode's shared module registry. Do not
 * import/bundle another copy: CodeMirror extensions must use Acode's singleton.
 */

type InlayRendererOptions = {
  getActiveClients: () => any[];
  getDocumentUri: (view: any) => string | null;
  serverId?: string;
};

type ProcessedHint = {
  pos: number;
  label: string;
  paddingLeft?: boolean;
  paddingRight?: boolean;
  tooltip?: string;
};

type HintChange = { revision: number; changes: any };

function offsetFromLspPosition(doc: any, position: any): number | null {
  if (!position || !Number.isInteger(position.line) ||
      !Number.isInteger(position.character) || position.line < 0 ||
      position.character < 0) return null;
  const lineNumber = Math.min(doc.lines, position.line + 1);
  if (lineNumber < 1) return null;
  const line = doc.line(lineNumber);
  return Math.min(line.to, line.from + position.character);
}

function lspPositionFromOffset(doc: any, offset: number): { line: number; character: number } {
  const line = doc.lineAt(Math.max(0, Math.min(doc.length, offset)));
  return { line: line.number - 1, character: Math.max(0, offset - line.from) };
}

export function createTermuxInlayHintsExtension(options: InlayRendererOptions): any {
  const acodeApi = (globalThis as any).acode;
  const state = acodeApi?.require?.("@codemirror/state");
  const view = acodeApi?.require?.("@codemirror/view");
  if (!state?.StateEffect || !state?.StateField || !state?.RangeSet ||
      !state?.MapMode || !view?.Decoration || !view?.ViewPlugin ||
      !view?.WidgetType || !view?.EditorView) {
    throw new Error("Acode shared CodeMirror modules are unavailable; cannot install the Termux Inlay Hints renderer.");
  }

  const { StateEffect, RangeSet, MapMode } = state;
  const { Decoration, EditorView, ViewPlugin, WidgetType } = view;
  const setHints = StateEffect.define();

  class HintWidget extends WidgetType {
    constructor(
      readonly label: string,
      readonly padLeft: boolean,
      readonly padRight: boolean,
      readonly tooltip?: string,
    ) { super(); }

    eq(other: HintWidget): boolean {
      return this.label === other.label &&
        this.padLeft === other.padLeft &&
        this.padRight === other.padRight &&
        this.tooltip === other.tooltip;
    }

    toDOM(): HTMLSpanElement {
      const element = document.createElement("span");
      element.className = `cm-inlay-hint${this.padLeft ? " cm-inlay-hint-pl" : ""}${this.padRight ? " cm-inlay-hint-pr" : ""}`;
      element.textContent = this.label;
      if (this.tooltip) element.title = this.tooltip;
      return element;
    }

    ignoreEvent(): boolean { return true; }
  }

  function buildDecorations(hints: ProcessedHint[], docLength: number): any {
    if (!hints.length) return Decoration.none;
    // Avoid flatMap's one-element arrays for every hint. Inlay results are
    // rebuilt frequently while typing and scrolling, so construct the compact
    // Range array directly and skip invalid positions without temporary arrays.
    const ranges: any[] = [];
    for (const hint of hints) {
      if (hint.pos < 0 || hint.pos > docLength) continue;
      ranges.push(Decoration.widget({
        widget: new HintWidget(
          hint.label,
          hint.paddingLeft ?? false,
          hint.paddingRight ?? false,
          hint.tooltip,
        ),
        side: 1,
      }).range(hint.pos));
    }
    return ranges.length ? RangeSet.of(ranges, true) : Decoration.none;
  }

  const editorExtension = [
    ViewPlugin.fromClass(class {
      decorations = Decoration.none;
      timer: ReturnType<typeof setTimeout> | null = null;
      requestId = 0;
      requestInFlight = false;
      refreshAfterRequest = false;
      revision = 0;
      historyFloor = 0;
      history: HintChange[] = [];
      destroyed = false;

      constructor(readonly editor: any) {
        void this.fetch();
      }

      update(update: any): void {
        let receivedHints = false;
        let nextHints: ProcessedHint[] = [];
        for (const transaction of update.transactions) {
          for (const effect of transaction.effects) {
            if (effect.is(setHints)) {
              receivedHints = true;
              nextHints = effect.value as ProcessedHint[];
            }
          }
        }

        if (receivedHints) {
          this.decorations = buildDecorations(nextHints, update.state.doc.length);
        } else if (update.docChanged) {
          // Decorations are independent of the StateField; map them too.
          this.decorations = this.decorations.map(update.changes);
        }

        if (update.docChanged) {
          this.revision++;
          this.history.push({ revision: this.revision, changes: update.changes });
          if (this.history.length > 256) {
            const removed = this.history.shift();
            if (removed) this.historyFloor = removed.revision;
          }
        }

        if (update.docChanged || update.viewportChanged) this.schedule();
      }

      schedule(): void {
        if (this.requestInFlight) {
          this.refreshAfterRequest = true;
          return;
        }
        if (this.timer) clearTimeout(this.timer);
        this.timer = setTimeout(() => {
          this.timer = null;
          void this.fetch();
        }, 200);
      }

      findClient(uri: string): any | null {
        const serverId = options.serverId ?? "dart-termux";
        try {
          const states = options.getActiveClients() ?? [];
          const state = states.find((candidate: any) => {
            const client = candidate?.client;
            if (candidate?.server?.id !== serverId || !client?.connected ||
                !client.serverCapabilities?.inlayHintProvider) return false;
            const file = client.workspace?.getFile?.(uri);
            return !file?.getView || file.getView() === this.editor;
          });
          return state?.client ?? null;
        } catch {
          return null;
        }
      }

      mapPosition(position: number, fromRevision: number): number | null {
        if (fromRevision < this.historyFloor) return null;
        let mapped: number | null = position;
        for (const entry of this.history) {
          if (entry.revision <= fromRevision) continue;
          if (mapped == null) return null;
          mapped = entry.changes.mapPos(mapped, 1, MapMode.TrackDel);
        }
        return mapped;
      }

      async fetch(): Promise<void> {
        if (this.destroyed) return;
        const uri = options.getDocumentUri(this.editor);
        if (!uri) return;
        const client = this.findClient(uri);
        if (!client) return;
        if (this.requestInFlight) {
          this.refreshAfterRequest = true;
          return;
        }

        this.requestInFlight = true;
        this.refreshAfterRequest = false;
        const requestId = ++this.requestId;
        const snapshotDoc = this.editor.state.doc;
        const snapshotRevision = this.revision;
        const { from, to } = this.editor.viewport;
        const bufferLines = 20;
        const startLine = Math.max(1, snapshotDoc.lineAt(Math.max(0, from)).number - bufferLines);
        const endLine = Math.min(
          snapshotDoc.lines,
          snapshotDoc.lineAt(Math.min(snapshotDoc.length, to)).number + bufferLines,
        );

        try {
          // Sync first. LSP notifications and this request share the same
          // transport, so the response refers to snapshotDoc; later local edits
          // are mapped separately using the recorded CodeMirror ChangeSets.
          client.sync();
          const response = await client.request("textDocument/inlayHint", {
            textDocument: { uri },
            range: {
              start: lspPositionFromOffset(snapshotDoc, snapshotDoc.line(startLine).from),
              end: lspPositionFromOffset(snapshotDoc, snapshotDoc.line(endLine).to),
            },
          });

          if (this.destroyed || requestId !== this.requestId ||
              snapshotRevision < this.historyFloor ||
              options.getDocumentUri(this.editor) !== uri ||
              this.findClient(uri) !== client) return;

          const seen = new Set<string>();
          const processed: ProcessedHint[] = [];
          for (const hint of (Array.isArray(response) ? response : [])) {
            const originalPosition = offsetFromLspPosition(snapshotDoc, hint?.position);
            if (originalPosition == null) continue;
            const mappedPosition = this.mapPosition(originalPosition, snapshotRevision);
            if (mappedPosition == null || mappedPosition < 0 ||
                mappedPosition > this.editor.state.doc.length) continue;

            const label = typeof hint.label === "string"
              ? hint.label
              : Array.isArray(hint.label)
                ? hint.label.map((part: any) => part?.value ?? "").join("")
                : "";
            if (!label) continue;

            const tooltip = typeof hint.tooltip === "string"
              ? hint.tooltip
              : hint.tooltip && typeof hint.tooltip === "object" &&
                  typeof hint.tooltip.value === "string"
                ? hint.tooltip.value
                : undefined;
            const key = `${mappedPosition}:${label}`;
            if (seen.has(key)) continue;
            seen.add(key);
            processed.push({
              pos: mappedPosition,
              label,
              paddingLeft: hint.paddingLeft,
              paddingRight: hint.paddingRight,
              tooltip,
            });
            if (processed.length >= 500) break;
          }

          processed.sort((a, b) => a.pos - b.pos);
          this.editor.dispatch({ effects: setHints.of(processed) });
        } catch {
          // A transient LSP request failure must not break editor input.
        } finally {
          this.requestInFlight = false;
          if (!this.destroyed && this.refreshAfterRequest) {
            this.refreshAfterRequest = false;
            this.schedule();
          }
        }
      }

      destroy(): void {
        this.destroyed = true;
        this.requestId++;
        if (this.timer) clearTimeout(this.timer);
        this.timer = null;
        this.history = [];
      }
    }, { decorations: (plugin: any) => plugin.decorations }),
    EditorView.baseTheme({
      ".cm-inlay-hint": {
        display: "inline-block",
        fontFamily: "inherit",
        fontSize: "0.9em",
        fontStyle: "italic",
        borderRadius: "3px",
        padding: "0 3px",
        margin: "0 2px",
        verticalAlign: "baseline",
        pointerEvents: "none",
      },
      "&light .cm-inlay-hint": {
        color: "#6a737d",
        backgroundColor: "rgba(27, 31, 35, 0.05)",
      },
      "&dark .cm-inlay-hint": {
        color: "#6a9955",
        backgroundColor: "rgba(255, 255, 255, 0.05)",
      },
      ".cm-inlay-hint-pl": { marginLeft: "4px" },
      ".cm-inlay-hint-pr": { marginRight: "4px" },
    }),
  ];

  return {
    clientCapabilities: {
      textDocument: {
        inlayHint: {
          dynamicRegistration: false,
          resolveSupport: {
            properties: [
              "tooltip",
              "textEdits",
              "label.tooltip",
              "label.location",
              "label.command",
            ],
          },
        },
      },
    },
    editorExtension,
  };
}
