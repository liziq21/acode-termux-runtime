import type { DebugConsole } from "./debugConsole";
import {
  getDartAnalysisReadiness,
  getTermuxDocumentUri,
  notifyRuntime,
} from "./termuxRuntime";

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
  cancelRequest?: (params: unknown) => void;
};
type FormatterApi = {
  registerFormatter(id: string, extensions: string[], format: () => Promise<void>, displayName: string): void;
  unregisterFormatter(id: string): void;
};
type PendingFormat = { cancel: () => void };

const DART_SERVER_ID = "dart-termux";
// Acode awaits the formatter before saving. Only try formatting after Dart's
// initial analysis is complete and while no analysis pass is running.
const FORMAT_TIMEOUT_MS = 3_000;
const CANCELLED = Symbol("dart-format-cancelled");
const TIMED_OUT = Symbol("dart-format-timeout");
const pendingFormats = new WeakMap<object, PendingFormat>();
const lastSkipNotice = new Map<string, number>();
const SKIP_NOTICE_INTERVAL_MS = 4_000;

function isDartFile(file: EditorFile | null | undefined): file is EditorFile & { uri: string } {
  if (!file || file.type !== "editor" || typeof file.uri !== "string") return false;
  return /\.dart(?:$|[?#])/i.test(file.filename ?? file.name ?? file.uri) ||
    /\.dart(?:$|[?#])/i.test(file.uri);
}

function showSkipNotice(reason: string, message: string): void {
  const now = Date.now();
  const lastShown = lastSkipNotice.get(reason) ?? 0;
  if (now - lastShown < SKIP_NOTICE_INTERVAL_MS) return;
  lastSkipNotice.set(reason, now);
  notifyRuntime(message, 3_500);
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

  if (!isDartFile(file)) return;
  if (file.loaded !== true || file.loading === true || !view?.state?.doc ||
      typeof view.dispatch !== "function") {
    logs.debug("dart-formatter", "Skipped formatting because the Dart editor is not ready");
    showSkipNotice("editor-not-ready", "Dart 编辑器尚未加载完成，本次保存跳过格式化；文件仍会正常保存。");
    return;
  }

  const existing = pendingFormats.get(file);
  if (existing) {
    // Do not queue saves behind a slow request. Ask the server to cancel the
    // old request, release its save callback, and let this save proceed.
    existing.cancel();
    logs.debug("dart-formatter", "Skipped repeated save because a formatting request is still in flight");
    showSkipNotice("request-in-flight", "Dart 格式化请求仍在处理中，本次保存跳过格式化；文件仍会正常保存。");
    return;
  }

  const uri = getTermuxDocumentUri(file.uri);
  if (!uri) {
    logs.debug("dart-formatter", "Skipped formatting because the file is outside the Termux workspace");
    showSkipNotice("outside-termux", "当前 Dart 文件不属于 Termux 工作区，已跳过格式化。");
    return;
  }

  let client: FormattingClient | null;
  try {
    client = findReadyFormattingClient(lsp);
  } catch (error) {
    logs.warn("dart-formatter", "Could not inspect the active Dart LSP client", error);
    showSkipNotice("lsp-inspection-failed", "无法确认 Dart LSP 状态，已跳过本次格式化；文件仍会正常保存。");
    return;
  }
  if (!client?.request) {
    logs.debug("dart-formatter", "Skipped formatting because the Dart LSP client is not connected and ready");
    showSkipNotice("lsp-not-ready", "Dart LSP 尚未就绪，已跳过本次格式化；文件仍会正常保存。");
    return;
  }

  const analysisReadiness = getDartAnalysisReadiness(client as object);
  if (analysisReadiness === "analyzing") {
    logs.debug("dart-formatter", "Skipped formatting while Dart Analysis Server is analyzing");
    showSkipNotice("analysis-running", "Dart Analysis Server 正在分析项目，已跳过本次格式化；文件仍会正常保存。");
    return;
  }
  if (analysisReadiness === "awaiting-initial-analysis") {
    logs.debug("dart-formatter", "Skipped formatting until Dart Analysis Server reports initial analysis completion");
    showSkipNotice("initial-analysis", "Dart LSP 已连接，但首次项目分析尚未完成，已跳过本次格式化；文件仍会正常保存。");
    return;
  }

  const originalDocument = view.state.doc.toString();
  const requestParams = {
    textDocument: { uri },
    options: { tabSize: 2, insertSpaces: true },
  };

  let resolveCancellation!: (value: typeof CANCELLED) => void;
  const cancellation = new Promise<typeof CANCELLED>(resolve => {
    resolveCancellation = resolve;
  });
  let cancelled = false;
  let requestStarted = false;
  let cancellationSent = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const cancelServerRequest = (): void => {
    if (!requestStarted || cancellationSent) return;
    cancellationSent = true;
    try {
      client!.cancelRequest?.(requestParams);
    } catch (error) {
      logs.debug("dart-formatter", "Could not send LSP request cancellation", error);
    }
  };

  const pending: PendingFormat = {
    cancel: () => {
      if (cancelled) return;
      cancelled = true;
      resolveCancellation(CANCELLED);
      cancelServerRequest();
    },
  };
  pendingFormats.set(file, pending);

  let listenerAttached = false;
  const onDocumentChange = () => {
    if (cancelled) return;
    pending.cancel();
    logs.debug("dart-formatter", "Cancelled formatting because the document changed");
    showSkipNotice("document-changed", "格式化期间检测到新的编辑，已取消本次格式化；文件仍会正常保存。");
  };
  if (typeof file.on === "function") {
    file.on("change", onDocumentChange);
    listenerAttached = true;
  }

  const clearPending = (): void => {
    if (pendingFormats.get(file) === pending) pendingFormats.delete(file);
    if (timer !== undefined) clearTimeout(timer);
  };

  // The Acode client has its own request timeout. Keep the per-file guard until
  // that underlying request actually settles, even after our save wait expires.
  const request = Promise.resolve().then(() => {
    if (cancelled) return CANCELLED;
    requestStarted = true;
    return client!.request!("textDocument/formatting", requestParams);
  });
  void request.then(clearPending, clearPending);

  const timeout = new Promise<typeof TIMED_OUT>(resolve => {
    timer = setTimeout(() => {
      cancelServerRequest();
      resolve(TIMED_OUT);
    }, FORMAT_TIMEOUT_MS);
  });

  try {
    const result = await Promise.race([request, cancellation, timeout]);
    if (result === CANCELLED) {
      logs.debug("dart-formatter", "Formatting wait cancelled; ordinary save continues");
      return;
    }
    if (result === TIMED_OUT) {
      logs.warn("dart-formatter", "Dart formatting exceeded the save wait limit; continuing with an unformatted save", {
        timeoutMs: FORMAT_TIMEOUT_MS,
      });
      showSkipNotice("format-timeout", "Dart 格式化响应超过 3 秒，已跳过本次格式化；文件仍会正常保存。");
      return;
    }

    if (manager.activeFile !== file || manager.editor !== view) {
      logs.debug("dart-formatter", "Discarded formatting response because the active editor changed");
      showSkipNotice("editor-switched", "格式化期间切换了文件，已丢弃旧格式化结果；文件仍会正常保存。");
      return;
    }
    if (view.state.doc.toString() !== originalDocument) {
      logs.debug("dart-formatter", "Discarded formatting response because the document changed");
      showSkipNotice("stale-result", "格式化结果对应的是旧文本，已丢弃以保护新编辑内容。");
      return;
    }
    if (result !== null && !Array.isArray(result)) {
      throw new Error("Dart Analysis Server returned an invalid formatting response.");
    }

    // Detach before dispatching formatter edits so our own edit is not treated
    // as a user edit that cancels the operation.
    if (listenerAttached) {
      file.off?.("change", onDocumentChange);
      listenerAttached = false;
    }

    const edits = (result ?? []) as TextEdit[];
    applyTextEdits(view, edits);
    logs.debug("dart-formatter", "Dart document formatted", {
      filename: file.filename ?? file.name ?? null,
      editCount: edits.length,
    });
  } catch (error) {
    logs.warn("dart-formatter", "Dart formatting failed; continuing with an unformatted save", error);
    showSkipNotice("format-failed", "Dart 格式化失败，本次保存不会受影响。");
  } finally {
    if (listenerAttached) file.off?.("change", onDocumentChange);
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
      logs.warn("dart-formatter", "Formatter callback failed unexpectedly; continuing with an unformatted save", error);
      showSkipNotice("callback-failed", "Dart 格式化发生异常，本次保存仍会继续。");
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
