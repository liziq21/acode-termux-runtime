import type { DebugConsole } from "./debugConsole";
import { getTermuxPathForUri } from "./termuxRuntime";
import { DstermClient, getDstermRuntimeOptions } from "./dstermClient";
import { getAccessibleTermuxRoots, getEntryName, getEntryUrl } from "./projectDiscovery";

type Fs = (url: string) => Promise<{ readFile(encoding?: string): Promise<string | ArrayBuffer>; lsDir?(): Promise<any[]> }>;
type Ref = { from: number; to: number; kind: "Icons" | "Symbols"; family: string; codepoint: number; name: string };
type FontRecord = { family: string; data: ArrayBuffer };
type CM = { StateField: any; StateEffect: any; Decoration: any; EditorView: any; Compartment: any; };
const SERVER_ID = "dart-termux";
const MAX_SCAN_CHARS = 250_000;
const DEBOUNCE_MS = 180;
const PACKAGE_CONFIG_FOUND_TTL_MS = 30_000;
const PACKAGE_CONFIG_MISSING_TTL_MS = 8_000;
let enabled = true;
let inlineEnabled = false;
let stopped = false;
let manager: any;
let fs: Fs | null = null;
let runtimeClient: DstermClient | null = null;
let runtimeClientKey = "";
let logs: DebugConsole;
let cm: CM;
let fontFaces: FontFace[] = [];
let packageFonts = new Map<string, string>();
let builtins = new Map<string, number>();
let symbols = new Map<string, { codepoint: number; family: string }>();
let lookupKey = "";
let refreshGeneration = 0;

function text(value: string | ArrayBuffer): string {
  return typeof value === "string" ? value : new TextDecoder().decode(value);
}
function pathDir(path: string): string { const i = path.lastIndexOf("/"); return i > 0 ? path.slice(0, i) : "/"; }
function normalize(path: string): string {
  const parts: string[] = [];
  for (const part of path.split("/")) { if (!part || part === ".") continue; if (part === "..") parts.pop(); else parts.push(part); }
  return "/" + parts.join("/");
}
const resolvedUris = new Map<string, string>();
const resolvingUris = new Map<string, Promise<string | null>>();
type PackageConfigResult = { path: string; packages: Array<{ name: string; rootUri: string }> } | null;
const packageConfigCache = new Map<string, { expiresAt: number; result: PackageConfigResult }>();
function isTermuxPrivatePath(path: string): boolean {
  const normalized = normalize(path);
  return normalized === "/data/data/com.termux/files" ||
    normalized.startsWith("/data/data/com.termux/files/");
}
function getRuntimeClient(): DstermClient | null {
  const options = getDstermRuntimeOptions();
  if (!options) { runtimeClient = null; runtimeClientKey = ""; return null; }
  const key = [options.baseUrl, options.token ?? "", !!options.allowUnauthenticated, !!options.allowTokenLoggingRisk].join("|");
  if (!runtimeClient || key !== runtimeClientKey) {
    runtimeClient = new DstermClient(options);
    runtimeClientKey = key;
  }
  return runtimeClient;
}
function describeError(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (error && typeof error === "object") {
    const value = error as Record<string, unknown>;
    return String(value.message ?? value.code ?? JSON.stringify(value));
  }
  return String(error);
}
/**
 * Resolve every path component using URLs returned by Acode's lsDir().
 * SAF document URIs must not be synthesized from a tree URI: Android's
 * DocumentsProvider grants access to the exact document IDs it returns.
 */
async function resolveFileUriInternal(path: string): Promise<string | null> {
  const target = normalize(path);
  const cached = resolvedUris.get(target);
  if (cached) return cached;
  const activeUri = manager?.activeFile?.uri;
  if (typeof activeUri !== "string" || !fs) return null;
  const addedFolders = ((globalThis as any).addedFolder ?? []) as Array<{ url: string }>;
  const roots = getAccessibleTermuxRoots(activeUri, addedFolders)
    .filter(root => target === normalize(root.path) ||
      target.startsWith(normalize(root.path).replace(/\/$/, "") + "/"))
    .sort((a, b) => b.path.length - a.path.length);
  for (const root of roots) {
    let currentPath = normalize(root.path);
    let currentUri = root.uri;
    if (currentPath === target) return currentUri;
    const relative = target.slice(currentPath.replace(/\/$/, "").length).split("/").filter(Boolean);
    let failed = false;
    for (const segment of relative) {
      const cachedChild = resolvedUris.get(currentPath + "/" + segment);
      if (cachedChild) {
        currentUri = cachedChild;
        currentPath = normalize(currentPath + "/" + segment);
        continue;
      }
      try {
        const entries = await (await fs(currentUri)).lsDir?.();
        if (!entries) { failed = true; break; }
        const entry = entries.find(item => getEntryName(item)?.toLowerCase() === segment.toLowerCase());
        const childUri = entry && getEntryUrl(entry);
        if (!entry || !childUri) { failed = true; break; }
        currentPath = normalize(currentPath + "/" + segment);
        currentUri = childUri;
        resolvedUris.set(currentPath, currentUri);
      } catch (error) {
        logs.warn("flutter-icons", "Could not traverse granted Termux directory", {
          directory: currentPath, segment, error: describeError(error),
        });
        failed = true;
        break;
      }
    }
    if (!failed && currentPath === target) {
      resolvedUris.set(target, currentUri);
      return currentUri;
    }
  }
  return null;
}
/** Coalesce concurrent SAF directory walks for the same target document. */
function resolveFileUri(path: string): Promise<string | null> {
  const target = normalize(path);
  const cached = resolvedUris.get(target);
  if (cached) return Promise.resolve(cached);
  const pending = resolvingUris.get(target);
  if (pending) return pending;
  const request = resolveFileUriInternal(target).finally(() => {
    if (resolvingUris.get(target) === request) resolvingUris.delete(target);
  });
  resolvingUris.set(target, request);
  return request;
}

async function readPath(path: string, encoding?: string): Promise<string | ArrayBuffer | null> {
  // Termux private HOME/PREFIX files are not necessarily visible through Acode SAF.
  // Reuse the authenticated DSTerm command channel without enabling /fs/*.
  const client = getRuntimeClient();
  if (client) {
    try {
      const bytes = await client.readRuntimeFile(path);
      if (encoding) return new TextDecoder().decode(bytes);
      return bytes.slice().buffer as ArrayBuffer;
    } catch (error) {
      const message = describeError(error);
      // Missing ancestor .dart_tool candidates are expected while walking up
      // from a Pub Workspace member; keep the console focused on real failures.
      const expectedMissingCandidate =
        message.includes("No such file or directory") ||
        message.includes("command exited 3") ||
        message.includes("__TR_FILE_ERROR__not_a_regular_file") ||
        message.includes("command exited 4");
      if (!expectedMissingCandidate) {
        logs.warn("flutter-icons", "Could not read Termux file through authenticated DSTerm runtime", {
          path, error: message,
        });
      }
    }
  }
  // Acode SAF cannot enumerate Termux's private HOME/PREFIX tree reliably.
  // Do not retry the same private path through SAF after the authenticated
  // runtime has already established that this candidate is absent.
  if (isTermuxPrivatePath(path) || !fs) return null;
  const uri = await resolveFileUri(path);
  if (!uri) {
    logs.warn("flutter-icons", "Could not resolve Termux file through granted Acode directory entries", {
      path, cachedUris: resolvedUris.size,
    });
    return null;
  }
  try {
    return await (await fs(uri)).readFile(encoding);
  } catch (error) {
    logs.warn("flutter-icons", "Could not read resolved Termux file through Acode filesystem", {
      path, uriScheme: (() => { try { return new URL(uri).protocol; } catch { return "invalid"; } })(),
      error: describeError(error),
    });
    return null;
  }
}
function parsePackageConfig(raw: string): Array<{ name: string; rootUri: string }> {
  try {
    const value = JSON.parse(raw);
    return Array.isArray(value?.packages) ? value.packages.filter((p: any) => typeof p?.name === "string" && typeof p?.rootUri === "string") : [];
  } catch { return []; }
}
function resolveRootUri(rootUri: string, configPath: string): string | null {
  try {
    if (rootUri.startsWith("file:")) return decodeURIComponent(new URL(rootUri).pathname);
    return normalize(pathDir(configPath) + "/" + decodeURIComponent(rootUri));
  } catch { return null; }
}
async function findPackageConfig(activePath: string): Promise<PackageConfigResult> {
  const cached = packageConfigCache.get(activePath);
  if (cached && cached.expiresAt > Date.now()) return cached.result;

  let dir = pathDir(activePath);
  let result: PackageConfigResult = null;
  for (let i = 0; i < 14; i++) {
    const configPath = dir + "/.dart_tool/package_config.json";
    const raw = await readPath(configPath, "utf-8");
    if (raw) {
      result = { path: configPath, packages: parsePackageConfig(text(raw)) };
      break;
    }
    const parent = pathDir(dir);
    if (parent === dir || parent === "/") break;
    dir = parent;
  }
  packageConfigCache.set(activePath, {
    expiresAt: Date.now() + (result ? PACKAGE_CONFIG_FOUND_TTL_MS : PACKAGE_CONFIG_MISSING_TTL_MS),
    result,
  });
  return result;
}
async function loadFont(family: string, path: string): Promise<boolean> {
  if (packageFonts.has(family)) return true;
  const data = await readPath(path);
  if (!(data instanceof ArrayBuffer) || data.byteLength < 1000) return false;
  try {
    const face = new FontFace("tr-" + family.replace(/[^a-z0-9]/gi, "-"), data);
    await face.load();
    document.fonts.add(face);
    fontFaces.push(face);
    packageFonts.set(family, face.family);
    return true;
  } catch { return false; }
}
async function loadMapsInternal(activeUri: string | null): Promise<void> {
  const activePath = typeof activeUri === "string" ? getTermuxPathForUri(activeUri) : null;
  if (!activePath) return;
  // Icon references are Dart syntax. Avoid probing the workspace filesystem
  // whenever the active editor is a JS/TS/other non-Dart file.
  if (!activePath.toLowerCase().endsWith(".dart")) return;
  const config = await findPackageConfig(activePath);
  if (!config) { logs.warn("flutter-icons", "Could not locate .dart_tool/package_config.json from active Dart file", { activePath }); return; }
  const key = config.path + ":" + config.packages.map(p => p.name + "=" + p.rootUri).join("|");
  if (key === lookupKey) return;
  // Fonts are registered in document.fonts, not owned by the editor state.
  // Release the previous project's faces before loading replacements so
  // repeated project switches cannot accumulate duplicate Material fonts.
  for (const face of fontFaces) {
    try { document.fonts.delete(face); } catch { /* WebView may be unloading. */ }
  }
  fontFaces = [];
  builtins = new Map(); symbols = new Map(); packageFonts.clear(); resolvedUris.clear();
  logs.info("flutter-icons", "Resolving icon metadata", { activePath, packageConfigPath: config.path, packageCount: config.packages.length, hasFlutterPackage: config.packages.some(p => p.name === "flutter"), hasMaterialSymbolsPackage: config.packages.some(p => p.name === "material_symbols_icons") });
  const flutter = config.packages.find(p => p.name === "flutter");
  if (flutter) {
    const flutterLib = resolveRootUri(flutter.rootUri, config.path);
    if (flutterLib) {
      const sdkRoot = pathDir(pathDir(flutterLib));
      const iconsPath = sdkRoot + "/packages/flutter/lib/src/material/icons.dart";
      const raw = await readPath(iconsPath, "utf-8");
      if (raw) {
        const source = text(raw);
        const re = /static\s+const\s+IconData\s+([A-Za-z0-9_]+)\s*=\s*IconData\s*\(\s*0x([0-9a-fA-F]+)/g;
        let match: RegExpExecArray | null;
        while ((match = re.exec(source))) builtins.set(match[1], parseInt(match[2], 16));
      }
      const fontLoaded = await loadFont("MaterialIcons", sdkRoot + "/bin/cache/artifacts/material_fonts/MaterialIcons-Regular.otf");
      logs.info("flutter-icons", "Flutter Material icon metadata loaded", { sdkRoot, iconCount: builtins.size, fontLoaded });
    } else { logs.warn("flutter-icons", "Could not resolve Flutter package root", { rootUri: flutter.rootUri, configPath: config.path }); }
  } else { logs.warn("flutter-icons", "Flutter package is absent from package_config.json"); }
  const symbolsPackage = config.packages.find(p => p.name === "material_symbols_icons");
  if (symbolsPackage) {
    const root = resolveRootUri(symbolsPackage.rootUri, config.path);
    if (root) {
      const sourceValue = await readPath(root + "/lib/symbols.dart", "utf-8");
      if (sourceValue) {
        const source = text(sourceValue);
        const re = /static\s+const\s+IconData\s+([A-Za-z0-9_]+)\s*=\s*IconData\s*\(\s*0x([0-9a-fA-F]+)\s*,\s*fontFamily\s*:\s*(['"])(MaterialSymbols(?:Outlined|Rounded|Sharp))\3/g;
        let match: RegExpExecArray | null;
        while ((match = re.exec(source))) {
          const family = match[4];
          const fontFile = family + ".ttf";
          if (fontFile) symbols.set(match[1], { codepoint: parseInt(match[2], 16), family });
        }
        for (const family of ["MaterialSymbolsOutlined", "MaterialSymbolsRounded", "MaterialSymbolsSharp"]) {
          const fontFile = family + ".ttf";
          if ([...symbols.values()].some(v => v.family === family)) {
            const fontLoaded = await loadFont(family, root + "/lib/fonts/" + fontFile);
            logs.info("flutter-icons", "Material Symbols font load result", { family, fontLoaded, iconCount: [...symbols.values()].filter(v => v.family === family).length });
          }
        }
      }
    } else { logs.warn("flutter-icons", "Could not resolve material_symbols_icons package root", { rootUri: symbolsPackage.rootUri }); }
  } else { logs.info("flutter-icons", "material_symbols_icons is not a dependency of the active package"); }
  lookupKey = key;
  logs.info("flutter-icons", "Icon lookup ready", { flutterIconCount: builtins.size, symbolCount: symbols.size, loadedFontFamilies: [...packageFonts.keys()] });
}
/** Multiple editor refreshes may arrive while SAF/Termux metadata is loading. */
let mapsLoad: Promise<void> | null = null;
let mapsLoadUri: string | null = null;
function loadMaps(): Promise<void> {
  const activeUri = typeof manager?.activeFile?.uri === "string"
    ? manager.activeFile.uri as string
    : null;
  if (mapsLoad) {
    if (mapsLoadUri === activeUri) return mapsLoad;
    // A project switch can happen while the previous package's SAF/font reads
    // are pending. Serialize the replacement load, but never let the new
    // editor reuse metadata selected for the previous active document.
    const pending = mapsLoad;
    return pending.catch(() => undefined).then(() => {
      if (stopped || manager?.activeFile?.uri !== activeUri) return;
      return loadMaps();
    });
  }
  const request = loadMapsInternal(activeUri).finally(() => {
    if (mapsLoad === request) {
      mapsLoad = null;
      mapsLoadUri = null;
    }
  });
  mapsLoad = request;
  mapsLoadUri = activeUri;
  return request;
}

function detect(source: string): Ref[] {
  if (!enabled || !inlineEnabled || source.length > MAX_SCAN_CHARS) return [];
  const out: Ref[] = [];
  const length = source.length;
  let index = 0;

  // Scan lexical regions and icon references in one pass. The former
  // split/mask/join/RegExp pipeline allocated a second UTF-16 array and
  // traversed every large document multiple times on each editor update.
  while (index < length && out.length < 1200) {
    const ch = source[index];
    const next = source[index + 1];

    if (ch === "/" && next === "/") {
      index += 2;
      while (index < length && source[index] !== "\n" && source[index] !== "\r") index++;
      continue;
    }
    if (ch === "/" && next === "*") {
      index += 2;
      let depth = 1;
      while (index < length && depth > 0) {
        if (source[index] === "/" && source[index + 1] === "*") {
          depth++;
          index += 2;
        } else if (source[index] === "*" && source[index + 1] === "/") {
          depth--;
          index += 2;
        } else {
          index++;
        }
      }
      continue;
    }

    const rawPrefix = (ch === "r" || ch === "R") &&
      (next === "'" || next === '"') &&
      (index === 0 || !/[\w$]/.test(source[index - 1]));
    const quoteIndex = rawPrefix ? index + 1 : index;
    const quote = source[quoteIndex];
    if (quote === "'" || quote === '"') {
      const triple = source.startsWith(quote.repeat(3), quoteIndex);
      const delimiter = triple ? quote.repeat(3) : quote;
      index = quoteIndex + delimiter.length;
      while (index < length) {
        if (!rawPrefix && source[index] === "\\") {
          index += Math.min(2, length - index);
          continue;
        }
        if (source.startsWith(delimiter, index)) {
          index += delimiter.length;
          break;
        }
        index++;
      }
      continue;
    }

    if ((ch === "I" || ch === "S") &&
        (index === 0 || !/[\w$.]/.test(source[index - 1]))) {
      const kind = ch === "I" ? "Icons" : "Symbols";
      const prefix = kind + ".";
      if (source.startsWith(prefix, index)) {
        let end = index + prefix.length;
        if (/[A-Za-z_]/.test(source[end] ?? "")) {
          end++;
          while (/[A-Za-z0-9_]/.test(source[end] ?? "")) end++;
          const name = source.slice(index + prefix.length, end);
          if (kind === "Icons") {
            const codepoint = builtins.get(name);
            const family = packageFonts.get("MaterialIcons");
            if (codepoint !== undefined && family) {
              out.push({ from: index, to: end, kind, family, codepoint, name });
            }
          } else {
            const symbol = symbols.get(name);
            const family = symbol && packageFonts.get(symbol.family);
            if (symbol && family) {
              out.push({ from: index, to: end, kind, family, codepoint: symbol.codepoint, name });
            }
          }
          index = end;
          continue;
        }
      }
    }
    index++;
  }
  return out;
}
function collectLegacyKeys(state: any): Set<string> {
  const keys = new Set<string>();
  // Inspect the existing state before installing our field. Reading this
  // facet from StateField.create() would depend on the field's own provided
  // facet and creates a CodeMirror cyclic dependency.
  try {
    for (const source of state.facet(cm.EditorView.decorations) ?? []) {
      if (!source || typeof source === "function" || typeof source.iter !== "function") continue;
      const cursor = source.iter();
      while (cursor.value) {
        const ref = cursor.value.spec?.widget?.ref;
        if (ref && ref.owner !== PREVIEW_OWNER &&
            (ref.kind === "Icons" || ref.kind === "Symbols") &&
            typeof ref.name === "string") {
          keys.add(cursor.from + ":" + ref.kind + "." + ref.name);
        }
        cursor.next();
      }
    }
  } catch (error) {
    logs.warn("flutter-icons", "Could not inspect legacy icon decorations before installation", describeError(error));
  }
  return keys;
}

function mapLegacyKeys(keys: Set<string>, changes: any): Set<string> {
  const mapped = new Set<string>();
  for (const key of keys) {
    const match = /^(\\d+):(Icons|Symbols)\\.(.+)$/.exec(key);
    if (!match) continue;
    mapped.add(changes.mapPos(Number(match[1]), 1) + ":" + match[2] + "." + match[3]);
  }
  return mapped;
}

function makeExtension(): any {
  const refreshEffect = cm.StateEffect.define();
  const legacyKeysByState = new WeakMap<object, Set<string>>();
  let pendingLegacyKeys = new Set<string>();
  const scheduleDecorationRefresh = (): void => {
    if (decorationRefreshTimer) clearTimeout(decorationRefreshTimer);
    decorationRefreshTimer = setTimeout(() => {
      decorationRefreshTimer = null;
      if (stopped || !extension) return;
      for (const editor of installedViews) {
        try {
          if (compartment && compartment.get(editor.state) !== undefined) {
            editor.dispatch({ effects: extension.refreshEffect.of(null) });
          }
        } catch (error) {
          logs.warn("flutter-icons", "Could not refresh icon decorations after an edit", describeError(error));
        }
      }
    }, DEBOUNCE_MS);
  };
  const field = cm.StateField.define({
    create: (state: any) => {
      const keys = pendingLegacyKeys;
      pendingLegacyKeys = new Set<string>();
      legacyKeysByState.set(state, keys);
      return buildDecorations(state, keys);
    },
    update: (decorations: any, transaction: any) => {
      let keys = legacyKeysByState.get(transaction.startState) ?? new Set<string>();
      if (transaction.docChanged) keys = mapLegacyKeys(keys, transaction.changes);
      legacyKeysByState.set(transaction.state, keys);
      if (transaction.effects.some((effect: any) => effect.is(refreshEffect))) {
        return buildDecorations(transaction.state, keys);
      }
      if (transaction.docChanged) {
        // Keep existing widgets mapped during typing, then scan the latest
        // immutable document once after the edit burst instead of rebuilding
        // the full-file lexical index for every keystroke.
        scheduleDecorationRefresh();
        return decorations.map(transaction.changes);
      }
      return decorations;
    },
    provide: (f: any) => cm.EditorView.decorations.from(f),
  });
  function buildDecorations(state: any, legacyKeys: Set<string>): any {
    // The scanner has a deliberate size ceiling. Avoid materializing a full
    // string copy for larger documents that will be skipped unconditionally.
    const refs = (state.doc.length > MAX_SCAN_CHARS ? [] : detect(state.doc.toString())).filter(ref =>
      !legacyKeys.has(ref.to + ":" + ref.kind + "." + ref.name));
    const widgets = refs.map(ref => cm.Decoration.widget({
      side: 1,
      widget: new class extends (cm as any).WidgetType {
        // A touch tooltip owns a document-level pointer listener. CodeMirror
        // can discard this widget while the tooltip is open (file switch,
        // decoration refresh, or editor teardown), so release that listener
        // and the detached tooltip when the widget is destroyed.
        private cleanupTooltip: (() => void) | null = null;

        toDOM(view: any): HTMLElement {
          const canvasView = !!view?.canvas;
          const span = document.createElement("span");
          span.className = "tr-flutter-icon tr-flutter-icon--" + ref.kind.toLowerCase();
          span.textContent = String.fromCodePoint(ref.codepoint);
          span.style.fontFamily = JSON.stringify(ref.family);
          span.style.fontSize = "1.12em";
          span.style.lineHeight = "1";
          span.style.verticalAlign = "baseline";
          // Retain the inline-flex layout from 0.1.77; plain inline spans
          // were not reliably visible in Acode's CodeMirror rendering.
          span.style.display = "inline-flex";
          span.style.alignItems = "center";
          span.style.justifyContent = "center";
          span.style.minWidth = "1.25em";
          span.style.height = "1.25em";
          span.style.marginLeft = "0.28em";
          span.style.padding = "0 0.08em";
          span.style.cursor = "help";
          const codepoint = "U+" + ref.codepoint.toString(16).toUpperCase().padStart(4, "0");
          const reference = ref.kind + "." + ref.name;
          span.setAttribute("aria-label", reference + ", " + ref.family + ", " + codepoint);

          // Keep the proven inline-flex glyph in the editor, but show a visual
          // preview on hover. Build the tooltip with DOM APIs (never source HTML).
          let tooltip: HTMLElement | null = null;
          let tooltipAnchor: { x: number; y: number } | null = null;
          let outsidePointerListener: ((event: PointerEvent) => void) | null = null;
          const hideTooltip = () => {
            tooltip?.remove();
            tooltip = null;
            tooltipAnchor = null;
            if (outsidePointerListener) {
              document.removeEventListener("pointerdown", outsidePointerListener);
              outsidePointerListener = null;
            }
          };
          const showTooltip = (event?: PointerEvent | MouseEvent, fromTouch = false) => {
            if ((!fromTouch && event && "pointerType" in event && event.pointerType === "touch") || !document.body) return;
            hideTooltip();
            const panel = document.createElement("div");
            panel.className = "tr-flutter-icon-tooltip";
            panel.setAttribute("role", "tooltip");
            panel.style.cssText = [
              "position:fixed", "z-index:2147483647", "display:flex",
              "align-items:center", "gap:12px", "max-width:min(320px,calc(100vw - 16px))",
              "padding:10px 12px", "border:1px solid rgba(127,127,127,.45)",
              "border-radius:10px", "background:var(--popup-background,#252525)",
              "color:var(--popup-foreground,#fff)", "box-shadow:0 4px 18px rgba(0,0,0,.32)",
              "font:12px/1.4 system-ui,sans-serif", "pointer-events:none",
            ].join(";");
            const preview = document.createElement("span");
            preview.textContent = String.fromCodePoint(ref.codepoint);
            preview.style.cssText = "display:inline-flex;align-items:center;justify-content:center;flex:none;min-width:42px;height:42px;font-family:" +
              JSON.stringify(ref.family) + ";font-size:30px;line-height:1";
            const details = document.createElement("span");
            details.style.cssText = "display:flex;flex-direction:column;min-width:0;overflow-wrap:anywhere";
            const label = document.createElement("strong");
            label.textContent = reference;
            label.style.cssText = "font-size:13px;font-weight:600";
            const metadata = document.createElement("span");
            metadata.textContent = ref.family + " · " + codepoint;
            metadata.style.cssText = "opacity:.78";
            details.append(label, metadata);
            panel.append(preview, details);
            document.body.append(panel);
            tooltip = panel;
            // CanvasView creates this DOM node lazily only while forwarding
            // a tap to the widget. It is intentionally not attached to the
            // document, so its DOMRect is empty; use the forwarded tap
            // coordinates as the tooltip anchor in that renderer.
            const rect = canvasView && event
              ? { left: event.clientX, right: event.clientX, top: event.clientY, bottom: event.clientY, width: 0 }
              : span.getBoundingClientRect();
            tooltipAnchor = canvasView && event ? { x: event.clientX, y: event.clientY } : null;
            const bounds = panel.getBoundingClientRect();
            const margin = 8;
            let left = rect.left + (rect.width - bounds.width) / 2;
            left = Math.max(margin, Math.min(left, window.innerWidth - bounds.width - margin));
            let top = rect.top - bounds.height - margin;
            if (top < margin) top = Math.min(window.innerHeight - bounds.height - margin, rect.bottom + margin);
            panel.style.left = Math.round(left) + "px";
            panel.style.top = Math.round(Math.max(margin, top)) + "px";
            // Touch screens have no hover state. Keep the preview open after a
            // tap and dismiss it on the next tap outside the icon.
            if (fromTouch) {
              outsidePointerListener = (outsideEvent: PointerEvent) => {
                if (canvasView && tooltipAnchor &&
                    Math.abs(outsideEvent.clientX - tooltipAnchor.x) <= 20 &&
                    Math.abs(outsideEvent.clientY - tooltipAnchor.y) <= 20) return;
                if (outsideEvent.target !== span) hideTooltip();
              };
              document.addEventListener("pointerdown", outsidePointerListener);
            }
          };
          span.addEventListener("pointerenter", event => showTooltip(event as PointerEvent));
          // CanvasView forwards widget taps as synthetic mousedown/click
          // events to the lazily-created DOM widget (not pointer events).
          // Preserve the same touch preview interaction as the DOM renderer.
          if (canvasView) {
            span.addEventListener("click", event => {
              event.preventDefault();
              event.stopPropagation();
              if (tooltip) hideTooltip();
              else showTooltip(event as MouseEvent, true);
            });
          }
          span.addEventListener("pointerleave", event => {
            if ((event as PointerEvent).pointerType !== "touch") hideTooltip();
          });
          span.addEventListener("pointerdown", event => {
            const pointerEvent = event as PointerEvent;
            if (pointerEvent.pointerType !== "touch") return;
            pointerEvent.preventDefault();
            pointerEvent.stopPropagation();
            if (tooltip) hideTooltip();
            else showTooltip(pointerEvent, true);
          });
          span.addEventListener("blur", hideTooltip);
          this.cleanupTooltip = hideTooltip;
          return span;
        }
        destroy(): void {
          this.cleanupTooltip?.();
          this.cleanupTooltip = null;
        }
        toCanvas(view: any): any {
          // Canvas View cannot preserve the DOM widget's font-family. Draw the
          // already-loaded Flutter icon font explicitly instead of letting the
          // editor's ordinary text atlas render the private-use glyph as a box.
          let color = "#808080";
          try {
            if (view?.dom) color = getComputedStyle(view.dom).color || color;
          } catch { /* Keep a visible neutral fallback if theme lookup is unavailable. */ }
          const glyph = String.fromCodePoint(ref.codepoint);
          return {
            text: "",
            // Preserve the DOM widget's 0.28em leading gap and approximately
            // 1.41em icon box (1.25em minimum width plus horizontal padding).
            cells: 1.69,
            padLeft: 0.28,
            key: [ref.kind, ref.family, ref.codepoint, color].join(":"),
            draw: (cx: any, width: number, height: number) => {
              cx.font = `normal ${Math.max(1, Math.round(height * 0.82))}px "${ref.family}"`;
              cx.textAlign = "center";
              cx.textBaseline = "middle";
              cx.fillStyle = color;
              cx.fillText(glyph, width / 2, height / 2);
            },
          };
        }
        eq(other: any): boolean {
          return other?.ref?.kind === ref.kind && other?.ref?.name === ref.name &&
            other?.ref?.codepoint === ref.codepoint && other?.ref?.family === ref.family;
        }
        constructor() { super(); (this as any).ref = { ...ref, owner: PREVIEW_OWNER }; }
      }(),
    }).range(ref.to));
    return cm.Decoration.set(widgets, true);
  }
  return { field, refreshEffect, setLegacyKeys: (keys: Set<string>) => { pendingLegacyKeys = keys; } };
}
const PREVIEW_OWNER = {};
let compartment: any = null;
let extension: any = null;
const installedViews = new Set<any>();
let timer: ReturnType<typeof setTimeout> | null = null;
let decorationRefreshTimer: ReturnType<typeof setTimeout> | null = null;

function getVisibleEditors(): any[] {
  const panes = Array.isArray(manager?.panes) ? manager.panes : [];
  const views = panes.map((pane: any) => pane?.editor).filter(Boolean);
  if (manager?.editor) views.push(manager.editor);
  return [...new Set(views)];
}

function syncFileSession(view: any): void {
  const pane = view?.__editorPane || (manager?.panes || []).find((item: any) => item?.editor === view);
  const file = pane?.activeFile || (manager?.editor === view ? manager?.activeFile : null);
  if (file?.type === "editor") file.session = view.state;
}

/** Reinstall when Acode restores a different EditorState into the same EditorView. */
function installInEditor(view: any): boolean {
  if (stopped || !view?.state || typeof view.dispatch !== "function" || !compartment || !extension) return false;
  try {
    if (compartment.get(view.state) !== undefined) {
      installedViews.add(view);
      syncFileSession(view);
      return false;
    }
    extension.setLegacyKeys(collectLegacyKeys(view.state));
    view.dispatch({ effects: cm.StateEffect.appendConfig.of(compartment.of(extension.field)) });
    installedViews.add(view);
    syncFileSession(view);
    logs.info("flutter-icons", "Installed icon decorations in editor state", {
      file: (view.__editorPane?.activeFile || (manager?.editor === view ? manager?.activeFile : null))?.filename ?? null,
      editorCount: installedViews.size,
    });
    return true;
  } catch (error) {
    logs.warn("flutter-icons", "Could not attach CodeMirror icon decorations", error);
    return false;
  }
}

async function refresh(): Promise<void> {
  const generation = ++refreshGeneration;
  const startingFile = manager?.activeFile;
  const startingUri = startingFile?.uri ?? null;
  if (inlineEnabled) await loadMaps();
  if (stopped || generation !== refreshGeneration) return;
  if (manager?.activeFile !== startingFile || (manager?.activeFile?.uri ?? null) !== startingUri) {
    schedule();
    return;
  }
  if (decorationRefreshTimer) clearTimeout(decorationRefreshTimer);
  decorationRefreshTimer = null;
  const views = getVisibleEditors();
  let activeMatches = 0;
  for (const view of views) {
    if (!view?.state || typeof view.dispatch !== "function") continue;
    installInEditor(view);
    if (compartment?.get(view.state) === undefined) continue;
    try {
      view.dispatch({ effects: extension.refreshEffect.of(null) });
      syncFileSession(view);
      if (view === manager?.editor) activeMatches = detect(view.state.doc.toString()).length;
    } catch (error) {
      logs.warn("flutter-icons", "Could not refresh CodeMirror icon decorations", String(error));
    }
  }
  logs.info("flutter-icons", "CodeMirror icon decorations refreshed", {
    inlineEnabled, visibleMatches: activeMatches, editorCount: views.length,
    installedEditorCount: installedViews.size,
    viewConnected: !!manager?.editor?.dom?.isConnected,
    documentLength: manager?.editor?.state?.doc?.length ?? null,
    flutterIconCount: builtins.size, symbolCount: symbols.size,
    loadedFontFamilies: [...packageFonts.keys()],
  });
}

function schedule(): void {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => { timer = null; void refresh(); }, DEBOUNCE_MS);
}
export function setFlutterIconsInlineEnabled(value: boolean): void {
  inlineEnabled = value;
  logs?.info("flutter-icons", "Inline icon preview setting changed", { enabled: value });
  schedule();
}
export function startFlutterIcons(l: DebugConsole): () => void {
  logs = l; manager = (globalThis as any).editorManager;
  stopped = false;
  try {
    fs = (globalThis as any).acode.require("fs") as Fs;
    const state = (globalThis as any).acode.require("@codemirror/state");
    const view = (globalThis as any).acode.require("@codemirror/view");
    cm = {
      StateField: state?.StateField,
      StateEffect: state?.StateEffect,
      Decoration: view?.Decoration,
      EditorView: view?.EditorView,
      Compartment: state?.Compartment,
      WidgetType: view?.WidgetType,
    } as CM;
    if (!cm.StateField || !cm.StateEffect || !cm.Decoration || !cm.EditorView || !cm.Compartment || !(cm as any).WidgetType) {
      throw new Error("Acode CodeMirror 6 state/view modules are incomplete");
    }
  } catch (error) {
    logs.warn("flutter-icons", "Acode CodeMirror widget API unavailable; icon previews are disabled", error);
    return () => {};
  }
  compartment = new cm.Compartment();
  extension = makeExtension();
  const listener = (file?: any) => {
    if (file?.filename?.toLowerCase?.().endsWith(".dart") ||
        file?.uri?.toLowerCase?.().includes(".dart_tool/package_config.json")) {
      packageConfigCache.clear();
    }
    schedule();
  };
  for (const event of ["switch-file", "file-loaded", "new-file", "save-file"]) manager?.on?.(event, listener);
  void refresh();
  logs.info("flutter-icons", "Flutter icon preview initialized", { inlineEnabled, hasActiveFile: !!manager?.activeFile, hasEditor: !!manager?.editor, filesystemApi: !!fs });
  return () => {
    stopped = true; refreshGeneration++;
    runtimeClient = null; runtimeClientKey = "";
    if (timer) clearTimeout(timer);
    if (decorationRefreshTimer) clearTimeout(decorationRefreshTimer);
    decorationRefreshTimer = null;
    for (const event of ["switch-file", "file-loaded", "new-file", "save-file"]) manager?.off?.(event, listener);
    const views = new Set([...installedViews, ...getVisibleEditors()]);
    for (const view of views) {
      try {
        if (compartment && compartment.get(view.state) !== undefined) {
          view.dispatch({ effects: compartment.reconfigure([]) });
          syncFileSession(view);
        }
      } catch { /* A pane may already have been destroyed. */ }
    }
    for (const file of manager?.files || []) {
      if (file?.type !== "editor") continue;
      const state = file.session?.__rawState || file.session;
      if (!state || !compartment || compartment.get(state) === undefined || typeof state.update !== "function") continue;
      try { file.session = state.update({ effects: compartment.reconfigure([]) }).state; }
      catch { /* Ignore sessions disposed while the plugin unloaded. */ }
    }
    installedViews.clear();
    for (const face of fontFaces) { try { document.fonts.delete(face); } catch { /* ignore */ } }
    for (const face of fontFaces) { try { document.fonts.delete(face); } catch { /* ignore */ } }
    fontFaces = []; packageFonts.clear(); builtins.clear(); symbols.clear(); resolvedUris.clear(); resolvingUris.clear(); packageConfigCache.clear();
    compartment = null; extension = null;
    logs.info("flutter-icons", "Flutter icon preview resources released");
  };
}
