const TERMUX_RUNTIME_ID = "termux";
const DART_SERVER_ID = "dart-termux";
const DEFAULT_BRIDGE_URL = "ws://127.0.0.1:3030";

type LspApi = Acode.LspApi;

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

function logContext(stage: string, context: Acode.LspRuntimeContext): void {
  console.info("[Termux Runtime]", stage, {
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
  });
}

function getDocumentUri(context: Acode.LspRuntimeContext): string | null {
  return context.originalDocumentUri || context.documentUri || context.uri || null;
}

function getRootUri(context: Acode.LspRuntimeContext): string | null {
  return context.originalRootUri || context.rootUri || null;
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

      console.info("[Termux Runtime] canHandle", {
        serverId: server.id,
        workspaceKind: context.workspaceKind,
        uri: context.uri,
        rootUri,
        documentUri,
        fileUri: context.file?.uri,
        decision: accepted,
      });
      return accepted;
    },

    resolveUris(_server, context) {
      logContext("resolveUris input", context);
      const originalDocument = getDocumentUri(context);
      const originalRoot = getRootUri(context);
      const documentUri = toTermuxUri(originalDocument);
      const rootUri = toTermuxUri(originalRoot);

      // SAF content URIs are opaque document identifiers, not filesystem paths.
      // Do not guess a Termux path from the URI or from Acode's temporary cache.
      if (!documentUri) {
        console.warn("[Termux Runtime] SAF URI cannot yet be mapped to a Termux file path", {
          workspaceKind: context.workspaceKind,
          originalDocumentUri: originalDocument,
          normalizedDocumentUri: (context as Acode.LspRuntimeContext & { normalizedDocumentUri?: string }).normalizedDocumentUri,
          fileUri: context.file?.uri,
          cacheFile: getCacheFile(context),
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
      logContext("start", context);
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
        const details = {
          workspaceKind: context.workspaceKind,
          originalRootUri: originalRoot,
          originalDocumentUri: originalDocument,
          normalizedDocumentUri: (context as Acode.LspRuntimeContext & { normalizedDocumentUri?: string }).normalizedDocumentUri,
          fileUri: context.file?.uri,
          cacheFile: getCacheFile(context),
        };
        console.error("[Termux Runtime] Cannot determine a real Termux workspace path", details);
        throw new Error(
          "Termux Runtime cannot map this SAF workspace to a Termux filesystem path yet. See the [Termux Runtime] diagnostics in Acode's console."
        );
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
      return { kind: "websocket", providerId: TERMUX_RUNTIME_ID, url: endpoint.toString() };
    },
  };
}

export function registerTermuxDartServer(lsp: LspApi): void {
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
