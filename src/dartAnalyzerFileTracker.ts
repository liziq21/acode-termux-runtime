import { DartOutlineTracker, type OutlineChange } from "./dartOutlineTracker";

export type FlutterOutlineNode = {
  kind?: string;
  range?: { start: { line: number; character: number }; end: { line: number; character: number } };
  codeRange?: { start: { line: number; character: number }; end: { line: number; character: number } };
  children?: FlutterOutlineNode[];
};

export type FlutterOutlineChange = { uri: string; outline: FlutterOutlineNode };

/** Shared Dart Analysis Server file tracker, matching Dart-Code's Analyzer boundary. */
export class DartAnalyzerFileTracker {
  readonly dartOutlines = new DartOutlineTracker<any>();
  private readonly flutterOutlines = new DartOutlineTracker<FlutterOutlineNode>();

  onFlutterOutline(listener: (change: FlutterOutlineChange) => void): () => void {
    return this.flutterOutlines.subscribe((change: OutlineChange<FlutterOutlineNode>) => {
      if (change.kind === "published" && change.outline) {
        listener({ uri: change.uri, outline: change.outline });
      }
    });
  }

  getFlutterOutlineFor(uri: string): FlutterOutlineNode | null {
    return this.flutterOutlines.get(uri);
  }

  publishFlutterOutline(uri: string, outline: FlutterOutlineNode): void {
    this.flutterOutlines.publish(uri, outline);
  }

  clearFlutterOutline(uri?: string): void {
    this.flutterOutlines.clear(uri);
  }
}

export const dartAnalyzerFileTracker = new DartAnalyzerFileTracker();
