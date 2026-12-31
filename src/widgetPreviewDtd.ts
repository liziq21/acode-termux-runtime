import type { DstermClient } from "./dstermClient";

type DtdSession = {
  client: DstermClient;
  pid: number;
  socket: WebSocket;
  uri: string;
};

const DART_SERVER_ID = "dart-termux";
const DTD_START_TIMEOUT_MS = 20_000;
let session: DtdSession | null = null;
let starting: Promise<DtdSession> | null = null;
const connectedClients = new WeakMap<object, string>();

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function validateDtdUri(raw: unknown): string {
  if (typeof raw !== "string") throw new Error("Dart Tooling Daemon 没有返回 WebSocket URI。");
  let uri: URL;
  try { uri = new URL(raw); } catch { throw new Error("Dart Tooling Daemon 返回了无效 URI。"); }
  if (!["ws:", "wss:"].includes(uri.protocol) ||
      !["127.0.0.1", "localhost", "[::1]"].includes(uri.hostname) ||
      uri.username || uri.password || uri.hash) {
    throw new Error("Dart Tooling Daemon URI 不是受支持的本机 WebSocket 地址。");
  }
  // Keep the complete path and query: Dart DTD's authCode is part of the
  // connection URI and must be passed unchanged to both LSP and Flutter CLI.
  return uri.toString();
}

async function startDtd(client: DstermClient, cwd: string): Promise<DtdSession> {
  const pid = await client.createTerminal(100, 30, cwd);
  let socket: WebSocket | undefined;
  try {
    const ticket = await client.createTerminalTicket(pid);
    const endpoint = new URL(client.baseUrl);
    endpoint.protocol = "ws:";
    endpoint.pathname = "/terminals/" + pid;
    endpoint.search = "?ticket=" + encodeURIComponent(ticket);
    socket = new WebSocket(endpoint.toString());
    socket.binaryType = "arraybuffer";

    const uri = await new Promise<string>((resolve, reject) => {
      let commandSent = false;
      let buffer = "";
      let settled = false;
      const timer = setTimeout(() => finish(new Error("等待 Dart Tooling Daemon 启动超过 20 秒。")), DTD_START_TIMEOUT_MS);
      const finish = (error?: Error, value?: string) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket?.removeEventListener("message", onMessage);
        socket?.removeEventListener("error", onError);
        socket?.removeEventListener("close", onClose);
        if (error) reject(error);
        else resolve(value!);
      };
      const onError = () => finish(new Error("无法建立 Dart Tooling Daemon PTY WebSocket。"));
      const onClose = () => finish(new Error("Dart Tooling Daemon PTY 在启动期间意外关闭。"));
      const onMessage = (event: MessageEvent) => {
        if (typeof event.data === "string") {
          let control: Record<string, unknown> | undefined;
          try { control = JSON.parse(event.data) as Record<string, unknown>; } catch { /* terminal text */ }
          if (control?.type === "command_exit" && !commandSent) {
            commandSent = true;
            socket!.send(new TextEncoder().encode("dart tooling-daemon --machine\r"));
            return;
          }
          if (control?.type === "exit") {
            finish(new Error("Termux DTD 终端已退出。"));
            return;
          }
          buffer += event.data;
        } else if (event.data instanceof ArrayBuffer) {
          buffer += new TextDecoder().decode(event.data);
        } else if (event.data instanceof Blob) {
          void event.data.text().then(text => {
            buffer += text;
            if (buffer.length > 32_768) buffer = buffer.slice(-16_384);
            const match = buffer.match(/\\{[^\\r\\n]*"tooling_daemon_details"[^\\r\\n]*\\}/);
            if (match) {
              try {
                const payload = JSON.parse(match[0]) as { tooling_daemon_details?: { uri?: unknown } };
                finish(undefined, validateDtdUri(payload.tooling_daemon_details?.uri));
              } catch (error) {
                finish(error instanceof Error ? error : new Error(String(error)));
              }
            }
          });
        }
        if (buffer.length > 32_768) buffer = buffer.slice(-16_384);
        const match = buffer.match(/\{[^\r\n]*"tooling_daemon_details"[^\r\n]*\}/);
        if (match) {
          try {
            const payload = JSON.parse(match[0]) as { tooling_daemon_details?: { uri?: unknown } };
            finish(undefined, validateDtdUri(payload.tooling_daemon_details?.uri));
          } catch (error) {
            finish(error instanceof Error ? error : new Error(String(error)));
          }
        }
      };
      socket!.addEventListener("message", onMessage);
      socket!.addEventListener("error", onError);
      socket!.addEventListener("close", onClose);
      socket!.addEventListener("open", () => {
        socket!.send(new TextEncoder().encode("\x1b[?1;2c"));
      }, { once: true });
    });

    return { client, pid, socket, uri };
  } catch (error) {
    try { socket?.close(1000, "dtd-start-failed"); } catch { /* already closed */ }
    await client.terminateTerminal(pid).catch(() => undefined);
    throw error;
  }
}

async function connectLspToDtd(uri: string): Promise<void> {
  const lsp = (globalThis as any).acode?.require?.("lsp");
  const deadline = Date.now() + 25_000;
  let lastError: unknown;
  while (Date.now() < deadline) {
    const states = lsp?.clientManager?.getActiveClients?.() ?? [];
    const state = states.find((candidate: any) =>
      candidate?.server?.id === DART_SERVER_ID &&
      candidate?.client?.connected === true &&
      typeof candidate?.client?.sendRequest === "function"
    );
    const client = state?.client as { sendRequest: (method: string, params: unknown) => Promise<unknown> } | undefined;
    if (client) {
      if (connectedClients.get(client as object) === uri) return;
      try {
        await client.sendRequest("dart/connectToDtd", {
          uri,
          registerExperimentalHandlers: false,
        });
        connectedClients.set(client as object, uri);
        console.info("[Termux Runtime] Existing Dart Analysis Server connected to shared DTD");
        return;
      } catch (error) {
        lastError = error;
      }
    }
    await sleep(400);
  }
  const detail = lastError instanceof Error ? ": " + lastError.message : "";
  throw new Error("无法让 Acode 当前的 Dart Analysis Server 连接 DTD。请确认 Dart SDK 支持 dart/connectToDtd，且 LSP 已完成初始化" + detail);
}

/**
 * Starts one DTD process through the authenticated DSTerm PTY, then connects
 * Acode's already-running Dart Analysis Server to it. It never launches an
 * Analysis Server or a second LSP client.
 */
export async function connectExistingDartLspToDtd(uri: string): Promise<void> {
  await connectLspToDtd(validateDtdUri(uri));
}

export async function ensureSharedWidgetPreviewDtd(client: DstermClient, cwd: string): Promise<string> {
  if (session && session.socket.readyState === WebSocket.OPEN) {
    await connectLspToDtd(session.uri);
    return session.uri;
  }
  if (session) {
    const stale = session;
    session = null;
    try { stale.socket.close(); } catch { /* already closed */ }
    await stale.client.terminateTerminal(stale.pid).catch(() => undefined);
  }
  if (!starting) {
    starting = startDtd(client, cwd).then(value => {
      session = value;
      return value;
    }).finally(() => { starting = null; });
  }
  const current = await starting;
  await connectLspToDtd(current.uri);
  return current.uri;
}

export async function disposeSharedWidgetPreviewDtd(): Promise<void> {
  if (starting) {
    try { await starting; } catch { /* failed startup already cleans up its PTY */ }
  }
  const current = session;
  session = null;
  if (!current) return;
  try {
    if (current.socket.readyState === WebSocket.OPEN) {
      current.socket.send(new Uint8Array([3]));
      await sleep(120);
    }
  } catch { /* process may have exited */ }
  try { current.socket.close(1000, "plugin-unload"); } catch { /* already closed */ }
  await current.client.terminateTerminal(current.pid).catch(error => {
    console.warn("[Termux Runtime] Could not terminate shared DTD terminal", error);
  });
}
