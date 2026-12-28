import plugin from "../plugin.json";
import { createDebugConsole } from "./debugConsole";
import { startInlayHintsDiagnostics } from "./inlayDiagnostics";
import { registerTermuxDartServer, setRuntimeUi, unregisterTermuxDartServer } from "./termuxRuntime";

class AcodePlugin {
  baseUrl = "";
  stopInlayDiagnostics: (() => void) | null = null;
  debugConsole: ReturnType<typeof createDebugConsole> | null = null;

  async init(_page: Acode.WCPage, _cacheFile: Acode.FileSystem, _cacheFileUrl: string): Promise<void> {
    const lsp = acode.require("lsp");
    const toast = acode.require("toast") as (message: string, duration?: number) => void;
    const alert = acode.require("alert") as (title: string, message: string, onhide?: () => void) => void;
    this.debugConsole = createDebugConsole(plugin.version);
    this.debugConsole.start();
    this.debugConsole.info("plugin", "initializing", { version: plugin.version });
    setRuntimeUi({ toast, alert });
    registerTermuxDartServer(lsp);
    this.stopInlayDiagnostics = startInlayHintsDiagnostics(lsp, this.debugConsole);
    toast(`Termux Runtime v${plugin.version} 已加载。点击右下角 TR Logs 查看调试日志。`, 5000);
    this.debugConsole.info("plugin", "Dart / Flutter LSP server registered");
  }

  async destroy(): Promise<void> {
    this.stopInlayDiagnostics?.();
    this.stopInlayDiagnostics = null;
    const lsp = acode.require("lsp");
    unregisterTermuxDartServer(lsp);
    this.debugConsole?.info("plugin", "plugin unmounted");
    this.debugConsole?.destroy();
    this.debugConsole = null;
  }
}

if (window.acode) {
  const acodePlugin = new AcodePlugin();
  acode.setPluginInit(plugin.id, async (baseUrl, $page, { cacheFileUrl, cacheFile }) => {
    acodePlugin.baseUrl = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
    await acodePlugin.init($page, cacheFile, cacheFileUrl);
  });
  acode.setPluginUnmount(plugin.id, () => { void acodePlugin.destroy(); });
}
