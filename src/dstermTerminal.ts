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

type AcodeTerminalFile = {
  _skipTerminalCloseConfirm?: boolean;
  remove?: (force?: boolean, options?: { ignorePinned?: boolean }) => Promise<boolean> | boolean;
};
type AcodeTerminalInstance = {
  id: string;
  container?: HTMLElement;
  file?: AcodeTerminalFile;
  component: { terminal?: XtermLike; destroy?: () => void };
};

type TerminalTheme = {
  background: string; foreground: string; cursor: string; cursorAccent: string; selection: string;
  black: string; red: string; green: string; yellow: string; blue: string; magenta: string; cyan: string; white: string;
  brightBlack: string; brightRed: string; brightGreen: string; brightYellow: string; brightBlue: string; brightMagenta: string; brightCyan: string; brightWhite: string;
};
type AcodeTerminalApi = {
  createLocal(options: Record<string, unknown>): Promise<AcodeTerminalInstance>;
  clear?(id: string): void;
  close(id: string): void | Promise<void>;
  get?(id: string): AcodeTerminalInstance | null;
  themes?: {
    register(name: string, theme: TerminalTheme, pluginId: string): void;
    unregister?(name: string, pluginId: string): void;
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

const TERMUX_FALLBACK_PALETTE = [
  "#000000", "#cc0000", "#4e9a06", "#c4a000",
  "#3465a4", "#75507b", "#06989a", "#d3d7cf",
  "#555753", "#ef2929", "#8ae234", "#fce94f",
  "#729fcf", "#ad7fa8", "#34e2e2", "#eeeeec",
] as const;
let terminalThemeSequence = 0;

function parseTermuxColorsProperties(source: string): TerminalTheme {
  const values = new Map<string, string>();
  for (const rawLine of source.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || line.startsWith("!")) continue;
    const match = /^([a-zA-Z][a-zA-Z0-9]*)\s*=\s*(#[0-9a-fA-F]{6})\s*$/.exec(line);
    if (match) values.set(match[1].toLowerCase(), match[2].toLowerCase());
  }
  const color = (key: string, fallback: string): string => values.get(key) ?? fallback;
  const palette = Array.from({ length: 16 }, (_, index) =>
    color("color" + index, TERMUX_FALLBACK_PALETTE[index]));
  const background = color("background", "#000000");
  const foreground = color("foreground", "#ffffff");
  const cursor = color("cursor", foreground);
  return {
    background, foreground, cursor, cursorAccent: background, selection: foreground + "40",
    black: palette[0], red: palette[1], green: palette[2], yellow: palette[3],
    blue: palette[4], magenta: palette[5], cyan: palette[6], white: palette[7],
    brightBlack: palette[8], brightRed: palette[9], brightGreen: palette[10],
    brightYellow: palette[11], brightBlue: palette[12], brightMagenta: palette[13],
    brightCyan: palette[14], brightWhite: palette[15],
  };
}

function registerTermuxTheme(api: AcodeTerminalApi, theme: TerminalTheme): string {
  if (!api.themes || typeof api.themes.register !== "function") {
    throw new Error("当前 Acode 版本不支持注册终端配色主题。");
  }
  const name = "liziq-termux-runtime-" + Date.now().toString(36) + "-" + (++terminalThemeSequence);
  api.themes.register(name, theme, "liziq.termux-runtime");
  return name;
}

const DEFAULT_TERMINAL_SETTINGS: DstermTerminalSettings = {
  theme: "termux",
  fontSize: 14,
  fontFamily: "",
  cursorStyle: "block",
  cursorBlink: true,
  scrollback: 5000,
};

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
  initialCommand?: string,
  beforeCreateUi?: () => (() => void) | void,
): Promise<void> {
  // Validate before allocating an Acode terminal or registering a theme. An
  // invalid command must not leave UI resources behind.
  let initialCommandPending = typeof initialCommand === "string" && initialCommand.length > 0;
  if (initialCommandPending) {
    const initialBytes = new TextEncoder().encode(initialCommand + "\r").byteLength;
    if (initialBytes > 64 * 1024) throw new Error("Initial terminal command exceeds the input limit.");
  }

  const options = getDstermRuntimeOptions();
  if (!options) throw new Error("DSTerm 尚未配置。请先在插件设置中配置 DSTerm 地址和认证方式。");
  const client = new DstermClient(options);
  const terminalApi = acode.require("terminal") as unknown as AcodeTerminalApi;
  if (!terminalApi || typeof terminalApi.createLocal !== "function" || typeof terminalApi.close !== "function") {
    throw new Error("当前 Acode 版本没有提供 createLocal Terminal API。");
  }

  // Validate DSTerm before Acode creates a visible terminal tab.
  const status = await client.getStatus();
  let registeredThemeName: string | null = null;
  if (settings.theme === "termux") {
    let termuxTheme = parseTermuxColorsProperties("");
    try {
      const colorFile = await client.readRuntimeFile(status.home + "/.termux/colors.properties", 16384);
      termuxTheme = parseTermuxColorsProperties(new TextDecoder().decode(colorFile));
      logger.info("terminal", "loaded Termux colors.properties");
    } catch (error) {
      logger.warn("terminal", "could not read ~/.termux/colors.properties; using the Termux-compatible fallback palette", error);
    }
    registeredThemeName = registerTermuxTheme(terminalApi, termuxTheme);
  }
  const initialCwd = cwd && cwd.startsWith("/") ? cwd : status.home;
  let pid: number | null = null;
  let ticket: string;
  try {
    pid = await client.createTerminal(80, 24, initialCwd);
    ticket = await client.createTerminalTicket(pid);
  } catch (error) {
    if (pid !== null) await client.terminateTerminal(pid).catch(() => undefined);
    if (registeredThemeName) terminalApi.themes?.unregister?.(registeredThemeName, "liziq.termux-runtime");
    throw error;
  }
  if (pid === null) throw new Error("DSTerm did not return a terminal process ID.");
  const terminalPid = pid;

  const terminalOptions: Record<string, unknown> = {
    name: "Termux",
    rows: 24,
    cols: 80,
    cursorStyle: settings.cursorStyle,
    cursorBlink: settings.cursorBlink,
    scrollback: settings.scrollback,
    ...(registeredThemeName ? { theme: registeredThemeName } : {}),
    ...(settings.fontSize >= 8 && settings.fontSize <= 32 ? { fontSize: settings.fontSize } : {}),
    ...(settings.fontFamily.trim() ? { fontFamily: settings.fontFamily.trim() } : {}),
  };
  let ui: AcodeTerminalInstance;
  let restoreSidebar: (() => void) | void = undefined;
  try {
    restoreSidebar = beforeCreateUi?.();
    ui = await terminalApi.createLocal(terminalOptions);
  } catch (error) {
    if (typeof restoreSidebar === "function") restoreSidebar();
    if (registeredThemeName) terminalApi.themes?.unregister?.(registeredThemeName, "liziq.termux-runtime");
    await client.terminateTerminal(terminalPid).catch(cleanupError => {
      logger.warn("terminal", "could not clean up PTY after Acode terminal creation failed", cleanupError);
    });
    throw error;
  }
  // Acode's createLocal() writes a local-only banner before returning. Clear
  // the actual xterm instance owned by this terminal (rather than relying on
  // terminalApi.clear(id), whose manager lookup can race tab registration).
  const removeTerminalTab = async (): Promise<void> => {
    // terminal.close(id) only disposes the TerminalComponent; Acode's
    // TerminalManager.closeTerminal(id) defaults removeTab=false, leaving a
    // grey, dead EditorFile tab. Remove the EditorFile itself instead. Its
    // close event invokes Acode's normal terminal cleanup and map removal.
    const terminalFile = ui.file ?? terminalApi.get?.(ui.id)?.file;
    if (terminalFile && typeof terminalFile.remove === "function") {
      terminalFile._skipTerminalCloseConfirm = true;
      const removed = await terminalFile.remove(true, { ignorePinned: true });
      if (removed === false) throw new Error("Acode refused to remove the completed terminal tab.");
      return;
    }
    throw new Error("Acode did not expose the EditorFile.remove() API for the terminal tab.");
  };
  const releaseUnattachedTerminal = async (): Promise<void> => {
    try {
      await removeTerminalTab();
    } catch (error) {
      logger.warn("terminal", "could not remove unattached Acode terminal tab", error);
      try { await terminalApi.close(ui.id); } catch { /* already disposed */ }
    }
    if (registeredThemeName) {
      terminalApi.themes?.unregister?.(registeredThemeName, "liziq.termux-runtime");
      registeredThemeName = null;
    }
  };
  const xterm = ui.component?.terminal;
  if (!xterm || typeof xterm.onData !== "function" || typeof xterm.onResize !== "function" || typeof xterm.write !== "function") {
    await releaseUnattachedTerminal();
    if (typeof restoreSidebar === "function") restoreSidebar();
    void client.terminateTerminal(terminalPid).catch(() => undefined);
    throw new Error("Acode TerminalComponent 未公开可用的 xterm 实例；为避免连接错误的 Alpine 后端，已停止创建会话。");
  }

  // Clear both the visible viewport and scrollback after Acode's local-mode
  // initialization has completed. The escape sequence is queued on the same
  // xterm instance before any DSTerm PTY output is attached.
  try {
    (xterm as any).clear?.();
    xterm.write("\x1b[H\x1b[2J\x1b[3J");
  } catch (error) {
    await releaseUnattachedTerminal();
    throw error;
  }

  let socket: WebSocket | null = null;
  let disposed = false;
  let processExited = false;
  let resizeTimer: ReturnType<typeof setTimeout> | null = null;
  let observer: MutationObserver | null = null;
  // Do not inject a command as soon as the WebSocket opens: the shell may
  // still be printing its login/welcome output. DSTerm emits command_exit when
  // its shell-integration script reaches the first ready prompt.
  const pendingInput: string[] = [];
  let pendingBytes = 0;
  const flushPendingInput = (): void => {
    if (socket?.readyState !== WebSocket.OPEN) return;
    for (const data of pendingInput.splice(0)) socket.send(new TextEncoder().encode(data));
    pendingBytes = 0;
  };
  const dataSubscription = xterm.onData(data => {
    if (disposed || processExited) return;
    // xterm emits terminal-generated replies through onData. Let fish's DA1
    // response pass while auto-run waits for the shell prompt; otherwise fish
    // waits 10 seconds and the prompt event needed to submit the command stalls.
    const isPrimaryDeviceAttributesReply = data === "\x1b[?1;2c";
    if (socket?.readyState === WebSocket.OPEN &&
        (!initialCommandPending || isPrimaryDeviceAttributesReply)) {
      socket.send(new TextEncoder().encode(data));
    } else if (!socket || socket.readyState === WebSocket.CONNECTING ||
               (socket.readyState === WebSocket.OPEN && initialCommandPending)) {
      const bytes = new TextEncoder().encode(data).byteLength;
      if (pendingBytes + bytes <= 64 * 1024) { pendingInput.push(data); pendingBytes += bytes; }
    }
  });
  const resizeSubscription = xterm.onResize(size => {
    if (disposed) return;
    if (resizeTimer) clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      resizeTimer = null;
      void client.resizeTerminal(terminalPid, size.cols, size.rows).catch(error => {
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
      if (registeredThemeName) terminalApi.themes?.unregister?.(registeredThemeName, "liziq.termux-runtime");
      dataSubscription.dispose();
      resizeSubscription.dispose();
      try { socket?.close(1000, "plugin-unloaded"); } catch { /* already closed */ }
      if (pid !== null && !processExited) {
        try { await client.terminateTerminal(terminalPid); }
        catch (error) { logger.warn("terminal", "PTY termination during cleanup failed", error); }
      }
    },
  };
  activeBridges.add(bridge);

  try {
    socket = new WebSocket(toWebSocketUrl(client.baseUrl, terminalPid, ticket));
    socket.binaryType = "arraybuffer";
    socket.addEventListener("open", () => {
      if (disposed || !socket) return;
      if (!initialCommandPending) flushPendingInput();
      xterm.focus?.();
      logger.info("terminal", "connected to Termux PTY", { pid: terminalPid });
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
            // A completed PTY is no longer a usable terminal session. Close
            // its Acode tab as well; the tab-removal observer below performs
            // the same idempotent bridge cleanup used for a user-closed tab.
            void removeTerminalTab().catch(error => {
              logger.error("terminal", "could not remove Acode terminal tab after PTY exit", error);
            });
            socket?.close(1000, "process-exited");
          } else if (message.type === "command_exit") {
            // DSTerm strips the shell's OSC 633 prompt marker and reports it as
            // command_exit. The first marker means login scripts and welcome
            // output are complete, so it is now safe to submit our one-shot
            // initial command without echoing it into the startup banner.
            if (initialCommandPending && initialCommand) {
              initialCommandPending = false;
              socket?.send(new TextEncoder().encode(initialCommand + "\r"));
              logger.info("terminal", "submitted initial command after shell prompt became ready");
              flushPendingInput();
            }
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
      // Observe only the ancestor nodes' direct child lists. Watching the
      // entire document subtree makes every editor/plugin DOM update wake
      // every open terminal bridge, even when its own tab is untouched.
      for (let ancestor = ui.container.parentElement; ancestor; ancestor = ancestor.parentElement) {
        observer.observe(ancestor, { childList: true });
      }
      if (!ui.container.isConnected) {
        void bridge.stop().finally(() => activeBridges.delete(bridge));
      }
    }
    logger.info("terminal", "created Termux PTY", { pid: terminalPid, cwd: initialCwd ?? "(DSTerm default)" });
  } catch (error) {
    await bridge.stop();
    activeBridges.delete(bridge);
    await removeTerminalTab().catch(removeError => {
      logger.warn("terminal", "could not remove Acode terminal tab after bridge setup failed", removeError);
      return terminalApi.close(ui.id);
    });
    if (typeof restoreSidebar === "function") restoreSidebar();
    throw error;
  }
}

export async function stopAllDstermTerminals(): Promise<void> {
  const bridges = Array.from(activeBridges);
  activeBridges.clear();
  await Promise.all(bridges.map(bridge => bridge.stop()));
}
