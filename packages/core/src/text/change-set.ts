import type { ChangeSet, Text, TextChange } from "./types.ts";

type Op =
  | { readonly kind: "retain"; readonly len: number }
  | { readonly kind: "delete"; readonly len: number }
  | { readonly kind: "insert"; readonly text: string };

class OpBuilder {
  private readonly ops: Op[] = [];

  retain(len: number): void {
    if (len <= 0) return;
    const last = this.ops[this.ops.length - 1];
    if (last?.kind === "retain") {
      this.ops[this.ops.length - 1] = { kind: "retain", len: last.len + len };
    } else {
      this.ops.push({ kind: "retain", len });
    }
  }

  delete(len: number): void {
    if (len <= 0) return;
    const last = this.ops[this.ops.length - 1];
    if (last?.kind === "delete") {
      this.ops[this.ops.length - 1] = { kind: "delete", len: last.len + len };
    } else if (last?.kind === "insert") {
      // Keep canonical order: delete before insert at the same boundary.
      const prev = this.ops[this.ops.length - 2];
      if (prev?.kind === "delete") {
        this.ops[this.ops.length - 2] = { kind: "delete", len: prev.len + len };
      } else {
        this.ops.splice(this.ops.length - 1, 0, { kind: "delete", len });
      }
    } else {
      this.ops.push({ kind: "delete", len });
    }
  }

  insert(text: string): void {
    if (text.length === 0) return;
    const last = this.ops[this.ops.length - 1];
    if (last?.kind === "insert") {
      this.ops[this.ops.length - 1] = { kind: "insert", text: last.text + text };
    } else {
      this.ops.push({ kind: "insert", text });
    }
  }

  build(): readonly Op[] {
    return this.ops;
  }
}

class TextChangeSet implements ChangeSet {
  readonly baseLength: number;
  readonly newLength: number;
  readonly empty: boolean;
  private readonly ops: readonly Op[];

  constructor(ops: readonly Op[], baseLength: number, newLength: number) {
    this.ops = ops;
    this.baseLength = baseLength;
    this.newLength = newLength;
    this.empty = ops.every((op) => op.kind === "retain");
  }

  applyToString(base: string): string {
    if (base.length !== this.baseLength) {
      throw new RangeError(
        `ChangeSet baseLength (${this.baseLength}) does not match document length (${base.length}).`,
      );
    }
    if (this.empty) return base;
    let out = "";
    let pos = 0;
    for (const op of this.ops) {
      if (op.kind === "retain") {
        out += base.slice(pos, pos + op.len);
        pos += op.len;
      } else if (op.kind === "delete") {
        pos += op.len;
      } else {
        out += op.text;
      }
    }
    return out;
  }

  compose(next: ChangeSet): ChangeSet {
    if (!(next instanceof TextChangeSet)) {
      throw new TypeError("ChangeSet.compose requires a compatible ChangeSet instance.");
    }
    if (this.newLength !== next.baseLength) {
      throw new RangeError(
        `Cannot compose ChangeSets: left newLength (${this.newLength}) !== right baseLength (${next.baseLength}).`,
      );
    }

    const builder = new OpBuilder();
    let i = 0;
    let j = 0;
    let aOff = 0;
    let bOff = 0;

    while (i < this.ops.length || j < next.ops.length) {
      const a = this.ops[i];
      const b = next.ops[j];

      if (a?.kind === "delete") {
        builder.delete(a.len);
        i++;
        continue;
      }
      if (b?.kind === "insert") {
        builder.insert(b.text);
        j++;
        continue;
      }
      if (!a || !b) {
        throw new RangeError("Mismatched ChangeSet lengths during compose.");
      }

      const aRem = (a.kind === "retain" ? a.len : a.text.length) - aOff;
      const bRem = b.len - bOff;
      const take = Math.min(aRem, bRem);

      if (a.kind === "retain" && b.kind === "retain") {
        builder.retain(take);
      } else if (a.kind === "retain" && b.kind === "delete") {
        builder.delete(take);
      } else if (a.kind === "insert" && b.kind === "retain") {
        builder.insert(a.text.slice(aOff, aOff + take));
      }
      // insert followed by delete cancels out

      aOff += take;
      bOff += take;
      if (aOff === (a.kind === "retain" ? a.len : a.text.length)) {
        i++;
        aOff = 0;
      }
      if (bOff === b.len) {
        j++;
        bOff = 0;
      }
    }

    return new TextChangeSet(builder.build(), this.baseLength, next.newLength);
  }

  invert(doc: Text): ChangeSet {
    if (doc.length !== this.baseLength) {
      throw new RangeError(
        `Cannot invert ChangeSet: baseLength (${this.baseLength}) !== doc.length (${doc.length}).`,
      );
    }

    const builder = new OpBuilder();
    let pos = 0;
    for (const op of this.ops) {
      if (op.kind === "retain") {
        builder.retain(op.len);
        pos += op.len;
      } else if (op.kind === "delete") {
        builder.insert(doc.slice(pos, pos + op.len));
        pos += op.len;
      } else {
        builder.delete(op.text.length);
      }
    }

    return new TextChangeSet(builder.build(), this.newLength, this.baseLength);
  }

  map(other: ChangeSet, bias: -1 | 1 = 1): ChangeSet {
    if (!(other instanceof TextChangeSet)) {
      throw new TypeError("ChangeSet.map requires a compatible ChangeSet instance.");
    }
    if (this.baseLength !== other.baseLength) {
      throw new RangeError(
        `Cannot map ChangeSets with different baseLength (${this.baseLength} vs ${other.baseLength}).`,
      );
    }

    const builder = new OpBuilder();
    let i = 0;
    let j = 0;
    let aOff = 0;
    let bOff = 0;

    while (i < this.ops.length || j < other.ops.length) {
      const a = this.ops[i];
      const b = other.ops[j];

      if (a?.kind === "insert" && b?.kind === "insert") {
        if (bias < 0) {
          builder.insert(a.text);
          i++;
        } else {
          builder.retain(b.text.length);
          j++;
        }
        continue;
      }
      if (a?.kind === "insert") {
        builder.insert(a.text);
        i++;
        continue;
      }
      if (b?.kind === "insert") {
        builder.retain(b.text.length);
        j++;
        continue;
      }
      if (!a || !b) {
        throw new RangeError("Mismatched ChangeSet lengths during map.");
      }

      const aRem = a.len - aOff;
      const bRem = b.len - bOff;
      const take = Math.min(aRem, bRem);

      if (a.kind === "retain" && b.kind === "retain") {
        builder.retain(take);
      } else if (a.kind === "delete" && b.kind === "retain") {
        builder.delete(take);
      }
      // If `other` deleted this span, both retain and delete in `this` collapse to nothing.

      aOff += take;
      bOff += take;
      if (aOff === a.len) {
        i++;
        aOff = 0;
      }
      if (bOff === b.len) {
        j++;
        bOff = 0;
      }
    }

    const mappedOps = builder.build();
    let newLen = 0;
    for (const op of mappedOps) {
      if (op.kind === "retain") newLen += op.len;
      else if (op.kind === "insert") newLen += op.text.length;
    }
    return new TextChangeSet(mappedOps, other.newLength, newLen);
  }

  mapPos(pos: number, assoc: -1 | 1 = 1): number {
    if (pos < 0 || pos > this.baseLength) {
      throw new RangeError(`Position ${pos} is out of bounds for baseLength ${this.baseLength}.`);
    }

    let basePos = 0;
    let newPos = 0;
    for (const op of this.ops) {
      if (op.kind === "retain") {
        if (pos <= basePos + op.len) {
          return newPos + (pos - basePos);
        }
        basePos += op.len;
        newPos += op.len;
      } else if (op.kind === "delete") {
        const end = basePos + op.len;
        if (pos < end || (pos === end && assoc < 0)) {
          return newPos;
        }
        basePos = end;
      } else {
        if (pos === basePos && assoc < 0) {
          return newPos;
        }
        newPos += op.text.length;
      }
    }
    return newPos;
  }

  touchesRange(from: number, to: number): boolean {
    if (from < 0 || to < from || to > this.baseLength) {
      throw new RangeError(`Invalid range [${from}, ${to}] for baseLength ${this.baseLength}.`);
    }

    let pos = 0;
    for (const op of this.ops) {
      if (op.kind === "retain") {
        pos += op.len;
      } else if (op.kind === "delete") {
        const end = pos + op.len;
        if (end > from && pos < to) {
          return true;
        }
        // Zero-width target range touched if deletion crosses or removes it.
        if (from === to && pos <= from && end >= from) {
          return true;
        }
        pos = end;
      } else {
        if (pos >= from && pos <= to) {
          return true;
        }
      }
    }
    return false;
  }

  toChanges(): readonly TextChange[] {
    const changes: TextChange[] = [];
    let pos = 0;
    let i = 0;
    while (i < this.ops.length) {
      const op = this.ops[i]!;
      if (op.kind === "retain") {
        pos += op.len;
        i++;
      } else if (op.kind === "delete") {
        const from = pos;
        const to = pos + op.len;
        pos = to;
        const next = this.ops[i + 1];
        if (next?.kind === "insert") {
          changes.push({ from, to, insert: next.text });
          i += 2;
        } else {
          changes.push({ from, to, insert: "" });
          i++;
        }
      } else {
        changes.push({ from: pos, to: pos, insert: op.text });
        i++;
      }
    }
    return changes;
  }
}

export function createChangeSet(baseLength: number, changes: readonly TextChange[]): ChangeSet {
  if (!Number.isInteger(baseLength) || baseLength < 0) {
    throw new RangeError(`baseLength must be a non-negative integer, got ${baseLength}.`);
  }

  const sorted = [...changes].sort((a, b) => a.from - b.from || a.to - b.to);
  const builder = new OpBuilder();
  let cursor = 0;
  let newLength = 0;

  for (const change of sorted) {
    if (change.from < cursor || change.to < change.from || change.to > baseLength) {
      throw new RangeError(
        `Invalid or overlapping change [${change.from}, ${change.to}] (cursor=${cursor}, baseLength=${baseLength}).`,
      );
    }
    const retainLen = change.from - cursor;
    builder.retain(retainLen);
    newLength += retainLen;

    const delLen = change.to - change.from;
    builder.delete(delLen);
    builder.insert(change.insert);
    newLength += change.insert.length;
    cursor = change.to;
  }

  const tail = baseLength - cursor;
  builder.retain(tail);
  newLength += tail;

  return new TextChangeSet(builder.build(), baseLength, newLength);
}

export function applyChangeSetToString(base: string, changes: ChangeSet): string {
  if (changes instanceof TextChangeSet) {
    return changes.applyToString(base);
  }
  const normalized = createChangeSet(changes.baseLength, changes.toChanges());
  return (normalized as TextChangeSet).applyToString(base);
}
