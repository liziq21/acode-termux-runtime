/**
 * Minimal, safe subset of Dart-Code launch.json CodeLens templates.
 * Acode has no Dart Debug Adapter integration, so only run-* templates are exposed.
 */
export type DartLaunchTemplate = {
  target: "run-file" | "run-test-file" | "run-test";
  title: string;
  config: Record<string, any>;
  workspacePath: string;
};

function stripJsonComments(source: string): string {
  let output = "", quote = "", escaped = false;
  for (let i = 0; i < source.length; i++) {
    const ch = source[i], next = source[i + 1];
    if (quote) {
      output += ch;
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === quote) quote = "";
    } else if (ch === '"' || ch === "'") { quote = ch; output += ch; }
    else if (ch === "/" && next === "/") {
      while (i < source.length && source[i] !== "\n") i++;
      output += "\n";
    } else if (ch === "/" && next === "*") {
      i += 2;
      while (i < source.length && !(source[i] === "*" && source[i + 1] === "/")) i++;
      i++;
    } else output += ch;
  }
  let clean = "";
  quote = ""; escaped = false;
  for (let i = 0; i < output.length; i++) {
    const ch = output[i];
    if (quote) {
      clean += ch;
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === quote) quote = "";
      continue;
    }
    if (ch === '"') quote = ch;
    if (ch === ",") {
      let j = i + 1;
      while (/\s/.test(output[j] ?? "")) j++;
      if (output[j] === "}" || output[j] === "]") continue;
    }
    clean += ch;
  }
  return clean;
}

function matchesPathFilter(filter: unknown, filePath: string, workspacePath: string): boolean {
  if (typeof filter !== "string" || !filter.trim()) return true;
  const value = filter.replace(/\\/g, "/").replace(/^\.\//, "");
  const relative = filePath.startsWith(workspacePath + "/") ? filePath.slice(workspacePath.length + 1) : filePath;
  if (value.includes("*") || value.includes("?")) {
    const escaped = value.split("").map((ch, index) => {
      if (ch === "*" && value[index + 1] === "*") return "";
      if (ch === "*" && value[index - 1] === "*") return "";
      if (ch === "*") return "[^/]*";
      if (ch === "?") return "[^/]";
      return /[.\\+^$()|{}[\]]/.test(ch) ? "\\" + ch : ch;
    }).join("").replace(/\*\*\//g, "(?:.*/)?");
    try { return new RegExp("^" + escaped + "$").test(relative); } catch { return false; }
  }
  const target = workspacePath.replace(/\/$/, "") + "/" + value;
  return filePath === target || filePath.startsWith(target.replace(/\/$/, "") + "/");
}

function getConfigurations(source: string): any[] {
  try {
    const parsed = JSON.parse(stripJsonComments(source));
    return Array.isArray(parsed?.configurations) ? parsed.configurations : [];
  } catch { return []; }
}

function templatesFor(
  source: string,
  filePath: string,
  workspacePath: string,
  targets: string[],
): DartLaunchTemplate[] {
  const result: DartLaunchTemplate[] = [];
  for (const config of getConfigurations(source)) {
    if (!config || config.type !== "dart" || config.request === "attach" ||
        config.noDebug === false || !config.codeLens ||
        !matchesPathFilter(config.codeLens.path, filePath, workspacePath)) continue;
    const declared = config.codeLens.for;
    const values = typeof declared === "string" ? [declared] :
      Array.isArray(declared) ? declared : [];
    for (const target of targets) {
      if (!values.includes(target)) continue;
      const rawTitle = config.codeLens.title || config.name || "${debugType}";
      const title = String(rawTitle).replace(/\$\{debugType\}/gi, "Run").trim().slice(0, 80);
      if (title) result.push({ target: target as DartLaunchTemplate["target"], title, config, workspacePath });
    }
  }
  return result;
}

export function parseDartLaunchTemplates(
  source: string, filePath: string, workspacePath: string, fileType: "file" | "test-file",
): DartLaunchTemplate[] {
  return templatesFor(source, filePath, workspacePath, [fileType === "test-file" ? "run-test-file" : "run-file"]);
}

export function parseDartTestLaunchTemplates(
  source: string, filePath: string, workspacePath: string,
): DartLaunchTemplate[] {
  return templatesFor(source, filePath, workspacePath, ["run-test"]);
}
