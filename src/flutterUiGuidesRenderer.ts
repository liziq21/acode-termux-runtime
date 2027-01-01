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

function canvasGuideColor(view: any): string {
  const root = view?.dom ?? view?.scrollDOM;
  const computed = root ? getComputedStyle(root) : null;
  const source = computed?.getPropertyValue("--dart-flutter-ui-guides-color").trim() ||
    computed?.getPropertyValue("--cm-flutter-ui-guides-color").trim() ||
    computed?.color || view?.theme?.spec?.foreground || "#808080";
  const rgb = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*[,/]\s*([\d.]+))?\s*\)$/i.exec(source);
  if (rgb) {
    const alpha = rgb[4] == null ? 1 : Math.max(0, Math.min(1, Number(rgb[4])));
    return `rgba(${rgb[1]},${rgb[2]},${rgb[3]},${alpha * 0.48})`;
  }
  const hex = /^#([\da-f]{3}|[\da-f]{6})$/i.exec(source);
  if (hex) {
    const value = hex[1].length === 3 ? [...hex[1]].map(c => c + c).join("") : hex[1];
    return `rgba(${parseInt(value.slice(0, 2), 16)},${parseInt(value.slice(2, 4), 16)},${parseInt(value.slice(4, 6), 16)},0.48)`;
  }
  return source;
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

    // CanvasView reads this label directly into its GPU scene. A zero-cell
    // label is anchored at this document position but does not advance the
    // text layout; CanvasView must support drawing zero-cell labels.
    toCanvas(view: any): { text: string; cells: number; style: { color: string } } {
      return { text: this.text, cells: 0, style: { color: canvasGuideColor(view) } };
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


      constructor(readonly editor: any) {
        registerInstance(this);
        this.refreshUri();
        this.unsubscribeConfiguration = options.controller.subscribe(configuration => {
          this.configure(configuration.enabled, configuration.customTracking);
        });
      }

      private clearDecorations(): void {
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
        const next = buildDecorations(lines);
        this.editor.dispatch({ effects: setDecorations.of(next) });
      }

      update(update: any): void {
        this.refreshUri();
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
          const next = buildDecorations(lines);
          this.editor.dispatch({ effects: setDecorations.of(next) });
        });
      }

      destroy(): void {
        this.destroyed = true;
        this.renderGeneration++;
        unregisterInstance(this);
        this.tracker?.clear();
        this.unsubscribeConfiguration();
        this.uri = null;
      }
    }),
  ];

  return { editorExtension };
}
