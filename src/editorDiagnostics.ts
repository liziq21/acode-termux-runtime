import type { DebugConsole } from "./debugConsole";

type Listener = (...args: any[]) => void;
type EventSource = {
  on?: (event: string, listener: Listener) => void;
  off?: (event: string, listener: Listener) => void;
};

function getManager(): any {
  return (globalThis as any).editorManager ?? null;
}

function describeFile(file: any): Record<string, unknown> | null {
  if (!file || typeof file !== "object") return null;
  return {
    id: file.id == null ? null : String(file.id),
    filename: typeof file.filename === "string" ? file.filename : typeof file.name === "string" ? file.name : null,
    uri: typeof file.uri === "string" ? file.uri : null,
    type: typeof file.type === "string" ? file.type : null,
    loaded: typeof file.loaded === "boolean" ? file.loaded : null,
    loading: typeof file.loading === "boolean" ? file.loading : null,
    paneId: file.paneId == null ? null : String(file.paneId),
  };
}

function findFile(args: any[]): any | null {
  for (const value of args) {
    if (!value || typeof value !== "object") continue;
    if ("id" in value || "uri" in value || "filename" in value) return value;
    if (value.file && typeof value.file === "object") return value.file;
  }
  return null;
}

function describeTabs(manager: any): Record<string, unknown> {
  const files = Array.isArray(manager?.files) ? manager.files : [];
  return {
    activeFile: describeFile(manager?.activeFile),
    openFileCount: files.length,
    openFiles: files.map(describeFile).filter(Boolean),
    activePaneId: manager?.activePane?.id == null ? null : String(manager.activePane.id),
  };
}

function describeView(view: any): Record<string, unknown> {
  const state = view?.state;
  return {
    hasView: !!view,
    viewConnected: !!view?.dom?.isConnected,
    docLength: typeof state?.doc?.length === "number" ? state.doc.length : null,
    docLines: typeof state?.doc?.lines === "number" ? state.doc.lines : null,
    selectionCount: state?.selection?.ranges?.length ?? null,
  };
}

/**
 * Observe EditorManager/EditorFile lifecycle and the active CodeMirror view's
 * public methods/DOM scroll. Never records document contents or transaction data.
 */
export function startEditorDiagnostics(logs: DebugConsole): () => void {
  const manager = getManager() as (EventSource & any) | null;
  if (!manager || typeof manager.on !== "function") {
    logs.warn("editor-events", "EditorManager event API unavailable; using active-editor polling only");
    return () => {};
  }

  const managerListeners: Array<{ event: string; listener: Listener }> = [];
  const fileListeners = new Map<object, Array<{ event: string; listener: Listener }>>();
  const knownFiles = new Set<object>();
  let stopped = false;
  let trackedView: any = null;
  let originalSetState: any = null;
  let wrappedSetState: any = null;
  let originalDispatch: any = null;
  let wrappedDispatch: any = null;
  let scrollListener: (() => void) | null = null;
  let nextViewId = 1;
  const viewIds = new WeakMap<object, number>();

  const logState = (event: string, file?: any, extra?: Record<string, unknown>) => {
    logs.info("editor-event", event, {
      file: describeFile(file ?? manager.activeFile),
      ...describeTabs(manager),
      ...extra,
    });
  };

  const detachView = () => {
    if (!trackedView) return;
    try {
      if (wrappedSetState && trackedView.setState === wrappedSetState) trackedView.setState = originalSetState;
      if (wrappedDispatch && trackedView.dispatch === wrappedDispatch) trackedView.dispatch = originalDispatch;
      if (scrollListener && trackedView.dom) trackedView.dom.removeEventListener("scroll", scrollListener, true);
    } catch { /* The editor may already be disposed. */ }
    trackedView = null;
    originalSetState = wrappedSetState = originalDispatch = wrappedDispatch = null;
    scrollListener = null;
  };

  const attachView = (view: any, reason: string) => {
    if (!view || (typeof view !== "object" && typeof view !== "function") || view === trackedView) return;
    detachView();
    trackedView = view;
    const viewId = viewIds.get(view) ?? nextViewId++;
    viewIds.set(view, viewId);
    logs.info("editor-view", "active CodeMirror view attached", {
      viewId, reason, file: describeFile(manager.activeFile), state: describeView(view),
      setStateType: typeof view.setState, dispatchType: typeof view.dispatch,
    });

    if (typeof view.setState === "function") {
      originalSetState = view.setState;
      wrappedSetState = function(this: any, nextState: any, ...args: any[]) {
        const before = describeView(this);
        const next = {
          docLength: typeof nextState?.doc?.length === "number" ? nextState.doc.length : null,
          docLines: typeof nextState?.doc?.lines === "number" ? nextState.doc.lines : null,
        };
        logs.info("editor-view", "EditorView.setState called (EditorState restore/reset boundary)", {
          viewId, file: describeFile(manager.activeFile), before, next,
        });
        const result = originalSetState.call(this, nextState, ...args);
        logs.info("editor-view", "EditorView.setState completed", {
          viewId, file: describeFile(manager.activeFile), after: describeView(this),
        });
        return result;
      };
      try { view.setState = wrappedSetState; } catch { wrappedSetState = null; }
    }

    if (typeof view.dispatch === "function") {
      originalDispatch = view.dispatch;
      wrappedDispatch = function(this: any, ...args: any[]) {
        const before = describeView(this);
        const first = args[0];
        const specs = Array.isArray(first) ? first : [first];
        const summary = specs.slice(0, 8).map((spec: any) => ({
          kind: spec?.constructor?.name ?? typeof spec,
          hasEffects: !!spec?.effects,
          effectCount: Array.isArray(spec?.effects) ? spec.effects.length : spec?.effects ? 1 : 0,
          hasChanges: !!spec?.changes,
          hasSelection: !!spec?.selection,
        }));
        const result = originalDispatch.apply(this, args);
        // Focus on effect-bearing transactions (including compartment reconfiguration)
        // rather than logging every keystroke/document transaction.
        if (summary.some((item: any) => item.effectCount > 0)) {
          logs.info("editor-view", "EditorView.dispatch with effects observed", {
            viewId, file: describeFile(manager.activeFile), before, after: describeView(this),
            transactionCount: specs.length, transactions: summary,
          });
        }
        return result;
      };
      try { view.dispatch = wrappedDispatch; } catch { wrappedDispatch = null; }
    }

    if (view.dom?.addEventListener) {
      scrollListener = () => logs.info("editor-view", "editor DOM scroll", {
        viewId, file: describeFile(manager.activeFile),
        scrollTop: view.scrollDOM?.scrollTop ?? null,
        viewport: view.viewport ? { from: view.viewport.from, to: view.viewport.to } : null,
      });
      view.dom.addEventListener("scroll", scrollListener, { capture: true, passive: true });
    }
  };

  const attachFile = (file: any, reason: string) => {
    if (!file || typeof file !== "object" || knownFiles.has(file)) return;
    knownFiles.add(file);
    const source = file as EventSource;
    if (typeof source.on !== "function") {
      logState("file observed without EditorFile event API", file, { reason });
      return;
    }
    const listeners: Array<{ event: string; listener: Listener }> = [];
    const bind = (event: string, label = event) => {
      const listener: Listener = () => {
        if (stopped) return;
        logState(label, file);
        if (event === "close") detachFile(file);
      };
      source.on!(event, listener);
      listeners.push({ event, listener });
    };
    for (const event of ["loadStart", "load", "loadEnd", "loadError", "focus", "blur", "close", "rename", "save", "changeMode"]) {
      bind(event, `file ${event}`);
    }
    fileListeners.set(file, listeners);
    logState("file event listeners attached", file, { reason });
  };

  const detachFile = (file: any) => {
    const listeners = fileListeners.get(file);
    if (listeners) {
      const source = file as EventSource;
      for (const { event, listener } of listeners) {
        try { source.off?.(event, listener); } catch { /* disposed */ }
      }
      fileListeners.delete(file);
    }
    knownFiles.delete(file);
  };

  const bindManager = (event: string, label = event) => {
    const listener: Listener = (...args) => {
      if (stopped) return;
      const file = findFile(args);
      if (file) attachFile(file, `manager:${event}`);
      logState(label, file ?? undefined, {
        eventArgs: args.slice(0, 2).map((arg) =>
          arg && typeof arg === "object" ? describeFile(arg) ?? (typeof arg.type === "string" ? { type: arg.type } : "[object]") : arg
        ),
      });
      if (event === "remove-file" && file) detachFile(file);
    };
    manager.on!(event, listener);
    managerListeners.push({ event, listener });
  };

  const events: Array<[string, string?]> = [
    ["switch-file", "tab activated / file switched"],
    ["new-file", "file opened / tab created"],
    ["remove-file", "file closed / removed"],
    ["file-loaded", "file loaded"],
    ["init-open-file-list", "open tab list initialized"],
    ["rename-file", "file renamed"],
    ["save-file", "file saved"],
    ["file-content-changed", "file content changed"],
    ["add-folder", "workspace folder added"],
    ["remove-folder", "workspace folder removed"],
    ["update-folder", "workspace folder updated"],
    ["update", "editor manager update"],
  ];
  for (const [event, label] of events) bindManager(event, label);

  const initialFiles = Array.isArray(manager.files) ? manager.files.slice() : [];
  for (const file of initialFiles) attachFile(file, "initial editorManager.files");
  attachView(manager.editor, "initial active editor");
  const viewTimer = setInterval(() => {
    if (stopped) return;
    const current = manager.editor;
    if (current !== trackedView) attachView(current, "EditorManager.editor identity changed");
  }, 100);
  logState("editor lifecycle diagnostics started", manager.activeFile, {
    eventSource: "EditorManager",
    managerEvents: events.map(([event]) => event),
    initialFileCount: initialFiles.length,
  });

  return () => {
    stopped = true;
    clearInterval(viewTimer);
    detachView();
    for (const { event, listener } of managerListeners) {
      try { manager.off?.(event, listener); } catch { /* disposed */ }
    }
    managerListeners.length = 0;
    for (const file of [...knownFiles]) detachFile(file);
    logs.info("editor-event", "EditorManager, EditorFile and active editor listeners removed");
  };
}
