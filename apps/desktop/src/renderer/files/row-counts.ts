const CHUNK_LENGTH = 256;

export interface EntryPosition {
  readonly entryIndex: number;
  readonly firstRow: number;
}

export class RowCounts {
  private readonly counts: Uint32Array;
  private readonly chunkTotals: number[] = [];
  private rowTotal: number;

  constructor(entryCount: number) {
    this.counts = new Uint32Array(entryCount).fill(1);
    this.rowTotal = entryCount;
    for (let start = 0; start < entryCount; start += CHUNK_LENGTH) {
      this.chunkTotals.push(Math.min(CHUNK_LENGTH, entryCount - start));
    }
  }

  get total(): number {
    return this.rowTotal;
  }

  get(entryIndex: number): number {
    return this.counts[entryIndex] ?? 0;
  }

  set(entryIndex: number, rowCount: number): void {
    const difference = rowCount - this.get(entryIndex);
    this.counts[entryIndex] = rowCount;
    this.chunkTotals[Math.floor(entryIndex / CHUNK_LENGTH)]! += difference;
    this.rowTotal += difference;
  }

  rowsBefore(entryIndex: number): number {
    const chunk = Math.floor(entryIndex / CHUNK_LENGTH);
    let rows = 0;
    for (let earlier = 0; earlier < chunk; earlier++) {
      rows += this.chunkTotals[earlier]!;
    }
    for (let index = chunk * CHUNK_LENGTH; index < entryIndex; index++) {
      rows += this.counts[index]!;
    }
    return rows;
  }

  entryAtRow(row: number): EntryPosition {
    let firstRow = 0;
    let chunk = 0;
    while (chunk < this.chunkTotals.length - 1 && firstRow + this.chunkTotals[chunk]! <= row) {
      firstRow += this.chunkTotals[chunk]!;
      chunk++;
    }
    let entryIndex = chunk * CHUNK_LENGTH;
    while (firstRow + this.get(entryIndex) <= row) {
      firstRow += this.get(entryIndex);
      entryIndex++;
    }
    return { entryIndex, firstRow };
  }
}
