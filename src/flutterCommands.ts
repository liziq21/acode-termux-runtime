import { getTermuxPathForUri, isActiveDartEditorDocument } from "./termuxRuntime";
import { openDstermTerminal, type DstermTerminalSettings } from "./dstermTerminal";

type CommandsApi = {
  addCommand(descriptor: { name: string; description: string; exec: (view: any) => boolean | void }): void;
  removeCommand(name: string): void;
};
type Logger = {
  info(scope: string, ...values: unknown[]): void;
  warn(scope: string, ...values: unknown[]): void;
  error(scope: string, ...values: unknown[]): void;
};

const PUB_GET_COMMAND = "termuxRuntime.pubGetPackages";
const PUB_UPGRADE_COMMAND = "termuxRuntime.pubUpgradePackages";
const PUB_OUTDATED_COMMAND = "termuxRuntime.pubOutdatedPackages";
const DOCTOR_COMMAND = "termuxRuntime.flutterDoctor";

function activeProjectDirectory(): string | null {
  const manager = (globalThis as any).editorManager;
  const file = manager?.activePane?.activeFile ?? manager?.activeFile;
  const uri = file?.uri ?? file?.file?.uri ?? file?.fileUri;
  if (typeof uri !== "string") return null;
  const path = getTermuxPathForUri(uri);
  if (!path || !path.startsWith("/")) return null;
  return path.slice(0, Math.max(1, path.lastIndexOf("/")));
}

function shellQuote(value: string): string {
  // Fish single-quoted strings only interpret backslash and quote escapes.
  return "'" + value.replace(/\\/g, "\\\\").replace(/'/g, "\\'") + "'";
}

export function registerFlutterCommands(
  logger: Logger,
  getTerminalSettings: () => DstermTerminalSettings,
): () => void {
  const commands = acode.require("commands") as CommandsApi;
  if (typeof commands?.addCommand !== "function" || typeof commands?.removeCommand !== "function") {
    throw new Error("Acode Commands API is unavailable; cannot register Dart/Flutter commands.");
  }

  const run = async (kind: "pubGet" | "pubUpgrade" | "pubOutdated" | "doctor"): Promise<boolean> => {
    if (!isActiveDartEditorDocument()) {
      acode.require("toast")("请先打开一个已连接 Termux Runtime 的 Dart / Flutter 文件。", 3500);
      return false;
    }
    const directory = activeProjectDirectory();
    if (!directory) {
      acode.require("toast")("无法解析当前文件对应的 Termux 路径。", 5000);
      return false;
    }

    const command = kind === "doctor"
      ? "if command -q flutter; flutter doctor -v; else; echo 'Flutter SDK was not found on PATH'; end"
      : [
          "set project_dir " + shellQuote(directory),
          'while test "$project_dir" != /; and not test -f "$project_dir/pubspec.yaml"',
          '  set project_dir (dirname -- "$project_dir")',
          "end",
          'if not test -f "$project_dir/pubspec.yaml"',
          "  echo 'Could not find pubspec.yaml in the current directory or its parents'",
          "else",
          '  cd "$project_dir"; or exit 1',
          // Flutter is selected only when the package declares the Flutter SDK.
          // A pure Dart package always uses the Dart SDK even when Flutter is installed.
          "  set pub_tool dart",
          "  if grep -Eq '^[[:space:]]{2}flutter:[[:space:]]*$' pubspec.yaml; and grep -Eq '^[[:space:]]{4}sdk:[[:space:]]*flutter[[:space:]]*$' pubspec.yaml",
          "    if command -q flutter; set pub_tool flutter; else; echo 'Flutter project detected, but Flutter SDK is not on PATH'; exit 127; end",
          "  end",
          kind === "pubGet" ? '  $pub_tool pub get' :
            kind === "pubUpgrade" ? '  $pub_tool pub upgrade' :
              '  $pub_tool pub outdated',
          "end",
        ].join("; ");

    try {
      const operation = kind === "doctor" ? "Flutter Doctor" :
        kind === "pubGet" ? "Pub Get" :
          kind === "pubUpgrade" ? "Pub Upgrade" : "Pub Outdated";
      logger.info("pub", "starting " + operation, { directory });
      await openDstermTerminal(logger, directory, getTerminalSettings(), command);
      return true;
    } catch (error) {
      logger.error("pub", "could not open Dart/Flutter command terminal", error);
      acode.require("toast")("无法启动命令： " + (error instanceof Error ? error.message : String(error)), 7000);
      return false;
    }
  };

  commands.addCommand({
    name: PUB_GET_COMMAND,
    description: "Pub: Get Packages",
    exec: () => { void run("pubGet"); return true; },
  });
  commands.addCommand({
    name: PUB_UPGRADE_COMMAND,
    description: "Pub: Upgrade Packages",
    exec: () => { void run("pubUpgrade"); return true; },
  });
  commands.addCommand({
    name: PUB_OUTDATED_COMMAND,
    description: "Pub: Check Outdated Packages",
    exec: () => { void run("pubOutdated"); return true; },
  });
  commands.addCommand({
    name: DOCTOR_COMMAND,
    description: "Flutter: Run Flutter Doctor",
    exec: () => { void run("doctor"); return true; },
  });

  return () => {
    for (const name of [PUB_GET_COMMAND, PUB_UPGRADE_COMMAND, PUB_OUTDATED_COMMAND, DOCTOR_COMMAND]) {
      try { commands.removeCommand(name); }
      catch (error) { logger.warn("pub", "could not unregister Dart/Flutter command", { name, error }); }
    }
  };
}
