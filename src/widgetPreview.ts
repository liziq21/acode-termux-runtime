import { DstermClient, getDstermRuntimeOptions } from "./dstermClient";
import { getTermuxPathForUri, isActiveDartEditorDocument } from "./termuxRuntime";
import { getActiveWidgetPreviewProject } from "./projectInspector";
import { connectExistingDartLspToDtd, disposeSharedWidgetPreviewDtd, ensureSharedWidgetPreviewDtd } from "./widgetPreviewDtd";

type Logger = {
  info(scope: string, ...values: unknown[]): void;
  warn(scope: string, ...values: unknown[]): void;
  error(scope: string, ...values: unknown[]): void;
};
type SidebarAppsApi = {
  add(icon: string, id: string, title: string, init: (container: HTMLElement) => void, prepend: boolean, onSelected: (container: HTMLElement) => void): void;
  remove(id: string): void;
};
const SIDEBAR_ID = "termux-widget-preview";
const START_TIMEOUT_MS = 90_000;

type PreviewNotification = { event?: unknown; params?: Record<string, unknown> };

export type WidgetPreviewIntegrationOptions = { dtdUrl?: string; devToolsServerUri?: string; flutterCommand?: string; startStrategy?: "startLazily" | "startEagerly" };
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

function shellQuote(value: string): string {
  // Widget Preview commands are typed into DSTerm's interactive Termux shell
  // (fish), not executed by POSIX sh. Escape fish single-quoted strings.
  return "'" + value.replace(/\\/g, "\\\\").replace(/'/g, "\\'") + "'";
}

// Dedicated automation PTYs keep commands out of persistent fish history and
// suppress terminal echo before any command can contain a DTD authentication URI.
const PRIVATE_SHELL_SETUP = "set -g fish_private_mode 1; and stty -echo";

function buildStartCommand(options: WidgetPreviewIntegrationOptions): string {
  const flutterCommand = options.flutterCommand?.trim();
  if (flutterCommand && (!flutterCommand.startsWith("/") || flutterCommand.includes("\0") ||
      flutterCommand.includes("\n") || flutterCommand.includes("\r"))) {
    throw new Error("Flutter SDK executable must be an absolute Termux path.");
  }
  const args = [(flutterCommand ? shellQuote(flutterCommand) : "flutter") + " widget-preview start --machine --web-server"];
  const dtdUrl = validateDtdUrl(options.dtdUrl);
  const devToolsUrl = validateIntegrationUrl(options.devToolsServerUri, "DevTools");
  if (dtdUrl) args.push("--dtd-url", shellQuote(dtdUrl));
  if (devToolsUrl) args.push("--devtools-server-address", shellQuote(devToolsUrl));
  return args.join(" ");
}

function activeEditorTermuxPath(): string | null {
  const manager = (globalThis as any).editorManager;
  const file = manager?.activePane?.activeFile ?? manager?.activeFile;
  const uri = file?.uri ?? file?.file?.uri ?? file?.fileUri;
  if (typeof uri !== "string") return null;
  const path = getTermuxPathForUri(uri);
  return path && path.startsWith("/") ? path : null;
}

function readPreviewTheme(): { isDarkMode: boolean; backgroundColor: string; foregroundColor: string } {
  const style = getComputedStyle(document.documentElement);
  const body = document.body;
  const isDarkMode = body.classList.contains("dark") || body.classList.contains("acode-dark") ||
    body.classList.contains("theme-dark") || document.documentElement.classList.contains("dark");
  const backgroundColor = style.getPropertyValue("--background-color").trim() ||
    style.getPropertyValue("--secondary-color").trim() || "#ffffff";
  const foregroundColor = style.getPropertyValue("--text-color").trim() ||
    style.getPropertyValue("--primary-color").trim() || "#202124";
  return { isDarkMode, backgroundColor, foregroundColor };
}

function themedPreviewUrl(rawUrl: string): string {
  const url = new URL(rawUrl);
  const theme = readPreviewTheme();
  url.searchParams.set("theme", theme.isDarkMode ? "dark" : "light");
  url.searchParams.set("backgroundColor", theme.backgroundColor.replace(/^#/, ""));
  url.searchParams.set("foregroundColor", theme.foregroundColor.replace(/^#/, ""));
  return url.toString();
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
  private terminalPid: number | undefined;
  private previewProcessPid: number | undefined;
  private socket: WebSocket | undefined;
  private reconnectingSocket: Promise<void> | null = null;
  private currentStartCommand = "";
  private startupTimer: ReturnType<typeof setTimeout> | undefined;
  private disposed = false;
  private starting = false;
  private startupFailed = false;
  private generation = 0;
  private commandSent = false;
  private shellPrivacyConfigured = false;
  private previewStarted = false;
  private flutterDebugWaitLogged = false;
  private previewUrl: string | null = null;
  private outputBuffer = "";
  private outputTail = "";
  private outputRenderFrame = 0;
  private themeObserver: MutationObserver | undefined;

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
        if (!this.previewStarted && !this.starting && !this.startupFailed) {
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
    if (this.integrationOptions().startStrategy === "startEagerly") {
      // Match Dart-Code's opt-in eager startup. The default remains lazy so
      // merely enabling the plugin does not spawn a Flutter Web build.
      queueMicrotask(() => {
        if (!this.disposed) void this.start();
      });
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
    start.textContent = "启动预览";
    start.className = "btn";
    start.addEventListener("click", () => { void this.start(); });
    const stop = document.createElement("button");
    stop.type = "button";
    stop.textContent = "停止";
    stop.className = "btn";
    stop.disabled = true;
    stop.addEventListener("click", () => { void this.stop(); });
    const status = document.createElement("div");
    status.setAttribute("role", "status");
    status.style.cssText = "font-size:12px;opacity:.8;overflow-wrap:anywhere;flex:0 0 auto;";
    status.textContent = "打开 Flutter 项目后，点击“启动预览”。";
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
    frame.referrerPolicy = "no-referrer";
    frame.setAttribute("sandbox", "allow-scripts allow-same-origin allow-forms allow-pointer-lock allow-modals");
    frame.allow = "clipboard-read; clipboard-write; fullscreen; cross-origin-isolated";
    frame.hidden = true;
    // Keep pointer and wheel gestures inside the preview instead of allowing
    // the surrounding Acode sidebar to interpret them as panel gestures.
    for (const eventName of ["pointerdown", "pointerup", "wheel", "touchstart", "touchmove"]) {
      frame.addEventListener(eventName, event => event.stopPropagation(), { passive: true });
    }
    toolbar.append(start, stop);
    root.append(toolbar, status, outputDetails, frame);
    container.append(root);
    this.startButton = start;
    this.stopButton = stop;
    this.status = status;
    this.outputView = output;
    this.frame = frame;
    const themeObserver = new MutationObserver(() => {
      if (!this.previewUrl || !this.frame?.contentWindow) return;
      try {
        const target = new URL(this.previewUrl);
        const theme = readPreviewTheme();
        this.frame.contentWindow.postMessage({
          method: "editor.themeChanged",
          params: { kind: "themeChanged", theme: {
            isDarkMode: theme.isDarkMode,
            backgroundColor: theme.backgroundColor,
            foregroundColor: theme.foregroundColor,
          } },
        }, target.origin);
      } catch { /* The preview may be navigating or unavailable. */ }
    });
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style"] });
    themeObserver.observe(document.body, { attributes: true, attributeFilter: ["class", "style"] });
    this.themeObserver?.disconnect();
    this.themeObserver = themeObserver;
    if (this.previewUrl) {
      frame.src = themedPreviewUrl(this.previewUrl);
      frame.hidden = false;
      status.textContent = "预览服务已启动：" + this.previewUrl;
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
    this.startupFailed = false;
    this.starting = true;
    if (this.startButton) this.startButton.textContent = "启动中…";
    this.commandSent = false;
    this.shellPrivacyConfigured = false;
    this.flutterDebugWaitLogged = false;
    this.outputBuffer = "";
    this.outputTail = "";
    this.renderOutput();
    this.setBusy(true);
    this.setStatus("正在连接 Termux 并启动 Flutter Widget Preview…");
    const client = new DstermClient(options);
    this.client = client;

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
      const projectDartCommand = project.flutterSdk
        ? project.flutterSdk.replace(/\/$/, "") + "/bin/cache/dart-sdk/bin/dart"
        : undefined;
      const documentUri = "file://" + project.activePath.split("/").map((part, index) =>
        index === 0 ? "" : encodeURIComponent(part)
      ).join("/");
      const dtdUrl = configuredDtdUrl ??
        await ensureSharedWidgetPreviewDtd(client, cwd, projectDartCommand, documentUri);
      if (configuredDtdUrl) await connectExistingDartLspToDtd(configuredDtdUrl, documentUri);
      if (this.disposed || generation !== this.generation) return;
      const flutterCommand = project.flutterSdk
        ? project.flutterSdk.replace(/\/$/, "") + "/bin/flutter"
        : integrationOptions.flutterCommand;
      const startCommand = buildStartCommand({ ...integrationOptions, dtdUrl, flutterCommand });
      this.currentStartCommand = startCommand;
      const status = await client.getStatus();
      if (status.status !== "OK") throw new Error("DSTerm 当前不可用。");
      const pid = await client.createTerminal(120, 40, cwd);
      if (this.disposed || generation !== this.generation) {
        await client.terminateTerminal(pid).catch(() => undefined);
        return;
      }
      this.terminalPid = pid;
      const ticket = await client.createTerminalTicket(pid);
      // stop()/dispose() may have run while the one-time ticket request was
      // pending. Do not create a socket for a PTY whose ownership has already
      // been transferred to cleanupSession().
      if (this.disposed || generation !== this.generation) {
        await client.terminateTerminal(pid).catch(() => undefined);
        return;
      }
      const base = new URL(client.baseUrl);
      base.protocol = "ws:";
      base.pathname = "/terminals/" + pid;
      base.search = "?ticket=" + encodeURIComponent(ticket);
      const socket = new WebSocket(base.toString());
      this.socket = socket;
      socket.binaryType = "arraybuffer";

      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("连接 Termux 预览终端超时。")), 15_000);
        socket.addEventListener("open", () => {
          clearTimeout(timer);
          // Fish may wait for the terminal's primary device-attributes response
          // before emitting its first prompt marker.
          socket.send(new TextEncoder().encode("\x1b[?1;2c"));
          resolve();
        }, { once: true });
        socket.addEventListener("error", () => {
          clearTimeout(timer);
          reject(new Error("无法建立 DSTerm 预览 WebSocket。"));
        }, { once: true });
        socket.addEventListener("close", () => {
          clearTimeout(timer);
          reject(new Error("DSTerm 预览 WebSocket 在连接完成前已关闭。"));
        }, { once: true });
      });

      if (this.disposed || generation !== this.generation) {
        try { socket.close(1000, "stale-preview-start"); } catch { /* already closed */ }
        await client.terminateTerminal(pid).catch(() => undefined);
        return;
      }
      this.attachSocketListeners(socket, generation);
      this.startupTimer = setTimeout(() => {
        if (this.previewStarted) return;
        const phase = this.commandSent
          ? "Flutter 命令已发送，但 Flutter CLI 未报告 widget_preview.started。"
          : "Termux Shell 尚未报告首个 command_exit，Flutter 启动命令可能尚未执行。";
        const terminalOutput = this.outputTail.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "").trim().slice(-4000);
        const details = terminalOutput
          ? "\n最近终端输出：\n" + terminalOutput
          : "\nTermux 没有返回可读取的终端输出。";
        this.fail(new Error("等待 Flutter Widget Preview 启动超过 90 秒。\n" + phase + details), generation);
      }, START_TIMEOUT_MS);
      this.logger.info("widget-preview", "started preview PTY", { cwd, projectPath: project.projectPath, activePath, pid });
    } catch (error) {
      this.fail(error instanceof Error ? error : new Error(String(error)), generation);
    }
  }

  private attachSocketListeners(socket: WebSocket, generation: number): void {
    socket.addEventListener("message", event => this.handleSocketMessage(event, socket, generation));
    socket.addEventListener("close", event => {
      if (this.disposed || generation !== this.generation || this.socket !== socket) return;
      this.logger.warn("widget-preview", "DSTerm preview PTY WebSocket closed", {
        code: event.code, reason: event.reason, wasClean: event.wasClean,
        previewStarted: this.previewStarted, pid: this.terminalPid,
      });
      void this.reconnectTerminalSocket(socket, generation);
    });
  }

  private handleSocketMessage(event: MessageEvent, socket: WebSocket, generation: number): void {
    if (this.disposed || generation !== this.generation || this.socket !== socket) return;
    if (typeof event.data === "string") {
      let control: Record<string, unknown> | undefined;
      try { control = JSON.parse(event.data) as Record<string, unknown>; } catch { /* PTY text */ }
      if (control?.type === "command_exit") {
        if (!this.shellPrivacyConfigured) {
          this.shellPrivacyConfigured = true;
          socket.send(new TextEncoder().encode(PRIVATE_SHELL_SETUP + "\r"));
          return;
        }
        if (!this.commandSent) {
          this.commandSent = true;
          socket.send(new TextEncoder().encode(this.currentStartCommand + "\r"));
          this.currentStartCommand = "";
          this.setStatus("Flutter Widget Preview 正在编译并启动…");
        } else {
          this.fail(new Error(this.outputTail.trim() || "Flutter Widget Preview 进程已退出。"), generation);
        }
        return;
      }
      if (control?.type === "exit") {
        this.fail(new Error("Termux 预览终端已退出。"), generation);
        return;
      }
      this.consumeOutput(event.data, generation);
    } else if (event.data instanceof ArrayBuffer) {
      this.consumeOutput(new TextDecoder().decode(event.data), generation);
    } else if (event.data instanceof Blob) {
      void event.data.text().then(text => this.consumeOutput(text, generation));
    }
  }

  private async reconnectTerminalSocket(closedSocket: WebSocket, generation: number): Promise<void> {
    if (this.reconnectingSocket) return this.reconnectingSocket;
    const task = (async () => {
      const pid = this.terminalPid;
      const client = this.client;
      if (pid === undefined || !client) {
        this.fail(new Error("DSTerm 预览连接已关闭，且没有可恢复的 PTY 会话。"), generation);
        return;
      }
      // DSTerm may be briefly unavailable while Android restarts its service.
      // Keep trying for ~30 seconds before declaring the PTY unrecoverable.
      const delays = [500, 1000, 2000, 3000, 5000, 5000, 5000, 5000];
      let lastError: Error = new Error("DSTerm terminal WebSocket closed.");
      for (let attempt = 0; attempt < delays.length; attempt++) {
        if (this.disposed || generation !== this.generation || this.socket !== closedSocket) return;
        this.setStatus("DSTerm 预览连接中断，正在恢复终端连接（" + (attempt + 1) + "/" + delays.length + "）…");
        await new Promise(resolve => setTimeout(resolve, delays[attempt]));
        if (this.disposed || generation !== this.generation || this.socket !== closedSocket) return;
        let candidate: WebSocket | undefined;
        try {
          const ticket = await client.createTerminalTicket(pid);
          const endpoint = new URL(client.baseUrl);
          endpoint.protocol = "ws:";
          endpoint.pathname = "/terminals/" + pid;
          endpoint.search = "?ticket=" + encodeURIComponent(ticket);
          candidate = new WebSocket(endpoint.toString());
          candidate.binaryType = "arraybuffer";
          await new Promise<void>((resolve, reject) => {
            let settled = false;
            const timer = setTimeout(() => finish(new Error("重连 DSTerm 预览 WebSocket 超时。")), 8000);
            const finish = (error?: Error) => {
              if (settled) return;
              settled = true;
              clearTimeout(timer);
              candidate?.removeEventListener("open", onOpen);
              candidate?.removeEventListener("error", onError);
              candidate?.removeEventListener("close", onClose);
              if (error) reject(error);
              else resolve();
            };
            const onOpen = () => finish();
            const onError = () => finish(new Error("DSTerm 预览 WebSocket 重连失败。"));
            const onClose = () => finish(new Error("DSTerm PTY 在 WebSocket 重连期间已关闭。"));
            candidate!.addEventListener("open", onOpen, { once: true });
            candidate!.addEventListener("error", onError, { once: true });
            candidate!.addEventListener("close", onClose, { once: true });
          });
          if (this.disposed || generation !== this.generation || this.socket !== closedSocket) {
            candidate.close(1000, "stale-preview-reconnect");
            return;
          }
          this.socket = candidate;
          this.attachSocketListeners(candidate, generation);
          this.logger.warn("widget-preview", "reconnected to existing DSTerm preview PTY", {
            pid, attempt: attempt + 1, previewStarted: this.previewStarted,
          });
          this.setStatus(this.previewStarted
            ? "预览服务仍在运行，DSTerm 终端连接已恢复。"
            : "DSTerm 终端连接已恢复，Flutter Widget Preview 继续启动…");
          return;
        } catch (error) {
          lastError = error instanceof Error ? error : new Error(String(error));
          try { candidate?.close(1000, "preview-reconnect-failed"); } catch { /* already closed */ }
          this.logger.warn("widget-preview", "DSTerm preview PTY reconnect attempt failed", {
            pid, attempt: attempt + 1, error: lastError.message,
          });
        }
      }
      if (!this.disposed && generation === this.generation && this.socket === closedSocket) {
        const terminalOutput = this.outputTail.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "").trim().slice(-4000);
        const details = terminalOutput ? "\n最近 Flutter/Termux 输出：\n" + terminalOutput : "";
        if (this.previewStarted && this.previewUrl) {
          // The preview web server may outlive its terminal control socket.
          // Do not blank a working iframe or kill the preview merely because
          // DSTerm's PTY session can no longer be reattached.
          this.logger.error("widget-preview", "DSTerm PTY connection was lost after preview became ready; keeping the preview iframe alive", {
            pid, previewUrl: this.previewUrl, error: lastError.message, terminalOutput,
          });
          this.setStatus("预览服务已启动，但 DSTerm 终端连接无法恢复；当前预览保持显示。停止后可重新启动。");
        } else {
          this.fail(new Error("Termux 预览连接意外关闭，无法恢复现有 PTY 会话：" + lastError.message + details), generation);
        }
      }
    })();
    this.reconnectingSocket = task;
    try { await task; }
    finally { if (this.reconnectingSocket === task) this.reconnectingSocket = null; }
  }

  private consumeOutput(chunk: string, generation: number): void {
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
        previewInitializingSeen: this.previewProcessPid !== undefined,
      });
    }
    this.outputTail = (this.outputTail + chunk).slice(-16_000);
    this.scheduleOutputRender();
    this.outputBuffer += chunk;
    if (this.outputBuffer.length > 128 * 1024) this.outputBuffer = this.outputBuffer.slice(-64 * 1024);
    const lines = this.outputBuffer.split(/\r\n|\n|\r/);
    this.outputBuffer = lines.pop() ?? "";
    for (const line of lines) {
      // PTY output may include terminal styling/control sequences around
      // Flutter's otherwise plain JSON machine-protocol lines.
      const candidate = line
        .replace(/\x1b\]8;;[^\x07]*(?:\x07|\x1b\\)/g, "")
        .replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, "")
        .replace(/\x1b\[[0-?]*[\x20-\x2f]*[@-~]/g, "")
        .replace(/\x1b[@-_]/g, "")
        .trim();
      if (!candidate.startsWith("[{") || !candidate.endsWith("}]")) continue;
      try {
        const notifications = JSON.parse(candidate) as PreviewNotification[];
        if (!Array.isArray(notifications)) continue;
        for (const notification of notifications) {
          if (notification?.event === "widget_preview.initializing") {
            const pid = notification.params?.pid;
            if (typeof pid === "number" && Number.isSafeInteger(pid) && pid > 1 && pid <= 0x7fffffff) {
              this.previewProcessPid = pid;
              this.logger.info("widget-preview", "Flutter announced preview child process", { pid });
            }
          } else if (notification?.event === "widget_preview.started") {
            const url = validatePreviewUrl(notification.params?.url);
            this.showPreview(url, generation);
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
    if (this.startupTimer) clearTimeout(this.startupTimer);
    this.startupTimer = undefined;
    this.previewStarted = true;
    if (this.startButton) this.startButton.textContent = "重新启动";
    this.previewUrl = url;
    this.starting = false;
    if (this.frame) {
      this.frame.src = themedPreviewUrl(url);
      this.frame.hidden = false;
    }
    this.setBusy(true);
    this.setStatus("预览服务已启动：" + url);
    this.logger.info("widget-preview", "Flutter Widget Preview is ready", { url });
  }

  private fail(error: Error, generation: number): void {
    if (this.disposed || generation !== this.generation) return;
    this.cancelOutputRender();
    if (this.startupTimer) clearTimeout(this.startupTimer);
    this.startupTimer = undefined;
    this.generation++;
    this.starting = false;
    this.startupFailed = true;
    if (this.startButton) this.startButton.textContent = "重试启动";
    this.previewStarted = false;
    this.previewUrl = null;
    if (this.frame) { this.frame.src = "about:blank"; this.frame.hidden = true; }
    this.setBusy(false);
    this.setStatus("预览启动失败：" + error.message);
    this.logger.error("widget-preview", "Flutter Widget Preview startup failed", error);
    void this.cleanupSession();
  }

  async stop(): Promise<void> {
    this.cancelOutputRender();
    ++this.generation;
    this.starting = false;
    if (this.startButton) this.startButton.textContent = "启动预览";
    this.previewStarted = false;
    this.previewUrl = null;
    if (this.startupTimer) clearTimeout(this.startupTimer);
    this.startupTimer = undefined;
    if (this.frame) {
      this.frame.src = "about:blank";
      this.frame.hidden = true;
    }
    this.setBusy(false);
    this.setStatus("预览已停止。");
    await this.cleanupSession();
  }

  private async cleanupSession(): Promise<void> {
    const socket = this.socket;
    this.socket = undefined;
    const childPid = this.previewProcessPid;
    this.previewProcessPid = undefined;
    const terminalPid = this.terminalPid;
    this.terminalPid = undefined;
    const client = this.client;
    this.client = undefined;

    // Interrupt the foreground Flutter command before disconnecting the PTY.
    // Dart-Code also tracks the child PID announced by widget_preview.initializing;
    // terminate that exact process after verifying its command line.
    if (socket?.readyState === WebSocket.OPEN) {
      try {
        socket.send(new Uint8Array([3]));
        await new Promise(resolve => setTimeout(resolve, 180));
      } catch { /* the PTY may already have exited */ }
    }
    if (childPid !== undefined && client) {
      try { await client.terminateWidgetPreviewProcess(childPid); }
      catch (error) { this.logger.warn("widget-preview", "could not terminate preview child process", error); }
    }
    try { socket?.close(1000, "widget-preview-stop"); } catch { /* already closed */ }
    if (terminalPid !== undefined && client) {
      try { await client.terminateTerminal(terminalPid); }
      catch (error) { this.logger.warn("widget-preview", "could not terminate preview PTY", error); }
    }
  }

  dispose(): void {
    this.cancelOutputRender();
    this.disposed = true;
    this.themeObserver?.disconnect();
    this.themeObserver = undefined;
    void this.stop();
    void disposeSharedWidgetPreviewDtd();
    try { this.apps.remove(SIDEBAR_ID); } catch { /* unloading */ }
  }
}

export function registerFlutterWidgetPreview(apps: SidebarAppsApi, logger: Logger, integrationOptions?: IntegrationOptionsProvider): FlutterWidgetPreview {
  return new FlutterWidgetPreview(apps, logger, integrationOptions);
}
