import {
  getTermuxPathForUri,
  isActiveDartEditorDocument,
  navigateToDartLocationFromCommand,
  notifyRuntime,
} from "./termuxRuntime";

const DART_SERVER_ID = "dart-termux";

type NavigationCommand = {
  id: string;
  title: string;
  method: string;
  noResults: string;
  multiple?: boolean;
};

type CommandsApi = {
  addCommand(descriptor: {
    name: string;
    description: string;
    exec: (view: any) => void;
  }): void;
  removeCommand(name: string): void;
};

const NAVIGATION_COMMANDS: NavigationCommand[] = [
  {
    id: "dart.goToSuper",
    title: "Dart: Go to Super",
    method: "dart/textDocument/super",
    noResults: "没有找到对应的父类或父成员。",
  },
  {
    id: "dart.goToImports",
    title: "Dart: Go to Imports",
    method: "dart/textDocument/imports",
    noResults: "当前元素没有可跳转的 Import。",
    multiple: true,
  },
  {
    id: "dart.goToAugmented",
    title: "Dart: Go to Augmented",
    method: "dart/textDocument/augmented",
    noResults: "没有找到对应的 Augmented 声明。",
  },
  {
    id: "dart.goToAugmentation",
    title: "Dart: Go to Augmentation",
    method: "dart/textDocument/augmentation",
    noResults: "没有找到对应的 Augmentation 声明。",
  },
];

function isLocation(value: any): boolean {
  return !!value && typeof value.uri === "string" &&
    Number.isInteger(value.range?.start?.line) &&
    Number.isInteger(value.range?.start?.character) &&
    Number.isInteger(value.range?.end?.line) &&
    Number.isInteger(value.range?.end?.character);
}

function locationLabel(location: any, index: number): string {
  const path = getTermuxPathForUri(location.uri) ?? location.uri;
  return `${path}:${location.range.start.line + 1}`;
}

async function selectImportLocation(locations: any[]): Promise<any | null> {
  const select = (globalThis as any).acode?.require?.("select") as
    | ((title: string, items: Array<{ value: string; text: string }>) => Promise<string | undefined>)
    | undefined;
  if (typeof select !== "function") {
    notifyRuntime("当前 Acode 环境无法显示多个 Import 跳转目标。");
    return null;
  }
  const selected = await select("Dart: Go to Imports", locations.map((location, index) => ({
    value: String(index),
    text: locationLabel(location, index),
  })));
  if (selected == null) return null;
  const index = Number.parseInt(selected, 10);
  return Number.isInteger(index) && index >= 0 && index < locations.length
    ? locations[index]
    : null;
}

async function executeNavigationCommand(
  lsp: any,
  command: NavigationCommand,
  providedView: any,
): Promise<void> {
  if (!isActiveDartEditorDocument()) {
    notifyRuntime("请先打开并激活一个 Dart 文件。");
    return;
  }

  const manager = (globalThis as any).editorManager;
  const view = providedView?.state ? providedView : manager?.editor;
  if (!view?.state?.doc || view.destroyed || (manager?.editor && manager.editor !== view)) {
    notifyRuntime("当前 Dart 编辑器尚未准备好。");
    return;
  }

  const states = lsp?.clientManager?.getActiveClients?.() ?? [];
  const state = states.find((candidate: any) =>
    candidate?.server?.id === DART_SERVER_ID &&
    candidate?.client?.connected === true &&
    Array.isArray(candidate?.client?.workspace?.files)
  );
  const client = state?.client;
  if (!client) {
    notifyRuntime("当前 Dart LSP 尚未连接。");
    return;
  }

  const file = client.workspace.files.find((candidate: any) =>
    typeof candidate?.getView === "function" && candidate.getView(view) === view
  );
  if (!file || typeof file.uri !== "string") {
    notifyRuntime("当前文件尚未加入 Dart LSP 工作区，请稍后重试。");
    return;
  }

  const selection = view.state.selection?.main;
  const offset = Number.isInteger(selection?.head) ? selection.head : selection?.from;
  if (!Number.isInteger(offset) || offset < 0 || offset > view.state.doc.length) {
    notifyRuntime("无法读取当前光标位置。");
    return;
  }

  const line = view.state.doc.lineAt(offset);
  const params = {
    textDocument: { uri: file.uri },
    position: { line: line.number - 1, character: offset - line.from },
  };

  try {
    // Match Dart-Code: synchronize pending document changes before requesting
    // a position-sensitive navigation result from the analysis server.
    client.sync();
    const result = await client.request(command.method, params);
    const locations = command.multiple
      ? (Array.isArray(result) ? result.filter(isLocation) : [])
      : (isLocation(result) ? [result] : []);

    if (!locations.length) {
      notifyRuntime(command.noResults);
      return;
    }

    const target = locations.length === 1
      ? locations[0]
      : await selectImportLocation(locations);
    if (!target) return;

    const navigated = await navigateToDartLocationFromCommand(target, lsp);
    if (!navigated) notifyRuntime("Acode 无法打开 Dart 导航目标。");
  } catch (error) {
    console.error("[Termux Runtime] Dart navigation command failed", {
      command: command.id,
      error,
    });
    notifyRuntime(error instanceof Error
      ? `Dart 导航失败：${error.message}`
      : "Dart 导航失败，请检查 LSP 日志。", 7000);
  }
}

export function registerDartNavigationCommands(lsp: any): () => void {
  const commands = (globalThis as any).acode?.require?.("commands") as CommandsApi | undefined;
  if (typeof commands?.addCommand !== "function" ||
      typeof commands?.removeCommand !== "function") {
    throw new Error("Acode Commands API is unavailable; cannot register Dart navigation commands.");
  }

  for (const command of NAVIGATION_COMMANDS) {
    commands.addCommand({
      name: command.id,
      description: command.title,
      exec: view => {
        void executeNavigationCommand(lsp, command, view);
      },
    });
  }

  return () => {
    for (const command of NAVIGATION_COMMANDS) {
      try {
        commands.removeCommand(command.id);
      } catch (error) {
        console.warn("[Termux Runtime] Could not unregister Dart navigation command", {
          command: command.id,
          error,
        });
      }
    }
  };
}
