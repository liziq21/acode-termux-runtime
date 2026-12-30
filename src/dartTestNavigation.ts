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
type AcodeFs = { exists(): Promise<boolean>; lsDir?(): Promise<FsEntry[]> };
export type DartTestFileMappings = Record<string, string | string[]>;
type ParsedPattern = { body: string; globstar: boolean };
type Captures = { prefix?: string; dir?: string; name?: string };
type Specificity = [number, number, number, number];
type RuleMatch = { index: number; specificity: Specificity };
type DirectionState = { best?: RuleMatch; candidates: string[]; searchNames: string[] };

const GO_COMMAND = "dart.goToTestOrImplementationFile";
const FIND_COMMAND = "dart.findTestOrImplementationFile";
const MAX_SCAN_ENTRIES = 2500;
const MAX_SCAN_DEPTH = 12;
const DEFAULT_MAPPINGS: DartTestFileMappings = {
  "**/lib/${dir}/${name}.dart": ["**/test/${dir}/${name}_test.dart"],
  "**/lib/src/${dir}/${name}.dart": ["**/test/${dir}/${name}_test.dart"],
  "${dir}/${name}.dart": ["${dir}/${name}_test.dart"],
};

function fileUri(path: string): string {
  return "file://" + path.split("/").map((part, index) =>
    index === 0 ? "" : encodeURIComponent(part)
  ).join("/");
}
function isInside(parent: string, child: string): boolean {
  const normalized = parent.replace(/\/+$/, "");
  return child === normalized || child.startsWith(normalized + "/");
}
function basename(path: string): string { return path.slice(path.lastIndexOf("/") + 1); }
function dirname(path: string): string {
  const index = path.lastIndexOf("/");
  return index > 0 ? path.slice(0, index) : "/";
}
function normalizePattern(pattern: string): ParsedPattern {
  const normalized = pattern.replace(/\\/g, "/").replace(/\/{2,}/g, "/").replace(/^(?:\.\/|\/)+/, "");
  const globstar = normalized.startsWith("**/");
  return { body: globstar ? normalized.slice(3) : normalized, globstar };
}
function escapeRegExp(value: string): string { return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }
function patternVariants(body: string): Array<{ regex: RegExp; dirMode: "empty" | "nonEmpty" }> {
  const hasDir = body.includes("${dir}");
  const modes: Array<"empty" | "nonEmpty"> = hasDir ? ["empty", "nonEmpty"] : ["empty"];
  return modes.map(dirMode => {
    let seenDir = false;
    let seenName = false;
    let regex = "";
    const token = /\$\{dir\}|\$\{name\}/g;
    let cursor = 0;
    for (const match of body.matchAll(token)) {
      const at = match.index!;
      regex += escapeRegExp(body.slice(cursor, at));
      cursor = at + match[0].length;
      if (match[0] === "${dir}") {
        if (dirMode === "empty") {
          if ((at === 0 || body[at - 1] === "/") && body[cursor] === "/") cursor++;
        } else if (!seenDir) {
          seenDir = true;
          regex += "(?<dir>.+?)";
        } else regex += "(?:\\k<dir>)";
      } else if (!seenName) {
        seenName = true;
        regex += "(?<name>[^/]+)";
      } else regex += "(?:\\k<name>)";
    }
    regex += escapeRegExp(body.slice(cursor));
    return { regex: new RegExp("^" + regex + "$"), dirMode };
  });
}
function leadingGlobstarSplits(path: string): Array<{ prefix: string; remainder: string }> {
  const result = [{ prefix: "", remainder: path }];
  let cursor = 0;
  while (true) {
    const slash = path.indexOf("/", cursor);
    if (slash < 0) break;
    result.push({ prefix: path.slice(0, slash), remainder: path.slice(slash + 1) });
    cursor = slash + 1;
  }
  return result;
}
function matchPattern(path: string, pattern: ParsedPattern): Captures[] {
  if (!pattern.body) return [];
  const variants = patternVariants(pattern.body);
  const splits = pattern.globstar ? leadingGlobstarSplits(path) : [{ prefix: undefined as any, remainder: path }];
  const results: Captures[] = [];
  for (const split of splits) {
    for (const variant of variants) {
      const match = variant.regex.exec(split.remainder);
      if (match) {
        results.push({
          prefix: split.prefix,
          dir: pattern.body.includes("${dir}") ? match.groups?.dir ?? "" : undefined,
          name: pattern.body.includes("${name}") ? match.groups?.name : undefined,
        });
        break;
      }
    }
  }
  return results;
}
function transformBody(body: string, captures: Captures): string {
  const token = /\$\{dir\}|\$\{name\}/g;
  let output = "";
  let cursor = 0;
  for (const match of body.matchAll(token)) {
    const at = match.index!;
    output += body.slice(cursor, at);
    cursor = at + match[0].length;
    if (match[0] === "${dir}") {
      const value = captures.dir ?? "";
      if (value) output += value;
      else if ((at === 0 || body[at - 1] === "/") && body[cursor] === "/") cursor++;
    } else output += captures.name ?? "";
  }
  return output + body.slice(cursor);
}
function substitute(pattern: ParsedPattern, captures: Captures): string | undefined {
  if (pattern.globstar && captures.prefix === undefined) return undefined;
  if (pattern.body.includes("${dir}") && captures.dir === undefined) return undefined;
  if (pattern.body.includes("${name}") && captures.name === undefined) return undefined;
  const body = transformBody(pattern.body, captures);
  return pattern.globstar && captures.prefix ? captures.prefix + "/" + body : body;
}
function targetSearchName(pattern: ParsedPattern, captures: Captures): string | undefined {
  const nameTemplate = basename(pattern.body);
  if (!nameTemplate || (nameTemplate.includes("${dir}") && captures.dir === undefined) ||
      (nameTemplate.includes("${name}") && captures.name === undefined)) return undefined;
  return transformBody(nameTemplate, captures) || undefined;
}
function specificity(pattern: ParsedPattern): Specificity {
  const segments = pattern.body.split("/");
  const dirs = segments.slice(0, -1);
  const file = segments[segments.length - 1] ?? "";
  return [
    !pattern.globstar && !pattern.body.includes("${dir}") && !pattern.body.includes("${name}") ? 1 : 0,
    dirs.filter(s => !s.includes("${dir}") && !s.includes("${name}")).length,
    file.replace(/\$\{dir\}|\$\{name\}/g, "").length,
    pattern.globstar ? 0 : 1,
  ];
}
function compareSpecificity(a: Specificity, b: Specificity): number {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}
function pickBest(current: RuleMatch | undefined, index: number, score: Specificity): RuleMatch {
  return !current || compareSpecificity(score, current.specificity) > 0 ? { index, specificity: score } : current;
}
function recognizedAsTest(relative: string): boolean {
  const parts = relative.split("/");
  const name = basename(relative);
  return name.endsWith("_test.dart") &&
    (parts[0] === "test" || parts[0] === "integration_test" || parts[0] === "test_driver");
}
function resolveMappings(filePath: string, root: string, mappings: DartTestFileMappings): {
  isTest: boolean; candidates: string[]; searchNames: string[];
} {
  const normalizedRoot = root.replace(/\/+$/, "");
  if (!isInside(normalizedRoot, filePath) || filePath === normalizedRoot) {
    return { isTest: false, candidates: [], searchNames: [] };
  }
  const relative = filePath.slice(normalizedRoot.length + 1).replace(/\\/g, "/");
  const forward: DirectionState = { candidates: [], searchNames: [] };
  const reverse: DirectionState = { candidates: [], searchNames: [] };
  const entries = Object.entries(mappings);
  const collect = (source: ParsedPattern, targets: ParsedPattern[], index: number, state: DirectionState) => {
    for (const captures of matchPattern(relative, source)) {
      state.best = pickBest(state.best, index, specificity(source));
      for (const target of targets) {
        const mapped = substitute(target, captures);
        if (mapped) state.candidates.push(normalizedRoot + "/" + mapped);
        const searchName = targetSearchName(target, captures);
        if (searchName) state.searchNames.push(searchName);
      }
    }
  };
  for (let index = 0; index < entries.length; index++) {
    const [rawSource, rawTargets] = entries[index];
    if (typeof rawSource !== "string" || !rawSource.trim()) continue;
    const source = normalizePattern(rawSource);
    const values = Array.isArray(rawTargets) ? rawTargets : [rawTargets];
    const targets = values.filter((v): v is string => typeof v === "string" && !!v.trim()).map(normalizePattern);
    if (!source.body || !targets.length) continue;
    collect(source, targets, index, forward);
    for (const target of targets) collect(target, [source], index, reverse);
  }
  let isTest = recognizedAsTest(relative);
  if (reverse.best && !forward.best) isTest = true;
  else if (forward.best && !reverse.best) isTest = false;
  else if (forward.best && reverse.best) {
    const diff = compareSpecificity(reverse.best.specificity, forward.best.specificity);
    if (diff > 0) isTest = true;
    else if (diff < 0 && forward.best.specificity[0] === 1) isTest = false;
    else isTest = isTest || reverse.best.index <= forward.best.index;
  }
  const chosen = isTest ? reverse : forward;
  return {
    isTest,
    candidates: [...new Set(chosen.candidates)].filter(p => p !== filePath),
    searchNames: [...new Set(chosen.searchNames)],
  };
}
function parseMappings(value: unknown): DartTestFileMappings {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { ...DEFAULT_MAPPINGS };
  const result: DartTestFileMappings = {};
  for (const [key, target] of Object.entries(value as Record<string, unknown>)) {
    if (!key.trim()) continue;
    if (typeof target === "string" && target.trim()) result[key] = target;
    else if (Array.isArray(target)) {
      const valid = target.filter((item): item is string => typeof item === "string" && !!item.trim());
      if (valid.length) result[key] = valid;
    }
  }
  return result;
}
async function getProjectRoot(filePath: string, fsFactory: (uri: string) => Promise<AcodeFs>): Promise<string> {
  const home = "/data/data/com.termux/files/home";
  let directory = dirname(filePath);
  while (isInside(home, directory)) {
    try {
      if (await (await fsFactory(fileUri(directory + "/pubspec.yaml"))).exists()) return directory;
    } catch { /* Continue searching parent directories. */ }
    const parent = dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  return dirname(filePath);
}
async function collectMatchingFiles(
  roots: string[], targetNames: Set<string>, fsFactory: (uri: string) => Promise<AcodeFs>,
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
    try { entries = await (await fsFactory(fileUri(current.path))).lsDir?.() ?? []; }
    catch { continue; }
    scanned += entries.length;
    for (const entry of entries) {
      const name = typeof entry.name === "string" ? entry.name : "";
      const childPath = entry.url?.startsWith("file://")
        ? getTermuxPathForUri(entry.url) ?? current.path + "/" + name
        : current.path + "/" + name;
      if (entry.isDirectory) {
        if (![".dart_tool", "build", ".git", ".idea", ".vscode"].includes(name)) {
          queue.push({ path: childPath, depth: current.depth + 1 });
        }
      } else if (entry.isFile && targetNames.has(name)) matches.push(childPath);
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
    notifyRuntime("找到多个匹配文件，但当前 Acode 环境无法显示选择列表。");
    return null;
  }
  const chosen = await select("Dart: Find Test/Implementation File", paths.map((path, index) => ({
    value: String(index), text: path,
  })));
  const index = Number.parseInt(String(chosen), 10);
  return Number.isInteger(index) && index >= 0 && index < paths.length ? paths[index] : null;
}
async function runNavigation(
  lsp: any, findAll: boolean, providedView: any, getMappings: () => DartTestFileMappings,
): Promise<void> {
  const manager = (globalThis as any).editorManager;
  const file = manager?.activePane?.activeFile ?? manager?.activeFile;
  const view = providedView?.state ? providedView : manager?.editor;
  if (!file || file.type !== "editor" || file.loading || file.loaded === false ||
      !view?.state?.doc || view.destroyed || manager?.editor !== view) {
    notifyRuntime("请先打开并激活一个已加载的 Dart 文件。"); return;
  }
  const uri = file.uri ?? file.file?.uri;
  const filePath = typeof uri === "string" ? getTermuxPathForUri(uri) : null;
  if (!filePath || !filePath.endsWith(".dart")) {
    notifyRuntime("当前 Dart 文件没有可访问的 Termux 路径。"); return;
  }
  const states = lsp?.clientManager?.getActiveClients?.() ?? [];
  const state = states.find((candidate: any) =>
    candidate?.server?.id === "dart-termux" && candidate?.client?.connected === true &&
    typeof candidate?.client?.workspace?.getFile === "function"
  );
  if (!state?.client) { notifyRuntime("当前 Dart LSP 尚未连接。"); return; }
  const fsFactory = (globalThis as any).acode?.require?.("fs");
  if (typeof fsFactory !== "function") { notifyRuntime("当前 Acode 环境无法访问文件系统。"); return; }
  try {
    const root = await getProjectRoot(filePath, fsFactory);
    const resolution = resolveMappings(filePath, root, parseMappings(getMappings()));
    if (!resolution.candidates.length && !resolution.searchNames.length) {
      notifyRuntime("当前文件不匹配 dart.testFileMappings 中的任何规则。"); return;
    }
    let candidates: string[] = [];
    if (findAll) {
      for (const path of resolution.candidates) {
        try { if (await (await fsFactory(fileUri(path))).exists()) candidates.push(path); }
        catch { /* Continue through remaining mapped candidates. */ }
      }
      if (!candidates.length) {
        const names = new Set(resolution.searchNames);
        if (names.size) candidates.push(...await collectMatchingFiles([root], names, fsFactory));
      }
    } else {
      for (const path of resolution.candidates) {
        try {
          if (await (await fsFactory(fileUri(path))).exists()) {
            const location = {
              uri: fileUri(path),
              range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
            };
            if (!await navigateToDartLocationFromCommand(location, lsp)) notifyRuntime("Acode 无法打开测试/实现文件。");
            return;
          }
        } catch { /* Continue through lower-priority mappings. */ }
      }
      notifyRuntime("对应文件不存在。可使用 Dart: Find Test/Implementation File 搜索。");
      return;
    }
    candidates = [...new Set(candidates)].filter(path => path !== filePath);
    const targetPath = await selectTarget(candidates);
    if (!targetPath) {
      notifyRuntime("没有找到匹配的测试/实现文件。");
      return;
    }
    const location = {
      uri: fileUri(targetPath),
      range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
    };
    if (!await navigateToDartLocationFromCommand(location, lsp)) notifyRuntime("Acode 无法打开测试/实现文件。");
  } catch (error) {
    console.error("[Termux Runtime] Test/implementation navigation failed", error);
    notifyRuntime(error instanceof Error ? `测试/实现文件导航失败：${error.message}` : "测试/实现文件导航失败。", 7000);
  }
}
export function registerDartTestNavigationCommands(
  lsp: any, getMappings: () => DartTestFileMappings = () => DEFAULT_MAPPINGS,
): () => void {
  const commands = (globalThis as any).acode?.require?.("commands") as CommandsApi | undefined;
  if (typeof commands?.addCommand !== "function" || typeof commands?.removeCommand !== "function") {
    throw new Error("Acode Commands API is unavailable; cannot register Dart test navigation commands.");
  }
  commands.addCommand({
    name: GO_COMMAND, description: "Dart: Go to Test/Implementation File",
    exec: view => { void runNavigation(lsp, false, view, getMappings); },
  });
  commands.addCommand({
    name: FIND_COMMAND, description: "Dart: Find Test/Implementation File",
    exec: view => { void runNavigation(lsp, true, view, getMappings); },
  });
  return () => {
    for (const name of [GO_COMMAND, FIND_COMMAND]) {
      try { commands.removeCommand(name); }
      catch (error) { console.warn("[Termux Runtime] Could not unregister Dart test navigation command", { name, error }); }
    }
  };
}
