import { getTermuxPathForUri } from "./termuxRuntime";

export type ProjectFolder = {
  path: string;
  uri: string;
  pubspec: string | null;
  hasFlutterCreate: boolean;
  hasFlutterSdkMarkers: boolean;
  depth: number;
};

type FsEntry = {
  name?: string;
  url?: string;
  isDirectory?: boolean;
  isFile?: boolean;
  stat?: { isDirectory?: boolean; isFile?: boolean };
};
type FileSystem = (url: string) => Promise<{
  exists(): Promise<boolean>;
  readFile(encoding?: string): Promise<string | ArrayBuffer>;
  lsDir?(): Promise<FsEntry[]>;
  stat?(): Promise<{ isDirectory?: boolean; isFile?: boolean }>;
}>;

const MAX_DEPTH = 5;
const MAX_DIRECTORIES = 500;
const MAX_PROJECTS = 100;
const SKIP_NAMES = new Set(["bin", "cache", "node_modules"]);
const CACHE_TTL_MS = 30_000;

function decodeText(value: string | ArrayBuffer): string {
  return typeof value === "string" ? value : new TextDecoder().decode(value);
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

function dirname(path: string): string {
  const normalized = normalizePath(path);
  const index = normalized.lastIndexOf("/");
  return index > 0 ? normalized.slice(0, index) : "/";
}

function basename(path: string): string {
  return normalizePath(path).split("/").pop() ?? "";
}

function toFileUri(path: string): string {
  return "file://" + normalizePath(path).split("/").map((part, index) =>
    index === 0 ? "" : encodeURIComponent(part)
  ).join("/");
}

function isDirectory(entry: FsEntry): boolean {
  return entry.isDirectory === true || entry.stat?.isDirectory === true;
}

function isFile(entry: FsEntry): boolean {
  return entry.isFile === true || entry.stat?.isFile === true;
}

function shouldSkipDirectory(name: string): boolean {
  return name.startsWith(".") || SKIP_NAMES.has(name);
}

async function readText(fs: FileSystem, uri: string): Promise<string | null> {
  try {
    const handle = await fs(uri);
    if (!(await handle.exists())) return null;
    return decodeText(await handle.readFile("utf-8"));
  } catch {
    return null;
  }
}

async function hasFile(fs: FileSystem, directoryUri: string, name: string): Promise<boolean> {
  try {
    return await (await fs(directoryUri.replace(/\/$/, "") + "/" + name)).exists();
  } catch {
    return false;
  }
}

function getRoots(activeUri: string | null, addedFolders: Array<{url:string}>): string[] {
  const roots = new Set<string>();
  for (const folder of addedFolders) {
    const path = getTermuxPathForUri(folder.url);
    if (path) roots.add(normalizePath(path));
  }
  if (activeUri) {
    const path = getTermuxPathForUri(activeUri);
    if (path) roots.add(dirname(path));
  }
  return [...roots];
}

/**
 * Bounded breadth-first project discovery, modeled on Dart-Code's project-folder
 * scan. It uses Acode's filesystem provider, so it does not assume Node fs access
 * or traverse dependency/build output trees.
 */
export async function discoverProjects(
  fs: FileSystem,
  activeUri: string | null,
  addedFolders: Array<{url:string}>,
  log: (message: string, details?: Record<string, unknown>) => void,
): Promise<ProjectFolder[]> {
  const roots = getRoots(activeUri, addedFolders);
  const queue = roots.map(path => ({path, depth: 1}));
  const visited = new Set<string>();
  const projects: ProjectFolder[] = [];
  let scanned = 0;

  while (queue.length && scanned < MAX_DIRECTORIES && projects.length < MAX_PROJECTS) {
    const batch = queue.splice(0, 8);
    const results = await Promise.all(batch.map(async item => {
      const path = normalizePath(item.path);
      if (visited.has(path)) return null;
      visited.add(path);
      scanned++;
      const uri = toFileUri(path);
      const pubspec = await readText(fs, uri + "/pubspec.yaml");
      const hasFlutterCreate = await hasFile(fs, uri, "flutter.create");
      const hasFlutterSdkMarkers = await hasFile(fs, uri, "bin/flutter") && await hasFile(fs, uri, "bin/cache/dart-sdk");
      let entries: FsEntry[] = [];
      try {
        entries = await (await fs(uri)).lsDir?.() ?? [];
      } catch {
        // A directory may be readable only as a file through Acode's provider.
      }
      return {path, uri, pubspec, hasFlutterCreate, hasFlutterSdkMarkers, depth:item.depth, entries};
    }));

    for (const result of results) {
      if (!result) continue;
      const hasPubspec = result.pubspec !== null;
      if (hasPubspec || result.hasFlutterCreate || result.hasFlutterSdkMarkers) {
        projects.push({
          path: result.path,
          uri: result.uri,
          pubspec: result.pubspec,
          hasFlutterCreate: result.hasFlutterCreate,
          hasFlutterSdkMarkers: result.hasFlutterSdkMarkers,
          depth: result.depth,
        });
      }

      // Match Dart-Code: a build/ folder is ignored unless it is itself a project.
      if (result.depth >= MAX_DEPTH) continue;
      for (const entry of result.entries) {
        if (!entry.name || !isDirectory(entry) || shouldSkipDirectory(entry.name)) continue;
        if (entry.name === "build" && !(await hasFile(fs, result.uri, "build/pubspec.yaml"))) continue;
        const child = entry.url ? getTermuxPathForUri(entry.url) : null;
        const childPath = child ?? normalizePath(result.path + "/" + entry.name);
        if (!visited.has(childPath)) queue.push({path:childPath, depth:result.depth + 1});
      }
    }
  }

  log("Workspace project scan completed", {
    roots,
    scannedDirectories: scanned,
    discoveredProjects: projects.length,
    truncated: queue.length > 0,
    maxDepth: MAX_DEPTH,
  });
  return projects;
}

let cachedAt = 0;
let cachedKey = "";
let cachedProjects: ProjectFolder[] = [];

export function getCachedProjects(key: string): ProjectFolder[] | null {
  if (key !== cachedKey || Date.now() - cachedAt > CACHE_TTL_MS) return null;
  return cachedProjects;
}

export function cacheProjects(key: string, projects: ProjectFolder[]): void {
  cachedKey = key;
  cachedAt = Date.now();
  cachedProjects = projects;
}

export function clearProjectDiscoveryCache(): void {
  cachedAt = 0;
  cachedKey = "";
  cachedProjects = [];
}
