import { isActiveDartEditorDocument } from "./termuxRuntime";

const COMMAND_NAME = "termuxRuntime.showCodeActions";
const DEFAULT_SHORTCUT = "Ctrl + Shift + K";

type CommandsApi = {
  addCommand(descriptor: { name: string; description: string; exec: (view: any) => boolean | void }): void;
  removeCommand(name: string): void;
};

type SelectionMenuItem = { id?: string; onclick?: () => unknown };
type EditorViewLike = { state?: unknown; contentDOM?: HTMLElement; destroyed?: boolean };

function openCodeActions(providedView: EditorViewLike | null | undefined, selectionMenu: (options: {
  view: EditorViewLike; codeActionsAvailable: boolean; lspActionsAvailable: boolean;
}) => SelectionMenuItem[]): boolean {
  const manager = (globalThis as any).editorManager;
  const view = providedView?.state ? providedView : manager?.editor;
  if (!isActiveDartEditorDocument() || !view?.state || view.destroyed) {
    const toast = acode.require("toast") as ((message: string, duration?: number) => void);
    toast("请先打开并激活一个已连接 Termux Runtime 的 Dart 文件。", 3500);
    return false;
  }
  try {
    const item = selectionMenu({ view, codeActionsAvailable: true, lspActionsAvailable: false })
      .find(candidate => candidate.id === "code-actions");
    if (typeof item?.onclick !== "function") {
      console.warn("[Termux Runtime] Acode did not provide its native Code Actions menu item");
      return false;
    }
    void Promise.resolve(item.onclick()).catch(error => {
      console.error("[Termux Runtime] Native Code Actions menu failed", error);
    });
    return true;
  } catch (error) {
    console.error("[Termux Runtime] Could not open native Code Actions", error);
    return false;
  }
}

function matchesShortcut(event: KeyboardEvent): boolean {
  const key = event.key.toLowerCase();
  // Acode QuickTools forwards modified character keys to contentDOM, but
  // Enter is handled by its hidden input and never reaches the editor.
  return (key === "k" || key === "enter") && event.ctrlKey && event.shiftKey &&
    !event.altKey && !event.metaKey && !event.repeat;
}

export function registerCodeActionsShortcut(): () => void {
  const commands = acode.require("commands") as CommandsApi;
  const selectionMenu = acode.require("selectionMenu") as unknown as
    ((options: { view: EditorViewLike; codeActionsAvailable: boolean; lspActionsAvailable: boolean }) => SelectionMenuItem[]) | undefined;
  if (typeof commands?.addCommand !== "function" || typeof commands?.removeCommand !== "function") {
    throw new Error("Acode Commands API is unavailable; cannot register the Code Actions command.");
  }
  if (typeof selectionMenu !== "function") {
    throw new Error("Acode native Selection Menu API is unavailable; cannot open native Code Actions.");
  }

  const execute = (view?: EditorViewLike): boolean => openCodeActions(view, selectionMenu);
  commands.addCommand({
    name: COMMAND_NAME,
    description: "Show Dart Code Actions (Quick Fixes and Refactorings)",
    exec: execute,
  });

  let boundContentDom: HTMLElement | null = null;
  const handleKeyDown = (event: KeyboardEvent): void => {
    if (!matchesShortcut(event)) return;
    const view = (globalThis as any).editorManager?.editor as EditorViewLike | undefined;
    const contentDom = view?.contentDOM;
    const target = event.target;
    if (!contentDom || !(target instanceof Node) ||
        (target !== contentDom && !contentDom.contains(target))) return;

    event.preventDefault();
    event.stopImmediatePropagation();
    execute(view);
  };
  const syncEditorListener = (): void => {
    const view = (globalThis as any).editorManager?.editor as EditorViewLike | undefined;
    const nextContentDom = view?.contentDOM ?? null;
    if (nextContentDom === boundContentDom) return;
    boundContentDom?.removeEventListener("keydown", handleKeyDown, true);
    boundContentDom = nextContentDom;
    boundContentDom?.addEventListener("keydown", handleKeyDown, true);
  };

  document.addEventListener("keydown", handleKeyDown, true);
  document.addEventListener("focusin", syncEditorListener, true);
  syncEditorListener();

  console.info("[Termux Runtime] Registered Code Actions command and Android shortcut", {
    command: COMMAND_NAME, defaultShortcut: DEFAULT_SHORTCUT,
    bindingMode: "capture-phase keyboard events",
  });

  return () => {
    document.removeEventListener("keydown", handleKeyDown, true);
    document.removeEventListener("focusin", syncEditorListener, true);
    boundContentDom?.removeEventListener("keydown", handleKeyDown, true);
    boundContentDom = null;
    try { commands.removeCommand(COMMAND_NAME); }
    catch (error) { console.warn("[Termux Runtime] Could not unregister Code Actions command", error); }
  };
}
