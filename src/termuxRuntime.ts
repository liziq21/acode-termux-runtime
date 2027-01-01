import { DstermClient, getDstermRuntimeOptions } from "./dstermClient";
import { createDstermLspTransport } from "./dstermLspTransport";
import { getUriForPathFromRoot } from "./projectDiscovery";
import { resolveFlutterSdkRootFromPackageConfig } from "./flutterSdkPaths";
import { readWorkspacePackageConfig } from "./packageConfig";
import { createTermuxInlayHintsExtension } from "./inlayHintsRenderer";
import { dartAnalyzerFileTracker } from "./dartAnalyzerFileTracker";
import { createTermuxCodeLensExtension } from "./codeLensRenderer";
import { parseDartLaunchTemplates, parseDartTestLaunchTemplates } from "./dartLaunchConfig";
import { openDstermTerminal } from "./dstermTerminal";
import { createTermuxClosingLabelsExtension } from "./closingLabelsRenderer";
import { createTermuxFlutterUiGuidesExtension, FlutterUiGuidesController } from "./flutterUiGuidesRenderer";
import { createTermuxSemanticTokensExtension } from "./semanticTokensRenderer";
import { DartAnalysisLifecycle } from "./dartAnalysisLifecycle";
import { waitForDartAnalysisComplete } from "./dartAnalysisReadiness";

const TERMUX_RUNTIME_ID = "termux";
const DART_SERVER_ID = "dart-termux";
const flutterUiGuidesController = new FlutterUiGuidesController();

export function setFlutterUiGuidesEnabled(enabled: boolean): void {
  flutterUiGuidesController.configure(enabled === true, flutterUiGuidesController.customTracking);
}

export function setFlutterUiGuidesCustomTracking(enabled: boolean): void {
  flutterUiGuidesController.configure(flutterUiGuidesController.enabled, enabled === true);
}

// Keep the Dart Analysis Server warm while the user temporarily views other files.
// Acode's default client idle grace period is only 15 seconds.
const DART_LSP_IDLE_GRACE_PERIOD_MS = 10 * 60 * 1000;

function createDstermSessionId(): string {
  const bytes = new Uint8Array(16);
  if (!globalThis.crypto?.getRandomValues) {
    throw new Error("当前 WebView 不支持安全随机数，无法创建 DSTerm LSP 会话。");
  }
  globalThis.crypto.getRandomValues(bytes);
  return "acode-" + Array.from(bytes, value => value.toString(16).padStart(2, "0")).join("");
}

type LspApi = Acode.LspApi;

type RuntimeUi = {
  toast: (message: string, duration?: number) => void;
  alert: (title: string, message: string, onhide?: () => void) => void;
  select?: (title: string, items: Array<{ value: string; text: string }>) => Promise<string | undefined>;
};

let runtimeUi: RuntimeUi | null = null;
let selectionNotified = false;
const termuxSafRoots = new Map<string, string>();

function findTermuxSafRoot(uri: unknown): string | null {
  if (typeof uri !== "string") return null;
  const serverUri = getTermuxDocumentUri(uri);
  const path = serverUri ? uriToPath(serverUri) : null;
  if (!path) return null;
  for (const [rootPath, rootUri] of termuxSafRoots) {
    if (isInsidePath(path, rootPath)) return rootUri;
  }
  return null;
}

type PendingEditorRestart = { manager: any; listener: () => void };
const pendingEditorRestarts = new Set<PendingEditorRestart>();

function clearPendingEditorRestarts(): void {
  for (const pending of pendingEditorRestarts) {
    try {
      pending.manager.off?.("switch-file", pending.listener);
      pending.manager.off?.("file-loaded", pending.listener);
    } catch { /* editor manager may already be disposed */ }
  }
  pendingEditorRestarts.clear();
}

export function setRuntimeUi(ui: RuntimeUi): void {
  runtimeUi = ui;
}

function notify(message: string, duration = 4000): void {
  try {
    runtimeUi?.toast(message, duration);
  } catch (error) {
    console.warn("[Termux Runtime] Could not show Acode toast", error);
  }
}

export function notifyRuntime(message: string, duration = 4000): void {
  notify(message, duration);
}

function showDiagnostic(title: string, details: Record<string, unknown>): void {
  const message = Object.entries(details)
    .map(([key, value]) => `${key}: ${value == null ? "(null)" : String(value)}`)
    .join("\n");
  console.error("[Termux Runtime]", title, details);
  try {
    if (runtimeUi) {
      runtimeUi.alert(title, message);
      return;
    }
  } catch (error) {
    console.warn("[Termux Runtime] Could not show Acode alert", error);
  }
  notify(`${title}。请检查 Acode 插件状态。`, 7000);
}

function isSharedStorageUri(uri: string | null | undefined): boolean {
  return !!uri && (
    uri.startsWith("file:///storage/emulated/0/") ||
    uri === "file:///storage/emulated/0" ||
    uri.startsWith("file:///sdcard/") ||
    uri === "file:///sdcard"
  );
}

function normalizeAbsolutePath(path: string): string | null {
  if (!path.startsWith("/") || path.includes("\\") || path.includes("\0")) return null;
  const segments: string[] = [];
  for (const segment of path.split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      if (segments.length === 0) return null;
      segments.pop();
    } else {
      segments.push(segment);
    }
  }
  return "/" + segments.join("/");
}

function isInsidePath(path: string, parent: string): boolean {
  return path === parent || path.startsWith(parent.endsWith("/") ? parent : parent + "/");
}

/**
 * TermuxDocumentsProvider uses the absolute filesystem path as its document ID.
 * Acode's SAF URI shape observed on-device is:
 * content://com.termux.documents/tree/<encoded-root>::<absolute-document-path>
 * Root URIs omit the "::document-path" suffix.
 */
function termuxSafUriToPath(uri: string | null | undefined): string | null {
  if (!uri) return null;
  try {
    const parsed = new URL(uri);
    if (parsed.protocol !== "content:" || parsed.host !== "com.termux.documents") return null;
    const treePrefix = "/tree/";
    if (!parsed.pathname.startsWith(treePrefix)) return null;

    const treeAndDocument = parsed.pathname.slice(treePrefix.length);
    const separator = treeAndDocument.indexOf("::");
    const encodedRootPath = separator >= 0
      ? treeAndDocument.slice(0, separator)
      : treeAndDocument;
    const encodedDocumentPath = separator >= 0
      ? treeAndDocument.slice(separator + 2)
      : encodedRootPath;

    const rootPath = normalizeAbsolutePath(decodeURIComponent(encodedRootPath));
    const documentPath = normalizeAbsolutePath(decodeURIComponent(encodedDocumentPath));
    const termuxHome = "/data/data/com.termux/files/home";

    if (!rootPath || !documentPath ||
        !isInsidePath(rootPath, termuxHome) ||
        !isInsidePath(documentPath, rootPath)) {
      return null;
    }
    return documentPath;
  } catch {
    return null;
  }
}

function pathToFileUri(path: string): string {
  return "file://" + path.split("/").map((part, index) =>
    index === 0 ? "" : encodeURIComponent(part)
  ).join("/");
}

export function getTermuxDocumentUri(uri: string | null | undefined): string | null {
  if (!uri) return null;
  const safPath = termuxSafUriToPath(uri);
  if (safPath) return pathToFileUri(safPath);

  // Do not use string-prefix replacement for file URIs. A URI such as
  // file:///storage/emulated/0/../../data/... still has the shared-storage
  // prefix, but resolves outside the granted shared-storage tree. Decode once,
  // reject traversal components, and rebuild a canonical file URI instead.
  let parsed: URL;
  let path: string;
  try {
    parsed = new URL(uri);
    if (parsed.protocol !== "file:" || parsed.host || parsed.username ||
        parsed.password || parsed.search || parsed.hash) return null;
    path = decodeURIComponent(parsed.pathname);
  } catch {
    return null;
  }
  if (!path.startsWith("/") || path.includes("\\") || path.includes("\0")) return null;
  const segments = path.split("/");
  if (segments.some(segment => segment === "." || segment === "..")) return null;

  const sharedStorageRoot = "/storage/emulated/0";
  const legacySharedRoot = "/sdcard";
  const termuxSharedRoot = "/data/data/com.termux/files/home/storage/shared";
  if (isInsidePath(path, sharedStorageRoot)) {
    const relative = path.slice(sharedStorageRoot.length).replace(/^\//, "");
    return pathToFileUri(relative ? termuxSharedRoot + "/" + relative : termuxSharedRoot);
  }
  if (isInsidePath(path, legacySharedRoot)) {
    const relative = path.slice(legacySharedRoot.length).replace(/^\//, "");
    return pathToFileUri(relative ? termuxSharedRoot + "/" + relative : termuxSharedRoot);
  }

  const termuxHome = "/data/data/com.termux/files/home";
  if (isInsidePath(path, termuxHome)) return pathToFileUri(path);
  return null;
}

export function getTermuxPathForUri(uri: string): string | null {
  const mapped = getTermuxDocumentUri(uri);
  return mapped ? uriToPath(mapped) : null;
}

/**
 * Resolve a Dart Analysis Server file URI through the SAF tree that Acode
 * already granted for this Termux workspace. Acode's own Url.join() preserves
 * the provider/root identity and constructs a document URI understood by its
 * filesystem. Never manufacture a provider authority or document ID here.
 *
 * Files outside a granted Termux tree are deliberately left unresolved; Acode
 * may not have permission to open them.
 */
function fileUriToAcodeUri(uri: string): string {
  const path = uriToPath(uri);
  if (!path) return uri;

  for (const [rootPath, rootSafUri] of termuxSafRoots) {
    if (!isInsidePath(path, rootPath)) continue;
    const relativePath = path === rootPath
      ? ""
      : path.slice(rootPath.length + 1);
    if (!relativePath) return rootSafUri;

    try {
      const acode = (globalThis as any).acode;
      const url = acode?.require?.("Url");
      if (typeof url?.join !== "function") {
        throw new Error("Acode Url.join() is unavailable");
      }
      const resolved = url.join(rootSafUri, relativePath);
      if (typeof resolved !== "string" || !resolved.startsWith("content:")) {
        throw new Error("Acode did not resolve the path to a SAF document URI");
      }
      return resolved;
    } catch (error) {
      console.warn("[Termux Runtime] Could not resolve Dart URI through the granted Acode workspace", {
        uri,
        rootSafUri,
        error,
      });
      return uri;
    }
  }

  return uri;
}

/** Resolve a Termux absolute path to the Acode URI under the already granted SAF tree. */
export function getAcodeUriForTermuxPath(path: string): string {
  return fileUriToAcodeUri(pathToFileUri(path));
}

function mapLocationUris(value: any): any {
  if (Array.isArray(value)) return value.map(item => mapLocationUris(item));
  if (!value || typeof value !== "object") return value;
  if (typeof value.uri === "string" && value.range) {
    return { ...value, uri: fileUriToAcodeUri(value.uri) };
  }
  if (typeof value.targetUri === "string") {
    return { ...value, targetUri: fileUriToAcodeUri(value.targetUri) };
  }
  return value;
}

/**
 * Acode's native Rename and Code Action handlers first look up each edit URI
 * in the LSP workspace. Open documents must keep their canonical file:// URI
 * so that lookup and position mapping continue to work. For unopened documents
 * Acode falls back to workspace.displayFile(uri), which needs the granted SAF
 * URI rather than the Dart server's Termux file URI.
 */
function mapWorkspaceEditUris(edit: any, lsp: LspApi): any {
  if (!edit || typeof edit !== "object" || Array.isArray(edit)) return edit;

  const states = ((lsp as any).clientManager?.getActiveClients?.() ?? []) as any[];
  const state = states.find(candidate =>
    candidate?.server?.id === DART_SERVER_ID &&
    typeof candidate?.client?.workspace?.getFile === "function"
  );
  const workspace = state?.client?.workspace;
  const mapUri = (uri: string): string => {
    if (!workspace) return uri;
    // Keep canonical LSP identity for documents already tracked by Acode.
    if (workspace.getFile(uri)) return uri;
    const termuxUri = getTermuxDocumentUri(uri);
    if (!termuxUri) return uri;

    const acodeUri = fileUriToAcodeUri(termuxUri);
    if (!acodeUri.startsWith("content:") || acodeUri === termuxUri) return uri;

    // Acode's editorManager displayFile callback runs decodeURIComponent()
    // over the complete URI before opening it. Escape existing percent signs
    // once more so that this single decode restores the valid SAF URI rather
    // than turning encoded Termux tree/document IDs (for example %2F) into
    // literal path separators. Keep navigation URIs unchanged: those use a
    // different Acode opening path and must not receive this extra escaping.
    return acodeUri.replace(/%/g, "%25");
  };

  const mapped: any = { ...edit };
  if (edit.changes && typeof edit.changes === "object" && !Array.isArray(edit.changes)) {
    mapped.changes = Object.fromEntries(
      Object.entries(edit.changes).map(([uri, edits]) => [mapUri(uri), edits] as const),
    );
  }
  if (Array.isArray(edit.documentChanges)) {
    mapped.documentChanges = edit.documentChanges.map((change: any) => {
      if (!change?.textDocument || !Array.isArray(change.edits)) return change;
      return {
        ...change,
        textDocument: {
          ...change.textDocument,
          uri: mapUri(change.textDocument.uri),
        },
      };
    });
  }
  return mapped;
}

function adaptDartServerResponse(method: string, result: any, runtimeLspForResponse: LspApi): any {
  switch (method) {
    case "textDocument/definition":
    case "textDocument/declaration":
    case "textDocument/typeDefinition":
    case "textDocument/implementation":
    case "textDocument/references":
      return mapLocationUris(result);
    case "textDocument/rename":
      return mapWorkspaceEditUris(result, runtimeLspForResponse);
    case "textDocument/codeAction":
      return Array.isArray(result) ? result.map((action: any) => ({
        ...action,
        ...(action?.edit ? { edit: mapWorkspaceEditUris(action.edit, runtimeLspForResponse) } : {}),
      })) : result;
    case "workspace/symbol":
      return Array.isArray(result) ? result.map((symbol: any) => ({
        ...symbol,
        ...(symbol?.location ? { location: mapLocationUris(symbol.location) } : {}),
      })) : result;
    default:
      return result;
  }
}

/**
 * Apply the Dart Analysis Server's workspace/applyEdit request only when it
 * targets the currently active Dart document. Unsupported or ambiguous edits
 * are rejected rather than partially applied.
 */
async function navigateToDartLocation(location: any, lsp: LspApi, rootSafUri: string | null): Promise<boolean> {
  if (!location || typeof location.uri !== "string" ||
      !location.range?.start || !location.range?.end) return false;
  const serverUri = getTermuxDocumentUri(location.uri);
  if (!serverUri) throw new Error("Dart location is outside the supported Termux workspace.");
  const uri = fileUriToAcodeUri(serverUri);
  const start = location.range.start;
  const end = location.range.end;
  if (![start.line, start.character, end.line, end.character].every(Number.isInteger) ||
      start.line < 0 || end.line < start.line || start.character < 0 || end.character < 0) {
    throw new Error("Dart server returned an invalid navigation range.");
  }
  const states = ((lsp as any).clientManager?.getActiveClients?.() ?? []) as any[];
  const state = states.find(candidate =>
    candidate?.server?.id === DART_SERVER_ID &&
    typeof candidate?.client?.workspace?.displayFile === "function"
  );
  if (!state) throw new Error("The active Dart LSP workspace is unavailable.");
  const existingFile = state.client.workspace.getFile?.(serverUri);
  const view = existingFile?.getView?.() ??
    await state.client.workspace.displayFile(uri);
  if (!view?.state?.doc || view.destroyed) throw new Error("Acode could not open the requested Dart file.");
  const doc = view.state.doc;
  if (start.line >= doc.lines || end.line >= doc.lines) {
    throw new Error("Dart location is outside the opened document.");
  }
  const startLine = doc.line(start.line + 1);
  const endLine = doc.line(end.line + 1);
  if (start.character > startLine.length || end.character > endLine.length) {
    throw new Error("Dart location character is outside the opened line.");
  }
  const from = startLine.from + start.character;
  const to = endLine.from + end.character;
  const viewApi = (globalThis as any).acode?.require?.("@codemirror/view");
  const effects = viewApi?.EditorView?.scrollIntoView
    ? viewApi.EditorView.scrollIntoView(from, { y: "center" })
    : undefined;
  view.dispatch({
    selection: { anchor: from, head: to },
    ...(effects ? { effects } : {}),
  });
  view.focus?.();
  return true;
}

/** Navigate using the same URI conversion and Acode workspace path as Dart server commands. */
export async function navigateToDartLocationFromCommand(location: any, lsp: LspApi): Promise<boolean> {
  return navigateToDartLocation(location, lsp, findTermuxSafRoot(location?.uri));
}

async function handleDartShowMessageRequest(params: any): Promise<any | null> {
  const message = typeof params?.message === "string" ? params.message : "";
  const actions = Array.isArray(params?.actions) ? params.actions : [];
  if (!message) return null;
  if (!actions.length || !runtimeUi?.select) {
    notify(message, params?.type === 1 ? 8000 : 5000);
    return null;
  }
  const title = params.type === 1 ? "Dart Analysis Server — Error"
    : params.type === 2 ? "Dart Analysis Server — Warning"
    : "Dart Analysis Server";
  const selected = await runtimeUi.select(title, actions.map((action: any, index: number) => ({
    value: String(index),
    text: typeof action?.title === "string" ? action.title : `Option ${index + 1}`,
  })));
  if (selected == null) return null;
  const index = Number.parseInt(String(selected), 10);
  return Number.isInteger(index) && index >= 0 && index < actions.length
    ? actions[index]
    : null;
}

function handleDartOpenUri(params: any, lsp: LspApi, rootSafUri: string | null): boolean {
  const uri = typeof params?.uri === "string" ? params.uri : "";
  if (!uri) return true;
  let parsed: URL;
  try { parsed = new URL(uri); }
  catch { notify("Dart Analysis Server 请求打开了无效 URI。"); return true; }
  if (parsed.protocol === "http:" || parsed.protocol === "https:") {
    try {
      const opened = window.open(parsed.toString(), "_blank", "noopener,noreferrer");
      if (!opened) notify(`无法打开链接：${parsed.toString()}`, 7000);
    } catch (error) {
      console.warn("[Termux Runtime] Could not open external URI", error);
      notify(`无法打开链接：${parsed.toString()}`, 7000);
    }
    return true;
  }
  if (parsed.protocol === "file:") {
    void navigateToDartLocation({
      uri,
      range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
    }, lsp, rootSafUri).catch(error => {
      console.error("[Termux Runtime] Could not open Dart URI", error);
      notify(error instanceof Error ? error.message : "无法打开 Dart 文件。", 7000);
    });
    return true;
  }
  notify("Dart Analysis Server 请求打开了不支持的 URI 类型。");
  return true;
}

async function applyActiveDartWorkspaceEdit(
  params: any,
  lsp: LspApi,
  rootPath: string,
  rootSafUri: string | null,
): Promise<{ applied: boolean; failureReason?: string }> {
  const edit = params?.edit;
  if (!edit || typeof edit !== "object" || Array.isArray(edit) || edit.changeAnnotations) {
    return { applied: false, failureReason: "Unsupported or malformed WorkspaceEdit." };
  }

  const documentEdits: Array<{ uri: string; edits: any[]; version: number | null }> = [];
  if (edit.changes && typeof edit.changes === "object" &&
      !Array.isArray(edit.changes) && !edit.documentChanges) {
    for (const [uri, edits] of Object.entries(edit.changes)) {
      if (!Array.isArray(edits)) {
        return { applied: false, failureReason: "WorkspaceEdit contains an invalid changes entry." };
      }
      documentEdits.push({ uri, edits, version: null });
    }
  } else if (Array.isArray(edit.documentChanges) && !edit.changes) {
    for (const change of edit.documentChanges) {
      if (!change?.textDocument || !Array.isArray(change.edits) ||
          (change.textDocument.version != null && !Number.isInteger(change.textDocument.version))) {
        return { applied: false, failureReason: "WorkspaceEdit contains an unsupported resource operation or invalid document version." };
      }
      documentEdits.push({
        uri: change.textDocument.uri,
        edits: change.edits,
        version: change.textDocument.version ?? null,
      });
    }
  } else {
    return { applied: false, failureReason: "WorkspaceEdit must contain either changes or text-document documentChanges." };
  }

  if (!documentEdits.length || documentEdits.length > 32) {
    return { applied: false, failureReason: "WorkspaceEdit must target between 1 and 32 documents." };
  }

  const states = ((lsp as any).clientManager?.getActiveClients?.() ?? []) as any[];
  const state = states.find(candidate =>
    candidate?.server?.id === DART_SERVER_ID &&
    typeof candidate?.client?.workspace?.displayFile === "function"
  );
  if (!state) return { applied: false, failureReason: "The active Dart LSP workspace is unavailable." };

  const workspace = state.client.workspace;
  const mapping = typeof state.client.workspaceMapping === "function"
    ? state.client.workspaceMapping()
    : null;
  const prepared: Array<{
    uri: string;
    view: any;
    doc: any;
    version: number | null;
    changes: Array<{ from: number; to: number; insert: string }>;
  }> = [];
  const seenUris = new Set<string>();

  try {
    for (const document of documentEdits) {
      if (typeof document.uri !== "string" || seenUris.has(document.uri)) {
        return { applied: false, failureReason: "WorkspaceEdit contains a missing or duplicate document URI." };
      }
      seenUris.add(document.uri);

      const mappedUri = getTermuxDocumentUri(document.uri);
      const path = mappedUri ? uriToPath(mappedUri) : null;
      if (!mappedUri || !path || !isInsidePath(path, rootPath)) {
        return { applied: false, failureReason: "WorkspaceEdit targets a document outside the active Termux workspace." };
      }

      // A versioned TextDocumentEdit is only valid for a document already
      // open at exactly the version the server used to calculate the edit.
      const originalFile = workspace.getFile?.(mappedUri);
      if (document.version !== null &&
          (!originalFile || originalFile.version !== document.version)) {
        return {
          applied: false,
          failureReason: `WorkspaceEdit document version mismatch for ${path.split("/").pop()}.`,
        };
      }

      const acodeUri = originalFile ? mappedUri : fileUriToAcodeUri(mappedUri);
      const view = originalFile?.getView?.() ?? await workspace.displayFile(acodeUri);
      if (!view?.state?.doc || view.destroyed) {
        return { applied: false, failureReason: "Acode could not open one of the WorkspaceEdit documents." };
      }

      const currentFile = workspace.getFile?.(mappedUri);
      if (document.version !== null &&
          (!currentFile || currentFile.version !== document.version)) {
        return {
          applied: false,
          failureReason: `WorkspaceEdit document version changed while opening ${path.split("/").pop()}.`,
        };
      }

      const baseFile = originalFile ?? currentFile;
      const baseDoc = baseFile?.doc ?? view.state.doc;
      // Capture the actual editor document used for offset calculation. Other
      // documents may still be opened asynchronously below; if this editor is
      // edited meanwhile, its precomputed offsets must not be applied to newer
      // text.
      const viewDoc = view.state.doc;
      const hasMapping = !!mapping?.getMapping?.(mappedUri);
      const changes: Array<{ from: number; to: number; insert: string }> = [];

      for (const item of document.edits) {
        const start = item?.range?.start;
        const end = item?.range?.end;
        if (!start || !end ||
            ![start.line, start.character, end.line, end.character].every(Number.isInteger) ||
            start.line < 0 || end.line < start.line ||
            start.character < 0 || end.character < 0 ||
            typeof item.newText !== "string") {
          return { applied: false, failureReason: "WorkspaceEdit contains an invalid text range." };
        }
        if (start.line >= baseDoc.lines || end.line >= baseDoc.lines) {
          return { applied: false, failureReason: "WorkspaceEdit range is outside a target document." };
        }
        const startLine = baseDoc.line(start.line + 1);
        const endLine = baseDoc.line(end.line + 1);
        if (start.character > startLine.length || end.character > endLine.length) {
          return { applied: false, failureReason: "WorkspaceEdit character position is outside a target line." };
        }

        const from = hasMapping
          ? mapping.mapPosition(mappedUri, start, 1)
          : startLine.from + start.character;
        const to = hasMapping
          ? mapping.mapPosition(mappedUri, end, -1)
          : endLine.from + end.character;
        if (from > to || to > view.state.doc.length) {
          return { applied: false, failureReason: "WorkspaceEdit contains a reversed or out-of-bounds range." };
        }
        changes.push({ from, to, insert: item.newText });
      }

      changes.sort((a, b) => a.from - b.from || a.to - b.to);
      for (let index = 1; index < changes.length; index++) {
        if (changes[index].from < changes[index - 1].to ||
            changes[index].from === changes[index - 1].from) {
          return { applied: false, failureReason: "WorkspaceEdit contains overlapping text ranges." };
        }
      }
      if (changes.length) prepared.push({
        uri: mappedUri,
        view,
        doc: viewDoc,
        version: document.version,
        changes,
      });
    }

    if (!prepared.length) {
      return { applied: false, failureReason: "WorkspaceEdit contains no text changes." };
    }

    // Revalidate every editor after all asynchronous displayFile() calls.
    // A user may have edited an earlier document while a later document was
    // being opened; applying the earlier offsets to that newer text is unsafe.
    for (const item of prepared) {
      if (item.view?.state?.doc !== item.doc || typeof item.view?.dispatch !== "function") {
        return { applied: false, failureReason: "A target document changed or became unavailable while preparing the WorkspaceEdit." };
      }
      if (item.version !== null) {
        const currentFile = workspace.getFile?.(item.uri);
        if (!currentFile || currentFile.version !== item.version) {
          return { applied: false, failureReason: "A versioned target document changed while preparing the WorkspaceEdit." };
        }
      }
    }

    // All target documents are still at the exact states used for validation.
    for (const item of prepared) {
      item.view.dispatch({ changes: item.changes, userEvent: "codeAction" });
    }
    console.info("[Termux Runtime] Applied Dart workspace edit", {
      documents: prepared.length,
      textEdits: prepared.reduce((total, item) => total + item.changes.length, 0),
      versionedDocuments: documentEdits.filter(item => item.version !== null).length,
    });
    return { applied: true };
  } catch (error) {
    return {
      applied: false,
      failureReason: error instanceof Error ? error.message.slice(0, 180) : "Could not apply WorkspaceEdit.",
    };
  } finally {
    mapping?.destroy?.();
  }
}

function uriToPath(uri: string): string | null {
  try {
    const parsed = new URL(uri);
    return parsed.protocol === "file:" ? decodeURIComponent(parsed.pathname) : null;
  } catch {
    return null;
  }
}

function directoryOf(path: string): string {
  const index = path.lastIndexOf("/");
  return index > 0 ? path.slice(0, index) : "/";
}

function getCacheFile(context: Acode.LspRuntimeContext): string | null {
  const cacheFile = (context.file as { cacheFile?: unknown } | undefined)?.cacheFile;
  return typeof cacheFile === "string" ? cacheFile : null;
}

function getDocumentUri(context: Acode.LspRuntimeContext): string | null {
  return context.originalDocumentUri || context.documentUri || context.uri || null;
}

function getRootUri(context: Acode.LspRuntimeContext): string | null {
  return context.originalRootUri || context.rootUri || null;
}

function getContextDetails(context: Acode.LspRuntimeContext): Record<string, unknown> {
  return {
    serverId: context.serverId,
    workspaceKind: context.workspaceKind,
    uri: context.uri,
    rootUri: context.rootUri,
    originalRootUri: context.originalRootUri,
    documentUri: context.documentUri,
    originalDocumentUri: context.originalDocumentUri,
    normalizedDocumentUri: (context as Acode.LspRuntimeContext & { normalizedDocumentUri?: string }).normalizedDocumentUri,
    normalizedRootUri: (context as Acode.LspRuntimeContext & { normalizedRootUri?: string }).normalizedRootUri,
    fileUri: context.file?.uri,
    cacheFile: getCacheFile(context),
  };
}

async function resolveFlutterDartCommand(
  client: DstermClient,
  originalRoot: string | null,
  rootPath: string,
  documentPath: string | null,
): Promise<string | null> {
  const fsFactory = (globalThis as any).acode?.require?.("fs");
  const workspaceRoot = rootPath.replace(/\/$/, "") || "/";
  let sdkRoot: string | null = null;
  let packageConfigFlutterEntry: { rootUri?: unknown; packageUri?: unknown } | null = null;
  let packageConfigRead = false;
  let packageConfigUri: string | null = null;

  // Read package_config through the exact child document URL returned by
  // Acode's SAF directory listing. Synthesized content:// document URIs can
  // report exists() === false even when the listed document is readable.
  if (originalRoot && typeof fsFactory === "function") {
    try {
      const packageConfig = await readWorkspacePackageConfig(
        fsFactory as (uri: string) => Promise<{
          readFile(encoding?: string): Promise<string | ArrayBuffer>;
          lsDir?(): Promise<Array<{
            name?: string;
            url?: string;
            isDirectory?: boolean;
            isFile?: boolean;
            stat?: { name?: string; url?: string; isDirectory?: boolean; isFile?: boolean };
          }>>;
        }>,
        { uri: originalRoot, path: workspaceRoot },
      );
      if (packageConfig) {
        packageConfigRead = true;
        packageConfigUri = packageConfig.uri;
        const packages = Array.isArray(packageConfig.config.packages)
          ? packageConfig.config.packages as Array<Record<string, unknown>>
          : [];
        const flutterPackage = packages.find(item => item?.name === "flutter");
        packageConfigFlutterEntry = flutterPackage
          ? { rootUri: flutterPackage.rootUri, packageUri: flutterPackage.packageUri }
          : null;
        sdkRoot = resolveFlutterSdkRootFromPackageConfig(packageConfig.config, packageConfig.uri);
      }
    } catch (error) {
      console.warn("[Termux Runtime] Could not read Flutter SDK metadata from the listed package_config.json; checking project-local SDK candidates", {
        rootPath: workspaceRoot,
        packageConfigUri,
        error,
      });
    }
  }

  if (sdkRoot) {
    console.info("[Termux Runtime] Resolved Flutter SDK root from package_config.json", {
      sdkRoot,
      packageConfigUri,
      packageRootUri: packageConfigFlutterEntry?.rootUri ?? null,
      packageUri: packageConfigFlutterEntry?.packageUri ?? null,
    });
  } else if (packageConfigRead) {
    console.warn("[Termux Runtime] package_config.json was readable but its Flutter SDK URI could not be resolved", {
      rootPath: workspaceRoot,
      packageConfigUri,
      packageRootUri: packageConfigFlutterEntry?.rootUri ?? null,
      packageUri: packageConfigFlutterEntry?.packageUri ?? null,
    });
  } else {
    console.info("[Termux Runtime] Flutter package_config.json was not found through the granted workspace tree", {
      rootPath: workspaceRoot,
      hasWorkspaceSafUri: !!originalRoot,
      hasAcodeFilesystem: typeof fsFactory === "function",
    });
  }

  const searchRoots = new Set<string>();
  let cursor = documentPath ? directoryOf(documentPath) : workspaceRoot;
  for (let depth = 0; depth < 32; depth++) {
    if (!isInsidePath(cursor, workspaceRoot) && cursor !== workspaceRoot) break;
    searchRoots.add(cursor);
    if (cursor === workspaceRoot || cursor === "/") break;
    const parent = directoryOf(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  searchRoots.add(workspaceRoot);

  const localCandidates = [...searchRoots].flatMap(root => [
    root.replace(/\/$/, "") + "/.fvm/flutter_sdk",
    root.replace(/\/$/, "") + "/.flutter",
    root.replace(/\/$/, "") + "/vendor/flutter",
    root,
  ]);
  const candidates = [...new Set([sdkRoot, ...localCandidates].filter(
    (value): value is string => !!value,
  ))];

  for (const candidate of candidates) {
    const normalized = candidate.replace(/\/$/, "");
    const dartCommand = normalized + "/bin/cache/dart-sdk/bin/dart";
    const flutterCommand = normalized + "/bin/flutter";
    const [hasDart, hasFlutter] = await Promise.all([
      client.isExecutable(dartCommand),
      client.isExecutable(flutterCommand),
    ]);
    if (hasDart && hasFlutter) {
      console.info("[Termux Runtime] Selecting the Flutter project's bundled Dart SDK for Analysis Server", {
        flutterSdk: normalized,
        dartCommand,
        sdkSource: normalized === sdkRoot ? "package_config.json" : "project-local candidate",
      });
      return dartCommand;
    }
    if (normalized === sdkRoot) {
      throw new Error(
        "package_config.json 指向 Flutter SDK " + normalized +
        "，但其 bin/flutter 或 bin/cache/dart-sdk/bin/dart 不存在或不可执行。请修复该 Flutter SDK / FVM 安装后重试。",
      );
    }
  }

  console.info("[Termux Runtime] No project-local Flutter SDK was found for Analysis Server; using configured Termux Dart command", {
    rootPath: workspaceRoot,
    documentPath,
    checkedPackageConfig: !!packageConfigUri,
    candidateCount: candidates.length,
  });
  return null;
}

export function createTermuxRuntime(lsp: LspApi): Acode.LspRuntimeProvider {
  return {
    id: TERMUX_RUNTIME_ID,
    label: "Termux",
    priority: 20,

    canHandle(server, context) {
      const documentUri = getDocumentUri(context);
      const rootUri = getRootUri(context);
      const isTermuxWorkspace =
        context.workspaceKind === "termux-saf" ||
        /termux/i.test([documentUri, rootUri, context.file?.uri].filter(Boolean).join(" "));
      // This provider is the sole runtime for the plugin-owned Dart server.
      // Only claim supported Termux SAF and Android shared-storage workspaces.
      const accepted = server.id === DART_SERVER_ID &&
        !!server.runtimes?.includes(TERMUX_RUNTIME_ID) &&
        (isTermuxWorkspace || isSharedStorageUri(documentUri) || isSharedStorageUri(rootUri));

      const details = {
        serverId: server.id,
        workspaceKind: context.workspaceKind,
        uri: context.uri,
        rootUri,
        documentUri,
        fileUri: context.file?.uri,
        decision: accepted,
      };
      if (server.id === DART_SERVER_ID) {
        console.info("[Termux Runtime] canHandle decision", details);
      }

      if (accepted && !selectionNotified) {
        selectionNotified = true;
        notify("Termux Runtime 已被 Acode 选中，正在解析项目路径。", 5000);
      }
      return accepted;
    },

    resolveUris(_server, context) {
      const originalDocument = getDocumentUri(context);
      const originalRoot = getRootUri(context);
      const documentUri = getTermuxDocumentUri(originalDocument);
      const rootUri = getTermuxDocumentUri(originalRoot);

      // Resolve Termux SAF document IDs using TermuxDocumentsProvider's path-based IDs.
      if (!documentUri) {
        showDiagnostic("Termux Runtime：SAF 路径映射失败", {
          ...getContextDetails(context),
          reason: "无法安全解析此 URI。仅接受 com.termux.documents 下位于 Termux HOME 内、且文档属于所选 tree 的绝对路径。",
        });
        throw new Error("Termux Runtime 无法将当前文档 URI 安全映射到 Termux 文件系统。");
      }

      const result = {
        documentUri,
        rootUri,
        scope: rootUri ? "workspace" as const : "document" as const,
      };
      console.debug("[Termux Runtime] resolveUris result", result);
      return result;
    },

    async start(server, context) {
      console.info("[Termux Runtime] Runtime Provider start invoked", {
        serverId: server.id,
        languageId: context.languageId,
        workspaceKind: context.workspaceKind,
        documentUri: getDocumentUri(context),
        rootUri: getRootUri(context),
        originalDocumentUri: context.originalDocumentUri,
        originalRootUri: context.originalRootUri,
      });
      const configuredCommand = server.transport?.command || "dart";
      const args = server.transport?.args || ["language-server", "--protocol=lsp"];
      const originalRoot = getRootUri(context);
      const originalDocument = getDocumentUri(context);
      const termuxRoot = getTermuxDocumentUri(originalRoot);
      const termuxDocument = getTermuxDocumentUri(originalDocument);
      const documentPath = termuxDocument ? uriToPath(termuxDocument) : null;
      const rootPath = (termuxRoot ? uriToPath(termuxRoot) : null) ||
        (documentPath ? directoryOf(documentPath) : null);

      if (!rootPath) {
        showDiagnostic("Termux Runtime：无法确定 Termux 项目路径", {
          ...getContextDetails(context),
          reason: "没有获得可转换为 Termux 文件系统路径的 root/document URI。",
        });
        throw new Error("Termux Runtime cannot determine the Termux workspace path.");
      }

      if (originalRoot && termuxSafUriToPath(originalRoot)) {
        termuxSafRoots.set(rootPath, originalRoot);
        while (termuxSafRoots.size > 64) {
          const oldest = termuxSafRoots.keys().next().value;
          if (oldest !== undefined) termuxSafRoots.delete(oldest);
        }
      }

      const runtimeOptions = getDstermRuntimeOptions();
      if (!runtimeOptions) {
        throw new Error("DSTerm 连接设置尚未初始化。请重新加载 Termux Runtime 插件。");
      }
      console.info("[Termux Runtime] LSP route selected", {
        serverId: server.id,
        route: "dsterm",
        authenticated: !!runtimeOptions.token?.trim(),
        workspaceKind: context.workspaceKind,
        rootPath,
      });
      const client = new DstermClient(runtimeOptions);
      // Do not spawn a language server until the daemon proves that it speaks
      // a compatible control-plane protocol and advertises the LSP capability.
      const status = await client.assertCompatible(["lsp"]);
      console.info("[Termux Runtime] DSTerm compatibility verified", {
        dstermVersion: status.version,
        protocolVersion: status.protocol_version,
        minimumClientProtocol: status.min_client_protocol,
        capabilities: status.capabilities,
      });
      const flutterDartCommand = await resolveFlutterDartCommand(client, originalRoot, rootPath, documentPath);
      const command = flutterDartCommand ?? configuredCommand;
      const sessionId = createDstermSessionId();
      const sessionStartRequestedAt = performance.now();
        const session = await client.startLspSession(sessionId, rootPath, command, args).catch(async error => {
          await client.killLspSession(sessionId).catch(cleanupError => {
            console.error("[Termux Runtime] Failed to clean up a Session after an ambiguous start response", {
              sessionId,
              error: cleanupError,
            });
          });
          throw error;
        });
        const processStartElapsedMs = Math.round(performance.now() - sessionStartRequestedAt);
        console.info("[Termux Runtime] DSTerm LSP process started", {
          sessionId: session.id,
          processStartElapsedMs,
          rootPath,
          command,
        });
        let transportHandle: ReturnType<typeof createDstermLspTransport> | null = null;
        const analysisLifecycle = new DartAnalysisLifecycle(rootPath, session.id);
        try {
          let sessionRestartRequested = false;
          const createdTransport = createDstermLspTransport(
            client,
            session,
            (lostSessionId, sessionError) => {
              analysisLifecycle.fail(sessionError);
              if (sessionRestartRequested) return;
              sessionRestartRequested = true;
              const activeDocumentMatches = termuxDocument
                ? isActiveEditorDocumentUri(termuxDocument)
                : null;
              const editorManager = (globalThis as any).editorManager;
              console.error("[Termux Runtime] DSTerm session expired; requesting a full Acode LSP client restart", {
                sessionId: lostSessionId,
                rootPath,
                activeDocumentMatches,
                error: sessionError,
              });
              const restartWhenActive = (): boolean => {
                if ((!termuxDocument ||
                    isActiveEditorDocumentUri(termuxDocument) !== true) &&
                    !isActiveDartEditorDocument()) {
                  return false;
                }
                if (typeof editorManager?.restartLsp !== "function") {
                  console.error("[Termux Runtime] Acode editorManager.restartLsp() is unavailable");
                  return false;
                }
                // Use only Acode's public ClientManager API. The documented
                // surface exposes getActiveClients(); disposeServer() is an
                // internal method and is not available in production builds.
                setTimeout(() => {
                  void restartTermuxDartLsp(lsp).catch((restartError: unknown) => {
                    console.error("[Termux Runtime] Acode LSP restart failed after DSTerm session loss", {
                      sessionId: lostSessionId,
                      error: restartError,
                    });
                    notify("DSTerm LSP 会话恢复失败，请检查日志。", 8000);
                  });
                }, 0);
                return true;
              };

              if (!restartWhenActive()) {
                if (typeof editorManager?.on === "function" &&
                    typeof editorManager?.off === "function" && termuxDocument) {
                  const pending: PendingEditorRestart = {
                    manager: editorManager,
                    listener: () => {
                      if (!restartWhenActive()) return;
                      editorManager.off("switch-file", pending.listener);
                      editorManager.off("file-loaded", pending.listener);
                      pendingEditorRestarts.delete(pending);
                    },
                  };
                  pendingEditorRestarts.add(pending);
                  editorManager.on("switch-file", pending.listener);
                  editorManager.on("file-loaded", pending.listener);
                  notify("DSTerm LSP 会话已失效。切回对应 Dart 文件时将自动重建 LSP 会话。", 8000);
                } else {
                  notify("DSTerm LSP 会话已失效。请重新打开对应 Dart 文件以重建 LSP 会话。", 8000);
                }
              }
            },
            () => {
              const replacementSessionId = createDstermSessionId();
              return client.startLspSession(replacementSessionId, rootPath, command, args).catch(async error => {
                await client.killLspSession(replacementSessionId).catch(cleanupError => {
                  console.error("[Termux Runtime] Failed to clean up a replacement Session after an ambiguous start response", {
                    sessionId: replacementSessionId,
                    error: cleanupError,
                  });
                });
                throw error;
              });
            },
            params => applyActiveDartWorkspaceEdit(params, lsp, rootPath, originalRoot),
            {
              onClientReady: () => analysisLifecycle.markReady(),
              onAnalysisStatusChange: isAnalyzing => analysisLifecycle.setAnalyzing(isAnalyzing),
              workspaceConfiguration: {
                dart: {
                  enableSnippets: true,
                  completeFunctionCalls: true,
                  documentation: "full",
                  maxCompletionItems: 200,
                  includeDependenciesInWorkspaceSymbols: true,
                  inlayHints: true,
                  renameFilesWithClasses: "never",
                  updateImportsOnRename: true,
                },
              },
              workspaceFolders: [{ uri: pathToFileUri(rootPath), name: rootPath.split("/").filter(Boolean).pop() || rootPath }],
              onShowMessageRequest: handleDartShowMessageRequest,
              onClientCommand: async (command, args) => {
                if (command !== "dart.goToLocation") return false;
                return navigateToDartLocation(args[0], lsp, originalRoot);
              },
              mapServerResponse: (method, result) =>
                adaptDartServerResponse(method, result, lsp),
            },
          );
          transportHandle = createdTransport;
          console.info("[Termux Runtime] Starting reconnectable DSTerm LSP transport", {
            sessionId: session.id,
            authenticated: client.authenticated,
            hasOneTimeTicket: !!session.ws_ticket,
            reconnectGraceMs: 30000,
            rootPath,
          });
          notify(`正在连接 DSTerm Dart LSP：${rootPath}`, 5000);
          await createdTransport.ready;
          console.info("[Termux Runtime] DSTerm LSP transport ready", {
            sessionId: createdTransport.getSessionId(),
            rootPath,
          });

          // Acode owns the LSP client lifecycle. The transport reconnects to
          // the same server-side session after transient WebSocket loss; this
          // dispose hook still terminates the process when Acode replaces the
          // client, closes the workspace, or unloads the plugin.
          let disposePromise: Promise<void> | null = null;
          const dispose = async (): Promise<void> => {
            if (disposePromise) return disposePromise;
            const disposeStartedAt = performance.now();
            analysisLifecycle.dispose();
            createdTransport.dispose();
            const operation = (async () => {
              try {
                await client.killLspSession(createdTransport.getSessionId());
                console.info("[Termux Runtime] DSTerm LSP session stopped", {
                  sessionId: createdTransport.getSessionId(),
                  disposeElapsedMs: Math.round(performance.now() - disposeStartedAt),
                });
              } catch (error) {
                console.error("[Termux Runtime] Could not stop DSTerm LSP session", {
                  sessionId: createdTransport.getSessionId(),
                  disposeElapsedMs: Math.round(performance.now() - disposeStartedAt),
                  error,
                });
                throw error;
              }
            })();
            disposePromise = operation;
            try {
              await operation;
            } catch (error) {
              if (disposePromise === operation) disposePromise = null;
              throw error;
            }
          };

          return {
            kind: "transport",
            providerId: TERMUX_RUNTIME_ID,
            transport: createdTransport,
            dispose,
          };
        } catch (error) {
          // Stop reconnect retries before terminating the server-side process.
          transportHandle?.dispose();
          analysisLifecycle.dispose();
          // The server process already exists at this point. If constructing
          // the connection descriptor fails, do not leak that process.
          await client.killLspSession(session.id).catch(cleanupError => {
            console.error("[Termux Runtime] Failed to clean up an unusable DSTerm session", {
              sessionId: session.id,
              error: cleanupError,
            });
          });
          throw error;
        }

    },
  };
}

function publishDartOutline(params: any): void {
  if (typeof params?.uri !== "string" || !params?.outline) return;
  dartAnalyzerFileTracker.dartOutlines.publish(params.uri, params.outline);
}

export function registerTermuxDartServer(lsp: LspApi): void {
  selectionNotified = false;
  const clientManager = (lsp as any)?.clientManager;
  if (typeof clientManager?.setOptions === "function") {
    clientManager.setOptions({ clientIdleGracePeriodMs: DART_LSP_IDLE_GRACE_PERIOD_MS });
    console.info("[Termux Runtime] Extended Acode Dart LSP idle grace period", {
      idleGracePeriodMs: DART_LSP_IDLE_GRACE_PERIOD_MS,
    });
  } else {
    console.warn("[Termux Runtime] Acode client manager does not expose setOptions(); its default LSP idle timeout remains in effect");
  }
  lsp.unregisterRuntimeProvider(TERMUX_RUNTIME_ID);
  lsp.registerRuntimeProvider(createTermuxRuntime(lsp));
  console.info("[Termux Runtime] Runtime Provider registered", { providerId: TERMUX_RUNTIME_ID });
  const getActiveClients = () =>
    (lsp as any).clientManager?.getActiveClients?.() ?? [];
  const getDocumentUri = (view: any): string | null => {
    const manager = (globalThis as any).editorManager;
    if (!manager || !view || manager.editor !== view) return null;

    // Bind Inlay Hints requests to the file that actually owns this EditorView.
    const pane = manager.activePane;
    if (pane?.editor && pane.editor !== view) return null;
    const file = pane?.activeFile ?? manager.activeFile;
    if (!file || file.type !== "editor" || file.loading || file.loaded === false) return null;
    if (manager.activeFile?.id && manager.activeFile.id !== file.id) return null;
    if (pane?.activeFile?.id && pane.activeFile.id !== file.id) return null;

    return getTermuxDocumentUri(file.uri ?? file.file?.uri ?? null);
  };
  const launchConfigCache = new Map<string, { loadedAt: number; source: string }>();
  const loadLaunchConfigSource = async (filePath: string): Promise<{ root: string; source: string } | null> => {
    const fsFactory = (globalThis as any).acode?.require?.("fs");
    if (typeof fsFactory !== "function") return null;
    let root = filePath.slice(0, filePath.lastIndexOf("/")) || "/";
    const home = "/data/data/com.termux/files/home";
    while (root.startsWith(home)) {
      try {
        const marker = await fsFactory(pathToFileUri(root + "/pubspec.yaml"));
        if (await marker.exists()) break;
      } catch { /* continue toward the workspace root */ }
      const parent = root.slice(0, root.lastIndexOf("/")) || "/";
      if (parent === root || !isInsidePath(parent, home)) break;
      root = parent;
    }
    const now = Date.now();
    const cached = launchConfigCache.get(root);
    if (cached && now - cached.loadedAt < 1500) return { root, source: cached.source };
    try {
      const fileSystem = await fsFactory(pathToFileUri(root.replace(/\/$/, "") + "/.vscode/launch.json"));
      const source = await fileSystem.exists() ? String(await fileSystem.readFile("utf-8")) : "";
      launchConfigCache.set(root, { loadedAt: now, source });
      return { root, source };
    } catch {
      launchConfigCache.set(root, { loadedAt: now, source: "" });
      return { root, source: "" };
    }
  };
  const getLaunchTemplates = async (uri: string) => {
    const filePath = getTermuxPathForUri(uri);
    if (!filePath) return [];
    const loaded = await loadLaunchConfigSource(filePath);
    if (!loaded?.source) return [];
    const testFile = /(?:^|\/)(?:test|integration_test|test_driver)(?:\/|$)/i.test(filePath) &&
      filePath.toLowerCase().endsWith("_test.dart");
    return [
      ...parseDartLaunchTemplates(loaded.source, filePath, loaded.root, testFile ? "test-file" : "file"),
      ...(testFile ? parseDartTestLaunchTemplates(loaded.source, filePath, loaded.root) : []),
    ];
  };
  const codeLensExtension = createTermuxCodeLensExtension({
    getActiveClients,
    getDocumentUri,
    waitForAnalysisComplete: (client, uri, source) =>
      waitForDartAnalysisComplete(client, source, getTermuxPathForUri(uri)),
    getLaunchTemplates,
    getOutline: uri => dartAnalyzerFileTracker.dartOutlines.get(uri),
    waitForOutline: (uri, options) => dartAnalyzerFileTracker.dartOutlines.waitForOutline(uri, options),
    invalidateOutline: uri => dartAnalyzerFileTracker.dartOutlines.invalidate(uri),
    subscribeOutline: listener => dartAnalyzerFileTracker.dartOutlines.subscribe(change => listener(change.uri)),
    onCommandStart: title => notify(`正在启动：${title}`, 2500),
    onCommandError: error => notify(
      error instanceof Error ? `CodeLens 执行失败：${error.message}` : "CodeLens 执行失败，请检查 Acode 控制台。",
      7000,
    ),
    executeLocalCommand: async (command, args) => {
      const manager = (globalThis as any).editorManager;
      const activeUri = getDocumentUri(manager?.editor);
      const payload: any = Array.isArray(args) ? args[0] : null;
      if (!activeUri || payload?.uri !== activeUri) {
        throw new Error("The CodeLens belongs to a document that is no longer active.");
      }
      const filePath = getTermuxPathForUri(activeUri);
      if (!filePath || !filePath.startsWith("/")) {
        throw new Error("The active Dart document has no accessible Termux filesystem path.");
      }
      // Fish single-quoted strings only interpret \\ and \' escapes;
      // POSIX close/escape/reopen quoting is not portable to fish.
      const shellQuote = (value: string) =>
        "'" + value.replace(/\\/g, "\\\\").replace(/'/g, "\\'") + "'";
      // The terminal's interactive shell is fish. Do not send POSIX variable
      // assignments or command substitutions to it: fish parses those differently.
      const fishPrelude = [
        "set -l file " + shellQuote(filePath),
        'set -l dir (dirname -- "$file")',
        'set -l root "$dir"',
        'while test "$root" != "/"',
        '  and not test -f "$root/pubspec.yaml"',
        '  set root (dirname -- "$root")',
        "end",
        'if not test -f "$root/pubspec.yaml"',
        '  set root "$dir"',
        "end",
        'cd "$root"; or exit 1',
      ].join("; ");
      const isFlutterProject = 'grep -Eq "^[[:space:]]*flutter:" pubspec.yaml';
      let commandLine: string;
      if (command === "termuxRuntime.runMain") {
        commandLine = fishPrelude +
          '; if string match -q "*_test.dart" -- "$file"; ' +
          'if ' + isFlutterProject + '; flutter test "$file"; else dart test "$file"; end; ' +
          'else if ' + isFlutterProject + '; flutter run -t "$file"; else dart run "$file"; end; end';
      } else if (command === "termuxRuntime.runLaunchConfig") {
        const config = payload?.config;
        if (!config || config.type !== "dart" || config.request === "attach" || config.noDebug === false) {
          throw new Error("Unsupported launch.json configuration.");
        }
        const validArgs = (value: unknown) => Array.isArray(value)
          ? value.filter((item): item is string | number => typeof item === "string" || typeof item === "number").map(String)
          : [];
        const workspacePath = typeof payload.workspacePath === "string"
          ? payload.workspacePath : filePath.slice(0, filePath.lastIndexOf("/"));
        const replaceVariables = (value: string) => value
          .replace(/\$\{workspaceFolder\}/g, workspacePath)
          .replace(/\$\{file\}/g, filePath)
          .replace(/\$\{fileDirname\}/g, filePath.slice(0, filePath.lastIndexOf("/")))
          .replace(/\$\{fileBasename\}/g, filePath.slice(filePath.lastIndexOf("/") + 1));
        const configCwd = typeof config.cwd === "string" ? replaceVariables(config.cwd) : "";
        const cwd = configCwd ? (configCwd.startsWith("/") ? configCwd : workspacePath + "/" + configCwd) : workspacePath;
        const rawProgram = typeof config.program === "string" ? replaceVariables(config.program) : filePath;
        const program = rawProgram.startsWith("/") ? rawProgram : workspacePath + "/" + rawProgram;
        const vmArgs = validArgs(config.vmAdditionalArgs);
        const toolArgs = validArgs(config.toolArgs);
        const scriptArgs = validArgs(config.args);
        const env = config.env && typeof config.env === "object" ? config.env : {};
        const envCommands = Object.entries(env).filter(([key, value]) =>
          /^[A-Za-z_][A-Za-z0-9_]*$/.test(key) &&
          (typeof value === "string" || typeof value === "number" || typeof value === "boolean"))
          .map(([key, value]) => "set -lx " + key + " " + shellQuote(String(value))).join("; ");
        const args = (values: string[]) => values.length ? " " + values.map(shellQuote).join(" ") : "";
        const isTestLaunch = !!payload.test || payload.isTestFile === true;
        const hasTestFilter = !!payload.test;
        let testPattern = "";
        if (hasTestFilter) {
          const segments = Array.isArray(payload.test.segments) ? payload.test.segments : [];
          if (!segments.length || segments.some((segment: any) =>
            typeof segment?.name !== "string" || !segment.name || segment.name.includes("\0"))) {
            throw new Error("Invalid test launch configuration.");
          }
          const escapeRegExp = (value: string) => value.replace(/[.*+?^\$\{\}()|[\]\\]/g, "\\$&");
          const dynamicPattern = /(?:\\\$(?:[A-Za-z_]\w*|\\\{[\s\S]*?\\\}))+/g;
          const parts = segments.map((segment: any) => {
            const escaped = escapeRegExp(segment.name).replace(/\n/g, "\\n").replace(/\r/g, "\\r");
            return segment.isDynamic ? escaped.replace(dynamicPattern, ".*") : escaped;
          });
          testPattern = (payload.test.isOutlineNodeNotFromMainFunction ? "" : "^") +
            parts.join(" ") + (payload.test.isGroup ? "" : "( \\(variant: .*\\))?$");
        }
        const mode = config.flutterMode === "profile" ? " --profile" :
          config.flutterMode === "release" ? " --release" : "";
        commandLine = fishPrelude + "; cd " + shellQuote(cwd) +
          (envCommands ? "; " + envCommands : "") + "; if " + isFlutterProject + "; " +
          (isTestLaunch
            ? 'flutter test "$file"' + args(toolArgs) + (hasTestFilter ? " --name " + shellQuote(testPattern) : "") + args(scriptArgs)
            : "flutter run" + mode + args(toolArgs) + " -t " + shellQuote(program) + args(scriptArgs)) +
          "; else " +
          (isTestLaunch
            ? "dart" + args(vmArgs) + ' test "$file"' + args(toolArgs) + (hasTestFilter ? " --name " + shellQuote(testPattern) : "") + args(scriptArgs)
            : "dart" + args(vmArgs) + " run" + args(toolArgs) + " " + shellQuote(program) + args(scriptArgs)) +
          "; end";
      } else if (command === "termuxRuntime.runTest") {
        const segments = Array.isArray(payload?.segments) ? payload.segments : [
          { name: typeof payload?.name === "string" ? payload.name : "", isDynamic: false },
        ];
        if (!segments.length || segments.some((segment: any) =>
          typeof segment?.name !== "string" || !segment.name || segment.name.includes("\0"))) {
          throw new Error("Invalid test name.");
        }
        const escapeRegExp = (value: string) => value.replace(/[.*+?^\${}()|[\]\\]/g, "\\$&");
        const regexEscapedInterpolationExpressionPattern = /(?:\\\$(?:[A-Za-z_]\w*|\\\{[\s\S]*?\\\}))+/g;
        const regexSegments = segments.map((segment: any) => {
          let escaped = escapeRegExp(segment.name)
            .replace(/\n/g, "\\n")
            .replace(/\r/g, "\\r");
          return segment.isDynamic
            ? escaped.replace(regexEscapedInterpolationExpressionPattern, ".*")
            : escaped;
        });
        const prefix = payload?.isOutlineNodeNotFromMainFunction === true ? "" : "^";
        const suffix = payload?.isGroup === true ? "" : "( \\(variant: .*\\))?$";
        const testPattern = prefix + regexSegments.join(" ") + suffix;
        commandLine = fishPrelude +
          '; if ' + isFlutterProject + '; flutter test "$file" --name ' +
          shellQuote(testPattern) + '; else dart test "$file" --name ' + shellQuote(testPattern) + '; end';
      } else {
        throw new Error("Unsupported Dart CodeLens command: " + command);
      }
      const logger = {
        info: (scope: string, ...values: unknown[]) => console.info("[Termux Runtime]", scope, ...values),
        warn: (scope: string, ...values: unknown[]) => console.warn("[Termux Runtime]", scope, ...values),
        error: (scope: string, ...values: unknown[]) => console.error("[Termux Runtime]", scope, ...values),
      };
      await openDstermTerminal(logger, filePath.slice(0, filePath.lastIndexOf("/")) || "/", undefined, commandLine);
    },
  });
  const inlayHintsExtension = createTermuxInlayHintsExtension({
    getActiveClients,
    getDocumentUri,
  });
  const semanticTokensExtension = createTermuxSemanticTokensExtension({
    getActiveClients,
    getDocumentUri,
    waitForAnalysisComplete: (client, uri, source) =>
      waitForDartAnalysisComplete(client, source, getTermuxPathForUri(uri)),
  });
  const closingLabelsExtension = createTermuxClosingLabelsExtension({
    getDocumentUri,
  });
  // Install the CodeMirror host once. The controller owns the live manager
  // lifecycle, so changing UI Guides settings never restarts the Dart client.
  const flutterUiGuidesExtension = createTermuxFlutterUiGuidesExtension({
    getDocumentUri,
    fileTracker: dartAnalyzerFileTracker,
    controller: flutterUiGuidesController,
  });
  lsp.upsert(lsp.defineServer({
    id: DART_SERVER_ID,
    label: "Dart / Flutter (Termux)",
    languages: ["dart"],
    runtimes: [TERMUX_RUNTIME_ID],
    enabled: true,
    useWorkspaceFolders: true,
    // Match Dart-Code: advertise the modern experimental capability and keep
    // the initialization option for SDK versions that predate that capability.
    initializationOptions: {
      closingLabels: true,
      outline: true,
      flutterOutline: true,
      allowOpenUri: true,
      // Match Dart-Code defaults normally supplied by VS Code workspace configuration.
      suggestFromUnimportedLibraries: true,
      onlyAnalyzeProjectsWithOpenFiles: false,
    },
    transport: {
      kind: "stdio",
      command: "dart",
      args: ["language-server", "--protocol=lsp"],
    },
    clientConfig: {
      builtinExtensions: {
        inlayHints: false,
      },
      extensions: [
        codeLensExtension,
        inlayHintsExtension,
        semanticTokensExtension,
        closingLabelsExtension,
        flutterUiGuidesExtension,
        {
          clientCapabilities: {
            workspace: {
              applyEdit: true,
              configuration: true,
              workspaceFolders: true,
              workspaceEdit: {
                documentChanges: true,
                resourceOperations: [],
              },
            },
            experimental: {
              // Dart-Code advertises closing-label support through this
              // capability; keep the initialization option for older SDKs.
              closingLabels: {},
              commands: ["dart.goToLocation"],
              supportsWindowShowMessageRequest: true,
            },
          },
          notificationHandlers: {
            "dart/openUri": (_client: any, params: any): boolean =>
              handleDartOpenUri(params, lsp, findTermuxSafRoot(params?.uri)),
            "dart/textDocument/publishOutline": (_client: any, params: any): void =>
              publishDartOutline(params),
            "dart/textDocument/publishFlutterOutline": (_client: any, params: any): void => {
              if (typeof params?.uri === "string" && params?.outline && typeof params.outline === "object") {
                dartAnalyzerFileTracker.publishFlutterOutline(params.uri, params.outline);
              }
            },
          },
        } as any,
      ],
    },
    // Large Termux workspaces can take over two minutes to finish initial
    // analysis. Acode passes this value to LSPClient as its request timeout;
    // dartAnalysisReadiness restores the normal 30-second timeout afterwards.
    startupTimeout: 180000,
  }));

  // Snapshot the complete Dart server/runtime registry. This reveals whether
  // another enabled Dart server
  // is winning before our runtime provider is ever consulted.
  try {
    const servers = (lsp as any).servers?.listForLanguage?.("dart", { includeDisabled: true }) ?? [];
    const runtimes = (lsp as any).runtimes?.list?.() ?? [];
    console.info("[Termux Runtime] Dart LSP registry snapshot", {
      servers: servers.map((server: any) => ({
        id: server.id,
        label: server.label,
        enabled: server.enabled,
        runtimes: server.runtimes ?? null,
        transport: server.transport?.kind ?? null,
      })),
      runtimes: runtimes.map((runtime: any) => ({
        id: runtime.id,
        label: runtime.label,
        priority: runtime.priority ?? 0,
      })),
    });
  } catch (error) {
    console.error("[Termux Runtime] Could not inspect Dart LSP registry", error);
  }
}

// Dart-Code's Analyzer connects on each LanguageClient Running transition and
// repeats the request after an Analysis Server restart. Acode does not expose
// the same lifecycle hook to plugins, so Widget Preview performs the handshake
// after resolving the active initialized ClientState. Serialize it per client:
// multiple preview surfaces can start concurrently, but Analysis Server only
// permits one DTD connection per process.
type DtdConnection = { uri: string; promise: Promise<void> };
const dtdConnectionsByClient = new WeakMap<object, DtdConnection>();

export async function connectTermuxDartLspToDtd(lsp: LspApi, dtdUri: string, filePath?: string): Promise<void> {
  const manager = (lsp as any)?.clientManager;
  if (typeof manager?.getActiveClients !== "function") throw new Error("Acode clientManager.getActiveClients() is unavailable.");
  const activeStates = manager.getActiveClients();
  const lifecycle = filePath ? DartAnalysisLifecycle.forFile(filePath) : null;
  const lifecycleSessionId = lifecycle?.id ?? null;
  const states = activeStates.filter((state: any) =>
    String(state?.server?.id ?? "").toLowerCase() === DART_SERVER_ID &&
    state?.client?.connected === true &&
    typeof state?.client?.request === "function" &&
    state.client.serverCapabilities !== undefined &&
    (!lifecycleSessionId || (
      (state?.transport?.getDstermSessionId?.() ?? state?.transport?.dstermSessionId) === lifecycleSessionId
    ))
  );
  if (!states.length) {
    const snapshot = activeStates.map((state: any) => ({
      serverId: state?.server?.id ?? null,
      connected: state?.client?.connected ?? null,
      hasRequest: typeof state?.client?.request === "function",
      hasServerCapabilities: state?.client?.serverCapabilities !== undefined,
      rootUri: state?.rootUri ?? null,
      dstermSessionId: state?.transport?.getDstermSessionId?.() ?? state?.transport?.dstermSessionId ?? null,
    }));
    console.error("[Termux Runtime] No initialized Acode Dart LSP client is available for DTD connection", {
      stateCount: snapshot.length,
      lifecycleSessionId,
      states: snapshot,
    });
    throw new Error("No initialized Acode Dart LSP client with request() is available to connect to DTD.");
  }

  const state = states[0];
  const client = state.client as object & {
    request(method: string, params: unknown): Promise<unknown>;
  };
  const existing = dtdConnectionsByClient.get(client);
  if (existing) {
    if (existing.uri !== dtdUri) {
      await existing.promise;
      throw new Error("The active Dart Analysis Server is already bound to a different DTD URI. Restart the Dart LSP client before changing Widget Preview's DTD endpoint.");
    }
    await existing.promise;
    return;
  }

  // Acode wraps @acode.app/lsp-client and exposes request(), not VS Code's
  // sendRequest(). The request resolves only after Analysis Server has
  // connected and registered its LSP services with the target DTD.
  const connection: DtdConnection = {
    uri: dtdUri,
    promise: Promise.resolve().then(() => client.request("dart/connectToDtd", {
      uri: dtdUri,
      registerExperimentalHandlers: false,
    })).then(() => {
      console.info("[Termux Runtime] Dart Analysis Server connected to Widget Preview DTD", {
        serverId: state.server?.id ?? DART_SERVER_ID,
        dstermSessionId: state.transport?.getDstermSessionId?.() ?? state.transport?.dstermSessionId ?? null,
      });
    }),
  };
  dtdConnectionsByClient.set(client, connection);
  try {
    await connection.promise;
  } catch (error) {
    // -32015 only says that some DTD is active; it does not prove that the
    // requested URI owns the Lsp service. Never suppress it without proof.
    if (dtdConnectionsByClient.get(client) === connection) {
      dtdConnectionsByClient.delete(client);
    }
    throw error;
  }
}


/**
 * Mirrors Dart-Code's reconnect-on-LanguageClient-Running behavior using
 * Acode's available public API. Acode exposes ClientState snapshots but no
 * state-change event, so watch for replacement ClientState objects while the
 * preview is active and reconnect as soon as the replacement LSP session is
 * initialized; workspace analysis completion is not a DTD prerequisite.
 */
export function monitorTermuxDartLspDtd(
  lsp: LspApi,
  dtdUri: string,
  onError?: (error: unknown) => void,
  filePath?: string,
): () => void {
  const manager = (lsp as any)?.clientManager;
  if (typeof manager?.getActiveClients !== "function") {
    throw new Error("Acode clientManager.getActiveClients() is unavailable.");
  }

  const getActiveDartState = (): any | undefined => {
    const states = manager.getActiveClients();
    const lifecycle = filePath ? DartAnalysisLifecycle.forFile(filePath) : null;
    return Array.isArray(states) ? states.find((state: any) =>
      String(state?.server?.id ?? "").toLowerCase() === DART_SERVER_ID &&
      state?.client?.connected === true &&
      typeof state?.client?.request === "function" &&
      state.client.serverCapabilities !== undefined &&
      (!lifecycle || (state?.transport?.getDstermSessionId?.() ?? state?.transport?.dstermSessionId) === lifecycle.id)
    ) : undefined;
  };

  let currentClient: object | undefined = getActiveDartState()?.client;
  let connecting = false;
  let reportedFailure = false;
  let disposed = false;

  const poll = async (): Promise<void> => {
    if (disposed || connecting) return;
    const state = getActiveDartState();
    if (!state?.client || state.client === currentClient) return;

    connecting = true;
    try {
      // Dart-Code reconnects when LanguageClient returns to Running; it does
      // not wait for the workspace's first analysis pass. DTD registration
      // only requires the new LSP session to finish initialize/initialized.
      const lifecycle = filePath ? DartAnalysisLifecycle.forFile(filePath) : null;
      if (!lifecycle) {
        throw new Error("Replacement Dart LSP client has no live Analysis Server lifecycle.");
      }
      await lifecycle.onReady;
      if (disposed || getActiveDartState()?.client !== state.client) return;
      await connectTermuxDartLspToDtd(lsp, dtdUri, filePath);
      currentClient = state.client;
      reportedFailure = false;
      console.info("[Termux Runtime] Reconnected replacement Dart Analysis Server to the shared Widget Preview DTD", {
        serverId: state.server?.id ?? DART_SERVER_ID,
        dstermSessionId: state.transport?.getDstermSessionId?.() ?? state.transport?.dstermSessionId ?? null,
      });
    } catch (error) {
      if (!reportedFailure) {
        reportedFailure = true;
        onError?.(error);
      }
    } finally {
      connecting = false;
    }
  };

  const timer = setInterval(() => { void poll(); }, 1500);
  return () => {
    disposed = true;
    clearInterval(timer);
  };
}

async function disposeActiveDartClients(lsp: LspApi): Promise<number> {
  const clientManager = (lsp as any)?.clientManager;
  if (typeof clientManager?.getActiveClients !== "function") {
    throw new Error("Acode clientManager.getActiveClients() is unavailable.");
  }
  const states = clientManager.getActiveClients().filter((state: any) =>
    String(state?.server?.id ?? "").toLowerCase() === DART_SERVER_ID.toLowerCase()
  );
  const results = await Promise.allSettled(states.map(async (state: any) => {
    if (typeof state?.dispose !== "function") {
      throw new Error("Acode returned a Dart ClientState without its dispose() method.");
    }
    await state.dispose();
  }));
  const failures = results.filter(result => result.status === "rejected");
  if (failures.length) {
    throw new Error(`Failed to dispose ${failures.length} of ${states.length} active Dart LSP clients.`);
  }
  console.info("[Termux Runtime] Disposed active Dart LSP clients using getActiveClients()", {
    count: states.length,
  });
  return states.length;
}

export async function unregisterTermuxDartServer(lsp: LspApi): Promise<void> {
  dartAnalyzerFileTracker.dartOutlines.clear();
  dartAnalyzerFileTracker.clearFlutterOutline();
  cancelPendingStartupDartLspRestart();
  clearPendingEditorRestarts();
  try {
    await disposeActiveDartClients(lsp);
  } catch (error) {
    console.error("[Termux Runtime] Failed to dispose active Dart LSP clients during plugin shutdown", error);
  }
  lsp.servers.unregister(DART_SERVER_ID);
  lsp.unregisterRuntimeProvider(TERMUX_RUNTIME_ID);
}

/**
 * Dispose active ClientState objects through Acode's documented
 * getActiveClients() API, then recreate the active file's LSP extensions.
 * Do not assume the private clientManager.disposeServer() method exists.
 */
export async function restartTermuxDartLsp(lsp: LspApi): Promise<void> {
  if (!isActiveDartEditorDocument()) {
    throw new Error("Cannot restart the Termux Dart LSP because the active editor is not a Dart document.");
  }
  const editorManager = (globalThis as any).editorManager;
  const activeFile = editorManager?.activeFile;
  if (activeFile?.type !== "editor" || activeFile.loaded !== true ||
      activeFile.loading === true || !editorManager?.editor) {
    throw new Error("Cannot restart the Termux Dart LSP before Acode finishes loading the active Dart editor.");
  }
  if (typeof editorManager?.restartLsp !== "function") {
    throw new Error("Acode editorManager.restartLsp() is unavailable.");
  }
  const clientManager = (lsp as any)?.clientManager;
  if (typeof clientManager?.getActiveClients !== "function") {
    throw new Error("Acode clientManager.getActiveClients() is unavailable.");
  }
  const previousStates = new Set(clientManager.getActiveClients().filter((state: any) =>
    String(state?.server?.id ?? "").toLowerCase() === DART_SERVER_ID.toLowerCase()
  ));
  await disposeActiveDartClients(lsp);
  console.info("[Termux Runtime] Requesting Acode to recreate the active Dart LSP client");
  editorManager.restartLsp();

  // restartLsp() returns void; wait until the replacement ClientState exists
  // so the caller can distinguish a real restart from a no-op.
  const deadline = Date.now() + 45000;
  while (Date.now() < deadline) {
    const active = clientManager.getActiveClients().find((state: any) =>
      String(state?.server?.id ?? "").toLowerCase() === DART_SERVER_ID.toLowerCase() &&
      !previousStates.has(state)
    );
    if (active) {
      console.info("[Termux Runtime] Acode created a fresh Dart LSP ClientState", {
        serverId: active.server?.id,
        dstermSessionId: active.transport?.getDstermSessionId?.() ??
          active.transport?.dstermSessionId ?? null,
      });
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error("Timed out waiting for Acode to create a fresh Dart LSP ClientState after restartLsp().");
}


/** Returns whether the active editor is a Dart document. */
export function isActiveDartEditorDocument(): boolean {
  const activeFile = (globalThis as any).editorManager?.activeFile;
  if (!activeFile) return false;
  const mode = String(activeFile.mode ?? activeFile.currentMode ?? activeFile.languageId ?? "").toLowerCase();
  if (mode === "dart") return true;
  const names = [activeFile.name, activeFile.filename, activeFile.uri, activeFile.file?.uri]
    .filter((value): value is string => typeof value === "string");
  return names.some(value => /\.dart(?:$|[?#])/i.test(value));
}

let startupRestartGeneration = 0;

/**
 * Wait for Acode to finish restoring its active editor before asking it to
 * configure LSP. On cold app starts, the active EditorFile can exist before
 * it is loaded and attached to an EditorView; restartLsp() silently returns
 * in that state.
 *
 * Returns false only when the plugin is unloaded while waiting.
 */
export async function restartTermuxDartLspWhenReady(
  lsp: LspApi,
  timeoutMs = 90000,
): Promise<boolean> {
  const generation = ++startupRestartGeneration;
  const startedAt = Date.now();
  const deadline = startedAt + timeoutMs;
  let lastState = "";

  console.info("[Termux Runtime] Waiting for Acode to restore the active Dart editor", {
    timeoutMs,
  });

  while (generation === startupRestartGeneration && Date.now() < deadline) {
    const manager = (globalThis as any).editorManager;
    const file = manager?.activeFile;
    const ready = isActiveDartEditorDocument() &&
      file?.type === "editor" &&
      file.loaded === true &&
      file.loading !== true &&
      !!manager?.editor;

    const state = {
      isDart: isActiveDartEditorDocument(),
      fileType: file?.type ?? null,
      loaded: file?.loaded ?? null,
      loading: file?.loading ?? null,
      hasEditorView: !!manager?.editor,
      fileUri: file?.uri ?? null,
    };
    const signature = JSON.stringify(state);
    if (signature !== lastState) {
      lastState = signature;
      console.info("[Termux Runtime] Startup editor readiness", state);
    }

    if (ready) {
      if (generation !== startupRestartGeneration) return false;

      // Registering the provider is sufficient for Acode to initialize the
      // restored Dart file. Do not tear down a healthy client merely to force
      // a second initialization during plugin startup.
      const activeClient = (lsp as any)?.clientManager?.getActiveClients?.().find((state: any) =>
        String(state?.server?.id ?? "").toLowerCase() === DART_SERVER_ID &&
        state?.client?.connected === true
      );
      if (activeClient) {
        console.info("[Termux Runtime] Restored Dart editor already has a connected LSP client; skipped redundant startup restart", {
          waitElapsedMs: Date.now() - startedAt,
          fileUri: file.uri,
          dstermSessionId: activeClient.transport?.getDstermSessionId?.() ??
            activeClient.transport?.dstermSessionId ?? null,
        });
        return true;
      }

      console.info("[Termux Runtime] Restored Dart editor is ready; no active client exists, requesting initial LSP recovery", {
        waitElapsedMs: Date.now() - startedAt,
        fileUri: file.uri,
      });
      await restartTermuxDartLsp(lsp);
      return true;
    }

    await new Promise(resolve => setTimeout(resolve, 200));
  }

  if (generation !== startupRestartGeneration) return false;
  throw new Error(`Timed out after ${timeoutMs}ms waiting for Acode to finish restoring the active Dart editor. Last observed state: ${lastState || "no editor state available"}`);
}

/** Cancel a pending startup recovery when the plugin is unloaded. */
export function cancelPendingStartupDartLspRestart(): void {
  startupRestartGeneration++;
}

/**
 * Returns whether the active Acode document maps to the URI used by the
 * existing LSP client. null means Acode does not expose enough identity
 * information to make a safe decision.
 */
export function isActiveEditorDocumentUri(documentUri: string): boolean | null {
  const manager = (globalThis as any).editorManager;
  const activeFile = manager?.activeFile;
  if (!activeFile) return null;

  const candidates = [
    activeFile.uri,
    activeFile.file?.uri,
    activeFile.fileUri,
  ].filter((value): value is string => typeof value === "string" && value.length > 0);

  if (!candidates.length) return null;

  const mapped = candidates.map((uri) => getTermuxDocumentUri(uri) ?? uri);
  return mapped.includes(documentUri);
}
