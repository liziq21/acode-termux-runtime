export type DebugLevel = "debug" | "info" | "warn" | "error";
export type DebugEntry = { time: string; level: DebugLevel; scope: string; message: string };
export type ProjectStatus = { title: string; subtitle: string; details: string[] };

const STORAGE_KEY = "liziq.termux-runtime.debug.v1";
const MAX_ENTRIES = 500;
const MAX_STORAGE_CHARS = 180_000;

function safeString(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, (_key, item) => item instanceof Error
      ? { name: item.name, message: item.message, stack: item.stack }
      : item) ?? String(value);
  } catch { return String(value); }
}

export class DebugConsole {
  private entries: DebugEntry[] = [];
  private container: HTMLElement | null = null;
  private panel: HTMLDivElement | null = null;
  private output: HTMLPreElement | null = null;
  private count: HTMLSpanElement | null = null;
  private projectStatusElement: HTMLDivElement | null = null;
  private projectStatus: ProjectStatus = {
    title: "等待项目",
    subtitle: "打开 Dart / Flutter 文件以识别项目",
    details: ["项目元数据将在这里显示。"],
  };
  private originalConsole = new Map<DebugLevel, (...args: unknown[]) => void>();
  private persistTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private version: string) {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) this.entries = (JSON.parse(saved) as DebugEntry[]).slice(-MAX_ENTRIES);
    } catch { /* Storage can be unavailable in restricted WebViews. */ }
  }

  start(): void {
    this.captureConsole();
    this.log("info", "debug", `Debug console started; plugin v${this.version}`);
  }

  attach(container: HTMLElement): void {
    if (this.container === container && this.panel?.isConnected) return;
    this.container = container;
    container.replaceChildren();
    container.classList.add("scroll");
    container.style.maxHeight = "100%";
    container.style.overflowY = "auto";

    const panel = document.createElement("div");
    panel.style.cssText = "display:flex;flex-direction:column;gap:8px;padding:10px;min-height:100%;box-sizing:border-box;";
    const heading = document.createElement("div");
    heading.style.cssText = "display:flex;flex-direction:column;gap:3px;";
    const title = document.createElement("strong");
    title.textContent = "Termux Runtime";
    title.style.fontSize = "16px";
    const subtitle = document.createElement("span");
    subtitle.textContent = `Debug Console · v${this.version}`;
    subtitle.style.cssText = "font-size:12px;opacity:.7;";
    heading.append(title, subtitle);

    const projectStatus = document.createElement("section");
    projectStatus.style.cssText = "display:flex;flex-direction:column;gap:5px;padding:9px;border:1px solid var(--border-color, #8885);border-radius:6px;";
    const projectTitle = document.createElement("strong");
    projectTitle.style.cssText = "font-size:14px;overflow-wrap:anywhere;";
    const projectSubtitle = document.createElement("div");
    projectSubtitle.style.cssText = "font-size:12px;opacity:.7;overflow-wrap:anywhere;";
    const projectDetails = document.createElement("div");
    projectDetails.style.cssText = "display:flex;flex-direction:column;gap:3px;font-size:12px;overflow-wrap:anywhere;";
    projectStatus.append(projectTitle, projectSubtitle, projectDetails);

    const toolbar = document.createElement("div");
    toolbar.style.cssText = "display:flex;gap:6px;align-items:center;flex-wrap:wrap;";
    const makeButton = (label: string, action: () => void) => {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = label;
      button.className = "btn";
      button.addEventListener("click", action);
      return button;
    };
    const count = document.createElement("span");
    count.style.cssText = "font-size:12px;opacity:.7;margin-right:auto;";
    const output = document.createElement("pre");
    output.style.cssText = "margin:0;padding:9px;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;font:11px/1.45 monospace;border:1px solid var(--border-color, #8885);border-radius:6px;min-height:180px;flex:1;";
    toolbar.append(count, makeButton("Copy", () => void this.copy()), makeButton("Clear", () => this.clear()));
    panel.append(heading, projectStatus, toolbar, output);
    this.projectStatusElement = projectStatus;
    container.append(panel);
    this.panel = panel;
    this.output = output;
    this.count = count;
    this.render();
    this.renderProjectStatus();
  }

  setProjectStatus(status: ProjectStatus): void {
    this.projectStatus = status;
    this.renderProjectStatus();
  }

  setProjectLspStatus(status: string): void {
    this.projectStatus = {
      ...this.projectStatus,
      details: this.projectStatus.details.filter(line => !line.startsWith("LSP：")).concat(`LSP：${status}`),
    };
    this.renderProjectStatus();
  }

  private renderProjectStatus(): void {
    if (!this.projectStatusElement) return;
    const [title, subtitle, details] = Array.from(this.projectStatusElement.children) as HTMLElement[];
    title.textContent = this.projectStatus.title;
    subtitle.textContent = this.projectStatus.subtitle;
    details.replaceChildren(...this.projectStatus.details.map(line => {
      const row = document.createElement("div");
      row.textContent = line;
      return row;
    }));
  }

  destroy(): void {
    for (const [level, original] of this.originalConsole) {
      try { console[level] = original as never; } catch { /* Ignore read-only console methods. */ }
    }
    this.originalConsole.clear();
    if (this.persistTimer) clearTimeout(this.persistTimer);
    this.persistTimer = null;
    this.container = null;
    this.panel = null;
    this.output = null;
    this.count = null;
    this.projectStatusElement = null;
  }

  private persist(): void {
    if (this.persistTimer) clearTimeout(this.persistTimer);
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      try {
        let data = JSON.stringify(this.entries);
        while (data.length > MAX_STORAGE_CHARS && this.entries.length > 20) {
          this.entries.splice(0, Math.ceil(this.entries.length / 5));
          data = JSON.stringify(this.entries);
        }
        localStorage.setItem(STORAGE_KEY, data);
      } catch { /* Keep the in-memory ring buffer if storage is full/unavailable. */ }
    }, 400);
  }

  private captureConsole(): void {
    (["debug", "info", "warn", "error"] as DebugLevel[]).forEach((level) => {
      const original = console[level].bind(console) as (...args: unknown[]) => void;
      this.originalConsole.set(level, original);
      console[level] = ((...args: unknown[]) => {
        original(...args);
        const first = args[0];
        if (typeof first === "string" && first.startsWith("[Termux Runtime]")) {
          this.log(level, "console", ...args);
        }
      }) as never;
    });
  }

  private render(): void {
    if (!this.output || !this.count) return;
    this.count.textContent = `${this.entries.length} entries`;
    this.output.textContent = this.entries.map((entry) =>
      `[${entry.time}] [${entry.level.toUpperCase()}] [${entry.scope}] ${entry.message}`
    ).join("\n");
    this.output.scrollTop = this.output.scrollHeight;
  }

  private clear(): void {
    this.entries = [];
    this.persist();
    this.render();
  }

  private async copy(): Promise<void> {
    const text = this.entries.map((entry) =>
      `[${entry.time}] [${entry.level.toUpperCase()}] [${entry.scope}] ${entry.message}`
    ).join("\n");
    try {
      await navigator.clipboard.writeText(text);
      this.info("debug", "Logs copied to clipboard");
    } catch {
      const area = document.createElement("textarea");
      area.value = text;
      area.style.cssText = "position:fixed;opacity:0;";
      document.body.append(area);
      area.select();
      const copied = document.execCommand("copy");
      area.remove();
      this.log(copied ? "info" : "warn", "debug", copied ? "Logs copied using fallback" : "Clipboard copy failed");
    }
  }

  log(level: DebugLevel, scope: string, ...values: unknown[]): void {
    const message = values.map(safeString).join(" ");
    this.entries.push({ time: new Date().toISOString(), level, scope, message });
    if (this.entries.length > MAX_ENTRIES) this.entries.splice(0, this.entries.length - MAX_ENTRIES);
    this.persist();
    this.render();
  }

  info(scope: string, ...values: unknown[]): void { this.log("info", scope, ...values); }
  warn(scope: string, ...values: unknown[]): void { this.log("warn", scope, ...values); }
  error(scope: string, ...values: unknown[]): void { this.log("error", scope, ...values); }
}

export function createDebugConsole(version: string): DebugConsole {
  return new DebugConsole(version);
}
