/**
 * Dart-Code-compatible closing labels for Acode's CodeMirror 6 editor.
 *
 * Dart Analysis Server owns the syntax/semantic analysis and publishes labels
 * through its custom LSP notification. This module only adapts that data into
 * CodeMirror decorations; it does not parse Dart source.
 */
type LspPosition = { line: number; character: number };
type ClosingLabel = {
  label: string;
  range: { start: LspPosition; end: LspPosition };
};
type ClosingLabelsParams = { uri: string; labels: ClosingLabel[] };
type ClosingLabelsOptions = {
  getDocumentUri: (view: any) => string | null;
};

const MAX_CACHED_DOCUMENTS = 128;
const MAX_LABELS_PER_DOCUMENT = 2000;
const VALID_CLOSING_CHARACTERS = new Set([")", "]"]);

function offsetFromPosition(doc: any, position: LspPosition): number | null {
  if (!position || !Number.isInteger(position.line) ||
      !Number.isInteger(position.character) || position.line < 0 ||
      position.character < 0 || position.line >= doc.lines) return null;
  const line = doc.line(position.line + 1);
  if (position.character > line.length) return null;
  return line.from + position.character;
}

export function createTermuxClosingLabelsExtension(options: ClosingLabelsOptions): any {
  const acodeApi = (globalThis as any).acode;
  const state = acodeApi?.require?.("@codemirror/state");
  const view = acodeApi?.require?.("@codemirror/view");
  if (!state?.StateEffect || !state?.RangeSet ||
      !view?.Decoration || !view?.ViewPlugin || !view?.WidgetType || !view?.EditorView) {
    throw new Error("Acode shared CodeMirror modules are unavailable; cannot install Dart Closing Labels.");
  }

  const { StateEffect, RangeSet } = state;
  const { Decoration, EditorView, ViewPlugin, WidgetType } = view;
  const setDecorations = StateEffect.define();
  const labelsByUri = new Map<string, ClosingLabel[]>();
  const viewsByUri = new Map<string, Set<any>>();

  class ClosingLabelWidget extends WidgetType {
    constructor(readonly text: string) { super(); }

    eq(other: ClosingLabelWidget): boolean {
      return this.text === other.text;
    }

    toDOM(): HTMLSpanElement {
      const element = document.createElement("span");
      element.className = "cm-dart-closing-label";
      element.textContent = this.text;
      element.style.cssText = [
        "font-size:0.85em",
        "font-style:italic",
        "opacity:0.68",
        "margin-left:4px",
        "white-space:pre",
        "pointer-events:none",
        "user-select:none",
      ].join(";");
      return element;
    }

    ignoreEvent(): boolean { return true; }
  }

  function buildDecorations(doc: any, labels: ClosingLabel[]): any | null {
    if (!Array.isArray(labels)) return null;
    const byLine = new Map<number, string[]>();

    for (const item of labels) {
      if (!item || typeof item.label !== "string" || !item.label.trim() ||
          item.label.length > 2000 || !item.range?.end) continue;

      const end = offsetFromPosition(doc, item.range.end);
      if (end == null || end < 1) return null;

      // Closing labels are only meaningful when the server's range still ends
      // at the closing delimiter. Reject the entire notification if it is stale.
      const finalCharacter = doc.sliceString(end - 1, end);
      if (!VALID_CLOSING_CHARACTERS.has(finalCharacter)) return null;

      const line = doc.lineAt(end);
      const lineLabels = byLine.get(line.to) ?? [];
      // Match Dart-Code's ordering when several labels share a line.
      lineLabels.unshift(item.label.trim());
      byLine.set(line.to, lineLabels);
    }

    const ranges = [...byLine.entries()]
      .sort(([a], [b]) => a - b)
      .map(([position, lineLabels]) =>
        Decoration.widget({
          widget: new ClosingLabelWidget(" " + lineLabels.join(" ")),
          side: 1,
        }).range(position));

    return ranges.length ? RangeSet.of(ranges, true) : Decoration.none;
  }

  function registerView(uri: string | null, instance: any): void {
    if (!uri) return;
    let instances = viewsByUri.get(uri);
    if (!instances) {
      instances = new Set();
      viewsByUri.set(uri, instances);
    }
    instances.add(instance);
  }

  function unregisterView(uri: string | null, instance: any): void {
    if (!uri) return;
    const instances = viewsByUri.get(uri);
    if (!instances) return;
    instances.delete(instance);
    if (!instances.size) viewsByUri.delete(uri);
  }

  const editorExtension = ViewPlugin.fromClass(class {
    decorations = Decoration.none;
    uri: string | null = null;
    destroyed = false;

    constructor(readonly editor: any) {
      this.refreshUri();
    }

    refreshUri(): void {
      const nextUri = options.getDocumentUri(this.editor);
      if (nextUri === this.uri) return;
      unregisterView(this.uri, this);
      this.uri = nextUri;
      registerView(this.uri, this);
      const cached = this.uri ? labelsByUri.get(this.uri) : undefined;
      this.decorations = cached
        ? buildDecorations(this.editor.state.doc, cached) ?? Decoration.none
        : Decoration.none;
    }

    setLabels(labels: ClosingLabel[]): void {
      if (this.destroyed) return;
      const next = buildDecorations(this.editor.state.doc, labels);
      if (next == null) return;
      this.editor.dispatch({ effects: setDecorations.of(next) });
    }

    update(update: any): void {
      this.refreshUri();
      let receivedLabels = false;
      for (const transaction of update.transactions) {
        for (const effect of transaction.effects) {
          if (effect.is(setDecorations)) {
            this.decorations = effect.value;
            receivedLabels = true;
          }
        }
      }

      // Server notifications have no document version. Clear old positions
      // immediately after edits and wait for the server's next authoritative
      // notification instead of displaying labels at potentially wrong offsets.
      if (update.docChanged && !receivedLabels) {
        this.decorations = Decoration.none;
      }
    }

    destroy(): void {
      this.destroyed = true;
      unregisterView(this.uri, this);
      this.uri = null;
    }
  }, { decorations: (plugin: any) => plugin.decorations });

  return {
    clientCapabilities: {
      experimental: {
        closingLabels: {},
      },
    },
    notificationHandlers: {
      "dart/textDocument/publishClosingLabels": (_client: any, params: ClosingLabelsParams): boolean => {
        if (!params || typeof params.uri !== "string" || !Array.isArray(params.labels)) {
          return true;
        }

        const labels = params.labels.slice(0, MAX_LABELS_PER_DOCUMENT).filter(item =>
          item && typeof item.label === "string" && item.range?.end &&
          Number.isInteger(item.range.end.line) &&
          Number.isInteger(item.range.end.character));

        labelsByUri.delete(params.uri);
        labelsByUri.set(params.uri, labels);
        while (labelsByUri.size > MAX_CACHED_DOCUMENTS) {
          const oldestUri = labelsByUri.keys().next().value;
          if (oldestUri === undefined) break;
          labelsByUri.delete(oldestUri);
        }

        for (const instance of viewsByUri.get(params.uri) ?? []) {
          instance.setLabels(labels);
        }
        return true;
      },
    },
    editorExtension,
  };
}
