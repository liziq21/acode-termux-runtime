import { DstermClient, getDstermRuntimeOptions } from "./dstermClient";

type TerminalLogger = {
  info(scope: string, ...values: unknown[]): void;
  warn(scope: string, ...values: unknown[]): void;
  error(scope: string, ...values: unknown[]): void;
};

type XtermLike = {
  cols: number;
  rows: number;
  onData(callback: (data: string) => void): { dispose(): void };
  onResize(callback: (size: { cols: number; rows: number }) => void): { dispose(): void };
  write(data: string | Uint8Array): void;
  focus?(): void;
};

type AcodeTerminalInstance = {
  id: string;
  container?: HTMLElement;
  component: { terminal?: XtermLike; destroy?: () => void };
};

type TerminalTheme = {
  background: string; foreground: string; cursor: string; cursorAccent: string; selection: string;
  black: string; red: string; green: string; yellow: string; blue: string; magenta: string; cyan: string; white: string;
  brightBlack: string; brightRed: string; brightGreen: string; brightYellow: string; brightBlue: string; brightMagenta: string; brightCyan: string; brightWhite: string;
};
type AcodeTerminalApi = {
  createLocal(options: Record<string, unknown>): Promise<AcodeTerminalInstance>;
  close(id: string): void;
  themes?: {
    register(name: string, theme: TerminalTheme, pluginId: string): void;
    getNames?(): string[];
  };
};
export type DstermTerminalSettings = {
  theme: "termux" | "acode";
  fontSize: number;
  fontFamily: string;
  cursorStyle: "block" | "underline" | "bar";
  cursorBlink: boolean;
  scrollback: number;
};

const TERMUX_THEME_NAME = "liziq-termux-runtime-black";
const TERMUX_BLACK_THEME: TerminalTheme = {
  background: "#000000",
  foreground: "#ffffff",
  cursor: "#ffffff",
  cursorAccent: "#000000",
  selection: "#ffffff40",
  black: "#000000",
  red: "#cc0000",
  green: "#4e9a06",
  yellow: "#c4a000",
  blue: "#3465a4",
  magenta: "#75507b",
  cyan: "#06989a",
  white: "#d3d7cf",
  brightBlack: "#555753",
  brightRed: "#ef2929",
  brightGreen: "#8ae234",
  brightYellow: "#fce94f",
  brightBlue: "#729fcf",
  brightMagenta: "#ad7fa8",
  brightCyan: "#34e2e2",
  brightWhite: "#eeeeec",
};

const DEFAULT_TERMINAL_SETTINGS: DstermTerminalSettings = {
  theme: "termux",
  fontSize: 14,
  fontFamily: "",
  cursorStyle: "block",
  cursorBlink: true,
  scrollback: 5000,
};

function registerTermuxTheme(api: AcodeTerminalApi): void {
  const themes = api.themes;
  if (!themes || typeof themes.register !== "function") return;
  try {
    const names = themes.getNames?.() ?? [];
    if (!names.includes(TERMUX_THEME_NAME)) {
      themes.register(TERMUX_THEME_NAME, TERMUX_BLACK_THEME, "liziq.termux-runtime");
    }
  } catch (error) {
    console.warn("[Termux Runtime] Could not register the Termux terminal theme", error);
  }
}

type ActiveBridge = { stop: () => Promise<void> };
const activeBridges = new Set<ActiveBridge>();

function toWebSocketUrl(baseUrl: string, pid: number, ticket: string): string {
  const url = new URL(baseUrl);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.pathname = "/terminals/" + pid;
  url.search = "?ticket=" + encodeURIComponent(ticket);
  return url.toString();
}

/**
 * Opens Acode's local xterm UI and bridges it to a DSTerm PTY. The component's
 * embedded xterm instance is currently an implementation detail in Acode, so
 * fail closed if that runtime shape changes rather than connecting Alpine.
 */
export async function openDstermTerminal(
  logger: TerminalLogger,
  cwd?: string,
  settings: DstermTerminalSettings = DEFAULT_TERMINAL_SETTINGS,
): Promise<void> {
  const options = getDstermRuntimeOptions();
  if (!options) throw new Error("DSTerm 尚未配置。请先在插件设置中配置 DSTerm 地址和认证方式。");
  const client = new DstermClient(options);
  const terminalApi = acode.require("terminal") as unknown as AcodeTerminalApi;
  if (!terminalApi || typeof terminalApi.createLocal !== "function" || typeof terminalApi.close !== "function") {
    throw new Error("当前 Acode 版本没有提供 createLocal Terminal API。");
  }

  registerTermuxTheme(terminalApi);
  const terminalOptions: Record<string, unknown> = {
    name: "Termux",
    rows: 24,
    cols: 80,
    cursorStyle: settings.cursorStyle,
    cursorBlink: settings.cursorBlink,
    scrollback: settings.scrollback,
    ...(settings.theme === "termux" ? { theme: TERMUX_THEME_NAME } : {}),
    ...(settings.fontSize >= 8 && settings.fontSize <= 32 ? { fontSize: settings.fontSize } : {}),
    ...(settings.fontFamily.trim() ? { fontFamily: settings.fontFamily.trim() } : {}),
  };
  const ui = await terminalApi.createLocal(terminalOptions);
  const xterm = ui.component?.terminal;
  if (!xterm || typeof xterm.onData !== "function" || typeof xterm.onResize !== "function" || typeof xterm.write !== "function") {
    terminalApi.close(ui.id);
    throw new Error("Acode TerminalComponent 未公开可用的 xterm 实例；为避免连接错误的 Alpine 后端，已停止创建会话。");
  }

  let pid: number | null = null;
  let socket: WebSocket | null = null;
  let disposed = false;
  let processExited = false;
  let resizeTimer: ReturnType<typeof setTimeout> | null = null;
  let observer: MutationObserver | null = null;
  const pendingInput: string[] = [];
  let pendingBytes = 0;
  const dataSubscription = xterm.onData(data => {
    if (disposed || processExited) return;
    if (socket?.readyState === WebSocket.OPEN) {
      socket.send(new TextEncoder().encode(data));
    } else if (!socket || socket.readyState === WebSocket.CONNECTING) {
      const bytes = new TextEncoder().encode(data).byteLength;
      if (pendingBytes + bytes <= 64 * 1024) { pendingInput.push(data); pendingBytes += bytes; }
    }
  });
  const resizeSubscription = xterm.onResize(size => {
    if (disposed || pid === null) return;
    if (resizeTimer) clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      resizeTimer = null;
      void client.resizeTerminal(pid!, size.cols, size.rows).catch(error => {
        if (!disposed) logger.warn("terminal", "PTY resize failed", error);
      });
    }, 120);
  });

  const bridge: ActiveBridge = {
    stop: async () => {
      if (disposed) return;
      disposed = true;
      if (resizeTimer) clearTimeout(resizeTimer);
      observer?.disconnect();
      dataSubscription.dispose();
      resizeSubscription.dispose();
      try { socket?.close(1000, "plugin-unloaded"); } catch { /* already closed */ }
      if (pid !== null && !processExited) {
        try { await client.terminateTerminal(pid); }
        catch (error) { logger.warn("terminal", "PTY termination during cleanup failed", error); }
      }
    },
  };
  activeBridges.add(bridge);

  try {
    const status = await client.getStatus();
    const initialCwd = cwd && cwd.startsWith("/") ? cwd : status.home;
    pid = await client.createTerminal(xterm.cols || 80, xterm.rows || 24, initialCwd);
    const ticket = await client.createTerminalTicket(pid);
    socket = new WebSocket(toWebSocketUrl(client.baseUrl, pid, ticket));
    socket.binaryType = "arraybuffer";
    socket.addEventListener("open", () => {
      if (disposed || !socket) return;
      for (const data of pendingInput.splice(0)) socket.send(new TextEncoder().encode(data));
      pendingBytes = 0;
      xterm.focus?.();
      logger.info("terminal", "connected to Termux PTY", { pid });
    }, { once: true });
    socket.addEventListener("message", event => {
      if (disposed) return;
      if (event.data instanceof ArrayBuffer) {
        xterm.write(new Uint8Array(event.data));
        return;
      }
      if (typeof event.data === "string") {
        try {
          const message = JSON.parse(event.data) as Record<string, unknown>;
          if (message.type === "exit") {
            processExited = true;
            const data = message.data as Record<string, unknown> | undefined;
            const code = data?.exit_code;
            xterm.write("\r\n\r\n[Termux process exited" + (typeof code === "number" ? " · code " + code : "") + "]\r\n");
            socket?.close(1000, "process-exited");
          } else if (message.type === "command_exit") {
            // Shell integration control event; the PTY stream already contains the prompt.
          }
        } catch {
          xterm.write(event.data);
        }
      } else if (event.data instanceof Blob) {
        void event.data.arrayBuffer().then(buffer => { if (!disposed) xterm.write(new Uint8Array(buffer)); });
      }
    });
    socket.addEventListener("error", () => {
      if (!disposed) logger.warn("terminal", "Termux WebSocket transport reported an error");
    });
    socket.addEventListener("close", event => {
      if (!disposed && !processExited) {
        xterm.write("\r\n\r\n[Termux connection closed · " + event.code + "]\r\n");
      }
    });

    if (ui.container && typeof MutationObserver !== "undefined") {
      observer = new MutationObserver(() => {
        if (!ui.container?.isConnected) {
          void bridge.stop().finally(() => activeBridges.delete(bridge));
        }
      });
      observer.observe(document.documentElement, { childList: true, subtree: true });
    }
    logger.info("terminal", "created Termux PTY", { pid, cwd: initialCwd ?? "(DSTerm default)" });
  } catch (error) {
    await bridge.stop();
    activeBridges.delete(bridge);
    terminalApi.close(ui.id);
    throw error;
  }
}

export async function stopAllDstermTerminals(): Promise<void> {
  const bridges = Array.from(activeBridges);
  activeBridges.clear();
  await Promise.all(bridges.map(bridge => bridge.stop()));
}
