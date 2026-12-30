/**
 * Tracks Dart Analysis Server Outline notifications independently of editor views.
 *
 * An Outline is invalidated synchronously when its document changes. This is
 * essential because publishOutline has no document version: range-length checks
 * alone cannot distinguish two different documents with equal lengths.
 */
export class DartOutlineTracker<T = unknown> {
  private readonly entries = new Map<string, T>();
  private readonly listeners = new Set<(uri: string) => void>();

  constructor(private readonly maxEntries = 200) {}

  get(uri: string): T | null {
    return this.entries.get(uri) ?? null;
  }

  publish(uri: string, outline: T): void {
    if (!uri || outline == null) return;
    this.entries.delete(uri);
    this.entries.set(uri, outline);
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
    this.emit(uri);
  }

  invalidate(uri: string): void {
    if (!uri || !this.entries.delete(uri)) return;
    this.emit(uri);
  }

  subscribe(listener: (uri: string) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  clear(): void {
    const uris = [...this.entries.keys()];
    this.entries.clear();
    for (const uri of uris) this.emit(uri);
  }

  private emit(uri: string): void {
    for (const listener of this.listeners) {
      try {
        listener(uri);
      } catch (error) {
        console.warn("[Termux Runtime] Outline listener failed", error);
      }
    }
  }
}
