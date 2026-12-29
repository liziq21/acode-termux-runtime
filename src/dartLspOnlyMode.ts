/**
 * Replace Acode's Dart syntax parser with an empty CodeMirror language
 * extension while preserving the canonical "dart" language name. LSP
 * Semantic Tokens then become the sole source of Dart syntax colors.
 */
type EditorLanguageMode = {
  name: string;
  extensions: string;
  caption: string;
  aliases?: string[];
  filenameMatchers?: RegExp[];
  formatAs?: string | null;
  getExtension?: () => any;
};

type EditorLanguagesApi = {
  get(name: string): EditorLanguageMode | null;
  register(
    name: string,
    extensions: string | string[],
    caption?: string,
    loader?: () => any,
    options?: { aliases?: string[]; filenameMatchers?: RegExp[]; formatAs?: string },
  ): void;
  unregister(name: string): void;
};

let restoreMode: (() => void) | null = null;
let emptyDartLanguageExtension: any = null;

function createEmptyDartLanguageExtension(): any {
  if (emptyDartLanguageExtension) return emptyDartLanguageExtension;
  const language = (globalThis as any).acode?.require?.("@codemirror/language");
  if (!language?.StreamLanguage?.define || !language?.LanguageSupport) {
    throw new Error("Acode's shared @codemirror/language module does not expose StreamLanguage and LanguageSupport");
  }
  // A language facet without token tags satisfies Acode's language lifecycle
  // while producing no syntax colors. Semantic Token decorations own colors.
  const parser = language.StreamLanguage.define({
    token: () => null,
  });
  emptyDartLanguageExtension = new language.LanguageSupport(parser);
  return emptyDartLanguageExtension;
}

function reapplyModeToOpenDartFiles(manager: any): void {
  const files: any[] = Array.isArray(manager?.files) ? manager.files : [];
  for (const file of files) {
    const name = String(file?.filename ?? file?.name ?? file?.uri ?? "");
    if (!/\.dart(?:$|[?#])/i.test(name)) continue;
    try {
      file.setMode?.("dart", { recommend: false });
    } catch (error) {
      console.warn("[Termux Runtime] Could not reapply Dart language mode", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

export function startDartLspOnlyMode(): () => void {
  if (restoreMode) return () => restoreMode?.();

  let languages: EditorLanguagesApi;
  try {
    languages = (globalThis as any).acode?.require?.("editorLanguages");
  } catch (error) {
    console.error("[Termux Runtime] Acode editorLanguages API is unavailable; cannot disable native Dart syntax highlighting", error);
    return () => {};
  }

  if (!languages?.register || !languages?.get || !languages?.unregister) {
    console.error("[Termux Runtime] Acode editorLanguages API is incomplete; cannot enable LSP-only Dart highlighting");
    return () => {};
  }

  const original = languages.get("dart") ?? languages.get("Dart");
  const originalSnapshot = original ? {
    name: original.name,
    extensions: original.extensions,
    caption: original.caption,
    aliases: [...(original.aliases ?? [])],
    filenameMatchers: [...(original.filenameMatchers ?? [])],
    formatAs: original.formatAs ?? undefined,
    loader: original.getExtension?.() ?? null,
  } : null;

  // Acode's modelist lets later registrations take precedence. Keeping the
  // name "dart" ensures its LSP resolver still selects the Dart server.
  languages.register(
    "dart",
    ["dart"],
    "Dart (LSP Semantic Tokens)",
    createEmptyDartLanguageExtension,
  );
  const manager = (globalThis as any).editorManager;
  reapplyModeToOpenDartFiles(manager);
  console.info("[Termux Runtime] Native Dart syntax highlighting disabled; LSP Semantic Tokens are the primary highlighter", {
    previousModeFound: !!originalSnapshot,
    languageId: "dart",
  });

  let stopped = false;
  const restore = (): void => {
    if (stopped) return;
    stopped = true;
    try {
      languages.unregister("dart");
      if (originalSnapshot) {
        languages.register(
          originalSnapshot.name,
          originalSnapshot.extensions,
          originalSnapshot.caption,
          originalSnapshot.loader ?? undefined,
          {
            aliases: originalSnapshot.aliases,
            filenameMatchers: originalSnapshot.filenameMatchers,
            ...(originalSnapshot.formatAs ? { formatAs: originalSnapshot.formatAs } : {}),
          },
        );
      }
      reapplyModeToOpenDartFiles(manager);
      console.info("[Termux Runtime] Restored Acode's original Dart syntax mode");
    } catch (error) {
      console.error("[Termux Runtime] Could not restore Acode's original Dart syntax mode", error);
    }
    if (restoreMode === restore) restoreMode = null;
  };
  restoreMode = restore;
  return restore;
}
