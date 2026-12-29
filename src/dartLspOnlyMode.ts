/**
 * Replace Acode's Dart syntax parser with an empty CodeMirror language
 * extension while preserving the canonical "dart" language name. LSP
 * Semantic Tokens then become the sole source of Dart syntax colors.
 *
 * Acode caches language extensions per EditorFile. Its current language
 * signature contains the mode name and editor-extension signature, but not
 * the language-loader identity. Re-registering a mode under the same name
 * therefore does not invalidate an already-cached parser by itself.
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

type EditorManagerApi = {
  files?: any[];
  activeFile?: any;
  activePane?: { activeFile?: any; editor?: any } | null;
  editor?: any;
  reapplyActiveFile?: () => void;
  on?: (event: string, listener: (file: any) => void) => void;
  off?: (event: string, listener: (file: any) => void) => void;
};

let restoreMode: (() => void) | null = null;
let emptyDartLanguageExtension: any = null;

function createEmptyDartLanguageExtension(): any {
  if (emptyDartLanguageExtension) return emptyDartLanguageExtension;
  const language = (globalThis as any).acode?.require?.("@codemirror/language");
  if (!language?.StreamLanguage?.define || !language?.LanguageSupport) {
    throw new Error("Acode's shared @codemirror/language module does not expose StreamLanguage and LanguageSupport");
  }
  // Keep a language facet so Acode's language lifecycle remains stable, but
  // emit no token tags. The LSP Semantic Tokens renderer owns foregrounds.
  const parser = language.StreamLanguage.define({
    token: () => null,
  });
  emptyDartLanguageExtension = new language.LanguageSupport(parser);
  return emptyDartLanguageExtension;
}

function isDartFile(file: any): boolean {
  if (!file || file.type !== "editor") return false;
  const name = String(file.filename ?? file.name ?? file.uri ?? "");
  return /\.dart(?:$|[?#])/i.test(name);
}

/**
 * Invalidate Acode's per-file language caches after changing a loader without
 * changing the mode name. These fields are Acode's current CodeMirror cache
 * bookkeeping; without clearing the language signature, shouldApplyLanguage
 * can incorrectly reuse the old Dart parser.
 */
function invalidateCachedLanguage(file: any): void {
  file.__cmLanguageSignature = null;
  file.__cmLanguageReady = false;
  file.__cmCachedLanguageExtension = null;
  file.__cmCachedLanguageSignature = null;
  file.__cmLastLanguage = null;
  // A preload may still be resolving the original parser. It must not be
  // consumed when Acode next applies this file's replacement language.
  file.__cmPreloadedLanguage = null;
}

function applyDartMode(file: any, loader: () => any): boolean {
  if (!isDartFile(file) || typeof file.setMode !== "function") return false;
  const alreadyUsingLoader =
    String(file.currentMode ?? "").toLowerCase() === "dart" &&
    file.currentLanguageExtension === loader;
  if (alreadyUsingLoader) return false;

  file.setMode("dart", { recommend: false });
  // setMode updates currentLanguageExtension and clears the extension cache,
  // but Acode's shouldApplyLanguage also checks this separate signature.
  invalidateCachedLanguage(file);
  return true;
}

function reapplyActiveDartFile(manager: EditorManagerApi, expectedFileId?: unknown): boolean {
  const activeFile = manager.activeFile;
  const activePaneFile = manager.activePane?.activeFile;
  if (!isDartFile(activeFile) ||
      (expectedFileId != null && activeFile.id !== expectedFileId) ||
      (activePaneFile && activePaneFile.id !== activeFile.id) ||
      activeFile.loaded !== true || activeFile.loading) {
    return false;
  }

  const editor = manager.editor;
  const sessionProxy = activeFile.session;
  const savedSession = sessionProxy?.__rawState ?? sessionProxy;
  // Acode can update activeFile before it has applied that file's EditorState
  // to the view. reapplyActiveFile() snapshots editor.state into activeFile
  // before rebuilding it, so calling it during this gap would overwrite the
  // newly selected file's session with the previous tab's document.
  if (!editor?.state?.doc || !savedSession?.doc ||
      editor.state.doc !== savedSession.doc) {
    return false;
  }

  if (typeof manager.reapplyActiveFile === "function") {
    manager.reapplyActiveFile();
    return true;
  }
  console.warn("[Termux Runtime] Acode cannot immediately reapply the active Dart language mode; it will take effect on the next file switch");
  return false;
}

function scheduleActiveDartReapply(manager: EditorManagerApi, expectedFileId?: unknown): void {
  const timers: ReturnType<typeof setTimeout>[] = [];
  for (const delay of [0, 100, 300, 800]) {
    timers.push(setTimeout(() => {
      if (reapplyActiveDartFile(manager, expectedFileId)) {
        for (const timer of timers) clearTimeout(timer);
      }
    }, delay));
  }
}

function reapplyModeToOpenDartFiles(
  manager: EditorManagerApi,
  loader: () => any,
): number {
  const files: any[] = Array.isArray(manager?.files) ? manager.files : [];
  let changed = 0;
  for (const file of files) {
    if (!isDartFile(file)) continue;
    try {
      if (applyDartMode(file, loader)) changed++;
    } catch (error) {
      console.warn("[Termux Runtime] Could not reapply Dart language mode", {
        fileId: file?.id ?? null,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return changed;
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

  const manager = (globalThis as any).editorManager as EditorManagerApi | undefined;
  if (!manager) {
    console.error("[Termux Runtime] Acode editorManager is unavailable; cannot invalidate cached Dart language states");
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

  languages.register(
    "dart",
    ["dart"],
    "Dart (LSP Semantic Tokens)",
    createEmptyDartLanguageExtension,
  );

  const changedFiles = reapplyModeToOpenDartFiles(manager, createEmptyDartLanguageExtension);
  // Rebuild only the active Dart editor. Inactive files retain their document,
  // selection, and scroll state and will receive the replacement on next tab
  // activation because their language signatures were invalidated.
  scheduleActiveDartReapply(manager, manager.activeFile?.id);

  const onSwitchFile = (file: any): void => {
    if (!isDartFile(file)) return;
    const modeChanged = applyDartMode(file, createEmptyDartLanguageExtension);
    if (modeChanged || file.__cmLanguageSignature == null || file.__cmLanguageReady === false) {
      scheduleActiveDartReapply(manager, file.id);
    }
  };
  const onFileLoaded = (file: any): void => {
    if (!isDartFile(file)) return;
    const modeChanged = applyDartMode(file, createEmptyDartLanguageExtension);
    if (modeChanged || file.__cmLanguageSignature == null || file.__cmLanguageReady === false) {
      scheduleActiveDartReapply(manager, file.id);
    }
  };
  manager.on?.("switch-file", onSwitchFile);
  manager.on?.("file-loaded", onFileLoaded);

  console.info("[Termux Runtime] Native Dart syntax highlighting disabled; LSP Semantic Tokens are the primary highlighter", {
    previousModeFound: !!originalSnapshot,
    languageId: "dart",
    invalidatedOpenDartFiles: changedFiles,
  });

  let stopped = false;
  const restore = (): void => {
    if (stopped) return;
    stopped = true;
    manager.off?.("switch-file", onSwitchFile);
    manager.off?.("file-loaded", onFileLoaded);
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
        reapplyModeToOpenDartFiles(manager, originalSnapshot.loader ?? (() => []));
        scheduleActiveDartReapply(manager, manager.activeFile?.id);
      }
      console.info("[Termux Runtime] Restored Acode's original Dart syntax mode");
    } catch (error) {
      console.error("[Termux Runtime] Could not restore Acode's original Dart syntax mode", error);
    }
    if (restoreMode === restore) restoreMode = null;
  };

  restoreMode = restore;
  return restore;
}
