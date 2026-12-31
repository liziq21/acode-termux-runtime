function normalizePath(path: string): string {
  const parts: string[] = [];
  for (const part of path.replace(/\\/g, "/").split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  return "/" + parts.join("/");
}

function pathToFileUri(path: string): string {
  return "file://" + path.split("/").map((part, index) =>
    index === 0 ? "" : encodeURIComponent(part)
  ).join("/");
}

/**
 * package_config.json is often read through Acode's Termux SAF adapter, whose
 * URI is content:// rather than the file:// URI used by package_config entries.
 * Resolve relative package URIs against the actual filesystem path, never the
 * SAF document URI (URL resolution against content:// silently stays content:).
 */
function canonicalPackageConfigUri(value: string): string {
  const parsed = new URL(value);
  if (parsed.protocol === "file:") return parsed.toString();
  if (parsed.protocol !== "content:" || parsed.hostname !== "com.termux.documents") {
    throw new Error("Unsupported package_config URI scheme");
  }

  const decodedPath = decodeURIComponent(parsed.pathname);
  const treePrefix = "/tree/";
  if (!decodedPath.startsWith(treePrefix)) throw new Error("Invalid Termux SAF package_config URI");
  const treeAndDocument = decodedPath.slice(treePrefix.length);
  const separator = treeAndDocument.indexOf("::");
  const path = separator >= 0 ? treeAndDocument.slice(separator + 2) : treeAndDocument;
  if (!path.startsWith("/") || path.includes("\\") || path.split("/").some(part => part === "." || part === "..")) {
    throw new Error("Invalid Termux package_config filesystem path");
  }
  return pathToFileUri(normalizePath(path));
}

function uriToFilePath(value: URL, base: URL): string | null {
  let resolved: URL;
  try {
    // package_config rootUri is a URI reference. It may be absolute or
    // relative to the package_config file.
    resolved = new URL(value.toString(), base);
  } catch {
    return null;
  }
  if (resolved.protocol !== "file:" || resolved.host || resolved.search || resolved.hash) return null;
  try {
    return normalizePath(decodeURIComponent(resolved.pathname));
  } catch {
    return null;
  }
}

/**
 * Resolve the Flutter SDK that owns the flutter package in package_config.
 * rootUri points to the package root; packageUri identifies its library dir.
 */
export function resolveFlutterSdkRootFromPackageConfig(
  config: unknown,
  packageConfigUri: string,
): string | null {
  if (!config || typeof config !== "object" || Array.isArray(config)) return null;
  const value = config as Record<string, unknown>;
  try {
    const configBase = new URL(canonicalPackageConfigUri(packageConfigUri));
    if (typeof value.flutterRoot === "string") {
      const rootValue = value.flutterRoot.trim();
      const root = rootValue.startsWith("/")
        ? normalizePath(rootValue)
        : uriToFilePath(new URL(rootValue, configBase), configBase);
      if (root && root.startsWith("/")) return root.replace(/\\/$/, "");
    }

    const packages = Array.isArray(value.packages)
      ? value.packages as Array<Record<string, unknown>>
      : [];
    const flutter = packages.find(item => item?.name === "flutter");
    if (typeof flutter?.rootUri !== "string") return null;

    const packageRoot = new URL(flutter.rootUri, configBase);
    const packageRootPath = uriToFilePath(packageRoot, configBase);
    if (!packageRootPath) return null;
    const packageUri = typeof flutter.packageUri === "string" ? flutter.packageUri : "lib/";
    const packageLib = new URL(packageUri, pathToFileUri(packageRootPath.replace(/\\/$/, "") + "/"));
    const packageLibPath = uriToFilePath(packageLib, configBase);
    if (!packageLibPath) return null;

    const suffix = "/packages/flutter/lib";
    if (packageLibPath.endsWith(suffix)) {
      return packageLibPath.slice(0, -suffix.length);
    }

    // Older/non-standard package maps may point rootUri directly at lib/.
    if (packageLibPath.endsWith("/lib")) {
      const packagePath = packageLibPath.slice(0, -4);
      const packageSuffix = "/packages/flutter";
      if (packagePath.endsWith(packageSuffix)) {
        return packagePath.slice(0, -packageSuffix.length);
      }
    }
    return null;
  } catch {
    return null;
  }
}
