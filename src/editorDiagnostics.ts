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
    pinned: typeof file.pinned === "boolean" ? file.pinned : null,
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
  const active = manager?.activeFile;
  return {
    activeFile: describeFile(active),
    openFileCount: files.length,
    openFiles: files.map(describeFile).filter(Boolean),
    activePaneId: manager?.activePane?.id == null ? null : String(manager.activePane.id),
  };
}

/**
 * Observe documented EditorManager and EditorFile lifecycle events.
 * Never records document contents or arbitrary event payloads.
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

  const logState = (event: string, file?: any, extra?: Record<string, unknown>) => {
    logs.info("editor-event", event, {
      file: describeFile(file ?? manager.activeFile),
      ...describeTabs(manager),
      ...extra,
    });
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
      const listener: Listener = (...args) => {
        if (stopped) return;
        logState(label, file, event === "change" ? { changeEvent: true } : undefined);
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
        try { source.off?.(event, listener); } catch { /* A file may already be disposed. */ }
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
  logState("editor lifecycle diagnostics started", manager.activeFile, {
    eventSource: "EditorManager",
    managerEvents: events.map(([event]) => event),
    initialFileCount: initialFiles.length,
  });

  return () => {
    stopped = true;
    for (const { event, listener } of managerListeners) {
      try { manager.off?.(event, listener); } catch { /* Manager may already be disposed. */ }
    }
    managerListeners.length = 0;
    for (const file of [...knownFiles]) detachFile(file);
    logs.info("editor-event", "EditorManager and EditorFile listeners removed");
  };
}
