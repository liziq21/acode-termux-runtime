import type { ClassifiedProject } from "./projectClassifier";
import { getUriForPathFromRoot } from "./projectDiscovery";
import { readWorkspacePackageConfig } from "./packageConfig";
import { resolveFlutterSdkRootFromPackageConfig } from "./flutterSdkPaths";

type FileSystem = (url: string) => Promise<{
  exists(): Promise<boolean>;
  readFile(encoding?: string): Promise<string | ArrayBuffer>;
}>;

export type ProjectSdkDiscovery = {
  flutterSdk: string | null;
  dartSdk: string | null;
  details: string[];
};

function join(base: string, suffix: string): string {
  return base.replace(/\/$/, "") + "/" + suffix.replace(/^\//, "");
}
function normalizePath(path: string): string {
  const parts: string[] = [];
  for (const part of path.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  return "/" + parts.join("/");
}
async function exists(fs: FileSystem, anchor: ClassifiedProject, path: string): Promise<boolean> {
  try {
    const uri = getUriForPathFromRoot(anchor.uri, anchor.path, path);
    return !!uri && await (await fs(uri)).exists();
  } catch { return false; }
}
/**
 * Stage 1 of SDK discovery: validate project/workspace-local SDK candidates.
 * PATH and configured SDK commands require a safe Termux command channel.
 */
export async function discoverProjectSdks(
  fs: FileSystem,
  project: ClassifiedProject,
  workspaceRoot: ClassifiedProject = project,
  packageConfigResult?: Awaited<ReturnType<typeof readWorkspacePackageConfig>>,
): Promise<ProjectSdkDiscovery> {
  const flutterCandidates = [
    join(workspaceRoot.path, ".fvm/flutter_sdk"),
    join(workspaceRoot.path, ".flutter"),
    join(workspaceRoot.path, "vendor/flutter"),
    join(project.path, ".fvm/flutter_sdk"),
    join(project.path, ".flutter"),
    join(project.path, "vendor/flutter"),
    project.path,
    workspaceRoot.path,
  ];
  // Project inspection already reads this file for its status panel. Reuse
  // that result instead of repeating the same SAF directory/file reads.
  const packageConfig = packageConfigResult === undefined
    ? await readWorkspacePackageConfig(fs, workspaceRoot)
    : packageConfigResult;
  if (packageConfig) {
    const fromPackages = resolveFlutterSdkRootFromPackageConfig(packageConfig.config, packageConfig.uri);
    if (fromPackages) flutterCandidates.push(fromPackages);
  }

  const packageConfigSdk = packageConfig
    ? resolveFlutterSdkRootFromPackageConfig(packageConfig.config, packageConfig.uri)
    : null;
  if (packageConfigSdk) {
    // package_config can legitimately point outside the selected SAF tree
    // (for example /data/data/com.termux/files/usr/opt/flutter). Acode's SAF
    // filesystem cannot stat that path; the Termux runtime performs the
    // authoritative realpath + executable checks before launching it.
    flutterCandidates.unshift(packageConfigSdk);
  }

  const uniqueFlutterCandidates = [...new Set(flutterCandidates.map(normalizePath))];
  const flutterChecks = await Promise.all(uniqueFlutterCandidates.map(async candidate => {
    if (packageConfigSdk && normalizePath(candidate) === normalizePath(packageConfigSdk)) {
      return candidate;
    }
    const [hasFlutterExecutable, hasEmbeddedDart] = await Promise.all([
      exists(fs, workspaceRoot, join(candidate, "bin/flutter")),
      exists(fs, workspaceRoot, join(candidate, "bin/cache/dart-sdk/bin/dart")),
    ]);
    return hasFlutterExecutable && hasEmbeddedDart ? candidate : null;
  }));
  const validFlutter = flutterChecks.filter((candidate): candidate is string => candidate !== null);

  const flutterSdk = validFlutter[0] ?? null;
  const dartCandidates = [
    ...(flutterSdk ? [join(flutterSdk, "bin/cache/dart-sdk")] : []),
    join(workspaceRoot.path, ".dart-sdk"),
  ];
  const dartChecks = await Promise.all([...new Set(dartCandidates)].map(async candidate =>
    await exists(fs, workspaceRoot, join(candidate, "bin/dart")) ? candidate : null));
  const validDart = dartChecks.filter((candidate): candidate is string => candidate !== null);

  const details: string[] = [];
  if (flutterSdk) details.push(packageConfigSdk && normalizePath(flutterSdk) === normalizePath(packageConfigSdk)
    ? `Flutter SDK：从 package_config.json 解析 ${flutterSdk}；启动前由 Termux 校验可执行文件`
    : `Flutter SDK：项目内发现并验证 ${flutterSdk}`);
  else if (project.kind === "flutter") details.push("Flutter SDK：项目内候选路径未找到有效 SDK；尚未检查 Termux PATH。");
  if (validDart[0]) details.push(`Dart SDK：项目内发现并验证 ${validDart[0]}`);
  else details.push("Dart SDK：项目内未找到独立 SDK；尚未检查 Termux PATH。");

  return {flutterSdk,dartSdk:validDart[0] ?? null,details};
}


export type TermuxSdkTool = {
  path: string | null;
  version: string | null;
  valid: boolean;
  error: string | null;
};

export type TermuxSdkDiscovery = {
  checkedAt: string;
  path: string;
  dart: TermuxSdkTool;
  flutter: TermuxSdkTool;
  commandExitCode: number;
  timedOut: boolean;
};

let termuxSdkState: TermuxSdkDiscovery | null = null;
const termuxSdkListeners = new Set<(state: TermuxSdkDiscovery | null) => void>();

function markerValue(output: string, marker: string): string | null {
  const line = output.split(/\r?\n/).find(item => item.startsWith(marker));
  return line ? line.slice(marker.length).trim() : null;
}

function versionBlock(output: string, name: "DART" | "FLUTTER"): string {
  const begin = "__TR_" + name + "_VERSION_BEGIN__";
  const finish = "__TR_" + name + "_VERSION_END__";
  const start = output.indexOf(begin);
  const end = start < 0 ? -1 : output.indexOf(finish, start + begin.length);
  return start < 0 || end < 0 ? "" : output.slice(start + begin.length, end).trim();
}

function parseFlutterVersion(raw: string): string | null {
  const start = raw.indexOf("{");
  if (start >= 0) {
    try {
      const value = JSON.parse(raw.slice(start)) as Record<string, unknown>;
      const version = typeof value.frameworkVersion === "string" ? value.frameworkVersion : null;
      const channel = typeof value.channel === "string" ? value.channel : null;
      const dartVersion = typeof value.dartSdkVersion === "string" ? value.dartSdkVersion : null;
      if (version) return "Flutter " + version + (channel ? " (" + channel + ")" : "") + (dartVersion ? " · Dart " + dartVersion : "");
    } catch { /* retain raw output below */ }
  }
  return raw.split(/\r?\n/).find(line => /Flutter \d+\./.test(line))?.trim() ?? null;
}

/** Parse the bounded, fixed-command probe; a path alone never marks an SDK valid. */
export function parseTermuxSdkProbe(result: import("./dstermClient").SilentExecResult): TermuxSdkDiscovery {
  const output = [result.stdout, result.stderr].filter(Boolean).join("\n");
  const path = markerValue(output, "__TR_PATH__") ?? "";
  const parseTool = (name: "DART" | "FLUTTER"): TermuxSdkTool => {
    const executable = markerValue(output, "__TR_" + name + "_PATH__");
    if (!executable) return { path: null, version: null, valid: false, error: "未在 Termux PATH 中找到可执行文件" };
    const exitText = markerValue(output, "__TR_" + name + "_EXIT__");
    const exitCode = exitText === null ? null : Number(exitText);
    const raw = versionBlock(output, name);
    const dartLine = raw.split(/\r?\n/).find(line => line.toLowerCase().startsWith("dart sdk version:"));
    const version = name === "DART"
      ? dartLine?.slice("Dart SDK version:".length).trim() ?? null
      : parseFlutterVersion(raw);
    const valid = result.success && !result.timed_out && exitCode === 0 && !!version;
    return {
      path: executable,
      version,
      valid,
      error: valid ? null : result.timed_out ? "版本验证超时" :
        exitCode !== 0 && exitCode !== null ? "版本命令退出码：" + exitCode :
        "已定位可执行文件，但无法验证 SDK 版本",
    };
  };
  return {
    checkedAt: new Date().toISOString(),
    path,
    dart: parseTool("DART"),
    flutter: parseTool("FLUTTER"),
    commandExitCode: result.exit_code,
    timedOut: result.timed_out,
  };
}
export function setTermuxSdkDiscovery(state: TermuxSdkDiscovery): void {
  termuxSdkState = state;
  for (const listener of termuxSdkListeners) {
    try { listener(state); } catch { /* a sidebar listener must not break discovery */ }
  }
}

export function getTermuxSdkDiscovery(): TermuxSdkDiscovery | null {
  return termuxSdkState;
}

export function subscribeTermuxSdkDiscovery(listener: (state: TermuxSdkDiscovery | null) => void): () => void {
  termuxSdkListeners.add(listener);
  return () => termuxSdkListeners.delete(listener);
}
