import type { DebugConsole } from "./debugConsole";

type WrappedClient = { client: any; original: (...args: any[]) => any; wrapped: (...args: any[]) => any };

export function startInlayHintsDiagnostics(lspApi: unknown, logs: DebugConsole): () => void {
  const manager = (lspApi as any)?.clientManager;
  const wrappedClients = new Map<object, WrappedClient>();
  const lastStates = new Map<string, string>();
  let stopped = false;
  if (!manager?.getActiveClients) {
    logs.error("lsp", "clientManager.getActiveClients() unavailable; request diagnostics disabled");
    return () => {};
  }
  const instrument = (state: any) => {
    const client = state?.client;
    const serverId = state?.server?.id ?? "unknown";
    if (!client || typeof client.request !== "function" || wrappedClients.has(client)) return;
    const original = client.request;
    const wrapped = async function(this: any, ...args: any[]) {
      const [method, params] = args;
      if (method !== "textDocument/inlayHint") return original.apply(this, args);
      const started = Date.now();
      logs.info("inlay", "request", {
        serverId, connected: !!client.connected,
        provider: client.serverCapabilities?.inlayHintProvider ?? null,
        range: params?.range ?? null,
      });
      try {
        const result = await original.apply(this, args);
        logs.info("inlay", "response", {
          serverId, count: Array.isArray(result) ? result.length : result == null ? 0 : "non-array",
          elapsedMs: Date.now() - started,
        });
        return result;
      } catch (error) {
        logs.error("inlay", "request failed", {
          serverId, elapsedMs: Date.now() - started,
          error: error instanceof Error ? { name: error.name, message: error.message } : String(error),
        });
        throw error;
      }
    };
    try {
      client.request = wrapped;
      if (client.request === wrapped) {
        wrappedClients.set(client, { client, original, wrapped });
        logs.info("lsp", "instrumented existing client", {
          serverId, connected: !!client.connected,
          inlayHintProvider: client.serverCapabilities?.inlayHintProvider ?? null,
        });
      } else logs.warn("lsp", "could not instrument client.request()", serverId);
    } catch (error) { logs.warn("lsp", "request instrumentation failed", serverId, error); }
  };
  const scan = () => {
    if (stopped) return;
    try {
      const states = manager.getActiveClients() ?? [];
      const active = new Set<string>();
      for (const state of states) {
        const id = state?.server?.id ?? "unknown";
        active.add(id);
        instrument(state);
        const client = state?.client;
        const snapshot = JSON.stringify({
          connected: !!client?.connected,
          provider: client?.serverCapabilities?.inlayHintProvider ?? null,
        });
        if (lastStates.get(id) !== snapshot) {
          lastStates.set(id, snapshot);
          logs.info("lsp", "client state changed", { serverId: id, ...JSON.parse(snapshot) });
        }
      }
      for (const id of [...lastStates.keys()]) if (!active.has(id)) {
        lastStates.delete(id);
        logs.info("lsp", "client no longer active", id);
      }
    } catch (error) { logs.error("lsp", "client scan failed", error); }
  };
  scan();
  const timer = setInterval(scan, 500);
  logs.info("lsp", "continuous LSP diagnostics enabled; polling every 500ms");
  return () => {
    stopped = true;
    clearInterval(timer);
    for (const { client, original, wrapped } of wrappedClients.values()) {
      try { if (client.request === wrapped) client.request = original; } catch { /* disposed */ }
    }
    wrappedClients.clear();
    logs.info("lsp", "continuous LSP diagnostics stopped; original request methods restored");
  };
}
