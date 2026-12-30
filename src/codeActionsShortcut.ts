import { isActiveDartEditorDocument } from "./termuxRuntime";

const COMMAND_NAME = "termuxRuntime.showCodeActions";

type CommandsApi = {
  addCommand(descriptor: {
    name: string;
    description: string;
    exec: (view: any) => boolean | void;
  }): void;
  removeCommand(name: string): void;
};

type SelectionMenuItem = { id?: string; onclick?: () => unknown };
type EditorViewLike = { state?: unknown; destroyed?: boolean };

function openCodeActions(
  providedView: EditorViewLike | null | undefined,
  selectionMenu: (options: {
    view: EditorViewLike;
    codeActionsAvailable: boolean;
    lspActionsAvailable: boolean;
  }) => SelectionMenuItem[],
): boolean {
  const manager = (globalThis as any).editorManager;
  const view = providedView?.state ? providedView : manager?.editor;
  if (!isActiveDartEditorDocument() || !view?.state || view.destroyed) {
    const toast = acode.require("toast") as (
      message: string,
      duration?: number,
    ) => void;
    toast("请先打开并激活一个已连接 Termux Runtime 的 Dart 文件。", 3500);
    return false;
  }

  try {
    const item = selectionMenu({
      view,
      codeActionsAvailable: true,
      lspActionsAvailable: false,
    }).find(candidate => candidate.id === "code-actions");

    if (typeof item?.onclick !== "function") {
      console.warn(
        "[Termux Runtime] Acode did not provide its native Code Actions menu item",
      );
      return false;
    }

    void Promise.resolve(item.onclick()).catch(error => {
      console.error(
        "[Termux Runtime] Native Code Actions menu failed",
        error,
      );
    });
    return true;
  } catch (error) {
    console.error("[Termux Runtime] Could not open native Code Actions", error);
    return false;
  }
}

export function registerCodeActionsCommand(): () => void {
  const commands = acode.require("commands") as CommandsApi;
  const selectionMenu = acode.require("selectionMenu") as unknown as
    | ((
        options: {
          view: EditorViewLike;
          codeActionsAvailable: boolean;
          lspActionsAvailable: boolean;
        },
      ) => SelectionMenuItem[])
    | undefined;

  if (
    typeof commands?.addCommand !== "function" ||
    typeof commands?.removeCommand !== "function"
  ) {
    throw new Error(
      "Acode Commands API is unavailable; cannot register the Code Actions command.",
    );
  }
  if (typeof selectionMenu !== "function") {
    throw new Error(
      "Acode native Selection Menu API is unavailable; cannot open native Code Actions.",
    );
  }

  commands.addCommand({
    name: COMMAND_NAME,
    description: "Show Dart Code Actions (Quick Fixes and Refactorings)",
    exec: view => openCodeActions(view, selectionMenu),
  });

  console.info(
    "[Termux Runtime] Registered the native Code Actions command; " +
      "keyboard bindings are managed by Acode",
    { command: COMMAND_NAME },
  );

  return () => {
    try {
      commands.removeCommand(COMMAND_NAME);
    } catch (error) {
      console.warn(
        "[Termux Runtime] Could not unregister Code Actions command",
        error,
      );
    }
  };
}
