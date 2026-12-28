import type { ClassifiedProject } from "./projectClassifier";\nimport { getUriForPathFromRoot } from "./projectDiscovery";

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

function fileUri(path: string): string {
  return "file://" + path.split("/").map((part,index)=>index===0?"":encodeURIComponent(part)).join("/");
}
function join(base: string, suffix: string): string {
  return base.replace(/\/$/,"") + "/" + suffix.replace(/^\//,"");
}
async function exists(fs: FileSystem, path: string): Promise<boolean> {
  try { return await (await fs(fileUri(path))).exists(); } catch { return false; }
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
function packageConfigFlutterRoot(config: any, configDirectory: string): string | null {
  if (typeof config?.flutterRoot === "string") {
    try {
      const uri = new URL(config.flutterRoot, fileUri(configDirectory));
      if (uri.protocol === "file:") return normalizePath(decodeURIComponent(uri.pathname));
    } catch { /* ignore malformed legacy metadata */ }
  }
  const flutterPackage = Array.isArray(config?.packages)
    ? config.packages.find((item:any)=>item?.name==="flutter")
    : null;
  if (typeof flutterPackage?.rootUri !== "string") return null;
  try {
    const uri = new URL(flutterPackage.rootUri, fileUri(configDirectory) + "/.dart_tool/package_config.json");
    if (uri.protocol !== "file:") return null;
    const packageLib = normalizePath(decodeURIComponent(uri.pathname));
    const suffix = "/packages/flutter/lib";
    if (packageLib.endsWith(suffix)) return packageLib.slice(0, -suffix.length);
    if (packageLib.endsWith("/lib")) return packageLib.slice(0, -4);
    return packageLib;
  } catch { return null; }
}

/**
 * SDK lookup stage 1: validate SDKs explicitly discoverable from project-local
 * metadata. PATH and user-configured SDK commands are intentionally deferred
 * until the Termux command bridge exposes a safe environment/command API.
 */
export async function discoverProjectSdks(
  fs: FileSystem,
  project: ClassifiedProject,
): Promise<ProjectSdkDiscovery> {
  const flutterCandidates = [
    join(project.path, ".fvm/flutter_sdk"),
    join(project.path, ".flutter"),
    join(project.path, "vendor/flutter"),
    project.path,
  ];
  const packageConfigPath = join(project.path, ".dart_tool/package_config.json");
  try {
    const configText = await (await fs(getUriForPathFromRoot(project.uri, project.path, packageConfigPath))).readFile("utf-8");
    const config = JSON.parse(typeof configText === "string" ? configText : new TextDecoder().decode(configText));
    const fromPackages = packageConfigFlutterRoot(config, project.path);
    if (fromPackages) flutterCandidates.push(fromPackages);
  } catch { /* package config may not exist yet */ }

  const uniqueFlutterCandidates = [...new Set(flutterCandidates.map(normalizePath))];
  const validFlutter: string[] = [];
  for (const candidate of uniqueFlutterCandidates) {
    const hasFlutterExecutable = await exists(fs, project, join(candidate, "bin/flutter"));
    const hasEmbeddedDart = await exists(fs, project, join(candidate, "bin/cache/dart-sdk/bin/dart"));
    if (hasFlutterExecutable && hasEmbeddedDart) validFlutter.push(candidate);
  }

  const flutterSdk = validFlutter[0] ?? null;
  const dartCandidates = [
    ...(flutterSdk ? [join(flutterSdk, "bin/cache/dart-sdk")] : []),
    join(project.path, ".dart-sdk"),
  ];
  const validDart: string[] = [];
  for (const candidate of [...new Set(dartCandidates)]) {
    if (await exists(fs, project, join(candidate, "bin/dart"))) validDart.push(candidate);
  }

  const details: string[] = [];
  if (flutterSdk) details.push(`Flutter SDK：项目内发现并验证 ${flutterSdk}`);
  else if (project.kind === "flutter") details.push("Flutter SDK：项目内候选路径未找到有效 SDK；尚未检查 Termux PATH。");
  if (validDart[0]) details.push(`Dart SDK：项目内发现并验证 ${validDart[0]}`);
  else details.push("Dart SDK：项目内未找到独立 SDK；尚未检查 Termux PATH。");

  return {
    flutterSdk,
    dartSdk: validDart[0] ?? null,
    candidates: uniqueFlutterCandidates,
    details,
  };
}
