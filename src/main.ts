import plugin from "../plugin.json";
import {
  registerTermuxDartServer,
  setRuntimeUi,
  unregisterTermuxDartServer,
} from "./termuxRuntime";

class AcodePlugin {
  baseUrl = "";

  async init(
    _page: Acode.WCPage,
    _cacheFile: Acode.FileSystem,
    _cacheFileUrl: string,
  ): Promise<void> {
    const lsp = acode.require("lsp");
    const toast = acode.require("toast") as (message: string, duration?: number) => void;
    const alert = acode.require("alert") as (
      title: string,
      message: string,
      onhide?: () => void,
    ) => void;

    setRuntimeUi({ toast, alert });
    registerTermuxDartServer(lsp);
    toast(`Termux Runtime v${plugin.version} 已加载。打开 Dart 文件后重启 LSP，即可查看运行诊断。`, 5000);
    console.info("[Termux Runtime] Dart / Flutter LSP registered.");
  }

  async destroy(): Promise<void> {
    const lsp = acode.require("lsp");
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
