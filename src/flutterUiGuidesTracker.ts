/** Position tracking primitives ported from Dart-Code's shared/vscode/trackers.ts.
 *
 * Positions are tracked as document offsets. A position strictly inside a
 * replaced/deleted range is invalidated; edits ending at or before it shift it.
 */
export type TrackedPosition = { line: number; character: number };
export type TrackedEdit = { rangeOffset: number; rangeLength: number; textLength: number };

export function updateOffset(offset: number, edits: readonly TrackedEdit[]): number | undefined {
  if (edits.some(edit =>
    edit.rangeOffset < offset &&
    edit.rangeOffset + edit.rangeLength > offset
  )) return undefined;

  let totalDiff = 0;
  for (const edit of edits) {
    if (edit.rangeOffset + edit.rangeLength <= offset) {
      totalDiff += edit.textLength - edit.rangeLength;
    }
  }
  return offset + totalDiff;
}

function offsetAt(doc: any, position: TrackedPosition): number | undefined {
  if (!position || !Number.isInteger(position.line) ||
      !Number.isInteger(position.character) || position.line < 0 ||
      position.line >= doc.lines || position.character < 0) return undefined;
  const line = doc.line(position.line + 1);
  return position.character <= line.length ? line.from + position.character : undefined;
}

function positionAt(doc: any, offset: number): TrackedPosition {
  const bounded = Math.max(0, Math.min(offset, doc.length));
  const line = doc.lineAt(bounded);
  return { line: line.number - 1, character: bounded - line.from };
}

/** Tracks original offsets to their current offsets for one document. */
export class SingleDocumentOffsetTracker {
  private document: any;
  private readonly offsets = new Map<number, number>();

  clear(): void {
    this.document = undefined;
    this.offsets.clear();
  }

  trackDoc(doc: any, offsets: readonly number[]): void {
    this.document = doc;
    this.offsets.clear();
    for (const offset of offsets) this.offsets.set(offset, offset);
  }

  update(doc: any, edits: readonly TrackedEdit[]): Map<number, number> {
    // CodeMirror replaces its immutable Text value after each transaction;
    // the owning ViewPlugin scopes this tracker to one document/view.
    this.document = doc;
    for (const [originalOffset, currentOffset] of this.offsets) {
      const nextOffset = updateOffset(currentOffset, edits);
      if (nextOffset === undefined) this.offsets.delete(originalOffset);
      else this.offsets.set(originalOffset, nextOffset);
    }
    return new Map(this.offsets);
  }
}

/** Single-document position mapping layered on the offset tracker. */
export class SingleDocumentPositionTracker {
  private readonly tracker = new SingleDocumentOffsetTracker();
  private readonly positionMap = new Map<TrackedPosition, number>();

  clear(): void {
    this.positionMap.clear();
    this.tracker.clear();
  }

  trackDoc(doc: any, positions: readonly TrackedPosition[]): void {
    this.positionMap.clear();
    for (const position of positions) {
      const offset = offsetAt(doc, position);
      if (offset !== undefined) this.positionMap.set(position, offset);
    }
    this.tracker.trackDoc(doc, [...this.positionMap.values()]);
  }

  update(doc: any, edits: readonly TrackedEdit[]): Map<TrackedPosition, TrackedPosition> {
    const offsets = this.tracker.update(doc, edits);
    const updated = new Map<TrackedPosition, TrackedPosition>();
    for (const [originalPosition, originalOffset] of this.positionMap) {
      const nextOffset = offsets.get(originalOffset);
      if (nextOffset !== undefined) updated.set(originalPosition, positionAt(doc, nextOffset));
    }
    return updated;
  }
}

export type TrackedWidgetGuide = {
  start: TrackedPosition;
  end: TrackedPosition;
};

/** Tracks each guide's two endpoints independently, as Dart-Code does. */
export class WidgetGuideTracker {
  private readonly tracker = new SingleDocumentPositionTracker();
  private readonly guideMap = new Map<TrackedWidgetGuide, [TrackedPosition, TrackedPosition]>();

  clear(): void {
    this.guideMap.clear();
    this.tracker.clear();
  }

  trackDoc(doc: any, guides: readonly TrackedWidgetGuide[]): void {
    this.guideMap.clear();
    const positions: TrackedPosition[] = [];
    for (const guide of guides) {
      this.guideMap.set(guide, [guide.start, guide.end]);
      positions.push(guide.start, guide.end);
    }
    this.tracker.trackDoc(doc, positions);
  }

  update(doc: any, edits: readonly TrackedEdit[]): TrackedWidgetGuide[] {
    const positions = this.tracker.update(doc, edits);
    const guides: TrackedWidgetGuide[] = [];
    for (const [start, end] of this.guideMap.values()) {
      const nextStart = positions.get(start);
      const nextEnd = positions.get(end);
      if (nextStart && nextEnd) guides.push({ start: nextStart, end: nextEnd });
    }
    return guides;
  }
}
