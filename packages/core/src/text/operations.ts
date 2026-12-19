import type { MapBias } from "./types.ts";

export type EditOperation =
  | { readonly kind: "retain"; readonly length: number }
  | { readonly kind: "delete"; readonly length: number }
  | { readonly kind: "insert"; readonly text: string };

interface CursorState {
  index: number;
  offset: number;
}

export class OperationBuilder {
  private readonly operations: EditOperation[] = [];

  retain(length: number): void {
    if (length <= 0) return;
    const last = this.operations[this.operations.length - 1];
    if (last?.kind === "retain") {
      this.operations[this.operations.length - 1] = {
        kind: "retain",
        length: last.length + length,
      };
      return;
    }
    this.operations.push({ kind: "retain", length });
  }

  delete(length: number): void {
    if (length <= 0) return;
    const last = this.operations[this.operations.length - 1];
    if (last?.kind === "delete") {
      this.operations[this.operations.length - 1] = {
        kind: "delete",
        length: last.length + length,
      };
      return;
    }
    if (last?.kind === "insert") {
      this.insertDeleteBeforeTrailingInsert(length);
      return;
    }
    this.operations.push({ kind: "delete", length });
  }

  insert(text: string): void {
    if (text.length === 0) return;
    const last = this.operations[this.operations.length - 1];
    if (last?.kind === "insert") {
      this.operations[this.operations.length - 1] = {
        kind: "insert",
        text: last.text + text,
      };
      return;
    }
    this.operations.push({ kind: "insert", text });
  }

  build(): readonly EditOperation[] {
    return this.operations;
  }

  private insertDeleteBeforeTrailingInsert(length: number): void {
    const previous = this.operations[this.operations.length - 2];
    if (previous?.kind === "delete") {
      this.operations[this.operations.length - 2] = {
        kind: "delete",
        length: previous.length + length,
      };
      return;
    }
    this.operations.splice(this.operations.length - 1, 0, { kind: "delete", length });
  }
}

function advanceCursor(cursor: CursorState, consumed: number, operationLength: number): void {
  cursor.offset += consumed;
  if (cursor.offset === operationLength) {
    cursor.index++;
    cursor.offset = 0;
  }
}

export function computeResultLength(operations: readonly EditOperation[]): number {
  let total = 0;
  for (const operation of operations) {
    if (operation.kind === "retain") total += operation.length;
    else if (operation.kind === "insert") total += operation.text.length;
  }
  return total;
}

function emitComposedSlice(
  builder: OperationBuilder,
  first: Exclude<EditOperation, { readonly kind: "delete" }>,
  second: Exclude<EditOperation, { readonly kind: "insert" }>,
  firstOffset: number,
  take: number,
): void {
  if (first.kind === "retain" && second.kind === "retain") {
    builder.retain(take);
  } else if (first.kind === "retain" && second.kind === "delete") {
    builder.delete(take);
  } else if (first.kind === "insert" && second.kind === "retain") {
    builder.insert(first.text.slice(firstOffset, firstOffset + take));
  }
}

export function composeOperationLists(
  firstOperations: readonly EditOperation[],
  secondOperations: readonly EditOperation[],
): readonly EditOperation[] {
  const builder = new OperationBuilder();
  const firstCursor: CursorState = { index: 0, offset: 0 };
  const secondCursor: CursorState = { index: 0, offset: 0 };

  while (
    firstCursor.index < firstOperations.length ||
    secondCursor.index < secondOperations.length
  ) {
    const first = firstOperations[firstCursor.index];
    const second = secondOperations[secondCursor.index];

    if (first?.kind === "delete") {
      builder.delete(first.length);
      firstCursor.index++;
      continue;
    }
    if (second?.kind === "insert") {
      builder.insert(second.text);
      secondCursor.index++;
      continue;
    }
    if (!first || !second) {
      throw new RangeError("Mismatched ChangeSet lengths during compose.");
    }

    const firstLength = first.kind === "retain" ? first.length : first.text.length;
    const take = Math.min(firstLength - firstCursor.offset, second.length - secondCursor.offset);
    emitComposedSlice(builder, first, second, firstCursor.offset, take);
    advanceCursor(firstCursor, take, firstLength);
    advanceCursor(secondCursor, take, second.length);
  }

  return builder.build();
}

function handleLeadingInsertDuringMap(
  builder: OperationBuilder,
  target: EditOperation | undefined,
  other: EditOperation | undefined,
  targetCursor: CursorState,
  otherCursor: CursorState,
  bias: MapBias,
): boolean {
  if (target?.kind === "insert" && other?.kind === "insert") {
    if (bias < 0) {
      builder.insert(target.text);
      targetCursor.index++;
    } else {
      builder.retain(other.text.length);
      otherCursor.index++;
    }
    return true;
  }
  if (target?.kind === "insert") {
    builder.insert(target.text);
    targetCursor.index++;
    return true;
  }
  if (other?.kind === "insert") {
    builder.retain(other.text.length);
    otherCursor.index++;
    return true;
  }
  return false;
}

export function mapOperationLists(
  targetOperations: readonly EditOperation[],
  otherOperations: readonly EditOperation[],
  bias: MapBias,
): readonly EditOperation[] {
  const builder = new OperationBuilder();
  const targetCursor: CursorState = { index: 0, offset: 0 };
  const otherCursor: CursorState = { index: 0, offset: 0 };

  while (
    targetCursor.index < targetOperations.length ||
    otherCursor.index < otherOperations.length
  ) {
    const target = targetOperations[targetCursor.index];
    const other = otherOperations[otherCursor.index];

    if (handleLeadingInsertDuringMap(builder, target, other, targetCursor, otherCursor, bias)) {
      continue;
    }
    if (!target || !other || target.kind === "insert" || other.kind === "insert") {
      throw new RangeError("Mismatched ChangeSet lengths during map.");
    }

    const take = Math.min(target.length - targetCursor.offset, other.length - otherCursor.offset);
    if (other.kind === "retain") {
      if (target.kind === "retain") builder.retain(take);
      else builder.delete(take);
    }

    advanceCursor(targetCursor, take, target.length);
    advanceCursor(otherCursor, take, other.length);
  }

  return builder.build();
}
