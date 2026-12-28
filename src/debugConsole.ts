export type DebugLevel = "debug" | "info" | "warn" | "error";
export type DebugEntry = { time: string; level: DebugLevel; scope: string; message: string };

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
  private root: HTMLDivElement | null = null;
  private panel: HTMLDivElement | null = null;
  private output: HTMLPreElement | null = null;
  private count: HTMLSpanElement | null = null;
  private originalConsole = new Map<DebugLevel, (...args: unknown[]) => void>();

  constructor(private version: string) {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) this.entries = (JSON.parse(saved) as DebugEntry[]).slice(-MAX_ENTRIES);
    } catch { /* Storage can be unavailable in restricted WebViews. */ }
  }

  start(): void {
    this.captureConsole();
    this.log("info", "debug", `Debug console started; plugin v${this.version}`);
    this.mountWhenReady();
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

  destroy(): void {
    for (const [level, original] of this.originalConsole) {
      try { console[level] = original as never; } catch { /* Ignore read-only console methods. */ }
    }
    this.originalConsole.clear();
    this.root?.remove();
    this.root = null;
    this.panel = null;
  }

  private persist(): void {
    try {
      let data = JSON.stringify(this.entries);
      while (data.length > MAX_STORAGE_CHARS && this.entries.length > 20) {
        this.entries.splice(0, Math.ceil(this.entries.length / 5));
        data = JSON.stringify(this.entries);
      }
      localStorage.setItem(STORAGE_KEY, data);
    } catch { /* Keep the in-memory ring buffer if storage is full/unavailable. */ }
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

  private mountWhenReady(): void {
    if (typeof document === "undefined") return;
    if (document.body) this.mount();
    else document.addEventListener("DOMContentLoaded", () => this.mount(), { once: true });
  }

  private mount(): void {
    if (this.root || !document.body) return;
    const root = document.createElement("div");
    root.id = "termux-runtime-debug";
    root.style.cssText = "position:fixed;z-index:2147483000;right:12px;bottom:24px;font:13px sans-serif;color:#eee;";
    const button = document.createElement("button");
    button.textContent = "TR Logs";
    button.title = "Open Termux Runtime debug console";
    button.style.cssText = "border:0;border-radius:18px;padding:9px 13px;background:#263238;color:white;box-shadow:0 2px 8px #0008;";
    button.addEventListener("click", () => this.toggle());
    const panel = document.createElement("div");
    panel.style.cssText = "display:none;position:fixed;left:8px;right:8px;bottom:68px;height:55vh;max-height:560px;background:#101820;color:#e8edf2;border:1px solid #607d8b;border-radius:8px;box-shadow:0 4px 18px #000a;overflow:hidden;display:none;flex-direction:column;";
    const toolbar = document.createElement("div");
    toolbar.style.cssText = "display:flex;gap:6px;align-items:center;padding:8px;background:#263238;flex-shrink:0;";
    const title = document.createElement("strong");
    title.textContent = "Termux Runtime · Debug Logs";
    title.style.cssText = "flex:1;font-size:13px;";
    const makeButton = (label: string, action: () => void) => {
      const el = document.createElement("button");
      el.textContent = label;
      el.style.cssText = "border:0;border-radius:4px;padding:6px 9px;background:#455a64;color:white;";
      el.addEventListener("click", action);
      return el;
    };
    const count = document.createElement("span");
    count.style.cssText = "font-size:11px;color:#b0bec5;";
    const output = document.createElement("pre");
    output.style.cssText = "margin:0;padding:9px;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;font:11px/1.45 monospace;flex:1;";
    toolbar.append(title, count, makeButton("Copy", () => void this.copy()), makeButton("Clear", () => this.clear()), makeButton("Close", () => this.toggle(false)));
    panel.append(toolbar, output);
    root.append(button, panel);
    document.body.append(root);
    this.root = root;
    this.panel = panel;
    this.output = output;
    this.count = count;
    this.render();
  }

  private toggle(force?: boolean): void {
    if (!this.panel) return;
    const open = force ?? this.panel.style.display === "none";
    this.panel.style.display = open ? "flex" : "none";
    if (open) this.render();
  }

  private render(): void {
    if (!this.output || !this.count) return;
    this.count.textContent = String(this.entries.length);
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
}

export function createDebugConsole(version: string): DebugConsole {
  return new DebugConsole(version);
}
