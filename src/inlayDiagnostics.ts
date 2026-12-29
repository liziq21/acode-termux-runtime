import type { DebugConsole } from "./debugConsole";
import { isActiveEditorDocumentUri } from "./termuxRuntime";

type WrappedClient = {
  client: any;
  original: (...args: any[]) => any;
  wrapped: (...args: any[]) => any;
};
type EditorSnapshot = {
  editorId: number | null;
  fileId: string | null;
  fileUri: string | null;
  docLength: number | null;
  docLines: number | null;
  viewConnected: boolean;
  activeHintCount: number;
};

function getEditorManager(): any {
  return (globalThis as any).editorManager ?? null;
}

function getEditorSnapshot(editorIds: WeakMap<object, number>, nextEditorId: () => number): EditorSnapshot {
  const manager = getEditorManager();
  const view = manager?.editor;
  const file = manager?.activeFile;
  let editorId: number | null = null;
  if (view && (typeof view === "object" || typeof view === "function")) {
    editorId = editorIds.get(view) ?? nextEditorId();
    editorIds.set(view, editorId);
  }
  const doc = view?.state?.doc;
  const root = view?.dom as HTMLElement | undefined;
  return {
    editorId,
    fileId: file?.id == null ? null : String(file.id),
    fileUri: typeof file?.uri === "string" ? file.uri : typeof file?.file?.uri === "string" ? file.file.uri : null,
    docLength: typeof doc?.length === "number" ? doc.length : null,
    docLines: typeof doc?.lines === "number" ? doc.lines : null,
    viewConnected: !!root?.isConnected,
    activeHintCount: root?.querySelectorAll?.(".cm-inlay-hint").length ?? 0,
  };
}

function countHintNodes(node: Node): number {
  if (node.nodeType !== Node.ELEMENT_NODE) return 0;
  const element = node as Element;
  return (element.matches(".cm-inlay-hint") ? 1 : 0) + element.querySelectorAll(".cm-inlay-hint").length;
}

export function startInlayHintsDiagnostics(lspApi: unknown, logs: DebugConsole): () => void {
  const manager = (lspApi as any)?.clientManager;
  const wrappedClients = new Map<any, WrappedClient>();
  const lastStates = new Map<string, string>();
  const editorIds = new WeakMap<object, number>();
  let nextId = 1;
  let lastEditorKey = "";
  let stopped = false;
  let requestSequence = 0;
  const clientIds = new WeakMap<object, number>();
  let nextClientId = 1;

  const getClientId = (client: any): number | null => {
    if (!client || (typeof client !== "object" && typeof client !== "function")) return null;
    let id = clientIds.get(client);
    if (id === undefined) { id = nextClientId++; clientIds.set(client, id); }
    return id;
  };

  const getDstermSessionId = (state: any): string | null => {
    const transport = state?.transport;
    try {
      if (typeof transport?.getDstermSessionId === "function") {
        return String(transport.getDstermSessionId());
      }
    } catch { /* transport may already be disposed */ }
    return typeof transport?.dstermSessionId === "string"
      ? transport.dstermSessionId
      : null;
  };

  const nextEditorId = () => nextId++;
  const snapshot = () => getEditorSnapshot(editorIds, nextEditorId);

  if (!manager?.getActiveClients) {
    logs.error("lsp", "clientManager.getActiveClients() unavailable; request diagnostics disabled");
    return () => {};
  }

  const instrument = (state: any) => {
    const client = state?.client;
    const serverId = state?.server?.id ?? "unknown";
    const dstermSessionId = getDstermSessionId(state);
    if (!client || typeof client.request !== "function" || wrappedClients.has(client)) return;
    const original = client.request;
    let pendingRequests = 0;

    const execute = async (thisArg: any, args: any[], requestId: number): Promise<any> => {
      const [, params] = args;
      const started = Date.now();
      const before = snapshot();
      pendingRequests++;
      let settled = false;
      const timeoutTimers = [15000, 30000].map((threshold) => setTimeout(() => {
        if (!settled) logs.warn("inlay", "request still pending", {
          requestId, serverId, elapsedMs: Date.now() - started,
          thresholdMs: threshold, pendingRequests, connected: !!client.connected,
          documentUri: params?.textDocument?.uri ?? null,
        });
      }, threshold));
      logs.info("inlay", "request dispatched", {
        requestId, serverId, dstermSessionId, connected: !!client.connected, pendingRequests,
        provider: client.serverCapabilities?.inlayHintProvider ?? null,
        documentUri: params?.textDocument?.uri ?? null,
        range: params?.range ?? null,
        editor: before,
      });
      try {
        const result = await original.apply(thisArg, args);
        const after = snapshot();
        const documentUri = typeof params?.textDocument?.uri === "string"
          ? params.textDocument.uri
          : null;
        const editorChanged = before.editorId !== after.editorId || before.fileUri !== after.fileUri;
        const activeDocumentMatches = documentUri
          ? isActiveEditorDocumentUri(documentUri)
          : null;

        // Acode's native Inlay Hints extension ignores stale results by its
        // request sequence, but does not cancel the underlying LSP request.
        // This wrapper also prevents a response for a previous editor/file
        // from being applied to the currently active document.
        if (editorChanged || activeDocumentMatches === false) {
          logs.warn("inlay", "discarded stale response", {
            requestId, serverId, documentUri,
            elapsedMs: Date.now() - started,
            editorChanged, activeDocumentMatches,
            before, after,
          });
          return null;
        }

        const hints = Array.isArray(result) ? result : [];
        logs.info("inlay", "response", {
          requestId, serverId,
          count: Array.isArray(result) ? result.length : result == null ? 0 : "non-array",
          elapsedMs: Date.now() - started,
          documentUri,
          editorChanged,
          activeDocumentMatches,
          editor: after,
          sample: hints.slice(0, 12).map((hint: any) => ({
            line: hint?.position?.line,
            character: hint?.position?.character,
            kind: hint?.kind ?? null,
            labelLength: typeof hint?.label === "string"
              ? hint.label.length
              : Array.isArray(hint?.label)
                ? hint.label.reduce((n: number, part: any) => n + String(part?.value ?? "").length, 0)
                : 0,
          })),
        });
        return result;
      } catch (error) {
        const code = (error as { code?: unknown } | null)?.code;
        const message = error instanceof Error ? error.message : String(error);
        const expectedCancellation = code === -32800 || code === -32801 ||
          /request was cancelled|document was modified before operation completed/i.test(message);
        const details = {
          requestId, serverId, dstermSessionId, elapsedMs: Date.now() - started,
          documentUri: params?.textDocument?.uri ?? null,
          editor: snapshot(),
          error,
        };
        if (expectedCancellation) {
          logs.info("inlay", "request cancelled because the document or request changed", details);
        } else {
          logs.error("inlay", "request failed", details);
        }
        throw error;
      } finally {
        settled = true;
        timeoutTimers.forEach(clearTimeout);
        pendingRequests = Math.max(0, pendingRequests - 1);
        logs.info("inlay", "request settled", {
          requestId, serverId, pendingRequests, elapsedMs: Date.now() - started,
          connected: !!client.connected,
        });
      }
    };

    const wrapped = function(this: any, ...args: any[]) {
      const [method] = args;
      if (method !== "textDocument/inlayHint") return original.apply(this, args);
      return execute(this, args, ++requestSequence);
    };
    try {
      client.request = wrapped;
      if (client.request === wrapped) {
        wrappedClients.set(client, { client, original, wrapped });
        logs.info("lsp", "instrumented existing client", {
          serverId, dstermSessionId, connected: !!client.connected,
          inlayHintProvider: client.serverCapabilities?.inlayHintProvider ?? null,
        });
      } else logs.warn("lsp", "could not instrument client.request()", serverId);
    } catch (error) { logs.warn("lsp", "request instrumentation failed", serverId, error); }
  };

  const scan = () => {
    if (stopped) return;
    let states: any[] = [];
    try {
      states = manager.getActiveClients() ?? [];
      const active = new Set<string>();
      const activeClients = new Set<any>();
      for (const state of states) {
        const id = state?.server?.id ?? "unknown";
        instrument(state);
        const client = state?.client;
        if (client && (typeof client === "object" || typeof client === "function")) activeClients.add(client);
        const clientInstanceId = getClientId(client);
        const dstermSessionId = state?.transport?.dstermSessionId ?? null;
        const stateKey = `${id}::${state?.rootUri ?? ""}::${clientInstanceId ?? "unknown"}`;
        active.add(stateKey);
        const stateSnapshot = JSON.stringify({
          clientInstanceId,
          rootUri: state?.rootUri ?? null,
          connected: !!client?.connected,
          provider: client?.serverCapabilities?.inlayHintProvider ?? null,
          dstermSessionId,
          transportKind: dstermSessionId ? "dsterm" : "unknown",
          builtinInlayHintsEnabled: state?.server?.clientConfig?.builtinExtensions?.inlayHints === true,
        });
        if (lastStates.get(stateKey) !== stateSnapshot) {
          lastStates.set(stateKey, stateSnapshot);
          logs.info("lsp", "client state changed", { serverId: id, stateKey, ...JSON.parse(stateSnapshot) });
        }
      }
      for (const [client, record] of wrappedClients) {
        if (!activeClients.has(client)) {
          try { if (client.request === record.wrapped) client.request = record.original; } catch { /* disposed */ }
          wrappedClients.delete(client);
          logs.info("lsp", "detached diagnostics from removed client", {
            connected: !!client.connected,
          });
        }
      }
      for (const stateKey of [...lastStates.keys()]) if (!active.has(stateKey)) {
        lastStates.delete(stateKey);
        logs.info("lsp", "client no longer active", stateKey);
      }
    } catch (error) { logs.error("lsp", "client scan failed", error); }

    const current = snapshot();
    const activeDartClients = states
      .filter((state: any) => state?.server?.id === "dart-termux")
      .map((state: any) => ({
        clientInstanceId: getClientId(state.client),
        rootUri: state.rootUri ?? null,
        connected: !!state.client?.connected,
        provider: state.client?.serverCapabilities?.inlayHintProvider ?? null,
        dstermSessionId: getDstermSessionId(state),
        transportKind: state.transport?.dstermSessionId ? "dsterm" : "unknown",
        builtinInlayHintsEnabled: state.server?.clientConfig?.builtinExtensions?.inlayHints === true,
      }));
    const editorKey = JSON.stringify({
      editorId: current.editorId,
      fileId: current.fileId,
      fileUri: current.fileUri,
      viewConnected: current.viewConnected,
    });
    if (editorKey !== lastEditorKey) {
      lastEditorKey = editorKey;
      logs.info("editor", "active editor changed", {
        ...current,
        activeDartClients,
      });
    }
  };

  let observer: MutationObserver | null = null;
  const observeDom = () => {
    const target = document.body ?? document.documentElement;
    if (!target || typeof MutationObserver === "undefined") {
      logs.warn("inlay-dom", "MutationObserver unavailable; DOM lifecycle diagnostics disabled");
      return;
    }
    observer = new MutationObserver((records) => {
      let added = 0;
      let removed = 0;
      let activeAdded = 0;
      let activeRemoved = 0;
      const activeRoot = getEditorManager()?.editor?.dom as HTMLElement | undefined;
      for (const record of records) {
        for (const node of Array.from(record.addedNodes)) {
          const count = countHintNodes(node);
          added += count;
          if (count && (activeRoot?.contains(node) || activeRoot?.contains(record.target))) activeAdded += count;
        }
        for (const node of Array.from(record.removedNodes)) {
          const count = countHintNodes(node);
          removed += count;
          if (count && (activeRoot?.contains(record.target) || record.target === activeRoot)) activeRemoved += count;
        }
      }
      if (added || removed) {
        const current = snapshot();
        logs.info("inlay-dom", "hint DOM mutation", {
          added, removed, activeAdded, activeRemoved,
          activeHintCount: current.activeHintCount,
          editor: current,
        });
      }
    });
    observer.observe(target, { childList: true, subtree: true });
    logs.info("inlay-dom", "DOM observer attached", { target: target.tagName });
  };

  const originalGetExtensionsForFile = manager.getExtensionsForFile;
  let wrappedGetExtensionsForFile: ((...args: any[]) => any) | null = null;
  if (typeof originalGetExtensionsForFile === "function") {
    wrappedGetExtensionsForFile = async function(this: any, ...args: any[]) {
      const result = await originalGetExtensionsForFile.apply(this, args);
      // Acode has completed ClientState creation here but has not yet applied
      // the returned CodeMirror extensions. Instrument before native Inlay
      // Hints can issue its first request.
      scan();
      return result;
    };
    try {
      manager.getExtensionsForFile = wrappedGetExtensionsForFile;
      logs.info("lsp", "hooked clientManager.getExtensionsForFile for pre-extension instrumentation");
    } catch (error) {
      wrappedGetExtensionsForFile = null;
      logs.warn("lsp", "could not hook getExtensionsForFile; using lifecycle polling", error);
    }
  }

  const editorManager = getEditorManager();
  const onEditorLifecycle = () => scan();
  editorManager?.on?.("switch-file", onEditorLifecycle);
  editorManager?.on?.("file-loaded", onEditorLifecycle);

  scan();
  observeDom();
  const timer = setInterval(scan, 100);
  logs.info("lsp", "continuous LSP diagnostics enabled; scanning every 100ms and on editor lifecycle events");

  return () => {
    stopped = true;
    clearInterval(timer);
    if (wrappedGetExtensionsForFile && manager.getExtensionsForFile === wrappedGetExtensionsForFile) {
      manager.getExtensionsForFile = originalGetExtensionsForFile;
    }
    editorManager?.off?.("switch-file", onEditorLifecycle);
    editorManager?.off?.("file-loaded", onEditorLifecycle);
    observer?.disconnect();
    observer = null;
    for (const { client, original, wrapped } of wrappedClients.values()) {
      try { if (client.request === wrapped) client.request = original; } catch { /* disposed */ }
    }
    wrappedClients.clear();
    logs.info("lsp", "continuous diagnostics stopped; original request methods restored");
  };
}
