import type { DebugConsole } from "./debugConsole";
import { getTermuxPathForUri } from "./termuxRuntime";
import { discoverProjects, getCachedProjects, cacheProjects, clearProjectDiscoveryCache, getUriForPathFromRoot, getEntryName, type ProjectFolder } from "./projectDiscovery";
import { classifyProject, classifyWorkspace, detectSpecialWorkspaceMarkers, parseAnalysisExclusions, resolvePubWorkspaceRoot, type ClassifiedProject } from "./projectClassifier";
import { discoverProjectSdks, getTermuxSdkDiscovery, subscribeTermuxSdkDiscovery } from "./sdkDiscovery";
import { readWorkspacePackageConfig } from "./packageConfig";

type FileSystemApi = (url: string) => Promise<{
  exists(): Promise<boolean>;
  readFile(encoding?: string): Promise<string | ArrayBuffer>;
  lsDir?(): Promise<Array<{name?:string;url?:string;isDirectory?:boolean;isFile?:boolean}>>;
}>;
type Listener = (...args: any[]) => void;

type ActiveWidgetPreviewProject = { activePath: string; projectPath: string; workingDirectory: string; kind: "flutter" | "dart"; flutterSdk: string | null };
let activeWidgetPreviewProject: ActiveWidgetPreviewProject | null = null;

/** Return the discovered package/Pub Workspace root for the active Dart file. */
export function getActiveWidgetPreviewProject(activePath: string): ActiveWidgetPreviewProject | null {
  return activeWidgetPreviewProject?.activePath === activePath ? { ...activeWidgetPreviewProject } : null;
}

function getManager(): any { return (globalThis as any).editorManager ?? null; }
function getText(value: string | ArrayBuffer): string {
  return typeof value === "string" ? value : new TextDecoder().decode(value);
}
function folders(): Array<{url:string}> {
  const list = (globalThis as any).addedFolder;
  return Array.isArray(list) ? list.filter((item:any)=>typeof item?.url==="string") : [];
}
function lspStatus(): string {
  try {
    const lsp = (globalThis as any).acode?.require?.("lsp");
    const states = (lsp?.clientManager?.getActiveClients?.() ?? [])
      .filter((item: any) => item?.server?.languages?.includes("dart"));
    if (!states.length) return "没有活动 Dart LSP Client";
    return states.map((state: any) =>
      `${state.server?.id ?? "unknown"}：${state.client?.connected ? "已连接" : "未连接"}`
    ).join("；");
  } catch { return "状态不可用"; }
}
async function detectSpecialWorkspace(fs: FileSystemApi, roots: Array<{path:string;uri:string}>): Promise<string[]> {
  const labels = new Map([["fuchsia", "Fuchsia"], ["bazel", "Bazel"], ["dart-sdk", "Dart SDK"]] as const);
  const results = await Promise.all(roots.map(async root => {
    try {
      const entries = await (await fs(root.uri)).lsDir?.() ?? [];
      const names = new Set(entries.map(getEntryName).filter((name): name is string => !!name));
      return detectSpecialWorkspaceMarkers(names);
    } catch {
      // A missing marker or unreadable workspace root should not block inspection.
      return [];
    }
  }));
  const kinds = new Set<string>();
  for (const result of results) {
    for (const kind of result) kinds.add(labels.get(kind as "fuchsia" | "bazel" | "dart-sdk") ?? kind);
  }
  return [...kinds];
}
function isWithin(path: string, parent: string): boolean {
  return path === parent || path.startsWith(parent.replace(/\/$/,"") + "/");
}
function selectActiveProject(activePath: string, projects: ClassifiedProject[]): ClassifiedProject | null {
  const containing = projects.filter(project => isWithin(activePath, project.path));
  containing.sort((a,b)=>b.path.length-a.path.length);
  return containing[0] ?? null;
}

export function startProjectInspector(logs: DebugConsole): () => void {
  const manager = getManager();
  if (!manager || typeof manager.on !== "function") {
    logs.warn("project", "EditorManager API unavailable");
    return () => {};
  }
  let fs: FileSystemApi;
  try {
    fs = (globalThis as any).acode.require("fs") as FileSystemApi;
  } catch (error) {
    logs.error("project", "Could not load Acode fs API", error);
    logs.setProjectStatus({title:"文件系统 API 不可用",subtitle:"无法读取项目元数据",details:["请检查 Acode 版本与插件 API。"]});
    return () => {};
  }

  let stopped = false;
  let generation = 0;
  let debounce: ReturnType<typeof setTimeout> | null = null;
  let lastClassificationKey = "";
  const listeners: Array<{event:string;listener:Listener}> = [];
  // SAF-backed metadata reads are expensive on Termux. Cache project exclusions
  // and workspace marker scans across ordinary file switches; invalidate them
  // only when project metadata or workspace roots change.
  const metadataCacheTtlMs = 60_000;
  const exclusionsCache = new Map<string, { expiresAt: number; paths: string[] }>();
  const specialKindsCache = new Map<string, { expiresAt: number; kinds: string[] }>();
  const trimCache = <T>(cache: Map<string, T>, limit = 256): void => {
    while (cache.size > limit) {
      const first = cache.keys().next().value;
      if (first === undefined) break;
      cache.delete(first);
    }
  };

  const inspect = async (reason: string) => {
    const run = ++generation;
    const file = manager.activeFile;
    const uri = typeof file?.uri === "string" ? file.uri : null;
    const activePath = uri ? getTermuxPathForUri(uri) : null;
    activeWidgetPreviewProject = null;
    if (!uri || !activePath) {
      activeWidgetPreviewProject = null;
      const unsupportedKey = `uri:${uri ?? "none"}`;
      if (lastClassificationKey !== unsupportedKey) {
        lastClassificationKey = unsupportedKey;
        logs.warn("project", "Active editor URI cannot be mapped to a Termux path", {
          uri, fileName:file?.filename ?? file?.name ?? null,
          uriScheme:uri ? (()=>{try{return new URL(uri).protocol;}catch{return "invalid";}})() : null,
          hint:"请从 Termux SAF 或 Android 共享存储打开文件，并确认 Acode 已添加/授权该目录。",
        });
      }
      logs.setProjectStatus({title:uri ? "非 Termux 工作区" : "未检测到项目",
        subtitle:file?.filename ?? file?.name ?? "当前没有活动文件",
        details:[uri ? "当前文件 URI 无法映射到 Termux 文件系统。" : "当前没有活动文件。",`LSP：${lspStatus()}`]});
      return;
    }

    const rootRefs = folders().map(folder=>({path:getTermuxPathForUri(folder.url),uri:folder.url}))
      .filter((root):root is {path:string;uri:string}=>!!root.path);
    const activeDirectory = activePath.slice(0,activePath.lastIndexOf("/")) || "/";
    const activeCoveredByRoot = rootRefs.some(root=>isWithin(activePath,root.path));
    const cacheKey = rootRefs.map(root=>root.path).sort().join("|") +
      (activeCoveredByRoot ? "" : "|" + activeDirectory) || activeDirectory;
    let discovered: ProjectFolder[] | null = getCachedProjects(cacheKey);
    if (!discovered) {
      discovered = await discoverProjects(fs, uri, folders(), (message,details)=>{
        const count = Number(details?.discoveredProjects ?? 0);
        if (count === 0 || Number(details?.listFailures ?? 0) > 0 || Number(details?.pubspecReadFailures ?? 0) > 0) logs.warn("project", message, details);
        else logs.info("project", message, details);
      });
      if (stopped || run!==generation) return;
      cacheProjects(cacheKey, discovered);
    }
    const classifiedAll = discovered.map(classifyProject);
    const analysisExclusions: string[] = [];
    const now = Date.now();
    const missingExclusions: ClassifiedProject[] = [];
    for (const project of classifiedAll) {
      const cached = exclusionsCache.get(project.path);
      if (cached && cached.expiresAt > now) analysisExclusions.push(...cached.paths);
      else missingExclusions.push(project);
    }
    // Only read changed/expired analysis_options.yaml files. Keep concurrency
    // bounded because Acode's SAF provider can serialize filesystem requests.
    for (let index = 0; index < missingExclusions.length; index += 4) {
      const batch = missingExclusions.slice(index, index + 4);
      const exclusions = await Promise.all(batch.map(async project => {
        try {
          const optionsUri = getUriForPathFromRoot(project.uri, project.path, project.path + "/analysis_options.yaml");
          const optionsText = getText(await (await fs(optionsUri)).readFile("utf-8"));
          return parseAnalysisExclusions(optionsText).map(exclusion =>
            exclusion.startsWith("/") ? exclusion : project.path.replace(/\/$/,"") + "/" + exclusion.replace(/^\//,""));
        } catch { return []; } // analysis_options.yaml is optional
      }));
      batch.forEach((project, offset) => {
        const paths = exclusions[offset];
        exclusionsCache.set(project.path, { expiresAt: now + metadataCacheTtlMs, paths });
        analysisExclusions.push(...paths);
      });
      trimCache(exclusionsCache);
      if (stopped || run !== generation) return;
    }
    const classified = classifiedAll.filter(project =>
      !analysisExclusions.some(exclusion => isWithin(project.path, exclusion)));
    const activeProject = selectActiveProject(activePath, classified);
    const workspaceRoot = activeProject ? resolvePubWorkspaceRoot(activeProject, classified) : null;
    const workspaceKinds = classifyWorkspace(classified);
    const specialKinds: string[] = [];
    const rootsToScan = rootRefs.filter(root => {
      const cached = specialKindsCache.get(root.path);
      if (cached && cached.expiresAt > now) {
        specialKinds.push(...cached.kinds);
        return false;
      }
      return true;
    });
    if (rootsToScan.length) {
      const detected = await detectSpecialWorkspace(fs, rootsToScan);
      rootsToScan.forEach(root => specialKindsCache.set(root.path, {
        expiresAt: now + metadataCacheTtlMs, kinds: detected,
      }));
      specialKinds.push(...detected);
      trimCache(specialKindsCache);
    }
    if (stopped || run!==generation) return;

    if (!activeProject) {
      activeWidgetPreviewProject = null;
      const fileName = String(file.filename ?? file.name ?? activePath.split("/").pop() ?? "当前文件");
      const isDartFile = fileName.toLowerCase().endsWith(".dart");
      const diagnosticKey = `none:${activePath}:${classified.length}`;
      if (lastClassificationKey !== diagnosticKey) {
        lastClassificationKey = diagnosticKey;
        const details = {
          activePath, activeFile: fileName, workspaceRoots: rootRefs.map(root=>root.path),
          discoveredProjects: classified.map(project=>({path:project.path,kind:project.kind})),
        };
        if (isDartFile) {
          logs.warn("project", "Active Dart file is not inside a discovered Dart/Flutter package", {
            ...details,
            hint: "检查扫描汇总中的 listFailures、pubspecReadFailures、roots 和 failureSamples；如果扫描目录为 0，检查 Acode 工作区文件夹与 SAF 授权。",
          });
        } else {
          // Mixed-language workspaces commonly have JS/TS tooling files at
          // their root; this is informational, not a project-discovery failure.
          logs.info("project", "Active non-Dart file is outside discovered Dart/Flutter packages", details);
        }
      }
      logs.setProjectStatus({
        title:classified.length ? "已发现 Dart / Flutter 项目" : (isDartFile ? "Dart 文件 · 未发现 Package" : "未识别到 Dart / Flutter 项目"),
        subtitle:file.filename ?? file.name ?? "当前文件",
        details:[
          `活动文件路径：${activePath}`,
          `工作区扫描：${classified.length} 个项目`,
          `扫描根目录：${rootRefs.length ? rootRefs.map(root=>root.path).join("；") : "未提供 Acode 工作区目录（已尝试活动文件祖先）"}`,
          `项目类型：${[...workspaceKinds.kinds.map(kind=>kind==="flutter"?"Flutter":"Dart"),...specialKinds].join("、") || "未知"}`,
          "当前文件不在已发现的项目目录内。",
          `LSP：${lspStatus()}`,
        ],
      });
      return;
    }

    const resolvedWorkspaceRoot = workspaceRoot ?? activeProject;
    const packageConfig = await readWorkspacePackageConfig(fs, resolvedWorkspaceRoot);
    const packageConfigExists = packageConfig !== null;
    const packageCount = packageConfig && Array.isArray(packageConfig.config.packages)
      ? packageConfig.config.packages.length : null;
    const sdkInfo = await discoverProjectSdks(fs, activeProject, resolvedWorkspaceRoot, packageConfig);
    if (stopped || run!==generation) return;
    // Publish the project only after SDK discovery finishes. Widget Preview
    // must not start with PATH's Flutter while the matching project SDK is
    // still being resolved.
    activeWidgetPreviewProject = {
      activePath,
      projectPath: activeProject.path,
      workingDirectory: resolvedWorkspaceRoot.path,
      kind: activeProject.kind === "flutter" ? "flutter" : "dart",
      flutterSdk: sdkInfo.flutterSdk,
    };

    const classificationKey = `found:${activeProject.path}:${activeProject.kind}:${classified.length}`;
    if (lastClassificationKey !== classificationKey) {
      lastClassificationKey = classificationKey;
      logs.info("project", "Active project classified", {
        activePath, projectPath:activeProject.path, kind:activeProject.kind,
        projectCount:classified.length, workspaceRoot:workspaceRoot?.path ?? null,
      });
    }
    const kind = activeProject.kind === "flutter" ? "Flutter 项目" : "Dart Package";
    const details = [
      `项目根目录：${activeProject.path}`,
      ...(workspaceRoot && workspaceRoot.path !== activeProject.path ? [`Pub Workspace 根目录：${workspaceRoot.path}`] : []),
      `工作区发现：${classified.length} 个项目（Flutter ${classified.filter(p=>p.kind==="flutter").length} / Dart ${classified.filter(p=>p.kind==="dart").length}）`,
      `工作区类型：${[...workspaceKinds.kinds.map(k=>k==="flutter"?"Flutter":k==="dart"?"Dart":k),...specialKinds].join("、") || "未知"}`,
      ...(workspaceRoot?.isWorkspaceRoot ? [
        `Pub Workspace 成员规则：${workspaceRoot.workspaceMembers.length} 条`,
        ...workspaceRoot.workspaceMembers.map(member=>`  • ${member}`),
      ] : []),
      `Dart SDK 约束：${activeProject.dartConstraint ?? "未声明"}`,
      ...(activeProject.kind==="flutter" ? [`Flutter SDK 约束：${activeProject.flutterConstraint ?? "未声明"}`] : []),
      `依赖：${activeProject.dependencyCount} 个；开发依赖：${activeProject.devDependencyCount} 个`,
      `.dart_tool/package_config.json：${packageConfigExists ? "存在" : "不存在（可能尚未执行 pub get）"}`,
      ...(packageCount===null ? [] : [`解析后的 Package 数量：${packageCount}`]),
      ...sdkInfo.details,
      ...(() => {
        const termuxSdk = getTermuxSdkDiscovery();
        if (!termuxSdk) return ["Termux PATH / SDK：尚未执行 DSTerm SDK 探测。"];
        return [
          `Termux PATH：${termuxSdk.path || "未获取"}`,
          `Termux Dart SDK：${termuxSdk.dart.valid ? termuxSdk.dart.version : termuxSdk.dart.path ? "已定位但版本验证失败" : "未发现"}${termuxSdk.dart.path ? ` · ${termuxSdk.dart.path}` : ""}`,
          `Termux Flutter SDK：${termuxSdk.flutter.valid ? termuxSdk.flutter.version : termuxSdk.flutter.path ? "已定位但版本验证失败" : "未发现"}${termuxSdk.flutter.path ? ` · ${termuxSdk.flutter.path}` : ""}`,
          `SDK 检查时间：${termuxSdk.checkedAt}`,
        ];
      })(),
      `LSP：${lspStatus()}`,
    ];
    logs.setProjectStatus({title:activeProject.name ? `${activeProject.name} · ${kind}` : kind,
      subtitle:file.filename ?? file.name ?? "当前文件",details});
    // The project transition is logged once above; do not repeat a full status snapshot on every file switch.
  };

  const schedule = (reason:string) => {
    if (debounce) clearTimeout(debounce);
    debounce=setTimeout(()=>{debounce=null;void inspect(reason).catch(error=>logs.error("project","Inspection failed",error));},220);
  };
  for (const event of ["switch-file","file-loaded","init-open-file-list","add-folder","remove-folder","update-folder","save-file","new-file"]) {
    const listener:Listener=()=>{
      if (["add-folder","remove-folder","update-folder"].includes(event)) {
        clearProjectDiscoveryCache();
        exclusionsCache.clear();
        specialKindsCache.clear();
      }
      if (event === "save-file" || event === "new-file") {
        const currentUri = manager.activeFile?.uri;
        const currentPath = typeof currentUri === "string" ? getTermuxPathForUri(currentUri) : null;
        if (currentPath && /\/(pubspec\.yaml|analysis_options\.yaml|package_config\.json)$/.test(currentPath)) {
          clearProjectDiscoveryCache();
          if (/\/(analysis_options\.yaml|pubspec\.yaml)$/.test(currentPath)) exclusionsCache.delete(
            currentPath.slice(0, currentPath.lastIndexOf("/")),
          );
          if (/\/pubspec\.yaml$/.test(currentPath)) specialKindsCache.clear();
        }
      }
      schedule(event);
    };
    manager.on(event,listener);
    listeners.push({event,listener});
  }
  schedule("plugin-start");
  const unsubscribeSdkDiscovery=subscribeTermuxSdkDiscovery(()=>schedule("termux-sdk-discovery"));
  logs.debug("project","Workspace discovery started; bounded BFS scans Acode workspace folders");
  return ()=>{
    activeWidgetPreviewProject = null;
    stopped=true;generation++;
    if(debounce)clearTimeout(debounce);
    unsubscribeSdkDiscovery();
    for(const {event,listener} of listeners){try{manager.off?.(event,listener);}catch{/* unloading */}}
    logs.debug("project","Workspace discovery stopped");
  };
}
