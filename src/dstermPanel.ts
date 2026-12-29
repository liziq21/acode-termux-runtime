import {
  DstermClient,
  getDstermRuntimeOptions,
  setDstermRuntimeOptions,
  type SilentExecResult,
} from "./dstermClient";
import { parseTermuxSdkProbe, setTermuxSdkDiscovery } from "./sdkDiscovery";

export type DstermPanelLogger = {
  info(scope: string, message: string, ...args: unknown[]): void;
  warn(scope: string, message: string, ...args: unknown[]): void;
  error(scope: string, message: string, ...args: unknown[]): void;
};

export function createDstermPanel(
  logs: DstermPanelLogger,
  onRuntimeSettingsChanged?: () => Promise<void> | void,
): { element: HTMLDivElement; destroy(): void } {
  const section = document.createElement("div");
  section.style.cssText = "display:flex;flex:none;flex-direction:column;gap:5px;padding:7px;border:1px solid var(--border-color, #8885);border-radius:6px;min-width:0;box-sizing:border-box;";

  const heading = document.createElement("strong");
  heading.textContent = "DSTerm Runtime";
  heading.style.cssText = "font-size:13px;line-height:1.3;";

  const settings = document.createElement("details");
  settings.style.cssText = "font-size:11px;min-width:0;";
  const settingsSummary = document.createElement("summary");
  settingsSummary.textContent = "连接与安全设置";
  settingsSummary.style.cssText = "cursor:pointer;opacity:.8;padding:3px 0;";
  const settingsBody = document.createElement("div");
  settingsBody.style.cssText = "display:none;position:static;flex-direction:column;gap:6px;padding:8px;min-width:0;max-height:min(45vh,280px);overflow-y:auto;overscroll-behavior:contain;background:var(--popup-background, var(--background-color, inherit));color:var(--text-color, inherit);border:1px solid var(--border-color, #8888);border-radius:6px;box-sizing:border-box;";

  const endpoint = document.createElement("input");
  endpoint.type = "url";
  const savedOptions = getDstermRuntimeOptions();
  endpoint.value = savedOptions?.baseUrl ?? "http://127.0.0.1:8767";
  endpoint.placeholder = "http://127.0.0.1:8767";
  endpoint.className = "input";
  endpoint.setAttribute("aria-label", "DSTerm loopback 地址");
  endpoint.style.width = "100%";

  const token = document.createElement("input");
  token.type = "password";
  token.autocomplete = "off";
  token.value = savedOptions?.token ?? "";
  token.placeholder = "DSTerm Token（由 Acode 加密保存）";
  token.className = "input";
  token.setAttribute("aria-label", "DSTerm Token");
  token.style.width = "100%";

  const tokenSafeLabel = document.createElement("label");
  tokenSafeLabel.style.cssText = "display:flex;gap:6px;align-items:center;font-size:11px;opacity:.85;";
  const tokenSafe = document.createElement("input");
  tokenSafe.type = "checkbox";
  tokenSafe.checked = savedOptions?.allowTokenLoggingRisk ?? false;
  tokenSafe.style.cssText = "width:14px;height:14px;min-width:14px;min-height:14px;flex:none;margin:0;accent-color:var(--primary-color, currentColor);";
  const tokenSafeText = document.createElement("span");
  tokenSafeText.textContent = "已确认 DSTerm 服务端日志不会记录 X-Dsterm-Loopback 的值";
  tokenSafeLabel.append(tokenSafe, tokenSafeText);

  const warning = document.createElement("div");
  warning.textContent = "安全提醒：仅向已关闭 Header / Query 日志记录的 DSTerm 版本发送长期 Token；不要把 Token 放入 WebSocket URL。";
  warning.style.cssText = "font-size:11px;color:var(--warning-color, #b7791f);white-space:normal;";

  const unsafeLabel = document.createElement("label");
  unsafeLabel.style.cssText = "display:flex;gap:6px;align-items:center;font-size:11px;opacity:.85;";
  const unsafe = document.createElement("input");
  unsafe.type = "checkbox";
  unsafe.checked = savedOptions?.allowUnauthenticated ?? false;
  unsafe.style.cssText = "width:14px;height:14px;min-width:14px;min-height:14px;flex:none;margin:0;accent-color:var(--primary-color, currentColor);";
  const unsafeText = document.createElement("span");
  unsafeText.textContent = "我明确接受无 Token 的本机跨应用访问风险（不安全）";
  unsafeLabel.append(unsafe, unsafeText);

  const status = document.createElement("div");
  status.textContent = "尚未连接。仅允许 loopback 地址。";
  status.style.cssText = "font-size:10px;line-height:1.35;white-space:pre-wrap;overflow-wrap:anywhere;opacity:.8;";

  const output = document.createElement("pre");
  output.className = "scroll";
  output.style.cssText = "display:block;max-height:68px;min-height:0;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;font:10px/1.35 monospace;margin:0;padding:5px;border-radius:4px;";

  const useDstermLabel = document.createElement("label");
  useDstermLabel.style.cssText = "display:flex;gap:6px;align-items:center;font-size:11px;";
  const useDsterm = document.createElement("input");
  useDsterm.type = "checkbox";
  useDsterm.checked = savedOptions?.enabled ?? false;
  useDsterm.style.cssText = "width:14px;height:14px;min-width:14px;min-height:14px;flex:none;margin:0;accent-color:var(--primary-color, currentColor);";
  const useDstermText = document.createElement("span");
  useDstermText.textContent = "实验性：使用 DSTerm 承载 Dart LSP（关闭时继续使用 wslsp）";
  useDstermLabel.append(useDsterm, useDstermText);

  settingsBody.append(useDstermLabel, endpoint, token, tokenSafeLabel, warning, unsafeLabel);
  settings.append(settingsSummary, settingsBody);
  settings.addEventListener("toggle", () => {
    // Keep settings in normal document flow; never cover project or log panels.
    settingsBody.style.display = settings.open ? "flex" : "none";
  });

  const actions = document.createElement("div");
  actions.style.cssText = "display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:5px;min-width:0;";
  const makeButton = (label: string, onClick: () => void) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "btn";
    button.textContent = label;
    button.style.cssText = "min-width:0;white-space:normal;line-height:1.25;padding:6px 4px;font-size:11px;background:var(--popup-background, var(--background-color, #252525)) !important;color:var(--text-color, inherit) !important;border:1px solid var(--border-color, #8888);box-shadow:none;";
    button.addEventListener("click", onClick);
    actions.append(button);
    return button;
  };

  let disposed = false;
  let busy = false;
  let restartTimer: ReturnType<typeof setTimeout> | null = null;
  const setBusy = (value: boolean) => {
    busy = value;
    for (const button of Array.from(actions.querySelectorAll("button"))) button.disabled = value;
  };
  const syncRuntimeOptions = () => setDstermRuntimeOptions({
    enabled: useDsterm.checked,
    baseUrl: endpoint.value,
    token: token.value,
    allowUnauthenticated: unsafe.checked,
    allowTokenLoggingRisk: tokenSafe.checked,
  });
  const applyRuntimeSettings = (reason: string) => {
    if (restartTimer) clearTimeout(restartTimer);
    restartTimer = setTimeout(() => {
      restartTimer = null;
      if (!onRuntimeSettingsChanged) {
        status.textContent = reason + "；将在下次创建 Dart LSP 连接时生效。";
        return;
      }
      status.textContent = reason + " 正在清理旧 Dart LSP 并重新连接…";
      Promise.resolve()
        .then(() => onRuntimeSettingsChanged())
        .then(() => {
          if (!disposed) status.textContent = reason + " 当前 Dart LSP 已重新配置。";
        })
        .catch(error => {
          const message = error instanceof Error ? error.message : String(error);
          if (!disposed) status.textContent = "Dart LSP 重新配置失败：" + message;
          logs.error("lsp-migration", "could not restart Dart LSP after runtime settings changed", error);
        });
    }, 250);
  };
  for (const input of [endpoint, token]) {
    input.addEventListener("input", syncRuntimeOptions);
    input.addEventListener("change", () => {
      syncRuntimeOptions();
      applyRuntimeSettings("DSTerm 连接参数已更新。");
    });
  }
  for (const input of [unsafe, tokenSafe]) input.addEventListener("change", () => {
    syncRuntimeOptions();
    applyRuntimeSettings("DSTerm 安全设置已更新。");
  });
  useDsterm.addEventListener("change", () => {
    syncRuntimeOptions();
    const enabled = useDsterm.checked;
    applyRuntimeSettings(enabled
      ? "已强制选择 DSTerm；新连接不会回退到 wslsp。"
      : "已选择 wslsp。");
    logs.info("lsp-migration", "DSTerm route preference changed", {
      enabled,
      appliesTo: "current and future Dart LSP connections",
      restartRequired: true,
    });
  });
  syncRuntimeOptions();

  const getClient = () => {
    syncRuntimeOptions();
    const options = getDstermRuntimeOptions();
    if (!options) throw new Error("DSTerm 连接设置不可用。");
    const { enabled: _enabled, ...clientOptions } = options;
    return new DstermClient(clientOptions);
  };
  const run = async (label: string, action: (client: DstermClient) => Promise<void>) => {
    if (busy || disposed) return;
    setBusy(true);
    status.textContent = `${label}中…`;
    output.textContent = "";
    try {
      const client = getClient();
      await action(client);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      status.textContent = `失败：${message}`;
      logs.error("dsterm", label + " failed", message);
    } finally {
      if (!disposed) setBusy(false);
    }
  };

  makeButton("检查连接", () => void run("健康检查", async client => {
    const value = await client.getStatus();
    status.textContent = "连接成功：DSTerm /status 返回有效 JSON。";
    output.textContent = JSON.stringify(value, null, 2);
    logs.info("dsterm", "health check succeeded", { endpoint: client.baseUrl });
  }));

  makeButton("执行只读探测", () => void run("只读命令探测", async client => {
    const result: SilentExecResult = await client.executeReadOnlyProbe();
    const summary = [
      `退出码：${result.exit_code}`,
      `超时：${result.timed_out}`,
      `成功：${result.success}`,
      "",
      "stdout:",
      result.stdout,
      "stderr:",
      result.stderr,
    ].join("\n");
    status.textContent = result.success && !result.timed_out
      ? "命令执行成功。请检查 PATH、DART 和 FLUTTER 输出。"
      : `命令执行失败（exit code ${result.exit_code}）。`;
    output.textContent = summary;
    logs.info("dsterm", "read-only command probe completed", {
      endpoint: client.baseUrl,
      exitCode: result.exit_code,
      timedOut: result.timed_out,
      success: result.success,
    });
  }));


  makeButton("验证 DSTerm LSP 会话", () => void run("LSP 会话控制接口验证", async client => {
    const id = `acode-lsp-check-${Date.now().toString(36)}`;
    const session = await client.startLspSession(id);
    let cleanupError: string | null = null;
    try {
      logs.info("lsp-migration", "DSTerm LSP process started", { sessionId: session.id, wsPath: session.ws_path });
    } finally {
      try {
        await client.killLspSession(session.id);
        logs.info("lsp-migration", "DSTerm LSP process stopped", { sessionId: session.id });
      } catch (error) {
        cleanupError = error instanceof Error ? error.message : String(error);
        logs.error("lsp-migration", "DSTerm LSP process cleanup failed", { sessionId: session.id, error: cleanupError });
      }
    }
    if (cleanupError) {
      status.textContent = `LSP 已启动，但清理失败。Session ID：${session.id}`;
      output.textContent = cleanupError;
      throw new Error(`Session ${session.id} 可能仍在运行，请检查 DSTerm：${cleanupError}`);
    }
    status.textContent = "DSTerm LSP 启动与终止接口验证成功；尚未建立 WebSocket 连接。";
    output.textContent = [
      `Session ID：${session.id}`,
      `WebSocket 路径：${session.ws_path}`,
      "启动接口：成功",
      "终止接口：成功",
      "",
      "说明：此测试只验证已认证的 HTTP 控制接口，不会切换 Acode 当前 LSP，也不会绕过 WebSocket 认证门槛。",
    ].join("\n");
  }));
  makeButton("发现 Termux SDK", () => void run("SDK 自动发现", async client => {
    const result = await client.executeSdkDiscoveryProbe();
    const discovery = parseTermuxSdkProbe(result);
    setTermuxSdkDiscovery(discovery);
    const format = (name: string, tool: typeof discovery.dart) => [
      `${name}：${tool.valid ? "验证成功" : tool.path ? "验证失败" : "未发现"}`,
      `路径：${tool.path ?? "—"}`,
      `版本：${tool.version ?? "—"}`,
      ...(tool.error ? [`原因：${tool.error}`] : []),
    ].join("\n");
    status.textContent = discovery.dart.valid || discovery.flutter.valid
      ? "SDK 探测完成。已验证的 SDK 信息已同步到项目卡片。"
      : "探测完成，但没有 SDK 通过版本验证。";
    output.textContent = [
      `检查时间：${discovery.checkedAt}`,
      `Termux PATH：${discovery.path || "（空）"}`,
      format("Dart", discovery.dart),
      format("Flutter", discovery.flutter),
      `命令退出码：${discovery.commandExitCode}`,
      `超时：${discovery.timedOut}`,
    ].join("\n\n");
    logs.info("sdk", "Termux SDK discovery completed", {
      dartValid: discovery.dart.valid, flutterValid: discovery.flutter.valid,
      dartPath: discovery.dart.path, flutterPath: discovery.flutter.path,
      timedOut: discovery.timedOut,
    });
  }));

  section.append(heading, settings, actions, status, output);
  const destroy = () => {
    disposed = true;
    if (restartTimer) clearTimeout(restartTimer);
    restartTimer = null;
    token.value = "";
    section.replaceChildren();
  };
  return { element: section, destroy };
}
