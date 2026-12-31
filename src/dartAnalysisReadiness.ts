type DartLspClient = {
  serverCapabilities?: { experimental?: Record<string, unknown> };
  request?: (method: string, params: unknown) => Promise<unknown>;
};

const ANALYSIS_COMPLETE_TIMEOUT_MS = 180_000;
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
  const originalTimeout = typeof mutableClient.timeout === "number" ? mutableClient.timeout : undefined;
  if (originalTimeout !== undefined && originalTimeout < ANALYSIS_COMPLETE_TIMEOUT_MS) {
    mutableClient.timeout = ANALYSIS_COMPLETE_TIMEOUT_MS;
  }
  console.info("[Termux Runtime] Waiting for initial Dart workspace analysis", {
    source,
    timeoutMs: originalTimeout === undefined ? null : Math.max(originalTimeout, ANALYSIS_COMPLETE_TIMEOUT_MS),
  });

  const task = client.request("dart/workspace/analysis/complete", null).then(() => {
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
    if (originalTimeout !== undefined) mutableClient.timeout = originalTimeout;
    if (!analysisCompleteClients.has(client as object) &&
        analysisCompleteRequests.get(client as object) === task) {
      analysisCompleteRequests.delete(client as object);
    }
  });
  analysisCompleteRequests.set(client as object, task);
  return task;
}
