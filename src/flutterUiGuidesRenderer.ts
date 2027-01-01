/**
 * Flutter UI Guides ported from Dart-Code's
 * extensions/dart/src/extension/decorations/flutter_ui_guides_decorations.ts.
 *
 * DOM CodeMirror uses the original zero-width inline widget. CanvasView cannot
 * draw an arbitrary zero-cell widget: its DOM-derived label is measured as a
 * positive-width canvas label, while its native zero-width path only supports
 * lint-point triangles. CanvasView therefore gets no guide widget decoration;
 * the same guide strings are painted in a clipped, non-interactive DOM layer
 * using CanvasView's public position geometry.
 */
import { WidgetGuideTracker, type TrackedEdit } from "./flutterUiGuidesTracker";
import type { DartAnalyzerFileTracker } from "./dartAnalyzerFileTracker";

export type FlutterUiGuidesConfiguration = { enabled: boolean; customTracking: boolean };

export class FlutterUiGuidesController {
  enabled = false;
  customTracking = false;
  private readonly listeners = new Set<(configuration: FlutterUiGuidesConfiguration) => void>();

  configure(enabled: boolean, customTracking: boolean): void {
    enabled = enabled === true;
    customTracking = customTracking === true;
    if (this.enabled === enabled && this.customTracking === customTracking) return;
    this.enabled = enabled;
    this.customTracking = customTracking;
    const configuration = { enabled, customTracking };
    for (const listener of [...this.listeners]) {
      try { listener(configuration); }
      catch (error) { console.error("[Flutter UI Guides] Configuration listener failed", error); }
    }
  }

  subscribe(listener: (configuration: FlutterUiGuidesConfiguration) => void): () => void {
    this.listeners.add(listener);
    listener({ enabled: this.enabled, customTracking: this.customTracking });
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
type UiGuidesOptions = {
  getDocumentUri: (view: any) => string | null;
  fileTracker: DartAnalyzerFileTracker;
  controller: FlutterUiGuidesController;
};
type WidgetGuide = { start: LspPosition; end: LspPosition };
type GuideLine = { from: number; text: string; identity: string };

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

/** Same NEW_INSTANCE -> direct-child extraction as Dart-Code. */
function extractGuides(doc: any, outline: FlutterOutlineNode): WidgetGuide[] | null {
  if (!outline?.range?.end) return null;
  const outlineEnd = offsetFromPosition(doc, outline.range.end);
  if (outlineEnd !== doc.length) return null;

  const guides: WidgetGuide[] = [];
  const visit = (node: FlutterOutlineNode): void => {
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
        }
      }
    }
    for (const child of children) if (child && typeof child === "object") visit(child);
  };
  visit(outline);
  return guides;
}

export function createTermuxFlutterUiGuidesExtension(options: UiGuidesOptions): any {
  const acodeApi = (globalThis as any).acode;
  const state = acodeApi?.require?.("@codemirror/state");
  const view = acodeApi?.require?.("@codemirror/view");
  if (!state?.StateEffect || !state?.RangeSet || !state?.EditorState ||
      !view?.Decoration || !view?.ViewPlugin || !view?.WidgetType || !view?.EditorView) {
    throw new Error("Acode shared CodeMirror modules are unavailable; cannot install Flutter UI Guides.");
  }

  const { StateEffect, RangeSet } = state;
  const { Decoration, EditorView, ViewPlugin, WidgetType } = view;
  const setDecorations = StateEffect.define();
  const decorationField = state.StateField.define({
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

    eq(other: GuideLineWidget): boolean { return this.identity === other.identity; }

    toDOM(): HTMLSpanElement {
      const element = document.createElement("span");
      element.className = "cm-dart-flutter-ui-guides";
      element.textContent = this.text;
      element.style.cssText = [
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
        "margin:0",
      ].join(";");
      return element;
    }

    ignoreEvent(): boolean { return true; }
  }

  /** Direct port of Dart-Code's buildDecorations() string composition. */
  function buildGuideLines(doc: any, tabSize: number, guides: WidgetGuide[]): GuideLine[] {
    const guidesByLine = new Map<number, WidgetGuide[]>();
    for (const guide of guides) {
      for (let line = guide.start.line; line <= guide.end.line; line++) {
        let items = guidesByLine.get(line);
        if (!items) guidesByLine.set(line, items = []);
        items.push(guide);
      }
    }

    const result: GuideLine[] = [];
    for (const [lineNumber, lineGuides] of guidesByLine) {
      const line = doc.line(lineNumber + 1);
      const firstGuideChar = Math.min(...lineGuides.map(g => Math.min(g.start.character, g.end.character)));
      const lastGuideChar = Math.max(...lineGuides.map(g => Math.max(g.start.character, g.end.character)));
      const anchorPoint = Math.max(line.length < firstGuideChar ? 0 : firstGuideChar, 0);
      const decorationString: string[] = new Array<string>(lastGuideChar).fill(NON_BREAKING_SPACE);

      for (const guide of lineGuides) {
        if (lineNumber !== guide.end.line) {
          if (decorationString[guide.start.character] === NON_BREAKING_SPACE)
            decorationString[guide.start.character] = VERTICAL_LINE;
          else if (decorationString[guide.start.character] === BOTTOM_CORNER)
            decorationString[guide.start.character] = MIDDLE_CORNER;
        } else {
          for (let column = guide.start.character; column <= guide.end.character; column++)
            decorationString[column] = column === guide.start.character ? BOTTOM_CORNER : HORIZONTAL_LINE;
        }
      }

      const firstCodeChar = firstNonWhitespace(doc, lineNumber);
      decorationString.fill(NON_BREAKING_SPACE, firstCodeChar, line.length);
      decorationString.splice(0, anchorPoint);

      const tabAdjusted: string[] = [];
      for (let index = 0; index < decorationString.length; index++) {
        const char = decorationString[index];
        tabAdjusted.push(char);
        if (line.text[anchorPoint + index] === "\t") {
          const pad = char === HORIZONTAL_LINE || char === BOTTOM_CORNER || char === MIDDLE_CORNER
            ? HORIZONTAL_LINE : NON_BREAKING_SPACE;
          for (let count = 0; count < tabSize - 1; count++) tabAdjusted.push(pad);
        }
      }

      const text = tabAdjusted.join("");
      if (!text) continue;
      result.push({
        from: line.from + anchorPoint,
        text,
        identity: lineNumber + ":" + anchorPoint + ":" + text,
      });
    }
    return result;
  }

  function buildDecorations(lines: GuideLine[]): any {
    if (!lines.length) return Decoration.none;
    return RangeSet.of(lines.map(line => Decoration.widget({
      widget: new GuideLineWidget(line.text, line.identity),
      side: -1,
    }).range(line.from)), true);
  }

  // One analyzer subscription shared by all editor instances, as opposed to
  // one subscription per ViewPlugin. Each view still owns its document state.
  const instances = new Set<any>();
  const editorManager = (globalThis as any).editorManager;
  const activeEditorEvents = ["switch-file", "file-loaded", "new-file"];
  let unsubscribeOutline: (() => void) | undefined;
  let subscriptionsActive = false;

  const refreshAllViews = (): void => {
    for (const instance of instances) instance.refreshUri();
  };
  const handleOutline = (change: FlutterOutlineParams): void => {
    for (const instance of instances) {
      if (!instance.destroyed && instance.enabled && change.uri === instance.uri)
        instance.setOutline(change.outline);
    }
  };
  const registerInstance = (instance: any): void => {
    instances.add(instance);
    if (subscriptionsActive) return;
    subscriptionsActive = true;
    for (const event of activeEditorEvents) editorManager?.on?.(event, refreshAllViews);
    unsubscribeOutline = options.fileTracker.onFlutterOutline(handleOutline);
  };
  const unregisterInstance = (instance: any): void => {
    instances.delete(instance);
    if (instances.size || !subscriptionsActive) return;
    subscriptionsActive = false;
    for (const event of activeEditorEvents) editorManager?.off?.(event, refreshAllViews);
    unsubscribeOutline?.();
    unsubscribeOutline = undefined;
  };

  const editorExtension = [
    decorationField,
    ViewPlugin.fromClass(class {
      uri: string | null = null;
      destroyed = false;
      enabled = false;
      customTracking = false;
      tracker?: WidgetGuideTracker;
      unsubscribeConfiguration: () => void = () => {};
      renderGeneration = 0;
      readonly isCanvasRenderer: boolean;
      guideLines: GuideLine[] = [];
      overlay?: HTMLCanvasElement;
      overlayFrame = 0;
      overlayResizeObserver?: ResizeObserver;
      readonly overlayScrollHandler = () => this.scheduleOverlayRender();

      constructor(readonly editor: any) {
        this.isCanvasRenderer = !!this.editor?.canvas &&
          this.editor.canvas.nodeType === 1 && this.editor.canvas.tagName === "CANVAS";
        registerInstance(this);
        this.refreshUri();
        this.initializeOverlay();
        this.unsubscribeConfiguration = options.controller.subscribe(configuration => {
          this.configure(configuration.enabled, configuration.customTracking);
        });
      }

      private initializeOverlay(): void {
        // Identify CanvasView by its drawing-canvas property. Draw guides
        // into a transparent 2D canvas using the same font metrics and
        // baseline as CanvasView's GlyphAtlas renderer.
        if (!this.isCanvasRenderer || !this.editor?.scrollDOM ||
            typeof this.editor.coordsAtPos !== "function" ||
            typeof this.editor.cellWidth !== "number" || typeof this.editor.lineHeight !== "number") return;
        const layer = document.createElement("canvas");
        layer.className = "cm-dart-flutter-ui-guides-layer";
        layer.setAttribute("aria-hidden", "true");
        layer.style.cssText = "position:absolute;inset:0;width:100%;height:100%;overflow:hidden;pointer-events:none;user-select:none;z-index:4;";
        this.editor.scrollDOM.appendChild(layer);
        this.overlay = layer;
        this.editor.scrollDOM.addEventListener("scroll", this.overlayScrollHandler, { passive: true });
        window.addEventListener("resize", this.overlayScrollHandler, { passive: true });
        this.overlayResizeObserver = new ResizeObserver(this.overlayScrollHandler);
        this.overlayResizeObserver.observe(this.editor.scrollDOM);
      }
      private scheduleOverlayRender(): void {
        if (!this.overlay || this.destroyed || this.overlayFrame) return;
        this.overlayFrame = requestAnimationFrame(() => {
          this.overlayFrame = 0;
          this.renderOverlay();
        });
      }

      private renderOverlay(): void {
        const canvas = this.overlay;
        if (!canvas || this.destroyed) return;
        const surface = this.editor.scrollDOM as HTMLElement;
        // coordsAtPos() is expressed in viewport coordinates. The overlay is
        // absolutely positioned inside scrollDOM's padding box, which is not
        // guaranteed to share the parent's border-box origin. Use the overlay's
        // own rendered box as the coordinate origin rather than scrollDOM's
        // getBoundingClientRect().
        const overlayRect = canvas.getBoundingClientRect();
        // Keep the canvas coordinate space in CSS pixels. clientWidth and
        // clientHeight are integer-rounded and introduce a small scale error
        // that accumulates across long guide runs.
        const width = Math.max(1, overlayRect.width || canvas.clientWidth);
        const height = Math.max(1, overlayRect.height || canvas.clientHeight);
        const dpr = Number(this.editor.dpr) || window.devicePixelRatio || 1;
        const backingWidth = Math.max(1, Math.round(width * dpr));
        const backingHeight = Math.max(1, Math.round(height * dpr));
        if (canvas.width !== backingWidth || canvas.height !== backingHeight) {
          canvas.width = backingWidth;
          canvas.height = backingHeight;
        }

        const context = canvas.getContext("2d");
        if (!context) return;
        context.setTransform(dpr, 0, 0, dpr, 0, 0);
        context.clearRect(0, 0, width, height);
        if (!this.enabled || !this.guideLines.length) return;

        const rootStyle = getComputedStyle(this.editor.dom ?? surface);
        const surfaceStyle = getComputedStyle(surface);
        const themeForeground = this.editor.theme?.spec?.foreground;
        const color = rootStyle.getPropertyValue("--dart-flutter-ui-guides-color").trim() ||
          surfaceStyle.getPropertyValue("--dart-flutter-ui-guides-color").trim() ||
          rootStyle.getPropertyValue("--cm-flutter-ui-guides-color").trim() ||
          surfaceStyle.getPropertyValue("--cm-flutter-ui-guides-color").trim() ||
          themeForeground || rootStyle.color || "#808080";

        // Use CanvasView's own glyph atlas rather than re-rasterizing text
        // with this overlay's Canvas2D context. Scene positions atlas glyphs
        // at cellOrigin + glyph.ox/oy and advances by glyph.cells. A direct
        // fillText() call has different ink bounds/bearings even with the same
        // font and baseline, which is the source of the visible guide offset.
        const metrics = this.editor.metrics;
        const cellWidth = Number(metrics?.cellWidth ?? this.editor.cellWidth) || 1;
        const atlas = this.editor.atlas;
        const atlasSource = atlas?.source;
        if (!atlas || typeof atlas.glyph !== "function" || !atlasSource) return;

        context.globalAlpha = 0.48;
        const tintedGlyphs = new Map<string, HTMLCanvasElement>();
        const tintGlyph = (character: string, glyph: any): HTMLCanvasElement | null => {
          const cached = tintedGlyphs.get(character);
          if (cached) return cached;
          if (!(glyph.w > 0 && glyph.h > 0)) return null;

          const bitmap = document.createElement("canvas");
          bitmap.width = glyph.w;
          bitmap.height = glyph.h;
          const bitmapContext = bitmap.getContext("2d");
          if (!bitmapContext) return null;
          bitmapContext.drawImage(
            atlasSource,
            glyph.u, glyph.v, glyph.w, glyph.h,
            0, 0, glyph.w, glyph.h,
          );
          bitmapContext.globalCompositeOperation = "source-in";
          bitmapContext.fillStyle = color;
          bitmapContext.fillRect(0, 0, glyph.w, glyph.h);
          tintedGlyphs.set(character, bitmap);
          return bitmap;
        };

        for (const guide of this.guideLines) {
          let coords: any;
          try { coords = this.editor.coordsAtPos(guide.from, -1); } catch { continue; }
          if (!coords || coords.bottom < overlayRect.top || coords.top > overlayRect.bottom ||
              coords.right < overlayRect.left || coords.left > overlayRect.right) continue;

          // coordsAtPos() already includes CanvasView's contentLeft and
          // virtual scroll offsets. Convert viewport coordinates into this
          // overlay's CSS-pixel space. Keep Dart-Code's -1px left margin.
          const x0 = coords.left - overlayRect.left - 1;
          const y0 = coords.top - overlayRect.top;
          let x = x0;
          for (const character of guide.text) {
            if (character === NON_BREAKING_SPACE) {
              x += atlas.cellsOf(character) * cellWidth;
              continue;
            }

            const glyph = atlas.glyph(0, character);
            const bitmap = tintGlyph(character, glyph);
            if (bitmap) {
              // This is the same placement used by Scene.emitContent():
              // cell origin plus the atlas bearing, in CSS pixels.
              context.drawImage(
                bitmap,
                x + glyph.ox, y0 + glyph.oy,
                glyph.w / dpr, glyph.h / dpr,
              );
            }
            x += (Number(glyph?.cells) || atlas.cellsOf(character) || 1) * cellWidth;
          }
        }
        context.globalAlpha = 1;
      }
      private clearOverlay(): void {
        const canvas = this.overlay;
        if (!canvas) return;
        const context = canvas.getContext("2d");
        if (context) context.clearRect(0, 0, canvas.width, canvas.height);
      }

      private clearDecorations(): void {
        this.guideLines = [];
        this.clearOverlay();
        if (!this.destroyed) this.editor.dispatch({ effects: setDecorations.of(Decoration.none) });
      }

      configure(enabled: boolean, customTracking: boolean): void {
        if (this.enabled === enabled && this.customTracking === customTracking) return;
        this.enabled = enabled;
        this.customTracking = customTracking;
        const generation = ++this.renderGeneration;
        this.tracker?.clear();
        this.tracker = enabled && customTracking ? new WidgetGuideTracker() : undefined;
        if (!enabled) {
          queueMicrotask(() => {
            if (!this.destroyed && generation === this.renderGeneration) this.clearDecorations();
          });
          return;
        }
        const cached = this.uri ? options.fileTracker.getFlutterOutlineFor(this.uri) : null;
        if (cached) queueMicrotask(() => {
          if (!this.destroyed && this.enabled && this.uri &&
              generation === this.renderGeneration) this.setOutline(cached);
        });
      }

      refreshUri(): void {
        const nextUri = options.getDocumentUri(this.editor);
        if (nextUri === this.uri) return;
        const generation = ++this.renderGeneration;
        this.tracker?.clear();
        this.uri = nextUri;
        queueMicrotask(() => {
          if (!this.destroyed && generation === this.renderGeneration) this.clearDecorations();
        });
        const cached = this.enabled && nextUri ? options.fileTracker.getFlutterOutlineFor(nextUri) : null;
        if (cached) queueMicrotask(() => {
          if (!this.destroyed && this.enabled && this.uri === nextUri &&
              generation === this.renderGeneration) this.setOutline(cached);
        });
      }

      tabSize(): number {
        // CanvasView owns the layout used by coordsAtPos() and Scene. Its
        // LineLayouts.tabSize is the effective value after applying the
        // CanvasView config override (config.tabSize ?? state.tabSize).
        // EditorView.tabSize is not the source of truth here and may be
        // absent, silently falling back to 2 while the rendered document
        // uses another tab width.
        const value = Number(this.editor.layouts?.tabSize ??
          this.editor.state?.tabSize ?? this.editor.tabSize);
        return Number.isInteger(value) && value > 0 && value <= 32 ? value : 2;
      }

      setOutline(outline: FlutterOutlineNode): void {
        if (this.destroyed || !this.enabled || !this.uri ||
            options.getDocumentUri(this.editor) !== this.uri) return;
        const generation = ++this.renderGeneration;
        this.tracker?.clear();
        const guides = extractGuides(this.editor.state.doc, outline);
        if (!guides) {
          this.clearDecorations();
          return;
        }
        this.tracker?.trackDoc(this.editor.state.doc, guides);
        const lines = buildGuideLines(this.editor.state.doc, this.tabSize(), guides);
        if (generation !== this.renderGeneration) return;
        this.guideLines = lines;
        const next = this.isCanvasRenderer ? Decoration.none : buildDecorations(lines);
        this.editor.dispatch({ effects: setDecorations.of(next) });
        this.scheduleOverlayRender();
      }

      update(update: any): void {
        this.refreshUri();
        if (update.docChanged && this.isCanvasRenderer && this.guideLines.length) {
          // Match CodeMirror's default widget mapping for the non-custom
          // tracking mode. CanvasView has no guide decorations to map.
          this.guideLines = this.guideLines.map(line => ({
            ...line,
            from: update.changes.mapPos(line.from, -1),
          }));
        }
        this.scheduleOverlayRender();
        if (!this.enabled || !update.docChanged) return;

        if (!this.customTracking || !this.tracker) {
          // The StateField maps CodeMirror decorations through edits using the
          // same open range behavior as Dart-Code's default VS Code decoration.
          return;
        }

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
        queueMicrotask(() => {
          if (this.destroyed || !this.tracker || generation !== this.renderGeneration) return;
          const lines = buildGuideLines(this.editor.state.doc, this.tabSize(), guides);
          this.guideLines = lines;
          const next = this.isCanvasRenderer ? Decoration.none : buildDecorations(lines);
          this.editor.dispatch({ effects: setDecorations.of(next) });
          this.scheduleOverlayRender();
        });
      }

      destroy(): void {
        this.destroyed = true;
        this.renderGeneration++;
        unregisterInstance(this);
        this.tracker?.clear();
        this.unsubscribeConfiguration();
        if (this.overlayFrame) cancelAnimationFrame(this.overlayFrame);
        this.editor.scrollDOM?.removeEventListener("scroll", this.overlayScrollHandler);
        window.removeEventListener("resize", this.overlayScrollHandler);
        this.overlayResizeObserver?.disconnect();
        this.overlay?.remove();
        this.overlay = undefined;
        this.uri = null;
      }
    }),
  ];

  return { editorExtension };
}
