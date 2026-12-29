import plugin from "../plugin.json";
import { createDebugConsole } from "./debugConsole";
import { migrateLegacyInlayHintsSetting } from "./lspSettingsMigration";
import { startEditorDiagnostics } from "./editorDiagnostics";
import { startInlayHintsDiagnostics } from "./inlayDiagnostics";
import { startTransportDiagnostics } from "./transportDiagnostics";
import { startProjectInspector } from "./projectInspector";
import { registerTermuxDartServer, restartTermuxDartLsp, restartTermuxDartLspWhenReady, setRuntimeUi, unregisterTermuxDartServer } from "./termuxRuntime";
import { initializeDstermSecretStorage, setDstermRuntimeOptions } from "./dstermClient";

type SidebarAppsApi = {
  add(icon: string, id: string, title: string, initFunction: (container: HTMLElement) => void, prepend: boolean, onSelected: (container: HTMLElement) => void): void;
  remove(id: string): void;
};

const SIDEBAR_APP_ID = "termux-runtime";

class AcodePlugin {
  baseUrl = "";
  stopEditorDiagnostics: (() => void) | null = null;
  stopInlayDiagnostics: (() => void) | null = null;
  stopTransportDiagnostics: (() => void) | null = null;
  stopProjectInspector: (() => void) | null = null;
  debugConsole: ReturnType<typeof createDebugConsole> | null = null;
  sidebarApps: SidebarAppsApi | null = null;

  async init(_page: Acode.WCPage, _cacheFile: Acode.FileSystem, _cacheFileUrl: string): Promise<void> {
    const lsp = acode.require("lsp");
    const toast = acode.require("toast") as (message: string, duration?: number) => void;
    const alert = acode.require("alert") as (title: string, message: string, onhide?: () => void) => void;
    const logs = createDebugConsole(plugin.version, () => restartTermuxDartLsp(lsp));
    this.debugConsole = logs;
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
    registerTermuxDartServer(lsp);
    this.stopEditorDiagnostics = startEditorDiagnostics(logs);
    this.stopInlayDiagnostics = startInlayHintsDiagnostics(lsp, logs);
    // Acode may restore the previous editor after plugin initialization.
    // restartLsp() is a no-op while the active file is still loading, so wait
    // until the restored Dart document and its EditorView are ready.
    this.stopTransportDiagnostics = startTransportDiagnostics(lsp, logs);
    this.stopProjectInspector = startProjectInspector(logs);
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
    const lsp = acode.require("lsp");
    await unregisterTermuxDartServer(lsp);
    setDstermRuntimeOptions(null);
    try { this.sidebarApps?.remove(SIDEBAR_APP_ID); }
    catch (error) { this.debugConsole?.warn("ui", "could not remove Termux sidebar app", error); }
    this.sidebarApps = null;
    this.debugConsole?.info("plugin", "plugin unmounted");
    this.debugConsole?.destroy();
    this.debugConsole = null;
  }
}

if (window.acode) {
  const acodePlugin = new AcodePlugin();
  acode.setPluginInit(plugin.id, async (baseUrl, $page, { cacheFileUrl, cacheFile, ctx }) => {
    // Load the encrypted token before the sidebar constructs its settings UI.
    await initializeDstermSecretStorage(ctx);
    acodePlugin.baseUrl = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
    await acodePlugin.init($page, cacheFile, cacheFileUrl);
  });
  acode.setPluginUnmount(plugin.id, () => { void acodePlugin.destroy(); });
}
