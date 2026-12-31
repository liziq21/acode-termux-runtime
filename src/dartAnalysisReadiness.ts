import { getDartAnalysisLifecycle } from "./dartAnalysisLifecycle";

type ActiveDartClientState = {
  server?: { id?: string };
  client?: {
    connected?: boolean;
    serverCapabilities?: unknown;
    request?: (method: string, params: unknown) => Promise<unknown>;
  };
};

const DART_SERVER_ID = "dart-termux";
const ACTIVE_CLIENT_TIMEOUT_MS = 60_000;

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (error && typeof error === "object" &&
      typeof (error as Record<string, unknown>).message === "string") {
    return String((error as Record<string, unknown>).message);
  }
  return String(error);
}

/** Wait for Dart-Code's initial-analysis completion event, not a separate RPC. */
export async function waitForDartAnalysisComplete(
  client: ActiveDartClientState["client"],
  source: string,
  filePath: string | null,
): Promise<void> {
  if (!client || typeof client !== "object" || typeof client.request !== "function") {
    throw new Error("Acode Dart LSP client does not expose request().");
  }
  if (typeof filePath !== "string" || !filePath.startsWith("/")) {
    throw new Error("Cannot resolve the Dart Analysis Server lifecycle for this document.");
  }
  const lifecycle = getDartAnalysisLifecycle(filePath);
  if (!lifecycle) {
    throw new Error("No live Dart Analysis Server lifecycle is registered for the active workspace.");
  }
  const startedAt = Date.now();
  console.info("[Termux Runtime] Waiting for Dart Analysis Server initial analysis event", { source });
  try {
    await lifecycle.onReady;
    await lifecycle.onInitialAnalysis;
    console.info("[Termux Runtime] Dart Analysis Server initial analysis event received", {
      source,
      elapsedMs: Date.now() - startedAt,
    });
  } catch (error) {
    throw new Error("等待 Dart Analysis Server 初始分析完成失败：" + errorMessage(error));
  }
}

/** Poll only for Acode ClientState discovery; analysis readiness itself is event-driven. */
export async function waitForActiveDartAnalysisComplete(
  source: string,
  filePath: string,
): Promise<void> {
  const lsp = (globalThis as any).acode?.require?.("lsp");
  const clientManager = lsp?.clientManager;
  const getActiveClients = clientManager?.getActiveClients;
  if (typeof getActiveClients !== "function") {
    throw new Error("Acode clientManager.getActiveClients() is unavailable; cannot verify Dart Analysis Server readiness.");
  }
  const startedAt = Date.now();
  const deadline = startedAt + ACTIVE_CLIENT_TIMEOUT_MS;
  console.info("[Termux Runtime] Waiting for the active Dart LSP client", {
    source,
    timeoutMs: ACTIVE_CLIENT_TIMEOUT_MS,
  });
  while (Date.now() < deadline) {
    const states = getActiveClients.call(clientManager) as ActiveDartClientState[];
    const state = Array.isArray(states) ? states.find(candidate =>
      String(candidate?.server?.id ?? "").toLowerCase() === DART_SERVER_ID &&
      candidate?.client?.connected === true &&
      typeof candidate?.client?.request === "function" &&
      candidate.client.serverCapabilities !== undefined
    ) : undefined;
    if (state?.client) {
      console.info("[Termux Runtime] Active Dart LSP client is initialized", {
        source,
        waitElapsedMs: Date.now() - startedAt,
        serverId: state.server?.id,
      });
      await waitForDartAnalysisComplete(state.client, source, filePath);
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  throw new Error("等待 Acode 创建已初始化的 Dart LSP Client 超时（" + ACTIVE_CLIENT_TIMEOUT_MS + "ms）。");
}

/**
 * Wait only until Acode's Dart LSP client and its Analysis Server session are
 * initialized. Widget Preview needs the Analyzer's DTD service registration,
 * not completion of the workspace's potentially very expensive first scan.
 *
 * Dart-Code connects the Analyzer to DTD when its LanguageClient enters
 * Running; its Widget Preview manager does not wait for onInitialAnalysis.
 * This is the Acode/DSTerm equivalent of that lifecycle boundary.
 */
export async function waitForActiveDartLspReady(
  source: string,
  filePath: string,
): Promise<void> {
  const lsp = (globalThis as any).acode?.require?.("lsp");
  const clientManager = lsp?.clientManager;
  const getActiveClients = clientManager?.getActiveClients;
  if (typeof getActiveClients !== "function") {
    throw new Error("Acode clientManager.getActiveClients() is unavailable; cannot verify Dart LSP readiness.");
  }
  if (typeof filePath !== "string" || !filePath.startsWith("/")) {
    throw new Error("Cannot resolve the Dart Analysis Server lifecycle for this document.");
  }

  const startedAt = Date.now();
  const deadline = startedAt + ACTIVE_CLIENT_TIMEOUT_MS;
  console.info("[Termux Runtime] Waiting for initialized Dart LSP session (not workspace analysis completion)", {
    source,
    timeoutMs: ACTIVE_CLIENT_TIMEOUT_MS,
  });

  while (Date.now() < deadline) {
    const states = getActiveClients.call(clientManager) as ActiveDartClientState[];
    const state = Array.isArray(states) ? states.find(candidate =>
      String(candidate?.server?.id ?? "").toLowerCase() === DART_SERVER_ID &&
      candidate?.client?.connected === true &&
      typeof candidate?.client?.request === "function" &&
      candidate.client.serverCapabilities !== undefined
    ) : undefined;

    if (state?.client) {
      const lifecycle = getDartAnalysisLifecycle(filePath);
      if (!lifecycle) {
        throw new Error("The initialized Dart LSP client has no live Analysis Server lifecycle.");
      }
      try {
        await lifecycle.onReady;
      } catch (error) {
        throw new Error("等待 Dart Analysis Server 初始化失败：" + errorMessage(error));
      }
      console.info("[Termux Runtime] Dart LSP session is ready for DTD connection", {
        source,
        waitElapsedMs: Date.now() - startedAt,
        serverId: state.server?.id,
      });
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 200));
  }

  throw new Error("等待 Acode 创建已初始化的 Dart LSP Client 超时（" + ACTIVE_CLIENT_TIMEOUT_MS + "ms）。");
}
