/**
 * Dart-Code-compatible Flutter UI Guides for Acode's shared CodeMirror 6 editor.
 *
 * Dart Analysis Server produces the Flutter Outline tree. This adapter only
 * turns NEW_INSTANCE parent/child relationships into visual indentation guides;
 * it deliberately does not parse Dart or infer widget structure from source.
 */
type LspPosition = { line: number; character: number };
type FlutterOutlineNode = {
  kind?: string;
  range?: { start: LspPosition; end: LspPosition };
  codeRange?: { start: LspPosition; end: LspPosition };
  children?: FlutterOutlineNode[];
};
type FlutterOutlineParams = { uri: string; outline: FlutterOutlineNode };
type UiGuidesOptions = { getDocumentUri: (view: any) => string | null };
type WidgetGuide = {
  start: { line: number; character: number };
  end: { line: number; character: number };
};

const MAX_CACHED_DOCUMENTS = 64;
const MAX_OUTLINE_NODES = 20000;
const MAX_GUIDES = 10000;
const NBSP = "\u00a0";
const VERTICAL = "│";
const HORIZONTAL = "─";
const BOTTOM = "╰";
const MIDDLE = "├";

function validPosition(position: any, doc: any): position is LspPosition {
  return !!position && Number.isInteger(position.line) &&
    Number.isInteger(position.character) && position.line >= 0 &&
    position.character >= 0 && position.line < doc.lines &&
    position.character <= doc.line(position.line + 1).length;
}

function offsetFromPosition(doc: any, position: LspPosition): number | null {
  if (!validPosition(position, doc)) return null;
  return doc.line(position.line + 1).from + position.character;
}

function firstNonWhitespace(doc: any, lineNumber: number): number {
  const text = doc.line(lineNumber + 1).text;
  const index = text.search(/\S/);
  return index < 0 ? text.length : index;
}

function extractGuides(doc: any, outline: FlutterOutlineNode): WidgetGuide[] | null {
  if (!outline?.range?.end) return null;
  // Dart-Code rejects outlines whose end position does not match the current
  // document length. The server does not currently include a document version.
  const outlineEnd = offsetFromPosition(doc, outline.range.end);
  if (outlineEnd !== doc.length) return null;

  const guides: WidgetGuide[] = [];
  const stack: FlutterOutlineNode[] = [outline];
  let visited = 0;
  while (stack.length) {
    const node = stack.pop()!;
    if (++visited > MAX_OUTLINE_NODES) return null;
    const children = Array.isArray(node.children) ? node.children : [];

    if (node.kind === "NEW_INSTANCE" && node.codeRange?.start) {
      const parentLine = node.codeRange.start.line;
      if (Number.isInteger(parentLine) && parentLine >= 0 && parentLine < doc.lines) {
        const startCharacter = firstNonWhitespace(doc, parentLine);
        for (const child of children) {
          const childLine = child?.codeRange?.start?.line;
          if (!Number.isInteger(childLine) || childLine <= parentLine ||
              childLine >= doc.lines) continue;
          guides.push({
            start: { line: parentLine, character: startCharacter },
            end: { line: childLine, character: firstNonWhitespace(doc, childLine) },
          });
          if (guides.length > MAX_GUIDES) return null;
        }
      }
    }

    // Reverse push to preserve the source tree's traversal order.
    for (let index = children.length - 1; index >= 0; index--) {
      const child = children[index];
      if (child && typeof child === "object") stack.push(child);
    }
  }
  return guides;
}

function buildGuideDecorations(doc: any, guides: WidgetGuide[], tabSize: number, view: any): any | null {
  if (!Array.isArray(guides)) return null;
  const byLine = new Map<number, WidgetGuide[]>();
  for (const guide of guides) {
    if (!validPosition(guide?.start, doc) || !validPosition(guide?.end, doc) ||
        guide.end.line < guide.start.line) return null;
    for (let line = guide.start.line; line <= guide.end.line; line++) {
      const lineGuides = byLine.get(line) ?? [];
      lineGuides.push(guide);
      byLine.set(line, lineGuides);
    }
  }

  const ranges: any[] = [];
  for (const [lineNumber, lineGuides] of byLine) {
    const line = doc.line(lineNumber + 1);
    const firstGuideCharacter = Math.min(...lineGuides.map(guide =>
      Math.min(guide.start.character, guide.end.character)));
    const lastGuideCharacter = Math.max(...lineGuides.map(guide =>
      Math.max(guide.start.character, guide.end.character)));
    const anchor = Math.max(line.length < firstGuideCharacter ? 0 : firstGuideCharacter, 0);
    const chars = new Array(Math.max(0, lastGuideCharacter)).fill(NBSP);

    for (const guide of lineGuides) {
      const start = guide.start.character;
      if (lineNumber !== guide.end.line) {
        if (chars[start] === NBSP) chars[start] = VERTICAL;
        else if (chars[start] === BOTTOM) chars[start] = MIDDLE;
      } else {
        for (let column = start; column <= guide.end.character; column++) {
          if (column >= chars.length) break;
          chars[column] = column === start ? BOTTOM : HORIZONTAL;
        }
      }
    }

    // Never paint over source code; guides only occupy indentation whitespace.
    chars.fill(NBSP, line.text.search(/\S/) < 0 ? line.length : line.text.search(/\S/), line.length);
    chars.splice(0, anchor);

    // LSP positions count tabs as one UTF-16 code unit; expand their visual
    // width so the overlay stays aligned with CodeMirror's tab rendering.
    const expanded: string[] = [];
    const safeTabSize = Number.isInteger(tabSize) && tabSize > 0 ? Math.min(tabSize, 16) : 2;
    for (let index = 0; index < chars.length; index++) {
      const character = chars[index];
      expanded.push(character);
      if (line.text[anchor + index] === "\t") {
        const pad = character === HORIZONTAL || character === BOTTOM || character === MIDDLE
          ? HORIZONTAL : NBSP;
        for (let extra = 1; extra < safeTabSize; extra++) expanded.push(pad);
      }
    }

    if (!expanded.length) continue;
    const element = document.createElement("span");
    element.className = "cm-dart-flutter-ui-guide";
    element.textContent = expanded.join("");
    element.setAttribute("aria-hidden", "true");
    element.style.cssText = [
      "display:inline-block",
      "width:0",
      "overflow:visible",
      "white-space:pre",
      "font:inherit",
      "line-height:inherit",
      "color:currentColor",
      "opacity:0.42",
      "pointer-events:none",
      "user-select:none",
    ].join(";");

    const widget = new (view.WidgetType ?? class {})();
    // WidgetType is not needed for rendering, but using a stable widget type
    // allows CodeMirror to reuse DOM when the guide text is unchanged.
    const decorationWidget = {
      eq(other: any) { return other?.text === element.textContent; },
      toDOM() { return element.cloneNode(true); },
      ignoreEvent() { return true; },
      get text() { return element.textContent; },
    };
    void widget;
    ranges.push(view.Decoration.widget({
      widget: decorationWidget,
      side: -1,
    }).range(line.from + anchor));
  }
  return ranges.length ? view.RangeSet.of(ranges, true) : view.Decoration.none;
}

export function createTermuxFlutterUiGuidesExtension(options: UiGuidesOptions): any {
  const acodeApi = (globalThis as any).acode;
  const state = acodeApi?.require?.("@codemirror/state");
  const view = acodeApi?.require?.("@codemirror/view");
  if (!state?.StateEffect || !state?.RangeSet || !view?.Decoration ||
      !view?.ViewPlugin || !view?.EditorView || !view?.WidgetType) {
    throw new Error("Acode shared CodeMirror modules are unavailable; cannot install Flutter UI Guides.");
  }

  const setDecorations = state.StateEffect.define();
  const outlinesByUri = new Map<string, FlutterOutlineNode[]>();
  const viewsByUri = new Map<string, Set<any>>();

  function register(uri: string | null, instance: any): void {
    if (!uri) return;
    let instances = viewsByUri.get(uri);
    if (!instances) viewsByUri.set(uri, instances = new Set());
    instances.add(instance);
  }
  function unregister(uri: string | null, instance: any): void {
    if (!uri) return;
    const instances = viewsByUri.get(uri);
    if (!instances) return;
    instances.delete(instance);
    if (!instances.size) viewsByUri.delete(uri);
  }

  const editorExtension = view.ViewPlugin.fromClass(class {
    decorations = view.Decoration.none;
    uri: string | null = null;
    destroyed = false;

    constructor(readonly editor: any) {
      this.refreshUri();
    }

    refreshUri(): boolean {
      const nextUri = options.getDocumentUri(this.editor);
      if (nextUri === this.uri) return false;
      unregister(this.uri, this);
      this.uri = nextUri;
      register(this.uri, this);
      const cached = this.uri ? outlinesByUri.get(this.uri) : undefined;
      this.decorations = cached
        ? buildForOutline(this.editor.state.doc, cached, this.editor)
        : view.Decoration.none;
      return true;
    }

    setOutline(outline: FlutterOutlineNode): void {
      if (this.destroyed) return;
      const next = buildForOutline(this.editor.state.doc, outline, this.editor);
      if (next == null) return;
      this.editor.dispatch({ effects: setDecorations.of(next) });
    }

    update(update: any): void {
      const uriChanged = this.refreshUri();
      let received = false;
      for (const transaction of update.transactions) {
        for (const effect of transaction.effects) {
          if (effect.is(setDecorations)) {
            this.decorations = effect.value;
            received = true;
          }
        }
      }
      if (update.docChanged && !received) {
        if (uriChanged && this.uri) {
          const cached = outlinesByUri.get(this.uri);
          this.decorations = cached
            ? buildForOutline(update.state.doc, cached, this.editor)
            : view.Decoration.none;
        } else {
          // Outline notifications have no version. Do not display stale guides
          // at mapped positions after a source edit; wait for fresh analysis.
          this.decorations = view.Decoration.none;
        }
      }
    }

    destroy(): void {
      this.destroyed = true;
      unregister(this.uri, this);
      this.uri = null;
    }
  }, { decorations: (instance: any) => instance.decorations });

  function buildForOutline(doc: any, outline: FlutterOutlineNode, editor: any): any | null {
    const guides = extractGuides(doc, outline);
    if (!guides) return null;
    return buildGuideDecorations(doc, guides, editor.state.tabSize, view);
  }

  return {
    notificationHandlers: {
      "dart/textDocument/publishFlutterOutline": (_client: any, params: FlutterOutlineParams): boolean => {
        if (!params || typeof params.uri !== "string" || !params.outline ||
            typeof params.outline !== "object") return true;
        outlinesByUri.delete(params.uri);
        outlinesByUri.set(params.uri, [params.outline]);
        while (outlinesByUri.size > MAX_CACHED_DOCUMENTS) {
          const oldestUri = outlinesByUri.keys().next().value;
          if (oldestUri === undefined) break;
          outlinesByUri.delete(oldestUri);
        }
        for (const instance of viewsByUri.get(params.uri) ?? []) {
          instance.setOutline(params.outline);
        }
        return true;
      },
    },
    editorExtension,
  };
}
