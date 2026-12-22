import type { ChangeSet, LineInfo, Text } from "./types.ts";

const MAX_LEAF_LENGTH = 2_048;
const FILLED_LEAF_LENGTH = 1_536;
const MIN_LEAF_LENGTH = 512;
const MAX_CHILDREN = 32;
const FILLED_CHILDREN = 24;
const MIN_CHILDREN = 8;
const FIRST_LINE_NUMBER = 1;

interface Leaf {
  readonly length: number;
  readonly lineBreaks: number;
  readonly text: string;
}

interface Branch {
  readonly length: number;
  readonly lineBreaks: number;
  readonly children: readonly RopeNode[];
}

type RopeNode = Leaf | Branch;

function isLeaf(node: RopeNode): node is Leaf {
  return "text" in node;
}

function createLeaf(text: string): Leaf {
  let lineBreaks = 0;
  let index = text.indexOf("\n");
  while (index >= 0) {
    lineBreaks++;
    index = text.indexOf("\n", index + 1);
  }
  return { length: text.length, lineBreaks, text };
}

function createBranch(children: readonly RopeNode[]): Branch {
  let length = 0;
  let lineBreaks = 0;
  for (const child of children) {
    length += child.length;
    lineBreaks += child.lineBreaks;
  }
  return { length, lineBreaks, children };
}

function splitIntoLeaves(text: string): readonly Leaf[] {
  if (text.length === 0) {
    return [];
  }
  if (text.length <= MAX_LEAF_LENGTH) {
    return [createLeaf(text)];
  }
  const leaves: Leaf[] = [];
  for (let start = 0; start < text.length; start += FILLED_LEAF_LENGTH) {
    leaves.push(createLeaf(text.slice(start, start + FILLED_LEAF_LENGTH)));
  }
  return leaves;
}

function groupIntoBranches(nodes: readonly RopeNode[]): readonly Branch[] {
  if (nodes.length === 0) {
    return [];
  }
  if (nodes.length <= MAX_CHILDREN) {
    return [createBranch(nodes)];
  }
  const branches: Branch[] = [];
  for (let start = 0; start < nodes.length; start += FILLED_CHILDREN) {
    branches.push(createBranch(nodes.slice(start, start + FILLED_CHILDREN)));
  }
  return branches;
}

function mergeIfSmall(left: RopeNode, right: RopeNode): RopeNode | undefined {
  if (isLeaf(left) && isLeaf(right)) {
    const combinedLength = left.length + right.length;
    const eitherIsSmall = Math.min(left.length, right.length) < MIN_LEAF_LENGTH;
    return eitherIsSmall && combinedLength <= MAX_LEAF_LENGTH
      ? createLeaf(left.text + right.text)
      : undefined;
  }
  if (!isLeaf(left) && !isLeaf(right)) {
    const combinedCount = left.children.length + right.children.length;
    const eitherIsSmall = Math.min(left.children.length, right.children.length) < MIN_CHILDREN;
    return eitherIsSmall && combinedCount <= MAX_CHILDREN
      ? createBranch([...left.children, ...right.children])
      : undefined;
  }
  return undefined;
}

function joinAndMergeSmall(groups: readonly (readonly RopeNode[])[]): readonly RopeNode[] {
  const joined: RopeNode[] = [];
  for (const group of groups) {
    for (const node of group) {
      const previous = joined[joined.length - 1];
      const merged = previous ? mergeIfSmall(previous, node) : undefined;
      if (merged) {
        joined[joined.length - 1] = merged;
      } else {
        joined.push(node);
      }
    }
  }
  return joined;
}

function findChild(
  branch: Branch,
  offset: number,
): { readonly index: number; readonly start: number } {
  let start = 0;
  for (let index = 0; index < branch.children.length - 1; index++) {
    const end = start + branch.children[index]!.length;
    if (offset <= end) {
      return { index, start };
    }
    start = end;
  }
  return { index: branch.children.length - 1, start };
}

function replaceInNode(
  node: RopeNode,
  from: number,
  to: number,
  insert: string,
): readonly RopeNode[] {
  if (from === to && insert.length === 0) {
    return [node];
  }
  if (isLeaf(node)) {
    return splitIntoLeaves(node.text.slice(0, from) + insert + node.text.slice(to));
  }
  const first = findChild(node, from);
  const last = findChild(node, to);
  const firstChild = node.children[first.index]!;
  const lastChild = node.children[last.index]!;
  const replaced =
    first.index === last.index
      ? replaceInNode(firstChild, from - first.start, to - first.start, insert)
      : [
          ...replaceInNode(firstChild, from - first.start, firstChild.length, insert),
          ...replaceInNode(lastChild, 0, to - last.start, ""),
        ];
  return groupIntoBranches(
    joinAndMergeSmall([
      node.children.slice(0, first.index),
      replaced,
      node.children.slice(last.index + 1),
    ]),
  );
}

function buildRoot(nodes: readonly RopeNode[]): RopeNode {
  let level = nodes;
  while (level.length > 1) {
    level = groupIntoBranches(level);
  }
  let root = level[0] ?? createLeaf("");
  while (!isLeaf(root) && root.children.length === 1) {
    root = root.children[0]!;
  }
  return root;
}

function collectSlices(node: RopeNode, from: number, to: number, slices: string[]): void {
  if (isLeaf(node)) {
    slices.push(from === 0 && to === node.length ? node.text : node.text.slice(from, to));
    return;
  }
  let start = 0;
  for (const child of node.children) {
    if (start >= to) {
      return;
    }
    const end = start + child.length;
    if (end > from) {
      collectSlices(child, Math.max(0, from - start), Math.min(child.length, to - start), slices);
    }
    start = end;
  }
}

function countLineBreaksBefore(root: RopeNode, offset: number): number {
  let node = root;
  let remaining = offset;
  let lineBreaks = 0;
  while (!isLeaf(node)) {
    const { index, start } = findChild(node, remaining);
    for (let before = 0; before < index; before++) {
      lineBreaks += node.children[before]!.lineBreaks;
    }
    remaining -= start;
    node = node.children[index]!;
  }
  let breakIndex = node.text.indexOf("\n");
  while (breakIndex >= 0 && breakIndex < remaining) {
    lineBreaks++;
    breakIndex = node.text.indexOf("\n", breakIndex + 1);
  }
  return lineBreaks;
}

function offsetOfLineBreak(root: RopeNode, breakNumber: number): number {
  let node = root;
  let remaining = breakNumber;
  let offset = 0;
  while (!isLeaf(node)) {
    let index = 0;
    while (remaining > node.children[index]!.lineBreaks) {
      remaining -= node.children[index]!.lineBreaks;
      offset += node.children[index]!.length;
      index++;
    }
    node = node.children[index]!;
  }
  let breakIndex = -1;
  for (let found = 0; found < remaining; found++) {
    breakIndex = node.text.indexOf("\n", breakIndex + 1);
  }
  return offset + breakIndex;
}

function pushChildren(stack: RopeNode[], branch: Branch): void {
  for (let index = branch.children.length - 1; index >= 0; index--) {
    stack.push(branch.children[index]!);
  }
}

function haveSameText(leftRoot: RopeNode, rightRoot: RopeNode): boolean {
  if (leftRoot.length !== rightRoot.length || leftRoot.lineBreaks !== rightRoot.lineBreaks) {
    return false;
  }
  const leftStack: RopeNode[] = [leftRoot];
  const rightStack: RopeNode[] = [rightRoot];
  while (leftStack.length > 0 && rightStack.length > 0) {
    const left = leftStack.pop()!;
    const right = rightStack.pop()!;
    if (left === right) {
      continue;
    }
    if (isLeaf(left) && isLeaf(right)) {
      const shared = Math.min(left.length, right.length);
      if (left.text.slice(0, shared) !== right.text.slice(0, shared)) {
        return false;
      }
      if (left.length > shared) {
        leftStack.push(createLeaf(left.text.slice(shared)));
      }
      if (right.length > shared) {
        rightStack.push(createLeaf(right.text.slice(shared)));
      }
    } else if (!isLeaf(left) && (isLeaf(right) || left.length >= right.length)) {
      pushChildren(leftStack, left);
      rightStack.push(right);
    } else if (!isLeaf(right)) {
      leftStack.push(left);
      pushChildren(rightStack, right);
    }
  }
  return true;
}

export class RopeText implements Text {
  private readonly root: RopeNode;

  private constructor(root: RopeNode) {
    this.root = root;
  }

  static of(content: string): RopeText {
    return new RopeText(buildRoot(splitIntoLeaves(content)));
  }

  get length(): number {
    return this.root.length;
  }

  get lines(): number {
    return this.root.lineBreaks + 1;
  }

  toString(): string {
    return this.slice(0);
  }

  charCodeAt(offset: number): number {
    if (offset < 0 || offset >= this.length) {
      return Number.NaN;
    }
    let node = this.root;
    let remaining = offset;
    while (!isLeaf(node)) {
      const { index, start } = findChild(node, remaining + 1);
      remaining -= start;
      node = node.children[index]!;
    }
    return node.text.charCodeAt(remaining);
  }

  slice(from: number, to: number = this.length): string {
    if (from < 0 || to < from || to > this.length) {
      throw new RangeError(`Invalid slice [${from}, ${to}] for length ${this.length}.`);
    }
    const slices: string[] = [];
    collectSlices(this.root, from, to, slices);
    return slices.join("");
  }

  line(lineNumber: number): LineInfo {
    if (
      !Number.isInteger(lineNumber) ||
      lineNumber < FIRST_LINE_NUMBER ||
      lineNumber > this.lines
    ) {
      throw new RangeError(`Line ${lineNumber} out of range ${FIRST_LINE_NUMBER}..${this.lines}.`);
    }
    const from =
      lineNumber === FIRST_LINE_NUMBER ? 0 : offsetOfLineBreak(this.root, lineNumber - 1) + 1;
    const to = lineNumber === this.lines ? this.length : offsetOfLineBreak(this.root, lineNumber);
    let cachedText: string | undefined;
    const readText = (): string => (cachedText ??= this.slice(from, to));
    return {
      number: lineNumber,
      from,
      to,
      get text() {
        return readText();
      },
    };
  }

  lineAt(offset: number): LineInfo {
    if (offset < 0 || offset > this.length) {
      throw new RangeError(`Offset ${offset} out of range 0..${this.length}.`);
    }
    return this.line(countLineBreaksBefore(this.root, offset) + FIRST_LINE_NUMBER);
  }

  equals(other: Text): boolean {
    return other instanceof RopeText
      ? haveSameText(this.root, other.root)
      : this.length === other.length && this.toString() === other.toString();
  }

  apply(changeSet: ChangeSet): Text {
    if (changeSet.baseLength !== this.length) {
      throw new RangeError(
        `ChangeSet baseLength (${changeSet.baseLength}) does not match document length (${this.length}).`,
      );
    }
    let root = this.root;
    const changes = changeSet.toChanges();
    for (let index = changes.length - 1; index >= 0; index--) {
      const { from, to, insert } = changes[index]!;
      root = buildRoot(replaceInNode(root, from, to, insert));
    }
    return root === this.root ? this : new RopeText(root);
  }
}
