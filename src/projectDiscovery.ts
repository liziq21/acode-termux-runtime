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
}>;

const MAX_DEPTH = 5;
const MAX_DIRECTORIES = 500;
const MAX_PROJECTS = 100;
const SKIP_NAMES = new Set(["bin", "cache", "node_modules"]);
const CACHE_TTL_MS = 30_000;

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

function toFileUri(path: string): string {
  return "file://" + normalizePath(path).split("/").map((part,index)=>
    index === 0 ? "" : encodeURIComponent(part)
  ).join("/");
}

/** Maps a Termux absolute path back into the URI tree Acode was granted access to. */
export function getUriForPathFromRoot(rootUri: string, rootPath: string, targetPath: string): string {
  const normalizedRoot = normalizePath(rootPath);
  const normalizedTarget = normalizePath(targetPath);
  if (normalizedTarget !== normalizedRoot &&
      !normalizedTarget.startsWith(normalizedRoot.replace(/\/$/,"") + "/")) return "";

  if (rootUri.startsWith("content://com.termux.documents/")) {
    const parsed = new URL(rootUri);
    const treeMarker = "/tree/";
    const treeIndex = parsed.pathname.indexOf(treeMarker);
    if (treeIndex < 0) return "";
    const treePart = parsed.pathname.slice(treeIndex + treeMarker.length);
    const separator = treePart.indexOf("::");
    const encodedTreeRoot = separator >= 0 ? treePart.slice(0, separator) : treePart;
    parsed.pathname = treeMarker + encodedTreeRoot + "::" + encodeURIComponent(normalizedTarget);
    parsed.search = "";
    parsed.hash = "";
    return parsed.toString();
  }

  const parsed = new URL(rootUri);
  const relative = normalizedTarget === normalizedRoot
    ? ""
    : normalizedTarget.slice(normalizedRoot.replace(/\/$/,"").length).replace(/^\//,"");
  const baseSegments = parsed.pathname.split("/").filter(Boolean);
  const relativeSegments = relative.split("/").filter(Boolean).map(encodeURIComponent);
  parsed.pathname = "/" + [...baseSegments, ...relativeSegments].join("/");
  parsed.search = "";
  parsed.hash = "";
  return parsed.toString();
}

function parentAccessUri(uri: string, path: string): string {
  const parent = dirname(path);
  if (uri.startsWith("content://com.termux.documents/")) {
    try {
      const parsed = new URL(uri);
      const treePart = parsed.pathname.slice(parsed.pathname.indexOf("/tree/") + 6);
      const separator = treePart.indexOf("::");
      const treeRoot = decodeURIComponent(separator >= 0 ? treePart.slice(0, separator) : treePart);
      return getUriForPathFromRoot(uri, treeRoot, parent);
    } catch { return ""; }
  }
  try {
    const parsed = new URL(uri);
    const uriPath = decodeURIComponent(parsed.pathname);
    parsed.pathname = dirname(uriPath).split("/").map((part,index)=>
      index === 0 ? "" : encodeURIComponent(part)
    ).join("/");
    parsed.search = "";
    parsed.hash = "";
    return parsed.toString();
  } catch {
    return toFileUri(parent);
  }
}

function getRoots(activeUri: string, addedFolders: Array<{url:string}>): Array<{path:string;uri:string}> {
  const roots = new Map<string,{path:string;uri:string}>();
  for (const folder of addedFolders) {
    const path = getTermuxPathForUri(folder.url);
    if (path) roots.set(normalizePath(path), {path:normalizePath(path),uri:folder.url});
  }
  const activePath = getTermuxPathForUri(activeUri);
  if (activePath) {
    const parent = dirname(activePath);
    roots.set(parent, {path:parent,uri:parentAccessUri(activeUri,activePath)});
  }
  return [...roots.values()].filter(root=>!!root.uri);
}

function isDirectory(entry: FsEntry): boolean {
  return entry.isDirectory === true || entry.stat?.isDirectory === true;
}
function shouldSkipDirectory(name: string): boolean {
  return name.startsWith(".") || SKIP_NAMES.has(name);
}
async function readText(fs: FileSystem, uri: string): Promise<string | null> {
  try {
    const handle = await fs(uri);
    if (!(await handle.exists())) return null;
    const value = await handle.readFile("utf-8");
    return typeof value === "string" ? value : new TextDecoder().decode(value);
  } catch { return null; }
}
async function hasFile(fs: FileSystem, directoryUri: string, directoryPath: string, name: string): Promise<boolean> {
  const targetPath = normalizePath(directoryPath + "/" + name);
  const targetUri = getUriForPathFromRoot(directoryUri, directoryPath, targetPath);
  if (!targetUri) return false;
  try { return await (await fs(targetUri)).exists(); } catch { return false; }
}

/** Bounded breadth-first discovery modeled on Dart-Code's project-folder scan. */
export async function discoverProjects(
  fs: FileSystem,
  activeUri: string,
  addedFolders: Array<{url:string}>,
  log: (message: string, details?: Record<string, unknown>) => void,
): Promise<ProjectFolder[]> {
  const roots = getRoots(activeUri, addedFolders);
  const queue = roots.map(root=>({...root,depth:1}));
  const visited = new Set<string>();
  const projects: ProjectFolder[] = [];
  let scanned = 0;

  while (queue.length && scanned < MAX_DIRECTORIES && projects.length < MAX_PROJECTS) {
    const batch = queue.splice(0, 8);
    const results = await Promise.all(batch.map(async item=>{
      const path = normalizePath(item.path);
      if (visited.has(path)) return null;
      visited.add(path);
      scanned++;
      const pubspecUri = getUriForPathFromRoot(item.uri,path,path + "/pubspec.yaml");
      let pubspec: string | null = null;\n      if (pubspecUri) {\n        try {\n          const handle = await fs(pubspecUri);\n          if (await handle.exists()) {\n            const value = await handle.readFile("utf-8");\n            pubspec = typeof value === "string" ? value : new TextDecoder().decode(value);\n          }\n        } catch (error) {\n          pubspecReadFailures++;\n          if (failureSamples.length < 8) failureSamples.push(`pubspec ${path}: ${error instanceof Error ? error.message : String(error)}`);\n        }\n      }
      const hasFlutterCreate = await hasFile(fs,item.uri,path,"flutter.create");
      const hasFlutterSdkMarkers = await hasFile(fs,item.uri,path,"bin/flutter") &&
        await hasFile(fs,item.uri,path,"bin/cache/dart-sdk");
      let entries: FsEntry[] = [];
      try { entries = await (await fs(item.uri)).lsDir?.() ?? []; }
      catch { /* Acode provider may deny listing this folder. */ }
      return {...item,path,pubspec,hasFlutterCreate,hasFlutterSdkMarkers,entries};
    }));

    for (const result of results) {
      if (!result) continue;
      if (result.pubspec !== null || result.hasFlutterCreate || result.hasFlutterSdkMarkers) {
        projects.push({
          path:result.path,uri:result.uri,pubspec:result.pubspec,
          hasFlutterCreate:result.hasFlutterCreate,
          hasFlutterSdkMarkers:result.hasFlutterSdkMarkers,
          depth:result.depth,
        });
      }
      if (result.depth >= MAX_DEPTH) continue;
      for (const entry of result.entries) {
        if (!entry.name || !isDirectory(entry) || shouldSkipDirectory(entry.name)) continue;
        if (entry.name === "build" && !(await hasFile(fs,result.uri,result.path,"build/pubspec.yaml"))) continue;
        const childPath = getTermuxPathForUri(entry.url ?? "") ??
          normalizePath(result.path + "/" + entry.name);
        const childUri = entry.url ??
          getUriForPathFromRoot(result.uri,result.path,childPath);
        if (childUri && !visited.has(childPath)) {
          queue.push({path:childPath,uri:childUri,depth:result.depth+1});
        }
      }
    }
  }

  log("Workspace project scan completed",{
    roots:roots.map(root=>root.path),scannedDirectories:scanned,
    discoveredProjects:projects.length,truncated:queue.length>0,maxDepth:MAX_DEPTH,
  });
  return projects;
}

let cachedAt = 0;
let cachedKey = "";
let cachedProjects: ProjectFolder[] = [];

export function getCachedProjects(key: string): ProjectFolder[] | null {
  return key === cachedKey && Date.now()-cachedAt < CACHE_TTL_MS ? cachedProjects : null;
}
export function cacheProjects(key: string, projects: ProjectFolder[]): void {
  cachedKey=key;
  cachedAt=Date.now();
  cachedProjects=projects;
}
export function clearProjectDiscoveryCache(): void {
  cachedAt=0;
  cachedKey="";
  cachedProjects=[];
}
