import plugin from "../plugin.json";
import { registerTermuxDartServer, unregisterTermuxDartServer } from "./termuxRuntime";

class AcodePlugin {
  baseUrl = "";

  async init(
    _page: Acode.WCPage,
    _cacheFile: Acode.FileSystem,
    _cacheFileUrl: string,
  ): Promise<void> {
    const lsp = acode.require("lsp") as Parameters<typeof registerTermuxDartServer>[0];
    registerTermuxDartServer(lsp);
    console.info("[Termux Runtime] Dart / Flutter LSP registered.");
  }

  async destroy(): Promise<void> {
    const lsp = acode.require("lsp") as Parameters<typeof unregisterTermuxDartServer>[0];
    unregisterTermuxDartServer(lsp);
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
