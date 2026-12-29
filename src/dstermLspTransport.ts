import { DstermClient, DstermLspSession } from "./dstermClient";

export type DstermLspMessageTransport = {
  send(message: string): void;
  subscribe(handler: (message: string) => void): void;
  unsubscribe(handler: (message: string) => void): void;
};

export type DstermLspTransportHandle = {
  transport: DstermLspMessageTransport;
  ready: Promise<void>;
  getSessionId(): string;
  dispose(): void;
};

const MAX_QUEUED_MESSAGES = 512;
const MAX_QUEUED_MESSAGE_BYTES = 16 * 1024 * 1024;
const CONNECT_ATTEMPT_TIMEOUT_MS = 5000;
const INITIAL_CONNECT_WINDOW_MS = 25_000;

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function websocketUrl(client: DstermClient, session: DstermLspSession): string {
  const endpoint = new URL(session.ws_path, client.baseUrl);
  endpoint.protocol = endpoint.protocol === "https:" ? "wss:" : "ws:";
  if (session.ws_ticket) endpoint.searchParams.set("ticket", session.ws_ticket);
  return endpoint.toString();
}

/**
 * Acode's transport handle owns the editor-facing message stream while the
 * DSTerm WebSocket is replaceable. On disconnect, ask DSTerm for a fresh
 * one-time ticket and reconnect to the same server-side process session.
 */
export function createDstermLspTransport(
  client: DstermClient,
  initialSession: DstermLspSession,
  onSessionLost?: (sessionId: string, error: Error) => void,
): DstermLspTransportHandle {
  const listeners = new Set<(message: string) => void>();
  const outbound: string[] = [];
  let outboundBytes = 0;
  let socket: WebSocket | null = null;
  let disposed = false;
  let reconnecting = false;
  let sessionLost = false;
  let connectionCount = 0;
  let activeSession = initialSession;
  let readySettled = false;
  let resolveReady!: () => void;
  let rejectReady!: (error: Error) => void;

  const ready = new Promise<void>((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });

  const flushOutbound = (activeSocket: WebSocket): void => {
    while (outbound.length > 0 && activeSocket.readyState === WebSocket.OPEN) {
      const message = outbound.shift()!;
      try {
        activeSocket.send(message);
        outboundBytes -= message.length * 2;
      } catch (error) {
        outbound.unshift(message);
        console.error("[DSTerm LSP] Failed to flush queued editor message", error);
        activeSocket.close();
        return;
      }
    }
  };

  const deliver = (data: unknown): void => {
    let message: string | null = null;
    if (typeof data === "string") {
      message = data;
    } else if (data instanceof ArrayBuffer) {
      message = new TextDecoder().decode(data);
    } else if (ArrayBuffer.isView(data)) {
      message = new TextDecoder().decode(data);
    }
    if (message === null) {
      console.warn("[DSTerm LSP] Ignored an unsupported WebSocket message payload", {
        payloadType: Object.prototype.toString.call(data),
      });
      return;
    }
    for (const listener of listeners) {
      try { listener(message); }
      catch (error) { console.error("[DSTerm LSP] Message subscriber failed", error); }
    }
  };

  const connectOnce = (session: DstermLspSession): Promise<boolean> => new Promise(resolve => {
    if (disposed) {
      resolve(false);
      return;
    }

    let candidate: WebSocket;
    try {
      candidate = new WebSocket(websocketUrl(client, session));
    } catch (error) {
      console.warn("[DSTerm LSP] Could not construct WebSocket", error);
      resolve(false);
      return;
    }

    let opened = false;
    let settled = false;
    const timeout = setTimeout(() => {
      if (!opened) {
        settled = true;
        try { candidate.close(); } catch { /* already closed */ }
        resolve(false);
      }
    }, CONNECT_ATTEMPT_TIMEOUT_MS);

    candidate.onmessage = event => {
      if (socket === candidate) deliver(event.data);
    };
    candidate.onopen = () => {
      opened = true;
      clearTimeout(timeout);
      if (disposed) {
        candidate.close(1000, "transport disposed");
        if (!settled) {
          settled = true;
          resolve(false);
        }
        return;
      }
      socket = candidate;
      connectionCount += 1;
      console.info("[DSTerm LSP] WebSocket connected", {
        sessionId: session.id,
        connectionCount,
        queuedMessages: outbound.length,
        queuedMessageBytes: outboundBytes,
      });
      flushOutbound(candidate);
      if (!settled) {
        settled = true;
        resolve(true);
      }
    };
    candidate.onerror = event => {
      console.warn("[DSTerm LSP] WebSocket transport error", {
        sessionId: session.id,
        connectionCount,
        event,
      });
      if (!opened) {
        try { candidate.close(); } catch { /* close event will settle */ }
      }
    };
    candidate.onclose = event => {
      clearTimeout(timeout);
      const wasCurrent = socket === candidate;
      if (wasCurrent) socket = null;
      if (!opened && !settled) {
        settled = true;
        resolve(false);
      }
      if (wasCurrent && !disposed) {
        console.warn("[DSTerm LSP] WebSocket disconnected; reconnecting the existing server session", {
          sessionId: session.id,
          code: event.code,
          reason: event.reason,
          queuedMessages: outbound.length,
          queuedMessageBytes: outboundBytes,
        });
        setTimeout(() => void reconnectLoop(false), 0);
      }
    };
  });

  const reconnectLoop = async (useInitialSession: boolean): Promise<void> => {
    if (reconnecting || disposed) return;
    reconnecting = true;
    const initialDeadline = Date.now() + INITIAL_CONNECT_WINDOW_MS;
    let attempt = 0;
    let first = useInitialSession;
    try {
      while (!disposed && !sessionLost) {
        try {
          if (!first) {
            try {
              activeSession = await client.reconnectLspSession(activeSession.id);
            } catch (error) {
              const message = error instanceof Error ? error.message : String(error);
              if (/HTTP 404\\b/.test(message)) {
                sessionLost = true;
                outbound.length = 0;
                outboundBytes = 0;
                const sessionError = new Error(
                  `DSTerm LSP Session ${activeSession.id} no longer exists. The Acode LSP client must be restarted so a new Session receives a fresh initialize handshake.`,
                );
                console.error("[DSTerm LSP] Server-side session expired; refusing to attach the existing initialized client to a new process", {
                  sessionId: activeSession.id,
                  error,
                });
                if (!readySettled) {
                  readySettled = true;
                  rejectReady(sessionError);
                } else {
                  try {
                    onSessionLost?.(activeSession.id, sessionError);
                  } catch (callbackError) {
                    console.error("[DSTerm LSP] Session-loss callback failed", callbackError);
                  }
                }
                return;
              }
              throw error;
            }
          }
          first = false;
          if (await connectOnce(activeSession)) {
            if (!readySettled) {
              readySettled = true;
              resolveReady();
            }
            return;
          }
        } catch (error) {
          console.warn("[DSTerm LSP] Reconnect attempt failed", {
            sessionId: activeSession.id,
            attempt: attempt + 1,
            error,
          });
        }
        attempt += 1;
        if (!readySettled && Date.now() >= initialDeadline) {
          readySettled = true;
          rejectReady(new Error("DSTerm LSP WebSocket did not become ready within the initial connection window."));
          return;
        }
        await sleep(Math.min(250 * (2 ** Math.min(attempt, 3)), 2000));
      }
    } finally {
      reconnecting = false;
    }
  };

  const transport: DstermLspMessageTransport = {
    send(message: string): void {
      if (disposed) throw new Error("DSTerm LSP transport is disposed.");
      if (sessionLost) {
        throw new Error("DSTerm LSP Session expired; Acode must restart the LSP client before sending more requests.");
      }
      if (socket?.readyState === WebSocket.OPEN) {
        try {
          socket.send(message);
          return;
        } catch (error) {
          console.warn("[DSTerm LSP] Send failed; queuing message for reconnect", error);
        }
      }
      const messageBytes = message.length * 2;
      if (outbound.length >= MAX_QUEUED_MESSAGES ||
          outboundBytes + messageBytes > MAX_QUEUED_MESSAGE_BYTES) {
        const error = new Error("DSTerm LSP reconnect queue is full; refusing to silently drop an LSP message.");
        console.error("[DSTerm LSP]", error, {
          sessionId: activeSession.id,
          queueCapacity: MAX_QUEUED_MESSAGES,
          queuedMessages: outbound.length,
          queuedMessageBytes: outboundBytes,
          queueByteLimit: MAX_QUEUED_MESSAGE_BYTES,
        });
        throw error;
      }
      outbound.push(message);
      outboundBytes += messageBytes;
    },
    subscribe(handler): void {
      listeners.add(handler);
    },
    unsubscribe(handler): void {
      listeners.delete(handler);
    },
  };

  void reconnectLoop(true);

  return {
    transport,
    ready,
    getSessionId: () => activeSession.id,
    dispose(): void {
      if (disposed) return;
      disposed = true;
      const activeSocket = socket;
      socket = null;
      if (activeSocket && activeSocket.readyState < WebSocket.CLOSING) {
        activeSocket.close(1000, "Acode LSP transport disposed");
      }
      outbound.length = 0;
      outboundBytes = 0;
      listeners.clear();
      if (!readySettled) {
        readySettled = true;
        rejectReady(new Error("DSTerm LSP transport was disposed before becoming ready."));
      }
    },
  };
}
