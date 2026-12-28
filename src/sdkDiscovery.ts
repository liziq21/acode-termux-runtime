import type { ClassifiedProject } from "./projectClassifier";
import { getUriForPathFromRoot } from "./projectDiscovery";

type FileSystem = (url: string) => Promise<{
  exists(): Promise<boolean>;
  readFile(encoding?: string): Promise<string | ArrayBuffer>;
}>;

export type ProjectSdkDiscovery = {
  flutterSdk: string | null;
  dartSdk: string | null;
  candidates: string[];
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
function packageConfigFlutterRoot(config: any, packageConfigUri: string): string | null {
  if (typeof config?.flutterRoot === "string") {
    try {
      const uri = new URL(config.flutterRoot, packageConfigUri);
      if (uri.protocol === "file:") return normalizePath(decodeURIComponent(uri.pathname));
    } catch { /* ignore malformed metadata */ }
  }
  const flutterPackage = Array.isArray(config?.packages)
    ? config.packages.find((item: any) => item?.name === "flutter")
    : null;
  if (typeof flutterPackage?.rootUri !== "string") return null;
  try {
    const uri = new URL(flutterPackage.rootUri, packageConfigUri);
    if (uri.protocol !== "file:") return null;
    const packageLib = normalizePath(decodeURIComponent(uri.pathname));
    const suffix = "/packages/flutter/lib";
    if (packageLib.endsWith(suffix)) return packageLib.slice(0, -suffix.length);
    if (packageLib.endsWith("/lib")) return packageLib.slice(0, -4);
    return packageLib;
  } catch { return null; }
}

/**
 * Stage 1 of SDK discovery: validate project/workspace-local SDK candidates.
 * PATH and configured SDK commands require a safe Termux command channel.
 */
export async function discoverProjectSdks(
  fs: FileSystem,
  project: ClassifiedProject,
  workspaceRoot: ClassifiedProject = project,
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
  const packageConfigPath = join(workspaceRoot.path, ".dart_tool/package_config.json");
  const packageConfigUri = getUriForPathFromRoot(workspaceRoot.uri, workspaceRoot.path, packageConfigPath);
  try {
    const configText = await (await fs(packageConfigUri)).readFile("utf-8");
    const config = JSON.parse(typeof configText === "string" ? configText : new TextDecoder().decode(configText));
    const fromPackages = packageConfigFlutterRoot(config, packageConfigUri);
    if (fromPackages) flutterCandidates.push(fromPackages);
  } catch { /* package config may not exist yet */ }

  const uniqueFlutterCandidates = [...new Set(flutterCandidates.map(normalizePath))];
  const validFlutter: string[] = [];
  for (const candidate of uniqueFlutterCandidates) {
    const hasFlutterExecutable = await exists(fs, workspaceRoot, join(candidate, "bin/flutter"));
    const hasEmbeddedDart = await exists(fs, workspaceRoot, join(candidate, "bin/cache/dart-sdk/bin/dart"));
    if (hasFlutterExecutable && hasEmbeddedDart) validFlutter.push(candidate);
  }

  const flutterSdk = validFlutter[0] ?? null;
  const dartCandidates = [
    ...(flutterSdk ? [join(flutterSdk, "bin/cache/dart-sdk")] : []),
    join(workspaceRoot.path, ".dart-sdk"),
  ];
  const validDart: string[] = [];
  for (const candidate of [...new Set(dartCandidates)]) {
    if (await exists(fs, workspaceRoot, join(candidate, "bin/dart"))) validDart.push(candidate);
  }

  const details: string[] = [];
  if (flutterSdk) details.push(`Flutter SDK：项目内发现并验证 ${flutterSdk}`);
  else if (project.kind === "flutter") details.push("Flutter SDK：项目内候选路径未找到有效 SDK；尚未检查 Termux PATH。");
  if (validDart[0]) details.push(`Dart SDK：项目内发现并验证 ${validDart[0]}`);
  else details.push("Dart SDK：项目内未找到独立 SDK；尚未检查 Termux PATH。");

  return {flutterSdk,dartSdk:validDart[0] ?? null,candidates:uniqueFlutterCandidates,details};
}
