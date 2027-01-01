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
  if (!view?.ViewPlugin) {
    throw new Error("Acode shared CodeMirror modules are unavailable; cannot install Flutter UI Guides.");
  }

  const { ViewPlugin } = view;


  /**
   * Exact Dart-Code line composition:
   * - anchor at the leftmost guide column (or column zero when line is shorter)
   * - mask guide glyphs where source text begins
   * - expand tabs to the editor's configured tab width
   * - emit a zero-width before-widget decoration
   */
  type RenderedGuideLine = { from: number; text: string };

  /** Builds the exact zero-width before-decoration text and anchor from Dart-Code. */
  function buildDecorations(doc: any, tabSize: number, guides: WidgetGuide[]): RenderedGuideLine[] {
    const guidesByLine = new Map<number, WidgetGuide[]>();
    for (const guide of guides) {
      for (let line = guide.start.line; line <= guide.end.line; line++) {
        let items = guidesByLine.get(line);
        if (!items) guidesByLine.set(line, items = []);
        items.push(guide);
      }
    }

    const decorations: RenderedGuideLine[] = [];
    for (const [lineNumber, lineGuides] of guidesByLine) {
      const lineInfo = doc.line(lineNumber + 1);
      let firstGuideChar = Infinity;
      let lastGuideChar = 0;
      for (const guide of lineGuides) {
        firstGuideChar = Math.min(firstGuideChar, guide.start.character, guide.end.character);
        lastGuideChar = Math.max(lastGuideChar, guide.start.character, guide.end.character);
      }
      const anchorPoint = Math.max(lineInfo.length < firstGuideChar ? 0 : firstGuideChar, 0);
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

      // Match VS Code's DecorationOptions.before composition verbatim.
      const firstCodeChar = firstNonWhitespace(doc, lineNumber);
      decorationString.fill(NON_BREAKING_SPACE, firstCodeChar, lineInfo.length);
      decorationString.splice(0, anchorPoint);

      const tabAdjusted: string[] = [];
      for (let index = 0; index < decorationString.length; index++) {
        const char = decorationString[index];
        tabAdjusted.push(char);
        if (lineInfo.text[anchorPoint + index] === "\t") {
          const pad = char === HORIZONTAL_LINE || char === BOTTOM_CORNER || char === MIDDLE_CORNER
            ? HORIZONTAL_LINE : NON_BREAKING_SPACE;
          for (let count = 0; count < tabSize - 1; count++) tabAdjusted.push(pad);
        }
      }
      decorations.push({ from: lineInfo.from + anchorPoint, text: tabAdjusted.join("") });
    }
    return decorations;
  }

  /**
   * CanvasView's inline-widget labels always occupy layout cells. Dart-Code's
   * before decoration is width: 0. Render it in a clipped, non-interactive
   * overlay instead, anchored with CanvasView's own coordsAtPos() geometry.
   * This keeps guide glyphs out of document layout entirely.
   */
  class FlutterUiGuidesOverlay {
    private readonly layer: HTMLDivElement;
    private readonly host: HTMLElement;
    private readonly onScroll = () => this.schedule();
    private readonly resizeObserver: ResizeObserver | undefined;
    private frame = 0;
    private lines: RenderedGuideLine[] = [];

    constructor(private readonly editor: any) {
      this.host = editor.scrollDOM ?? editor.dom;
      this.layer = document.createElement("div");
      this.layer.className = "cm-dart-flutter-ui-guides-layer";
      Object.assign(this.layer.style, {
        position: "absolute",
        inset: "0",
        overflow: "hidden",
        pointerEvents: "none",
        userSelect: "none",
        zIndex: "5",
      } satisfies Partial<CSSStyleDeclaration>);
      this.host.appendChild(this.layer);
      this.host.addEventListener("scroll", this.onScroll, { passive: true });
      if (typeof ResizeObserver !== "undefined") {
        this.resizeObserver = new ResizeObserver(this.onScroll);
        this.resizeObserver.observe(this.host);
      }
    }

    setLines(lines: RenderedGuideLine[]): void {
      this.lines = lines;
      this.schedule();
    }

    private schedule(): void {
      if (this.frame || !this.layer.isConnected) return;
      this.frame = requestAnimationFrame(() => {
        this.frame = 0;
        this.render();
      });
    }

    private render(): void {
      const rect = this.host.getBoundingClientRect();
      const editorStyle = getComputedStyle(this.editor.dom);
      const hostStyle = getComputedStyle(this.host);
      const fontFamily = hostStyle.fontFamily || editorStyle.fontFamily;
      const fontSize = hostStyle.fontSize || editorStyle.fontSize;
      const color = hostStyle.getPropertyValue("--dart-flutter-ui-guides-color").trim() ||
        hostStyle.getPropertyValue("--cm-flutter-ui-guides-color").trim() ||
        editorStyle.getPropertyValue("--dart-flutter-ui-guides-color").trim() ||
        editorStyle.color || "currentColor";
      const lineHeight = Number(this.editor.lineHeight) > 0
        ? Number(this.editor.lineHeight) : Number.parseFloat(hostStyle.lineHeight) || 20;
      const fragment = document.createDocumentFragment();

      for (const line of this.lines) {
        let coords: any;
        try { coords = this.editor.coordsAtPos(line.from, 1); }
        catch { continue; }
        if (!coords || !Number.isFinite(coords.left) || !Number.isFinite(coords.top)) continue;
        if (coords.bottom < rect.top || coords.top > rect.bottom) continue;

        const element = document.createElement("span");
        element.textContent = line.text;
        Object.assign(element.style, {
          position: "absolute",
          display: "block",
          left: (coords.left - rect.left) + "px",
          top: (coords.top - rect.top) + "px",
          width: "0",
          height: (coords.bottom - coords.top || lineHeight) + "px",
          overflow: "visible",
          whiteSpace: "pre",
          fontFamily,
          fontSize,
          fontWeight: "normal",
          fontStyle: "normal",
          lineHeight: (coords.bottom - coords.top || lineHeight) + "px",
          letterSpacing: hostStyle.letterSpacing || editorStyle.letterSpacing,
          color,
          opacity: ".48",
          margin: "0 1px 0 -1px",
          pointerEvents: "none",
          userSelect: "none",
        } satisfies Partial<CSSStyleDeclaration>);
        fragment.appendChild(element);
      }
      this.layer.replaceChildren(fragment);
    }

    destroy(): void {
      if (this.frame) cancelAnimationFrame(this.frame);
      this.frame = 0;
      this.host.removeEventListener("scroll", this.onScroll);
      this.resizeObserver?.disconnect();
      this.layer.remove();
      this.lines = [];
    }
  }

  // Dart-Code owns one decorations manager per analyzer, not one global
  // subscription per editor view. Keep the Acode view instances as render
  // targets while sharing the analyzer/editor-manager subscriptions.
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

  const editorExtension = ViewPlugin.fromClass(class {
    uri: string | null = null;
    destroyed = false;
    enabled = false;
    customTracking = false;
    tracker?: WidgetGuideTracker;
    unsubscribeConfiguration: () => void = () => {};
    renderGeneration = 0;
    guideLines: RenderedGuideLine[] = [];
    readonly overlay: FlutterUiGuidesOverlay;

    constructor(readonly editor: any) {
      this.overlay = new FlutterUiGuidesOverlay(editor);
      registerInstance(this);
      this.refreshUri();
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
      if (!enabled) {
        this.guideLines = [];
        this.overlay.setLines([]);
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
      this.guideLines = [];
      this.overlay.setLines([]);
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
      if (!guides) {
        this.guideLines = [];
        this.overlay.setLines([]);
        return;
      }
      this.tracker?.trackDoc(this.editor.state.doc, guides);
      const next = buildDecorations(this.editor.state.doc, this.tabSize(), guides);
      if (generation !== this.renderGeneration) return;
      this.guideLines = next;
      this.overlay.setLines(next);
    }

    update(update: any): void {
      this.refreshUri();
      if (!this.enabled || !update.docChanged) {
        this.overlay.setLines(this.guideLines);
        return;
      }

      if (!this.customTracking || !this.tracker) {
        // CodeMirror maps VS Code-style decoration anchors through edits even
        // when Dart-Code's optional custom endpoint tracker is disabled.
        this.guideLines = this.guideLines.map(line => ({
          ...line,
          from: update.changes.mapPos(line.from, -1),
        }));
        this.overlay.setLines(this.guideLines);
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
        const doc = this.editor.state.doc;
        const next = buildDecorations(doc, this.tabSize(), guides);
        if (generation !== this.renderGeneration) return;
        this.guideLines = next;
        this.overlay.setLines(next);
      });
    }

    destroy(): void {
      this.destroyed = true;
      this.renderGeneration++;
      unregisterInstance(this);
      this.tracker?.clear();
      this.unsubscribeConfiguration();
      this.overlay.destroy();
      this.guideLines = [];
      this.uri = null;
    }
  });

  return { editorExtension };
}
