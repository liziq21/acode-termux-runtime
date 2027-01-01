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
    activate: true;
  }): Promise<EditorPane | null>;
  setActivePane(pane: EditorPane): EditorPane | null;
  closeEmptyPane(pane: EditorPane): boolean;
};

const STYLE_ID = "termux-widget-preview-beside-style";

/**
 * Hosts Flutter's existing loopback preview URL in an Acode editor pane.
 * The pane owns only the iframe; Flutter/DSTerm/DTD process ownership remains
 * with FlutterWidgetPreview.
 */
export class WidgetPreviewBesideView {
  private pane: EditorPane | null = null;
  private sourcePane: EditorPane | null = null;
  private host: HTMLElement | null = null;
  private frame: HTMLIFrameElement | null = null;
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
    const sourcePane = manager.activePane ?? null;
    const pane = await manager.createPane({
      direction,
      sourcePane,
      createUntitled: false,
      activate: true,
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
    this.sourcePane = sourcePane;
    this.pane = pane;
    pane.element.classList.add("widget-preview-beside-pane");
    this.originalTabListHidden = pane.tabList.hidden;
    this.originalEditorHidden = pane.editorContainer.hidden;
    this.originalContentStyle = pane.content.style.cssText;
    pane.tabList.hidden = true;
    pane.editorContainer.hidden = true;
    pane.content.style.cssText += ";display:flex;flex:1 1 auto;min-width:0;min-height:0;overflow:hidden;";
    const paneRoot = pane.element.closest(".editor-pane-root");
    paneRoot?.classList.add("widget-preview-beside-active");
    this.installStyles();

    const host = document.createElement("section");
    host.className = "widget-preview-beside-host";
    host.setAttribute("aria-label", "Flutter Widget Preview");
    const header = document.createElement("header");
    header.className = "widget-preview-beside-header";
    const title = document.createElement("span");
    title.textContent = "Flutter Widget Preview";
    const close = document.createElement("button");
    close.type = "button";
    close.className = "btn";
    close.textContent = "关闭预览";
    close.title = "关闭 Flutter Widget Preview，不停止预览服务";
    close.setAttribute("aria-label", "关闭 Flutter Widget Preview 视图");
    close.addEventListener("click", () => this.close());
    header.append(title, close);

    const frame = document.createElement("iframe");
    frame.title = "Flutter Widget Preview";
    frame.tabIndex = 0;
    frame.referrerPolicy = "no-referrer";
    frame.setAttribute("sandbox", "allow-scripts allow-same-origin allow-forms allow-pointer-lock allow-modals");
    frame.allow = "clipboard-read; clipboard-write; fullscreen; cross-origin-isolated";
    frame.style.cssText = "display:block;flex:1 1 auto;min-width:0;min-height:0;width:100%;height:100%;border:0;background:var(--background-color,transparent);pointer-events:auto;touch-action:auto;";
    frame.addEventListener("focus", () => {
      if (this.pane === pane) manager.setActivePane(pane);
    });
    frame.addEventListener("load", () => {
      this.updateTheme(readPreviewTheme());
    });
    for (const eventName of ["pointerdown", "pointerup", "wheel", "touchstart", "touchmove"]) {
      frame.addEventListener(eventName, event => event.stopPropagation(), { passive: true });
    }
    host.append(header, frame);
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
      throw new Error("当前 Acode 版本未提供兼容的 EditorManager.createPane/closeEmptyPane API。");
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
      .widget-preview-beside-header { display:flex; flex:0 0 auto; align-items:center; justify-content:space-between; gap:8px; min-height:36px; padding:4px 8px; box-sizing:border-box; border-bottom:1px solid var(--border-color, #8885); color:var(--text-color, inherit); font-size:12px; }
      .widget-preview-beside-header button { flex:0 0 auto; padding:3px 9px; font-size:12px; }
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
    const sourcePane = this.sourcePane;
    if (!pane || !manager) return;

    // Stop rendering before detaching the host. Closing a preview is a view
    // operation only: the Flutter CLI and its loopback server remain alive.
    this.clear();
    const isEmpty = pane.files.length === 0;
    this.releasePaneReferences();

    // Acode only exposes closeEmptyPane for panes without files. If another
    // feature (for example the native Terminal API) has since placed a tab in
    // this pane, preserve that tab and simply remove our preview surface.
    if (isEmpty) manager.closeEmptyPane(pane);
    if (sourcePane?.element.isConnected) manager.setActivePane(sourcePane);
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
    this.pane = null;
    this.manager = null;
    this.sourcePane = null;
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
