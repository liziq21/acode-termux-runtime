import type { DebugConsole } from "./debugConsole";

type ClientRecord = { id: number; serverId: string; client: any };
type TransportRecord = {
  client: any;
  transport: any;
  originalSend: (...args: any[]) => any;
  wrappedSend: (...args: any[]) => any;
  originalReceive: (...args: any[]) => any;
  wrappedReceive: (...args: any[]) => any;
  pendingRequests: Map<string, PendingRequest>;
  recentRequests: Map<string, PendingRequest>;
};

type PendingRequest = { method: string; startedAt: number };


function messageSummary(
  value: unknown,
  direction: "outgoing" | "incoming",
  pending: Map<string, PendingRequest>,
  recent: Map<string, PendingRequest>,
): Record<string, unknown> {
  if (typeof value !== "string") return { type: typeof value };
  try {
    const message = JSON.parse(value);
    if (message && typeof message === "object") {
      const hasId = message.id !== undefined && message.id !== null;
      const hasMethod = typeof message.method === "string";
      const summary: Record<string, unknown> = {
        jsonrpc: message.jsonrpc ?? null,
        id: message.id ?? null,
        method: message.method ?? null,
        hasResult: Object.prototype.hasOwnProperty.call(message, "result"),
        hasError: Object.prototype.hasOwnProperty.call(message, "error"),
        chars: value.length,
      };

      if (direction === "outgoing" && hasId && hasMethod) {
        const requestId = String(message.id);
        recent.delete(requestId);
        pending.set(requestId, { method: message.method, startedAt: Date.now() });
        // Keep diagnostic bookkeeping bounded if a server never answers.
        while (pending.size > 500) {
          const oldest = pending.keys().next().value;
          if (oldest === undefined) break;
          pending.delete(oldest);
        }
        summary.pendingRequests = pending.size;
      } else if (direction === "incoming" && hasId && !hasMethod) {
        const requestId = String(message.id);
        const request = pending.get(requestId);
        if (request) {
          summary.responseToMethod = request.method;
          summary.requestElapsedMs = Date.now() - request.startedAt;
          pending.delete(requestId);
          recent.set(requestId, request);
        } else {
          const completed = recent.get(requestId);
          if (completed) {
            summary.responseToMethod = completed.method;
            summary.requestElapsedMs = Date.now() - completed.startedAt;
            summary.lateResponse = true;
          } else {
            summary.responseCorrelation = "unmatched";
          }
        }
        // Keep a small bounded history so delayed responses remain identifiable
        // after a request has been cancelled or removed from the pending set.
        while (recent.size > 200) {
          const oldest = recent.keys().next().value;
          if (oldest === undefined) break;
          recent.delete(oldest);
        }
        summary.pendingRequests = pending.size;
      }

      if (message.error && typeof message.error === "object") {
        const error = message.error as { code?: unknown; message?: unknown };
        const rawMessage = typeof error.message === "string" ? error.message : "";
        summary.error = {
          code: typeof error.code === "number" || typeof error.code === "string"
            ? error.code : null,
          message: rawMessage.replace(/\s+/g, " ").slice(0, 200),
          messageTruncated: rawMessage.length > 200,
        };
      }
      return summary;
    }
  } catch { /* Never log raw protocol payloads. */ }
  return { type: "non-json-string", chars: value.length };
}

export function startTransportDiagnostics(lspApi: unknown, logs: DebugConsole): () => void {
  const manager = (lspApi as any)?.clientManager;
  const clients = new Map<object, ClientRecord>();
  const transports = new Map<object, TransportRecord>();
  const lastSnapshots = new WeakMap<object, string>();
  let nextClientId = 1;
  let stopped = false;

  const attachTransport = (client: any, record: ClientRecord) => {
    const transport = client.transport;
    if (!transport || typeof transport !== "object" || transports.has(transport)) return;
    if (typeof transport.send !== "function" || typeof transport.subscribe !== "function" ||
        typeof transport.unsubscribe !== "function" || typeof client.receiveMessage !== "function") {
      logs.warn("lsp-transport", "transport API shape is unsupported", {
        clientId: record.id, serverId: record.serverId,
        transportKeys: Object.keys(transport).slice(0, 40),
        receiveMessageType: typeof client.receiveMessage,
      });
      return;
    }

    const originalSend = transport.send;
    const originalReceive = client.receiveMessage;
    const pendingRequests = new Map<string, PendingRequest>();
    const recentRequests = new Map<string, PendingRequest>();
    const wrappedSend = function(this: any, message: unknown, ...args: any[]) {
      const summary = messageSummary(message, "outgoing", pendingRequests, recentRequests);
      if (logs.isVerboseLspEnabled()) logs.debug("lsp-transport", "outgoing LSP message", {
        clientId: record.id, serverId: record.serverId,
        connected: !!client.connected, message: summary,
      });
      return originalSend.call(this, message, ...args);
    };
    const wrappedReceive = function(this: any, message: unknown, ...args: any[]) {
      const summary = messageSummary(message, "incoming", pendingRequests, recentRequests);
      if (logs.isVerboseLspEnabled()) logs.debug("lsp-transport", "incoming LSP message", {
        clientId: record.id, serverId: record.serverId,
        connected: !!client.connected, message: summary,
      });
      if ((summary.error as any)?.message) {
        const code = (summary.error as any).code;
        const routineCancellation = code === -32800 || code === -32801;
        const detail = { clientId: record.id, serverId: record.serverId, message: summary };
        if (routineCancellation) logs.info("lsp-transport", "LSP request superseded", detail);
        else logs.warn("lsp-transport", "LSP response error", detail);
      }
      return originalReceive.apply(this, [message, ...args]);
    };

    try {
      transport.send = wrappedSend;
      if (transport.send !== wrappedSend) throw new Error("transport.send is not writable");
      // Rebind the existing receiver through the same transport. This observes
      // incoming messages without opening another socket or changing protocol data.
      transport.unsubscribe(originalReceive);
      client.receiveMessage = wrappedReceive;
      transport.subscribe(wrappedReceive);
      transports.set(transport, {
        client, transport, originalSend, wrappedSend,
        originalReceive, wrappedReceive, pendingRequests, recentRequests,
      });
      logs.info("lsp-transport", "existing LSP transport instrumented", {
        clientId: record.id, serverId: record.serverId,
        transportKeys: Object.keys(transport).slice(0, 40),
        connected: !!client.connected,
      });
    } catch (error) {
      try { if (transport.send === wrappedSend) transport.send = originalSend; } catch { /* immutable */ }
      try {
        if (client.receiveMessage === wrappedReceive) client.receiveMessage = originalReceive;
        if (client.connected) transport.subscribe(originalReceive);
      } catch { /* disposed during instrumentation */ }
      logs.error("lsp-transport", "could not instrument existing transport", {
        clientId: record.id, serverId: record.serverId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const restoreTransport = (record: TransportRecord, reason: string) => {
    const { client, transport, originalSend, wrappedSend, originalReceive, wrappedReceive, pendingRequests, recentRequests } = record;
    try {
      if (transport.send === wrappedSend) transport.send = originalSend;
      if (client.receiveMessage === wrappedReceive) {
        transport.unsubscribe(wrappedReceive);
        client.receiveMessage = originalReceive;
        if (client.connected && client.transport === transport) transport.subscribe(originalReceive);
      }
    } catch { /* Client or transport may already be disposed. */ }
    const unresolved = pendingRequests.size;
    pendingRequests.clear();
    recentRequests.clear();
    if (transports.get(transport) === record) transports.delete(transport);
    if (unresolved) logs.warn("lsp-transport", "discarded pending diagnostic requests after client removal", {
      clientId: clients.get(client)?.id ?? null, unresolved, reason,
    });
  };

  const scan = () => {
    if (stopped) return;
    try {
      const states = manager?.getActiveClients?.() ?? [];
      const active = new Set<object>();
      for (const state of states) {
        const client = state?.client;
        if (!client || (typeof client !== "object" && typeof client !== "function")) continue;
        active.add(client);
        let record = clients.get(client);
        if (!record) {
          record = { id: nextClientId++, serverId: String(state?.server?.id ?? "unknown"), client };
          clients.set(client, record);
          logs.info("lsp-transport", "active LSP client discovered", {
            clientId: record.id, serverId: record.serverId,
            constructor: client.constructor?.name ?? null,
            connected: !!client.connected,
            serverInlayHintsEnabled: state?.server?.clientConfig?.builtinExtensions?.inlayHints === true,
            provider: client.serverCapabilities?.inlayHintProvider ?? null,
            transportKeys: client.transport && typeof client.transport === "object"
              ? Object.keys(client.transport).slice(0, 40) : null,
          });
        }
        attachTransport(client, record);
        const snapshot = JSON.stringify({
          connected: !!client.connected,
          provider: client.serverCapabilities?.inlayHintProvider ?? null,
          transportPresent: !!client.transport,
        });
        if (lastSnapshots.get(client) !== snapshot) {
          lastSnapshots.set(client, snapshot);
          logs.debug("lsp-transport", "client transport snapshot", {
            clientId: record.id, serverId: record.serverId, ...JSON.parse(snapshot),
          });
        }
      }
      for (const [client, record] of clients) {
        if (!active.has(client)) {
          logs.warn("lsp-transport", "client removed from active manager", {
            clientId: record.id, serverId: record.serverId, connected: !!record.client.connected,
          });
          const transport = record.client?.transport;
          const instrumented = transport && transports.get(transport);
          if (instrumented?.client === client) restoreTransport(instrumented, "client removed from active manager");
          clients.delete(client);
        }
      }
    } catch (error) {
      logs.error("lsp-transport", "transport scan failed", error);
    }
  };

  scan();
  const timer = setInterval(scan, 1500);
  logs.debug("lsp-transport", "transport diagnostics started; client scan interval 1500ms");

  return () => {
    stopped = true;
    clearInterval(timer);
    for (const record of [...transports.values()]) restoreTransport(record, "plugin unmounted");
    transports.clear();
    clients.clear();
    logs.debug("lsp-transport", "transport diagnostics stopped; original transport methods restored");
  };
}
