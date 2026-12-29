import type { DebugConsole } from "./debugConsole";
import { getTermuxDocumentUri } from "./termuxRuntime";

type Listener = (...args: any[]) => void;
type TextPosition = { line: number; character: number };
type TextEdit = { range: { start: TextPosition; end: TextPosition }; newText: string };
type SaveMethod = "save" | "saveAs";
type SaveableFile = {
  id?: string; type?: string; filename?: string; name?: string; uri?: string;
  loaded?: boolean; loading?: boolean;
  save?: (...args: any[]) => Promise<boolean>;
  saveAs?: (...args: any[]) => Promise<boolean>;
  on?: (event: string, listener: Listener) => void;
  off?: (event: string, listener: Listener) => void;
};
type LspClientApi = { clientManager?: { getActiveClients?: () => any[] } };
type EditorViewLike = {
  state: { doc: { toString(): string; lines: number; line(number: number): { from: number; to: number; length: number } } };
  dispatch: (transaction: { changes: Array<{ from: number; to: number; insert: string }> }) => void;
};

const DART_SERVER_ID = "dart-termux";
const FORMATTING_TIMEOUT_MS = 8000;
let formatOnSaveEnabled = true;

export function setFormatOnSaveEnabled(enabled: boolean): void {
  formatOnSaveEnabled = enabled;
}

function isDartFile(file: SaveableFile): boolean {
  if (file.type && file.type !== "editor") return false;
  return [file.filename, file.name, file.uri].some(value =>
    typeof value === "string" && /\.dart(?:$|[?#])/i.test(value));
}

function getEditorView(manager: any, file: SaveableFile): EditorViewLike | null {
  try {
    const paneView = manager?.getFilePane?.(file)?.editor;
    if (paneView?.state?.doc && typeof paneView.dispatch === "function") return paneView;
  } catch { /* Fall back to the active pane's documented editor property. */ }
  if (manager?.activeFile === file && manager?.editor?.state?.doc &&
      typeof manager.editor.dispatch === "function") return manager.editor as EditorViewLike;
  return null;
}

function positionToOffset(doc: EditorViewLike["state"]["doc"], position: TextPosition): number | null {
  if (!Number.isInteger(position?.line) || !Number.isInteger(position?.character) ||
      position.line < 0 || position.line >= doc.lines || position.character < 0) return null;
  const line = doc.line(position.line + 1);
  if (position.character > line.length) return null;
  return line.from + position.character;
}

function applyTextEdits(view: EditorViewLike, edits: TextEdit[]): void {
  if (!Array.isArray(edits) || edits.length === 0) return;
  const doc = view.state.doc;
  const changes = edits.map(edit => {
    if (!edit || typeof edit.newText !== "string" || !edit.range) return null;
    const from = positionToOffset(doc, edit.range.start);
    const to = positionToOffset(doc, edit.range.end);
    if (from === null || to === null || to < from) return null;
    return { from, to, insert: edit.newText };
  });
  if (changes.some(change => change === null)) throw new Error("Dart formatter returned an invalid TextEdit range.");
  const sorted = (changes as Array<{ from: number; to: number; insert: string }>)
    .sort((a, b) => a.from - b.from || a.to - b.to);
  for (let index = 1; index < sorted.length; index++) {
    if (sorted[index].from < sorted[index - 1].to) {
      throw new Error("Dart formatter returned overlapping TextEdits.");
    }
  }
  view.dispatch({ changes: sorted });
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Dart formatting timed out after ${timeoutMs} ms.`)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function formatDartFile(file: SaveableFile, lsp: LspClientApi, logs: DebugConsole): Promise<void> {
  if (!formatOnSaveEnabled || !isDartFile(file) || file.loaded === false || file.loading === true) return;
  const manager = (globalThis as any).editorManager;
  const view = getEditorView(manager, file);
  const uri = getTermuxDocumentUri(file.uri);
  if (!view || !uri) {
    logs.debug("format-on-save", "Skipped: no active CodeMirror view or Termux document URI", {
      filename: file.filename ?? file.name ?? null, hasView: !!view, hasUri: !!uri,
    });
    return;
  }

  const clients = lsp.clientManager?.getActiveClients?.() ?? [];
  const state = clients.find((candidate: any) =>
    String(candidate?.server?.id ?? "").toLowerCase() === DART_SERVER_ID &&
    candidate?.client?.serverCapabilities?.documentFormattingProvider &&
    typeof candidate?.client?.request === "function");
  if (!state) {
    logs.debug("format-on-save", "Skipped: Dart LSP formatting provider is not ready", { uri });
    return;
  }

  const originalDocument = view.state.doc.toString();
  // Dart-Code's recommended Dart settings use two-space indentation.
  const edits = await withTimeout(
    state.client.request("textDocument/formatting", {
      textDocument: { uri }, options: { tabSize: 2, insertSpaces: true },
    }) as Promise<TextEdit[] | null>,
    FORMATTING_TIMEOUT_MS,
  );

  const currentView = getEditorView(manager, file);
  if (currentView !== view) {
    logs.debug("format-on-save", "Skipped stale formatting response: editor view changed", { uri });
    return;
  }
  if (view.state.doc.toString() !== originalDocument) {
    logs.warn("format-on-save", "Skipped stale formatting response: document changed while formatting", { uri });
    return;
  }
  if (!edits?.length) {
    logs.debug("format-on-save", "Dart formatter reported no changes", { uri });
    return;
  }

  applyTextEdits(view, edits);
  logs.info("format-on-save", "Dart document formatted before save", {
    filename: file.filename ?? file.name ?? null, editCount: edits.length, uri,
  });
}

type FilePatch = {
  methods: Partial<Record<SaveMethod, { original: (...args: any[]) => Promise<boolean>; wrapped: (...args: any[]) => Promise<boolean> }>>;
  closeListener: Listener;
};

export function startFormatOnSave(lsp: LspClientApi, logs: DebugConsole): () => void {
  const manager = (globalThis as any).editorManager;
  if (!manager || typeof manager.on !== "function") {
    logs.warn("format-on-save", "EditorManager event API unavailable; automatic formatting is disabled");
    return () => {};
  }

  const patches = new Map<SaveableFile, FilePatch>();
  const pendingSaves = new WeakMap<SaveableFile, Promise<boolean>>();

  const detachFile = (file: SaveableFile) => {
    const patch = patches.get(file);
    if (!patch) return;
    for (const method of ["save", "saveAs"] as SaveMethod[]) {
      const entry = patch.methods[method];
      if (entry && file[method] === entry.wrapped) file[method] = entry.original;
    }
    file.off?.("close", patch.closeListener);
    patches.delete(file);
  };

  const attachFile = (file: SaveableFile | null | undefined) => {
    if (!file || patches.has(file) || file.type !== "editor") return;
    const methods: FilePatch["methods"] = {};
    for (const method of ["save", "saveAs"] as SaveMethod[]) {
      const original = file[method];
      if (typeof original !== "function") continue;
      const wrapped = function(this: SaveableFile, ...args: any[]): Promise<boolean> {
        const existing = pendingSaves.get(file);
        if (existing) return existing;
        const operation = (async () => {
          try {
            await formatDartFile(file, lsp, logs);
          } catch (error) {
            // Formatting must never prevent the user's original save.
            logs.warn("format-on-save", "Formatting failed; continuing with the normal save", {
              filename: file.filename ?? file.name ?? null,
              error: error instanceof Error ? error.message : String(error),
            });
          }
          return original.apply(this, args);
        })();
        pendingSaves.set(file, operation);
        void operation.finally(() => {
          if (pendingSaves.get(file) === operation) pendingSaves.delete(file);
        }).catch(() => {});
        return operation;
      };
      methods[method] = { original, wrapped };
      file[method] = wrapped;
    }
    const closeListener = () => detachFile(file);
    file.on?.("close", closeListener);
    patches.set(file, { methods, closeListener });
  };

  const onNewFile: Listener = (file: SaveableFile) => attachFile(file);
  const onFileLoaded: Listener = (file: SaveableFile) => attachFile(file);
  const onSwitchFile: Listener = () => {
    for (const file of Array.isArray(manager.files) ? manager.files : []) attachFile(file);
  };
  manager.on("new-file", onNewFile);
  manager.on("file-loaded", onFileLoaded);
  manager.on("switch-file", onSwitchFile);
  for (const file of Array.isArray(manager.files) ? manager.files : []) attachFile(file);

  logs.info("format-on-save", "Dart format-on-save hook installed", {
    enabled: formatOnSaveEnabled, existingFiles: patches.size,
  });

  return () => {
    manager.off?.("new-file", onNewFile);
    manager.off?.("file-loaded", onFileLoaded);
    manager.off?.("switch-file", onSwitchFile);
    for (const file of [...patches.keys()]) detachFile(file);
    logs.info("format-on-save", "Dart format-on-save hooks removed");
  };
}
