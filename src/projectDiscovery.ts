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

export function getUriForPathFromRoot(rootUri: string, rootPath: string, targetPath: string): string {
  const normalizedRoot = normalizePath(rootPath);
  const normalizedTarget = normalizePath(targetPath);
  if (normalizedTarget !== normalizedRoot && !normalizedTarget.startsWith(normalizedRoot.replace(/\/$/,"") + "/")) return "";\n  if (rootUri.startsWith("content://com.termux.documents/")) {
    const parsed = new URL(rootUri);
    const marker = "/tree/";
    const treeIndex = parsed.pathname.indexOf(marker);
    if (treeIndex >= 0) {
      const treePart = parsed.pathname.slice(treeIndex + marker.length);
      const separator = treePart.indexOf("::");
      const encodedTreeRoot = separator >= 0 ? treePart.slice(0, separator) : treePart;
      parsed.pathname = marker + encodedTreeRoot + "::" + encodeURIComponent(normalizedTarget);
      parsed.search = "";
      parsed.hash = "";
      return parsed.toString();
    }
  }

  const parsed = new URL(rootUri);
  const relative = normalizedTarget === normalizePath(rootPath)
    ? ""
    : normalizedTarget.slice(normalizePath(rootPath).replace(/\/$/, "").length).replace(/^\//, "");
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
    const parentUriPath = dirname(uriPath);
    parsed.pathname = parentUriPath.split("/").map((part,index)=>index===0?"":encodeURIComponent(part)).join("/");
    parsed.search = "";
    parsed.hash = "";
    return parsed.toString();
  } catch {
    return toFileUri(parent);
  }
}

