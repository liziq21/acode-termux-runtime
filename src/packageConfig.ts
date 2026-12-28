import type { ClassifiedProject } from "./projectClassifier";

type Entry = {
  name?: string;
  url?: string;
  isDirectory?: boolean;
  isFile?: boolean;
  stat?: { name?: string; url?: string; isDirectory?: boolean; isFile?: boolean };
};
type FileSystem = (url: string) => Promise<{
  readFile(encoding?: string): Promise<string | ArrayBuffer>;
  lsDir?(): Promise<Entry[]>;
}>;

function nameOf(entry: Entry): string | null {
  return entry.name ?? entry.stat?.name ?? null;
}
function urlOf(entry: Entry): string | null {
  return entry.url ?? entry.stat?.url ?? null;
}

/**
 * Mirrors Dart-Code's PackageMap.findPackagesFile() behavior for a Pub
 * Workspace: resolve the shared package config from the workspace root.
 *
 * Acode's SAF adapter may reject synthesized sibling document URIs, so use
 * the exact entry URLs returned by lsDir(), just like project discovery does.
 */
export async function readWorkspacePackageConfig(
  fs: FileSystem,
  workspaceRoot: ClassifiedProject,
): Promise<{ uri: string; config: any } | null> {
  try {
    const rootEntries = await (await fs(workspaceRoot.uri)).lsDir?.();
    if (!rootEntries) return null;
    const dartTool = rootEntries.find(entry => nameOf(entry)?.toLowerCase() === ".dart_tool");
    const dartToolUrl = dartTool && urlOf(dartTool);
    if (!dartToolUrl) return null;

    const toolEntries = await (await fs(dartToolUrl)).lsDir?.();
    if (!toolEntries) return null;
    const packageConfig = toolEntries.find(entry => nameOf(entry)?.toLowerCase() === "package_config.json");
    const packageConfigUrl = packageConfig && urlOf(packageConfig);
    if (!packageConfigUrl) return null;

    const value = await (await fs(packageConfigUrl)).readFile("utf-8");
    const text = typeof value === "string" ? value : new TextDecoder().decode(value);
    const config = JSON.parse(text);
    if (!config || typeof config !== "object" || Array.isArray(config)) return null;
    return { uri: packageConfigUrl, config };
  } catch {
    return null;
  }
}
