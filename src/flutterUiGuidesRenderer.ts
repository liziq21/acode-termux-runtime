/**
 * Flutter UI Guides ported from Dart-Code's
 * extensions/dart/src/extension/decorations/flutter_ui_guides_decorations.ts.
 *
 * Dart Analysis Server owns the Flutter Outline tree. This module ports
 * Dart-Code's guide extraction and per-line zero-width "before" decorations;
 * it does not approximate the guides with editor-coordinate SVG paths.
 */
import { WidgetGuideTracker, type TrackedEdit } from "./flutterUiGuidesTracker";
import type { DartAnalyzerFileTracker } from "./dartAnalyzerFileTracker";

export type FlutterUiGuidesConfiguration = { enabled: boolean; customTracking: boolean };
/** Owns the live lifecycle of the Flutter UI Guides manager. */
export class FlutterUiGuidesController {
  enabled = false;
  customTracking = false;
  private readonly listeners = new Set<(configuration: FlutterUiGuidesConfiguration) => void>();
  configure(enabled: boolean, customTracking: boolean): void {
    enabled = enabled === true; customTracking = customTracking === true;
    if (this.enabled === enabled && this.customTracking === customTracking) return;
    this.enabled = enabled; this.customTracking = customTracking;
    const configuration = { enabled, customTracking };
    for (const listener of [...this.listeners]) {
      try { listener(configuration); } catch (error) { console.error('[Flutter UI Guides] Configuration listener failed', error); }
    }
  }
  subscribe(listener: (configuration: FlutterUiGuidesConfiguration) => void): () => void {
    this.listeners.add(listener); listener({ enabled: this.enabled, customTracking: this.customTracking });
    return () => this.listeners.delete(listener);
  }
}
type LspPosition = { line: number; character: number };
type FlutterOutlineNode = {
  kind?: string;
  range?: { start: LspPosition; end: LspPosition };
  codeRange?: { start: LspPosition; end: LspPosition };
  children?: FlutterOutlineNode[];
};
type FlutterOutlineParams = { uri: string; outline: FlutterOutlineNode };
type UiGuidesOptions = { getDocumentUri: (view: any) => string | null; fileTracker: DartAnalyzerFileTracker; controller: FlutterUiGuidesController };
type WidgetGuide = { start: LspPosition; end: LspPosition };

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
      const devicePixelRatio = Number.isFinite(view?.dpr) && view.dpr > 0 ? view.dpr : 1;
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
        // CanvasView rasterizes widget images at device-pixel dimensions and
        // passes those physical dimensions to draw(). CSS font sizes must be
        // converted to the same coordinate space or glyphs render undersized
        // (and their metrics no longer match the editor's cell grid) on DPR>1.
        if (Number.isFinite(view?.fontSizePx) && view.fontSizePx > 0) {
          fontSize = view.fontSizePx;
        }
      } catch { /* Keep a visible fallback for detached CanvasViews. */ }
      fontSize *= devicePixelRatio;
      return {
        // Match VS Code's renderOptions.before.width = "0": guides are
        // paint-only and must not reserve character cells in CanvasView.
        text: "",
        // CanvasView uses cells twice: as the raster width for draw(), and
        // as part of the inline layout width (cells + padLeft + padRight).
        // Keep the raster wide enough for every guide glyph, but cancel that
        // width in layout. A tiny positive remainder keeps CanvasView's
        // scene builder from dropping zero-width labels before drawing them.
        cells: this.text.length,
        padRight: -this.text.length + Number.EPSILON * Math.max(1, this.text.length),
        key: "dart-flutter-ui-guides:" + color + ":" + fontFamily + ":" + fontSize + ":" + this.identity,
        draw: (cx: any, width: number, height: number) => {
          if (!this.text) return;
          // CanvasView passes device-pixel dimensions to this callback.
          // Center each glyph in its corresponding device-pixel cell.
          const cellWidth = width / this.text.length;
          if (!(cellWidth > 0) || !Number.isFinite(cellWidth)) return;
          cx.save();
          cx.font = "normal " + fontSize + "px " + fontFamily;
          cx.textAlign = "center";
          cx.textBaseline = "middle";
          cx.fillStyle = color;
          cx.globalAlpha = 0.48;
          for (let index = 0; index < this.text.length; index++) {
            const character = this.text[index];
            if (character !== NON_BREAKING_SPACE) {
              cx.fillText(character, (index + 0.5) * cellWidth, height / 2);
            }
          }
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

  const editorExtension = [
    guideDecorationField,
    ViewPlugin.fromClass(class {
    uri: string | null = null;
    destroyed = false;
    enabled = false;
    customTracking = false;
    tracker?: WidgetGuideTracker;
    unsubscribeFlutterOutline?: () => void;
    unsubscribeConfiguration: () => void = () => {};
    renderGeneration = 0;
    readonly manager = (globalThis as any).editorManager;
    readonly onActiveEditorChanged = (): void => this.refreshUri();

    constructor(readonly editor: any) {
      this.refreshUri();
      for (const event of ["switch-file", "file-loaded", "new-file"]) this.manager?.on?.(event, this.onActiveEditorChanged);
      this.unsubscribeConfiguration = options.controller.subscribe(configuration => {
        this.configure(configuration.enabled, configuration.customTracking);
      });
    }

    configure(enabled: boolean, customTracking: boolean): void {
      if (this.enabled === enabled && this.customTracking === customTracking) return;
      this.enabled = enabled;
      this.customTracking = customTracking;
      const generation = ++this.renderGeneration;
      this.tracker?.clear();
      this.tracker = enabled && customTracking ? new WidgetGuideTracker() : undefined;
      if (enabled && !this.unsubscribeFlutterOutline) {
        this.unsubscribeFlutterOutline = options.fileTracker.onFlutterOutline(change => {
          if (!this.destroyed && this.enabled && change.uri === this.uri) this.setOutline(change.outline);
        });
      } else if (!enabled && this.unsubscribeFlutterOutline) {
        this.unsubscribeFlutterOutline();
        this.unsubscribeFlutterOutline = undefined;
      }
      if (!enabled) {
        queueMicrotask(() => {
          if (!this.destroyed && generation === this.renderGeneration) this.editor.dispatch({ effects: setDecorations.of(Decoration.none) });
        });
        return;
      }
      const cached = this.uri ? options.fileTracker.getFlutterOutlineFor(this.uri) : null;
      if (cached) {
        const currentUri = this.uri;
        queueMicrotask(() => {
          if (!this.destroyed && this.enabled && this.uri === currentUri &&
              generation === this.renderGeneration) this.setOutline(cached);
        });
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
      this.uri = nextUri;
      queueMicrotask(() => {
        if (this.destroyed || generation !== this.renderGeneration) return;
        this.editor.dispatch({ effects: setDecorations.of(Decoration.none) });
      });
      // The analyzer's file tracker retains the last outline per document.
      // Reapply it when a view is created or rebound, just like Dart-Code's
      // buildForTextEditor() on active-editor changes.
      const cached = this.enabled && nextUri ? options.fileTracker.getFlutterOutlineFor(nextUri) : null;
      if (cached) {
        queueMicrotask(() => {
          // A newer Outline publication, configuration change, document edit,
          // or subsequent rebind supersedes this cached snapshot. Without the
          // generation check an older cached Outline can overwrite a newer
          // publication that arrived before this microtask runs.
          if (!this.destroyed && this.uri === nextUri &&
              generation === this.renderGeneration) this.setOutline(cached);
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


    setOutline(outline: FlutterOutlineNode): void {
      if (this.destroyed || !this.enabled || !this.uri || options.getDocumentUri(this.editor) !== this.uri) return;
      const generation = ++this.renderGeneration;
      this.tracker?.clear();
      const guides = extractGuides(this.editor.state.doc, outline);
      if (!guides) return;
      this.tracker?.trackDoc(this.editor.state.doc, guides);
      const next = buildDecorations(this.editor.state.doc, this.tabSize(), guides);
      if (next == null || generation !== this.renderGeneration) return;
      this.editor.dispatch({ effects: setDecorations.of(next) });
    }

    update(update: any): void {
      this.refreshUri();
      if (!this.enabled || !this.customTracking || !this.tracker || !update.docChanged) return;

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
      this.tracker?.clear();
      this.unsubscribeFlutterOutline?.();
      this.unsubscribeFlutterOutline = undefined;
      this.unsubscribeConfiguration();
      this.uri = null;
    }
    }),
  ];

  return { editorExtension };
}
