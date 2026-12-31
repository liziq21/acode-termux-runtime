export const DSTERM_CLIENT_PROTOCOL = "1";

export type DstermStatus = {
  status: string;
  version: string;
  protocol_version: string;
  min_client_protocol: string;
  capabilities: string[];
  home?: string;
};

export type SilentExecResult = {
  type: "silent_exec_result";
  id: string;
  success: boolean;
  exit_code: number;
  stdout: string;
  stderr: string;
  timed_out: boolean;
};

export type DstermLspSession = {
  id: string;
  ws_path: string;
  ws_ticket?: string;
};

export type DstermClientOptions = {
  baseUrl: string;
  token?: string;
  allowUnauthenticated?: boolean;
  allowTokenLoggingRisk?: boolean;
};

export type DstermRuntimeOptions = DstermClientOptions;

const DSTERM_TOKEN_SECRET_KEY = "dsterm_loopback_token";

function isSafeAbsoluteTermuxPath(path: string): boolean {
  return path.startsWith("/") && !path.includes("\\") && !path.includes("\0") &&
    !path.split("/").some(segment => segment === "." || segment === "..");
}
type DstermSecretStore = {
  getSecret(key: string, defaultValue?: string): Promise<string>;
  setSecret(key: string, value: string): Promise<void>;
  deleteSecret(key: string): Promise<void>;
};
let secretStore: DstermSecretStore | null = null;
let persistedToken = "";
let secretWriteTimer: ReturnType<typeof setTimeout> | null = null;
let secretWriteQueue: Promise<void> = Promise.resolve();
let runtimeOptions: DstermRuntimeOptions | null = null;

/** Load the token from Acode's native encrypted, plugin-scoped secret storage. */
export async function initializeDstermSecretStorage(context: unknown): Promise<void> {
  const candidate = context as Partial<DstermSecretStore> | null;
  if (!candidate ||
      typeof candidate.getSecret !== "function" ||
      typeof candidate.setSecret !== "function" ||
      typeof candidate.deleteSecret !== "function") {
    secretStore = null;
    persistedToken = "";
    return;
  }
  secretStore = candidate as DstermSecretStore;
  try {
    persistedToken = await secretStore.getSecret(DSTERM_TOKEN_SECRET_KEY, "");
    if (runtimeOptions) runtimeOptions.token = persistedToken;
  } catch (error) {
    persistedToken = "";
    console.error("[Termux Runtime] Could not load encrypted DSTerm token", error);
  }
}

function persistDstermToken(token: string): void {
  if (!secretStore) return;
  if (secretWriteTimer) clearTimeout(secretWriteTimer);
  secretWriteTimer = setTimeout(() => {
    secretWriteTimer = null;
    const store = secretStore;
    if (!store) return;
    // Secret Storage operations are asynchronous. Serialize writes so a slow
    // earlier setSecret() cannot finish after a later deleteSecret() and
    // resurrect a token the user has already cleared.
    secretWriteQueue = secretWriteQueue.catch(() => undefined).then(async () => {
      if (secretStore !== store) return;
      if (token) await store.setSecret(DSTERM_TOKEN_SECRET_KEY, token);
      else await store.deleteSecret(DSTERM_TOKEN_SECRET_KEY);
    }).catch(error => {
      console.error("[Termux Runtime] Could not persist encrypted DSTerm token", error);
    });
  }, 350);
}

/** Keep an in-memory runtime snapshot; Acode plugin settings persist non-secret preferences. */
export function setDstermRuntimeOptions(options: DstermRuntimeOptions | null): void {
  runtimeOptions = options ? { ...options, token: options.token ?? persistedToken } : null;
  if (options) {
    const token = options.token?.trim() ?? "";
    if (token !== persistedToken) {
      persistedToken = token;
      persistDstermToken(token);
    }
  }
}

export function hasDstermSecretStorage(): boolean {
  return secretStore !== null;
}

export function getDstermStoredToken(): string {
  return persistedToken;
}

export function getDstermRuntimeOptions(): DstermRuntimeOptions | null {
  return runtimeOptions ? { ...runtimeOptions } : null;
}

export function normalizeDstermBaseUrl(value: string): string {
  let url: URL;
  try { url = new URL(value.trim()); }
  catch { throw new Error("DSTerm 地址无效。示例：http://127.0.0.1:8767"); }

  if (url.protocol !== "http:") {
    throw new Error("当前仅允许 HTTP loopback 地址；不要配置 HTTPS 代理或远程主机。");
  }
  if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) {
    throw new Error("出于安全考虑，DSTerm 目前只允许连接本机 loopback 地址。");
  }
  if (url.username || url.password || url.search || url.hash ||
      (url.pathname !== "/" && url.pathname !== "")) {
    throw new Error("DSTerm 地址只能包含协议、loopback 主机和端口，不能包含路径、凭据或查询参数。");
  }
  return url.origin;
}

export class DstermClient {
  readonly baseUrl: string;
  readonly authenticated: boolean;
  private readonly headers: Record<string, string>;
  private runtimeHome: string | null | undefined;

  constructor(options: DstermClientOptions) {
    this.baseUrl = normalizeDstermBaseUrl(options.baseUrl);
    const token = options.token?.trim() ?? "";
    if (token && !options.allowTokenLoggingRisk) {
      throw new Error("请先确认运行中的 DSTerm 已使用请求 Header 与查询参数脱敏的日志实现；未确认前不要发送长期 Token。");
    }
    if (!token && !options.allowUnauthenticated) {
      throw new Error("请填写 DSTerm Token；若服务未启用 Token，必须显式勾选不安全模式。");
    }
    this.authenticated = !!token;
    this.headers = token ? { "X-Dsterm-Loopback": token } : {};
  }

  private async request(path: string, init: RequestInit, timeoutMs: number): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(new URL(path, this.baseUrl).toString(), {
        ...init,
        headers: { ...this.headers, "X-DS-Protocol": DSTERM_CLIENT_PROTOCOL, ...(init.headers as Record<string, string> | undefined) },
        signal: controller.signal,
        cache: "no-store",
        // Never forward the long-lived loopback token through an HTTP redirect.
        redirect: "error",
      });

      // fetch() resolves when response headers arrive, not when the body has
      // been consumed. Keep the same deadline active while reading the body
      // so a stalled or unbounded local daemon response cannot pin the plugin.
      const maxResponseBytes = 16 * 1024 * 1024;
      const declaredLength = Number(response.headers.get("content-length"));
      if (Number.isFinite(declaredLength) && declaredLength > maxResponseBytes) {
        controller.abort();
        throw new Error("DSTerm 响应体超过 16 MiB 限制。");
      }

      let body = "";
      if (response.body) {
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let totalBytes = 0;
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            totalBytes += value.byteLength;
            if (totalBytes > maxResponseBytes) {
              await reader.cancel().catch(() => undefined);
              controller.abort();
              throw new Error("DSTerm 响应体超过 16 MiB 限制。");
            }
            body += decoder.decode(value, { stream: true });
          }
          body += decoder.decode();
        } finally {
          reader.releaseLock();
        }
      }

      return new Response(body, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
    } catch (error) {
      if (controller.signal.aborted &&
          !(error instanceof Error && error.message === "DSTerm 响应体超过 16 MiB 限制。")) {
        throw new Error(`DSTerm 请求超时（${timeoutMs} ms）。`);
      }
      throw new Error(error instanceof Error ? error.message : String(error));
    } finally {
      clearTimeout(timer);
    }
  }

  async getStatus(): Promise<DstermStatus> {
    const response = await this.request("/status", { method: "GET" }, 5000);
    const body = await response.text();
    if (!response.ok) {
      throw new Error(`DSTerm /status 返回 HTTP ${response.status}: ${body.slice(0, 240)}`);
    }
    try {
      const parsed: unknown = JSON.parse(body);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("响应不是 JSON 对象");
      }
      return parsed as DstermStatus;
    } catch {
      throw new Error("DSTerm /status 返回了非预期 JSON 响应。");
    }
  }

  /** Verify the daemon's advertised wire range and required coarse capabilities. */
  async assertCompatible(requiredCapabilities: readonly string[] = []): Promise<DstermStatus> {
    const status = await this.getStatus();
    if (status.status !== "OK") {
      throw new Error("DSTerm /status 未报告可用状态。请检查 DSTerm 服务。");
    }
    const parseProtocol = (value: unknown, field: string): number => {
      if (typeof value !== "string" || !/^\d+$/.test(value)) {
        throw new Error("DSTerm /status 缺少有效的 " + field + "；请更新 DSTerm。");
      }
      const parsed = Number(value);
      if (!Number.isSafeInteger(parsed)) {
        throw new Error("DSTerm /status 的 " + field + " 超出支持范围。");
      }
      return parsed;
    };
    const serverProtocol = parseProtocol(status.protocol_version, "protocol_version");
    const minimumClientProtocol = parseProtocol(status.min_client_protocol, "min_client_protocol");
    const clientProtocol = Number(DSTERM_CLIENT_PROTOCOL);
    if (minimumClientProtocol > serverProtocol || clientProtocol < minimumClientProtocol || clientProtocol > serverProtocol) {
      throw new Error("DSTerm 协议不兼容：服务端支持 " + minimumClientProtocol + "–" + serverProtocol + "，插件使用 " + DSTERM_CLIENT_PROTOCOL + "。请更新 DSTerm 或插件。");
    }
    if (!Array.isArray(status.capabilities) || status.capabilities.some(capability => typeof capability !== "string")) {
      throw new Error("DSTerm /status 的 capabilities 格式无效；请更新 DSTerm。");
    }
    const missing = requiredCapabilities.filter(capability => !status.capabilities.includes(capability));
    if (missing.length > 0) {
      throw new Error("当前 DSTerm 不提供插件所需能力：" + missing.join(", ") + "。请更新 DSTerm。");
    }
    return status;
  }
  async startLspSession(
    id: string,
    cwd?: string,
    command = "dart",
    args: string[] = ["language-server", "--protocol=lsp"],
  ): Promise<DstermLspSession> {
    if (!/^[a-zA-Z0-9._-]{1,80}$/.test(id)) throw new Error("DSTerm LSP Session ID 格式无效。");
    if (cwd !== undefined && !isSafeAbsoluteTermuxPath(cwd)) {
      throw new Error("DSTerm LSP 工作目录必须是有效的绝对路径。");
    }
    const response = await this.request("/lsp/start", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, command, args, ...(cwd ? { cwd } : {}) }),
    }, 10000);
    const body = await response.text();
    if (!response.ok) throw new Error(`DSTerm /lsp/start 返回 HTTP ${response.status}: ${body.slice(0, 400)}`);
    let parsed: unknown;
    try { parsed = JSON.parse(body); } catch { throw new Error("DSTerm /lsp/start 返回了非 JSON 响应。"); }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("DSTerm /lsp/start 响应格式无效。");
    const value = parsed as Record<string, unknown>;
    const failAndCleanup = async (message: string): Promise<never> => {
      await this.killLspSession(id).catch(() => undefined);
      throw new Error(message);
    };
    const expectedPath = `/lsp/${encodeURIComponent(id)}`;
    if (value.id !== id || typeof value.ws_path !== "string") {
      return failAndCleanup("DSTerm /lsp/start 响应缺少匹配的 Session ID 或 ws_path。");
    }
    let endpoint: URL;
    try { endpoint = new URL(value.ws_path, this.baseUrl); }
    catch { return failAndCleanup("DSTerm 返回了无效的 LSP WebSocket 路径。"); }
    if (endpoint.origin !== this.baseUrl || endpoint.pathname !== expectedPath || endpoint.search || endpoint.hash) {
      return failAndCleanup("DSTerm 返回的 LSP WebSocket 路径超出预期 Session 范围。");
    }
    const ticket = value.ws_ticket;
    if (ticket !== undefined && (typeof ticket !== "string" || !/^[a-f0-9]{32}$/.test(ticket))) {
      return failAndCleanup("DSTerm 返回了格式无效的 WebSocket Ticket。");
    }
    if (this.authenticated && typeof ticket !== "string") {
      return failAndCleanup("DSTerm 未返回一次性 WebSocket Ticket；请更新 DSTerm 后重试。");
    }
    return { id, ws_path: value.ws_path, ...(typeof ticket === "string" ? { ws_ticket: ticket } : {}) };
  }

  async reconnectLspSession(id: string): Promise<DstermLspSession> {
    if (!/^[a-zA-Z0-9._-]{1,80}$/.test(id)) throw new Error("DSTerm LSP Session ID 格式无效。");
    const response = await this.request("/lsp/reconnect", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id }),
    }, 10000);
    const body = await response.text();
    if (!response.ok) {
      throw new Error(`DSTerm /lsp/reconnect 返回 HTTP ${response.status}: ${body.slice(0, 400)}`);
    }
    let parsed: unknown;
    try { parsed = JSON.parse(body); }
    catch { throw new Error("DSTerm /lsp/reconnect 返回了非 JSON 响应。"); }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("DSTerm /lsp/reconnect 响应格式无效。");
    }
    const value = parsed as Record<string, unknown>;
    const expectedPath = `/lsp/${encodeURIComponent(id)}`;
    if (value.id !== id || typeof value.ws_path !== "string") {
      throw new Error("DSTerm /lsp/reconnect 响应缺少匹配的 Session ID 或 ws_path。");
    }
    let endpoint: URL;
    try { endpoint = new URL(value.ws_path, this.baseUrl); }
    catch { throw new Error("DSTerm 返回了无效的 LSP WebSocket 路径。"); }
    if (endpoint.origin !== this.baseUrl || endpoint.pathname !== expectedPath || endpoint.search || endpoint.hash) {
      throw new Error("DSTerm 返回的 LSP WebSocket 路径超出预期 Session 范围。");
    }
    const ticket = value.ws_ticket;
    if (ticket !== undefined && (typeof ticket !== "string" || !/^[a-f0-9]{32}$/.test(ticket))) {
      throw new Error("DSTerm 返回的重连 WebSocket Ticket 格式无效。");
    }
    if (this.authenticated && typeof ticket !== "string") {
      throw new Error("DSTerm 未返回重连 WebSocket Ticket；请更新 DSTerm 后重试。");
    }
    return { id, ws_path: value.ws_path, ...(typeof ticket === "string" ? { ws_ticket: ticket } : {}) };
  }

  async killLspSession(id: string): Promise<void> {
    if (!/^[a-zA-Z0-9._-]{1,80}$/.test(id)) throw new Error("DSTerm LSP Session ID 格式无效。");
    const response = await this.request("/lsp/kill", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id }),
    }, 10000);
    const body = await response.text();
    if (!response.ok) throw new Error(`DSTerm /lsp/kill 返回 HTTP ${response.status}: ${body.slice(0, 400)}`);
    let parsed: unknown;
    try { parsed = JSON.parse(body); } catch { throw new Error("DSTerm /lsp/kill 返回了非 JSON 响应。"); }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("DSTerm /lsp/kill 响应格式无效。");
    const killed = (parsed as Record<string, unknown>).killed;
    // DELETE semantics are idempotent: an empty list means the process-side
    // session was already absent (for example, DSTerm itself was restarted).
    if (!Array.isArray(killed) || (killed.length > 0 && !killed.includes(id))) {
      throw new Error("DSTerm returned an unexpected LSP kill confirmation.");
    }
  }

  private validateManagedProcessId(id: string): void {
    if (!/^[A-Za-z0-9._-]{1,128}$/.test(id)) throw new Error("DSTerm Managed Process ID 格式无效。");
  }

  async startManagedProcess(id: string, command: string, args: string[], cwd?: string, env?: Record<string, string>): Promise<{ id: string; pid: number; state: "running" }> {
    this.validateManagedProcessId(id);
    if (!command.trim() || command.includes("\0") || command.includes("\n") || command.includes("\r") ||
        (command.startsWith("/") && !isSafeAbsoluteTermuxPath(command)) ||
        !Array.isArray(args) || args.some(arg => typeof arg !== "string" || arg.includes("\0"))) {
      throw new Error("Managed Process executable / argv 无效。");
    }
    if (cwd !== undefined && !isSafeAbsoluteTermuxPath(cwd)) throw new Error("Managed Process 工作目录必须是绝对 Termux 路径。");
    if (env && Object.entries(env).some(([key, value]) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || typeof value !== "string" || value.includes("\0"))) {
      throw new Error("Managed Process 环境变量无效。");
    }
    const response = await this.request("/process/start", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, command, args, ...(cwd ? { cwd } : {}), ...(env ? { env } : {}) }),
    }, 15000);
    const body = await response.text();
    if (!response.ok) throw new Error("DSTerm /process/start 返回 HTTP " + response.status + ": " + body.slice(0, 400));
    let value: unknown;
    try { value = JSON.parse(body); } catch { throw new Error("DSTerm /process/start 返回了非 JSON 响应。"); }
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("DSTerm /process/start 响应格式无效。");
    const result = value as Record<string, unknown>;
    if (result.id !== id || !Number.isSafeInteger(result.pid) || (result.pid as number) < 1 || result.state !== "running") {
      throw new Error("DSTerm /process/start 响应缺少有效的 ID、PID 或 running 状态。");
    }
    return { id, pid: result.pid as number, state: "running" };
  }

  async getManagedProcessStatus(id: string): Promise<{ id: string; pid: number; state: "running" | "exited"; exit: { exit_code: number | null; signal: number | null; finished_at_ms: number } | null }> {
    this.validateManagedProcessId(id);
    const response = await this.request("/process/" + encodeURIComponent(id), { method: "GET" }, 5000);
    const body = await response.text();
    if (!response.ok) throw new Error("DSTerm Managed Process status 返回 HTTP " + response.status + ": " + body.slice(0, 300));
    let value: unknown;
    try { value = JSON.parse(body); } catch { throw new Error("DSTerm Managed Process status 返回了非 JSON 响应。"); }
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("DSTerm Managed Process status 格式无效。");
    const result = value as Record<string, unknown>;
    if (result.id !== id || !Number.isSafeInteger(result.pid) || (result.pid as number) < 1 || (result.state !== "running" && result.state !== "exited")) {
      throw new Error("DSTerm Managed Process status 缺少有效字段。");
    }
    if (result.exit != null) {
      const exit = result.exit as Record<string, unknown>;
      if (typeof exit !== "object" || !(exit.exit_code === null || Number.isInteger(exit.exit_code)) ||
          !(exit.signal === null || Number.isInteger(exit.signal)) || !Number.isFinite(exit.finished_at_ms)) {
        throw new Error("DSTerm Managed Process exit 状态格式无效。");
      }
    }
    return result as { id: string; pid: number; state: "running" | "exited"; exit: { exit_code: number | null; signal: number | null; finished_at_ms: number } | null };
  }

  async createManagedProcessSocket(id: string, after = 0): Promise<WebSocket> {
    this.validateManagedProcessId(id);
    if (!Number.isSafeInteger(after) || after < 0) throw new Error("Managed Process 输出序号无效。");
    const response = await this.request("/process/" + encodeURIComponent(id) + "/ticket", { method: "POST" }, 5000);
    const body = await response.text();
    if (!response.ok) throw new Error("DSTerm Managed Process Ticket 返回 HTTP " + response.status + ": " + body.slice(0, 240));
    let value: unknown;
    try { value = JSON.parse(body); } catch { throw new Error("DSTerm Managed Process Ticket 返回了非 JSON 响应。"); }
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Managed Process Ticket 响应格式无效。");
    const result = value as Record<string, unknown>;
    if (result.id !== id || typeof result.ticket !== "string" || !/^[a-f0-9]{32}$/.test(result.ticket) || result.expires_in !== 30) {
      throw new Error("DSTerm 返回了无效的 Managed Process WebSocket Ticket。");
    }
    const endpoint = new URL("/process/" + encodeURIComponent(id) + "/stream", this.baseUrl);
    endpoint.protocol = "ws:";
    endpoint.searchParams.set("ticket", result.ticket);
    endpoint.searchParams.set("after", String(after));
    return new WebSocket(endpoint.toString());
  }

  async killManagedProcess(id: string): Promise<void> {
    this.validateManagedProcessId(id);
    const response = await this.request("/process/" + encodeURIComponent(id) + "/kill", { method: "POST" }, 10000);
    const body = await response.text();
    if (!response.ok) { if (response.status === 404) return; throw new Error("DSTerm Managed Process kill 返回 HTTP " + response.status + ": " + body.slice(0, 300)); }
    let value: unknown;
    try { value = JSON.parse(body); } catch { throw new Error("DSTerm Managed Process kill 返回了非 JSON 响应。"); }
    if (!value || typeof value !== "object" || Array.isArray(value) || (value as Record<string, unknown>).id !== id ||
        typeof (value as Record<string, unknown>).terminated !== "boolean") throw new Error("DSTerm Managed Process kill 确认格式无效。");
  }

  /** Create an interactive Termux PTY and return its numeric process ID. */
  async createTerminal(cols: number, rows: number, cwd?: string): Promise<number> {
    if (!Number.isInteger(cols) || cols < 1 || cols > 1000 || !Number.isInteger(rows) || rows < 1 || rows > 1000) {
      throw new Error("Invalid terminal dimensions.");
    }
    if (cwd !== undefined && !isSafeAbsoluteTermuxPath(cwd)) {
      throw new Error("Terminal working directory must be an absolute Termux path.");
    }
    const response = await this.request("/terminals", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cols, rows, ...(cwd ? { cwd } : {}) }),
    }, 15000);
    const body = (await response.text()).trim();
    if (!response.ok) throw new Error("DSTerm /terminals returned HTTP " + response.status + ": " + body.slice(0, 300));
    if (!/^\d+$/.test(body)) throw new Error("DSTerm /terminals returned an invalid PTY PID.");
    const pid = Number(body);
    if (!Number.isSafeInteger(pid) || pid < 1 || pid > 0xffffffff) throw new Error("DSTerm returned a PTY PID outside the supported range.");
    return pid;
  }

  /** Mint a 30-second, single-use WebSocket ticket using the normal HTTP auth header. */
  async createTerminalTicket(pid: number): Promise<string> {
    if (!Number.isSafeInteger(pid) || pid < 1 || pid > 0xffffffff) throw new Error("Invalid terminal PID.");
    const response = await this.request("/terminals/" + pid + "/ticket", { method: "POST" }, 5000);
    const body = await response.text();
    if (!response.ok) {
      const hint = response.status === 404 ? "；请先将 DSTerm 更新到 1.13.7 或更高版本" : "";
      throw new Error("DSTerm terminal ticket request returned HTTP " + response.status + hint + ": " + body.slice(0, 300));
    }
    let parsed: unknown;
    try { parsed = JSON.parse(body); } catch { throw new Error("DSTerm terminal ticket response is not JSON."); }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Invalid DSTerm terminal ticket response.");
    const value = parsed as Record<string, unknown>;
    if (typeof value.ticket !== "string" || !/^[a-f0-9]{32}$/.test(value.ticket) || value.expires_in !== 30) {
      throw new Error("DSTerm returned an invalid terminal WebSocket ticket.");
    }
    return value.ticket;
  }

  async resizeTerminal(pid: number, cols: number, rows: number): Promise<void> {
    const response = await this.request("/terminals/" + pid + "/resize", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cols, rows }),
    }, 5000);
    const body = await response.text();
    if (!response.ok) throw new Error("DSTerm terminal resize returned HTTP " + response.status + ": " + body.slice(0, 240));
    let parsed: unknown;
    try { parsed = JSON.parse(body); } catch { throw new Error("DSTerm terminal resize returned invalid JSON."); }
    if (!parsed || typeof parsed !== "object" || (parsed as Record<string, unknown>).success !== true) {
      throw new Error("DSTerm could not resize terminal " + pid + ": " + body.slice(0, 240));
    }
  }

  async terminateTerminal(pid: number): Promise<void> {
    const response = await this.request("/terminals/" + pid + "/terminate", { method: "POST" }, 5000);
    const body = await response.text();
    if (!response.ok) {
      // Terminal termination is idempotent from the client's lifecycle
      // perspective: DSTerm may already have reaped the PTY after a service
      // restart or natural process exit.
      if (response.status === 404) {
        try {
          const parsed: unknown = JSON.parse(body);
          if (parsed && typeof parsed === "object" &&
              (parsed as Record<string, unknown>).code === "not_found") return;
        } catch { /* preserve the original HTTP error below */ }
      }
      throw new Error("DSTerm terminal termination returned HTTP " + response.status + ": " + body.slice(0, 240));
    }
    let parsed: unknown;
    try { parsed = JSON.parse(body); } catch { throw new Error("DSTerm terminal termination returned invalid JSON."); }
    if (!parsed || typeof parsed !== "object" || (parsed as Record<string, unknown>).success !== true) {
      throw new Error("DSTerm could not terminate terminal " + pid + ": " + body.slice(0, 240));
    }
  }

  /** Read a bounded Termux file through the authenticated command channel. */
  async readRuntimeFile(path: string, maxBytes = 4 * 1024 * 1024): Promise<Uint8Array> {
    if (!path.startsWith("/") || path.includes("\0") || !Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 4 * 1024 * 1024) throw new Error("Invalid runtime file read parameters.");
    if (this.runtimeHome === undefined) this.runtimeHome = (await this.getStatus()).home ?? null;
    if (!this.runtimeHome || !this.runtimeHome.startsWith("/")) {
      throw new Error("DSTerm /status did not provide a valid Termux HOME.");
    }
    const roots = [this.runtimeHome, "/data/data/com.termux/files/usr"];
    if (!roots.some(root => path === root || path.startsWith(root.replace(/\/$/, "") + "/"))) throw new Error("Icon resource is outside Termux HOME/PREFIX.");
    const quoted = "'" + path.replace(/'/g, "'\\''") + "'";
    const homeRoot = "'" + this.runtimeHome.replace(/'/g, "'\\''") + "'";
    const prefixRoot = "'/data/data/com.termux/files/usr'";
    const command = [
      "home_root=$(realpath " + homeRoot + ") || exit 9",
      "prefix_root=$(realpath " + prefixRoot + ") || exit 10",
      "file_path=" + quoted,
      "file_path=$(realpath \"$file_path\") || exit 3",
      "case \"$file_path\" in \"$home_root\"/*|\"$prefix_root\"/*) ;; *) printf '__TR_FILE_ERROR__outside_allowed_roots\n'; exit 8 ;; esac",
      "if [ ! -f \"$file_path\" ]; then printf '__TR_FILE_ERROR__not_a_regular_file\\n'; exit 4; fi",
      "file_size=$(wc -c < \"$file_path\") || exit 5",
      "case \"$file_size\" in ''|*[!0-9]*) exit 6 ;; esac",
      "if [ \"$file_size\" -gt " + maxBytes + " ]; then printf '__TR_FILE_ERROR__too_large\n'; exit 7; fi",
      "printf '__TR_FILE_SIZE__%s\n' \"$file_size\"",
      "encoded=$(base64 \"$file_path\") || { printf '__TR_FILE_ERROR__read_failed\\n'; exit 11; }",
      "printf '%s\\n' \"$encoded\" | tr -d '\\r\\n'",
      "printf '\n__TR_FILE_END__\n'",
    ].join("\n");
    const id = "acode-icon-file-" + Date.now().toString(36);
    const response = await this.request("/silent-exec", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ type: "silent_exec", id, command, timeout_ms: 30000 }) }, 35000);
    const body = await response.text();
    if (!response.ok) throw new Error("DSTerm /silent-exec HTTP " + response.status + ": " + body.slice(0, 240));
    let parsed: unknown;
    try { parsed = JSON.parse(body); } catch { throw new Error("Invalid DSTerm file-read JSON response."); }
    if (!parsed || typeof parsed !== "object") throw new Error("Invalid DSTerm file-read response.");
    const result = parsed as Record<string, unknown>;
    if (result.id !== id || result.type !== "silent_exec_result" ||
        typeof result.success !== "boolean" || typeof result.exit_code !== "number" ||
        typeof result.stdout !== "string" || typeof result.stderr !== "string" ||
        typeof result.timed_out !== "boolean") {
      throw new Error("Invalid DSTerm file-read result fields.");
    }
    if (!result.success) {
      const detail = [result.stderr, result.stdout].filter(value => value.trim()).join(" | ").slice(0, 240);
      const reason = result.timed_out ? "command timed out" : "command exited " + result.exit_code;
      throw new Error("DSTerm file read failed (" + reason + ")" + (detail ? ": " + detail : "."));
    }
    const match = /^__TR_FILE_SIZE__(\d+)\n([A-Za-z0-9+/=\r\n]+)\n__TR_FILE_END__\s*$/.exec(result.stdout);
    if (!match) throw new Error("DSTerm file-read markers are missing.");
    const size = Number(match[1]);
    if (!Number.isSafeInteger(size) || size > maxBytes) throw new Error("DSTerm file exceeds the read limit.");
    let binary: string;
    try { binary = atob(match[2].replace(/[\r\n]/g, "")); } catch { throw new Error("Invalid Base64 file data."); }
    if (binary.length !== size) throw new Error("DSTerm file length verification failed.");
    const bytes = new Uint8Array(size);
    for (let i = 0; i < size; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }
  /** Terminate only the Flutter Widget Preview child process announced by its machine protocol. */
  async terminateWidgetPreviewProcess(pid: number): Promise<void> {
    if (!Number.isSafeInteger(pid) || pid < 2 || pid > 0x7fffffff) {
      throw new Error("Invalid Flutter Widget Preview process ID.");
    }
    const id = "acode-widget-preview-kill-" + Date.now().toString(36);
    // Re-check the process command line before signaling it so a stale/reused
    // PID cannot be used to terminate an unrelated Termux process.
    const command = [
      "process_args=$(ps -p " + pid + " -o args= 2>/dev/null || true)",
      "case \"$process_args\" in",
      "  *widget-preview*) kill -TERM " + pid + " 2>/dev/null || true ;;",
      "  *) exit 0 ;;",
      "esac",
    ].join("\n");
    const response = await this.request("/silent-exec", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "silent_exec", id, command, timeout_ms: 4000 }),
    }, 5000);
    const body = await response.text();
    if (!response.ok) throw new Error("DSTerm Widget Preview cleanup returned HTTP " + response.status + ": " + body.slice(0, 240));
    let parsed: unknown;
    try { parsed = JSON.parse(body); } catch { throw new Error("DSTerm Widget Preview cleanup returned invalid JSON."); }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Invalid DSTerm Widget Preview cleanup response.");
    const result = parsed as Record<string, unknown>;
    if (result.type !== "silent_exec_result" || result.id !== id || result.success !== true ||
        typeof result.exit_code !== "number" || result.timed_out !== false) {
      throw new Error("DSTerm could not confirm Flutter Widget Preview process cleanup.");
    }
  }

  /** Verify an absolute Termux executable path without invoking a shell supplied by the user. */
  async isExecutable(path: string): Promise<boolean> {
    if (!isSafeAbsoluteTermuxPath(path) || path.includes("\n") || path.includes("\r")) {
      throw new Error("Executable path must be an absolute Termux path.");
    }
    const quoted = "'" + path.replace(/'/g, "'\\''") + "'";
    const id = "acode-executable-check-" + Date.now().toString(36);
    const command = [
      // Resolve symlinks before accepting SDK binaries. Project metadata is
      // untrusted and must not redirect executable checks outside Termux.
      'home_root=$(realpath "$HOME" 2>/dev/null) || exit 9',
      'prefix_root=$(realpath "/data/data/com.termux/files/usr" 2>/dev/null) || exit 10',
      "resolved=$(realpath -- " + quoted + " 2>/dev/null) || { printf '__TR_EXECUTABLE__no\\n'; exit 0; }",
      'case "$resolved" in "$home_root"/*|"$prefix_root"/*) ;; *) printf "__TR_EXECUTABLE__no\\n"; exit 0 ;; esac',
      'if [ -f "$resolved" ] && [ -x "$resolved" ]; then printf "__TR_EXECUTABLE__yes\\n"; else printf "__TR_EXECUTABLE__no\\n"; fi',
    ].join("\n");
    const response = await this.request("/silent-exec", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "silent_exec", id, command, timeout_ms: 5000 }),
    }, 7000);
    const body = await response.text();
    if (!response.ok) throw new Error("DSTerm executable check returned HTTP " + response.status + ": " + body.slice(0, 200));
    let parsed: unknown;
    try { parsed = JSON.parse(body); } catch { throw new Error("DSTerm executable check returned invalid JSON."); }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Invalid DSTerm executable check response.");
    const result = parsed as Record<string, unknown>;
    if (result.id !== id || result.type !== "silent_exec_result" ||
        typeof result.success !== "boolean" || typeof result.stdout !== "string" ||
        typeof result.timed_out !== "boolean") {
      throw new Error("DSTerm executable check response is missing required fields.");
    }
    if (!result.success || result.timed_out) throw new Error("DSTerm could not verify executable path " + path + ".");
    return result.stdout.trim() === "__TR_EXECUTABLE__yes";
  }

  async executeSdkDiscoveryProbe(): Promise<SilentExecResult> {
    const id = `acode-sdk-discovery-${Date.now().toString(36)}`;
    // Fixed script: inspect the real Termux PATH and execute version checks.
    const command = [
      "printf '__TR_PATH__%s\n' \"$PATH\"",
      "for tool in dart flutter; do",
      "  case \"$tool\" in dart) label=DART ;; flutter) label=FLUTTER ;; esac",
      "  tool_path=$(command -v \"$tool\" 2>/dev/null || true)",
      "  printf '__TR_%s_PATH__%s\n' \"$label\" \"$tool_path\"",
      "  if [ -n \"$tool_path\" ] && [ -x \"$tool_path\" ]; then",
      "    if [ \"$tool\" = dart ]; then tool_output=$(\"$tool_path\" --version 2>&1); tool_exit=$?;",
      "    else tool_output=$(\"$tool_path\" --version --machine 2>&1); tool_exit=$?; fi",
      "    printf '__TR_%s_EXIT__%s\n' \"$label\" \"$tool_exit\"",
      "    printf '__TR_%s_VERSION_BEGIN__\n%s\n__TR_%s_VERSION_END__\n' \"$label\" \"$tool_output\" \"$label\"",
      "  fi",
      "done",
    ].join("\n");
    const response = await this.request("/silent-exec", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "silent_exec", id, command, timeout_ms: 60000 }),
    }, 65000);
    const body = await response.text();
    if (!response.ok) throw new Error(`DSTerm /silent-exec 返回 HTTP ${response.status}: ${body.slice(0, 400)}`);
    let result: unknown;
    try { result = JSON.parse(body); }
    catch { throw new Error("DSTerm SDK 探测返回了非 JSON 响应。"); }
    if (!result || typeof result !== "object") throw new Error("DSTerm SDK 探测响应格式无效。");
    const value = result as Record<string, unknown>;
    if (value.type !== "silent_exec_result" || value.id !== id ||
        typeof value.success !== "boolean" || typeof value.exit_code !== "number" ||
        typeof value.stdout !== "string" || typeof value.stderr !== "string" ||
        typeof value.timed_out !== "boolean") {
      throw new Error("DSTerm SDK 探测响应缺少必要字段或 request ID 不匹配。");
    }
    return value as SilentExecResult;
  }

}
