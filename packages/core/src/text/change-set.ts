import {
  OperationBuilder,
  composeOperationLists,
  computeResultLength,
  mapOperationLists,
  type EditOperation,
} from "./operations.ts";
import type { ChangeSet, MapBias, PositionAssociation, Text, TextChange } from "./types.ts";

function rangeTouchedByDelete(
  deleteStart: number,
  deleteEnd: number,
  rangeStart: number,
  rangeEnd: number,
): boolean {
  return deleteStart <= rangeEnd && deleteEnd >= rangeStart;
}

function followingInsertLength(operations: readonly EditOperation[], index: number): number {
  const following = operations[index + 1];
  return following?.kind === "insert" ? following.text.length : 0;
}

function mapPositionAcrossOperations(
  operations: readonly EditOperation[],
  offset: number,
  association: PositionAssociation,
): number {
  let basePosition = 0;
  let newPosition = 0;

  for (let index = 0; index < operations.length; index++) {
    const operation = operations[index]!;
    if (operation.kind === "retain") {
      const retainEnd = basePosition + operation.length;
      if (offset < retainEnd || (offset === retainEnd && association < 0)) {
        return newPosition + (offset - basePosition);
      }
      basePosition = retainEnd;
      newPosition += operation.length;
      continue;
    }
    if (operation.kind === "delete") {
      const deleteEnd = basePosition + operation.length;
      const insertLength = followingInsertLength(operations, index);
      if (offset < deleteEnd || (offset === deleteEnd && association < 0)) {
        return association < 0 ? newPosition : newPosition + insertLength;
      }
      basePosition = deleteEnd;
      if (insertLength > 0) {
        newPosition += insertLength;
        index++;
      }
      continue;
    }
    if (offset === basePosition) {
      return association < 0 ? newPosition : newPosition + operation.text.length;
    }
    newPosition += operation.text.length;
  }
  return newPosition;
}

class TextChangeSet implements ChangeSet {
  readonly baseLength: number;
  readonly newLength: number;
  readonly empty: boolean;
  private readonly operations: readonly EditOperation[];

  constructor(operations: readonly EditOperation[], baseLength: number, newLength: number) {
    this.operations = operations;
    this.baseLength = baseLength;
    this.newLength = newLength;
    this.empty = operations.every((operation) => operation.kind === "retain");
  }

  applyToString(baseContent: string): string {
    if (baseContent.length !== this.baseLength) {
      throw new RangeError(
        `ChangeSet baseLength (${this.baseLength}) does not match document length (${baseContent.length}).`,
      );
    }
    if (this.empty) return baseContent;

    let result = "";
    let position = 0;
    for (const operation of this.operations) {
      if (operation.kind === "retain") {
        result += baseContent.slice(position, position + operation.length);
        position += operation.length;
      } else if (operation.kind === "delete") {
        position += operation.length;
      } else {
        result += operation.text;
      }
    }
    return result;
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

    const composed = composeOperationLists(this.operations, next.operations);
    return new TextChangeSet(composed, this.baseLength, next.newLength);
  }

  invert(baseDocument: Text): ChangeSet {
    if (baseDocument.length !== this.baseLength) {
      throw new RangeError(
        `Cannot invert ChangeSet: baseLength (${this.baseLength}) !== baseDocument.length (${baseDocument.length}).`,
      );
    }

    const builder = new OperationBuilder();
    let position = 0;
    for (const operation of this.operations) {
      if (operation.kind === "retain") {
        builder.retain(operation.length);
        position += operation.length;
      } else if (operation.kind === "delete") {
        builder.insert(baseDocument.slice(position, position + operation.length));
        position += operation.length;
      } else {
        builder.delete(operation.text.length);
      }
    }

    return new TextChangeSet(builder.build(), this.newLength, this.baseLength);
  }

  map(other: ChangeSet, bias: MapBias = 1): ChangeSet {
    if (!(other instanceof TextChangeSet)) {
      throw new TypeError("ChangeSet.map requires a compatible ChangeSet instance.");
    }
    if (this.baseLength !== other.baseLength) {
      throw new RangeError(
        `Cannot map ChangeSets with different baseLength (${this.baseLength} vs ${other.baseLength}).`,
      );
    }

    const mappedOperations = mapOperationLists(this.operations, other.operations, bias);
    return new TextChangeSet(
      mappedOperations,
      other.newLength,
      computeResultLength(mappedOperations),
    );
  }

  mapPos(offset: number, association: PositionAssociation = 1): number {
    if (offset < 0 || offset > this.baseLength) {
      throw new RangeError(`Offset ${offset} is out of bounds for baseLength ${this.baseLength}.`);
    }
    return mapPositionAcrossOperations(this.operations, offset, association);
  }

  touchesRange(from: number, to: number): boolean {
    if (from < 0 || to < from || to > this.baseLength) {
      throw new RangeError(`Invalid range [${from}, ${to}] for baseLength ${this.baseLength}.`);
    }

    let position = 0;
    for (let index = 0; index < this.operations.length; index++) {
      const operation = this.operations[index]!;
      if (operation.kind === "retain") {
        position += operation.length;
      } else if (operation.kind === "delete") {
        const deleteEnd = position + operation.length;
        if (rangeTouchedByDelete(position, deleteEnd, from, to)) {
          return true;
        }
        position = deleteEnd;
        if (this.operations[index + 1]?.kind === "insert") {
          index++;
        }
      } else if (position >= from && position <= to) {
        return true;
      }
    }
    return false;
  }

  toChanges(): readonly TextChange[] {
    const changes: TextChange[] = [];
    let position = 0;
    let index = 0;

    while (index < this.operations.length) {
      const operation = this.operations[index]!;
      if (operation.kind === "retain") {
        position += operation.length;
        index++;
      } else if (operation.kind === "delete") {
        const from = position;
        const to = position + operation.length;
        position = to;
        const following = this.operations[index + 1];
        if (following?.kind === "insert") {
          changes.push({ from, to, insert: following.text });
          index += 2;
        } else {
          changes.push({ from, to, insert: "" });
          index++;
        }
      } else {
        changes.push({ from: position, to: position, insert: operation.text });
        index++;
      }
    }
    return changes;
  }
}

export function createChangeSet(baseLength: number, changes: readonly TextChange[]): ChangeSet {
  if (!Number.isInteger(baseLength) || baseLength < 0) {
    throw new RangeError(`baseLength must be a non-negative integer, got ${baseLength}.`);
  }

  const sortedChanges = [...changes].sort(
    (left, right) => left.from - right.from || left.to - right.to,
  );
  const builder = new OperationBuilder();
  let cursor = 0;
  let newLength = 0;

  for (const change of sortedChanges) {
    if (change.from < cursor || change.to < change.from || change.to > baseLength) {
      throw new RangeError(
        `Invalid or overlapping change [${change.from}, ${change.to}] (cursor=${cursor}, baseLength=${baseLength}).`,
      );
    }
    const retainLength = change.from - cursor;
    builder.retain(retainLength);
    newLength += retainLength;

    builder.delete(change.to - change.from);
    builder.insert(change.insert);
    newLength += change.insert.length;
    cursor = change.to;
  }

  const trailingRetainLength = baseLength - cursor;
  builder.retain(trailingRetainLength);
  newLength += trailingRetainLength;

  return new TextChangeSet(builder.build(), baseLength, newLength);
}

export function applyChangeSetToString(baseContent: string, changeSet: ChangeSet): string {
  if (changeSet instanceof TextChangeSet) {
    return changeSet.applyToString(baseContent);
  }
  const normalized = createChangeSet(changeSet.baseLength, changeSet.toChanges());
  return (normalized as TextChangeSet).applyToString(baseContent);
}
