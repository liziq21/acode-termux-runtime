const TERMUX_RUNTIME_ID = "termux";
const DART_SERVER_ID = "dart-termux";
const DEFAULT_BRIDGE_URL = "ws://127.0.0.1:3030";

type LspApi = Acode.LspApi;

type RuntimeUi = {
  toast: (message: string, duration?: number) => void;
  alert: (title: string, message: string, onhide?: () => void) => void;
};

let runtimeUi: RuntimeUi | null = null;
let selectionNotified = false;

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

function toTermuxUri(uri: string | null | undefined): string | null {
  if (!uri) return null;
  if (uri.startsWith("file:///storage/emulated/0")) {
    return uri.replace("file:///storage/emulated/0",
      "file:///data/data/com.termux/files/home/storage/shared");
  }
  if (uri.startsWith("file:///sdcard")) {
    return uri.replace("file:///sdcard",
      "file:///data/data/com.termux/files/home/storage/shared");
  }
  if (uri.startsWith("file:///data/data/com.termux/files/home/")) {
    return uri;
  }
  return null;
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

export function createTermuxRuntime(): Acode.LspRuntimeProvider {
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
      const accepted = !!server.runtimes?.includes(TERMUX_RUNTIME_ID) &&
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
      console.info("[Termux Runtime] canHandle", details);

      if (accepted && !selectionNotified) {
        selectionNotified = true;
        notify("Termux Runtime 已被 Acode 选中，正在解析项目路径。", 5000);
      }
      return accepted;
    },

    resolveUris(_server, context) {
      const originalDocument = getDocumentUri(context);
      const originalRoot = getRootUri(context);
      const documentUri = toTermuxUri(originalDocument);
      const rootUri = toTermuxUri(originalRoot);

      // SAF content URIs are opaque document identifiers, not filesystem paths.
      // Never guess a Termux path from the URI or Acode's temporary cache.
      if (!documentUri) {
        showDiagnostic("Termux Runtime：SAF 路径映射失败", {
          ...getContextDetails(context),
          reason: "当前文档 URI 不是可直接映射的 file:// URI。请把此弹窗内容发回。",
        });
        return null;
      }

      const result = {
        documentUri,
        rootUri,
        scope: rootUri ? "workspace" as const : "document" as const,
      };
      console.info("[Termux Runtime] resolveUris result", result);
      return result;
    },

    async start(server, context) {
      const command = server.transport?.command || "dart";
      const args = server.transport?.args || ["language-server", "--protocol=lsp"];
      const originalRoot = getRootUri(context);
      const originalDocument = getDocumentUri(context);
      const termuxRoot = toTermuxUri(originalRoot);
      const termuxDocument = toTermuxUri(originalDocument);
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

      const endpoint = new URL("/dart", DEFAULT_BRIDGE_URL);
      endpoint.searchParams.set("args", [command, ...args].join(","));
      endpoint.searchParams.set("type", "stdio");
      endpoint.searchParams.set("root", rootPath);
      console.info("[Termux Runtime] Connecting to bridge", {
        endpoint: endpoint.toString(),
        command,
        args,
        rootPath,
      });
      notify(`正在连接 Termux wslsp：${rootPath}`, 5000);
      return { kind: "websocket", providerId: TERMUX_RUNTIME_ID, url: endpoint.toString() };
    },
  };
}

export function registerTermuxDartServer(lsp: LspApi): void {
  selectionNotified = false;
  lsp.unregisterRuntimeProvider(TERMUX_RUNTIME_ID);
  lsp.registerRuntimeProvider(createTermuxRuntime());
  lsp.upsert(lsp.defineServer({
    id: DART_SERVER_ID,
    label: "Dart / Flutter (Termux)",
    languages: ["dart"],
    runtimes: [TERMUX_RUNTIME_ID],
    enabled: true,
    useWorkspaceFolders: true,
    transport: {
      kind: "stdio",
      command: "dart",
      args: ["language-server", "--protocol=lsp"],
    },
    startupTimeout: 30000,
  }));
}

export function unregisterTermuxDartServer(lsp: LspApi): void {
  lsp.servers.unregister(DART_SERVER_ID);
  lsp.unregisterRuntimeProvider(TERMUX_RUNTIME_ID);
}
