import type { DstermClient } from "./dstermClient";

type DtdSession = {
  client: DstermClient;
  processId: string;
  socket: WebSocket;
  uri: string;
  dartCommand: string | null;
  lastSeq: number;
  exited: boolean;
};

const DTD_START_TIMEOUT_MS = 20_000;

let session: DtdSession | null = null;
let starting: Promise<DtdSession> | null = null;
let startingDartCommand: string | null | undefined;
let dtdStreamReconnect: Promise<void> | null = null;
let lifecycleGeneration = 0;
function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function redactDtdUrisInText(value: string): string {
  return value.replace(/\b(?:wss?):\/\/[^\s"'<>]+/gi, candidate => {
    const punctuation = candidate.match(/[),.;]+$/)?.[0] ?? "";
    const endpoint = candidate.slice(0, candidate.length - punctuation.length);
    try {
      const uri = new URL(endpoint);
      return uri.protocol + "//" + uri.host + "/<redacted>" + punctuation;
    } catch {
      return "<redacted-dtd-uri>" + punctuation;
    }
  });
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
  return uri.toString();
}

async function openDtdProcessSocket(client: DstermClient, processId: string, after: number): Promise<WebSocket> {
  const socket = await client.createManagedProcessSocket(processId, after);
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const finish = (error?: Error) => { if (settled) return; settled = true; clearTimeout(timer); socket.removeEventListener("open", onOpen); socket.removeEventListener("error", onError); socket.removeEventListener("close", onClose); if (error) reject(error); else resolve(); };
    const timer = setTimeout(() => finish(new Error("DTD Managed Process WebSocket 连接超时。")), 10000);
    const onOpen = () => finish(), onError = () => finish(new Error("无法建立 DTD Managed Process WebSocket。")), onClose = () => finish(new Error("DTD Managed Process 输出流在连接完成前已关闭。"));
    socket.addEventListener("open", onOpen, { once: true }); socket.addEventListener("error", onError, { once: true }); socket.addEventListener("close", onClose, { once: true });
  });
  return socket;
}

function handleDtdProcessEvent(target: DtdSession, raw: string): void {
  let event: Record<string, unknown>;
  try { event = JSON.parse(raw) as Record<string, unknown>; } catch { return; }
  if (event.id !== target.processId || !Number.isSafeInteger(event.seq) || (event.seq as number) <= target.lastSeq) return;
  target.lastSeq = event.seq as number;
  if (event.type === "output" && event.stream === "stderr" && typeof event.data === "string") {
    console.warn("[Termux Runtime] DTD stderr:", redactDtdUrisInText(event.data).slice(-2000));
  } else if (event.type === "exit") {
    target.exited = true;
    console.error("[Termux Runtime] Dart Tooling Daemon exited", event.exit);
    try { target.socket.close(1000, "dtd-process-exited"); } catch { /* already closed */ }
  }
}

function isDtdManagedProcessGone(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /(?:HTTP\\s+404\\b|process_not_found|managed process.*not found|process.*does not exist)/i.test(message);
}

async function reconnectDtdProcessStream(target: DtdSession, closedSocket: WebSocket): Promise<void> {
  if (dtdStreamReconnect) return dtdStreamReconnect;
  const generation = lifecycleGeneration;
  const task = (async () => {
    let attempt = 0;
    let lastWarningAt = 0;
    while (generation === lifecycleGeneration && session === target && !target.exited && target.socket === closedSocket) {
      await sleep(Math.min(500 * (2 ** Math.min(attempt, 5)), 15000));
      if (generation !== lifecycleGeneration || session !== target || target.socket !== closedSocket) return;

      let candidate: WebSocket | undefined;
      try {
        candidate = await openDtdProcessSocket(target.client, target.processId, target.lastSeq);
        if (generation !== lifecycleGeneration || session !== target || target.socket !== closedSocket) {
          candidate.close(1000, "stale-dtd-reconnect");
          return;
        }
        target.socket = candidate;
        candidate.addEventListener("message", event => {
          if (typeof event.data === "string") handleDtdProcessEvent(target, event.data);
        });
        candidate.addEventListener("close", () => {
          if (generation === lifecycleGeneration && session === target && target.socket === candidate)
            void reconnectDtdProcessStream(target, candidate!);
        });
        console.info("[Termux Runtime] Reconnected to Dart Tooling Daemon managed-process stream", {
          processId: target.processId,
          lastEventSeq: target.lastSeq,
          attempts: attempt + 1,
        });
        return;
      } catch (error) {
        try { candidate?.close(); } catch { /* already closed */ }

        // Managed Process IDs belong to one DSTerm daemon lifetime. A 404
        // after daemon restart is definitive: this DTD process no longer
        // exists and its stale session must not be reused by future previews.
        if (isDtdManagedProcessGone(error)) {
          target.exited = true;
          console.warn("[Termux Runtime] DSTerm no longer owns the DTD process; the daemon may have restarted", {
            processId: target.processId,
            lastEventSeq: target.lastSeq,
            error: error instanceof Error ? error.message : String(error),
          });
          try { closedSocket.close(1000, "dtd-process-session-lost"); } catch { /* already closed */ }
          return;
        }

        attempt++;
        if (!lastWarningAt || Date.now() - lastWarningAt >= 30000) {
          console.warn("[Termux Runtime] DTD output stream is still unavailable; retaining the managed daemon", {
            processId: target.processId,
            attempts: attempt,
            error: error instanceof Error ? error.message : String(error),
          });
          lastWarningAt = Date.now();
        }

        // A transport failure cannot establish that the DTD process exited.
        // Query process state periodically; if even that request fails, retain
        // the session and continue reconnecting rather than killing a live DTD.
        if (attempt % 3 === 0) {
          try {
            const status = await target.client.getManagedProcessStatus(target.processId);
            if (status.state === "exited") {
              target.exited = true;
              console.error("[Termux Runtime] Dart Tooling Daemon exited while its output stream was disconnected", {
                processId: target.processId,
                exit: status.exit,
              });
              return;
            }
          } catch (statusError) {
            if (isDtdManagedProcessGone(statusError)) {
              target.exited = true;
              console.warn("[Termux Runtime] DSTerm confirms that the DTD process session was lost", {
                processId: target.processId,
                error: statusError instanceof Error ? statusError.message : String(statusError),
              });
              try { closedSocket.close(1000, "dtd-process-session-lost"); } catch { /* already closed */ }
              return;
            }
            // Unknown process state is not an exit signal.
          }
        }
      }
    }
  })();
  dtdStreamReconnect = task;
  try { await task; } finally { if (dtdStreamReconnect === task) dtdStreamReconnect = null; }
}

async function startDtd(client: DstermClient, cwd: string, dartCommand: string | null): Promise<DtdSession> {
  if (dartCommand !== null) {
    if (!dartCommand.startsWith("/") || dartCommand.includes("\0") || dartCommand.includes("\n") || dartCommand.includes("\r")) {
      throw new Error("DTD Dart executable 必须是有效的绝对 Termux 路径。");
    }
    if (!await client.isExecutable(dartCommand)) throw new Error("项目 Flutter SDK 的 Dart executable 不存在或不可执行：" + dartCommand);
  }
  await client.assertCompatible(["managed-process"]);
  const processId = "acode-dart-dtd-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8);
  const command = dartCommand ?? "dart";
  const process = await client.startManagedProcess(processId, command, ["tooling-daemon", "--machine"], cwd, { TERM: "dumb" });
  let socket: WebSocket | undefined;
  const target: DtdSession = { client, processId, socket: undefined as unknown as WebSocket, uri: "", dartCommand, lastSeq: 0, exited: false };
  try {
    socket = await openDtdProcessSocket(client, processId, 0);
    target.socket = socket;
    const uri = await new Promise<string>((resolve, reject) => {
      let buffer = "", settled = false;
      const finish = (error?: Error, value?: string) => { if (settled) return; settled = true; clearTimeout(timer); socket?.removeEventListener("message", onMessage); socket?.removeEventListener("error", onError); socket?.removeEventListener("close", onClose); if (error) reject(error); else resolve(value!); };
      const timer = setTimeout(() => finish(new Error("等待 Dart Tooling Daemon 启动超过 20 秒。")), DTD_START_TIMEOUT_MS);
      const onError = () => finish(new Error("DTD Managed Process WebSocket 发生错误。"));
      const onClose = () => finish(new Error("Dart Tooling Daemon 在启动期间退出或断开。"));
      const onMessage = (event: MessageEvent) => {
        if (typeof event.data !== "string") return;
        let item: Record<string, unknown>;
        try { item = JSON.parse(event.data) as Record<string, unknown>; } catch { return; }
        if (item.id !== processId || !Number.isSafeInteger(item.seq) || (item.seq as number) <= target.lastSeq) return;
        target.lastSeq = item.seq as number;
        if (item.type === "exit") { const exit = item.exit as Record<string, unknown> | null; finish(new Error("Dart Tooling Daemon 进程提前退出（exit=" + (exit?.exit_code ?? "unknown") + "）。")); return; }
        if (item.type !== "output" || item.stream !== "stdout" || typeof item.data !== "string") return;
        buffer = (buffer + item.data).slice(-32768);
        const match = buffer.match(/\{[^\r\n]*"tooling_daemon_details"[^\r\n]*\}/);
        if (!match) return;
        try { const payload = JSON.parse(match[0]) as { tooling_daemon_details?: { uri?: unknown } }; finish(undefined, validateDtdUri(payload.tooling_daemon_details?.uri)); }
        catch (error) { finish(error instanceof Error ? error : new Error(String(error))); }
      };
      socket!.addEventListener("message", onMessage); socket!.addEventListener("error", onError); socket!.addEventListener("close", onClose);
    });
    target.uri = uri;
    const activeSocket = socket;
    activeSocket.addEventListener("message", event => { if (typeof event.data === "string") handleDtdProcessEvent(target, event.data); });
    activeSocket.addEventListener("close", () => { if (session === target && target.socket === activeSocket) void reconnectDtdProcessStream(target, activeSocket); });
    console.info("[Termux Runtime] Started Dart Tooling Daemon as a managed process", { processId, pid: process.pid, dartCommand: command });
    return target;
  } catch (error) {
    try { socket?.close(1000, "dtd-start-failed"); } catch {}
    await client.killManagedProcess(processId).catch(() => undefined);
    throw error;
  }
}

/**
 * Starts or reuses the DTD process. After its URI is available, the Acode-side
 * Dart LSP client performs dart/connectToDtd before Flutter CLI is launched.
 * Flutter CLI then waits for the DTD Lsp/initialized event and owns preview
 * discovery and the web server; it does not own the LSP handshake.
 */
export async function ensureSharedWidgetPreviewDtd(
  client: DstermClient,
  cwd: string,
  dartCommand: string | undefined,
): Promise<string> {
  const requestedDartCommand = dartCommand?.trim() || null;
  // Dart-Code owns one DTD for the extension/workspace lifecycle and
  // reuses it when the Analysis Server restarts. Do the same here: changing
  // projects or Flutter SDKs must not replace a DTD that the active Analysis
  // Server may already be connected to. A transient output-stream disconnect
  // also does not imply that the DTD process itself has exited.
  if (session && !session.exited) {
    if (session.dartCommand !== requestedDartCommand) {
      console.info("[Termux Runtime] Reusing the active shared DTD across Flutter SDKs", {
        usingProjectSpecificDart: session.dartCommand !== null,
        requestedProjectSpecificDart: requestedDartCommand !== null,
      });
    }
    return session.uri;
  }

  if (starting) {
    const pending = starting;
    const pendingDartCommand = startingDartCommand;
    const current = await pending;
    if (pendingDartCommand !== requestedDartCommand) {
      console.info("[Termux Runtime] Reusing the in-flight shared DTD startup across Flutter SDKs", {
        startingDartCommand: pendingDartCommand,
        requestedDartCommand,
      });
    }
    return current.uri;
  }

  if (session) {
    const exited = session;
    session = null;
    try { exited.socket.close(1000, "replace-exited-dtd-process"); } catch { /* already closed */ }
    await exited.client.killManagedProcess(exited.processId).catch(() => undefined);
  }

  startingDartCommand = requestedDartCommand;
  starting = startDtd(client, cwd, requestedDartCommand).then(value => {
    session = value;
    return value;
  }).finally(() => {
    starting = null;
    startingDartCommand = undefined;
  });
  const current = await starting;
  return current.uri;
}

export async function disposeSharedWidgetPreviewDtd(): Promise<void> {
  lifecycleGeneration++;
  // Detach the old stream-reconnect gate immediately; its task observes the
  // generation change and exits, while a replacement DTD may reconnect itself.
  dtdStreamReconnect = null;
  if (starting) {
    try { await starting; } catch { /* failed startup already cleans up its process */ }
  }
  const current = session;
  session = null;
  if (!current) return;
  try { current.socket.close(1000, "plugin-unload"); } catch { /* already closed */ }
  await current.client.killManagedProcess(current.processId).catch(error => {
    console.warn("[Termux Runtime] Could not terminate shared DTD process", error);
  });
}
