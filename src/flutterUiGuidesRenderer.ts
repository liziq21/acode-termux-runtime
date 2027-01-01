/**
 * Dart-Code-compatible Flutter UI Guides for Acode's shared CodeMirror 6 editor.
 *
 * Dart Analysis Server produces the Flutter Outline tree. This adapter only
 * turns NEW_INSTANCE parent/child relationships into SVG guides. The SVG is
 * an editor overlay: it never inserts text or decorations into document flow.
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
const MAX_VISIBLE_GUIDES = 1000;
const SVG_NS = "http://www.w3.org/2000/svg";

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
  // Flutter Outline notifications have no document version. Reject an outline
  // that clearly belongs to a different document snapshot.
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
          if (typeof childLine !== "number" || !Number.isInteger(childLine) ||
              childLine <= parentLine || childLine >= doc.lines) continue;
          guides.push({
            start: { line: parentLine, character: startCharacter },
            end: { line: childLine, character: firstNonWhitespace(doc, childLine) },
          });
          if (guides.length > MAX_GUIDES) return null;
        }
      }
    }

    for (let index = children.length - 1; index >= 0; index--) {
      const child = children[index];
      if (child && typeof child === "object") stack.push(child);
    }
  }
  // Rendering is viewport-scoped. Sorting once lets each scroll frame jump
  // directly to the first potentially visible parent instead of resolving DOM
  // coordinates and creating SVG nodes for every guide in a large file.
  guides.sort((a, b) => a.start.line - b.start.line ||
    a.end.line - b.end.line || a.start.character - b.start.character);
  return guides;
}

function createSvgElement(name: string): SVGElement {
  return document.createElementNS(SVG_NS, name);
}

export function createTermuxFlutterUiGuidesExtension(options: UiGuidesOptions): any {
  const acodeApi = (globalThis as any).acode;
  const view = acodeApi?.require?.("@codemirror/view");
  if (!view?.ViewPlugin || !view?.EditorView) {
    throw new Error("Acode shared CodeMirror modules are unavailable; cannot install Flutter UI Guides.");
  }

  const outlinesByUri = new Map<string, FlutterOutlineNode>();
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
    uri: string | null = null;
    guides: WidgetGuide[] = [];
    destroyed = false;
    readonly overlay: SVGSVGElement;
    readonly strokes: SVGGElement;
    frame = 0;
    readonly onScroll = (): void => this.scheduleRender();

    constructor(readonly editor: any) {
      this.overlay = createSvgElement("svg") as SVGSVGElement;
      this.overlay.classList.add("cm-dart-flutter-ui-guides");
      this.overlay.setAttribute("aria-hidden", "true");
      this.overlay.setAttribute("focusable", "false");
      this.overlay.style.cssText = [
        "position:absolute",
        "inset:0",
        "width:100%",
        "height:100%",
        "overflow:hidden",
        "pointer-events:none",
        "z-index:10",
      ].join(";");
      this.strokes = createSvgElement("g") as SVGGElement;
      this.strokes.setAttribute("fill", "none");
      this.strokes.setAttribute("stroke", "currentColor");
      this.strokes.setAttribute("stroke-width", "0.85");
      this.strokes.setAttribute("stroke-opacity", "0.16");
      this.strokes.setAttribute("stroke-linecap", "round");
      this.strokes.setAttribute("stroke-linejoin", "round");
      this.overlay.append(this.strokes);
      this.editor.dom.appendChild(this.overlay);
      this.editor.scrollDOM?.addEventListener("scroll", this.onScroll, { passive: true });
      if (typeof window !== "undefined") window.addEventListener("resize", this.onScroll, { passive: true });
      this.refreshUri();
      this.render();
    }

    refreshUri(): boolean {
      const nextUri = options.getDocumentUri(this.editor);
      if (nextUri === this.uri) return false;
      unregister(this.uri, this);
      this.uri = nextUri;
      register(this.uri, this);
      const cached = this.uri ? outlinesByUri.get(this.uri) : undefined;
      const guides = cached ? extractGuides(this.editor.state.doc, cached) : null;
      this.guides = guides ?? [];
      return true;
    }

    setOutline(outline: FlutterOutlineNode): void {
      if (this.destroyed) return;
      const guides = extractGuides(this.editor.state.doc, outline);
      if (!guides) {
        this.guides = [];
      } else {
        this.guides = guides;
      }
      this.render();
    }

    scheduleRender(): void {
      if (this.destroyed || this.frame) return;
      this.frame = requestAnimationFrame(() => {
        this.frame = 0;
        this.render();
      });
    }

    render(): void {
      if (this.destroyed) return;
      const rootRect = this.editor.dom.getBoundingClientRect();
      const width = Math.max(0, this.editor.dom.clientWidth);
      const height = Math.max(0, this.editor.dom.clientHeight);
      this.overlay.setAttribute("width", String(width));
      this.overlay.setAttribute("height", String(height));
      this.overlay.setAttribute("viewBox", `0 0 ${width} ${height}`);
      this.strokes.replaceChildren();
      if (!width || !height || !this.guides.length) return;

      const doc = this.editor.state.doc;
      const viewport = this.editor.viewport ?? { from: 0, to: doc.length };
      const firstVisibleLine = doc.lineAt(viewport.from).number - 1;
      const lastVisibleLine = doc.lineAt(viewport.to).number - 1;

      // Guides are sorted by their parent line. Binary-search the viewport's
      // first line, then build SVG only for guides whose two endpoints are
      // visible. Off-screen ancestors are intentionally omitted: their
      // coordinates are unavailable to CodeMirror and they cannot be seen.
      let low = 0;
      let high = this.guides.length;
      while (low < high) {
        const middle = (low + high) >>> 1;
        if (this.guides[middle].start.line < firstVisibleLine) low = middle + 1;
        else high = middle;
      }
      let rendered = 0;
      for (let index = low; index < this.guides.length && rendered < MAX_VISIBLE_GUIDES; index++) {
        const guide = this.guides[index];
        if (guide.start.line > lastVisibleLine) break;
        if (guide.end.line > lastVisibleLine || guide.end.line <= guide.start.line) continue;
        const startOffset = offsetFromPosition(doc, guide.start);
        const endOffset = offsetFromPosition(doc, guide.end);
        if (startOffset == null || endOffset == null) continue;
        const startRect = this.editor.coordsAtPos(startOffset);
        const endRect = this.editor.coordsAtPos(endOffset);
        if (!startRect || !endRect) continue;

        const x1 = startRect.left - rootRect.left;
        const x2 = endRect.left - rootRect.left;
        const y1 = startRect.bottom - rootRect.top - 1;
        const y2 = (endRect.top + endRect.bottom) / 2 - rootRect.top;
        if (![x1, x2, y1, y2].every(Number.isFinite)) continue;
        // A small rounded elbow connects the parent guide to the child widget.
        const bend = Math.min(4, Math.max(1, Math.abs(x2 - x1) / 2));
        const direction = x2 >= x1 ? 1 : -1;
        const elbowX = x1 + direction * bend;
        const pathData = `M ${x1} ${y1} L ${x1} ${y2 - 3} Q ${x1} ${y2} ${elbowX} ${y2} L ${x2} ${y2}`;
        const path = createSvgElement("path") as SVGPathElement;
        path.setAttribute("d", pathData);
        this.strokes.appendChild(path);
        rendered++;
      }
    }

    update(update: any): void {
      const uriChanged = this.refreshUri();
      if (update.docChanged) {
        // Never retain guides after an edit: the server notification has no
        // version, so mapped or cached positions could point at the wrong code.
        this.guides = [];
        if (this.uri) outlinesByUri.delete(this.uri);
      }
      if (uriChanged || update.docChanged || update.viewportChanged || update.geometryChanged) {
        this.render();
      }
    }

    destroy(): void {
      this.destroyed = true;
      unregister(this.uri, this);
      this.uri = null;
      this.editor.scrollDOM?.removeEventListener("scroll", this.onScroll);
      if (typeof window !== "undefined") window.removeEventListener("resize", this.onScroll);
      if (this.frame) cancelAnimationFrame(this.frame);
      this.frame = 0;
      this.overlay.remove();
      this.guides = [];
    }
  });

  return {
    notificationHandlers: {
      "dart/textDocument/publishFlutterOutline": (_client: any, params: FlutterOutlineParams): boolean => {
        if (!params || typeof params.uri !== "string" || !params.outline ||
            typeof params.outline !== "object") return true;
        outlinesByUri.delete(params.uri);
        outlinesByUri.set(params.uri, params.outline);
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
