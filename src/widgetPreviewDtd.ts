import { waitForDartAnalysisComplete } from "./dartAnalysisReadiness";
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

const DART_SERVER_ID = "dart-termux";
const DTD_START_TIMEOUT_MS = 20_000;
const LSP_READY_TIMEOUT_MS = 25_000;
const LSP_LIFECYCLE_POLL_MS = 2000;

type ActiveDartClient = {
  connected?: boolean;
  serverCapabilities?: {
    experimental?: Record<string, unknown>;
  };
  request?: (method: string, params: unknown) => Promise<unknown>;
};

let session: DtdSession | null = null;
let starting: Promise<DtdSession> | null = null;
let startingDartCommand: string | null | undefined;
let connectedClient: object | null = null;
let connectedUri: string | null = null;
const connectingClients = new WeakMap<object, { uri: string; promise: Promise<void> }>();
let lifecycleTimer: ReturnType<typeof setInterval> | null = null;
let lifecycleReconnect: Promise<void> | null = null;
let dtdStreamReconnect: Promise<void> | null = null;
let lifecycleUri: string | null = null;
let lifecycleDocumentUri: string | null = null;
// Invalidates in-flight startup, preflight and lifecycle reconnect work when the
// shared DTD is disposed. LSP requests themselves may not be cancellable.
let lifecycleGeneration = 0;

function assertLifecycleCurrent(generation: number): void {
  if (generation !== lifecycleGeneration) {
    throw new Error("Widget Preview DTD startup was cancelled because its owning session was disposed.");
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function safeDtdEndpoint(raw: string): string {
  try {
    const uri = new URL(raw);
    return uri.protocol + "//" + uri.host;
  } catch {
    return "<invalid-dtd-uri>";
  }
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

async function reconnectDtdProcessStream(target: DtdSession, closedSocket: WebSocket): Promise<void> {
  if (dtdStreamReconnect) return dtdStreamReconnect;
  const generation = lifecycleGeneration;
  const task = (async () => {
    for (const delay of [500, 1000, 2000, 3000, 5000, 5000, 5000]) {
      if (generation !== lifecycleGeneration || session !== target || target.exited || target.socket !== closedSocket) return;
      await sleep(delay);
      if (generation !== lifecycleGeneration || session !== target || target.socket !== closedSocket) return;
      let candidate: WebSocket | undefined;
      try {
        candidate = await openDtdProcessSocket(target.client, target.processId, target.lastSeq);
        if (generation !== lifecycleGeneration || session !== target || target.socket !== closedSocket) { candidate.close(1000, "stale-dtd-reconnect"); return; }
        target.socket = candidate;
        candidate.addEventListener("message", event => { if (typeof event.data === "string") handleDtdProcessEvent(target, event.data); });
        candidate.addEventListener("close", () => { if (generation === lifecycleGeneration && session === target && target.socket === candidate) void reconnectDtdProcessStream(target, candidate!); });
        console.info("[Termux Runtime] Reconnected to Dart Tooling Daemon managed-process stream", { processId: target.processId, lastEventSeq: target.lastSeq });
        return;
      } catch (error) { console.warn("[Termux Runtime] DTD process stream reconnect failed", error); try { candidate?.close(); } catch {} }
    }
    if (generation === lifecycleGeneration && session === target && target.socket === closedSocket) {
      console.error("[Termux Runtime] Could not restore DTD process output stream", { processId: target.processId });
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

function getActiveDartStates(): any[] {
  const lsp = (globalThis as any).acode?.require?.("lsp");
  const states = lsp?.clientManager?.getActiveClients?.();
  return Array.isArray(states) ? states.filter((candidate: any) =>
    String(candidate?.server?.id ?? "").toLowerCase() === DART_SERVER_ID
  ) : [];
}

function findReadyDartState(states: any[]): { state: any; client: ActiveDartClient } | null {
  for (let index = states.length - 1; index >= 0; index--) {
    const candidate = states[index];
    const client = candidate?.client as ActiveDartClient | undefined;
    if (client?.connected === true && !!client.serverCapabilities &&
        typeof client.request === "function") {
      return { state: candidate, client };
    }
  }
  return null;
}

/**
 * Acode's public ClientManager exposes getActiveClients(), but not VS Code's
 * onDidChangeState event. Use the documented LSP request surface as the
 * readiness barrier: Dart-Code connects on LanguageClient Running, while
 * dart/workspace/analysis/complete is only advertised after LSP initialization
 * and waits for the Analysis Server's initial analysis to finish.
 *
 * Flutter's Widget Preview CLI requires these exact LSP methods to be
 * registered in DTD. Probe them over the owning LSP channel before connecting
 * so an older/mismatched Analysis Server fails here with a useful error
 * instead of leaving Flutter waiting 30 seconds for a missing DTD service.
 */
function describeLspError(error: unknown): string {
  if (error instanceof Error) {
    const detail = error.message || error.name;
    return redactDtdUrisInText(detail);
  }
  if (error && typeof error === "object") {
    const value = error as Record<string, unknown>;
    const code = typeof value.code === "number" || typeof value.code === "string"
      ? " (code " + value.code + ")" : "";
    const message = typeof value.message === "string" ? value.message : "";
    const data = value.data === undefined ? "" : " data=" + safeJson(value.data);
    const extra = message || Object.keys(value).length ? (message || safeJson(value)) : String(error);
    return redactDtdUrisInText(extra + code + data);
  }
  return redactDtdUrisInText(String(error));
}

function safeJson(value: unknown): string {
  try { return JSON.stringify(value) ?? String(value); } catch { return String(value); }
}

async function runDtdPreflightRequest(
  client: ActiveDartClient,
  stage: string,
  method: string,
  params: unknown,
  timeoutMs = 30_000,
): Promise<unknown> {
  const startedAt = Date.now();
  // Acode's LSP client has no per-request timeout API. Temporarily extend its
  // request deadline only while this awaited startup barrier is in flight.
  const mutableClient = client as ActiveDartClient & { timeout?: number };
  const originalTimeout = typeof mutableClient.timeout === "number" ? mutableClient.timeout : undefined;
  if (originalTimeout !== undefined && timeoutMs > originalTimeout) mutableClient.timeout = timeoutMs;
  console.info("[Widget Preview DTD] LSP request started", {
    stage, method, timeoutMs: originalTimeout === undefined ? null : Math.max(originalTimeout, timeoutMs),
  });
  try {
    const result = await client.request!(method, params);
    console.info("[Widget Preview DTD] LSP request completed", {
      stage, method, elapsedMs: Date.now() - startedAt,
    });
    return result;
  } catch (error) {
    const detail = describeLspError(error);
    console.warn("[Widget Preview DTD] LSP request failed", {
      stage, method, elapsedMs: Date.now() - startedAt, error: detail,
    });
    throw new Error(stage + " [" + method + "]: " + detail);
  } finally {
    if (originalTimeout !== undefined) mutableClient.timeout = originalTimeout;
  }
}

async function performConnectClientToDtd(
  client: ActiveDartClient,
  uri: string,
  documentUri: string,
  matchingClients: number,
  generation: number,
): Promise<void> {
  assertLifecycleCurrent(generation);
  if (connectedClient === client && connectedUri === uri) return;
  // Do not infer the Analysis Server's DTD state from this local cache. The
  // SDK allows a new connection only after the previous DTD is disconnected
  // or errored; let dart/connectToDtd return the authoritative state error
  // (or accept a replacement connection after a DTD transport failure).

  const experimental = client.serverCapabilities?.experimental;
  if (!experimental || !("workspaceAnalysisComplete" in experimental)) {
    throw new Error(
      "当前 Acode Dart Analysis Server 未声明 experimental.workspaceAnalysisComplete。" +
      "这通常表示它使用的 Dart SDK 过旧，或不是与当前 Flutter SDK 配套的 Analysis Server。" +
      "Widget Preview 需要支持 dart/workspace/analysis/complete 和 Flutter Widget Preview LSP 请求的 SDK。",
    );
  }

  try {
    // Acode can report an initialized LSP client while the Analysis Server
    // is still rebuilding contexts, starting plugins, and draining analysis.
    // In that state connectToDtd may sit behind expensive editor requests and
    // hit the LSP client's normal request deadline.
    //
    // Use the SDK's explicit initial-analysis barrier before attaching DTD.
    // Flutter's CLI calls the same method later through DTD; repeating it is
    // cheap once analysis has completed and avoids a startup race.
    assertLifecycleCurrent(generation);
    await waitForDartAnalysisComplete(client, "Widget Preview DTD");

    // Match Flutter CLI's official default. Widget Preview's required LSP
    // handlers are non-experimental; experimental handlers remain disabled.
    assertLifecycleCurrent(generation);
    await runDtdPreflightRequest(client, "连接 Analysis Server 到 DTD", "dart/connectToDtd", {
      uri,
      registerExperimentalHandlers: false,
    }, 60_000);
  } catch (error) {
    const detail = redactDtdUrisInText(error instanceof Error ? error.message : String(error));
    throw new Error(
      "Dart Analysis Server 未能完成 Widget Preview 的 LSP/DTD 握手：" + detail +
      "。请确认 Acode 使用的 Dart SDK 与 Flutter SDK 配套，并支持 Flutter Widget Preview。",
    );
  }

  assertLifecycleCurrent(generation);
  connectedClient = client as object;
  connectedUri = uri;
  console.info("[Termux Runtime] Dart Analysis Server passed Widget Preview LSP preflight and connected to DTD", {
    matchingClients,
    documentUriProvided: !!documentUri,
    documentUriScheme: documentUri.split(":")[0] || "unknown",
    dtdConnected: true,
    lspServiceRegistration: "delegated-to-flutter-cli",
    dtdEndpoint: safeDtdEndpoint(uri),
  });
}

/**
 * Analysis Server rejects every second connectToDtd request while its DTD
 * connection is connecting or connected. Multiple startup/lifecycle paths can
 * observe the same initialized Acode client before the first request resolves,
 * so serialize the operation per client and share its in-flight result.
 */
async function connectClientToDtd(
  client: ActiveDartClient,
  uri: string,
  documentUri: string,
  matchingClients: number,
  generation: number,
): Promise<void> {
  assertLifecycleCurrent(generation);
  if (connectedClient === client && connectedUri === uri) return;

  const pending = connectingClients.get(client as object);
  if (pending) {
    if (pending.uri !== uri) {
      throw new Error("当前 Dart Analysis Server 正在连接另一 DTD；同一 LSP 生命周期内不能并发切换 DTD。");
    }
    await pending.promise;
    assertLifecycleCurrent(generation);
    return;
  }

  const promise = performConnectClientToDtd(client, uri, documentUri, matchingClients, generation);
  connectingClients.set(client as object, { uri, promise });
  try {
    await promise;
  } finally {
    if (connectingClients.get(client as object)?.promise === promise) {
      connectingClients.delete(client as object);
    }
  }
}

async function connectLspToDtd(uri: string, documentUri: string, generation: number): Promise<void> {
  assertLifecycleCurrent(generation);
  const deadline = Date.now() + LSP_READY_TIMEOUT_MS;
  let lastClientState = "未发现活动 Dart LSP Client";

  while (Date.now() < deadline) {
    assertLifecycleCurrent(generation);
    const states = getActiveDartStates();
    const ready = findReadyDartState(states);
    if (ready) {
      await connectClientToDtd(ready.client, uri, documentUri, states.length, generation);
      assertLifecycleCurrent(generation);
      return;
    }

    const latest = states[states.length - 1]?.client as ActiveDartClient | undefined;
    lastClientState = !states.length
      ? "未发现活动 Dart LSP Client"
      : !latest?.connected
        ? "LSP transport 未连接"
        : !latest.serverCapabilities
          ? "LSP initialize 响应尚未完成"
          : typeof latest.request !== "function"
            ? "Acode LSP Client 未暴露 request()"
            : "LSP 客户端状态不可用";
    await sleep(250);
  }

  throw new Error(
    "等待 Acode Dart Analysis Server 就绪超时（" + lastClientState +
    "）。未发送 DTD 请求；请检查活动客户端及其 initialize 握手。",
  );
}

/**
 * Acode does not expose LanguageClient.onDidChangeState through its public
 * ClientManager API. Poll only while the shared DTD is alive; if Acode removes
 * the old Analysis Server client and creates a new one, reconnect the new
 * initialized client to the same DTD, matching Dart-Code's Running lifecycle.
 */
function startLspLifecycleMonitor(uri: string, documentUri: string, generation: number): void {
  if (generation !== lifecycleGeneration) return;
  lifecycleUri = uri;
  lifecycleDocumentUri = documentUri;
  if (lifecycleTimer) return;
  lifecycleTimer = setInterval(() => {
    const currentUri = lifecycleUri;
    const currentDocumentUri = lifecycleDocumentUri;
    if (generation !== lifecycleGeneration || !currentUri || !currentDocumentUri) return;
    if (session && session.socket.readyState !== WebSocket.OPEN) return;
    const states = getActiveDartStates();
    if (connectedClient && !states.some((state: any) => state?.client === connectedClient)) {
      connectedClient = null;
      connectedUri = null;
    }
    if (connectedClient || lifecycleReconnect) return;
    if (!findReadyDartState(states)) return;

    const task = connectLspToDtd(currentUri, currentDocumentUri, generation)
      .catch(error => {
        if (generation === lifecycleGeneration) {
          console.warn("[Termux Runtime] Could not reconnect replacement Dart Analysis Server to DTD", error);
        }
      })
      .finally(() => {
        if (lifecycleReconnect === task) lifecycleReconnect = null;
      });
    lifecycleReconnect = task;
  }, LSP_LIFECYCLE_POLL_MS);
}

function stopLspLifecycleMonitor(): void {
  if (lifecycleTimer) clearInterval(lifecycleTimer);
  lifecycleTimer = null;
  lifecycleReconnect = null;
  dtdStreamReconnect = null;
  lifecycleUri = null;
  lifecycleDocumentUri = null;
  connectedClient = null;
  connectedUri = null;
}

/**
 * Starts one DTD process through DSTerm's shell-free Managed Process API, then connects
 * Acode's already-running Dart Analysis Server to it. It never launches an
 * Analysis Server or a second LSP client.
 */
export async function connectExistingDartLspToDtd(uri: string, documentUri: string): Promise<void> {
  const generation = lifecycleGeneration;
  const validatedUri = validateDtdUri(uri);
  await connectLspToDtd(validatedUri, documentUri, generation);
  assertLifecycleCurrent(generation);
  startLspLifecycleMonitor(validatedUri, documentUri, generation);
}

export async function ensureSharedWidgetPreviewDtd(
  client: DstermClient,
  cwd: string,
  dartCommand: string | undefined,
  documentUri: string,
): Promise<string> {
  const generation = lifecycleGeneration;
  const requestedDartCommand = dartCommand?.trim() || null;
  if (session && !session.exited && session.socket.readyState === WebSocket.OPEN &&
      session.dartCommand === requestedDartCommand) {
    await connectLspToDtd(session.uri, documentUri, generation);
    assertLifecycleCurrent(generation);
    startLspLifecycleMonitor(session.uri, documentUri, generation);
    return session.uri;
  }
  if (session && session.dartCommand !== requestedDartCommand && connectedClient) {
    const oldClientIsStillActive = getActiveDartStates().some(
      state => state?.client === connectedClient,
    );
    if (oldClientIsStillActive) {
      throw new Error(
        "当前 Dart Analysis Server 已连接到由另一套 Dart SDK 启动的 DTD。" +
        "Analysis Server 不支持在同一 LSP 生命周期内切换 DTD；请先重启 Dart LSP，再启动 Widget Preview。",
      );
    }
    // Acode has removed/disposed the previous ClientState. Its Analysis Server
    // process is therefore no longer the owner of the old DTD's Lsp service.
    connectedClient = null;
    connectedUri = null;
  }
  if (starting) {
    const pending = starting;
    const pendingDartCommand = startingDartCommand;
    const current = await pending;
    assertLifecycleCurrent(generation);
    if (pendingDartCommand !== requestedDartCommand) {
      // A concurrent preview request for another Flutter SDK must not inherit
      // the DTD process started for the first project's SDK.
      return ensureSharedWidgetPreviewDtd(client, cwd, dartCommand, documentUri);
    }
    await connectLspToDtd(current.uri, documentUri, generation);
    assertLifecycleCurrent(generation);
    startLspLifecycleMonitor(current.uri, documentUri, generation);
    return current.uri;
  }
  if (session) {
    stopLspLifecycleMonitor();
    const stale = session;
    session = null;
    try { stale.socket.close(); } catch { /* already closed */ }
    await stale.client.killManagedProcess(stale.processId).catch(() => undefined);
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
  assertLifecycleCurrent(generation);
  await connectLspToDtd(current.uri, documentUri, generation);
  assertLifecycleCurrent(generation);
  startLspLifecycleMonitor(current.uri, documentUri, generation);
  return current.uri;
}

export async function disposeSharedWidgetPreviewDtd(): Promise<void> {
  // Invalidate pending startup/preflight/reconnect continuations before waiting
  // for process cleanup, so none can attach a replacement client to a dead DTD.
  lifecycleGeneration++;
  stopLspLifecycleMonitor();
  if (starting) {
    try { await starting; } catch { /* failed startup already cleans up its PTY */ }
  }
  const current = session;
  session = null;
  if (!current) return;
  try { current.socket.close(1000, "plugin-unload"); } catch { /* already closed */ }
  await current.client.killManagedProcess(current.processId).catch(error => {
    console.warn("[Termux Runtime] Could not terminate shared DTD process", error);
  });
}
