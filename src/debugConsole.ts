import { DstermClient, getDstermRuntimeOptions } from "./dstermClient";
import { parseTermuxSdkProbe, setTermuxSdkDiscovery } from "./sdkDiscovery";
export type DebugLevel = "debug" | "info" | "warn" | "error";
export type DebugEntry = { time: string; level: DebugLevel; scope: string; message: string };
export type ProjectStatus = { title: string; subtitle: string; details: string[] };

const STORAGE_KEY = "liziq.termux-runtime.debug.v1";
const MAX_ENTRIES = 500;
const MAX_STORAGE_CHARS = 180_000;
const LEVEL_WEIGHT: Record<DebugLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 };

function isDebugEntry(value: unknown): value is DebugEntry {
  if (!value || typeof value !== "object") return false;
  const entry = value as Partial<DebugEntry>;
  return typeof entry.time === "string" &&
    typeof entry.scope === "string" &&
    typeof entry.message === "string" &&
    (entry.level === "debug" || entry.level === "info" || entry.level === "warn" || entry.level === "error");
}

function safeString(value: unknown): string {
  if (typeof value === "string") return value;
  const seen = new WeakSet<object>();
  try {
    const serialized = JSON.stringify(value, (_key, item) => {
      if (typeof item === "bigint") return item.toString();
      if (item && typeof item === "object") {
        if (item instanceof Error || (
          typeof item.message === "string" &&
          (typeof item.name === "string" || typeof item.stack === "string")
        )) {
          return {
            name: typeof item.name === "string" ? item.name : "Error",
            message: item.message,
            ...(typeof item.stack === "string" ? { stack: item.stack } : {}),
            ...(item.cause !== undefined ? { cause: item.cause } : {}),
          };
        }
        if (seen.has(item)) return "[Circular]";
        seen.add(item);
      }
      return item;
    });
    return serialized ?? String(value);
  } catch {
    try { return String(value); } catch { return "[Unserializable value]"; }
  }
}

export class DebugConsole {
  private entries: DebugEntry[] = [];
  private container: HTMLElement | null = null;
  private panel: HTMLDivElement | null = null;
  private output: HTMLPreElement | null = null;
  private count: HTMLSpanElement | null = null;
  private levelFilter: HTMLSelectElement | null = null;
  private scopeFilter: HTMLSelectElement | null = null;
  private selectedScopes = new Set<string>();
  private searchInput: HTMLInputElement | null = null;
  private projectStatusElement: HTMLDivElement | null = null;
  private projectStatus: ProjectStatus = {
    title: "等待项目", subtitle: "打开 Dart / Flutter 文件以识别项目",
    details: ["项目元数据将在这里显示。"],
  };
  private originalConsole = new Map<DebugLevel, (...args: unknown[]) => void>();
  private persistTimer: ReturnType<typeof setTimeout> | null = null;
  private verboseLsp = false;
  private renderedEntries: DebugEntry[] = [];

  constructor(private version: string) {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) {
        const parsed: unknown = JSON.parse(saved);
        if (Array.isArray(parsed)) {
          this.entries = parsed.filter(isDebugEntry)
            .filter(entry => {
              if (entry.scope === "lsp-transport" && entry.level !== "warn" && entry.level !== "error" && !entry.message.startsWith("LSP request superseded")) return false;
              if (entry.scope === "project" && /Workspace classified|Workspace discovery (started|stopped)/.test(entry.message)) return false;
              return true;
            })
            .slice(-MAX_ENTRIES);
        }
      }
    } catch { /* Storage can be unavailable in restricted WebViews. */ }
  }

  start(): void {
    this.captureConsole();
    this.info("plugin", `Debug console started; plugin v${this.version}`);
  }

  private terminalLauncher: (() => void) | null = null;

  setTerminalLauncher(launcher: (() => void) | null): void {
    this.terminalLauncher = launcher;
  }

  attach(container: HTMLElement): void {
    if (this.container === container && this.panel?.isConnected) return;
    this.container = container;
    container.replaceChildren();
    container.style.display = "flex";
    container.style.flexDirection = "column";
    container.style.flex = "1 1 0%";
    container.style.maxHeight = "100%";
    container.style.height = "100%";
    container.style.minHeight = "0";
    container.style.overflow = "hidden";
    container.style.boxSizing = "border-box";

    const panel = document.createElement("div");
    panel.style.cssText = "display:flex;flex:1 1 0%;flex-direction:column;gap:6px;padding:8px;width:100%;height:100%;min-height:0;overflow:hidden;box-sizing:border-box;";
    const heading = document.createElement("div");
    heading.style.cssText = "display:flex;flex-direction:column;gap:3px;flex:none;";
    const title = document.createElement("strong");
    title.textContent = "Termux Runtime";
    title.style.fontSize = "16px";
    const subtitle = document.createElement("span");
    subtitle.textContent = `Logs · v${this.version}`;
    subtitle.style.cssText = "font-size:12px;opacity:.7;";
    heading.append(title, subtitle);

    const projectLabel = document.createElement("div");
    projectLabel.textContent = "项目状态";
    projectLabel.style.cssText = "flex:none;font-size:12px;font-weight:600;opacity:.8;margin-top:2px;";
    const projectStatus = document.createElement("div");
    projectStatus.className = "scroll";
    projectStatus.tabIndex = 0;
    projectStatus.setAttribute("aria-label","可选择、复制和滚动的项目信息");
    projectStatus.style.cssText = "user-select:text;-webkit-user-select:text;display:flex;flex:0 1 24%;flex-direction:column;gap:4px;padding:7px;min-height:48px;max-height:26%;overflow-x:hidden;overflow-y:auto;overscroll-behavior:contain;touch-action:pan-y;border:1px solid var(--border-color, #8885);border-radius:6px;box-sizing:border-box;";
    const projectTitle = document.createElement("strong");
    projectTitle.style.cssText = "font-size:14px;overflow-wrap:anywhere;";
    const projectSubtitle = document.createElement("div");
    projectSubtitle.style.cssText = "font-size:12px;opacity:.7;overflow-wrap:anywhere;";
    const projectDetails = document.createElement("div");
    projectDetails.style.cssText = "display:flex;flex-direction:column;gap:3px;font-size:12px;overflow-wrap:anywhere;white-space:pre-wrap;user-select:text;-webkit-user-select:text;";
    projectStatus.append(projectTitle, projectSubtitle, projectDetails);

    const logsLabel = document.createElement("div");
    logsLabel.textContent = "日志";
    logsLabel.style.cssText = "flex:none;font-size:12px;font-weight:600;opacity:.8;margin-top:2px;";
    const filters = document.createElement("div");
    filters.setAttribute("aria-label", "日志筛选");
    filters.style.cssText = "display:flex;gap:4px;align-items:center;flex-wrap:wrap;flex:none;min-width:0;";
    const makeSelect = (options: Array<[string,string]>) => {
      const select = document.createElement("select");
      select.className = "select";
      select.style.cssText = "max-width:calc(50% - 3px);min-width:0;flex:1 1 0%;font-size:11px;background:var(--popup-background, var(--background-color, #252525)) !important;color:var(--text-color, inherit) !important;border:1px solid var(--border-color, #8888);color-scheme:dark light;";
      for (const [value,label] of options) {
        const option = document.createElement("option");
        option.value=value; option.textContent=label;
        option.style.cssText = "background:var(--popup-background, var(--background-color, #252525));color:var(--text-color, inherit);";
        select.append(option);
      }
      return select;
    };
    const level = makeSelect([["debug","全部级别"],["info","INFO 及以上"],["warn","WARN 及以上"],["error","仅 ERROR"]]);
    level.value = this.verboseLsp ? "debug" : "info";
    const scope = makeSelect([["","全部模块"]]);
    scope.multiple = true;
    scope.size = 3;
    scope.setAttribute("aria-label", "多选日志模块");
    const search = document.createElement("input");
    search.type = "search"; search.placeholder = "搜索日志";
    search.className = "input";
    search.style.cssText = "flex:1 1 100%;min-width:0;font-size:11px;";
    filters.append(level,scope,search);

    const toolbar = document.createElement("div");
    toolbar.style.cssText = "display:flex;gap:4px;align-items:center;flex-wrap:wrap;flex:none;min-width:0;";
    const makeButton = (label: string, action: () => void) => {
      const button = document.createElement("button");
      button.type = "button"; button.textContent = label; button.className = "btn";
      button.style.cssText = "background:var(--popup-background, var(--background-color, #252525)) !important;color:var(--text-color, inherit) !important;border:1px solid var(--border-color, #8888);box-shadow:none;";
      button.addEventListener("click", action);
      return button;
    };
    const count = document.createElement("span");
    count.style.cssText = "font-size:12px;opacity:.7;margin-right:auto;";
    toolbar.append(count,
      makeButton("打开 Termux 终端", () => this.terminalLauncher?.()),
      makeButton("发现 Termux SDK",()=>void this.discoverTermuxSdk()),
      makeButton("复制项目信息",()=>void this.copyProjectStatus()),
      makeButton("复制关键日志",()=>void this.copyKeyLogs()),
      makeButton("复制筛选结果",()=>void this.copy()),
      makeButton("清空",()=>this.clear()));

    const output = document.createElement("pre");
    output.className = "scroll";
    output.tabIndex = 0;
    output.setAttribute("aria-label","可选择和滚动的日志内容");
    output.style.cssText = "display:block;flex:1 1 0%;width:100%;height:0;min-height:64px;max-height:none;margin:0;padding:7px;overflow-x:hidden;overflow-y:auto;overscroll-behavior:contain;white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word;font:10px/1.4 monospace;border:1px solid var(--border-color, #8885);border-radius:6px;user-select:text;-webkit-user-select:text;touch-action:pan-y;box-sizing:border-box;";

    level.addEventListener("change",()=>this.render());
    scope.addEventListener("change",()=>{ this.selectedScopes = new Set(Array.from(scope.selectedOptions).map(option=>option.value).filter(Boolean)); this.render(); });
    search.addEventListener("input",()=>this.render());
    panel.append(heading,projectLabel,projectStatus,logsLabel,filters,toolbar,output);
    this.projectStatusElement=projectStatus;
    container.append(panel);
    this.panel=panel; this.output=output; this.count=count;
    this.levelFilter=level; this.scopeFilter=scope; this.searchInput=search;
    this.render(); this.renderProjectStatus();
  }

  isVerboseLspEnabled(): boolean { return this.verboseLsp; }

  setVerboseLspEnabled(enabled: boolean): void {
    this.verboseLsp = enabled;
    if (enabled && this.levelFilter) this.levelFilter.value = "debug";
    this.render();
  }

  setProjectStatus(status: ProjectStatus): void {
    this.projectStatus=status;
    this.renderProjectStatus();
  }

  setProjectLspStatus(status: string): void {
    const nextLine=`LSP：${status}`;
    const currentLine=this.projectStatus.details.find(line=>line.startsWith("LSP："));
    if(currentLine===nextLine)return;
    this.projectStatus={
      ...this.projectStatus,
      details:currentLine
        ?this.projectStatus.details.map(line=>line.startsWith("LSP：")?nextLine:line)
        :[...this.projectStatus.details,nextLine],
    };
    // Update only the LSP row. Never rebuild the selectable project card on
    // the polling timer: replacing its text nodes cancels Android WebView
    // long-press selection handles.
    const details=this.projectStatusElement?.children[2] as HTMLElement|undefined;
    const row=details?.querySelector<HTMLElement>('[data-project-detail="lsp"]');
    if(row)row.textContent=nextLine;
    else this.renderProjectStatus();
  }

  private renderProjectStatus(): void {
    if (!this.projectStatusElement) return;
    const [title,subtitle,details]=Array.from(this.projectStatusElement.children) as HTMLElement[];
    if(title.textContent!==this.projectStatus.title)title.textContent=this.projectStatus.title;
    if(subtitle.textContent!==this.projectStatus.subtitle)subtitle.textContent=this.projectStatus.subtitle;
    const existing=Array.from(details.children) as HTMLElement[];
    this.projectStatus.details.forEach((line,index)=>{
      let row=existing[index];
      if(!row){
        row=document.createElement("div");
        row.style.cssText="user-select:text;-webkit-user-select:text;overflow-wrap:anywhere;";
        details.append(row);
      }
      if(row.textContent!==line)row.textContent=line;
      if(line.startsWith("LSP："))row.dataset.projectDetail="lsp";
      else delete row.dataset.projectDetail;
    });
    while(details.children.length>this.projectStatus.details.length){
      details.lastElementChild?.remove();
    }
  }

  destroy(): void {
    for(const [level,original] of this.originalConsole){
      try{console[level]=original as never;}catch{/* read-only */}
    }
    this.originalConsole.clear();
    if(this.persistTimer)clearTimeout(this.persistTimer);
    this.persistTimer=null;
    this.persistNow();
    this.container=null;this.panel=null;this.output=null;this.count=null;
    this.levelFilter=null;this.scopeFilter=null;this.searchInput=null;
    this.projectStatusElement=null;
  }

  private persist(): void {
    if(this.persistTimer)clearTimeout(this.persistTimer);
    this.persistTimer=setTimeout(()=>{
      this.persistTimer=null;
      this.persistNow();
    },400);
  }

  private persistNow(): void {
    try{
      let data=JSON.stringify(this.entries);
      while(data.length>MAX_STORAGE_CHARS&&this.entries.length>20){
        this.entries.splice(0,Math.ceil(this.entries.length/5));
        data=JSON.stringify(this.entries);
      }
      localStorage.setItem(STORAGE_KEY,data);
    }catch{/* bounded in-memory buffer remains */}
  }

  private captureConsole(): void {
    (["debug","info","warn","error"] as DebugLevel[]).forEach(level=>{
      const original=console[level].bind(console) as (...args:unknown[])=>void;
      this.originalConsole.set(level,original);
      console[level]=((...args:unknown[])=>{
        original(...args);
        const first=args[0];
        // Capture only tagged runtime messages; ordinary Acode/WebView chatter is noise.
        if(typeof first==="string"&&first.startsWith("[Termux Runtime]")){
          this.log(level,"runtime-console",...args);
        }
      }) as never;
    });
  }

  private filteredEntries(): DebugEntry[] {
    const minLevel=(this.levelFilter?.value ?? "info") as DebugLevel;
    const scopes=this.selectedScopes;
    const query=(this.searchInput?.value ?? "").trim().toLowerCase();
    return this.entries.filter(entry=>
      LEVEL_WEIGHT[entry.level]>=LEVEL_WEIGHT[minLevel] &&
      (scopes.size===0||scopes.has(entry.scope)) &&
      (!query||`${entry.time} ${entry.level} ${entry.scope} ${entry.message}`.toLowerCase().includes(query)));
  }

  private render(incremental = false): void {
    if(!this.output||!this.count)return;
    const scopes=[...new Set(this.entries.map(entry=>entry.scope))].sort();
    const selected=this.selectedScopes;
    if(this.scopeFilter){
      const options=[["","全部模块"] as [string,string],...scopes.map(scope=>[scope,scope] as [string,string])];
      if(this.scopeFilter.options.length!==options.length||
        options.some(([value],index)=>this.scopeFilter!.options[index]?.value!==value)){
        this.scopeFilter.replaceChildren(...options.map(([value,label])=>{
          const option=document.createElement("option");option.value=value;option.textContent=label;return option;
        }));
        this.scopeFilter.selectedIndex=0;
        for(const option of Array.from(this.scopeFilter.options))option.selected=option.value===""?selected.size===0:selected.has(option.value);
      }
    }

    const visible=this.filteredEntries();
    this.count.textContent=`${visible.length}/${this.entries.length} 条`;

    // Appending a log must not replace the output text node: Android WebView
    // cancels active long-press selections when textContent is reassigned.
    // This also avoids a full 500-entry render for logs hidden by active filters.
    const previous=this.renderedEntries;
    const appendOnly=incremental&&visible.length>=previous.length&&
      previous.every((entry,index)=>visible[index]===entry);
    if(appendOnly){
      if(visible.length>previous.length){
        const wasAtBottom=this.output.scrollHeight-this.output.scrollTop-this.output.clientHeight<24;
        const lines=visible.slice(previous.length).map(entry=>
          `[${entry.time}] [${entry.level.toUpperCase()}] [${entry.scope}] ${entry.message}`).join("\n");
        const prefix=this.output.textContent?"\n":"";
        this.output.append(document.createTextNode(prefix+lines));
        if(wasAtBottom)this.output.scrollTop=this.output.scrollHeight;
      }
    }else{
      const wasAtBottom=this.output.scrollHeight-this.output.scrollTop-this.output.clientHeight<24;
      const previousScrollTop=this.output.scrollTop;
      this.output.textContent=visible.map(entry=>
        `[${entry.time}] [${entry.level.toUpperCase()}] [${entry.scope}] ${entry.message}`).join("\n");
      this.output.scrollTop=wasAtBottom?this.output.scrollHeight:previousScrollTop;
    }
    this.renderedEntries=visible;
  }

  private clear(): void {
    this.entries=[];this.renderedEntries=[];this.persist();this.render();
  }

  private async discoverTermuxSdk(): Promise<void> {
    const options = getDstermRuntimeOptions();
    if (!options) {
      this.warn("sdk", "请先在 Acode 插件设置中配置 DSTerm。");
      return;
    }
    try {
      const result = await new DstermClient(options).executeSdkDiscoveryProbe();
      const discovery = parseTermuxSdkProbe(result);
      setTermuxSdkDiscovery(discovery);
      this.info("sdk", "Termux SDK discovery completed", {
        dartValid: discovery.dart.valid,
        flutterValid: discovery.flutter.valid,
        dartPath: discovery.dart.path,
        flutterPath: discovery.flutter.path,
        timedOut: discovery.timedOut,
      });
    } catch (error) {
      this.error("sdk", "Termux SDK discovery failed", error);
    }
  }
  private async copyProjectStatus(): Promise<void> {
    const textToCopy=[this.projectStatus.title,this.projectStatus.subtitle,...this.projectStatus.details]
      .filter(Boolean).join("\n");
    if(!textToCopy){this.info("project","没有可复制的项目信息");return;}
    try{
      await navigator.clipboard.writeText(textToCopy);
      this.info("project","项目信息已复制");
    }catch{
      const area=document.createElement("textarea");
      area.value=textToCopy;
      area.setAttribute("readonly","");
      area.style.cssText="position:fixed;left:-9999px;top:0;opacity:0;";
      document.body.append(area);
      area.select();
      const copied=document.execCommand("copy");
      area.remove();
      this.log(copied?"info":"warn","project",copied?"项目信息已复制":"复制项目信息失败");
    }
  }

  private async copyKeyLogs(): Promise<void> {
    const important = /DSTerm LSP process started|transport ready|transport instrumented|active LSP client discovered|ClientState|reconfigured|initialize|initialized|request dispatched|request queued|request settled|request cancelled|response error|\bresponse\b|publishDiagnostics|diagnostic|reconnect|disconnect|client removed|session/i;
    const candidates = this.entries.filter(entry =>
      entry.level === "warn" || entry.level === "error" ||
      (entry.level === "info" && important.test(entry.message) &&
        ["runtime-console", "lsp", "lsp-transport", "inlay", "project"].includes(entry.scope)));
    const unique = new Map<string, DebugEntry>();
    for (const entry of candidates) {
      const key = `${entry.time}| ${entry.scope}|${entry.message}`;
      unique.set(key, entry);
    }
    const selected = [...unique.values()].slice(-70);
    const counts = this.entries.reduce((result, entry) => {
      result[entry.level] = (result[entry.level] ?? 0) + 1;
      return result;
    }, {} as Record<string, number>);
    const lines = [
      `Termux Runtime v${this.version} · 关键日志`,
      `采集范围：${this.entries[0]?.time ?? "无"} 至 ${this.entries[this.entries.length - 1]?.time ?? "无"}`,
      `日志总数：${this.entries.length} · INFO ${counts.info ?? 0} / WARN ${counts.warn ?? 0} / ERROR ${counts.error ?? 0} / DEBUG ${counts.debug ?? 0}`,
      `关键记录：${selected.length}（最多保留最近 70 条；不包含源码和 LSP 请求正文）`,
      ...selected.map(entry => {
        const message = entry.message.length > 1400 ? `${entry.message.slice(0, 1400)}…[截断]` : entry.message;
        return `[${entry.time}] [${entry.level.toUpperCase()}] [${entry.scope}] ${message}`;
      }),
    ];
    await this.writeClipboard(lines.join("\n"), "关键日志");
  }

  private async writeClipboard(textToCopy: string, label: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(textToCopy);
      this.info("logs", `${label}已复制`);
    } catch {
      const area = document.createElement("textarea");
      area.value = textToCopy;
      area.setAttribute("readonly", "");
      area.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0;";
      document.body.append(area);
      area.select();
      const copied = document.execCommand("copy");
      area.remove();
      this.log(copied ? "info" : "warn", "logs", copied ? `${label}已复制` : "复制失败");
    }
  }

  private async copy(): Promise<void> {
    const selection=window.getSelection()?.toString() ?? "";
    const selectedText=selection && this.output?.contains(window.getSelection()?.anchorNode ?? null)
      ? selection : "";
    const textToCopy=selectedText||this.filteredEntries().map(entry=>
      `[${entry.time}] [${entry.level.toUpperCase()}] [${entry.scope}] ${entry.message}`).join("\n");
    if(!textToCopy){this.info("logs","没有可复制的日志");return;}
    try{
      await navigator.clipboard.writeText(textToCopy);
      this.info("logs",selectedText?"已复制选中的日志":"已复制筛选后的日志");
    }catch{
      const area=document.createElement("textarea");
      area.value=textToCopy;area.style.cssText="position:fixed;opacity:0;";
      document.body.append(area);area.select();
      const copied=document.execCommand("copy");area.remove();
      this.log(copied?"info":"warn","logs",copied?"日志已复制":"复制失败");
    }
  }

  log(level:DebugLevel,scope:string,...values:unknown[]):void{
    const message=values.map(safeString).join(" ").slice(0,8_000);
    this.entries.push({time:new Date().toISOString(),level,scope:scope.slice(0,80),message});
    const trimmed=this.entries.length>MAX_ENTRIES;
    if(trimmed)this.entries.splice(0,this.entries.length-MAX_ENTRIES);
    this.persist();this.render(true);
  }
  debug(scope:string,...values:unknown[]):void{this.log("debug",scope,...values);}
  info(scope:string,...values:unknown[]):void{this.log("info",scope,...values);}
  warn(scope:string,...values:unknown[]):void{this.log("warn",scope,...values);}
  error(scope:string,...values:unknown[]):void{this.log("error",scope,...values);}
}

export function createDebugConsole(version: string): DebugConsole {
  return new DebugConsole(version);
}
