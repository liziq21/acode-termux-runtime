/**
 * Flutter UI Guides ported from Dart-Code's
 * extensions/dart/src/extension/decorations/flutter_ui_guides_decorations.ts.
 *
 * Dart Analysis Server owns the Flutter Outline tree. This module ports
 * Dart-Code's guide extraction and per-line zero-width "before" decorations;
 * it does not approximate the guides with editor-coordinate SVG paths.
 */
import { WidgetGuideTracker, type TrackedEdit } from "./flutterUiGuidesTracker";

type LspPosition = { line: number; character: number };
type FlutterOutlineNode = {
  kind?: string;
  range?: { start: LspPosition; end: LspPosition };
  codeRange?: { start: LspPosition; end: LspPosition };
  children?: FlutterOutlineNode[];
};
type FlutterOutlineParams = { uri: string; outline: FlutterOutlineNode };
type UiGuidesOptions = { getDocumentUri: (view: any) => string | null; customTracking?: boolean };
type WidgetGuide = { start: LspPosition; end: LspPosition };

const MAX_CACHED_DOCUMENTS = 64;
const MAX_OUTLINE_NODES = 20000;
const MAX_GUIDES = 10000;
const NON_BREAKING_SPACE = "\u00a0";
const VERTICAL_LINE = "│";
const HORIZONTAL_LINE = "─";
const BOTTOM_CORNER = "╰";
const MIDDLE_CORNER = "├";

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

/** Mirrors Dart-Code's recursive NEW_INSTANCE -> direct-child guide extraction. */
function extractGuides(doc: any, outline: FlutterOutlineNode): WidgetGuide[] | null {
  if (!outline?.range?.end) return null;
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
        const start = { line: parentLine, character: firstNonWhitespace(doc, parentLine) };
        for (const child of children) {
          const childLine = child?.codeRange?.start?.line;
          if (typeof childLine !== "number" || !Number.isInteger(childLine) ||
              childLine <= parentLine || childLine >= doc.lines) continue;
          guides.push({
            start,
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
  return guides;
}

export function createTermuxFlutterUiGuidesExtension(options: UiGuidesOptions): any {
  const acodeApi = (globalThis as any).acode;
  const state = acodeApi?.require?.("@codemirror/state");
  const view = acodeApi?.require?.("@codemirror/view");
  if (!state?.StateEffect || !state?.RangeSet ||
      !view?.Decoration || !view?.ViewPlugin || !view?.WidgetType || !view?.EditorView) {
    throw new Error("Acode shared CodeMirror modules are unavailable; cannot install Flutter UI Guides.");
  }

  const { StateEffect, RangeSet } = state;
  const { Decoration, EditorView, ViewPlugin, WidgetType } = view;
  const setDecorations = StateEffect.define();
  const guideDecorationField = state.StateField.define({
    create: () => Decoration.none,
    update(value: any, transaction: any) {
      let next = transaction.docChanged ? value.map(transaction.changes) : value;
      for (const effect of transaction.effects) {
        if (effect.is(setDecorations)) next = effect.value;
      }
      return next;
    },
    provide: (field: any) => EditorView.decorations.from(field),
  });
  const outlinesByUri = new Map<string, FlutterOutlineNode>();
  const customTracking = options.customTracking === true;
  const viewsByUri = new Map<string, Set<any>>();

  class GuideLineWidget extends WidgetType {
    constructor(readonly text: string, readonly identity: string) { super(); }

    eq(other: GuideLineWidget): boolean {
      return this.identity === other.identity;
    }

    toDOM(): HTMLSpanElement {
      const element = document.createElement("span");
      element.className = "cm-dart-flutter-ui-guides";
      element.textContent = this.text;
      element.style.cssText = [
        // VS Code's DecorationOptions.before uses width: 0. The glyphs are
        // painted over the source line and must never participate in inline
        // layout or push code to the right.
        "display:inline-block",
        "width:0",
        "overflow:visible",
        "white-space:pre",
        "font-style:normal",
        "font-weight:normal",
        "pointer-events:none",
        "user-select:none",
        "color:var(--dart-flutter-ui-guides-color,var(--cm-flutter-ui-guides-color,currentColor))",
        "opacity:.48",
        "margin:0 1px 0 -1px",
      ].join(";");
      return element;
    }

    // CanvasView does not call WidgetType.toDOM(). Its widget contract accepts
    // a text/cell representation, preserving the exact Unicode guide glyphs.
    toCanvas(view: any): any {
      let color = "#808080";
      let fontFamily = "monospace";
      let fontSize = 14;
      try {
        if (view?.dom) {
          const rootStyle = getComputedStyle(view.dom);
          const contentStyle = getComputedStyle(view.contentDOM ?? view.dom);
          color = rootStyle.getPropertyValue("--dart-flutter-ui-guides-color").trim() ||
            rootStyle.getPropertyValue("--cm-flutter-ui-guides-color").trim() ||
            contentStyle.color || color;
          fontFamily = contentStyle.fontFamily || fontFamily;
          fontSize = Number.parseFloat(contentStyle.fontSize) || fontSize;
        }
      } catch { /* Keep a visible fallback for detached CanvasViews. */ }
      return {
        // Match VS Code's renderOptions.before.width = "0": guides are
        // paint-only and must not reserve character cells in CanvasView.
        text: "",
        cells: 0,
        key: "dart-flutter-ui-guides:" + color + ":" + fontFamily + ":" + fontSize + ":" + this.identity,
        draw: (cx: any, _width: number, height: number) => {
          if (!this.text) return;
          cx.save();
          cx.font = "normal " + fontSize + "px " + fontFamily;
          cx.textAlign = "left";
          cx.textBaseline = "middle";
          cx.fillStyle = color;
          cx.globalAlpha = 0.48;
          cx.fillText(this.text, 0, height / 2);
          cx.restore();
        },
      };
    }

    ignoreEvent(): boolean { return true; }
  }

  /**
   * Exact Dart-Code line composition:
   * - anchor at the leftmost guide column (or column zero when line is shorter)
   * - mask guide glyphs where source text begins
   * - expand tabs to the editor's configured tab width
   * - emit a zero-width before-widget decoration
   */
  function buildDecorations(doc: any, tabSize: number, guides: WidgetGuide[]): any | null {
    if (!Array.isArray(guides)) return null;
    const guidesByLine = new Map<number, WidgetGuide[]>();
    for (const guide of guides) {
      if (!validPosition(guide?.start, doc) || !validPosition(guide?.end, doc) ||
          guide.end.line < guide.start.line) continue;
      for (let line = guide.start.line; line <= guide.end.line; line++) {
        let items = guidesByLine.get(line);
        if (!items) guidesByLine.set(line, items = []);
        items.push(guide);
      }
    }

    const ranges: any[] = [];
    for (const [lineNumber, lineGuides] of guidesByLine) {
      const line = doc.line(lineNumber + 1);
      const firstGuideChar = Math.min(...lineGuides.map(g => Math.min(g.start.character, g.end.character)));
      const lastGuideChar = Math.max(...lineGuides.map(g => Math.max(g.start.character, g.end.character)));
      const anchor = Math.max(line.length < firstGuideChar ? 0 : firstGuideChar, 0);
      const chars: string[] = new Array(lastGuideChar).fill(NON_BREAKING_SPACE);

      for (const guide of lineGuides) {
        if (lineNumber !== guide.end.line) {
          if (chars[guide.start.character] === NON_BREAKING_SPACE) {
            chars[guide.start.character] = VERTICAL_LINE;
          } else if (chars[guide.start.character] === BOTTOM_CORNER) {
            chars[guide.start.character] = MIDDLE_CORNER;
          }
        } else {
          for (let column = guide.start.character; column <= guide.end.character; column++) {
            chars[column] = column === guide.start.character ? BOTTOM_CORNER : HORIZONTAL_LINE;
          }
        }
      }

      // Do not draw over any source text.
      const firstCodeChar = firstNonWhitespace(doc, lineNumber);
      // Match VS Code's Array.fill(): mask only guide cells that already
      // exist. Extending the array to the source line length adds phantom
      // decoration columns and can affect CanvasView's visual measurement.
      chars.fill(NON_BREAKING_SPACE, firstCodeChar, line.length);
      chars.splice(0, anchor);

      const tabAdjusted: string[] = [];
      for (let index = 0; index < chars.length; index++) {
        const char = chars[index];
        tabAdjusted.push(char);
        if (line.text[anchor + index] === "\t") {
          const pad = char === HORIZONTAL_LINE || char === BOTTOM_CORNER || char === MIDDLE_CORNER
            ? HORIZONTAL_LINE : NON_BREAKING_SPACE;
          for (let count = 0; count < Math.max(0, tabSize - 1); count++) tabAdjusted.push(pad);
        }
      }

      const text = tabAdjusted.join("");
      const identity = lineNumber + ":" + anchor + ":" + text;
      ranges.push(Decoration.widget({
        widget: new GuideLineWidget(text, identity),
        side: -1,
      }).range(line.from + anchor));
    }
    return ranges.length ? RangeSet.of(ranges, true) : Decoration.none;
  }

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

  const editorExtension = [
    guideDecorationField,
    ViewPlugin.fromClass(class {
    uri: string | null = null;
    destroyed = false;
    // Invalidates deferred renders when a newer outline, document binding,
    // edit transaction, or destroy supersedes their captured guide positions.
    renderGeneration = 0;

    readonly manager = (globalThis as any).editorManager;
    readonly onActiveEditorChanged = (): void => this.refreshUri();

    constructor(readonly editor: any) {
      this.refreshUri();
      // Acode may reuse EditorViews while switching tabs. Unlike a CodeMirror
      // document transaction, that transition does not guarantee a ViewPlugin
      // update, so observe the same manager lifecycle as Dart-Code's active
      // TextEditor listener.
      for (const event of ["switch-file", "file-loaded", "new-file"]) {
        this.manager?.on?.(event, this.onActiveEditorChanged);
      }
    }

    refreshUri(): void {
      const nextUri = options.getDocumentUri(this.editor);
      if (nextUri === this.uri) return;
      const generation = ++this.renderGeneration;
      // A reused EditorView can now represent a different document. Never let
      // endpoints from the previous document survive when the new URI has no
      // cached Outline (or while its next Outline is still in flight).
      this.tracker?.clear();
      unregister(this.uri, this);
      this.uri = nextUri;
      register(this.uri, this);
      queueMicrotask(() => {
        if (this.destroyed || generation !== this.renderGeneration) return;
        this.editor.dispatch({ effects: setDecorations.of(Decoration.none) });
      });
      // The analyzer's file tracker retains the last outline per document.
      // Reapply it when a view is created or rebound, just like Dart-Code's
      // buildForTextEditor() on active-editor changes.
      const cached = nextUri ? outlinesByUri.get(nextUri) : undefined;
      if (cached) {
        queueMicrotask(() => {
          if (!this.destroyed && this.uri === nextUri) this.setOutline(cached);
        });
      }
    }

    tabSize(): number {
      try {
        const facet = state.EditorState?.tabSize;
        const value = facet && this.editor.state.facet ? this.editor.state.facet(facet) : 2;
        return Number.isInteger(value) && value > 0 && value <= 32 ? value : 2;
      } catch { return 2; }
    }

    readonly tracker = customTracking ? new WidgetGuideTracker() : undefined;

    setOutline(outline: FlutterOutlineNode): void {
      if (this.destroyed || !this.uri || options.getDocumentUri(this.editor) !== this.uri) return;
      const generation = ++this.renderGeneration;
      this.tracker?.clear();
      const doc = this.editor.state.doc;
      const guides = extractGuides(doc, outline);
      if (!guides) {
        // An Outline can arrive while the editor document has already moved
        // beyond the analyzer snapshot. Do not leave decorations from the
        // previous Outline visible against the newer source text.
        if (generation === this.renderGeneration) {
          this.editor.dispatch({ effects: setDecorations.of(Decoration.none) });
        }
        return;
      }
      this.tracker?.trackDoc(doc, guides);
      const next = buildDecorations(doc, this.tabSize(), guides);
      if (next == null || generation !== this.renderGeneration) return;
      this.editor.dispatch({ effects: setDecorations.of(next) });
    }

    update(update: any): void {
      this.refreshUri();
      if (!customTracking || !this.tracker || !update.docChanged) return;

      const edits: TrackedEdit[] = [];
      update.changes.iterChanges((fromA: number, toA: number, _fromB: number, _toB: number, inserted: any) => {
        edits.push({
          rangeOffset: fromA,
          rangeLength: toA - fromA,
          textLength: inserted.length,
        });
      });
      const guides = this.tracker.update(update.state.doc, edits);
      const generation = ++this.renderGeneration;
      // ViewPlugin updates run inside CodeMirror's update cycle; dispatching
      // here would be re-entrant. Apply the recomputed guides afterwards.
      // A later edit or Outline can supersede this snapshot before the
      // microtask runs, so only the newest generation may write decorations.
      queueMicrotask(() => {
        if (this.destroyed || this.editor.destroyed || !this.tracker ||
            generation !== this.renderGeneration) return;
        const doc = this.editor.state.doc;
        const next = buildDecorations(doc, this.tabSize(), guides);
        if (next != null) this.editor.dispatch({ effects: setDecorations.of(next) });
      });
    }

    destroy(): void {
      this.destroyed = true;
      this.renderGeneration++;
      for (const event of ["switch-file", "file-loaded", "new-file"]) {
        this.manager?.off?.(event, this.onActiveEditorChanged);
      }
      unregister(this.uri, this);
      this.tracker?.clear();
      this.uri = null;
    }
    }),
  ];

  return {
    notificationHandlers: {
      "dart/textDocument/publishFlutterOutline": (_client: any, params: FlutterOutlineParams): boolean => {
        if (!params || typeof params.uri !== "string" || !params.outline ||
            typeof params.outline !== "object") return true;
        outlinesByUri.delete(params.uri);
        outlinesByUri.set(params.uri, params.outline);
        while (outlinesByUri.size > MAX_CACHED_DOCUMENTS) {
          const oldest = outlinesByUri.keys().next().value;
          if (oldest === undefined) break;
          outlinesByUri.delete(oldest);
        }
        for (const instance of viewsByUri.get(params.uri) ?? []) instance.setOutline(params.outline);
        return true;
      },
    },
    editorExtension,
  };
}
