import {
  getAcodeUriForTermuxPath,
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
  readFile?(encoding?: string): Promise<string | ArrayBuffer>;
  createDirectory?(name: string): Promise<string>;
  createFile?(name: string, content: string): Promise<string>;
};
export type DartTestFileMappings = Record<string, string | string[]>;
type ParsedPattern = { body: string; globstar: boolean };
type Captures = { prefix?: string; dir?: string; name?: string };
type Specificity = [number, number, number, number];
type RuleMatch = { index: number; specificity: Specificity };
type DirectionState = { best?: RuleMatch; candidates: string[]; searchNames: string[] };

const GO_COMMAND = "dart.goToTestOrImplementationFile";
const FIND_COMMAND = "dart.findTestOrImplementationFile";
const GO_TO_TESTS_COMMAND = "dart.goToTests";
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
function normalizeAbsolutePath(path: string): string | null {
  if (!path.startsWith("/") || path.includes("\0") || path.includes("\\")) return null;
  const segments: string[] = [];
  for (const segment of path.split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      if (!segments.length) return null;
      segments.pop();
    } else {
      segments.push(segment);
    }
  }
  return "/" + segments.join("/");
}

async function collectMatchingFiles(
  roots: string[], targetNames: Set<string>, fsFactory: (uri: string) => Promise<AcodeFs>,
): Promise<string[]> {
  // Directory entries may expose a canonical file:// URL (including links).
  // Never let an entry redirect this bounded package scan outside its root.
  const queue = roots.flatMap(root => {
    const path = normalizeAbsolutePath(root);
    return path ? [{ path, root: path, depth: 0 }] : [];
  });
  const visited = new Set<string>();
  const matches = new Set<string>();
  let head = 0;
  let scanned = 0;

  while (head < queue.length && scanned < MAX_SCAN_ENTRIES) {
    const current = queue[head++];
    if (current.depth > MAX_SCAN_DEPTH || visited.has(current.path)) continue;
    visited.add(current.path);

    let entries: FsEntry[];
    try {
      entries = await (await fsFactory(fileUri(current.path))).lsDir?.() ?? [];
    } catch {
      continue;
    }

    scanned += entries.length;
    for (const entry of entries) {
      const name = typeof entry.name === "string" ? entry.name : "";
      if (!name || name === "." || name === ".." || name.includes("/") || name.includes("\\")) continue;

      const fallbackPath = (current.path.endsWith("/") ? current.path.slice(0, -1) : current.path) + "/" + name;
      const reportedPath = entry.url?.startsWith("file://")
        ? getTermuxPathForUri(entry.url) ?? fallbackPath
        : fallbackPath;
      const childPath = normalizeAbsolutePath(reportedPath);

      // A SAF provider can report a URL that differs from the directory being
      // listed. Treat it as untrusted and keep traversal within the package.
      if (!childPath || !isInside(current.root, childPath)) continue;

      if (entry.isDirectory) {
        if (![".dart_tool", "build", ".git", ".idea", ".vscode"].includes(name)) {
          queue.push({ path: childPath, root: current.root, depth: current.depth + 1 });
        }
      } else if (entry.isFile && targetNames.has(name)) {
        matches.add(childPath);
      }
      if (scanned >= MAX_SCAN_ENTRIES) break;
    }
  }

  return [...matches];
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
function safeProjectPath(root: string, relativePath: string): string | null {
  const segments: string[] = [];
  for (const segment of relativePath.replace(/\\/g, "/").split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      if (!segments.length) return null;
      segments.pop();
    } else segments.push(segment);
  }
  const normalizedRoot = root.endsWith("/") ? root.slice(0, -1) : root;
  const result = normalizedRoot + "/" + segments.join("/");
  return segments.length && isInside(root, result) ? result : null;
}
async function ensureDirectory(path: string, fsFactory: (uri: string) => Promise<AcodeFs>): Promise<void> {
  if (await (await fsFactory(fileUri(path))).exists()) return;
  const parent = dirname(path);
  if (parent === path) throw new Error("Cannot create a directory above filesystem root.");
  await ensureDirectory(parent, fsFactory);
  const parentFs = await fsFactory(fileUri(parent));
  if (typeof parentFs.createDirectory !== "function") throw new Error("Acode File System API does not support createDirectory().");
  await parentFs.createDirectory(basename(path));
}
function escapeDartString(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\$/g, "\\$");
}
function defaultTestFileContents(isFlutterProject: boolean, testName: string): { contents: string; selectionOffset: number; selectionLength: number } {
  const placeholder = "// TODO: Implement test";
  const escapedName = escapeDartString(testName);
  const contents = (isFlutterProject ? `
import 'package:flutter_test/flutter_test.dart';

void main() {
  testWidgets('${escapedName} ...', (tester) async {
    ${placeholder}
  });
}
` : `
import 'package:test/test.dart';

void main() {
  test('${escapedName} ...', () async {
    ${placeholder}
  });
}
`).trim();
  return { contents, selectionOffset: contents.indexOf(placeholder), selectionLength: placeholder.length };
}
async function isFlutterProject(root: string, fsFactory: (uri: string) => Promise<AcodeFs>): Promise<boolean> {
  try {
    const file = await fsFactory(fileUri(root + "/pubspec.yaml"));
    const text = await file.readFile?.("utf8");
    if (typeof text !== "string") return false;
    const lines = text.split(/\r?\n/);
    const dependenciesIndex = lines.findIndex(line => /^dependencies:\s*$/.test(line));
    if (dependenciesIndex < 0) return false;
    for (let index = dependenciesIndex + 1; index < lines.length; index++) {
      const line = lines[index];
      if (/^[^\s#][^:]*:/.test(line)) break;
      if (/^  flutter:\s*$/.test(line) && /^    sdk:\s*flutter\s*$/.test(lines[index + 1] ?? "")) return true;
    }
    return false;
  } catch { return false; }
}
async function openTarget(path: string, lsp: any): Promise<boolean> {
  const location = {
    uri: fileUri(path),
    range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
  };
  return navigateToDartLocationFromCommand(location, lsp);
}
async function createMappedTestFile(
  sourcePath: string, targetPath: string, root: string,
  fsFactory: (uri: string) => Promise<AcodeFs>, lsp: any,
): Promise<boolean> {
  if (!isInside(root, targetPath) || targetPath === root) {
    notifyRuntime("映射目标超出当前 Dart package，已阻止创建。", 6000);
    return false;
  }
  const confirm = (globalThis as any).acode?.require?.("confirm") as
    | ((title: string, message: string) => Promise<boolean>)
    | undefined;
  if (typeof confirm !== "function") {
    notifyRuntime("当前 Acode 版本不支持创建确认对话框，未创建测试文件。");
    return false;
  }
  const normalizedRoot = root.endsWith("/") ? root.slice(0, -1) : root;
  const relative = targetPath.slice(normalizedRoot.length + 1);
  const accepted = await confirm("Create Dart Test File", `Would you like to create a test file at ${relative}?`);
  if (!accepted) return false;

  const targetFs = await fsFactory(fileUri(targetPath));
  if (await targetFs.exists()) return openTarget(targetPath, lsp);
  await ensureDirectory(dirname(targetPath), fsFactory);
  const parentFs = await fsFactory(fileUri(dirname(targetPath)));
  if (typeof parentFs.createFile !== "function") throw new Error("Acode File System API does not support createFile().");
  const isFlutter = await isFlutterProject(root, fsFactory);
  const sourceName = basename(sourcePath).replace(/\.dart$/i, "").replace(/_/g, " ");
  const template = defaultTestFileContents(isFlutter, sourceName);
  await parentFs.createFile(basename(targetPath), template.contents);

  if (!await openTarget(targetPath, lsp)) {
    notifyRuntime("测试文件已创建，但 Acode 无法自动打开它。", 7000);
    return false;
  }
  const manager = (globalThis as any).editorManager;
  const view = manager?.editor;
  if (view?.state?.doc && typeof view.dispatch === "function") {
    const start = Math.min(template.selectionOffset, view.state.doc.length);
    const end = Math.min(start + template.selectionLength, view.state.doc.length);
    view.dispatch({ selection: { anchor: start, head: end }, scrollIntoView: true });
    view.focus?.();
  }
  notifyRuntime("测试文件已创建。", 3000);
  return true;
}
async function browseForDartFile(root: string, lsp: any): Promise<void> {
  const browser = (globalThis as any).acode?.require?.("fileBrowser") as
    | ((mode: "file" | "folder" | "both", info: string, doesOpenLast?: boolean, defaultDir?: Array<{ name: string; url: string }>) => Promise<{ type: string; url: string; name: string }>)
    | undefined;
  if (typeof browser !== "function") {
    notifyRuntime("当前 Acode 版本不支持文件浏览器。");
    return;
  }
  try {
    const selected = await browser("file", "选择对应的 Dart 测试文件或实现文件", false, [
      { name: basename(root), url: getAcodeUriForTermuxPath(root) },
    ]);
    if (!selected || selected.type !== "file" || !selected.url) return;
    const selectedPath = selected.url.startsWith("file://")
      ? getTermuxPathForUri(selected.url)
      : getTermuxPathForUri(selected.url) ?? selected.url;
    if (!selectedPath || !selectedPath.endsWith(".dart")) {
      notifyRuntime("请选择一个可访问的 Dart 文件。");
      return;
    }
    if (!await openTarget(selectedPath, lsp)) notifyRuntime("Acode 无法打开所选 Dart 文件。");
  } catch {
    // The Acode File Browser rejects its promise when the user cancels.
  }
}
async function runNavigation(
  lsp: any, mode: "go" | "find" | "goToTests", providedView: any,
  getMappings: () => DartTestFileMappings,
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
    const safeCandidates = resolution.candidates
       .map(path => safeProjectPath(root, path.slice((root.endsWith("/") ? root.slice(0, -1) : root).length + 1)))
      .filter((path): path is string => !!path && path !== filePath);
    const candidates: string[] = [];
    for (const path of safeCandidates) {
      try { if (await (await fsFactory(fileUri(path))).exists()) candidates.push(path); }
      catch { /* Continue through remaining mappings. */ }
    }

    if (mode === "go" || mode === "goToTests") {
      if (candidates.length) {
        if (await openTarget(candidates[0], lsp)) return;
        notifyRuntime("Acode 无法打开测试/实现文件。");
        return;
      }
      // A test without an implementation must never cause an implementation file to be created.
      if (resolution.isTest) {
        notifyRuntime("没有找到对应的实现文件。");
        return;
      }
      const firstCandidate = safeCandidates[0];
      if (!firstCandidate) {
        notifyRuntime("映射规则无法生成完整目标路径，无法自动创建。请使用 Find 命令搜索。");
        return;
      }
      await createMappedTestFile(filePath, firstCandidate, root, fsFactory, lsp);
      return;
    }

    let findCandidates = [...candidates];
    if (!findCandidates.length) {
      const names = new Set(resolution.searchNames);
      if (names.size) findCandidates = await collectMatchingFiles([root], names, fsFactory);
    }
    findCandidates = [...new Set(findCandidates)].filter(path => path !== filePath && path.endsWith(".dart"));
    if (findCandidates.length) {
      const targetPath = await selectTarget(findCandidates);
      if (targetPath && !await openTarget(targetPath, lsp)) notifyRuntime("Acode 无法打开测试/实现文件。");
      return;
    }
    await browseForDartFile(root, lsp);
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
    exec: view => { void runNavigation(lsp, "go", view, getMappings); },
  });
  commands.addCommand({
    name: FIND_COMMAND, description: "Dart: Find Test/Implementation File",
    exec: view => { void runNavigation(lsp, "find", view, getMappings); },
  });
  commands.addCommand({
    name: GO_TO_TESTS_COMMAND, description: "Dart: Go to Tests",
    exec: view => { void runNavigation(lsp, "goToTests", view, getMappings); },
  });
  return () => {
    for (const name of [GO_COMMAND, FIND_COMMAND, GO_TO_TESTS_COMMAND]) {
      try { commands.removeCommand(name); }
      catch (error) { console.warn("[Termux Runtime] Could not unregister Dart test navigation command", { name, error }); }
    }
  };
}