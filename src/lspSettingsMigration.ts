const DART_SERVER_ID = "dart-termux";
const MIGRATION_SETTINGS_KEY = "liziq.termux-runtime";

type AcodeSettingsApi = {
  value: object;
  get: (...args: any[]) => unknown;
  update: (values: Record<string, unknown>, showToast?: boolean) => Promise<void>;
};

type LspSettings = {
  [key: string]: unknown;
  servers?: Record<string, Record<string, any>>;
};

type MigrationState = {
  inlayHintsMigrationV1?: boolean;
  [key: string]: unknown;
};

/**
 * One-time migration for Acode's persisted per-server Inlay Hints override.
 * A saved false override takes precedence over the plugin manifest. This
 * changes only this server's inlayHints flag and leaves later user changes
 * untouched by recording a plugin-scoped migration marker.
 */
export async function migrateLegacyInlayHintsSetting(
  settings: AcodeSettingsApi,
): Promise<string> {
  const values = settings.value as Record<string, unknown>;
  const state = (values[MIGRATION_SETTINGS_KEY] || {}) as MigrationState;
  if (state.inlayHintsMigrationV1 === true) {
    return "Inlay Hints settings migration already completed; later user preference preserved.";
  }

  const lsp = (settings.get("lsp") || {}) as LspSettings;
  const servers = lsp.servers || {};
  const serverOverride = servers[DART_SERVER_ID] || {};
  const clientConfig = serverOverride.clientConfig || {};
  const builtinExtensions = clientConfig.builtinExtensions || {};

  // Acode Settings.update only updates top-level keys already present in
  // settings.value. Register the plugin-owned marker key before persisting it.
  (settings.value as Record<string, unknown>)[MIGRATION_SETTINGS_KEY] = {
    ...state,
    inlayHintsMigrationV1: true,
  };

  await settings.update({
    lsp: {
      ...lsp,
      servers: {
        ...servers,
        [DART_SERVER_ID]: {
          ...serverOverride,
          clientConfig: {
            ...clientConfig,
            builtinExtensions: {
              ...builtinExtensions,
              inlayHints: true,
            },
          },
        },
      },
    },
    [MIGRATION_SETTINGS_KEY]: {
      ...state,
      inlayHintsMigrationV1: true,
    },
  }, false);

  return "Migrated the saved Acode override: Termux Dart Inlay Hints enabled once.";
}
