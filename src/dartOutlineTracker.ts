/**
 * Dart Analysis Server Outline cache and event source.
 * Waiters are event-driven, independently cancellable, and scoped to a URI.
 */
export type OutlineChange<T> = { uri: string; outline: T | null; kind: "published" | "invalidated" | "cleared" };
export type OutlineWaitOptions<T = unknown> = { timeoutMs?: number; signal?: AbortSignal; isMatch?: (outline: T) => boolean };
type Waiter<T> = { uri: string; options: OutlineWaitOptions<T>; resolve: (value: T | null) => void; timer: ReturnType<typeof setTimeout>; abort?: () => void };

export class DartOutlineTracker<T = unknown> {
  private readonly entries = new Map<string, T>();
  private readonly listeners = new Set<(change: OutlineChange<T>) => void>();
  private readonly waiters = new Set<Waiter<T>>();
  constructor(private readonly maxEntries = 200) {}

  get(uri: string): T | null {
    const value = this.entries.get(uri);
    if (value == null) return null;
    this.entries.delete(uri);
    this.entries.set(uri, value);
    return value;
  }

  publish(uri: string, outline: T): void {
    if (!uri || outline == null) return;
    this.entries.delete(uri);
    this.entries.set(uri, outline);
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
      this.emit({ uri: oldest, outline: null, kind: "cleared" });
      this.resolve(oldest, null);
    }
    this.emit({ uri, outline, kind: "published" });
    this.resolve(uri, outline);
  }

  invalidate(uri: string): void {
    if (!uri) return;
    this.entries.delete(uri);
    // Invalidation means the cached snapshot is stale, not that an Outline
    // request has failed. Keep waiters alive until a fresh publication,
    // explicit clear/close, cancellation, or timeout.
    this.emit({ uri, outline: null, kind: "invalidated" });
  }

  clear(uri?: string): void {
    if (uri) {
      this.entries.delete(uri);
      this.emit({ uri, outline: null, kind: "cleared" });
      this.resolve(uri, null);
      return;
    }
    const uris = new Set([...this.entries.keys(), ...[...this.waiters].map(waiter => waiter.uri)]);
    this.entries.clear();
    for (const key of uris) {
      this.emit({ uri: key, outline: null, kind: "cleared" });
      this.resolve(key, null);
    }
  }

  subscribe(listener: (change: OutlineChange<T>) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  waitForOutline(uri: string, options: OutlineWaitOptions<T> = {}): Promise<T | null> {
    if (!uri || options.signal?.aborted) return Promise.resolve(null);
    const cached = this.get(uri);
    if (cached != null && (!options.isMatch || options.isMatch(cached))) return Promise.resolve(cached);
    const timeoutMs = Math.max(0, options.timeoutMs ?? 5000);
    if (!timeoutMs) return Promise.resolve(null);
    return new Promise(resolve => {
      const waiter: Waiter<T> = { uri, options, resolve, timer: setTimeout(() => this.finish(waiter, null), timeoutMs) };
      if (options.signal) {
        waiter.abort = () => this.finish(waiter, null);
        options.signal.addEventListener("abort", waiter.abort, { once: true });
      }
      this.waiters.add(waiter);
      const latest = this.get(uri);
      if (latest != null && (!options.isMatch || options.isMatch(latest))) this.finish(waiter, latest);
    });
  }

  private resolve(uri: string, outline: T | null): void {
    for (const waiter of [...this.waiters]) {
      if (waiter.uri !== uri) continue;
      if (outline == null) this.finish(waiter, null);
      else if (!waiter.options.isMatch || waiter.options.isMatch(outline)) this.finish(waiter, outline);
    }
  }

  private finish(waiter: Waiter<T>, value: T | null): void {
    if (!this.waiters.delete(waiter)) return;
    clearTimeout(waiter.timer);
    if (waiter.abort) waiter.options.signal?.removeEventListener("abort", waiter.abort);
    waiter.resolve(value);
  }

  private emit(change: OutlineChange<T>): void {
    for (const listener of [...this.listeners]) {
      try { listener(change); }
      catch (error) { console.warn("[Termux Runtime] Outline listener failed", error); }
    }
  }
}
