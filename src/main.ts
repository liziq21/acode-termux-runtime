import plugin from "../plugin.json";
import { createDebugConsole } from "./debugConsole";
import { migrateLegacyInlayHintsSetting } from "./lspSettingsMigration";
import { startEditorDiagnostics } from "./editorDiagnostics";
import { startInlayHintsDiagnostics } from "./inlayDiagnostics";
import { startTransportDiagnostics } from "./transportDiagnostics";
import { startProjectInspector } from "./projectInspector";
import { startFormatOnSave, setFormatOnSaveEnabled } from "./formatOnSave";
import { startFlutterIcons, setFlutterIconsInlineEnabled } from "./flutterIcons";
import { isActiveDartEditorDocument, registerTermuxDartServer, restartTermuxDartLsp, restartTermuxDartLspWhenReady, setRuntimeUi, unregisterTermuxDartServer } from "./termuxRuntime";
import { getDstermStoredToken, hasDstermSecretStorage, initializeDstermSecretStorage, setDstermRuntimeOptions } from "./dstermClient";

type SidebarAppsApi = {
  add(icon: string, id: string, title: string, initFunction: (container: HTMLElement) => void, prepend: boolean, onSelected: (container: HTMLElement) => void): void;
  remove(id: string): void;
};

const SIDEBAR_APP_ID = "termux-runtime";
const DEFAULT_DSTERM_URL = "http://127.0.0.1:8767";
type PluginSettingsApi = { value?: Record<string, any>; update(values: any, showToast: boolean, save: boolean): Promise<void> };
type DstermPluginSettings = { baseUrl: string; allowUnauthenticated: boolean; allowTokenLoggingRisk: boolean; verboseLsp: boolean; formatOnSave: boolean; flutterIconInline: boolean };
let pluginSettingsApi: PluginSettingsApi | null = null;
let dstermSettings: DstermPluginSettings = { baseUrl: DEFAULT_DSTERM_URL, allowUnauthenticated: false, allowTokenLoggingRisk: false, verboseLsp: false, formatOnSave: true, flutterIconInline: false };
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
    formatOnSave: saved.formatOnSave !== false,
    flutterIconInline: saved.flutterIconInline === true,
  };
}
function persistDstermSettings(): void {
  if (!pluginSettingsApi) return;
  try {
    void pluginSettingsApi.update({ [plugin.id]: { ...dstermSettings } }, false, true).then(() => {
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
  setFormatOnSaveEnabled(dstermSettings.formatOnSave);
  setFlutterIconsInlineEnabled(dstermSettings.flutterIconInline);
}
function restartActiveDartLspAfterSettingsChange(): void {
  if (!isActiveDartEditorDocument()) {
    console.info("[Termux Runtime] DSTerm settings saved; they will apply to the next Dart LSP connection");
    return;
  }
  void restartTermuxDartLsp(acode.require("lsp")).catch(error => {
    console.error("[Termux Runtime] Could not apply changed plugin settings to the active Dart LSP", error);
  });
}
function handlePluginSettingChange(key: string, value: unknown): void {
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
  if (key === "formatOnSave") {
    dstermSettings.formatOnSave = value !== false;
    persistDstermSettings();
    setFormatOnSaveEnabled(dstermSettings.formatOnSave);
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
  persistDstermSettings();
  return {
    list: [
      { key: "baseUrl", text: "DSTerm 地址", info: "仅允许本机 loopback，例如 http://127.0.0.1:8767。", prompt: "DSTerm loopback 地址", promptType: "url", value: dstermSettings.baseUrl, category: "DSTerm Runtime" },
      { key: "token", text: "设置 DSTerm Token", info: "输入新 Token 后使用 Acode 加密 Secret Storage 保存；已保存 Token 不会回显。", prompt: "DSTerm Token", promptType: "password", value: "", category: "DSTerm Runtime" },
      { key: "clearToken", text: "清除已保存的 DSTerm Token", info: "从 Acode 加密 Secret Storage 删除 Token。", checkbox: false, value: false, category: "DSTerm Runtime" },
      { key: "allowTokenLoggingRisk", text: "确认 DSTerm 服务端已脱敏请求 Header", info: "只有确认服务端不会记录 X-Dsterm-Loopback 的值后，才允许发送长期 Token。", checkbox: dstermSettings.allowTokenLoggingRisk, value: dstermSettings.allowTokenLoggingRisk, category: "安全" },
      { key: "allowUnauthenticated", text: "允许无 Token 的本机访问（不安全）", info: "仅在 DSTerm 未启用 Token 时使用；明确接受本机跨应用访问风险。", checkbox: dstermSettings.allowUnauthenticated, value: dstermSettings.allowUnauthenticated, category: "安全" },
      { key: "formatOnSave", text: "Dart 保存时自动格式化", info: "保存 Dart 文件前调用当前 DSTerm Dart Analysis Server 的 LSP 格式化能力；格式化失败不会阻止正常保存。", checkbox: dstermSettings.formatOnSave, value: dstermSettings.formatOnSave, category: "Dart / Flutter" },
      { key: "flutterIconInline", text: "Dart / Flutter 图标内联预览", info: "在 Icons.* 和 Symbols.* 引用后显示实际 Material 图标；使用项目 Flutter SDK 与 material_symbols_icons 字体。", checkbox: dstermSettings.flutterIconInline, value: dstermSettings.flutterIconInline, category: "Dart / Flutter" },
      { key: "verboseLsp", text: "LSP 详细日志", info: "仅在排查 LSP 协议问题时启用；会增加日志量。", checkbox: dstermSettings.verboseLsp, value: dstermSettings.verboseLsp, category: "诊断" },
    ],
    cb: handlePluginSettingChange,
  };
}

class AcodePlugin {
  baseUrl = "";
  stopEditorDiagnostics: (() => void) | null = null;
  stopInlayDiagnostics: (() => void) | null = null;
  stopTransportDiagnostics: (() => void) | null = null;
  stopProjectInspector: (() => void) | null = null;
  stopFormatOnSave: (() => void) | null = null;
  stopFlutterIcons: (() => void) | null = null;
  debugConsole: ReturnType<typeof createDebugConsole> | null = null;
  sidebarApps: SidebarAppsApi | null = null;

  async init(_page: Acode.WCPage, _cacheFile: Acode.FileSystem, _cacheFileUrl: string): Promise<void> {
    const lsp = acode.require("lsp");
    const toast = acode.require("toast") as (message: string, duration?: number) => void;
    const alert = acode.require("alert") as (title: string, message: string, onhide?: () => void) => void;
    const logs = createDebugConsole(plugin.version);
    this.debugConsole = logs;
    debugConsoleInstance = logs;
    logs.setVerboseLspEnabled(dstermSettings.verboseLsp);
    logs.start();
    logs.info("plugin", "initializing", { version: plugin.version });

    try {
      this.sidebarApps = acode.require("sidebarApps") as SidebarAppsApi;
      this.sidebarApps.add("icon terminal", SIDEBAR_APP_ID, "Termux",
        (container) => logs.attach(container), false,
        (container) => logs.attach(container));
      logs.info("ui", "registered Termux sidebar app");
    } catch (error) {
      logs.error("ui", "could not register Termux sidebar app", error);
    }

    setRuntimeUi({ toast, alert });
    try {
      const settings = acode.require("settings");
      const migrationMessage = await migrateLegacyInlayHintsSetting(settings);
      logs.info("settings", migrationMessage);
    } catch (error) {
      logs.error("settings", "could not migrate the saved Inlay Hints setting; manifest default remains enabled", error);
    }
    applyDstermSettings();
    registerTermuxDartServer(lsp);
    this.stopEditorDiagnostics = startEditorDiagnostics(logs);
    this.stopInlayDiagnostics = startInlayHintsDiagnostics(lsp, logs);
    // Acode may restore the previous editor after plugin initialization.
    // restartLsp() is a no-op while the active file is still loading, so wait
    // until the restored Dart document and its EditorView are ready.
    this.stopTransportDiagnostics = startTransportDiagnostics(lsp, logs);
    this.stopProjectInspector = startProjectInspector(logs);
    this.stopFormatOnSave = startFormatOnSave(lsp, logs);
    this.stopFlutterIcons = startFlutterIcons(logs);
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
    this.stopEditorDiagnostics?.();
    this.stopEditorDiagnostics = null;
    this.stopInlayDiagnostics?.();
    this.stopInlayDiagnostics = null;
    this.stopTransportDiagnostics?.();
    this.stopTransportDiagnostics = null;
    this.stopProjectInspector?.();
    this.stopProjectInspector = null;
    this.stopFormatOnSave?.();
    this.stopFormatOnSave = null;
    this.stopFlutterIcons?.();
    this.stopFlutterIcons = null;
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
  acode.setPluginUnmount(plugin.id, () => { void acodePlugin.destroy(); });
}
