import type { DebugConsole } from "./debugConsole";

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

/**
 * Passive Inlay Hints diagnostics.
 *
 * Do not wrap LSPClient.request(), ClientManager.getExtensionsForFile(), or
 * the native Inlay Hints extension lifecycle. The plugin must observe Acode's
 * existing implementation without changing request timing or response values.
 */
export function startInlayHintsDiagnostics(lspApi: unknown, logs: DebugConsole): () => void {
  const manager = (lspApi as any)?.clientManager;
  const lastStates = new Map<string, string>();
  const editorIds = new WeakMap<object, number>();
  const clientIds = new WeakMap<object, number>();
  let nextEditorId = 1;
  let nextClientId = 1;
  let lastEditorKey = "";
  let stopped = false;

  const getClientId = (client: any): number | null => {
    if (!client || (typeof client !== "object" && typeof client !== "function")) return null;
    let id = clientIds.get(client);
    if (id === undefined) {
      id = nextClientId++;
      clientIds.set(client, id);
    }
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

  const snapshot = () => getEditorSnapshot(editorIds, () => nextEditorId++);

  if (!manager?.getActiveClients) {
    logs.error("lsp", "clientManager.getActiveClients() unavailable; passive diagnostics disabled");
    return () => {};
  }

  const scan = () => {
    if (stopped) return;
    let states: any[] = [];
    try {
      states = manager.getActiveClients() ?? [];
      const active = new Set<string>();
      for (const state of states) {
        const id = state?.server?.id ?? "unknown";
        const client = state?.client;
        const clientInstanceId = getClientId(client);
        const dstermSessionId = getDstermSessionId(state);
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
      for (const stateKey of [...lastStates.keys()]) {
        if (!active.has(stateKey)) {
          lastStates.delete(stateKey);
          logs.info("lsp", "client no longer active", stateKey);
        }
      }
    } catch (error) {
      logs.error("lsp", "client scan failed", error);
    }

    const current = snapshot();
    const activeDartClients = states
      .filter((state: any) => state?.server?.id === "dart-termux")
      .map((state: any) => ({
        clientInstanceId: getClientId(state.client),
        rootUri: state.rootUri ?? null,
        connected: !!state.client?.connected,
        provider: state.client?.serverCapabilities?.inlayHintProvider ?? null,
        dstermSessionId: getDstermSessionId(state),
        transportKind: getDstermSessionId(state) ? "dsterm" : "unknown",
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
      logs.info("editor", "active editor changed", { ...current, activeDartClients });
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

  const editorManager = getEditorManager();
  const onEditorLifecycle = () => scan();
  editorManager?.on?.("switch-file", onEditorLifecycle);
  editorManager?.on?.("file-loaded", onEditorLifecycle);

  scan();
  observeDom();
  const timer = setInterval(scan, 500);
  logs.info("lsp", "passive Inlay Hints diagnostics enabled; no LSP request or extension-manager hooks installed");

  return () => {
    stopped = true;
    clearInterval(timer);
    editorManager?.off?.("switch-file", onEditorLifecycle);
    editorManager?.off?.("file-loaded", onEditorLifecycle);
    observer?.disconnect();
    observer = null;
    logs.info("lsp", "passive Inlay Hints diagnostics stopped");
  };
}
