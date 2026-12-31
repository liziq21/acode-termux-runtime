import { DstermClient, DstermLspSession } from "./dstermClient";

export type DstermLspMessageTransport = {
  readonly dstermSessionId: string;
  getDstermSessionId(): string;
  send(message: string): void;
  subscribe(handler: (message: string) => void): void;
  unsubscribe(handler: (message: string) => void): void;
};

export type DstermLspTransportHandle = {
  transport: DstermLspMessageTransport;
  ready: Promise<void>;
  getSessionId(): string;
  readonly dstermSessionId: string;
  dispose(): void;
};

const MAX_QUEUED_MESSAGES = 512;
const MAX_QUEUED_MESSAGE_BYTES = 16 * 1024 * 1024;
const CONNECT_ATTEMPT_TIMEOUT_MS = 5000;
const INITIAL_CONNECT_WINDOW_MS = 25_000;
// Give DSTerm's server-side WebSocket cleanup/reconnect grace time to expire
// before declaring a stale connection and forcing Acode to recreate Analysis Server.
const SESSION_CONFLICT_GRACE_MS = 30_000;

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
  recoverSession?: () => Promise<DstermLspSession>,
  onWorkspaceApplyEdit?: (params: any) => Promise<{ applied: boolean; failureReason?: string }> | { applied: boolean; failureReason?: string },
  handlers?: {
    workspaceConfiguration?: Record<string, unknown>;
    workspaceFolders?: Array<{ uri: string; name: string }>;
    onShowMessageRequest?: (params: any) => Promise<any | null> | any | null;
    onClientCommand?: (command: string, args: unknown[]) => Promise<boolean> | boolean;
    mapServerResponse?: (method: string, result: unknown) => unknown;
    onAnalysisStatusChange?: (isAnalyzing: boolean) => void;
    onClientReady?: () => void;
  },
): DstermLspTransportHandle {
  const listeners = new Set<(message: string) => void>();
  const pendingServerRequests = new Map<string, { startedAt: number }>();
  const pendingClientRequests = new Map<string, { method: string; startedAt: number; slowLogged?: boolean }>();
  const trackServerRequest = (id: string | number): void => {
    const key = JSON.stringify(id);
    // Server requests are diagnostic bookkeeping only. A missing response
    // must not let a broken peer grow this map without bound.
    if (!pendingServerRequests.has(key) && pendingServerRequests.size >= 256) {
      const oldest = pendingServerRequests.keys().next().value;
      if (oldest !== undefined) pendingServerRequests.delete(oldest);
    }
    pendingServerRequests.set(key, { startedAt: performance.now() });
  };
  const outbound: string[] = [];
  let outboundBytes = 0;
  let socket: WebSocket | null = null;
  let disposed = false;
  let reconnecting = false;
  let sessionLost = false;
  let initializeRequestId: string | number | null = null;
  let initializeCompleted = false;
  let initializedNotificationForwarded = false;
  let clientReadyNotified = false;
  let connectionCount = 0;
  let activeSession = initialSession;
  let readySettled = false;
  let resolveReady!: () => void;
  let rejectReady!: (error: Error) => void;
  let sendInternalMessage: ((message: string) => void) | null = null;

  // Keep slow-request diagnostics dormant when the transport is idle. A permanent
  // interval per LSP session wakes the WebView every five seconds even when no
  // requests are pending; schedule the next check only while work is outstanding.
  let pendingRequestDiagnosticTimer: ReturnType<typeof setTimeout> | undefined;
  const schedulePendingRequestDiagnostic = (): void => {
    if (disposed || pendingRequestDiagnosticTimer !== undefined || pendingClientRequests.size === 0) return;
    pendingRequestDiagnosticTimer = setTimeout(() => {
      pendingRequestDiagnosticTimer = undefined;
      if (disposed || pendingClientRequests.size === 0) return;
      const now = performance.now();
      const pending = Array.from(pendingClientRequests.values());
      const overdue = pending.filter(request => !request.slowLogged && now - request.startedAt >= 15_000);
      for (const request of overdue) request.slowLogged = true;
      if (overdue.length) {
        console.warn("[DSTerm LSP] Analysis Server has overdue client requests", {
          sessionId: activeSession.id,
          pendingRequestCount: pending.length,
          overdueRequestCount: overdue.length,
          oldestPendingMs: Math.round(Math.max(...pending.map(request => now - request.startedAt))),
          overdueMethods: overdue.slice(0, 8).map(request => ({
            method: request.method, elapsedMs: Math.round(now - request.startedAt),
          })),
          websocketReadyState: socket?.readyState ?? null,
          initializeCompleted,
          queuedMessages: outbound.length,
          queuedMessageBytes: outboundBytes,
        });
      }
      schedulePendingRequestDiagnostic();
    }, 5000);
  };

  const ready = new Promise<void>((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });

  const parseJsonRpc = (message: string): Record<string, any> | null => {
    try {
      const value: unknown = JSON.parse(message);
      return value && typeof value === "object" && !Array.isArray(value)
        ? value as Record<string, any>
        : null;
    } catch {
      return null;
    }
  };

  const deliverToListeners = (message: string): void => {
    for (const listener of listeners) {
      try { listener(message); }
      catch (error) { console.error("[DSTerm LSP] Message subscriber failed", error); }
    }
  };

  // Analysis Server can emit many very short ANALYZING begin/end pairs while
  // the user types. Showing every pair makes Acode's progress UI flicker.
  // Delay only this advisory indicator; all other LSP traffic is untouched.
  const ANALYSIS_PROGRESS_DELAY_MS = 300;
  type PendingAnalysisProgress = {
    timer: ReturnType<typeof setTimeout>;
    beginMessage: string;
    endMessage: string;
    visible: boolean;
  };
  const pendingAnalysisProgress = new Map<string, PendingAnalysisProgress>();

  const deliverAnalysisProgress = (message: string, rpc: Record<string, any> | null): boolean => {
    if (rpc?.method === "$/progress" &&
        typeof rpc.params?.token === "string" &&
        rpc.params.token.toUpperCase() === "ANALYZING" &&
        rpc.params.value && typeof rpc.params.value === "object") {
      const token = rpc.params.token;
      const kind = rpc.params.value.kind;
      if (kind === "begin") {
        if (pendingAnalysisProgress.has(token)) return true;
        const state: PendingAnalysisProgress = {
          timer: setTimeout(() => {
            if (disposed || pendingAnalysisProgress.get(token) !== state) return;
            state.visible = true;
            deliverToListeners(state.beginMessage);
          }, ANALYSIS_PROGRESS_DELAY_MS),
          beginMessage: message,
          endMessage: JSON.stringify({
            jsonrpc: "2.0",
            method: "$/progress",
            params: { token, value: { kind: "end" } },
          }),
          visible: false,
        };
        pendingAnalysisProgress.set(token, state);
        return true;
      }
      if (kind === "end") {
        const state = pendingAnalysisProgress.get(token);
        if (!state) return true;
        clearTimeout(state.timer);
        pendingAnalysisProgress.delete(token);
        if (state.visible) deliverToListeners(message);
        return true;
      }
      // Intermediate reports for this indicator have no useful UI value.
      return true;
    }

    // Older Analysis Server versions use this notification instead of
    // work-done progress. Apply the same debounce without affecting other
    // analyzerStatus payloads.
    if (rpc?.method === "$/analyzerStatus" &&
        typeof rpc.params?.isAnalyzing === "boolean") {
      const key = "$/analyzerStatus";
      if (rpc.params.isAnalyzing) {
        if (pendingAnalysisProgress.has(key)) return true;
        const state: PendingAnalysisProgress = {
          timer: setTimeout(() => {
            if (disposed || pendingAnalysisProgress.get(key) !== state) return;
            state.visible = true;
            deliverToListeners(state.beginMessage);
          }, ANALYSIS_PROGRESS_DELAY_MS),
          beginMessage: message,
          endMessage: JSON.stringify({
            jsonrpc: "2.0",
            method: "$/analyzerStatus",
            params: { ...rpc.params, isAnalyzing: false },
          }),
          visible: false,
        };
        pendingAnalysisProgress.set(key, state);
      } else {
        const state = pendingAnalysisProgress.get(key);
        if (!state) return true;
        clearTimeout(state.timer);
        pendingAnalysisProgress.delete(key);
        if (state.visible) deliverToListeners(message);
      }
      return true;
    }

    return false;
  };

  const resetAnalysisProgress = (): void => {
    for (const [key, state] of pendingAnalysisProgress) {
      clearTimeout(state.timer);
      if (state.visible) deliverToListeners(state.endMessage);
      pendingAnalysisProgress.delete(key);
    }
  };

  const resolveWorkspaceConfiguration = (section: unknown): unknown => {
    const configuration = handlers?.workspaceConfiguration ?? null;
    if (typeof section !== "string" || !section.trim()) return configuration;
    let value: unknown = configuration;
    for (const key of section.split(".")) {
      if (!value || typeof value !== "object" ||
          !Object.prototype.hasOwnProperty.call(value, key)) return null;
      value = (value as Record<string, unknown>)[key];
    }
    return value;
  };

  const sendServerResponse = (id: string | number, result: unknown): void => {
    try {
      if (!sendInternalMessage) throw new Error("Transport response path is not ready");
      sendInternalMessage(JSON.stringify({ jsonrpc: "2.0", id, result }));
    } catch (error) {
      console.error("[DSTerm LSP] Could not return a server request response", {
        sessionId: activeSession.id, requestId: id, error,
      });
    }
  };

  const notifyClientReady = (): void => {
    if (clientReadyNotified) return;
    clientReadyNotified = true;
    try { handlers?.onClientReady?.(); }
    catch (error) { console.error("[DSTerm LSP] Client-ready observer failed", error); }
  };

  const flushOutbound = (activeSocket: WebSocket): void => {
    while (outbound.length > 0 && activeSocket.readyState === WebSocket.OPEN) {
      const nextMessage = outbound[0];
      const nextRpc = parseJsonRpc(nextMessage);
      // LSP initialization is a protocol barrier. Never send didOpen, inlay,
      // completion, cancellation, or other traffic to a process until its
      // initialize response has been received.
      if (!initializeCompleted && nextRpc?.method !== "initialize") return;
      const message = outbound.shift()!;
      try {
        activeSocket.send(message);
        if (nextRpc?.method === "initialized") {
          if (!initializedNotificationForwarded) {
            initializedNotificationForwarded = true;
            console.info("[DSTerm LSP] Forwarded initialized notification to Dart Analysis Server", {
              sessionId: activeSession.id,
            });
          }
          notifyClientReady();
        }
        outboundBytes -= message.length * 2;
        if (!initializeCompleted && nextRpc?.method === "initialize") return;
      } catch (error) {
        outbound.unshift(message);
        console.error("[DSTerm LSP] Failed to flush queued editor message", error);
        activeSocket.close();
        return;
      }
    }
  };

  const invalidateSession = (reason: string, cause?: unknown): void => {
    if (disposed || sessionLost) return;
    sessionLost = true;
    resetAnalysisProgress();
    outbound.length = 0;
    outboundBytes = 0;
    const error = new Error(
      `DSTerm LSP Session ${activeSession.id} is no longer safe to use: ${reason}`,
    );
    console.error("[DSTerm LSP] Invalidating the current Acode LSP connection", {
      sessionId: activeSession.id,
      reason,
      cause,
    });
    const activeSocket = socket;
    socket = null;
    if (activeSocket && activeSocket.readyState < WebSocket.CLOSING) {
      activeSocket.close(1011, "LSP session requires a full client restart");
    }
    if (!readySettled) {
      readySettled = true;
      rejectReady(error);
    } else {
      try {
        onSessionLost?.(activeSession.id, error);
      } catch (callbackError) {
        console.error("[DSTerm LSP] Session invalidation callback failed", callbackError);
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
    let rpc = parseJsonRpc(message);
    // Observe raw Analyzer lifecycle events before the independent UI debounce.
    if (rpc?.method === "$/progress" &&
        typeof rpc.params?.token === "string" &&
        rpc.params.token.toUpperCase() === "ANALYZING" &&
        (rpc.params.value?.kind === "begin" || rpc.params.value?.kind === "end")) {
      try {
        handlers?.onAnalysisStatusChange?.(rpc.params.value.kind === "begin");
      } catch (error) {
        console.error("[DSTerm LSP] Analysis lifecycle observer failed", error);
      }
    } else if (rpc?.method === "$/analyzerStatus" &&
        typeof rpc.params?.isAnalyzing === "boolean") {
      try {
        handlers?.onAnalysisStatusChange?.(rpc.params.isAnalyzing);
      } catch (error) {
        console.error("[DSTerm LSP] Analysis lifecycle observer failed", error);
      }
    }
    // Acode may cancel a request while Analysis Server is still busy. Remove
    // it from diagnostics immediately so abandoned requests do not inflate
    // pending counts or make later health reports misleading.
    if (rpc?.method === "$/cancelRequest") {
      const cancelledId = rpc.params?.id;
      if (typeof cancelledId === "string" || typeof cancelledId === "number") {
        pendingClientRequests.delete(JSON.stringify(cancelledId));
      }
    }
    if (rpc && !rpc.method &&
        (typeof rpc.id === "string" || typeof rpc.id === "number")) {
      const requestKey = JSON.stringify(rpc.id);
      const requestInfo = pendingClientRequests.get(requestKey);
      const requestMethod = requestInfo?.method;
      if (requestInfo) {
        pendingClientRequests.delete(requestKey);
        const responseElapsedMs = Math.round(performance.now() - requestInfo.startedAt);
        // Successful completion/hover/semantic-token responses are extremely
        // frequent. Logging every response adds WebView rendering and storage
        // work to the same UI thread that hosts Acode's editor.
        if (rpc.error || responseElapsedMs >= 1500) {
          const log = rpc.error ? console.warn : console.debug;
          log.call(console, "[DSTerm LSP] Analysis Server slow/error response", {
            sessionId: activeSession.id,
            method: requestInfo.method,
            elapsedMs: responseElapsedMs,
            failed: !!rpc.error,
            errorCode: rpc.error?.code ?? null,
          });
        }
        if (!rpc.error && typeof requestInfo.method === "string" && handlers?.mapServerResponse &&
            Object.prototype.hasOwnProperty.call(rpc, "result")) {
          try {
            rpc.result = handlers.mapServerResponse(requestInfo.method, rpc.result);
            message = JSON.stringify(rpc);
          } catch (error) {
            console.error("[DSTerm LSP] Could not adapt a Dart LSP response for Acode", {
              method: requestMethod, requestId: rpc.id, error,
            });
          }
        }
      }
    }
    if (rpc && typeof rpc.method === "string" &&
        (typeof rpc.id === "string" || typeof rpc.id === "number")) {
      const requestId = rpc.id;
      switch (rpc.method) {
        case "workspace/configuration": {
          const items = Array.isArray(rpc.params?.items) ? rpc.params.items : [];
          sendServerResponse(requestId, items.map((item: any) =>
            resolveWorkspaceConfiguration(item?.section),
          ));
          return;
        }
        case "workspace/workspaceFolders":
          sendServerResponse(requestId, handlers?.workspaceFolders ?? null);
          return;
        case "window/workDoneProgress/create":
        case "workspace/diagnostic/refresh":
        case "client/registerCapability":
        case "client/unregisterCapability":
          sendServerResponse(requestId, null);
          return;
        case "window/showMessageRequest": {
          if (!handlers?.onShowMessageRequest) {
            sendServerResponse(requestId, null);
            return;
          }
          const requestKey = JSON.stringify(requestId);
          trackServerRequest(requestId);
          void Promise.resolve()
            .then(() => handlers.onShowMessageRequest!(rpc.params))
            .catch(error => {
              console.error("[Termux Runtime] Acode showMessageRequest handler failed", error);
              return null;
            })
            .then(result => {
              const pending = pendingServerRequests.get(requestKey);
              pendingServerRequests.delete(requestKey);
              console.info("[Termux Runtime] Completed Dart showMessageRequest", {
                sessionId: activeSession.id,
                requestId,
                elapsedMs: pending ? Math.round(performance.now() - pending.startedAt) : null,
                selected: result != null,
              });
              sendServerResponse(requestId, result ?? null);
            });
          return;
        }
      }
    }
    if (rpc?.method === "workspace/applyEdit" &&
        (typeof rpc.id === "string" || typeof rpc.id === "number") &&
        onWorkspaceApplyEdit) {
      const requestId = rpc.id;
      const edit = rpc.params?.edit;
      const changedUriCount = edit?.changes && typeof edit.changes === "object"
        ? Object.keys(edit.changes).length
        : 0;
      const documentChangeCount = Array.isArray(edit?.documentChanges)
        ? edit.documentChanges.length
        : 0;
      // This request is handled locally and answered directly; it never
      // reaches the generic server-request response tracker below.
      console.info("[Termux Runtime] Handling workspace edit in the active Acode document", {
        sessionId: activeSession.id,
        requestId,
        changedUriCount,
        documentChangeCount,
      });
      void Promise.resolve()
        .then(() => onWorkspaceApplyEdit(rpc.params))
        .catch((error: unknown) => ({
          applied: false,
          failureReason: error instanceof Error ? error.message.slice(0, 160) : "Workspace edit handler failed",
        }))
        .then(result => {
          const response = {
            jsonrpc: "2.0",
            id: requestId,
            result: {
              applied: result.applied === true,
              ...(result.failureReason ? { failureReason: result.failureReason.slice(0, 180) } : {}),
            },
          };
          try {
            sendServerResponse(requestId, response.result);
          } catch (error) {
            console.error("[Termux Runtime] Could not return workspace edit result to Dart Analysis Server", {
              sessionId: activeSession.id,
              requestId,
              error,
            });
          }
        });
      return;
    }
    if (rpc && typeof rpc.method === "string" &&
        (typeof rpc.id === "string" || typeof rpc.id === "number")) {
      if (rpc.method === "workspace/applyEdit") {
        const edit = rpc.params?.edit;
        const changes = edit?.changes && typeof edit.changes === "object"
          ? Object.keys(edit.changes).length
          : 0;
        const documentChanges = Array.isArray(edit?.documentChanges)
          ? edit.documentChanges.length
          : 0;
        trackServerRequest(rpc.id);
        console.info("[Termux Runtime] Server requested workspace edit", {
          sessionId: activeSession.id,
          requestId: rpc.id,
          changedUriCount: changes,
          documentChangeCount: documentChanges,
        });
      }
    }
    let initializeSucceeded = false;
    let initializeFailed = false;
    if (rpc && initializeRequestId !== null && rpc.id === initializeRequestId) {
      if (Object.prototype.hasOwnProperty.call(rpc, "result") && !rpc.error) {
        initializeCompleted = true;
        initializeRequestId = null;
        initializeSucceeded = true;
        console.info("[DSTerm LSP] Dart Analysis Server initialize handshake completed", {
          sessionId: activeSession.id,
        });
      } else if (rpc.error) {
        initializeFailed = true;
      }
    }

    if (!deliverAnalysisProgress(message, rpc)) {
      deliverToListeners(message);
    }

    if (initializeFailed) {
      invalidateSession("Dart Analysis Server rejected the initialize request", rpc?.error);
    } else if (rpc?.error?.code === -32002) {
      invalidateSession("Dart Analysis Server reported a request before initialize completed", rpc.error);
    } else if (initializeSucceeded) {
      // Let Acode's initialize-response continuation send the mandatory
      // "initialized" notification before any pre-initialize messages held
      // in the queue are released.
      queueMicrotask(() => {
        const activeSocket = socket;
        if (!disposed && !sessionLost && initializeCompleted &&
            activeSocket?.readyState === WebSocket.OPEN) {
          flushOutbound(activeSocket);
        }
      });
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
      if (disposed || sessionLost || settled) {
        candidate.close(1000, disposed ? "transport disposed" : "stale connection attempt");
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
        resetAnalysisProgress();
        if (initializeRequestId !== null && !initializeCompleted) {
          invalidateSession("WebSocket disconnected before the initialize response; delivery is ambiguous", {
            code: event.code,
            reason: event.reason,
          });
          return;
        }
        console.warn("[DSTerm LSP] WebSocket disconnected; reconnecting the existing server session", {
          sessionId: session.id,
          code: event.code,
          reason: event.reason,
          queuedMessages: outbound.length,
          queuedMessageBytes: outboundBytes,
          pendingClientRequests: pendingClientRequests.size,
          pendingMethods: Array.from(pendingClientRequests.values()).slice(0, 8).map(request => request.method),
          initializeCompleted,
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
    let recoveryAttempted = false;
    let consecutiveSessionConflicts = 0;
    let firstSessionConflictAt: number | null = null;
    try {
      while (!disposed && !sessionLost) {
        try {
          if (!first) {
            try {
              activeSession = await client.reconnectLspSession(activeSession.id);
              consecutiveSessionConflicts = 0;
            } catch (error) {
              const message = error instanceof Error ? error.message : String(error);
              if (/HTTP 409\b/.test(message)) {
                consecutiveSessionConflicts++;
                firstSessionConflictAt ??= Date.now();
                const conflictElapsedMs = Date.now() - firstSessionConflictAt;
                console.warn("[DSTerm LSP] DSTerm still considers the previous WebSocket active; waiting for server-side disconnect cleanup", {
                  sessionId: activeSession.id,
                  consecutiveConflicts: consecutiveSessionConflicts,
                  conflictElapsedMs,
                  graceMs: SESSION_CONFLICT_GRACE_MS,
                });
                if (conflictElapsedMs >= SESSION_CONFLICT_GRACE_MS) {
                  // Do not kill the LSP process after a handful of fast 409s:
                  // DSTerm may still be cleaning up a dropped mobile WebSocket.
                  // Only after the full reconnect grace window do we fall back
                  // to the existing explicit session invalidation/restart path.
                  await client.killLspSession(activeSession.id).catch(killError => {
                    console.error("[DSTerm LSP] Could not terminate a stale server-side WebSocket session after the reconnect grace period", {
                      sessionId: activeSession.id,
                      error: killError,
                    });
                  });
                  invalidateSession("DSTerm continued reporting an active WebSocket after the full reconnect grace period", error);
                  return;
                }
                throw error;
              }
              if (/HTTP 404\b/.test(message)) {
                // Acode waits for RuntimeProvider.start() and transport.ready
                // before constructing/connecting its LSPClient. Replacing a
                // lost Session is safe only in that pre-initialize window.
                const canRecoverBeforeInitialize =
                  !initializeCompleted &&
                  initializeRequestId === null &&
                  outbound.length === 0 &&
                  !recoveryAttempted &&
                  !!recoverSession;
                if (canRecoverBeforeInitialize) {
                  recoveryAttempted = true;
                  try {
                    activeSession = await recoverSession!();
                    first = true;
                    attempt = 0;
                    console.warn("[DSTerm LSP] Session expired before Acode sent initialize; starting a clean pre-initialize replacement", {
                      sessionId: activeSession.id,
                    });
                    continue;
                  } catch (recoveryError) {
                    invalidateSession("pre-initialize Session replacement failed", recoveryError);
                    return;
                  }
                }
                invalidateSession("the server-side process session no longer exists", error);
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
    get dstermSessionId() { return activeSession.id; },
    getDstermSessionId: () => activeSession.id,
    send(message: string): void {
      if (disposed) throw new Error("DSTerm LSP transport is disposed.");
      if (sessionLost) {
        throw new Error("DSTerm LSP Session is invalid; Acode must restart the LSP client before sending more messages.");
      }

      const rpc = parseJsonRpc(message);
      if (rpc && typeof rpc.method === "string" &&
          (typeof rpc.id === "string" || typeof rpc.id === "number") &&
          rpc.method !== "initialize") {
        if (pendingClientRequests.size >= 2048) {
          const oldest = pendingClientRequests.keys().next().value;
          if (oldest !== undefined) pendingClientRequests.delete(oldest);
        }
        pendingClientRequests.set(JSON.stringify(rpc.id), { method: rpc.method, startedAt: performance.now() });
        schedulePendingRequestDiagnostic();
      }
      if (rpc?.method === "workspace/executeCommand" &&
          (typeof rpc.id === "string" || typeof rpc.id === "number") &&
          rpc.params?.command === "dart.goToLocation") {
        const requestId = rpc.id;
        pendingClientRequests.delete(JSON.stringify(requestId));
        const args = Array.isArray(rpc.params?.arguments) ? rpc.params.arguments : [];
        if (!handlers?.onClientCommand || args.length !== 1) {
          deliverToListeners(JSON.stringify({
            jsonrpc: "2.0", id: requestId,
            error: { code: -32602, message: "Invalid dart.goToLocation command arguments." },
          }));
          return;
        }
        void Promise.resolve()
          .then(() => handlers.onClientCommand!("dart.goToLocation", args))
          .then(success => {
            deliverToListeners(success
              ? JSON.stringify({ jsonrpc: "2.0", id: requestId, result: null })
              : JSON.stringify({ jsonrpc: "2.0", id: requestId, error: { code: -32603, message: "Acode could not navigate to the requested Dart location." } }));
          })
          .catch(error => {
            console.error("[Termux Runtime] dart.goToLocation failed", error);
            deliverToListeners(JSON.stringify({
              jsonrpc: "2.0", id: requestId,
              error: { code: -32603, message: error instanceof Error ? error.message.slice(0, 180) : "Navigation failed." },
            }));
          });
        return;
      }
      if (rpc && (typeof rpc.id === "string" || typeof rpc.id === "number") &&
          !rpc.method && pendingServerRequests.has(JSON.stringify(rpc.id))) {
        const pending = pendingServerRequests.get(JSON.stringify(rpc.id))!;
        pendingServerRequests.delete(JSON.stringify(rpc.id));
        console.info("[Termux Runtime] Server workspace edit response", {
          sessionId: activeSession.id,
          requestId: rpc.id,
          elapsedMs: Math.round(performance.now() - pending.startedAt),
          applied: rpc.result?.applied ?? null,
          failureReason: typeof rpc.result?.failureReason === "string"
            ? rpc.result.failureReason.slice(0, 180)
            : null,
          error: rpc.error ? {
            code: rpc.error.code ?? null,
            message: typeof rpc.error.message === "string" ? rpc.error.message.slice(0, 180) : null,
          } : null,
        });
      }
      const isInitialize = rpc?.method === "initialize";
      if (isInitialize) {
        console.info("[Termux Runtime] Dart LSP client capability negotiation", {
          applyEdit: rpc.params?.capabilities?.workspace?.applyEdit === true,
          workspaceConfiguration: rpc.params?.capabilities?.workspace?.configuration === true,
          workspaceFolders: rpc.params?.capabilities?.workspace?.workspaceFolders === true,
          experimentalCommands: rpc.params?.capabilities?.experimental?.commands ?? [],
          showMessageRequest: rpc.params?.capabilities?.experimental?.supportsWindowShowMessageRequest === true,
        });
        if (initializeRequestId !== null || initializeCompleted || rpc.id == null) {
          throw new Error("Unexpected or duplicate LSP initialize request on a live DSTerm transport.");
        }
        initializeRequestId = rpc.id as string | number;
      }

      const enqueue = (front = false): void => {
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
        if (front) outbound.unshift(message);
        else outbound.push(message);
        outboundBytes += messageBytes;
      };

      // Hold every pre-initialize message. If initialize arrives after an
      // unexpected early notification, place it first so the server always
      // sees the protocol handshake before document and feature traffic.
      if (!initializeCompleted && !isInitialize) {
        enqueue();
        return;
      }

      if (socket?.readyState === WebSocket.OPEN) {
        try {
          socket.send(message);
          if (rpc?.method === "initialized") {
            if (!initializedNotificationForwarded) {
              initializedNotificationForwarded = true;
              console.info("[DSTerm LSP] Forwarded initialized notification to Dart Analysis Server", {
                sessionId: activeSession.id,
              });
            }
            notifyClientReady();
          }
          return;
        } catch (error) {
          console.warn("[DSTerm LSP] Send failed; queuing message for reconnect", error);
        }
      }
      enqueue(isInitialize);
    },
    subscribe(handler): void {
      listeners.add(handler);
    },
    unsubscribe(handler): void {
      listeners.delete(handler);
    },
  };

  sendInternalMessage = message => transport.send(message);
  void reconnectLoop(true);

  return {
    transport,
    ready,
    getSessionId: () => activeSession.id,
    get dstermSessionId() { return activeSession.id; },
    dispose(): void {
      if (disposed) return;
      resetAnalysisProgress();
      disposed = true;
      const activeSocket = socket;
      socket = null;
      if (activeSocket && activeSocket.readyState < WebSocket.CLOSING) {
        activeSocket.close(1000, "Acode LSP transport disposed");
      }
      outbound.length = 0;
      outboundBytes = 0;
      if (pendingRequestDiagnosticTimer !== undefined) clearTimeout(pendingRequestDiagnosticTimer);
      pendingRequestDiagnosticTimer = undefined;
      pendingClientRequests.clear();
      listeners.clear();
      if (!readySettled) {
        readySettled = true;
        rejectReady(new Error("DSTerm LSP transport was disposed before becoming ready."));
      }
    },
  };
}
