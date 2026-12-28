type DiagnosticUi = {
  toast: (message: string, duration?: number) => void;
  alert: (title: string, message: string, onhide?: () => void) => void;
};

type RequestRecord = {
  serverId: string;
  connected: boolean;
  capability: unknown;
  params: unknown;
  resultCount?: number;
  resultPreview?: unknown;
  error?: string;
  timestamp: string;
};

type WrappedClient = {
  client: any;
  original: (...args: any[]) => any;
  wrapped: (...args: any[]) => any;
};

function preview(value: unknown, limit = 5000): string {
  try {
    const text = JSON.stringify(value, (_key, item) =>
      typeof item === "bigint" ? String(item) : item
    );
    return text.length > limit ? text.slice(0, limit) + "… (truncated)" : text;
  } catch (error) {
    return String(error);
  }
}

/**
 * Observes Acode's existing LSP clients without opening another connection or
 * changing the request/response payloads. This is intentionally temporary
 * diagnostic instrumentation for the native Inlay Hints path.
 */
export function startInlayHintsDiagnostics(lspApi: unknown, ui: DiagnosticUi): () => void {
  const manager = (lspApi as any)?.clientManager;
  const wrappedClients = new Map<object, WrappedClient>();
  const records: RequestRecord[] = [];
  let stopped = false;
  let reportTimer: ReturnType<typeof setTimeout> | null = null;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let reportShown = false;
  let observedClients = 0;

  const showReport = (reason: string) => {
    if (stopped || reportShown) return;
    reportShown = true;
    const clients = Array.from(wrappedClients.values()).map(({ client }) => ({
      serverId: client.__acodeServerId ?? "unknown",
      connected: !!client.connected,
      inlayHintProvider: client.serverCapabilities?.inlayHintProvider ?? null,
    }));
    const requestSummary = records.length
      ? records.map((record, index) =>
          [
            `#${index + 1} ${record.serverId} @ ${record.timestamp}`,
            `connected=${record.connected}`,
            `capability=${preview(record.capability, 1000)}`,
            `params=${preview(record.params, 2000)}`,
            record.error ? `error=${record.error}` : `resultCount=${record.resultCount}`,
            record.resultPreview ? `result=${preview(record.resultPreview, 5000)}` : "",
          ].filter(Boolean).join("\n")
        ).join("\n\n")
      : "尚未观察到 textDocument/inlayHint 请求。";
    const message = [
      "诊断方式：拦截 Acode 当前 LSP Client 的 request()；未创建第二条 LSP 连接。",
      `结束原因：${reason}`,
      `Client Manager API：${manager?.getActiveClients ? "可用" : "不可用"}`,
      `发现过的活动 Client：${observedClients}`,
      `已监控 Client：${clients.length}`,
      `Client 状态：${preview(clients, 2500)}`,
      `Inlay Hints 请求记录（${records.length}）：`,
      requestSummary,
      "",
      "请复制此诊断内容反馈。若请求记录为 0，检查是否已打开 Dart 文件、LSP 已连接且 Acode 的 Inlay Hints 功能已启用。",
    ].join("\n\n");
    console.info("[Termux Runtime][Inlay Diagnostic]", message);
    ui.alert("Inlay Hints 诊断结果", message);
  };

  const instrument = (state: any) => {
    const client = state?.client;
    if (!client || typeof client.request !== "function" || wrappedClients.has(client)) return;
    observedClients++;
    const original = client.request;
    const wrapped = async function(this: any, ...args: any[]) {
      const [method, params] = args;
      if (method !== "textDocument/inlayHint") {
        return original.apply(this, args);
      }

      const record: RequestRecord = {
        serverId: state?.server?.id ?? "unknown",
        connected: !!client.connected,
        capability: client.serverCapabilities?.inlayHintProvider ?? null,
        params,
        timestamp: new Date().toISOString(),
      };
      records.push(record);
      if (records.length > 8) records.shift();
      console.info("[Termux Runtime][Inlay Diagnostic] request", record);

      try {
        const result = await original.apply(this, args);
        record.resultCount = Array.isArray(result) ? result.length : result == null ? 0 : -1;
        record.resultPreview = result;
        console.info("[Termux Runtime][Inlay Diagnostic] response", {
          serverId: record.serverId,
          resultCount: record.resultCount,
          result,
        });
        if (!reportShown) {
          if (reportTimer) clearTimeout(reportTimer);
          reportTimer = setTimeout(() => showReport("已捕获原生 Inlay Hints 响应"), 1200);
        }
        return result;
      } catch (error) {
        record.error = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
        console.error("[Termux Runtime][Inlay Diagnostic] request failed", error);
        if (!reportShown) {
          if (reportTimer) clearTimeout(reportTimer);
          reportTimer = setTimeout(() => showReport("捕获到 Inlay Hints 请求异常"), 500);
        }
        throw error;
      }
    };

    try {
      client.request = wrapped;
      if (client.request === wrapped) {
        wrappedClients.set(client, { client, original, wrapped });
      }
    } catch (error) {
      console.warn("[Termux Runtime][Inlay Diagnostic] Cannot wrap LSP request()", error);
    }
  };

  if (!manager?.getActiveClients) {
    ui.alert(
      "Inlay Hints 诊断无法启动",
      "当前 Acode 没有公开 clientManager.getActiveClients()，因此无法监控原生 LSP 请求。"
    );
    return () => {};
  }

  const scan = () => {
    if (stopped) return;
    try {
      for (const state of manager.getActiveClients() ?? []) instrument(state);
    } catch (error) {
      console.warn("[Termux Runtime][Inlay Diagnostic] Client scan failed", error);
    }
  };

  scan();
  pollTimer = setInterval(scan, 150);
  reportTimer = setTimeout(() => showReport("监控窗口结束（15 秒）"), 15000);
  ui.toast("Inlay Hints 诊断已启动。请打开 Dart 文件并等待诊断结果。", 5000);

  return () => {
    stopped = true;
    if (pollTimer) clearInterval(pollTimer);
    if (reportTimer) clearTimeout(reportTimer);
    for (const { client, original, wrapped } of wrappedClients.values()) {
      try {
        if (client.request === wrapped) client.request = original;
      } catch {
        // The client may already have been disposed by Acode.
      }
    }
    wrappedClients.clear();
  };
}
