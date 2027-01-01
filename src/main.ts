import plugin from "../plugin.json";
import { createDebugConsole } from "./debugConsole";
import { startProjectInspector } from "./projectInspector";
import { startFlutterIcons, setFlutterIconsInlineEnabled } from "./flutterIcons";
import { registerDartFormatter } from "./dartFormatter";
import { connectTermuxDartLspToDtd, getTermuxPathForUri, isActiveDartEditorDocument, monitorTermuxDartLspDtd, registerTermuxDartServer, restartTermuxDartLsp, restartTermuxDartLspWhenReady, setFlutterUiGuidesEnabled, setFlutterUiGuidesCustomTracking, setRuntimeUi, unregisterTermuxDartServer } from "./termuxRuntime";
import { getDstermStoredToken, hasDstermSecretStorage, initializeDstermSecretStorage, setDstermRuntimeOptions } from "./dstermClient";
import { openDstermTerminal, stopAllDstermTerminals } from "./dstermTerminal";
import { registerCodeActionsCommand } from "./codeActionsShortcut";
import { registerDartNavigationCommands } from "./dartNavigationCommands";
import { registerDartTestNavigationCommands } from "./dartTestNavigation";
import { registerFlutterCommands } from "./flutterCommands";
import { registerFlutterWidgetPreview, type FlutterWidgetPreview } from "./widgetPreview";
import type { DstermTerminalSettings } from "./dstermTerminal";

type SidebarAppsApi = {
  add(icon: string, id: string, title: string, initFunction: (container: HTMLElement) => void, prepend: boolean, onSelected: (container: HTMLElement) => void): void;
  remove(id: string): void;
};

const SIDEBAR_APP_ID = "termux-runtime";
const DEFAULT_DSTERM_URL = "http://127.0.0.1:8767";
const PLUGIN_CLEANUP_PROMISE_KEY = "__acodeTermuxRuntimeCleanupPromise";
type PluginSettingsApi = { value?: Record<string, any>; update(values: any, showToast: boolean, save: boolean): Promise<void> };
type DstermPluginSettings = {
  baseUrl: string; allowUnauthenticated: boolean; allowTokenLoggingRisk: boolean;
  verboseLsp: boolean; flutterIconInline: boolean; flutterUiGuidesEnabled: boolean; flutterUiGuidesCustomTracking: boolean;
  widgetPreviewDtdUrl: string; widgetPreviewDevToolsUrl: string;
  widgetPreviewStartStrategy: "startLazily" | "startEagerly";
  widgetPreviewLocation: "sidebar" | "beside";
  terminalTheme: DstermTerminalSettings["theme"];
  terminalFontSize: number; terminalFontFamily: string;
  terminalCursorStyle: DstermTerminalSettings["cursorStyle"];
  terminalCursorBlink: boolean; terminalScrollback: number;
};
let pluginSettingsApi: PluginSettingsApi | null = null;
let dartTestFileMappings: Record<string, string | string[]> = {
  "**/lib/${dir}/${name}.dart": ["**/test/${dir}/${name}_test.dart"],
  "**/lib/src/${dir}/${name}.dart": ["**/test/${dir}/${name}_test.dart"],
  "${dir}/${name}.dart": ["${dir}/${name}_test.dart"],
};
let dstermSettings: DstermPluginSettings = {
  baseUrl: DEFAULT_DSTERM_URL, allowUnauthenticated: false, allowTokenLoggingRisk: false,
  verboseLsp: false, flutterIconInline: false, flutterUiGuidesEnabled: false, flutterUiGuidesCustomTracking: false,
  widgetPreviewDtdUrl: "", widgetPreviewDevToolsUrl: "", widgetPreviewStartStrategy: "startLazily", widgetPreviewLocation: "sidebar",
  terminalTheme: "termux", terminalFontSize: 14, terminalFontFamily: "",
  terminalCursorStyle: "block", terminalCursorBlink: true, terminalScrollback: 5000,
};
let debugConsoleInstance: ReturnType<typeof createDebugConsole> | null = null;

function readInitialDstermSettings(settings: PluginSettingsApi): DstermPluginSettings {
  const saved = settings.value?.[plugin.id] ?? {};
  let legacyAcknowledgement = false;
  try {
    legacyAcknowledgement = localStorage.getItem("liziq.termux-runtime.dsterm-header-redaction-ack.v1") === "true";
  } catch { /* Safe defaults apply when storage is unavailable. */ }
  return {
    baseUrl: typeof saved.baseUrl === "string" ? saved.baseUrl : DEFAULT_DSTERM_URL,
    allowUnauthenticated: saved.allowUnauthenticated === true,
    allowTokenLoggingRisk: typeof saved.allowTokenLoggingRisk === "boolean" ? saved.allowTokenLoggingRisk : legacyAcknowledgement,
    verboseLsp: saved.verboseLsp === true,
    flutterIconInline: saved.flutterIconInline === true,
    flutterUiGuidesEnabled: saved.flutterUiGuidesEnabled === true,
    flutterUiGuidesCustomTracking: saved.flutterUiGuidesCustomTracking === true,
    widgetPreviewDtdUrl: typeof saved.widgetPreviewDtdUrl === "string" ? saved.widgetPreviewDtdUrl : "",
    widgetPreviewDevToolsUrl: typeof saved.widgetPreviewDevToolsUrl === "string" ? saved.widgetPreviewDevToolsUrl : "",
    widgetPreviewStartStrategy: saved.widgetPreviewStartStrategy === "startEagerly" ? "startEagerly" : "startLazily",
    widgetPreviewLocation: saved.widgetPreviewLocation === "beside" ? "beside" : "sidebar",
    terminalTheme: saved.terminalTheme === "acode" ? "acode" : "termux",
    terminalFontSize: typeof saved.terminalFontSize === "number" && saved.terminalFontSize >= 8 && saved.terminalFontSize <= 32 ? saved.terminalFontSize : 14,
    terminalFontFamily: typeof saved.terminalFontFamily === "string" ? saved.terminalFontFamily : "",
    terminalCursorStyle: saved.terminalCursorStyle === "underline" || saved.terminalCursorStyle === "bar" ? saved.terminalCursorStyle : "block",
    terminalCursorBlink: saved.terminalCursorBlink !== false,
    terminalScrollback: typeof saved.terminalScrollback === "number" && saved.terminalScrollback >= 500 && saved.terminalScrollback <= 50000 ? saved.terminalScrollback : 5000,
  };
}
function persistDstermSettings(): void {
  if (!pluginSettingsApi) return;
  try {
    void pluginSettingsApi.update({ [plugin.id]: { ...dstermSettings, dartTestFileMappings } }, false, true).then(() => {
      try {
        localStorage.removeItem("liziq.termux-runtime.dsterm-header-redaction-ack.v1");
      } catch { /* Legacy keys are harmless once the Acode settings copy succeeds. */ }
    }).catch(error => {
      console.error("[Termux Runtime] Could not persist DSTerm plugin settings", error);
    });
  } catch (error) {
    console.error("[Termux Runtime] Could not persist DSTerm plugin settings", error);
  }
}
function applyDstermSettings(): void {
  const token = getDstermStoredToken();
  setDstermRuntimeOptions({ ...dstermSettings, token });
}
function restartActiveDartLspAfterSettingsChange(reconfigureServer = false): void {
  const lsp = acode.require("lsp");
  // Extension instances are captured in the registered server definition.
  // Refresh that definition even when no Dart editor is active, otherwise a
  // later connection would keep the previous UI Guides configuration.
  if (reconfigureServer) registerTermuxDartServer(lsp);
  if (!isActiveDartEditorDocument()) {
    console.info("[Termux Runtime] DSTerm settings saved; they will apply to the next Dart LSP connection");
    return;
  }
  void restartTermuxDartLsp(lsp).catch(error => {
    console.error("[Termux Runtime] Could not apply changed plugin settings to the active Dart LSP", error);
  });
}
function handlePluginSettingChange(key: string, value: unknown): void {
  if (key === "flutterUiGuidesEnabled") {
    dstermSettings.flutterUiGuidesEnabled = value === true;
    persistDstermSettings();
    setFlutterUiGuidesEnabled(dstermSettings.flutterUiGuidesEnabled);
    restartActiveDartLspAfterSettingsChange(true);
    return;
  }
  if (key === "flutterUiGuidesCustomTracking") {
    dstermSettings.flutterUiGuidesCustomTracking = value === true;
    persistDstermSettings();
    setFlutterUiGuidesCustomTracking(dstermSettings.flutterUiGuidesCustomTracking);
    restartActiveDartLspAfterSettingsChange(true);
    return;
  }
  if (key === "widgetPreviewStartStrategy") {
    dstermSettings.widgetPreviewStartStrategy = value === "startEagerly" ? "startEagerly" : "startLazily";
    persistDstermSettings();
    return;
  }
  if (key === "widgetPreviewLocation") {
    dstermSettings.widgetPreviewLocation = value === "beside" ? "beside" : "sidebar";
    persistDstermSettings();
    return;
  }
  if (key === "widgetPreviewDtdUrl" || key === "widgetPreviewDevToolsUrl") {
    const normalized = typeof value === "string" ? value.trim() : "";
    if (normalized) {
      let url: URL;
      try { url = new URL(normalized); } catch {
        console.error("[Termux Runtime] Widget Preview integration URL must be a valid URL");
        return;
      }
      const isDtd = key === "widgetPreviewDtdUrl";
      const validProtocol = isDtd
        ? ["ws:", "wss:"].includes(url.protocol)
        : ["http:", "https:"].includes(url.protocol);
      if (!validProtocol ||
          !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
          url.username || url.password || url.hash ||
          (!isDtd && (url.search || (url.pathname !== "/" && url.pathname !== "")))) {
        console.error("[Termux Runtime] Widget Preview DTD must be a loopback WebSocket URI; DevTools must be a loopback HTTP(S) origin");
        return;
      }
    }
    dstermSettings[key] = normalized;
    persistDstermSettings();
    return;
  }
  if (key === "token") {
    const token = typeof value === "string" ? value.trim() : "";
    if (!token) return;
    if (!hasDstermSecretStorage()) {
      console.error("[Termux Runtime] Cannot save DSTerm Token because Acode encrypted plugin Secret Storage is unavailable");
      return;
    }
    setDstermRuntimeOptions({ ...dstermSettings, token });
    console.info("[Termux Runtime] DSTerm token updated in encrypted plugin storage");
    restartActiveDartLspAfterSettingsChange();
    return;
  }
  if (key === "clearToken") {
    if (value === true) {
      if (!hasDstermSecretStorage()) {
        console.error("[Termux Runtime] Cannot clear DSTerm Token because Acode encrypted plugin Secret Storage is unavailable");
        return;
      }
      setDstermRuntimeOptions({ ...dstermSettings, token: "" });
      console.info("[Termux Runtime] DSTerm token cleared from encrypted plugin storage");
      restartActiveDartLspAfterSettingsChange();
    }
    return;
  }
  if (key === "dartTestFileMappings") {
    let parsed: unknown;
    try { parsed = JSON.parse(String(value)); }
    catch { console.error("[Termux Runtime] Invalid dart.testFileMappings JSON; existing mapping rules were kept"); return; }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      console.error("[Termux Runtime] dart.testFileMappings must be a JSON object"); return;
    }
    const valid: Record<string, string | string[]> = {};
    for (const [pattern, target] of Object.entries(parsed as Record<string, unknown>)) {
      if (!pattern.trim()) continue;      if (typeof target === "string" && target.trim()) valid[pattern] = target;
      else if (Array.isArray(target)) {
        const values = target.filter((item): item is string => typeof item === "string" && !!item.trim());
        if (values.length) valid[pattern] = values;
      }
    }
    dartTestFileMappings = valid;
    persistDstermSettings();
    return;
  }
  if (key === "terminalTheme") {
    dstermSettings.terminalTheme = value === "acode" ? "acode" : "termux";
  } else if (key === "terminalFontSize") {
    const parsed = typeof value === "number" ? value : Number.parseInt(String(value), 10);
    if (!Number.isFinite(parsed) || parsed < 8 || parsed > 32) return;
    dstermSettings.terminalFontSize = parsed;
  } else if (key === "terminalFontFamily") {
    dstermSettings.terminalFontFamily = typeof value === "string" ? value.trim().slice(0, 100) : "";
  } else if (key === "terminalCursorStyle") {
    if (value !== "block" && value !== "underline" && value !== "bar") return;
    dstermSettings.terminalCursorStyle = value;
  } else if (key === "terminalCursorBlink") {
    dstermSettings.terminalCursorBlink = value === true;
  } else if (key === "terminalScrollback") {
    const parsed = typeof value === "number" ? value : Number.parseInt(String(value), 10);
    if (!Number.isFinite(parsed) || parsed < 500 || parsed > 50000) return;
    dstermSettings.terminalScrollback = parsed;
  }
  if (key.startsWith("terminal")) {
    persistDstermSettings();
    return;
  }
  if (key === "flutterIconInline") {
    dstermSettings.flutterIconInline = value === true;
    persistDstermSettings();
    setFlutterIconsInlineEnabled(dstermSettings.flutterIconInline);
    return;
  }
  if (key === "verboseLsp") {
    dstermSettings.verboseLsp = value === true;
    persistDstermSettings();
    debugConsoleInstance?.setVerboseLspEnabled(dstermSettings.verboseLsp);
    return;
  }
  if (key !== "baseUrl" && key !== "allowUnauthenticated" && key !== "allowTokenLoggingRisk") return;
  if (key === "baseUrl" && typeof value === "string") dstermSettings.baseUrl = value;
  else if (key === "allowUnauthenticated") dstermSettings.allowUnauthenticated = value === true;
  else if (key === "allowTokenLoggingRisk") dstermSettings.allowTokenLoggingRisk = value === true;
  persistDstermSettings();
  applyDstermSettings();
  restartActiveDartLspAfterSettingsChange();
}
function createPluginSettings(settings: PluginSettingsApi) {
  pluginSettingsApi = settings;
  dstermSettings = readInitialDstermSettings(settings);
  setFlutterUiGuidesEnabled(dstermSettings.flutterUiGuidesEnabled);
  setFlutterUiGuidesCustomTracking(dstermSettings.flutterUiGuidesCustomTracking);
  const savedMappings = settings.value?.[plugin.id]?.dartTestFileMappings;
  if (savedMappings && typeof savedMappings === "object" && !Array.isArray(savedMappings)) {
    const valid: Record<string, string | string[]> = {};
    for (const [pattern, target] of Object.entries(savedMappings)) {
      if (typeof target === "string" && target.trim()) valid[pattern] = target;
      else if (Array.isArray(target)) {
        const values = target.filter((item): item is string => typeof item === "string" && !!item.trim());
        if (values.length) valid[pattern] = values;
      }
    }
    dartTestFileMappings = valid;
  }
  persistDstermSettings();
  return {
    list: [
      { key: "baseUrl", text: "DSTerm 地址", info: "仅允许本机 loopback，例如 http://127.0.0.1:8767。", prompt: "DSTerm loopback 地址", promptType: "url", value: dstermSettings.baseUrl, category: "DSTerm Runtime" },
      { key: "token", text: "设置 DSTerm Token", info: "输入新 Token 后使用 Acode 加密 Secret Storage 保存；已保存 Token 不会回显。", prompt: "DSTerm Token", promptType: "password", value: "", category: "DSTerm Runtime" },
      { key: "clearToken", text: "清除已保存的 DSTerm Token", info: "从 Acode 加密 Secret Storage 删除 Token。", checkbox: false, value: false, category: "DSTerm Runtime" },
      { key: "allowTokenLoggingRisk", text: "确认 DSTerm 服务端已脱敏请求 Header", info: "只有确认服务端不会记录 X-Dsterm-Loopback 的值后，才允许发送长期 Token。", checkbox: dstermSettings.allowTokenLoggingRisk, value: dstermSettings.allowTokenLoggingRisk, category: "安全" },
      { key: "allowUnauthenticated", text: "允许无 Token 的本机访问（不安全）", info: "仅在 DSTerm 未启用 Token 时使用；明确接受本机跨应用访问风险。", checkbox: dstermSettings.allowUnauthenticated, value: dstermSettings.allowUnauthenticated, category: "安全" },
      { key: "flutterIconInline", text: "Dart / Flutter 图标内联预览", info: "在 Icons.* 和 Symbols.* 引用后显示实际 Material 图标；使用项目 Flutter SDK 与 material_symbols_icons 字体。", checkbox: dstermSettings.flutterIconInline, value: dstermSettings.flutterIconInline, category: "Dart / Flutter" },
      { key: "flutterUiGuidesEnabled", text: "Flutter UI Guides", info: "启用 Flutter Widget 树辅助线；对应 Dart-Code 的 dart.previewFlutterUiGuides，默认关闭。修改后重启当前 Dart Analysis Server 生效。", checkbox: dstermSettings.flutterUiGuidesEnabled, value: dstermSettings.flutterUiGuidesEnabled, category: "Dart / Flutter" },
      { key: "flutterUiGuidesCustomTracking", text: "Flutter UI Guides · 实时位置跟踪", info: "编辑时立即跟踪 Widget 辅助线端点，减少等待下一次 Flutter Outline 的延迟；与 Dart-Code 的 previewFlutterUiGuidesCustomTracking 对应。修改后重启当前 Dart Analysis Server 生效。", checkbox: dstermSettings.flutterUiGuidesCustomTracking, value: dstermSettings.flutterUiGuidesCustomTracking, category: "Dart / Flutter" },
      { key: "widgetPreviewStartStrategy", text: "Widget Preview · 启动策略", info: "延迟启动仅在打开预览入口时启动；提前启动会在插件加载时尝试启动当前活动 Dart 文件所属 Flutter 项目的预览。", select: [["startLazily", "按需启动（推荐）"], ["startEagerly", "插件加载时提前启动"]] as const, value: dstermSettings.widgetPreviewStartStrategy, category: "Dart / Flutter" },
      { key: "widgetPreviewLocation", text: "Widget Preview · 显示位置", info: "Beside 使用 Acode 原生编辑器分屏显示预览；手机窄屏自动采用上下分屏。修改后下次打开预览时生效。", select: [["sidebar", "侧边栏"], ["beside", "编辑器旁（Beside）"]] as const, value: dstermSettings.widgetPreviewLocation, category: "Dart / Flutter" },
      { key: "widgetPreviewDtdUrl", text: "Widget Preview · DTD 地址", info: "可选。传递给 Flutter Widget Preview 的 --dtd-url；仅接受本机 ws:// 或 wss:// loopback URI（保留路径和 authCode）。留空时插件通过 DSTerm 启动 DTD，并由 Acode Dart LSP Client 执行 dart/connectToDtd；随后将 URI 传给 Flutter CLI。", prompt: "DTD WebSocket URI（留空自动启动）", promptType: "url", value: dstermSettings.widgetPreviewDtdUrl, category: "Dart / Flutter" },
      { key: "widgetPreviewDevToolsUrl", text: "Widget Preview · DevTools 地址", info: "可选。传递给 Flutter Widget Preview 的 --devtools-server-address；仅接受本机 HTTP(S) 地址。需要已有 DevTools Server。", prompt: "DevTools Server URL（留空禁用）", promptType: "url", value: dstermSettings.widgetPreviewDevToolsUrl, category: "Dart / Flutter" },
      { key: "dartTestFileMappings", text: "Dart 测试文件映射规则", info: "JSON 对象：实现文件模式映射到一个或多个测试模式。支持 ${dir}、${name} 和前缀 **/；自定义规则会完全替换默认规则，使用 {} 可禁用映射。修改后立即生效。", prompt: "dart.testFileMappings JSON", promptType: "text", value: JSON.stringify(dartTestFileMappings), category: "Dart / Flutter" },
      { key: "terminalTheme", text: "终端配色", info: "优先读取 Termux 的 ~/.termux/colors.properties，匹配其中的背景、前景和 16 色 ANSI 色板；文件不存在时使用兼容的黑底配色。Acode 默认沿用 Acode 终端主题。", select: [["termux", "Termux 配色（读取 colors.properties）"], ["acode", "Acode 默认"]] as const, value: dstermSettings.terminalTheme, category: "Termux 终端" },
      { key: "terminalFontSize", text: "终端字体大小", info: "范围 8–32 px；仅影响新打开的 Termux 终端。", prompt: "终端字体大小（8–32）", promptType: "number", value: dstermSettings.terminalFontSize, category: "Termux 终端" },
      { key: "terminalFontFamily", text: "终端字体", info: "填写设备上可用的字体名称；留空使用 Acode 默认字体。", prompt: "字体名称（留空使用默认）", value: dstermSettings.terminalFontFamily, category: "Termux 终端" },
      { key: "terminalCursorStyle", text: "光标样式", select: [["block", "方块"], ["underline", "下划线"], ["bar", "竖线"]] as const, value: dstermSettings.terminalCursorStyle, category: "Termux 终端" },
      { key: "terminalCursorBlink", text: "光标闪烁", checkbox: dstermSettings.terminalCursorBlink, value: dstermSettings.terminalCursorBlink, category: "Termux 终端" },
      { key: "terminalScrollback", text: "终端回滚行数", info: "范围 500–50000；控制终端保留的历史输出行数。", prompt: "回滚行数（500–50000）", promptType: "number", value: dstermSettings.terminalScrollback, category: "Termux 终端" },
      { key: "verboseLsp", text: "LSP 详细日志", info: "仅在排查 LSP 协议问题时启用；会增加日志量。", checkbox: dstermSettings.verboseLsp, value: dstermSettings.verboseLsp, category: "诊断" },
    ],
    cb: handlePluginSettingChange,
  };
}

class AcodePlugin {
  baseUrl = "";
  stopProjectInspector: (() => void) | null = null;
  stopDartFormatter: (() => void) | null = null;
  stopFlutterIcons: (() => void) | null = null;
  stopCodeActionsCommand: (() => void) | null = null;
  stopDartNavigationCommands: (() => void) | null = null;
  stopDartTestNavigationCommands: (() => void) | null = null;
  stopFlutterCommands: (() => void) | null = null;
  debugConsole: ReturnType<typeof createDebugConsole> | null = null;
  sidebarApps: SidebarAppsApi | null = null;
  widgetPreview: FlutterWidgetPreview | null = null;

  async init(_page: Acode.WCPage, _cacheFile: Acode.FileSystem, _cacheFileUrl: string): Promise<void> {
    // Acode's unmountPlugin() invokes the callback but does not await a returned
    // Promise. Carry teardown across plugin script reloads on globalThis so a
    // replacement instance cannot reconnect the persistent Analysis Server
    // before the previous DTD and LSP sessions have actually stopped.
    const previousCleanup = (globalThis as any)[PLUGIN_CLEANUP_PROMISE_KEY] as Promise<void> | undefined;
    if (previousCleanup && typeof (previousCleanup as any).then === "function") {
      await previousCleanup.catch(error => {
        console.warn("[Termux Runtime] Previous plugin cleanup failed before reinitialization", error);
      });
      if ((globalThis as any)[PLUGIN_CLEANUP_PROMISE_KEY] === previousCleanup) {
        delete (globalThis as any)[PLUGIN_CLEANUP_PROMISE_KEY];
      }
    }
    const lsp = acode.require("lsp");
    const toast = acode.require("toast") as (message: string, duration?: number) => void;
    const alert = acode.require("alert") as (title: string, message: string, onhide?: () => void) => void;
    const select = acode.require("select") as (title: string, items: Array<{ value: string; text: string }>) => Promise<string | undefined>;
    const logs = createDebugConsole(plugin.version);
    this.debugConsole = logs;
    debugConsoleInstance = logs;
    logs.setVerboseLspEnabled(dstermSettings.verboseLsp);
    logs.start();
    logs.info("plugin", "initializing", { version: plugin.version });

    // Register the existing Termux entry independently: a Widget Preview
    // integration failure must never hide or roll back the working terminal app.
    try {
      this.sidebarApps = acode.require("sidebarApps") as SidebarAppsApi;
      if (!this.sidebarApps || typeof this.sidebarApps.add !== "function" ||
          typeof this.sidebarApps.remove !== "function") {
        throw new Error('Acode "sidebarApps" API is unavailable or incomplete.');
      }
      this.sidebarApps.add("terminal", SIDEBAR_APP_ID, "Termux",
        (container) => logs.attach(container), false,
        (container) => logs.attach(container));
      logs.info("ui", "registered Termux sidebar app", { id: SIDEBAR_APP_ID });
    } catch (error) {
      logs.error("ui", "could not register Termux sidebar app", error);
    }

    if (this.sidebarApps) {
      logs.setTerminalLauncher(() => {
        const activeFile = (globalThis as any).editorManager?.activeFile;
        const uri = [activeFile?.uri, activeFile?.file?.uri, activeFile?.fileUri]
          .find((value): value is string => typeof value === "string" && value.length > 0);
        const path = uri ? getTermuxPathForUri(uri) : null;
        const cwd = path ? path.slice(0, Math.max(1, path.lastIndexOf("/"))) : undefined;
        const terminalSettings: DstermTerminalSettings = {
          theme: dstermSettings.terminalTheme,
          fontSize: dstermSettings.terminalFontSize,
          fontFamily: dstermSettings.terminalFontFamily,
          cursorStyle: dstermSettings.terminalCursorStyle,
          cursorBlink: dstermSettings.terminalCursorBlink,
          scrollback: dstermSettings.terminalScrollback,
        };
        void openDstermTerminal(logs, cwd, terminalSettings, undefined, () => {
          // Acode's docked/tablet sidebar requires hide(true); hide() alone
          // intentionally does nothing in that mode.
          const sidebar = document.getElementById("sidebar") as (HTMLElement & {
            hide?: (hideIfTab?: boolean) => void;
            show?: () => void;
          }) | null;
          if (typeof sidebar?.hide === "function") {
            sidebar.hide(true);
            return () => sidebar.show?.();
          }
          logs.warn("ui", "Acode sidebar hide method is unavailable");
        }).catch(error => {
          logs.error("terminal", "could not open Termux terminal", error);
          toast("无法打开 Termux 终端：" + (error instanceof Error ? error.message : String(error)), 7000);
        });
      });

    } else {
      logs.error("ui", "Acode sidebarApps is unavailable; the Termux and Widget Preview sidebar entries cannot be displayed.");
    }

    // Widget Preview's command and native Beside pane do not depend on the
    // optional sidebarApps integration.
    try {
      this.widgetPreview = registerFlutterWidgetPreview(this.sidebarApps, logs, () => ({
        dtdUrl: dstermSettings.widgetPreviewDtdUrl,
        devToolsServerUri: dstermSettings.widgetPreviewDevToolsUrl,
        startStrategy: dstermSettings.widgetPreviewStartStrategy,
        location: dstermSettings.widgetPreviewLocation,
        connectToDtd: (uri: string, filePath: string) => connectTermuxDartLspToDtd(lsp, uri, filePath),
        monitorDtdConnection: (uri: string, filePath: string) => monitorTermuxDartLspDtd(lsp, uri, error => logs.warn("widget-preview", "Dart Analysis Server DTD reconnection failed; will retry", error), filePath),
      }));
      logs.info("ui", "registered Flutter Widget Preview integration", { command: "flutter.showWidgetPreview" });
    } catch (error) {
      this.widgetPreview = null;
      logs.error("ui", "could not initialize Flutter Widget Preview", error);
    }

    setRuntimeUi({ toast, alert, select });
    applyDstermSettings();
    registerTermuxDartServer(lsp);
    this.stopDartNavigationCommands = registerDartNavigationCommands(lsp);
    this.stopDartTestNavigationCommands = registerDartTestNavigationCommands(lsp, () => dartTestFileMappings);
    this.stopFlutterCommands = registerFlutterCommands(logs, () => ({
      theme: dstermSettings.terminalTheme,
      fontSize: dstermSettings.terminalFontSize,
      fontFamily: dstermSettings.terminalFontFamily,
      cursorStyle: dstermSettings.terminalCursorStyle,
      cursorBlink: dstermSettings.terminalCursorBlink,
      scrollback: dstermSettings.terminalScrollback,
    }));
    this.stopCodeActionsCommand = registerCodeActionsCommand();
    // Acode may restore the previous editor after plugin initialization.
    // restartLsp() is a no-op while the active file is still loading, so wait
    // until the restored Dart document and its EditorView are ready.
    this.stopProjectInspector = startProjectInspector(logs);
    this.stopDartFormatter = registerDartFormatter(plugin.id, lsp, logs);
    this.stopFlutterIcons = startFlutterIcons(logs);
    setFlutterIconsInlineEnabled(dstermSettings.flutterIconInline);
    void restartTermuxDartLspWhenReady(lsp).then((restarted) => {
      if (restarted) {
        logs.info("lsp", "reconfigured the restored Dart editor after it became ready");
      } else {
        logs.info("lsp", "startup LSP recovery was cancelled because the plugin was unloaded");
      }
    }).catch((error) => {
      logs.error("lsp", "could not reconfigure the restored Dart editor", error);
    });
    toast(`Termux Runtime v${plugin.version} 已加载。请从侧边栏打开 Termux 面板。`, 5000);
    logs.info("plugin", "Dart / Flutter LSP server registered");
  }

  async destroy(): Promise<void> {
    await this.widgetPreview?.dispose();
    this.widgetPreview = null;
    this.stopProjectInspector?.();
    this.stopProjectInspector = null;
    this.stopDartFormatter?.();
    this.stopDartFormatter = null;
    this.stopFlutterIcons?.();
    this.stopFlutterIcons = null;
    this.stopDartNavigationCommands?.();
    this.stopDartNavigationCommands = null;
    this.stopDartTestNavigationCommands?.();
    this.stopDartTestNavigationCommands = null;
    this.stopFlutterCommands?.();
    this.stopFlutterCommands = null;
    this.stopCodeActionsCommand?.();
    this.stopCodeActionsCommand = null;
    await stopAllDstermTerminals();
    const lsp = acode.require("lsp");
    await unregisterTermuxDartServer(lsp);
    setDstermRuntimeOptions(null);
    try { this.sidebarApps?.remove(SIDEBAR_APP_ID); }
    catch (error) { this.debugConsole?.warn("ui", "could not remove Termux sidebar app", error); }
    this.sidebarApps = null;
    this.debugConsole?.info("plugin", "plugin unmounted");
    this.debugConsole?.destroy();
    this.debugConsole = null;
    debugConsoleInstance = null;
  }
}

if (window.acode) {
  const acodePlugin = new AcodePlugin();
  const settingsApi = acode.require("settings") as unknown as PluginSettingsApi;
  const pluginSettings = createPluginSettings(settingsApi);
  acode.setPluginInit(plugin.id, async (baseUrl, $page, { cacheFileUrl, cacheFile, ctx }) => {
    // Load the encrypted token before the sidebar constructs its settings UI.
    await initializeDstermSecretStorage(ctx);
    applyDstermSettings();
    acodePlugin.baseUrl = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
    await acodePlugin.init($page, cacheFile, cacheFileUrl);
  }, pluginSettings);
  acode.setPluginUnmount(plugin.id, () => {
    const cleanup = acodePlugin.destroy();
    (globalThis as any)[PLUGIN_CLEANUP_PROMISE_KEY] = cleanup;
    void cleanup.catch(error => {
      console.error("[Termux Runtime] Plugin teardown failed", error);
    });
  });
}