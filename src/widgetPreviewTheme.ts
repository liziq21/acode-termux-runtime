/**
 * Mirrors Dart-Code's Widget Preview theme contract using Acode's theme
 * surfaces: the editor pane uses the secondary surface, while the sidebar
 * uses the primary surface.
 */
export type PreviewThemeLocation = "editor" | "sideBar";

export type PreviewTheme = {
  isDarkMode: boolean;
  backgroundColor: string;
  foregroundColor: string;
};

function readThemeColor(property: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(property).trim();
}

/** Equivalent to Dart-Code getTheme(), scoped to the actual preview location. */
export function readPreviewTheme(location: PreviewThemeLocation): PreviewTheme {
  const isDarkMode = document.body?.getAttribute("theme-type")?.toLowerCase() === "dark";
  const isSidebar = location === "sideBar";
  return {
    isDarkMode,
    backgroundColor: readThemeColor(isSidebar ? "--primary-color" : "--secondary-color"),
    foregroundColor: readThemeColor(isSidebar ? "--primary-text-color" : "--secondary-text-color"),
  };
}

/**
 * Dart-Code observes its host theme class and only sends a notification when
 * the preview surface background changes. Acode applies theme variables to
 * :root and exposes the resolved light/dark mode as body[theme-type].
 */
export function observePreviewTheme(
  location: PreviewThemeLocation,
  listener: (theme: PreviewTheme) => void,
): () => void {
  let previousBackground = readPreviewTheme(location).backgroundColor;
  let disposed = false;
  const check = () => {
    if (disposed) return;
    const theme = readPreviewTheme(location);
    if (theme.backgroundColor === previousBackground) return;
    previousBackground = theme.backgroundColor;
    listener(theme);
  };

  const observer = new MutationObserver(check);
  if (document.body) observer.observe(document.body, { attributes: true, attributeFilter: ["theme-type"] });
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["style"] });
  if (document.head) observer.observe(document.head, { childList: true, characterData: true, subtree: true });

  return () => {
    disposed = true;
    observer.disconnect();
  };
}

/** Adds the same theme parameters as Dart-Code's setUrls(). */
export function themedPreviewUrl(rawUrl: string, location: PreviewThemeLocation): string {
  const url = new URL(rawUrl);
  const theme = readPreviewTheme(location);
  url.searchParams.set("theme", theme.isDarkMode ? "dark" : "light");
  // Flutter expects color values without a leading # (Flutter issue #155992).
  url.searchParams.set("backgroundColor", theme.backgroundColor.replace("#", ""));
  url.searchParams.set("foregroundColor", theme.foregroundColor.replace("#", ""));
  return url.toString();
}

/** Sends Dart-Code's editor.themeChanged protocol to the loaded preview frame. */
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
