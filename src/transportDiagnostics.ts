import type { DebugConsole } from "./debugConsole";

type ClientRecord = { id: number; serverId: string; client: any };
type SocketRecord = {
  socket: WebSocket;
  originalSend: WebSocket["send"];
  wrappedSend: WebSocket["send"];
  onMessage: (event: MessageEvent) => void;
  onOpen: () => void;
  onClose: (event: CloseEvent) => void;
  onError: () => void;
};

function socketSummary(socket: WebSocket): Record<string, unknown> {
  let url: Record<string, unknown> | null = null;
  try {
    const parsed = new URL(socket.url);
    url = { origin: parsed.origin, pathname: parsed.pathname, queryKeys: [...parsed.searchParams.keys()] };
  } catch { /* Avoid logging malformed or opaque URLs. */ }
  return {
    readyState: socket.readyState,
    readyStateName: ["CONNECTING", "OPEN", "CLOSING", "CLOSED"][socket.readyState] ?? "UNKNOWN",
    bufferedAmount: socket.bufferedAmount,
    protocol: socket.protocol || null,
    extensions: socket.extensions || null,
    url,
  };
}

function messageSummary(data: unknown): Record<string, unknown> {
  if (typeof data === "string") {
    const trimmed = data.trim();
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === "object") {
        return {
          encoding: "json",
          chars: data.length,
          jsonrpc: parsed.jsonrpc ?? null,
          id: parsed.id ?? null,
          method: parsed.method ?? null,
          hasResult: Object.prototype.hasOwnProperty.call(parsed, "result"),
          hasError: Object.prototype.hasOwnProperty.call(parsed, "error"),
        };
      }
    } catch { /* LSP framing or non-JSON text. */ }
    return { encoding: "text", chars: data.length, prefix: trimmed.slice(0, 32) };
  }
  if (data instanceof ArrayBuffer) return { encoding: "arraybuffer", bytes: data.byteLength };
  if (ArrayBuffer.isView(data)) return { encoding: "typed-array", bytes: data.byteLength };
  if (typeof Blob !== "undefined" && data instanceof Blob) return { encoding: "blob", bytes: data.size, type: data.type };
  return { encoding: typeof data };
}

function discoverSockets(root: unknown): WebSocket[] {
  const found: WebSocket[] = [];
  const seen = new Set<object>();
  const queue: Array<{ value: unknown; depth: number }> = [{ value: root, depth: 0 }];
  let visited = 0;
  while (queue.length && visited < 180) {
    const item = queue.shift()!;
    const value = item.value;
    if (!value || (typeof value !== "object" && typeof value !== "function")) continue;
    const object = value as object;
    if (seen.has(object)) continue;
    seen.add(object);
    visited++;
    if (typeof WebSocket !== "undefined" && value instanceof WebSocket) {
      found.push(value);
      continue;
    }
    if (item.depth >= 4 || value === window || value === document) continue;
    let keys: string[] = [];
    try { keys = Object.keys(value as object).slice(0, 50); } catch { continue; }
    for (const key of keys) {
      if (/window|document|ownerDocument|view|dom|editor|state|serverCapabilities|diagnostic|workspace/i.test(key)) continue;
      try {
        const child = (value as Record<string, unknown>)[key];
        if (child && (typeof child === "object" || typeof child === "function")) {
          queue.push({ value: child, depth: item.depth + 1 });
        }
      } catch { /* Ignore getters that throw. */ }
    }
  }
  return found;
}

export function startTransportDiagnostics(lspApi: unknown, logs: DebugConsole): () => void {
  const manager = (lspApi as any)?.clientManager;
  const clients = new Map<object, ClientRecord>();
  const lastSnapshots = new WeakMap<object, string>();
  const sockets = new Map<WebSocket, SocketRecord>();
  let nextClientId = 1;
  let stopped = false;

  const attachSocket = (socket: WebSocket, record: ClientRecord) => {
    if (sockets.has(socket)) return;
    const originalSend = socket.send;
    const wrappedSend: WebSocket["send"] = function(this: WebSocket, data: Parameters<WebSocket["send"]>[0]) {
      logs.info("bridge-ws", "outgoing frame", {
        clientId: record.id, serverId: record.serverId,
        socket: socketSummary(socket), message: messageSummary(data),
      });
      return originalSend.call(this, data);
    };
    try {
      socket.send = wrappedSend;
      if (socket.send !== wrappedSend) return;
    } catch { return; }
    const onMessage = (event: MessageEvent) => logs.info("bridge-ws", "incoming frame", {
      clientId: record.id, serverId: record.serverId,
      socket: socketSummary(socket), message: messageSummary(event.data),
    });
    const onOpen = () => logs.info("bridge-ws", "socket open", { clientId: record.id, serverId: record.serverId, socket: socketSummary(socket) });
    const onClose = (event: CloseEvent) => logs.warn("bridge-ws", "socket close", {
      clientId: record.id, serverId: record.serverId, code: event.code, reason: event.reason, wasClean: event.wasClean,
      socket: socketSummary(socket),
    });
    const onError = () => logs.error("bridge-ws", "socket error", { clientId: record.id, serverId: record.serverId, socket: socketSummary(socket) });
    socket.addEventListener("message", onMessage);
    socket.addEventListener("open", onOpen);
    socket.addEventListener("close", onClose);
    socket.addEventListener("error", onError);
    sockets.set(socket, { socket, originalSend, wrappedSend, onMessage, onOpen, onClose, onError });
    logs.info("bridge-ws", "socket discovered and instrumented", {
      clientId: record.id, serverId: record.serverId, socket: socketSummary(socket),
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
          logs.info("lsp-transport", "client discovered", {
            clientId: record.id, serverId: record.serverId,
            constructor: client.constructor?.name ?? null,
            ownKeys: Object.keys(client).slice(0, 80),
            connected: !!client.connected,
            transportKeys: client.transport && typeof client.transport === "object" ? Object.keys(client.transport).slice(0, 40) : null,
          });
        }
        const discovered = discoverSockets(client);
        if (!discovered.length) {
          const signature = "__no_socket_logged";
          if (!(record as any)[signature]) {
            (record as any)[signature] = true;
            logs.info("lsp-transport", "no reachable WebSocket on client object graph", {
              clientId: record.id, serverId: record.serverId,
              ownKeys: Object.keys(client).slice(0, 80),
            });
          }
        }
        for (const socket of discovered) attachSocket(socket, record);
        const snapshot = JSON.stringify({
          connected: !!client.connected,
          state: client.state ?? client._state ?? null,
          socketCount: discovered.length,
          sockets: discovered.map(socketSummary),
        });
        if (lastSnapshots.get(client) !== snapshot) {
          lastSnapshots.set(client, snapshot);
          logs.info("lsp-transport", "client transport snapshot", {
            clientId: record.id, serverId: record.serverId, ...JSON.parse(snapshot),
          });
        }
      }
      for (const [client, record] of clients) {
        if (!active.has(client)) {
          logs.warn("lsp-transport", "client removed from active manager", {
            clientId: record.id, serverId: record.serverId, connected: !!record.client.connected,
          });
          clients.delete(client);
        }
      }
    } catch (error) {
      logs.error("lsp-transport", "transport scan failed", error);
    }
  };

  scan();
  const timer = setInterval(scan, 2000);
  logs.info("lsp-transport", "transport diagnostics started; client graph scan interval 2000ms");

  return () => {
    stopped = true;
    clearInterval(timer);
    for (const { socket, originalSend, wrappedSend, onMessage, onOpen, onClose, onError } of sockets.values()) {
      try { if (socket.send === wrappedSend) socket.send = originalSend; } catch { /* disposed */ }
      try {
        socket.removeEventListener("message", onMessage);
        socket.removeEventListener("open", onOpen);
        socket.removeEventListener("close", onClose);
        socket.removeEventListener("error", onError);
      } catch { /* disposed */ }
    }
    sockets.clear();
    clients.clear();
    logs.info("lsp-transport", "transport diagnostics stopped; wrapped WebSocket send methods restored");
  };
}
