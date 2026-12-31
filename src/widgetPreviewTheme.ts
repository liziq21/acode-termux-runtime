/**
 * Maps Acode's active application theme to Flutter Widget Preview's editor
 * theme protocol. Acode defines its palette on :root and identifies the
 * resolved light/dark theme with body[theme-type].
 */
export type PreviewTheme = {
  isDarkMode: boolean;
  backgroundColor: string;
  foregroundColor: string;
};

function firstColor(values: string[], fallback: string): string {
  for (const value of values) {
    const color = value.trim();
    if (color && !/^rgba?\(\s*0\s*,\s*0\s*,\s*0\s*,\s*0\s*\)$/i.test(color) &&
        color.toLowerCase() !== "transparent") return color;
  }
  return fallback;
}

export function readPreviewTheme(): PreviewTheme {
  const rootStyle = getComputedStyle(document.documentElement);
  const bodyStyle = document.body ? getComputedStyle(document.body) : rootStyle;
  const appliedTheme = document.body?.getAttribute("theme-type")?.toLowerCase();
  let systemPrefersDark = false;
  try {
    systemPrefersDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
  } catch { /* Older WebViews may not expose matchMedia. */ }

  // Acode writes theme-type after resolving its selected theme, including System.
  const isDarkMode = appliedTheme === "dark" ? true :
    appliedTheme === "light" ? false : systemPrefersDark;

  return {
    isDarkMode,
    // These are Acode page surface/text tokens; background-color/text-color
    // are not part of Acode ThemeBuilder's palette.
    backgroundColor: firstColor([
      rootStyle.getPropertyValue("--secondary-color"),
      bodyStyle.backgroundColor,
      rootStyle.backgroundColor,
    ], isDarkMode ? "#20202c" : "#ffffff"),
    foregroundColor: firstColor([
      rootStyle.getPropertyValue("--secondary-text-color"),
      bodyStyle.color,
      rootStyle.color,
    ], isDarkMode ? "#e4e4e4" : "#334155"),
  };
}

function themeKey(theme: PreviewTheme): string {
  return [theme.isDarkMode, theme.backgroundColor, theme.foregroundColor].join("\u0000");
}

/**
 * Observe Acode's resolved theme. Acode updates body[theme-type] and rewrites
 * style#app-theme when applying a theme; its System watcher applies the same
 * DOM changes after OS appearance changes.
 */
export function observePreviewTheme(listener: (theme: PreviewTheme) => void): () => void {
  let previous = themeKey(readPreviewTheme());
  let disposed = false;
  const check = () => {
    if (disposed) return;
    const theme = readPreviewTheme();
    const next = themeKey(theme);
    if (next === previous) return;
    previous = next;
    listener(theme);
  };

  const observer = new MutationObserver(check);
  if (document.body) observer.observe(document.body, { attributes: true, attributeFilter: ["theme-type"] });
  if (document.head) observer.observe(document.head, { childList: true, characterData: true, subtree: true });

  let media: MediaQueryList | undefined;
  const onMediaChange = () => queueMicrotask(check);
  try {
    media = window.matchMedia("(prefers-color-scheme: dark)");
    if (typeof media.addEventListener === "function") media.addEventListener("change", onMediaChange);
    else media.addListener(onMediaChange);
  } catch { /* Acode theme DOM observation remains authoritative. */ }

  return () => {
    disposed = true;
    observer.disconnect();
    if (media) {
      if (typeof media.removeEventListener === "function") media.removeEventListener("change", onMediaChange);
      else media.removeListener(onMediaChange);
    }
  };
}

/** Adds the current Acode theme to Flutter's initial preview URL. */
export function themedPreviewUrl(rawUrl: string): string {
  const url = new URL(rawUrl);
  const theme = readPreviewTheme();
  url.searchParams.set("theme", theme.isDarkMode ? "dark" : "light");
  url.searchParams.set("backgroundColor", theme.backgroundColor.replace(/^#/, ""));
  url.searchParams.set("foregroundColor", theme.foregroundColor.replace(/^#/, ""));
  return url.toString();
}

/** Sends Dart-Code-compatible themeChanged after the frame has loaded. */
export function sendPreviewTheme(frame: HTMLIFrameElement, theme: PreviewTheme): void {
  if (!frame.contentWindow || !frame.src || frame.src === "about:blank") return;
  try {
    const url = new URL(frame.src, document.baseURI);
    if (url.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
        url.username || url.password) return;
    frame.contentWindow.postMessage({
      method: "editor.themeChanged",
      params: { kind: "themeChanged", theme },
    }, url.origin);
  } catch { /* The preview may be navigating or unavailable. */ }
}
