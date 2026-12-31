type DartLspClient = {
  connected?: boolean;
  serverCapabilities?: { experimental?: Record<string, unknown> };
  request?: (method: string, params: unknown) => Promise<unknown>;
  timeout?: number;
};

type ActiveDartClientState = {
  server?: { id?: string };
  client?: DartLspClient;
};

const DART_SERVER_ID = "dart-termux";
const ANALYSIS_COMPLETE_TIMEOUT_MS = 180_000;
const DEFAULT_LSP_REQUEST_TIMEOUT_MS = 30_000;
const ACTIVE_CLIENT_TIMEOUT_MS = 60_000;
const analysisCompleteRequests = new WeakMap<object, Promise<void>>();
const analysisCompleteClients = new WeakSet<object>();

/**
 * Wait once for the current Analysis Server client to finish its initial
 * workspace analysis. Acode's LSP client exposes one timeout for all requests;
 * extend it only for this barrier, not for normal editor requests.
 */
export function waitForDartAnalysisComplete(client: DartLspClient, source: string): Promise<void> {
  if (!client || typeof client !== "object" || typeof client.request !== "function") {
    return Promise.reject(new Error("Acode Dart LSP client does not expose request()."));
  }
  const mutableClient = client as DartLspClient & { timeout?: number };
  const originalTimeout = typeof mutableClient.timeout === "number" ? mutableClient.timeout : undefined;
  const restoreTimeout = originalTimeout === undefined
    ? undefined
    : Math.min(originalTimeout, DEFAULT_LSP_REQUEST_TIMEOUT_MS);
  if (!client.serverCapabilities?.experimental ||
      !("workspaceAnalysisComplete" in client.serverCapabilities.experimental)) {
    if (restoreTimeout !== undefined) mutableClient.timeout = restoreTimeout;
    return Promise.resolve();
  }
  if (analysisCompleteClients.has(client as object)) return Promise.resolve();

  const existing = analysisCompleteRequests.get(client as object);
  if (existing) return existing;

  const startedAt = Date.now();
  if (originalTimeout !== undefined && originalTimeout < ANALYSIS_COMPLETE_TIMEOUT_MS) {
    mutableClient.timeout = ANALYSIS_COMPLETE_TIMEOUT_MS;
  }
  console.info("[Termux Runtime] Waiting for initial Dart workspace analysis", {
    source,
    timeoutMs: originalTimeout === undefined ? null : Math.max(originalTimeout, ANALYSIS_COMPLETE_TIMEOUT_MS),
  });

  const task = Promise.resolve().then(() =>
    client.request!("dart/workspace/analysis/complete", null)
  ).then(() => {
    analysisCompleteClients.add(client as object);
    console.info("[Termux Runtime] Initial Dart workspace analysis completed", {
      source,
      elapsedMs: Date.now() - startedAt,
    });
  }).catch(error => {
    const value = error && typeof error === "object" ? error as Record<string, unknown> : null;
    const message = typeof value?.message === "string"
      ? value.message
      : error instanceof Error ? error.message : String(error);
    throw new Error("等待 Dart Analysis Server 初始分析完成失败：" + message);
  }).finally(() => {
    if (restoreTimeout !== undefined) mutableClient.timeout = restoreTimeout;
    if (!analysisCompleteClients.has(client as object) &&
        analysisCompleteRequests.get(client as object) === task) {
      analysisCompleteRequests.delete(client as object);
    }
  });
  analysisCompleteRequests.set(client as object, task);
  return task;
}


/**
 * Resolve Acode's initialized Termux Dart client and wait for the Analysis
 * Server's initial workspace analysis. Acode only publishes ClientState after
 * the LSP initialize handshake has completed.
 */
export async function waitForActiveDartAnalysisComplete(source: string): Promise<void> {
  const lsp = (globalThis as any).acode?.require?.("lsp");
  const clientManager = lsp?.clientManager;
  const getActiveClients = clientManager?.getActiveClients;
  if (typeof getActiveClients !== "function") {
    throw new Error("Acode clientManager.getActiveClients() is unavailable; cannot verify Dart Analysis Server readiness.");
  }

  const startedAt = Date.now();
  const deadline = startedAt + ACTIVE_CLIENT_TIMEOUT_MS;
  console.info("[Termux Runtime] Waiting for the active Dart LSP client before Widget Preview", {
    source,
    timeoutMs: ACTIVE_CLIENT_TIMEOUT_MS,
  });

  while (Date.now() < deadline) {
    const states = getActiveClients.call(clientManager) as ActiveDartClientState[];
    const state = Array.isArray(states) ? states.find(candidate =>
      String(candidate?.server?.id ?? "").toLowerCase() === DART_SERVER_ID &&
      typeof candidate?.client?.request === "function" &&
      candidate.client.serverCapabilities !== undefined
    ) : undefined;

    if (state?.client) {
      console.info("[Termux Runtime] Active Dart LSP client is initialized", {
        source,
        waitElapsedMs: Date.now() - startedAt,
        serverId: state.server?.id,
        rootUri: (state as any).rootUri ?? null,
      });
      await waitForDartAnalysisComplete(state.client, source);
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 200));
  }

  throw new Error(`等待 Acode 创建已初始化的 Dart LSP Client 超时（${ACTIVE_CLIENT_TIMEOUT_MS}ms）。`);
}
