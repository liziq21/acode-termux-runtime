import type { DstermClient } from "./dstermClient";

type DtdSession = {
  client: DstermClient;
  pid: number;
  socket: WebSocket;
  uri: string;
};

const DART_SERVER_ID = "dart-termux";
const DTD_START_TIMEOUT_MS = 20_000;
const LSP_READY_TIMEOUT_MS = 25_000;

let session: DtdSession | null = null;
let starting: Promise<DtdSession> | null = null;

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
            parseDtdOutput();
          });
          return;
        }
        parseDtdOutput();
      };
      const parseDtdOutput = () => {
        if (buffer.length > 32_768) buffer = buffer.slice(-16_384);
        const match = buffer.match(/\{[^\r\n]*"tooling_daemon_details"[^\r\n]*\}/);
        if (!match) return;
        try {
          const payload = JSON.parse(match[0]) as { tooling_daemon_details?: { uri?: unknown } };
          finish(undefined, validateDtdUri(payload.tooling_daemon_details?.uri));
        } catch (error) {
          finish(error instanceof Error ? error : new Error(String(error)));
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

/**
 * Dart-Code connects to DTD from the owning Analysis Server LSP connection
 * after the LanguageClient reaches Running. Acode exposes that same
 * JSON-RPC operation as client.request(), not VS Code's sendRequest().
 *
 * serverCapabilities is populated by Acode only after the initialize response
 * has been processed, so it is the readiness barrier; connected alone only
 * describes the transport and is not sufficient.
 */
async function connectLspToDtd(uri: string): Promise<void> {
  const lsp = (globalThis as any).acode?.require?.("lsp");
  const deadline = Date.now() + LSP_READY_TIMEOUT_MS;
  let lastClientState = "未发现活动 Dart LSP Client";

  while (Date.now() < deadline) {
    const states = lsp?.clientManager?.getActiveClients?.() ?? [];
    const matchingStates = states.filter((candidate: any) =>
      candidate?.server?.id === DART_SERVER_ID
    );
    const readyState = matchingStates.slice().reverse().find((candidate: any) => {
      const candidateClient = candidate?.client;
      return candidateClient?.connected === true &&
        !!candidateClient.serverCapabilities &&
        typeof candidateClient.request === "function";
    });
    const state = readyState ?? matchingStates[matchingStates.length - 1];
    const client = state?.client as {
      connected?: boolean;
      serverCapabilities?: Record<string, unknown>;
      request?: (method: string, params: unknown) => Promise<unknown>;
    } | undefined;

    if (client) {
      lastClientState = !client.connected
        ? "LSP transport 未连接"
        : !client.serverCapabilities
          ? "LSP initialize 响应尚未完成"
          : typeof client.request !== "function"
            ? "Acode LSP Client 未暴露 request()"
            : "LSP 已初始化";

      if (client.connected && client.serverCapabilities &&
          typeof client.request === "function") {
        try {
          // This mirrors Dart-Code's LspAnalyzer.connectToDtd() request.
          // The request must go over the Analysis Server's owning LSP channel,
          // never through DTD itself or a separately-created LSP client.
          const response = await client.request("dart/connectToDtd", {
            uri,
            registerExperimentalHandlers: false,
          });
          console.info("[Termux Runtime] dart/connectToDtd request completed", {
            matchingClients: matchingStates.length,
            response,
          });
          return;
        } catch (error) {
          const detail = error instanceof Error ? error.message : String(error);
          throw new Error(
            "Dart Analysis Server 的 dart/connectToDtd 请求失败：" + detail +
            "。请检查 Dart SDK 是否支持 LSP-over-DTD，以及 DTD URI 是否可访问。",
          );
        }
      }
    }
    await sleep(250);
  }

  throw new Error(
    "等待 Acode Dart Analysis Server 就绪超时（" + lastClientState +
    "）。未发送 DTD 请求；请检查活动客户端及其 initialize 握手。",
  );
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
