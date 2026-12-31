import type { ClassifiedProject } from "./projectClassifier";
import { getEntryName, getEntryUrl, isDirectoryEntry, isFileEntry } from "./projectDiscovery";

type FileSystem = (url: string) => Promise<{
  readFile(encoding?: string): Promise<string | ArrayBuffer>;
  lsDir?(): Promise<import("./projectDiscovery").FsEntry[]>;
}>;

/**
 * Mirrors Dart-Code's PackageMap.findPackagesFile() behavior for a Pub
 * Workspace: resolve the shared package config from the workspace root.
 *
 * Acode's SAF adapter may omit entry names, so resolve them from the exact
 * URLs returned by lsDir() rather than synthesizing document URIs.
 */
export async function readWorkspacePackageConfig(
  fs: FileSystem,
  workspaceRoot: Pick<ClassifiedProject, "uri" | "path">,
): Promise<{ uri: string; config: any } | null> {
  try {
    const rootEntries = await (await fs(workspaceRoot.uri)).lsDir?.();
    if (!rootEntries) return null;
    const dartTool = rootEntries.find(entry =>
      getEntryName(entry)?.toLowerCase() === ".dart_tool" && isDirectoryEntry(entry));
    const dartToolUrl = dartTool && getEntryUrl(dartTool);
    if (!dartToolUrl) return null;

    const toolEntries = await (await fs(dartToolUrl)).lsDir?.();
    if (!toolEntries) return null;
    const packageConfig = toolEntries.find(entry =>
      getEntryName(entry)?.toLowerCase() === "package_config.json" && isFileEntry(entry));
    const packageConfigUrl = packageConfig && getEntryUrl(packageConfig);
    if (!packageConfigUrl) return null;

    const value = await (await fs(packageConfigUrl)).readFile("utf-8");
    const text = typeof value === "string" ? value : new TextDecoder().decode(value);
    const config: unknown = JSON.parse(text);
    if (!config || typeof config !== "object" || Array.isArray(config)) return null;
    return { uri: packageConfigUrl, config };
  } catch {
    return null;
  }
}
