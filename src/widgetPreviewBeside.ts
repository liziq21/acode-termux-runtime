import { readPreviewTheme, sendPreviewTheme, type PreviewTheme } from "./widgetPreviewTheme";

type EditorPane = {
  id: string;
  files: unknown[];
  element: HTMLElement;
  tabList: HTMLElement;
  content: HTMLElement;
  editorContainer: HTMLElement;
};

type EditorManagerApi = {
  activePane?: EditorPane | null;
  createPane(options: {
    direction: "horizontal" | "vertical";
    sourcePane?: EditorPane | null;
    createUntitled: false;
    activate: false;
  }): Promise<EditorPane | null>;
  setActivePane(pane: EditorPane): EditorPane | null;
  closeEmptyPane(pane: EditorPane): boolean;
  activeFile?: unknown;
  getFilePane?(file: unknown): EditorPane | null;
};

const STYLE_ID = "termux-widget-preview-beside-style";

/**
 * Hosts Flutter's existing loopback preview URL in an Acode editor pane.
 * The pane owns only the iframe; Flutter/DSTerm/DTD process ownership remains
 * with FlutterWidgetPreview.
 */
export class WidgetPreviewBesideView {
  private pane: EditorPane | null = null;
  private host: HTMLElement | null = null;
  private frame: HTMLIFrameElement | null = null;
  private closeAction: HTMLLIElement | null = null;
  private observer: MutationObserver | null = null;
  private manager: EditorManagerApi | null = null;
  private disposed = false;
  private opening: Promise<void> | null = null;
  private originalTabListHidden = false;
  private originalEditorHidden = false;
  private originalContentStyle = "";

  async show(url: string): Promise<void> {
    if (this.disposed) return;
    if (this.pane?.element.isConnected) {
      this.getManager().setActivePane(this.pane);
      this.setUrl(url);
      return;
    }
    if (this.opening) {
      await this.opening;
      if (this.disposed) return;
      if (this.pane?.element.isConnected) {
        this.getManager().setActivePane(this.pane);
        this.setUrl(url);
        return;
      }
    }

    const opening = this.createPane(url);
    this.opening = opening;
    try {
      await opening;
    } finally {
      if (this.opening === opening) this.opening = null;
    }
  }

  private async createPane(url: string): Promise<void> {
    const manager = this.getManager();
    const direction = this.useVerticalSplit() ? "vertical" : "horizontal";
    const sourcePane = manager.activeFile
      ? manager.getFilePane?.(manager.activeFile) ?? manager.activePane ?? null
      : manager.activePane ?? null;
    const pane = await manager.createPane({
      direction,
      sourcePane,
      createUntitled: false,
      // A preview pane must not replace the code editor as Acode's active
      // pane. createPane() activates new panes by default, even when they
      // do not create an untitled file; that clears manager.activeFile and
      // switches the global editor/LSP context to this empty pane.
      activate: false,
    });
    if (this.disposed) {
      if (pane) manager.closeEmptyPane(pane);
      return;
    }
    if (!pane) {
      throw new Error("Acode 无法创建 Widget Preview 分屏：当前编辑器区域空间不足。");
    }
    if (!pane.element?.isConnected || !pane.content || !pane.editorContainer || !pane.tabList) {
      manager.closeEmptyPane(pane);
      throw new Error("Acode 创建了不完整的 Editor Pane，无法承载 Widget Preview。");
    }

    this.manager = manager;
    this.pane = pane;
    pane.element.classList.add("widget-preview-beside-pane");
    this.originalTabListHidden = pane.tabList.hidden;
    this.originalEditorHidden = pane.editorContainer.hidden;
    this.originalContentStyle = pane.content.style.cssText;
    // Keep Acode's native pane tab/action strip visible.
    pane.editorContainer.hidden = true;
    pane.content.style.cssText += ";display:flex;flex:1 1 auto;min-width:0;min-height:0;overflow:hidden;";
    const paneRoot = pane.element.closest(".editor-pane-root");
    paneRoot?.classList.add("widget-preview-beside-active");
    this.installStyles();

    // Acode's native pane toolbar is the pane tab list. Add the close action
    // there as a native tile instead of drawing a second toolbar over the
    // preview content.
    const closeAction = document.createElement("li");
    closeAction.className = "tile widget-preview-beside-close";
    closeAction.title = "关闭 Flutter Widget Preview 窗口，不停止预览服务";
    closeAction.setAttribute("role", "button");
    closeAction.setAttribute("tabindex", "0");
    closeAction.setAttribute("aria-label", "关闭 Flutter Widget Preview 窗口");
    const closeIcon = document.createElement("span");
    closeIcon.className = "icon clearclose";
    const closeLabel = document.createElement("span");
    closeLabel.className = "text";
    closeLabel.textContent = "关闭窗口";
    closeAction.append(closeIcon, closeLabel);
    closeAction.addEventListener("click", event => {
      event.preventDefault();
      event.stopPropagation();
      this.close();
    });
    closeAction.addEventListener("keydown", event => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      event.stopPropagation();
      this.close();
    });
    pane.tabList.append(closeAction);
    this.closeAction = closeAction;

    const host = document.createElement("section");
    host.className = "widget-preview-beside-host";
    host.setAttribute("aria-label", "Flutter Widget Preview");

    const frame = document.createElement("iframe");
    frame.title = "Flutter Widget Preview";
    frame.tabIndex = 0;
    // Match Dart-Code: the host WebView provides isolation and the preview iframe is not sandboxed.
    // Keep only the iframe permissions used by Flutter Widget Preview.
    frame.allow = "clipboard-read; clipboard-write; cross-origin-isolated";
    frame.style.cssText = "display:block;flex:1 1 auto;min-width:0;min-height:0;width:100%;height:100%;border:0;background:transparent;pointer-events:auto;touch-action:auto;";
    frame.addEventListener("focus", () => {
      if (this.pane === pane) manager.setActivePane(pane);
    });
    frame.addEventListener("load", () => {
      this.updateTheme(readPreviewTheme("editor"));
    });
    for (const eventName of ["pointerdown", "pointerup", "wheel", "touchstart", "touchmove"]) {
      frame.addEventListener(eventName, event => event.stopPropagation(), { passive: true });
    }
    host.append(frame);
    pane.content.append(host);
    this.host = host;
    this.frame = frame;
    this.setUrl(url);

    this.observer = new MutationObserver(() => {
      if (this.pane && !this.pane.element.isConnected) this.releasePaneReferences();
    });
    this.observer.observe(document.body, { childList: true, subtree: true });
  }

  update(url: string): void {
    if (this.pane?.element.isConnected) this.setUrl(url);
  }

  clear(): void {
    if (this.frame && this.frame.src !== "about:blank") this.frame.src = "about:blank";
  }

  updateTheme(theme: PreviewTheme): void {
    if (!this.frame) return;
    sendPreviewTheme(this.frame, theme);
  }

  private setUrl(url: string): void {
    if (!this.frame || this.frame.src === url) return;
    this.frame.src = url;
  }

  private getManager(): EditorManagerApi {
    const manager = (globalThis as typeof globalThis & { editorManager?: EditorManagerApi }).editorManager;
    if (!manager || typeof manager.createPane !== "function" ||
        typeof manager.setActivePane !== "function" ||
        typeof manager.closeEmptyPane !== "function") {
      throw new Error("当前 Acode 版本未提供兼容的 EditorManager 分屏 API（createPane/setActivePane/closeEmptyPane）。");
    }
    return manager;
  }

  private useVerticalSplit(): boolean {
    try {
      return window.matchMedia("(max-width: 720px)").matches;
    } catch {
      return window.innerWidth <= 720;
    }
  }

  private installStyles(): void {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = `
      .editor-pane.widget-preview-beside-pane > .editor-pane-content { min-width:0; min-height:0; }
      .widget-preview-beside-host { display:flex; flex:1 1 auto; flex-direction:column; min-width:0; min-height:0; width:100%; height:100%; overflow:hidden; }
      .editor-pane-tabs > .widget-preview-beside-close { order:9999; flex:0 0 auto; min-width:0 !important; max-width:none !important; margin-left:auto; cursor:pointer; }
      .editor-pane-tabs > .widget-preview-beside-close:focus-visible { outline:2px solid var(--active-color); outline-offset:-2px; }
      @media (max-width:720px) {
        .editor-pane-root.widget-preview-beside-active .editor-pane { display:flex !important; min-width:0; min-height:0; }
        .editor-pane-root.widget-preview-beside-active .editor-pane-split { display:flex !important; min-width:100%; min-height:100%; }
        .editor-pane-root.widget-preview-beside-active .editor-pane-split > .editor-pane-split:not(.active-path) { display:flex !important; }
        .editor-pane-root.widget-preview-beside-active .editor-pane-split-handle { display:block !important; touch-action:none; }
      }
    `;
    document.head.append(style);
  }

  close(): void {
    const pane = this.pane;
    const manager = this.manager;
    if (!pane || !manager) return;

    // This pane is created with createUntitled:false and owns no EditorFiles.
    // Use Acode's public closeEmptyPane API; closePane is an internal helper,
    // not part of the plugin-facing EditorManager surface.
    this.clear();
    this.releasePaneReferences();
    manager.closeEmptyPane(pane);
  }

  private releasePaneReferences(): void {
    this.observer?.disconnect();
    this.observer = null;
    const pane = this.pane;
    if (pane?.element.isConnected) {
      this.host?.remove();
      pane.tabList.hidden = this.originalTabListHidden;
      pane.editorContainer.hidden = this.originalEditorHidden;
      pane.content.style.cssText = this.originalContentStyle;
    }
    pane?.element.classList.remove("widget-preview-beside-pane");
    pane?.element.closest(".editor-pane-root")?.classList.remove("widget-preview-beside-active");
    this.frame = null;
    this.host = null;
    this.closeAction?.remove();
    this.closeAction = null;
    this.pane = null;
    this.manager = null;
    this.originalTabListHidden = false;
    this.originalEditorHidden = false;
    this.originalContentStyle = "";
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.close();
    this.observer?.disconnect();
    this.observer = null;
    this.releasePaneReferences();
    document.getElementById(STYLE_ID)?.remove();
  }
}
