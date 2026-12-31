# Dart-Code 移植完整性审计

审计基线：仓库 `main`，版本 0.1.232（本次审计修复发布版本为 0.1.233）。审计范围覆盖仓库所有 `src/*.ts` 功能模块、入口注册、项目/运行时文档、打包清单，以及与本仓库已声明能力对应的 Dart-Code / Flutter 上游实现。

## 结论

当前项目不是 Dart-Code 的完整等价移植，而是以 Acode 原生 LSP 客户端和 DSTerm/Termux 为执行后端的一组功能适配。Dart Analysis Server 的语言智能由上游服务提供；插件负责运行时、编辑器适配、命令和 Flutter 工具生命周期。已有的主要移植包括 Dart LSP 运行时、项目与 Pub Workspace 发现、SDK 检查、格式化、导航、CodeLens、测试导航、Semantic Tokens、Inlay Hints、Closing Labels、Flutter UI Guides、图标预览、Pub 命令和 Widget Preview。

不能把 VS Code 扩展 API、VS Code Debug Adapter Host、桌面设备/模拟器服务直接复制到 Acode。缺少对应宿主 API 时，正确状态是明确标记未移植，而不是显示不可工作的调试按钮或模拟功能。

## 能力矩阵

| Dart-Code / Flutter 能力域 | 仓库对应实现 | 审计状态 |
| --- | --- | --- |
| Dart Analysis Server 启动与原生 LSP 集成 | `termuxRuntime.ts`, `dstermLspTransport.ts`, `dstermClient.ts` | 已适配；由 Acode 持有 LSP Client，DSTerm 持有进程和传输 |
| Analyzer 生命周期、初始分析、DTD 连接 | `dartAnalysisLifecycle.ts`, `dartAnalysisReadiness.ts`, `widgetPreviewDtd.ts` | 事件屏障已实现；Acode 缺少 VS Code LanguageClient Running 回调，使用公开 ClientState 适配 |
| 项目发现、Dart/Flutter 分类、Pub Workspace、排除规则 | `projectDiscovery.ts`, `projectClassifier.ts`, `packageConfig.ts` | 已实现 Acode SAF/Termux 适配；不是 Dart-Code 全部 workspace 语义的逐行复制 |
| SDK 定位与版本探测 | `sdkDiscovery.ts`, `termuxRuntime.ts` | 已实现项目 SDK 候选和 Termux PATH 探测；SDK 安装/升级管理未实现 |
| 格式化、导航、代码操作 | `dartFormatter.ts`, `dartNavigationCommands.ts`, `codeActionsShortcut.ts` | 已实现；依赖 Acode 原生 LSP Client 和 Analysis Server 能力 |
| CodeLens、测试代码导航 | `dartCodeLensOutline.ts`, `codeLensRenderer.ts`, `dartTestNavigation.ts`, `dartLaunchConfig.ts` | 部分移植；支持的 Run 模板不等于完整 launch.json / Debug 配置 |
| Semantic Tokens、Inlay Hints | `semanticTokensRenderer.ts`, `inlayHintsRenderer.ts` | 已实现 Acode CodeMirror 渲染适配；协议能力由 Analysis Server 提供 |
| Closing Labels、Flutter UI Guides、图标预览 | `closingLabelsRenderer.ts`, `flutterUiGuidesRenderer.ts`, `flutterIcons.ts` | 已实现插件侧编辑器扩展 |
| Pub 与 Flutter 基础命令 | `flutterCommands.ts`, `dstermTerminal.ts` | 部分实现：Pub Get/Upgrade/Outdated、Flutter Doctor；尚非完整 Dart-Code 命令集 |
| Flutter Widget Preview | `widgetPreview.ts`, `widgetPreviewDtd.ts` | 官方 CLI 适配；本次修复进程生命周期差异 |
| Flutter Daemon、设备发现、运行/热重载 | 无对应完整集成 | 未移植 |
| Dart Debug Adapter / DAP、断点、变量、单步 | 无 DAP Host / Debug Adapter 集成 | 未移植；Acode 当前项目架构没有可直接复用的 VS Code Debug API |
| DevTools、Widget Inspector、Property Editor | 仅有 Widget Preview 的可选 DevTools 地址传递 | 未完成；没有 DevTools 服务生命周期、页面路由和 Inspector 集成 |
| Test Explorer、测试运行状态树、覆盖率 | 仅有测试 CodeLens/导航和普通命令终端 | 部分移植；没有完整测试控制器、结果树和覆盖率 UI |
| VS Code Webview、Beside-editor、命令/上下文菜单贡献点 | Acode Sidebar Apps、Commands、iframe | 平台适配；VS Code 专属 UI/认证机制不适用 |

### Widget Preview SDK identity, SAF package-config reads, and DTD reconnect parity — 0.1.237
Widget Preview now fails closed if the Flutter SDK cannot be resolved, rather than starting a potentially incompatible PATH `dart`/`flutter` pair. It also selects the DTD handshake client by the active document's Analysis Server lifecycle/session identity, avoiding an arbitrary first-client selection in multi-workspace Acode states.

The previous SDK discovery passed an Acode SAF `content://` URI to `new URL(relativePackageUri, baseUri)`. Dart `package_config.json` entries use file URI references; resolving them against a `content://` base returns a `content://` URI and the SDK resolver rejects it. A second failure was treating Acode SAF `exists()` as proof that a Flutter SDK under Termux's `/usr` prefix does not exist, even though the path is accessible to Termux processes. The resolver now canonicalizes the package-config URI to its real file path and defers executable validation to DSTerm's realpath-constrained `isExecutable()`.

The DTD process and Flutter CLI derive their commands from the Flutter SDK owning the active package. The Analysis Server now reads `.dart_tool/package_config.json` through the exact child document URL returned by Acode's SAF directory listing, rather than synthesizing a `content://` URI and relying on `exists()` (which is not reliable for synthesized SAF document URIs). It reuses the same package-config reader and SDK URI resolver as project inspection. DTD reconnect also follows Dart-Code's LanguageClient `Running` lifecycle rather than waiting for workspace initial analysis.

## 本轮确认并修复的问题

### Widget Preview 生命周期与上游不一致

Dart-Code 的 `FlutterWidgetPreviewServer` 不以固定启动秒数判定失败。它以 `widget_preview.started` 作为 URL 就绪事件，并在进程 error/exit/close 时拒绝等待中的 URL Promise；`widget_preview.initializing` 中的 PID 会进入 `additionalPidsToTerminate`，在销毁时一并清理。

此前 Acode 移植额外设置了 90 秒启动计时器。Termux 上 Flutter Web 首次编译或大型工程构建超过 90 秒是合理情况，这个计时器会把仍在正常工作的 Flutter CLI 错判为启动失败。此前机器协议解析也忽略了 `widget_preview.initializing`，没有将子进程 PID 纳入清理。

0.1.233 修复：
- 移除固定 90 秒失败门槛，等待 Flutter 官方 `widget_preview.started` 事件或真实进程/传输失败。
- 记录并去重 `widget_preview.initializing` 子进程 PID。
- 清理时调用 DSTerm 现有的 `terminateWidgetPreviewProcess`，由 Termux 侧重新检查 PID 命令行后再发送 TERM；随后终止受插件管理的父进程组。
- 更新 README 和架构说明，明确当前采用 managed-process API；历史 PTY / readiness RPC 描述不再作为当前实现说明。

## 仍未完成的完整移植工作

下列内容是实质功能缺口，不应通过文档宣称已完成：
1. Flutter Daemon 会话管理：设备枚举、目标选择、run、hot reload/restart、日志和进程状态。
2. DAP：确认 Acode 可用的 Debug Adapter Host/协议扩展点，再实现 Dart Debug Adapter 到 Termux 进程的安全传输、断点和调试控制。
3. DevTools：服务发现/启动/停止、浏览器或 iframe 路由、Widget Inspector 与性能工具。
4. 测试体验：测试发现、测试树、运行/调试状态、结果/失败导航和覆盖率。
5. SDK 与项目管理：SDK 下载/切换、Flutter 项目创建、更多 Dart-Code 命令与设置语义。
6. 更完整的 Dart-Code 行为兼容性回归：对每个已移植模块逐一对照上游生命周期、错误路径、取消、并发、缓存失效和资源释放。

这些项目需要按各自协议边界分阶段实现。尤其 DAP 和 Flutter Daemon 不应与 LSP 复用同一条消息通道；它们必须拥有独立的协议适配、进程所有权和取消/重连逻辑。

## 验证边界

本次通过 GitHub 源码、上游 Dart-Code 源码和上下游调用链进行静态审计。没有连接 Android 实机、没有运行 Acode、DSTerm、Flutter Web 构建或 Widget Preview，也没有执行 TypeScript 构建。因此，本次修复不能被描述为实机验证通过。合并后的 CI/build 和设备回归仍需确认。
