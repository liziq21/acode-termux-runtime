const TERMUX_RUNTIME_ID = "termux";
const DART_SERVER_ID = "dart-termux";
const DEFAULT_BRIDGE_URL = "ws://127.0.0.1:3030";

type RuntimeContext = {
  uri?: string;
  rootUri?: string | null;
  originalRootUri?: string | null;
  documentUri?: string | null;
  originalDocumentUri?: string;
  workspaceKind?: string;
};

type ServerDefinition = {
  id: string;
  runtimes?: string[];
  transport?: { command?: string; args?: string[] };
};

type RuntimeProvider = {
  id: string;
  label: string;
  priority: number;
  canHandle(server: ServerDefinition, context: RuntimeContext): boolean;
  resolveUris(server: ServerDefinition, context: RuntimeContext): {
    documentUri: string | null;
    rootUri: string | null;
    scope: "workspace" | "document";
  };
  start(server: ServerDefinition, context: RuntimeContext): Promise<{
    kind: "websocket";
    providerId: string;
    url: string;
  }>;
};

type LspApi = {
  registerRuntimeProvider(provider: RuntimeProvider): void;
  unregisterRuntimeProvider(id: string): void;
  defineServer(options: Record<string, unknown>): unknown;
  upsert(server: unknown): void;
  servers: { unregister(id: string): void };
};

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
  if (uri.startsWith("file:///data/data/com.termux/files/home/storage/shared")) {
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

export function createTermuxRuntime(): RuntimeProvider {
  return {
    id: TERMUX_RUNTIME_ID,
    label: "Termux",
    priority: 20,

    canHandle(server, context) {
      if (!server.runtimes?.includes(TERMUX_RUNTIME_ID)) return false;
      const documentUri = context.originalDocumentUri || context.documentUri || context.uri;
      const rootUri = context.originalRootUri || context.rootUri;
      return isSharedStorageUri(documentUri) || isSharedStorageUri(rootUri);
    },

    resolveUris(_server, context) {
      const originalDocument = context.originalDocumentUri || context.documentUri || context.uri;
      const originalRoot = context.originalRootUri || context.rootUri || null;
      const documentUri = toTermuxUri(originalDocument);
      const rootUri = toTermuxUri(originalRoot);
      if (!documentUri) {
        throw new Error("Termux Runtime supports projects in Android shared storage only.");
      }
      return { documentUri, rootUri, scope: rootUri ? "workspace" : "document" };
    },

    async start(server, context) {
      const command = server.transport?.command || "dart";
      const args = server.transport?.args || ["language-server", "--protocol=lsp"];
      const originalRoot = context.originalRootUri || context.rootUri || null;
      const originalDocument = context.originalDocumentUri || context.documentUri || context.uri;
      const termuxRoot = toTermuxUri(originalRoot);
      const termuxDocument = toTermuxUri(originalDocument);
      const documentPath = termuxDocument ? uriToPath(termuxDocument) : null;
      const rootPath = (termuxRoot ? uriToPath(termuxRoot) : null) ||
        (documentPath ? directoryOf(documentPath) : null);
      if (!rootPath) throw new Error("Unable to determine the Termux workspace path.");

      const endpoint = new URL("/dart", DEFAULT_BRIDGE_URL);
      endpoint.searchParams.set("args", [command, ...args].join(","));
      endpoint.searchParams.set("type", "stdio");
      endpoint.searchParams.set("root", rootPath);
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
