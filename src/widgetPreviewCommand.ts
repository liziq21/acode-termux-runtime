type CommandsApi = {
  addCommand(descriptor: {
    name: string;
    description: string;
    requiresView: false;
    exec: () => boolean | void;
  }): unknown;
  removeCommand(name: string): void;
};

type Logger = {
  info(scope: string, ...values: unknown[]): void;
  warn(scope: string, ...values: unknown[]): void;
};

export const SHOW_WIDGET_PREVIEW_COMMAND = "flutter.showWidgetPreview";

/**
 * Registers the workspace-level Widget Preview command independently from
 * the sidebar UI. Acode's external commands require an EditorView by default;
 * this command deliberately does not, because it opens a preview surface.
 */
export function registerWidgetPreviewCommand(
  execute: () => boolean | void,
  logger: Logger,
): () => void {
  let commands: CommandsApi;
  try {
    commands = acode.require("commands") as CommandsApi;
  } catch (error) {
    logger.warn("widget-preview", "Acode Commands API could not be loaded", error);
    return () => undefined;
  }

  if (typeof commands?.addCommand !== "function" ||
      typeof commands?.removeCommand !== "function") {
    logger.warn("widget-preview", "Acode Commands API is unavailable; Widget Preview command was not registered");
    return () => undefined;
  }

  try {
    const registered = commands.addCommand({
      name: SHOW_WIDGET_PREVIEW_COMMAND,
      description: "Flutter: Show Widget Preview",
      requiresView: false,
      exec: () => execute(),
    });
    if (!registered) {
      logger.warn("widget-preview", "Acode rejected the Flutter Widget Preview command registration");
      return () => undefined;
    }
    logger.info("widget-preview", "registered Acode command", {
      name: SHOW_WIDGET_PREVIEW_COMMAND,
    });
  } catch (error) {
    logger.warn("widget-preview", "could not register Flutter Widget Preview command", error);
    return () => undefined;
  }

  return () => {
    try {
      commands.removeCommand(SHOW_WIDGET_PREVIEW_COMMAND);
      logger.info("widget-preview", "unregistered Acode command", {
        name: SHOW_WIDGET_PREVIEW_COMMAND,
      });
    } catch (error) {
      logger.warn("widget-preview", "could not unregister Flutter Widget Preview command", error);
    }
  };
}
