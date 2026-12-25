import { RopeText, createChangeSet } from "../../../packages/core/src/index.ts";

interface Node {
  readonly length: number;
  readonly lineBreaks: number;
  readonly text?: string;
  readonly children?: readonly Node[];
}

const names = new Map<Node, string>();
const nameOf = (node: Node): string => {
  const known = names.get(node) ?? `n${names.size + 1}`;
  names.set(node, known);
  return known;
};
const drawn = (node: Node): object => ({
  id: nameOf(node),
  length: node.length,
  lineBreaks: node.lineBreaks,
  ...(node.children ? { children: node.children.map(drawn) } : {}),
});
Object.assign(globalThis, {
  nameOf,
  __whole: (text: object) => drawn((text as { root: Node }).root),
});

const line = "The quick brown fox jumps over the lazy dog.\n";
const before = RopeText.of(line.repeat(2_450));
const place = before.length / 2 + 200;
const after = before.apply(
  createChangeSet(before.length, [{ from: place, to: place, insert: "!" }]),
);
const undone = after.apply(
  createChangeSet(after.length, [{ from: place, to: place + 1, insert: "" }]),
);
const isSame = undone.equals(before);
const line900 = after.line(900);
process.stdout.write(JSON.stringify({ isSame, line900: line900.from, before: before.lines }));
