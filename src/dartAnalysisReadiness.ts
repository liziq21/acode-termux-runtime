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
// Large Pub workspaces can take longer than three minutes to finish their
// first analysis. Dart-Code waits on the Analyzer's analysis-complete event;
// this Acode port uses the SDK's equivalent request, so give it a bounded but
// realistic deadline and retry once if the client times out just before the
// server completes the analysis.
const ANALYSIS_COMPLETE_TIMEOUT_MS = 300_000;
const ANALYSIS_COMPLETE_MAX_ATTEMPTS = 2;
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
  if (!client.serverCapabilities?.experimental ||
      !("workspaceAnalysisComplete" in client.serverCapabilities.experimental)) {
    return Promise.resolve();
  }
  if (analysisCompleteClients.has(client as object)) return Promise.resolve();

  const existing = analysisCompleteRequests.get(client as object);
  if (existing) return existing;

  const startedAt = Date.now();
  const mutableClient = client as DartLspClient & { timeout?: number };
  const originalTimeout = mutableClient.timeout;
  const requestTimeout = Math.max(
    typeof originalTimeout === "number" && Number.isFinite(originalTimeout) ? originalTimeout : 0,
    ANALYSIS_COMPLETE_TIMEOUT_MS,
  );
  // Acode's LSP client exposes one timeout for all requests. Keep the longer
  // deadline only while the shared initial-analysis barrier is pending, then
  // restore the exact prior value (including an originally absent property).
  mutableClient.timeout = requestTimeout;
  console.info("[Termux Runtime] Waiting for initial Dart workspace analysis", {
    source,
    timeoutMs: requestTimeout,
    maxAttempts: ANALYSIS_COMPLETE_MAX_ATTEMPTS,
  });

  const task = (async (): Promise<void> => {
    let lastError: unknown;
    for (let attempt = 1; attempt <= ANALYSIS_COMPLETE_MAX_ATTEMPTS; attempt++) {
      try {
        await client.request!("dart/workspace/analysis/complete", null);
        analysisCompleteClients.add(client as object);
        console.info("[Termux Runtime] Initial Dart workspace analysis completed", {
          source,
          elapsedMs: Date.now() - startedAt,
          attempt,
        });
        return;
      } catch (error) {
        lastError = error;
        const value = error && typeof error === "object" ? error as Record<string, unknown> : null;
        const message = typeof value?.message === "string"
          ? value.message
          : error instanceof Error ? error.message : String(error);
        const timedOut = /timed?\\s*out|timeout/i.test(message);
        if (!timedOut || attempt === ANALYSIS_COMPLETE_MAX_ATTEMPTS) {
          throw new Error("等待 Dart Analysis Server 初始分析完成失败：" + message);
        }
        console.warn("[Termux Runtime] Initial Dart workspace analysis request timed out; retrying the server barrier", {
          source,
          attempt,
          elapsedMs: Date.now() - startedAt,
          nextAttempt: attempt + 1,
        });
      }
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  })().finally(() => {
    if (originalTimeout === undefined) {
      delete mutableClient.timeout;
    } else {
      mutableClient.timeout = originalTimeout;
    }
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
