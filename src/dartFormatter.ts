import type { DebugConsole } from "./debugConsole";
import { getTermuxDocumentUri } from "./termuxRuntime";

type TextPosition = { line: number; character: number };
type TextEdit = { range: { start: TextPosition; end: TextPosition }; newText: string };
type EditorFile = {
  type?: string;
  filename?: string;
  name?: string;
  uri?: string;
  loaded?: boolean;
  loading?: boolean;
  on?: (event: "change", listener: () => void) => void;
  off?: (event: "change", listener: () => void) => void;
};
type EditorView = {
  state: { doc: { toString(): string; lines: number; line(number: number): { from: number; length: number } } };
  dispatch(transaction: { changes: Array<{ from: number; to: number; insert: string }> }): void;
};
type LspApi = Acode.LspApi;
type FormattingClient = {
  connected?: boolean;
  serverCapabilities?: { documentFormattingProvider?: unknown };
  request?: (method: string, params: unknown) => Promise<unknown>;
};
type FormatterApi = {
  registerFormatter(id: string, extensions: string[], format: () => Promise<void>, displayName: string): void;
  unregisterFormatter(id: string): void;
};
type PendingFormat = { cancel: () => void };

const DART_SERVER_ID = "dart-termux";
// A save should not wait for a slow or unresponsive language server.
const FORMAT_TIMEOUT_MS = 3_000;
const CANCELLED = Symbol("dart-format-cancelled");
const TIMED_OUT = Symbol("dart-format-timeout");
const pendingFormats = new WeakMap<object, PendingFormat>();

function isDartFile(file: EditorFile | null | undefined): file is EditorFile & { uri: string } {
  if (!file || file.type !== "editor" || typeof file.uri !== "string") return false;
  return /\.dart(?:$|[?#])/i.test(file.filename ?? file.name ?? file.uri) ||
    /\.dart(?:$|[?#])/i.test(file.uri);
}

function positionToOffset(doc: EditorView["state"]["doc"], position: TextPosition): number | null {
  if (!Number.isInteger(position?.line) || !Number.isInteger(position?.character) ||
      position.line < 0 || position.line >= doc.lines || position.character < 0) return null;
  const line = doc.line(position.line + 1);
  return position.character <= line.length ? line.from + position.character : null;
}

function applyTextEdits(view: EditorView, edits: TextEdit[]): void {
  const doc = view.state.doc;
  const changes = edits.map(edit => {
    if (!edit || typeof edit.newText !== "string" || !edit.range) {
      throw new Error("Dart formatter returned an invalid TextEdit.");
    }
    const from = positionToOffset(doc, edit.range.start);
    const to = positionToOffset(doc, edit.range.end);
    if (from === null || to === null || to < from) {
      throw new Error("Dart formatter returned an invalid TextEdit range.");
    }
    return { from, to, insert: edit.newText };
  }).sort((a, b) => a.from - b.from || a.to - b.to);

  for (let index = 1; index < changes.length; index++) {
    if (changes[index].from < changes[index - 1].to) {
      throw new Error("Dart formatter returned overlapping TextEdits.");
    }
  }
  if (changes.length) view.dispatch({ changes });
}

function findReadyFormattingClient(lsp: LspApi): FormattingClient | null {
  const state = lsp.clientManager?.getActiveClients?.().find((candidate: any) => {
    const client = candidate?.client as FormattingClient | undefined;
    return String(candidate?.server?.id ?? "").toLowerCase() === DART_SERVER_ID &&
      client?.connected === true &&
      !!client.serverCapabilities?.documentFormattingProvider &&
      typeof client.request === "function";
  });
  return (state?.client as FormattingClient | undefined) ?? null;
}

async function formatActiveDartFile(lsp: LspApi, logs: DebugConsole): Promise<void> {
  const manager = (globalThis as any).editorManager;
  const file = manager?.activeFile as EditorFile | undefined;
  const view = manager?.editor as EditorView | undefined;

  // Acode awaits the formatter before writing the file. Never wait for LSP
  // startup: if the editor or document is not ready, let the save proceed.
  if (!isDartFile(file) || file.loaded !== true || file.loading === true ||
      !view?.state?.doc || typeof view.dispatch !== "function") {
    logs.debug("dart-formatter", "Skipped formatting because the Dart editor is not ready");
    return;
  }

  const existing = pendingFormats.get(file);
  if (existing) {
    // A repeated save supersedes the current formatting attempt. Resolve the
    // first save's wait immediately; its late response is never applied.
    existing.cancel();
    logs.debug("dart-formatter", "Skipped duplicate formatting request for a document with a request in flight");
    return;
  }

  const uri = getTermuxDocumentUri(file.uri);
  if (!uri) {
    logs.debug("dart-formatter", "Skipped formatting because the file is outside the Termux workspace");
    return;
  }

  let client: FormattingClient | null;
  try {
    client = findReadyFormattingClient(lsp);
  } catch (error) {
    logs.warn("dart-formatter", "Could not inspect the active Dart LSP client; continuing with an unformatted save", error);
    return;
  }
  if (!client?.request) {
    logs.debug("dart-formatter", "Skipped formatting because the Dart LSP client is not connected and ready");
    return;
  }

  const originalDocument = view.state.doc.toString();
  let resolveCancellation!: (value: typeof CANCELLED) => void;
  const cancellation = new Promise<typeof CANCELLED>(resolve => {
    resolveCancellation = resolve;
  });
  let cancelled = false;
  const pending: PendingFormat = {
    cancel: () => {
      if (cancelled) return;
      cancelled = true;
      resolveCancellation(CANCELLED);
    },
  };
  pendingFormats.set(file, pending);

  const onDocumentChange = () => pending.cancel();
  file.on?.("change", onDocumentChange);

  let timer: ReturnType<typeof setTimeout> | undefined;
  const clearPending = () => {
    if (pendingFormats.get(file) === pending) pendingFormats.delete(file);
    if (timer !== undefined) clearTimeout(timer);
  };

  // Keep the per-document in-flight guard until the request settles or reaches
  // its own deadline, even if a repeated save cancels this callback's wait.
  const request = Promise.resolve().then(() => client!.request!("textDocument/formatting", {
    textDocument: { uri },
    options: { tabSize: 2, insertSpaces: true },
  }));
  void request.then(clearPending, clearPending);

  const timeout = new Promise<typeof TIMED_OUT>(resolve => {
    timer = setTimeout(() => {
      clearPending();
      resolve(TIMED_OUT);
    }, FORMAT_TIMEOUT_MS);
  });

  try {
    const result = await Promise.race([request, cancellation, timeout]);
    if (result === CANCELLED) {
      logs.debug("dart-formatter", "Cancelled formatting because the document changed or another save was requested");
      return;
    }
    if (result === TIMED_OUT) {
      logs.warn("dart-formatter", "Dart formatting timed out; continuing with an unformatted save", {
        timeoutMs: FORMAT_TIMEOUT_MS,
      });
      return;
    }

    if (manager.activeFile !== file || manager.editor !== view) {
      logs.debug("dart-formatter", "Discarded formatting response because the active editor changed");
      return;
    }
    if (view.state.doc.toString() !== originalDocument) {
      logs.debug("dart-formatter", "Discarded formatting response because the document changed");
      return;
    }
    if (result !== null && !Array.isArray(result)) {
      throw new Error("Dart Analysis Server returned an invalid formatting response.");
    }

    const edits = (result ?? []) as TextEdit[];
    applyTextEdits(view, edits);
    logs.debug("dart-formatter", "Dart document formatted", {
      filename: file.filename ?? file.name ?? null,
      editCount: edits.length,
    });
  } catch (error) {
    // Formatting is best-effort. Do not reject the native formatter callback:
    // Acode must continue with the ordinary file save.
    logs.warn("dart-formatter", "Dart formatting failed; continuing with an unformatted save", error);
  } finally {
    file.off?.("change", onDocumentChange);
  }
}

export function registerDartFormatter(pluginId: string, lsp: LspApi, logs: DebugConsole): () => void {
  const api = (globalThis as any).acode as FormatterApi | undefined;
  if (!api || typeof api.registerFormatter !== "function" ||
      typeof api.unregisterFormatter !== "function") {
    throw new Error("Acode Formatter API is unavailable; cannot register Dart formatting.");
  }

  const format = async (): Promise<void> => {
    try {
      await formatActiveDartFile(lsp, logs);
    } catch (error) {
      // The native save path awaits this callback, so no unexpected formatter
      // failure may escape and turn an ordinary file save into a failed save.
      logs.warn("dart-formatter", "Formatter callback failed unexpectedly; continuing with an unformatted save", error);
    }
  };

  api.registerFormatter(pluginId, ["dart"], format, "Dart (DSTerm)");
  logs.info("dart-formatter", "Registered Acode Dart formatter", { extensions: ["dart"] });

  let registered = true;
  return () => {
    if (!registered) return;
    registered = false;
    api.unregisterFormatter(pluginId);
    logs.info("dart-formatter", "Unregistered Acode Dart formatter");
  };
}
