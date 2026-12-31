type Deferred = {
  promise: Promise<void>;
  resolve: () => void;
  reject: (error: Error) => void;
  settled: boolean;
};

function createDeferred(): Deferred {
  let resolvePromise!: () => void;
  let rejectPromise!: (error: Error) => void;
  const deferred: Deferred = {
    promise: new Promise<void>((resolve, reject) => {
      resolvePromise = resolve;
      rejectPromise = reject;
    }),
    resolve: () => {
      if (deferred.settled) return;
      deferred.settled = true;
      resolvePromise();
    },
    reject: error => {
      if (deferred.settled) return;
      deferred.settled = true;
      rejectPromise(error);
    },
    settled: false,
  };
  void deferred.promise.catch(() => undefined);
  return deferred;
}

function normalizePath(value: string): string {
  const normalized = value.replace(/\\/g, "/").replace(/\/+$/, "");
  return normalized || "/";
}

function containsPath(root: string, file: string): boolean {
  return root === "/" ? file.startsWith("/") : file === root || file.startsWith(root + "/");
}

const lifecyclesByRoot = new Map<string, Set<DartAnalysisLifecycle>>();

/** Acode-side equivalent of Dart-Code's shared Analyzer lifecycle contract. */
export class DartAnalysisLifecycle {
  private readonly rootPath: string;
  private readonly sessionId: string;
  private ready = createDeferred();
  private initialAnalysis = createDeferred();
  private currentAnalysis = createDeferred();
  private readonly listeners = new Set<(isAnalyzing: boolean) => void>();
  private disposed = false;
  private analyzing = false;

  constructor(rootPath: string, sessionId: string) {
    this.rootPath = normalizePath(rootPath);
    this.sessionId = sessionId;
    let entries = lifecyclesByRoot.get(this.rootPath);
    if (!entries) {
      entries = new Set<DartAnalysisLifecycle>();
      lifecyclesByRoot.set(this.rootPath, entries);
    }
    entries.add(this);
    console.info("[Termux Runtime] Dart Analysis Server lifecycle created", {
      sessionId: this.sessionId,
    });
  }

  get sessionId(): string { return this.sessionId; }
  get rootPath(): string { return this.rootPath; }
  get isAnalyzing(): boolean { return this.analyzing; }
  get isDisposed(): boolean { return this.disposed; }
  get onReady(): Promise<void> { return this.ready.promise; }
  get onInitialAnalysis(): Promise<void> { return this.initialAnalysis.promise; }

  markReady(): void {
    if (!this.disposed) this.ready.resolve();
  }
  get onCurrentAnalysisComplete(): Promise<void> {
    return this.analyzing ? this.currentAnalysis.promise : Promise.resolve();
  }
  get onNextAnalysisComplete(): Promise<void> { return this.currentAnalysis.promise; }

  onAnalysisStatusChange(listener: (isAnalyzing: boolean) => void): () => void {
    if (this.disposed) return () => undefined;
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  setAnalyzing(isAnalyzing: boolean): void {
    if (this.disposed || !this.ready.settled) return;
    this.analyzing = isAnalyzing;
    if (!isAnalyzing) {
      this.initialAnalysis.resolve();
      this.currentAnalysis.resolve();
      this.currentAnalysis = createDeferred();
    }
    for (const listener of this.listeners) {
      try { listener(isAnalyzing); }
      catch (error) {
        console.error("[Termux Runtime] Dart analysis status listener failed", error);
      }
    }
  }

  fail(error: Error): void {
    if (this.disposed) return;
    console.error("[Termux Runtime] Dart Analysis Server lifecycle failed", {
      sessionId: this.sessionId,
      error,
    });
    this.dispose(error);
  }

  dispose(reason?: Error): void {
    if (this.disposed) return;
    this.disposed = true;
    const error = reason ?? new Error("Dart Analysis Server lifecycle ended before analysis completed.");
    this.ready.reject(error);
    this.initialAnalysis.reject(error);
    this.currentAnalysis.reject(error);
    this.listeners.clear();
    const entries = lifecyclesByRoot.get(this.rootPath);
    entries?.delete(this);
    if (entries?.size === 0) lifecyclesByRoot.delete(this.rootPath);
  }

  static forFile(filePath: string): DartAnalysisLifecycle | null {
    const file = normalizePath(filePath);
    let selectedRoot = "";
    let selected: DartAnalysisLifecycle | null = null;
    for (const [root, entries] of lifecyclesByRoot) {
      if (!containsPath(root, file) || root.length < selectedRoot.length) continue;
      const candidate = Array.from(entries).reverse().find(item => !item.isDisposed);
      if (candidate) {
        selectedRoot = root;
        selected = candidate;
      }
    }
    return selected;
  }
}

export function getDartAnalysisLifecycle(filePath: string): DartAnalysisLifecycle | null {
  return DartAnalysisLifecycle.forFile(filePath);
}
