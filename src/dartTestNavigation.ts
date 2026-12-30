import {
  getTermuxPathForUri,
  navigateToDartLocationFromCommand,
  notifyRuntime,
} from "./termuxRuntime";

type CommandsApi = {
  addCommand(descriptor: { name: string; description: string; exec: (view: any) => void }): void;
  removeCommand(name: string): void;
};

type FsEntry = { name?: string; url?: string; isDirectory?: boolean; isFile?: boolean };
type AcodeFs = {
  exists(): Promise<boolean>;
  lsDir?(): Promise<FsEntry[]>;
};

const GO_COMMAND = "dart.goToTestOrImplementationFile";
const FIND_COMMAND = "dart.findTestOrImplementationFile";
const MAX_SCAN_ENTRIES = 2500;
const MAX_SCAN_DEPTH = 12;

function fileUri(path: string): string {
  return "file://" + path.split("/").map((part, index) =>
    index === 0 ? "" : encodeURIComponent(part)
  ).join("/");
}

function isInside(parent: string, child: string): boolean {
  const normalizedParent = parent.replace(/\/+$/, "");
  return child === normalizedParent || child.startsWith(normalizedParent + "/");
}

function basename(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

function dirname(path: string): string {
  const index = path.lastIndexOf("/");
  return index > 0 ? path.slice(0, index) : "/";
}

function relativeTo(path: string, root: string): string | null {
  if (!isInside(root, path) || path === root) return null;
  return path.slice(root.replace(/\/+$/, "").length + 1);
}

function classifyAndMap(filePath: string, root: string): { isTest: boolean; target: string; searchName: string } | null {
  const relative = relativeTo(filePath, root);
  if (!relative || !relative.endsWith(".dart")) return null;
  const segments = relative.split("/");
  const first = segments[0];
  const name = basename(relative);
  if (first === "lib") {
    const mapped = segments.slice(1);
    if (!mapped.length) return null;
    const stem = name.slice(0, -".dart".length);
    mapped[mapped.length - 1] = stem + "_test.dart";
    return {
      isTest: false,
      target: [root, "test", ...mapped].join("/"),
      searchName: stem + "_test.dart",
    };
  }
  if ((first === "test" || first === "integration_test") && name.endsWith("_test.dart")) {
    const mapped = segments.slice(1);
    if (!mapped.length) return null;
    mapped[mapped.length - 1] = name.slice(0, -"_test.dart".length) + ".dart";
    return {
      isTest: true,
      target: [root, "lib", ...mapped].join("/"),
      searchName: basename(relative).slice(0, -"_test.dart".length) + ".dart",
    };
  }
  return null;
}

async function getProjectRoot(filePath: string, fsFactory: (uri: string) => Promise<AcodeFs>): Promise<string> {
  const home = "/data/data/com.termux/files/home";
  let directory = dirname(filePath);
  while (isInside(home, directory)) {
    try {
      if (await (await fsFactory(fileUri(directory + "/pubspec.yaml"))).exists()) return directory;
    } catch { /* Continue to the parent package root. */ }
    const parent = dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  return dirname(filePath);
}

async function collectMatchingFiles(
  roots: string[],
  targetName: string,
  fsFactory: (uri: string) => Promise<AcodeFs>,
): Promise<string[]> {
  const queue = roots.map(path => ({ path, depth: 0 }));
  const visited = new Set<string>();
  const matches: string[] = [];
  let scanned = 0;
  while (queue.length && scanned < MAX_SCAN_ENTRIES) {
    const current = queue.shift()!;
    if (current.depth > MAX_SCAN_DEPTH || visited.has(current.path)) continue;
    visited.add(current.path);
    let entries: FsEntry[];
    try {
      entries = await (await fsFactory(fileUri(current.path))).lsDir?.() ?? [];
    } catch { continue; }
    scanned += entries.length;
    for (const entry of entries) {
      const name = typeof entry.name === "string" ? entry.name : "";
      const childPath = entry.url?.startsWith("file://")
        ? getTermuxPathForUri(entry.url) ?? current.path + "/" + name
        : current.path + "/" + name;
      if (entry.isDirectory) {
        if (name !== ".dart_tool" && name !== "build" && name !== ".git") {
          queue.push({ path: childPath, depth: current.depth + 1 });
        }
      } else if (entry.isFile && name === targetName) {
        matches.push(childPath);
      }
      if (scanned >= MAX_SCAN_ENTRIES) break;
    }
  }
  return [...new Set(matches)];
}

async function selectTarget(paths: string[]): Promise<string | null> {
  if (paths.length === 1) return paths[0];
  const select = (globalThis as any).acode?.require?.("select") as
    | ((title: string, items: Array<{ value: string; text: string }>) => Promise<string | undefined>)
    | undefined;
  if (typeof select !== "function") {
    notifyRuntime("找到多个测试/实现文件，但当前 Acode 环境无法显示选择列表。");
    return null;
  }
  const chosen = await select("Dart: Find Test/Implementation File", paths.map((path, index) => ({
    value: String(index),
    text: path,
  })));
  const index = Number.parseInt(String(chosen), 10);
  return Number.isInteger(index) && index >= 0 && index < paths.length ? paths[index] : null;
}

async function runNavigation(lsp: any, findAll: boolean, providedView: any): Promise<void> {
  const manager = (globalThis as any).editorManager;
  const file = manager?.activePane?.activeFile ?? manager?.activeFile;
  const view = providedView?.state ? providedView : manager?.editor;
  if (!file || file.type !== "editor" || file.loading || file.loaded === false ||
      !view?.state?.doc || view.destroyed || manager?.editor !== view) {
    notifyRuntime("请先打开并激活一个已加载的 Dart 文件。");
    return;
  }
  const uri = file.uri ?? file.file?.uri;
  const filePath = typeof uri === "string" ? getTermuxPathForUri(uri) : null;
  if (!filePath || !filePath.endsWith(".dart")) {
    notifyRuntime("当前 Dart 文件没有可访问的 Termux 路径。");
    return;
  }
  const states = lsp?.clientManager?.getActiveClients?.() ?? [];
  const state = states.find((candidate: any) =>
    candidate?.server?.id === "dart-termux" &&
    candidate?.client?.connected === true &&
    typeof candidate?.client?.workspace?.getFile === "function"
  );
  const client = state?.client;
  if (!client) {
    notifyRuntime("当前 Dart LSP 尚未连接。");
    return;
  }
  const fsFactory = (globalThis as any).acode?.require?.("fs");
  if (typeof fsFactory !== "function") {
    notifyRuntime("当前 Acode 环境无法访问文件系统。");
    return;
  }

  try {
    const root = await getProjectRoot(filePath, fsFactory);
    const mapping = classifyAndMap(filePath, root);
    if (!mapping) {
      notifyRuntime("当前文件不符合 Dart-Code 默认的 lib/ 与 test/ 文件映射规则。");
      return;
    }
    const candidates: string[] = [];
    if (!findAll) {
      if (await (await fsFactory(fileUri(mapping.target))).exists()) candidates.push(mapping.target);
    } else {
      const searchRoots = mapping.isTest
        ? [root + "/lib"]
        : [root + "/test", root + "/integration_test"];
      candidates.push(...await collectMatchingFiles(searchRoots, mapping.searchName, fsFactory));
    }
    const targetPath = await selectTarget(candidates);
    if (!targetPath) {
      notifyRuntime(findAll
        ? "没有找到匹配的测试/实现文件。"
        : "对应文件不存在。可使用 Dart: Find Test/Implementation File 搜索其他匹配项。");
      return;
    }
    const location = {
      uri: fileUri(targetPath),
      range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
    };
    if (!await navigateToDartLocationFromCommand(location, lsp)) {
      notifyRuntime("Acode 无法打开测试/实现文件。");
    }
  } catch (error) {
    console.error("[Termux Runtime] Test/implementation navigation failed", error);
    notifyRuntime(error instanceof Error
      ? `测试/实现文件导航失败：${error.message}`
      : "测试/实现文件导航失败。", 7000);
  }
}

export function registerDartTestNavigationCommands(lsp: any): () => void {
  const commands = (globalThis as any).acode?.require?.("commands") as CommandsApi | undefined;
  if (typeof commands?.addCommand !== "function" || typeof commands?.removeCommand !== "function") {
    throw new Error("Acode Commands API is unavailable; cannot register Dart test navigation commands.");
  }
  commands.addCommand({
    name: GO_COMMAND,
    description: "Dart: Go to Test/Implementation File",
    exec: view => { void runNavigation(lsp, false, view); },
  });
  commands.addCommand({
    name: FIND_COMMAND,
    description: "Dart: Find Test/Implementation File",
    exec: view => { void runNavigation(lsp, true, view); },
  });
  return () => {
    for (const name of [GO_COMMAND, FIND_COMMAND]) {
      try { commands.removeCommand(name); }
      catch (error) {
        console.warn("[Termux Runtime] Could not unregister Dart test navigation command", { name, error });
      }
    }
  };
}
