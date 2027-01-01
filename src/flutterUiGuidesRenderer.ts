/**
 * Flutter UI Guides ported from Dart-Code's
 * extensions/dart/src/extension/decorations/flutter_ui_guides_decorations.ts.
 *
 * Dart-Code's zero-width TextEditorDecorationType.before is represented by
 * zero-width CodeMirror point widgets. DOM CodeMirror renders those widgets
 * inline; CanvasView omits zero-cell widgets from its scene, so this module
 * mirrors them in a clipped overlay positioned with CanvasView's geometry API.
 * Neither path reserves document columns or alters source text.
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
  function buildDecorations(doc: any, tabSize: number, guides: WidgetGuide[]): any {
    const guidesByLine = new Map<number, WidgetGuide[]>();
    for (const guide of guides) {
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
      const identity = lineNumber + ":" + anchorPoint + ":" + text;
      ranges.push(Decoration.widget({
        widget: new GuideLineWidget(text, identity),
        side: -1,
      }).range(line.from + anchorPoint));
    }
    return ranges.length ? RangeSet.of(ranges, true) : Decoration.none;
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
      overlay?: HTMLDivElement;
      overlayFrame = 0;
      overlayResizeObserver?: ResizeObserver;
      readonly overlayScrollHandler = () => this.scheduleOverlayRender();

      constructor(readonly editor: any) {
        registerInstance(this);
        this.refreshUri();
        this.initializeOverlay();
        this.unsubscribeConfiguration = options.controller.subscribe(configuration => {
          this.configure(configuration.enabled, configuration.customTracking);
        });
      }

      private initializeOverlay(): void {
        // CanvasView deliberately ignores zero-cell inline widgets. Render the
        // same zero-width decorations in a clipped DOM layer, positioned from
        // CanvasView's public CodeMirror-compatible geometry API instead.
        if (!this.editor?.scrollDOM || typeof this.editor.coordsAtPos !== "function" ||
            typeof this.editor.cellWidth !== "number" || typeof this.editor.lineHeight !== "number") return;
        const layer = document.createElement("div");
        layer.className = "cm-dart-flutter-ui-guides-layer";
        layer.setAttribute("aria-hidden", "true");
        layer.style.cssText = "position:absolute;inset:0;overflow:hidden;pointer-events:none;user-select:none;z-index:4;";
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
        const layer = this.overlay;
        if (!layer || this.destroyed) return;
        if (!this.enabled) { layer.replaceChildren(); return; }
        const decorations = this.editor.state.field(decorationField, false);
        if (!decorations) { layer.replaceChildren(); return; }
        const doc = this.editor.state.doc;
        const surface = this.editor.scrollDOM;
        const surfaceRect = surface.getBoundingClientRect();
        const rootStyle = getComputedStyle(this.editor.dom ?? surface);
        const surfaceStyle = getComputedStyle(surface);
        const color = rootStyle.getPropertyValue("--dart-flutter-ui-guides-color").trim() ||
          surfaceStyle.getPropertyValue("--dart-flutter-ui-guides-color").trim() ||
          rootStyle.getPropertyValue("--cm-flutter-ui-guides-color").trim() ||
          surfaceStyle.getPropertyValue("--cm-flutter-ui-guides-color").trim() ||
          rootStyle.color || "#808080";
        const font = this.editor.font;
        const fontFamily = font?.family || surfaceStyle.fontFamily || "monospace";
        const fontSize = Number(font?.size) || parseFloat(surfaceStyle.fontSize) || 14;
        const lineHeight = this.editor.lineHeight;
        const fragment = document.createDocumentFragment();
        decorations.between(0, doc.length, (from: number, _to: number, decoration: any) => {
          const widget = decoration?.spec?.widget;
          if (!(widget instanceof GuideLineWidget) || !widget.text) return;
          let coords: any;
          try { coords = this.editor.coordsAtPos(from, -1); } catch { return; }
          if (!coords || coords.bottom < surfaceRect.top || coords.top > surfaceRect.bottom) return;
          const item = document.createElement("span");
          item.className = "cm-dart-flutter-ui-guides";
          item.textContent = widget.text;
          item.style.cssText = [
            "position:absolute",
            "display:block",
            "white-space:pre",
            "pointer-events:none",
            "user-select:none",
            "font-style:normal",
            "font-weight:normal",
            "letter-spacing:0",
            "margin:0",
            "padding:0",
            "opacity:.48",
            "color:" + color,
            "font-family:" + fontFamily,
            "font-size:" + fontSize + "px",
            "line-height:" + lineHeight + "px",
            "left:" + (coords.left - surfaceRect.left) + "px",
            "top:" + (coords.top - surfaceRect.top) + "px",
          ].join(";");
          fragment.appendChild(item);
        });
        layer.replaceChildren(fragment);
      }

      private clearOverlay(): void {
        if (this.overlay) this.overlay.replaceChildren();
      }

      private clearDecorations(): void {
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
        try {
          const facet = EditorView.tabSize;
          const value = facet && this.editor.state.facet ? this.editor.state.facet(facet) : 2;
          return Number.isInteger(value) && value > 0 && value <= 32 ? value : 2;
        } catch { return 2; }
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
        const next = buildDecorations(this.editor.state.doc, this.tabSize(), guides);
        if (generation === this.renderGeneration)
          this.editor.dispatch({ effects: setDecorations.of(next) });
      }

      update(update: any): void {
        this.refreshUri();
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
          const next = buildDecorations(this.editor.state.doc, this.tabSize(), guides);
          this.editor.dispatch({ effects: setDecorations.of(next) });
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
