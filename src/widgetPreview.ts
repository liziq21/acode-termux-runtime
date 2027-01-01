import { DstermClient, getDstermRuntimeOptions } from "./dstermClient";
import { getTermuxPathForUri, isActiveDartEditorDocument } from "./termuxRuntime";
import { getActiveWidgetPreviewProject } from "./projectInspector";
import { waitForActiveDartLspReady } from "./dartAnalysisReadiness";
import { disposeSharedWidgetPreviewDtd, ensureSharedWidgetPreviewDtd } from "./widgetPreviewDtd";
import { WidgetPreviewBesideView } from "./widgetPreviewBeside";
import { observePreviewTheme, readPreviewTheme, sendPreviewTheme, themedPreviewUrl, type PreviewThemeLocation } from "./widgetPreviewTheme";

type Logger = {
  info(scope: string, ...values: unknown[]): void;
  warn(scope: string, ...values: unknown[]): void;
  error(scope: string, ...values: unknown[]): void;
};
type SidebarAppsApi = {
  add(icon: string, id: string, title: string, init: (container: HTMLElement) => void, prepend: boolean, onSelected: (container: HTMLElement) => void): void;
  remove(id: string): void;
};
type CommandsApi = {
  addCommand(descriptor: { name: string; description: string; requiresView?: boolean; exec: (view: any) => boolean | void }): void;
  removeCommand(name: string): void;
};
const SHOW_PREVIEW_COMMAND = "flutter.showWidgetPreview";
const SIDEBAR_ID = "termux-widget-preview";

function describeStartupError(error: unknown): { message: string; details: string } {
  if (error instanceof Error) {
    const own: Record<string, unknown> = {};
    for (const key of Object.getOwnPropertyNames(error)) {
      if (key === "stack" || key === "message" || key === "name") continue;
      try { own[key] = (error as unknown as Record<string, unknown>)[key]; } catch { /* inaccessible property */ }
    }
    let details = "";
    try { details = Object.keys(own).length ? JSON.stringify(own) : ""; } catch { details = "[unserializable Error properties]"; }
    return { message: error.message || error.name || "Unknown Error", details: details.slice(0, 8000) };
  }

  if (typeof error === "string") return { message: error || "Unknown error", details: "" };
  if (error === null || error === undefined) return { message: String(error), details: "" };

  const value = error as Record<string, unknown>;
  const message = typeof value.message === "string" ? value.message :
    typeof value.error === "string" ? value.error : "Widget Preview startup failed with a non-Error value";
  const seen = new WeakSet<object>();
  let details: string;
  try {
    details = JSON.stringify(error, (_key, item: unknown) => {
      if (typeof item === "bigint") return item.toString() + "n";
      if (item && typeof item === "object") {
        if (seen.has(item)) return "[Circular]";
        seen.add(item);
      }
      return item;
    }) ?? String(error);
  } catch {
    try { details = Object.getOwnPropertyNames(value).reduce((result, key) => {
      try { result[key] = value[key]; } catch { result[key] = "[unreadable]"; }
      return result;
    }, {} as Record<string, unknown>) as unknown as string; } catch { details = Object.prototype.toString.call(error); }
    if (typeof details !== "string") {
      try { details = JSON.stringify(details); } catch { details = "[unserializable error object]"; }
    }
  }
  return { message, details: details.slice(0, 8000) };
}

type PreviewNotification = { event?: unknown; params?: Record<string, unknown> };

export type WidgetPreviewIntegrationOptions = { dtdUrl?: string; devToolsServerUri?: string; flutterCommand?: string; startStrategy?: "startLazily" | "startEagerly"; location?: "sidebar" | "beside"; connectToDtd?: (uri: string, filePath: string) => Promise<void>; monitorDtdConnection?: (uri: string, filePath: string) => () => void };
type IntegrationOptionsProvider = () => WidgetPreviewIntegrationOptions;

function validateIntegrationUrl(value: string | undefined, label: string): string | null {
  if (!value?.trim()) return null;
  let url: URL;
  try { url = new URL(value.trim()); } catch { throw new Error(label + " URL 格式无效。"); }
  if (!["http:", "https:"].includes(url.protocol) ||
      !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
      url.username || url.password || url.search || url.hash || (url.pathname !== "/" && url.pathname !== "")) {
    throw new Error(label + " URL 必须是无凭据、无 query/fragment 的本机 HTTP(S) 地址。");
  }
  return url.origin;
}


function validateDtdUrl(value: string | undefined): string | null {
  if (!value?.trim()) return null;
  let url: URL;
  try { url = new URL(value.trim()); } catch { throw new Error("DTD URL 格式无效。"); }
  if (!["ws:", "wss:"].includes(url.protocol) ||
      !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
      url.username || url.password || url.hash) {
    throw new Error("DTD URL 必须是本机 WebSocket 地址，且不能包含凭据或 fragment。");
  }
  return url.toString();
}

function buildStartCommand(options: WidgetPreviewIntegrationOptions): { command: string; args: string[] } {
  const command = options.flutterCommand?.trim() || "flutter";
  if (command.includes("\0") || command.includes("\n") || command.includes("\r") || (command.includes("/") && !command.startsWith("/"))) throw new Error("Flutter SDK executable 路径无效。");
  const args = ["widget-preview", "start", "--machine", "--web-server"];
  const dtdUrl = validateDtdUrl(options.dtdUrl), devToolsUrl = validateIntegrationUrl(options.devToolsServerUri, "DevTools");
  if (dtdUrl) args.push("--dtd-url", dtdUrl);
  if (devToolsUrl) args.push("--devtools-server-address", devToolsUrl);
  return { command, args };
}

function activeEditorTermuxPath(): string | null {
  const manager = (globalThis as any).editorManager;
  const file = manager?.activePane?.activeFile ?? manager?.activeFile;
  const uri = file?.uri ?? file?.file?.uri ?? file?.fileUri;
  if (typeof uri !== "string") return null;
  const path = getTermuxPathForUri(uri);
  return path && path.startsWith("/") ? path : null;
}

function validatePreviewUrl(value: unknown): string {
  if (typeof value !== "string") throw new Error("Flutter Widget Preview 没有返回预览地址。");
  let url: URL;
  try { url = new URL(value); } catch { throw new Error("Flutter Widget Preview 返回了无效 URL。"); }
  if (url.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
      url.username || url.password || url.search || url.hash) {
    throw new Error("预览服务地址不是受支持的本机 HTTP 地址，已拒绝加载。");
  }
  return url.toString();
}

/**
 * Acode-side lifecycle owner for Flutter's official Widget Preview CLI.
 * The renderer and preview discovery remain owned by Flutter; this class only
 * starts the CLI in Termux and embeds its loopback web server.
 */
export class FlutterWidgetPreview {
  private frame: HTMLIFrameElement | undefined;
  private status: HTMLElement | undefined;
  private outputView: HTMLPreElement | undefined;
  private startButton: HTMLButtonElement | undefined;
  private stopButton: HTMLButtonElement | undefined;
  private client: DstermClient | undefined;
  private managedProcessId: string | undefined;
  private lastEventSeq = 0;
  private socket: WebSocket | undefined;
  private reconnectingSocket: Promise<void> | null = null;
  private disposed = false;
  private starting = false;
  private restarting = false;
  private generation = 0;
  private previewStarted = false;
  private flutterDebugWaitLogged = false;
  /** Child processes announced by Flutter's machine protocol, like Dart-Code's additionalPidsToTerminate. */
  private readonly additionalPidsToTerminate = new Set<number>();
  private previewUrl: string | null = null;
  private statusMessage = "打开 Flutter 项目后，点击“启动预览”。";
  private lastStartupError = false;
  private outputBuffer = "";
  private outputTail = "";
  private outputRenderFrame = 0;
  private stopThemeTracking: (() => void) | undefined;
  private stopDtdMonitor: (() => void) | undefined;
  /** Serialize teardown with subsequent retries so old process groups cannot overlap a new session. */
  private cleanupPromise: Promise<void> | null = null;
  private commands: CommandsApi | undefined;
  private readonly besideView = new WidgetPreviewBesideView();
  private previewReadyPromise: Promise<string | null> | null = null;
  private resolvePreviewReady: ((url: string | null) => void) | undefined;

  constructor(private readonly apps: SidebarAppsApi, private readonly logger: Logger, private readonly integrationOptions: IntegrationOptionsProvider = () => ({})) {
    if (typeof this.apps?.add !== "function" || typeof this.apps?.remove !== "function") {
      throw new Error('Acode "sidebarApps" API is unavailable or incomplete.');
    }

    // The sidebar entry is the feature's primary UI. It must not depend on
    // optional command registration or any other Acode command API.
    // Remove a stale entry left by an interrupted plugin reload before adding
    // this instance. Acode identifies sidebar apps by id; keeping one owner
    // avoids duplicate Widget Preview entries.
    try { this.apps.remove(SIDEBAR_ID); } catch { /* no previous entry */ }
    this.apps.add("remove_red_eyevisibility", SIDEBAR_ID, "Widget Preview",
      container => this.initializeView(container), false,
      container => {
        if (this.integrationOptions().location === "beside") {
          void this.showBeside();
          return;
        }
        this.besideView.close();
        if (this.previewUrl && this.frame) {
          this.frame.src = themedPreviewUrl(this.previewUrl, this.previewThemeLocation());
          this.frame.hidden = false;
          this.setStatus("预览服务已启动：" + this.previewUrl);
          this.setBusy(true);
        } else if (!this.previewStarted && !this.starting) {
          if (isActiveDartEditorDocument()) void this.start();
          else this.setStatus("打开 Flutter 项目中的 Dart 文件后，Widget Preview 将自动启动。");
        }
      });

    // Acode's Sidebar Apps implementation installs a [data-action="sidebar-app"]
    // icon into #sidebar .app-icons-container. Verify the actual DOM result.
    const selector = '#sidebar .app-icons-container [data-action="sidebar-app"][data-id="' + SIDEBAR_ID + '"]';
    const icon = document.querySelector(selector);
    if (!icon) {
      throw new Error("Acode sidebarApps.add() returned, but the Widget Preview sidebar icon was not installed in the sidebar DOM.");
    }
    this.logger.info("widget-preview", "verified sidebar icon in Acode DOM", { id: SIDEBAR_ID });
    // Follow Acode's applied theme, including its System theme watcher. Do not
    // infer the app theme from CSS classes or OS preference alone.
    this.stopThemeTracking = observePreviewTheme(this.previewThemeLocation(), theme => {
      if (!this.previewUrl) return;
      this.besideView.updateTheme(theme);
      if (this.frame) sendPreviewTheme(this.frame, theme);
    });
    // Preserve Dart-Code's flutter.showWidgetPreview entry point through
    // Acode's native command registry. The command reveals the existing
    // Sidebar App instead of creating a second preview surface.
    try {
      const commands = acode.require("commands") as CommandsApi;
      if (typeof commands?.addCommand === "function" && typeof commands?.removeCommand === "function") {
        this.commands = commands;
        commands.addCommand({
          name: SHOW_PREVIEW_COMMAND,
          description: "Flutter: Show Widget Preview",
          // This is a workspace command, not an editor command. Acode defaults
          // external commands to requiresView:true, which makes the command
          // silently fail when invoked from the command palette without an
          // active CodeMirror view (for example while another pane is focused).
          requiresView: false,
          exec: () => this.show(),
        });
      } else {
        this.logger.warn("widget-preview", "Acode Commands API is unavailable; Widget Preview remains accessible from the sidebar");
      }
    } catch (error) {
      this.logger.warn("widget-preview", "could not register Flutter Widget Preview command", error);
    }
    if (this.integrationOptions().startStrategy === "startEagerly") {
      // Match Dart-Code's opt-in eager startup. The default remains lazy so
      // merely enabling the plugin does not spawn a Flutter Web build.
      queueMicrotask(() => {
        if (!this.disposed) void this.start();
      });
    }
  }

  private previewThemeLocation(): PreviewThemeLocation {
    return this.integrationOptions().location === "beside" ? "editor" : "sideBar";
  }

  private show(): boolean {
    if (this.integrationOptions().location === "beside") {
      void this.showBeside();
      return true;
    }
    this.besideView.close();
    const selector = '#sidebar .app-icons-container [data-action="sidebar-app"][data-id="' + SIDEBAR_ID + '"]';
    const icon = document.querySelector<HTMLElement>(selector);
    if (!icon) {
      this.logger.warn("widget-preview", "cannot reveal Widget Preview because its Acode sidebar icon is unavailable");
      return false;
    }
    icon.click();
    return true;
  }

  private async showBeside(): Promise<boolean> {
    if (this.disposed) return false;
    if (this.frame) {
      this.frame.src = "about:blank";
      this.frame.hidden = true;
    }
    let url = this.previewUrl;
    if (!url) {
      if (!this.starting && !this.previewStarted) await this.start();
      const ready = this.previewReadyPromise;
      if (!ready) return false;
      url = await ready;
    }
    if (!url || this.disposed) return false;
    try {
      await this.besideView.show(themedPreviewUrl(url, this.previewThemeLocation()));
      return true;
    } catch (error) {
      this.logger.warn("widget-preview", "could not open the native Beside preview pane", error);
      this.setStatus("无法打开 Beside 预览：" + (error instanceof Error ? error.message : String(error)));
      return false;
    }
  }

  private initializeView(container: HTMLElement): void {
    container.replaceChildren();
    const root = document.createElement("div");
    root.style.cssText = "height:100%;min-height:240px;display:flex;flex-direction:column;gap:8px;padding:10px;box-sizing:border-box;";
    const toolbar = document.createElement("div");
    toolbar.style.cssText = "display:flex;gap:8px;align-items:center;flex-wrap:wrap;";
    const start = document.createElement("button");
    start.type = "button";
    start.textContent = this.lastStartupError ? "重试启动" : "启动预览";
    start.className = "btn";
    start.addEventListener("click", () => {
      if (this.previewStarted) void this.restart();
      else void this.start();
    });
    const stop = document.createElement("button");
    stop.type = "button";
    stop.textContent = "停止";
    stop.className = "btn";
    stop.disabled = true;
    stop.addEventListener("click", () => { void this.stop(); });
    const status = document.createElement("div");
    status.setAttribute("role", "status");
    status.style.cssText = "font-size:12px;opacity:.8;overflow-wrap:anywhere;flex:0 0 auto;";
    status.textContent = this.statusMessage;
    const outputDetails = document.createElement("details");
    outputDetails.style.cssText = "flex:0 0 auto;min-width:0;max-height:34%;overflow:hidden;";
    const outputSummary = document.createElement("summary");
    outputSummary.textContent = "启动日志";
    outputSummary.style.cssText = "font-size:11px;opacity:.65;cursor:pointer;user-select:none;padding:2px 0;";
    const output = document.createElement("pre");
    output.setAttribute("aria-label", "Widget Preview 启动日志");
    output.style.cssText = "display:none;max-height:180px;overflow:auto;overscroll-behavior:contain;white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word;margin:4px 0 0;padding:8px;border:1px solid var(--border-color, #8885);border-radius:4px;font:11px/1.45 monospace;user-select:text;-webkit-user-select:text;";
    outputDetails.append(outputSummary, output);
    outputDetails.addEventListener("toggle", () => {
      if (outputDetails.open) this.renderOutput();
    });
    const frame = document.createElement("iframe");
    frame.title = "Flutter Widget Preview";
    frame.tabIndex = 0;
    frame.style.cssText = "display:block;border:0;flex:1 1 auto;min-height:180px;width:100%;background:var(--background-color,transparent);pointer-events:auto;touch-action:auto;";
    // Match Dart-Code: the host WebView provides isolation and the preview iframe is not sandboxed.
    // Keep only the iframe permissions used by Flutter Widget Preview.
    frame.allow = "clipboard-read; clipboard-write; cross-origin-isolated";
    frame.hidden = true;
    // Keep pointer and wheel gestures inside the preview instead of allowing
    // the surrounding Acode sidebar to interpret them as panel gestures.
    for (const eventName of ["pointerdown", "pointerup", "wheel", "touchstart", "touchmove"]) {
      frame.addEventListener(eventName, event => event.stopPropagation(), { passive: true });
    }
    frame.addEventListener("load", () => {
      if (this.previewUrl) sendPreviewTheme(frame, readPreviewTheme(this.previewThemeLocation()));
    });
    toolbar.append(start, stop);
    root.append(toolbar, status, outputDetails, frame);
    container.append(root);
    this.startButton = start;
    this.stopButton = stop;
    this.status = status;
    this.outputView = output;
    this.frame = frame;
    if (this.previewUrl) {
      if (this.integrationOptions().location === "beside") {
        frame.hidden = true;
        status.textContent = "预览服务已启动；请在编辑器旁查看预览。";
      } else {
        frame.src = themedPreviewUrl(this.previewUrl, this.previewThemeLocation());
        frame.hidden = false;
        status.textContent = "预览服务已启动：" + this.previewUrl;
      }
      this.setBusy(true);
    } else if (this.starting) {
      status.textContent = "Flutter Widget Preview 正在启动…";
      this.setBusy(true);
    } else if (this.previewStarted) {
      status.textContent = "预览服务已启动。";
      this.setBusy(true);
    }
  }

  private setStatus(message: string): void {
    this.statusMessage = message;
    if (this.status) this.status.textContent = message;
  }

  private renderOutput(): void {
    if (!this.outputView || !this.outputView.closest("details")?.open) return;
    const clean = this.outputTail
      .replace(/\x1b\]8;;[^\x07]*(?:\x07|\x1b\\)/g, "")
      .replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, "")
      .replace(/\x1b\[[0-?]*[\x20-\x2f]*[@-~]/g, "")
      .replace(/\x1b[\x40-\x5f]/g, "")
      .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "");
    const output = this.outputView;
    const wasAtBottom = output.scrollTop + output.clientHeight >= output.scrollHeight - 12;
    output.textContent = clean.trim();
    output.style.display = clean.trim() ? "block" : "none";
    if (wasAtBottom) output.scrollTop = output.scrollHeight;
  }

  private scheduleOutputRender(): void {
    if (this.outputRenderFrame || !this.outputView?.closest("details")?.open) return;
    this.outputRenderFrame = requestAnimationFrame(() => {
      this.outputRenderFrame = 0;
      this.renderOutput();
    });
  }

  private cancelOutputRender(): void {
    if (!this.outputRenderFrame) return;
    cancelAnimationFrame(this.outputRenderFrame);
    this.outputRenderFrame = 0;
  }

  private setBusy(busy: boolean): void {
    if (this.startButton) this.startButton.disabled = busy;
    if (this.stopButton) this.stopButton.disabled = !busy;
  }

  async start(): Promise<void> {
    if (this.disposed || this.starting || this.previewStarted) return;
    if (!isActiveDartEditorDocument()) {
      this.setStatus("请先打开 Flutter 项目中的 Dart 文件。");
      return;
    }
    const activePath = activeEditorTermuxPath();
    if (!activePath) {
      this.setStatus("无法将当前文件映射到 Termux 路径。请从 Termux SAF 或共享存储打开项目。");
      return;
    }
    const options = getDstermRuntimeOptions();
    if (!options) {
      this.setStatus("DSTerm 尚未配置。请先在 Termux Runtime 插件设置中配置连接。");
      return;
    }

    const generation = ++this.generation;
    this.lastStartupError = false;
    this.starting = true;
    this.previewReadyPromise = new Promise(resolve => { this.resolvePreviewReady = resolve; });
    // A failed or manually stopped session may still be terminating its
    // process group. Do not create a replacement until that ownership cleanup
    // has completed; a newer stop/dispose invalidates this pending start.
    const pendingCleanup = this.cleanupPromise;
    if (pendingCleanup) await pendingCleanup;
    if (this.disposed || generation !== this.generation) return;
    if (this.startButton) this.startButton.textContent = "启动中…";
    this.lastEventSeq = 0;
    this.flutterDebugWaitLogged = false;
    this.additionalPidsToTerminate.clear();
    this.outputBuffer = "";
    this.outputTail = "";
    this.renderOutput();
    this.setBusy(true);
    this.setStatus("正在连接 Termux 并启动 Flutter Widget Preview…");
    const client = new DstermClient(options);
    this.client = client;
    let startupStage = "resolve Flutter project";

    try {
      // Match Dart-Code: launch from the active Flutter project's Pub Workspace
      // root (or package root), not merely the directory containing the editor file.
      let project = getActiveWidgetPreviewProject(activePath);
      for (let attempt = 0; !project && attempt < 48; attempt++) {
        if (this.disposed || generation !== this.generation) return;
        this.setStatus("正在解析 Flutter Package / Pub Workspace 根目录…");
        await new Promise(resolve => setTimeout(resolve, 250));
        project = getActiveWidgetPreviewProject(activePath);
      }
      if (!project) throw new Error("尚未发现当前文件所属的 Dart Package。请确认项目已添加到 Acode 工作区后重试。");
      if (project.kind !== "flutter") throw new Error("当前文件所属 Package 不是 Flutter 项目，无法启动 Widget Preview。");
      const cwd = project.workingDirectory;
      const integrationOptions = this.integrationOptions();
      const configuredDtdUrl = validateDtdUrl(integrationOptions.dtdUrl);
      // The Analysis Server, DTD daemon, and Flutter CLI must come from the
      // same Flutter SDK. Falling back to PATH here can silently pair a
      // standalone Dart Analysis Server (without Widget Preview handlers)
      // with a Flutter CLI that expects those handlers over DTD.
      const flutterSdk = project.flutterSdk?.replace(/\/$/, "");
      if (!flutterSdk) {
        throw new Error(
          "无法从当前 Flutter Package 的 package_config.json 或项目 SDK 配置中确定 Flutter SDK。为避免混用 PATH 中不匹配的 dart/flutter，已停止启动预览。请先执行 flutter pub get 并确认 Flutter SDK 配置。",
        );
      }
      const projectDartCommand = flutterSdk + "/bin/cache/dart-sdk/bin/dart";
      const flutterCommand = flutterSdk + "/bin/flutter";
      this.logger.info("widget-preview", "Using a single Flutter SDK for Analysis Server, DTD, and Widget Preview", {
        flutterSdk,
        dartCommand: projectDartCommand,
        flutterCommand,
      });
      // Match Dart-Code: Acode's LSP client connects Analysis Server to the
      // editor-owned DTD. Flutter CLI cannot issue that LSP request; it only
      // waits for DTD's Lsp/initialized event before querying widget previews.
      startupStage = "start DTD and wait for initialized Dart LSP session";
      const prerequisitesStartedAt = Date.now();
      this.setStatus("正在初始化 Dart Analysis Server 连接；DTD 正在并行启动…");
      const [dtdUrl] = await Promise.all([
        configuredDtdUrl
          ? Promise.resolve(configuredDtdUrl)
          : ensureSharedWidgetPreviewDtd(client, cwd, projectDartCommand),
        waitForActiveDartLspReady("Widget Preview", activePath),
      ]);
      if (this.disposed || generation !== this.generation) return;
      this.logger.info("widget-preview", "DTD startup and Dart LSP initialization prerequisites completed", {
        elapsedMs: Date.now() - prerequisitesStartedAt,
        dtdSource: configuredDtdUrl ? "configured" : "managed-process",
      });
      if (!integrationOptions.connectToDtd) throw new Error("Acode Dart LSP to DTD connector is unavailable; refusing to launch Flutter before Lsp service registration.");
      startupStage = "connect Dart Analysis Server to DTD (dart/connectToDtd)";
      await integrationOptions.connectToDtd(dtdUrl, activePath);
      if (this.disposed || generation !== this.generation) return;
      try {
        this.stopDtdMonitor?.();
        this.stopDtdMonitor = integrationOptions.monitorDtdConnection?.(dtdUrl, activePath);
      } catch (error) {
        this.logger.warn("widget-preview", "could not monitor Dart Analysis Server DTD reconnects", error);
      }
      startupStage = "validate Flutter command and DSTerm managed-process capability";
      const spec = buildStartCommand({ ...integrationOptions, dtdUrl, flutterCommand });
      await client.assertCompatible(["managed-process"]);
      const processId = "acode-widget-preview-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8);
      if (spec.command.startsWith("/") && !await client.isExecutable(spec.command)) {
        throw new Error("Flutter executable 不存在或不在允许的 Termux 路径中：" + spec.command);
      }
      startupStage = "start Flutter Widget Preview managed process";
      // Mirror Dart-Code's tool environment without leaking VS Code identity:
      // Flutter receives the exact SDK root selected for this package and an
      // Acode host marker. DSTerm launches argv directly, never through a shell.
      const processEnv = { TERM: "dumb", FLUTTER_ROOT: flutterSdk, FLUTTER_HOST: "Acode" };
      const safeArgs = spec.args.map((arg, index) => spec.args[index - 1] === "--dtd-url" ? "<redacted-dtd-uri>" : arg);
      this.logger.info("widget-preview", "launching Flutter Widget Preview CLI", { command: spec.command, args: safeArgs, cwd, generation });
      const process = await client.startManagedProcess(processId, spec.command, spec.args, cwd, processEnv);
      this.managedProcessId = process.id;
      if (this.disposed || generation !== this.generation) { await client.killManagedProcess(process.id).catch(() => undefined); return; }
      startupStage = "connect Flutter process output stream";
      const socket = await client.createManagedProcessSocket(process.id, 0);
      this.socket = socket;
      await new Promise<void>((resolve, reject) => {
        let settled = false;
        const finish = (error?: Error) => { if (settled) return; settled = true; clearTimeout(timer); socket.removeEventListener("open", onOpen); socket.removeEventListener("error", onError); socket.removeEventListener("close", onClose); if (error) reject(error); else resolve(); };
        const timer = setTimeout(() => finish(new Error("连接 DSTerm Managed Process 输出流超时。")), 10000);
        const onOpen = () => finish(), onError = () => finish(new Error("无法建立 DSTerm Managed Process WebSocket。")), onClose = () => finish(new Error("Managed Process 输出流在连接完成前已关闭。"));
        socket.addEventListener("open", onOpen, { once: true }); socket.addEventListener("error", onError, { once: true }); socket.addEventListener("close", onClose, { once: true });
      });
      if (this.disposed || generation !== this.generation) { try { socket.close(1000, "stale-preview-start"); } catch {} await client.killManagedProcess(process.id).catch(() => undefined); return; }
      this.attachSocketListeners(socket, generation);
      startupStage = "wait for widget_preview.started notification";
      // No fixed wall-clock deadline: Dart-Code waits for widget_preview.started
      // or the process lifecycle to settle. Flutter Web builds can legitimately
      // exceed 90 seconds on Termux devices.
      this.logger.info("widget-preview", "started managed Flutter Widget Preview process", { cwd, projectPath: project.projectPath, activePath, pid: process.pid, processId });
    } catch (error) {
      const diagnostic = describeStartupError(error);
      this.logger.error("widget-preview", "Flutter Widget Preview startup stage failed", {
        stage: startupStage,
        generation,
        errorMessage: diagnostic.message,
        errorDetails: diagnostic.details || undefined,
        errorType: error === null ? "null" : typeof error,
      });
      this.fail(new Error("[" + startupStage + "] " + diagnostic.message), generation);
    }
  }

  private attachSocketListeners(socket: WebSocket, generation: number): void {
    socket.addEventListener("message", event => this.handleSocketMessage(event, socket, generation));
    socket.addEventListener("close", () => {
      if (this.disposed || generation !== this.generation || this.socket !== socket) return;
      void this.reconnectProcessSocket(socket, generation);
    });
  }
  private handleSocketMessage(event: MessageEvent, socket: WebSocket, generation: number): void {
    if (this.disposed || generation !== this.generation || this.socket !== socket || typeof event.data !== "string") return;
    let message: Record<string, unknown>;
    try { message = JSON.parse(event.data) as Record<string, unknown>; } catch { return; }
    if (message.id !== this.managedProcessId || !Number.isSafeInteger(message.seq) || (message.seq as number) <= this.lastEventSeq) return;
    this.lastEventSeq = message.seq as number;
    if (message.type === "output" && (message.stream === "stdout" || message.stream === "stderr") && typeof message.data === "string") {
      this.consumeOutput(message.data, generation, message.stream);
    } else if (message.type === "exit") {
      const exit = message.exit as Record<string, unknown> | null;
      this.fail(new Error("Flutter Widget Preview 进程已退出（exit=" + (exit?.exit_code ?? "unknown") + "）。"), generation);
    }
  }
  /**
   * A DSTerm restart destroys its in-memory Managed Process registry. Unlike a
   * transient transport failure, HTTP 404/process_not_found is authoritative:
   * the old Flutter process can no longer exist in this daemon instance and
   * retrying its output ticket forever cannot recover it.
   */
  private isManagedProcessGone(error: unknown): boolean {
    const message = error instanceof Error ? error.message : String(error);
    return /(?:HTTP\\s+404\\b|process_not_found|managed process.*not found|process.*does not exist)/i.test(message);
  }

  private async reconnectProcessSocket(closedSocket: WebSocket, generation: number): Promise<void> {
    if (this.reconnectingSocket) return this.reconnectingSocket;
    const task = (async () => {
      const id = this.managedProcessId, client = this.client;
      if (!id || !client) {
        this.fail(new Error("Managed Process 输出连接已关闭，且没有可恢复的进程会话。"), generation);
        return;
      }

      // A lost output WebSocket is not evidence that Flutter exited. In
      // particular, DSTerm may temporarily be unreachable while the managed
      // process keeps running. Keep the session alive until the process
      // status endpoint positively reports exit or the user stops preview.
      let attempt = 0;
      let lastError = new Error("Managed Process WebSocket closed.");
      let lastWarningAt = 0;
      this.setStatus("Flutter Widget Preview 仍在运行；正在恢复输出连接…");
      while (!this.disposed && generation === this.generation && this.socket === closedSocket) {
        const delay = Math.min(500 * (2 ** Math.min(attempt, 5)), 15000);
        await new Promise(resolve => setTimeout(resolve, delay));
        if (this.disposed || generation !== this.generation || this.socket !== closedSocket) return;

        let candidate: WebSocket | undefined;
        try {
          candidate = await client.createManagedProcessSocket(id, this.lastEventSeq);
          await new Promise<void>((resolve, reject) => {
            let settled = false;
            const finish = (error?: Error) => {
              if (settled) return;
              settled = true;
              clearTimeout(timer);
              candidate?.removeEventListener("open", onOpen);
              candidate?.removeEventListener("error", onError);
              candidate?.removeEventListener("close", onClose);
              if (error) reject(error); else resolve();
            };
            const timer = setTimeout(() => finish(new Error("Managed Process WebSocket 重连超时。")), 8000);
            const onOpen = () => finish();
            const onError = () => finish(new Error("Managed Process WebSocket 重连失败。"));
            const onClose = () => finish(new Error("Managed Process 输出流重连期间已关闭。"));
            candidate!.addEventListener("open", onOpen, { once: true });
            candidate!.addEventListener("error", onError, { once: true });
            candidate!.addEventListener("close", onClose, { once: true });
          });
          if (this.disposed || generation !== this.generation || this.socket !== closedSocket) {
            candidate.close(1000, "stale-process-reconnect");
            return;
          }
          this.socket = candidate;
          this.attachSocketListeners(candidate, generation);
          this.setStatus(this.previewStarted
            ? "预览服务仍在运行，输出连接已恢复。"
            : "输出连接已恢复，Flutter Widget Preview 继续启动。");
          this.logger.info("widget-preview", "Flutter managed-process output stream reconnected", {
            processId: id,
            lastEventSeq: this.lastEventSeq,
            attempts: attempt + 1,
          });
          return;
        } catch (error) {
          lastError = error instanceof Error ? error : new Error(String(error));
          try { candidate?.close(); } catch { /* already closed */ }

          // A daemon restart clears its process registry. The process ID is
          // scoped to that daemon lifetime, so this is a terminal lifecycle
          // transition, not a reconnectable WebSocket outage. Release the
          // stale session and let the user start a fresh Flutter process.
          if (this.isManagedProcessGone(lastError)) {
            this.logger.warn("widget-preview", "DSTerm no longer owns the Flutter Widget Preview process; the daemon may have restarted", {
              processId: id,
              lastEventSeq: this.lastEventSeq,
              error: lastError.message,
            });
            this.fail(new Error("DSTerm 已重启或 Flutter Widget Preview 进程已不存在。旧进程的输出会话无法恢复，请重新启动预览。"), generation);
            return;
          }

          attempt++;

          // Do not flood the debug console during a prolonged local-daemon
          // outage. The first failure and subsequent 30-second intervals are
          // sufficient to diagnose the transport without hiding process state.
          if (!lastWarningAt || Date.now() - lastWarningAt >= 30000) {
            this.logger.warn("widget-preview", "Managed Process output reconnect is still unavailable; retaining Flutter process", {
              processId: id,
              attempts: attempt,
              error: lastError.message,
            });
            lastWarningAt = Date.now();
          }

          if (attempt % 3 === 0) {
            try {
              const status = await client.getManagedProcessStatus(id);
              if (status.state === "exited") {
                this.fail(new Error("Flutter Widget Preview 进程已退出（exit=" + (status.exit?.exit_code ?? "unknown") + "）。"), generation);
                return;
              }
            } catch (statusError) {
              if (this.isManagedProcessGone(statusError)) {
                this.logger.warn("widget-preview", "DSTerm confirms that the Flutter Widget Preview process session was lost", {
                  processId: id,
                  error: statusError instanceof Error ? statusError.message : String(statusError),
                });
                this.fail(new Error("DSTerm 已重启或 Flutter Widget Preview 进程已不存在。请重新启动预览。"), generation);
                return;
              }
              // Status lookup can fail for the same transient reason as ticket
              // creation. Unknown is not equivalent to exited.
            }
          }
        }
      }
    })();
    this.reconnectingSocket = task;
    try { await task; } finally { if (this.reconnectingSocket === task) this.reconnectingSocket = null; }
  }

  private consumeOutput(chunk: string, generation: number, stream: "stdout" | "stderr" = "stdout"): void {
    // CLI diagnostics may contain the authenticated DTD WebSocket URI.
    chunk = chunk.replace(/\b(?:wss?):\/\/[^\s"'<>]+/gi, candidate => {
      const punctuation = candidate.match(/[),.;]+$/)?.[0] ?? "";
      const endpoint = candidate.slice(0, candidate.length - punctuation.length);
      try {
        const url = new URL(endpoint);
        return url.protocol + "//" + url.host + "/<redacted>" + punctuation;
      } catch {
        return "<redacted-dtd-uri>" + punctuation;
      }
    });
    if (!this.flutterDebugWaitLogged && /Waiting for connection from debug service on Web Server/i.test(chunk)) {
      this.flutterDebugWaitLogged = true;
      this.logger.info("widget-preview", "Flutter Web Server is waiting for the debug service connection", {
        generation,
      });
    }
    this.outputTail = (this.outputTail + chunk).slice(-16_000);
    this.scheduleOutputRender();
    if (stream === "stderr") return;
    this.outputBuffer += chunk;
    if (this.outputBuffer.length > 128 * 1024) this.outputBuffer = this.outputBuffer.slice(-64 * 1024);
    const lines = this.outputBuffer.split(/\r\n|\n|\r/);
    this.outputBuffer = lines.pop() ?? "";
    for (const line of lines) {
      const candidate = line.trim();
      if (!candidate.startsWith("[{") || !candidate.endsWith("}]")) continue;
      try {
        const notifications = JSON.parse(candidate) as PreviewNotification[];
        if (!Array.isArray(notifications)) continue;
        for (const notification of notifications) {
          if (notification?.event === "widget_preview.started") {
            const url = validatePreviewUrl(notification.params?.url);
            this.showPreview(url, generation);
          } else if (notification?.event === "widget_preview.initializing") {
            const pid = notification.params?.pid;
            if (typeof pid === "number" && Number.isSafeInteger(pid) && pid > 1 && pid <= 0x7fffffff) {
              if (!this.additionalPidsToTerminate.has(pid)) {
                this.additionalPidsToTerminate.add(pid);
                this.logger.info("widget-preview", "Flutter announced a Widget Preview child process", { pid });
              }
            } else {
              this.logger.warn("widget-preview", "Flutter announced an invalid Widget Preview child PID");
            }
          } else if (notification?.event === "widget_preview.logMessage") {
            const level = notification.params?.level;
            const message = notification.params?.message;
            if (typeof message !== "string" || !message.trim()) continue;
            const details = { level: typeof level === "string" ? level : "unknown" };
            if (level === "error") {
              // Flutter may report non-fatal errors during preview discovery.
              // Record them for diagnosis, but let widget_preview.started remain
              // the authoritative signal that the preview server is ready.
              this.logger.error("widget-preview", "Flutter CLI: " + message, details);
            } else if (level === "warning") {
              this.logger.warn("widget-preview", "Flutter CLI: " + message, details);
            } else if (level === "status" &&
                /launching the widget preview scaffold|found \d+ previews|done loading previews|debug service listening|available at:/i.test(message)) {
              this.logger.info("widget-preview", "Flutter CLI: " + message, details);
            }
          }
        }
      } catch (error) {
        this.logger.warn("widget-preview", "ignored an invalid Flutter machine notification", error);
      }
    }
  }

  private showPreview(url: string, generation: number): void {
    if (this.disposed || generation !== this.generation) return;
    this.previewStarted = true;
    this.lastStartupError = false;
    this.resolvePreviewReady?.(url);
    this.resolvePreviewReady = undefined;
    if (this.startButton) this.startButton.textContent = "重新启动";
    this.previewUrl = url;
    this.starting = false;
    if (this.frame) {
      if (this.integrationOptions().location === "beside") {
        this.frame.src = "about:blank";
        this.frame.hidden = true;
      } else {
        this.frame.src = themedPreviewUrl(url, this.previewThemeLocation());
        this.frame.hidden = false;
      }
    }
    this.besideView.update(themedPreviewUrl(url, this.previewThemeLocation()));
    if (this.startButton) this.startButton.disabled = false;
    if (this.stopButton) this.stopButton.disabled = false;
    this.setStatus("预览服务已启动：" + url);
    this.logger.info("widget-preview", "Flutter Widget Preview is ready", { url });
  }

  private fail(error: Error, generation: number): void {
    if (this.disposed || generation !== this.generation) return;
    this.cancelOutputRender();
    this.generation++;
    this.starting = false;
    if (this.startButton) this.startButton.textContent = "重试启动";
    this.previewStarted = false;
    this.lastStartupError = true;
    this.previewUrl = null;
    this.resolvePreviewReady?.(null);
    this.resolvePreviewReady = undefined;
    this.previewReadyPromise = null;
    if (this.frame) { this.frame.src = "about:blank"; this.frame.hidden = true; }
    this.besideView.clear();
    this.setBusy(false);
    this.setStatus("预览启动失败：" + error.message);
    this.logger.error("widget-preview", "Flutter Widget Preview startup failed", error);
    void this.cleanupSession();
  }

  async restart(): Promise<void> {
    if (this.disposed || this.starting || this.restarting) return;
    this.restarting = true;
    try {
      await this.stop();
      if (!this.disposed) await this.start();
    } finally {
      this.restarting = false;
    }
  }

  async stop(): Promise<void> {
    this.cancelOutputRender();
    ++this.generation;
    this.starting = false;
    if (this.startButton) this.startButton.textContent = "启动预览";
    this.previewStarted = false;
    this.lastStartupError = false;
    this.previewUrl = null;
    this.resolvePreviewReady?.(null);
    this.resolvePreviewReady = undefined;
    this.previewReadyPromise = null;
    if (this.frame) {
      this.frame.src = "about:blank";
      this.frame.hidden = true;
    }
    this.besideView.clear();
    this.setBusy(false);
    this.setStatus("预览已停止。");
    await this.cleanupSession();
  }

  private cleanupSession(): Promise<void> {
    if (this.cleanupPromise) return this.cleanupPromise;
    const task = this.cleanupSessionImpl().catch(error => {
      // Teardown is best-effort, but its failure must not leave retries
      // permanently blocked or become an unhandled rejection.
      this.logger.warn("widget-preview", "Widget Preview session cleanup failed", error);
    });
    this.cleanupPromise = task;
    void task.finally(() => {
      if (this.cleanupPromise === task) this.cleanupPromise = null;
    });
    return task;
  }

  private async cleanupSessionImpl(): Promise<void> {
    try { this.stopDtdMonitor?.(); }
    catch (error) {
      this.logger.warn("widget-preview", "could not stop Dart Analysis Server DTD monitor", error);
    }
    this.stopDtdMonitor = undefined;
    const socket = this.socket;
    this.socket = undefined;
    const processId = this.managedProcessId;
    this.managedProcessId = undefined;
    const childPids = Array.from(this.additionalPidsToTerminate);
    this.additionalPidsToTerminate.clear();
    this.lastEventSeq = 0;
    const client = this.client;
    this.client = undefined;
    try { socket?.close(1000, "widget-preview-stop"); } catch { /* already closed */ }
    if (client) {
      // Match Dart-Code's additionalPidsToTerminate cleanup. DSTerm revalidates
      // each PID's command line before signaling it; terminate the managed
      // process group afterwards as the final ownership boundary.
      for (const pid of childPids) {
        try { await client.terminateWidgetPreviewProcess(pid); }
        catch (error) { this.logger.warn("widget-preview", "could not terminate announced Flutter child", { pid, error }); }
      }
      if (processId) {
        try { await client.killManagedProcess(processId); }
        catch (error) { this.logger.warn("widget-preview", "could not terminate managed Flutter process group", error); }
      }
    }
  }

  async dispose(): Promise<void> {
    this.cancelOutputRender();
    this.disposed = true;
    this.stopThemeTracking?.();
    this.stopThemeTracking = undefined;

    // Invalidate DTD startup/reconnect immediately, then await both process
    // cleanups before the owning plugin tears down the shared Dart LSP client.
    // Fire-and-forget cleanup allowed hot reload to race a replacement DTD
    // connection against the previous Analysis Server disconnect.
    const dtdCleanup = disposeSharedWidgetPreviewDtd();
    this.besideView.dispose();
    await this.stop();
    await dtdCleanup;
    if (this.commands) {
      try { this.commands.removeCommand(SHOW_PREVIEW_COMMAND); }
      catch (error) { this.logger.warn("widget-preview", "could not unregister Widget Preview command", error); }
      this.commands = undefined;
    }
    try { this.apps.remove(SIDEBAR_ID); } catch { /* unloading */ }
  }
}

export function registerFlutterWidgetPreview(apps: SidebarAppsApi, logger: Logger, integrationOptions?: IntegrationOptionsProvider): FlutterWidgetPreview {
  return new FlutterWidgetPreview(apps, logger, integrationOptions);
}
