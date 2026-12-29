import type { DebugConsole } from "./debugConsole";

type ClientSnapshot = {
  serverId: string;
  clientId: number;
  connected: boolean;
  transportPresent: boolean;
  provider: unknown;
  dstermSessionId: string | null;
};

function getDstermSessionId(state: any): string | null {
  const transport = state?.transport ?? state?.client?.transport;
  try {
    if (typeof transport?.getDstermSessionId === "function") return String(transport.getDstermSessionId());
  } catch { /* Transport may already be disposed. */ }
  return typeof transport?.dstermSessionId === "string" ? transport.dstermSessionId : null;
}

/**
 * Passive transport diagnostics.
 * Never replace transport.send, client.receiveMessage, or subscribe /
 * unsubscribe listeners. Observe only active-client state.
 */
export function startTransportDiagnostics(lspApi: unknown, logs: DebugConsole): () => void {
  const manager = (lspApi as any)?.clientManager;
  const clientIds = new WeakMap<object, number>();
  const lastSnapshots = new Map<object, string>();
  let nextClientId = 1;
  let stopped = false;

  const scan = () => {
    if (stopped) return;
    try {
      const states = manager?.getActiveClients?.() ?? [];
      const active = new Set<object>();
      for (const state of states) {
        const client = state?.client;
        if (!client || (typeof client !== "object" && typeof client !== "function")) continue;
        active.add(client);
        let clientId = clientIds.get(client);
        if (clientId === undefined) {
          clientId = nextClientId++;
          clientIds.set(client, clientId);
        }
        const snapshot: ClientSnapshot = {
          serverId: String(state?.server?.id ?? "unknown"),
          clientId,
          connected: !!client.connected,
          transportPresent: !!client.transport,
          provider: client.serverCapabilities?.inlayHintProvider ?? null,
          dstermSessionId: getDstermSessionId(state),
        };
        const serialized = JSON.stringify(snapshot);
        if (lastSnapshots.get(client) !== serialized) {
          lastSnapshots.set(client, serialized);
          logs.info("lsp-transport", "client transport state changed", snapshot);
        }
      }
      for (const client of [...lastSnapshots.keys()]) {
        if (!active.has(client)) {
          lastSnapshots.delete(client);
          logs.info("lsp-transport", "client no longer active");
        }
      }
    } catch (error) {
      logs.error("lsp-transport", "passive client scan failed", error);
    }
  };

  if (!manager?.getActiveClients) {
    logs.warn("lsp-transport", "clientManager.getActiveClients() unavailable; passive diagnostics disabled");
    return () => {};
  }

  scan();
  const timer = setInterval(scan, 1500);
  logs.info("lsp-transport", "passive transport diagnostics enabled; transport methods and subscriptions are untouched");
  return () => {
    stopped = true;
    clearInterval(timer);
    lastSnapshots.clear();
    logs.info("lsp-transport", "passive transport diagnostics stopped");
  };
}
