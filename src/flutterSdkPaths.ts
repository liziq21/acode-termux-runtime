function normalizePath(path: string): string {
  const parts: string[] = [];
  for (const part of path.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  return "/" + parts.join("/");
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
    const configBase = new URL(packageConfigUri);
    if (typeof value.flutterRoot === "string") {
      const root = new URL(value.flutterRoot, configBase);
      if (root.protocol === "file:") {
        return normalizePath(decodeURIComponent(root.pathname)).replace(/\/$/, "");
      }
    }
    const packages = Array.isArray(value.packages)
      ? value.packages as Array<Record<string, unknown>>
      : [];
    const flutter = packages.find(item => item?.name === "flutter");
    if (typeof flutter?.rootUri !== "string") return null;
    const packageRoot = new URL(flutter.rootUri, configBase);
    if (packageRoot.protocol !== "file:") return null;
    if (!packageRoot.pathname.endsWith("/")) packageRoot.pathname += "/";
    const packageUri = typeof flutter.packageUri === "string" ? flutter.packageUri : "lib/";
    const packageLib = new URL(packageUri, packageRoot);
    if (packageLib.protocol !== "file:") return null;
    const packageLibPath = normalizePath(decodeURIComponent(packageLib.pathname)).replace(/\/$/, "");
    const suffix = "/packages/flutter/lib";
    if (packageLibPath.endsWith(suffix)) return packageLibPath.slice(0, -suffix.length);
    // Compatibility with package maps that point rootUri directly at lib/.
    if (packageLibPath.endsWith("/lib")) {
      const packagePath = packageLibPath.slice(0, -4);
      const packageSuffix = "/packages/flutter";
      if (packagePath.endsWith(packageSuffix)) return packagePath.slice(0, -packageSuffix.length);
    }
    return null;
  } catch {
    return null;
  }
}
