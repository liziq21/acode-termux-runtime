import type { DebugConsole } from "./debugConsole";
import { getTermuxPathForUri } from "./termuxRuntime";

type FileSystemApi = (url: string) => Promise<{
  exists(): Promise<boolean>;
  readFile(encoding?: string): Promise<string | ArrayBuffer>;
}>;
type UrlApi = { dirname(url: string): string | null };
type Listener = (...args: any[]) => void;

function getManager(): any { return (globalThis as any).editorManager ?? null; }
function getText(value: string | ArrayBuffer): string {
  return typeof value === "string" ? value : new TextDecoder().decode(value);
}
function section(text: string, name: string): string {
  const match = new RegExp(`(?:^|\\n)${name}:\\s*\\n([\\s\\S]*?)(?=\\n[A-Za-z_][\\w-]*:|$)`, "m").exec(text);
  return match?.[1] ?? "";
}
function scalar(block: string, key: string): string | null {
  const match = new RegExp(`^\\s*${key}:\\s*([^\\n#]+)`, "m").exec(block);
  return match?.[1]?.trim().replace(/^['"]|['"]$/g, "") ?? null;
}
function countDependencies(block: string): number {
  return block.split("\n").filter(line => /^ {2}[A-Za-z0-9_][A-Za-z0-9_-]*:\s*/.test(line)).length;
}
function parsePubspec(text: string) {
  const dependencies = section(text, "dependencies");
  const devDependencies = section(text, "dev_dependencies");
  const environment = section(text, "environment");
  const workspace = section(text, "workspace");
  const workspaceMembers = [...workspace.matchAll(/^ {2}-\\s*(.+?)\\s*$/gm)].map(match => match[1]);
  const isFlutter = /^ {2}flutter:\s*\n(?:^ {4}[^\n]*\n)*?^ {4}sdk:\s*flutter\s*$/m.test(dependencies) ||
    /^ {2}flutter_test:\s*\n(?:^ {4}[^\n]*\n)*?^ {4}sdk:\s*flutter\s*$/m.test(devDependencies);
  return {
    name: scalar(text, "name"),
    dartConstraint: scalar(environment, "sdk"),
    flutterConstraint: scalar(environment, "flutter"),
    resolution: scalar(text, "resolution"),
    workspaceMembers,
    isWorkspaceRoot: workspaceMembers.length > 0,
    isFlutter,
    dependencyCount: countDependencies(dependencies),
    devDependencyCount: countDependencies(devDependencies),
  };
}
function lspStatus(): string {
  try {
    const lsp = (globalThis as any).acode?.require?.("lsp");
    const state = (lsp?.clientManager?.getActiveClients?.() ?? [])
      .find((item: any) => item?.server?.id === "dart-termux");
    if (!state) return "未连接";
    return state.client?.connected ? "已连接" : "正在启动 / 未连接";
  } catch { return "状态不可用"; }
}
function folders(): Array<{url:string}> {
  const list = (globalThis as any).addedFolder;
  return Array.isArray(list) ? list.filter((item:any)=>typeof item?.url==="string") : [];
}
function inside(path: string, root: string): boolean {
  return path === root || path.startsWith(root.endsWith("/") ? root : root + "/");
}

export function startProjectInspector(logs: DebugConsole): () => void {
  const manager = getManager();
  if (!manager || typeof manager.on !== "function") {
    logs.warn("project", "EditorManager API unavailable");
    return () => {};
  }
  let fs: FileSystemApi;
  let Url: UrlApi;
  try {
    fs = (globalThis as any).acode.require("fs") as FileSystemApi;
    Url = (globalThis as any).acode.require("Url") as UrlApi;
  } catch (error) {
    logs.error("project", "Could not load Acode fs/Url APIs", error);
    logs.setProjectStatus({title:"文件系统 API 不可用",subtitle:"无法读取项目元数据",details:["请检查 Acode 版本与插件 API。"]});
    return () => {};
  }

  let stopped = false;
  let generation = 0;
  let debounce: ReturnType<typeof setTimeout> | null = null;
  const listeners: Array<{event:string;listener:Listener}> = [];

  const inspectDirectory = async (directory: string) => {
    try {
      const handle = await fs(directory.endsWith("/") ? directory + "pubspec.yaml" : directory + "/pubspec.yaml");
      if (!(await handle.exists())) return null;
      return {root:directory,text:getText(await handle.readFile("utf-8"))};
    } catch { return null; }
  };

  const inspect = async (reason: string) => {
    const run = ++generation;
    const file = manager.activeFile;
    const uri = typeof file?.uri === "string" ? file.uri : null;
    if (!uri) {
      logs.setProjectStatus({title:"未检测到项目",subtitle:"当前没有活动文件",details:[`LSP：${lspStatus()}`]});
      return;
    }
    const activePath = getTermuxPathForUri(uri);
    if (!activePath) {
      logs.setProjectStatus({title:"非 Termux 工作区",subtitle:file.filename ?? file.name ?? "当前文件",
        details:["当前文件 URI 无法映射到 Termux 文件系统。",`LSP：${lspStatus()}`]});
      return;
    }

    const candidates: string[] = [];
    for (const folder of folders()) {
      const folderPath = getTermuxPathForUri(folder.url);
      if (folderPath && inside(activePath, folderPath)) candidates.push(folder.url);
    }
    let parent = Url.dirname(uri);
    for (let depth=0; parent && depth<12; depth++) {
      if (!candidates.includes(parent)) candidates.push(parent);
      const next = Url.dirname(parent);
      if (!next || next===parent) break;
      parent = next;
    }

    logs.info("project","Project inspection started",{reason,candidateCount:candidates.length,filename:file.filename ?? null});
    let found: {root:string;text:string}|null = null;
    let workspaceMemberFallback: {root:string;text:string}|null = null;
    for (const candidate of candidates) {
      const inspected = await inspectDirectory(candidate);
      if (!inspected) continue;
      const candidateMeta = parsePubspec(inspected.text);

      // A package declaring "resolution: workspace" is a workspace member,
      // not necessarily the Pub workspace root. Keep walking upward until
      // the nearest ancestor pubspec that declares workspace members.
      if (candidateMeta.resolution === "workspace") {
        workspaceMemberFallback = inspected;
        if (candidateMeta.isWorkspaceRoot) {
          found = inspected;
          break;
        }
        continue;
      }

      found = inspected;
      break;
    }
    found ??= workspaceMemberFallback;
    if (stopped || run!==generation) return;
    if (!found) {
      logs.setProjectStatus({title:"未识别到 Dart / Flutter 项目",subtitle:file.filename ?? file.name ?? "当前文件",
        details:["向上查找最多 12 层，未发现 pubspec.yaml。","请从 Acode 打开项目目录中的文件。",`LSP：${lspStatus()}`]});
      logs.info("project","No pubspec.yaml found",{uri});
      return;
    }

    const meta = parsePubspec(found.text);
    const packageConfigUrl = found.root.endsWith("/") ? found.root + ".dart_tool/package_config.json" : found.root + "/.dart_tool/package_config.json";
    let packageConfigExists = false;
    let packageCount: number|null = null;
    try {
      const config = await fs(packageConfigUrl);
      packageConfigExists = await config.exists();
      if (packageConfigExists) {
        try {
          const parsed = JSON.parse(getText(await config.readFile("utf-8")));
          packageCount = Array.isArray(parsed.packages) ? parsed.packages.length : null;
        } catch { /* malformed or partially written config */ }
      }
    } catch { /* pub get may not have run yet */ }
    if (stopped || run!==generation) return;

    const kind = meta.isWorkspaceRoot
      ? (meta.isFlutter ? "Flutter Pub Workspace" : "Dart Pub Workspace")
      : (meta.isFlutter ? "Flutter 项目" : "Dart Package");
    const details = [
      `项目根目录：${found.root}`,
      ...(meta.isWorkspaceRoot ? [
        `Pub Workspace 成员规则：${meta.workspaceMembers.length} 条`,
        ...meta.workspaceMembers.map(member => `  • ${member}`),
      ] : []),
      `Dart SDK 约束：${meta.dartConstraint ?? "未声明"}`,
      ...(meta.isFlutter ? [`Flutter SDK 约束：${meta.flutterConstraint ?? "未声明"}`] : []),
      `依赖：${meta.dependencyCount} 个；开发依赖：${meta.devDependencyCount} 个`,
      `.dart_tool/package_config.json：${packageConfigExists ? "存在" : "不存在（可能尚未执行 pub get）"}`,
      ...(packageCount===null ? [] : [`解析后的 Package 数量：${packageCount}`]),
      `LSP：${lspStatus()}`,
    ];
    logs.setProjectStatus({title:meta.name ? `${meta.name} · ${kind}` : kind,subtitle:file.filename ?? file.name ?? "当前文件",details});
    logs.info("project","Project identified",{kind,name:meta.name,root:found.root,
      resolution:meta.resolution,workspaceMembers:meta.workspaceMembers,dependencyCount:meta.dependencyCount,
      devDependencyCount:meta.devDependencyCount,packageConfigExists,packageCount});
  };

  const schedule = (reason:string) => {
    if (debounce) clearTimeout(debounce);
    debounce=setTimeout(()=>{debounce=null;void inspect(reason).catch(error=>logs.error("project","Inspection failed",error));},180);
  };
  for (const event of ["switch-file","file-loaded","init-open-file-list","add-folder","remove-folder","update-folder","save-file"]) {
    const listener:Listener=()=>schedule(event);
    manager.on(event,listener);
    listeners.push({event,listener});
  }
  schedule("plugin-start");
  const lspTimer=setInterval(()=>{if(!stopped)logs.setProjectLspStatus(lspStatus());},1500);
  logs.info("project","Project inspector started; reads pubspec.yaml and package_config.json through Acode fs");
  return ()=>{
    stopped=true;generation++;
    if(debounce)clearTimeout(debounce);
    clearInterval(lspTimer);
    for(const {event,listener} of listeners){try{manager.off?.(event,listener);}catch{/* unloading */}}
    logs.info("project","Project inspector stopped");
  };
}
