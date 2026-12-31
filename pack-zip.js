const path = require("node:path");
const fs = require("node:fs");
const JSZip = require("jszip");

const ROOT = fs.realpathSync(__dirname);
const DIST = path.join(ROOT, "dist");
const zip = new JSZip();

function relativeArchivePath(value) {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error("Plugin metadata paths must be non-empty relative paths.");
  }
  const normalized = value.replace(/\\/g, "/");
  if (normalized.startsWith("/") || /^[a-zA-Z]:/.test(normalized)) {
    throw new Error("Absolute plugin metadata paths are not allowed: " + value);
  }
  const segments = normalized.split("/");
  if (segments.some(part => !part || part === "." || part === "..")) {
    throw new Error("Unsafe plugin metadata path: " + value);
  }
  return segments.join("/");
}

function resolveInsideRoot(relativePath) {
  const archivePath = relativeArchivePath(relativePath);
  const file = path.resolve(ROOT, ...archivePath.split("/"));
  const relative = path.relative(ROOT, file);
  if (!relative || relative.startsWith(".." + path.sep) || relative === ".." || path.isAbsolute(relative)) {
    throw new Error("Plugin metadata path escapes the repository: " + relativePath);
  }
  return { file, archivePath };
}

function resolveMetadataFile(configuredPath, fallbacks) {
  const candidates = configuredPath ? [configuredPath] : fallbacks;
  for (const candidate of candidates) {
    const resolved = resolveInsideRoot(candidate);
    let stat;
    try { stat = fs.lstatSync(resolved.file); }
    catch (error) {
      if (configuredPath) throw new Error("Missing plugin metadata file: " + configuredPath);
      continue;
    }
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new Error("Plugin metadata must be a regular, non-symlink file: " + candidate);
    }
    const real = fs.realpathSync(resolved.file);
    const relative = path.relative(ROOT, real);
    if (relative.startsWith(".." + path.sep) || relative === ".." || path.isAbsolute(relative)) {
      throw new Error("Plugin metadata file resolves outside the repository: " + candidate);
    }
    return resolved;
  }
  return null;
}

function addDirectory(relativeRoot, directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const source = path.join(directory, entry.name);
    const relative = relativeRoot ? relativeRoot + "/" + entry.name : entry.name;
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      zip.folder(relative);
      addDirectory(relative, source);
    } else if (entry.isFile() && entry.name !== "LICENSE.txt") {
      zip.file(relative, fs.readFileSync(source));
    }
  }
}

async function main() {
  const icon = resolveInsideRoot("icon.png");
  const license = resolveInsideRoot("LICENSE");
  const plugin = resolveInsideRoot("plugin.json");
  const metadata = JSON.parse(fs.readFileSync(plugin.file, "utf8"));
  const readme = resolveMetadataFile(metadata.readme, ["readme.md", "README.md"]);
  const changelog = resolveMetadataFile(metadata.changelogs, [
    "changelogs.md", "changelog.md", "CHANGELOG.md",
  ]);

  zip.file("icon.png", fs.readFileSync(icon.file));
  zip.file("plugin.json", fs.readFileSync(plugin.file));
  if (fs.existsSync(license.file)) {
    const stat = fs.lstatSync(license.file);
    if (stat.isFile() && !stat.isSymbolicLink()) zip.file("LICENSE", fs.readFileSync(license.file));
  }
  if (readme) zip.file(readme.archivePath, fs.readFileSync(readme.file));
  if (changelog) zip.file(changelog.archivePath, fs.readFileSync(changelog.file));

  const distStat = fs.lstatSync(DIST);
  if (!distStat.isDirectory() || distStat.isSymbolicLink()) {
    throw new Error("dist must be a real directory.");
  }
  addDirectory("", DIST);

  const output = fs.createWriteStream(path.join(ROOT, "plugin.zip"));
  const archive = zip.generateNodeStream({ type: "nodebuffer", streamFiles: true });
  await new Promise((resolve, reject) => {
    output.once("finish", resolve);
    output.once("error", reject);
    archive.once("error", reject);
    archive.pipe(output);
  });
  process.stdout.write("Plugin plugin.zip written.\n");
}

main().catch(error => {
  console.error("Error packing plugin.zip:", error);
  process.exitCode = 1;
});
