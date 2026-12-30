import type { DebugConsole } from "./debugConsole";
import { getTermuxDocumentUri } from "./termuxRuntime";

type TextPosition = { line: number; character: number };
type TextEdit = { range: { start: TextPosition; end: TextPosition }; newText: string };
type EditorFile = { type?: string; filename?: string; name?: string; uri?: string };
type EditorView = {
  state: { doc: { toString(): string; lines: number; line(number: number): { from: number; length: number } } };
  dispatch(transaction: { changes: Array<{ from: number; to: number; insert: string }> }): void;
};
type LspApi = Acode.LspApi;
type FormattingClient = {
  serverCapabilities?: { documentFormattingProvider?: unknown };
  request?: (method: string, params: unknown) => Promise<unknown>;
};
type FormatterApi = {
  registerFormatter(id: string, extensions: string[], format: () => Promise<void>, displayName: string): void;
  unregisterFormatter(id: string): void;
};

const DART_SERVER_ID = "dart-termux";
const FORMAT_TIMEOUT_MS = 8_000;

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

async function withTimeout<T>(promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`Dart formatting timed out after ${FORMAT_TIMEOUT_MS} ms.`)),
          FORMAT_TIMEOUT_MS,
        );
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function formatActiveDartFile(lsp: LspApi, logs: DebugConsole): Promise<void> {
  const manager = (globalThis as any).editorManager;
  const file = manager?.activeFile as EditorFile | undefined;
  const view = manager?.editor as EditorView | undefined;
  if (!isDartFile(file) || !view?.state?.doc || typeof view.dispatch !== "function") {
    throw new Error("The active editor is not a ready Dart file.");
  }

  const uri = getTermuxDocumentUri(file.uri);
  if (!uri) throw new Error("The active Dart file is outside the configured Termux workspace.");

  const state = lsp.clientManager?.getActiveClients?.().find((candidate: any) => {
    const client = candidate?.client as FormattingClient | undefined;
    return candidate?.server?.id?.toLowerCase() === DART_SERVER_ID &&
      !!client?.serverCapabilities?.documentFormattingProvider &&
      typeof client.request === "function";
  });
  const client = state?.client as FormattingClient | undefined;
  if (!client?.request) {
    throw new Error("The Termux Dart Analysis Server is not ready for document formatting.");
  }

  const originalDocument = view.state.doc.toString();
  const result = await withTimeout(client.request("textDocument/formatting", {
    textDocument: { uri },
    options: { tabSize: 2, insertSpaces: true },
  }));

  if (manager.activeFile !== file || manager.editor !== view) {
    throw new Error("Discarded stale Dart formatting response because the active editor changed.");
  }
  if (view.state.doc.toString() !== originalDocument) {
    throw new Error("Discarded stale Dart formatting response because the document changed.");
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
}

export function registerDartFormatter(pluginId: string, lsp: LspApi, logs: DebugConsole): () => void {
  const api = (globalThis as any).acode as FormatterApi | undefined;
  if (!api || typeof api.registerFormatter !== "function" ||
      typeof api.unregisterFormatter !== "function") {
    throw new Error("Acode Formatter API is unavailable; cannot register Dart formatting.");
  }

  api.registerFormatter(pluginId, ["dart"], () => formatActiveDartFile(lsp, logs), "Dart (DSTerm)");
  logs.info("dart-formatter", "Registered Acode Dart formatter", { extensions: ["dart"] });

  let registered = true;
  return () => {
    if (!registered) return;
    registered = false;
    api.unregisterFormatter(pluginId);
    logs.info("dart-formatter", "Unregistered Acode Dart formatter");
  };
}
