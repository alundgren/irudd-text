import type { Drawing, Lane, Look, Message, Shapes, TextRow, Tone, TreeNode } from "./walk.ts";
import { arrowPath } from "../glass/mark-geometry.ts";

const PAGE_WIDTH = 640;
const LANE_HEAD_HEIGHT = 54;
const MESSAGE_HEIGHT = 46;
const LANE_ROOM = 14;
const NAME_WIDTH = 128;
const ROW_HEIGHT = 50;
const CELL_HEIGHT = 32;
const WIDEST_LETTER = 11;
const TREE_LEVEL = 86;
const TREE_NODE_HEIGHT = 46;
const TREE_GAP = 14;
const TREE_LETTER = 8.6;
const NARROWEST_NODE = 58;

export interface PlacedBox {
  readonly id: string;
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly text?: string | undefined;
  readonly sub?: string | undefined;
  readonly tone: Tone;
  readonly look: Look | "cell" | "name" | "lifeline" | "said";
  readonly letter?: number;
  readonly picture?: string | undefined;
  readonly file?: string | undefined;
  readonly line?: number | undefined;
}

export interface PlacedLink {
  readonly id: string;
  readonly path: string;
  readonly text?: string | undefined;
  readonly middle: { readonly x: number; readonly y: number };
  readonly tone: Tone;
  readonly isDashed: boolean;
}

export interface LaidOut {
  readonly width: number;
  readonly height: number;
  readonly boxes: readonly PlacedBox[];
  readonly links: readonly PlacedLink[];
}

interface Spot {
  readonly x: number;
  readonly y: number;
}

function middleOf({ left, top, width, height }: PlacedBox): Spot {
  return { x: left + width / 2, y: top + height / 2 };
}

function curveBetween(
  from: PlacedBox,
  to: PlacedBox,
  isAlwaysDown = false,
): Pick<PlacedLink, "path" | "middle"> {
  const [start, end] = [middleOf(from), middleOf(to)];
  const across = Math.abs(end.x - start.x) - (from.width + to.width) / 2;
  const down = Math.abs(end.y - start.y) - (from.height + to.height) / 2;
  const isAcross = !isAlwaysDown && across >= down;
  const way = isAcross ? Math.sign(end.x - start.x) || 1 : Math.sign(end.y - start.y) || 1;
  const leave: Spot = isAcross
    ? { x: start.x + (way * from.width) / 2, y: start.y }
    : { x: start.x, y: start.y + (way * from.height) / 2 };
  const reach: Spot = isAcross
    ? { x: end.x - way * (to.width / 2 + 4), y: end.y }
    : { x: end.x, y: end.y - way * (to.height / 2 + 4) };
  const bend = Math.max(14, Math.abs(isAcross ? reach.x - leave.x : reach.y - leave.y) / 2) * way;
  const one: Spot = isAcross
    ? { x: leave.x + bend, y: leave.y }
    : { x: leave.x, y: leave.y + bend };
  const two: Spot = isAcross
    ? { x: reach.x - bend, y: reach.y }
    : { x: reach.x, y: reach.y - bend };
  const before: Spot = isAcross
    ? { x: reach.x - way, y: reach.y }
    : { x: reach.x, y: reach.y - way };
  const head = arrowPath(before, reach).replace(/^M[^M]*/, "");
  return {
    path: `M${leave.x},${leave.y}C${one.x},${one.y} ${two.x},${two.y} ${reach.x},${reach.y}${head}`,
    middle: { x: (leave.x + reach.x) / 2, y: (leave.y + reach.y) / 2 },
  };
}

function layOutShapes({ width, height, boxes, links }: Shapes): LaidOut {
  const placed = boxes.map(({ x, y, w, h, ...box }): PlacedBox => ({
    ...box,
    left: x,
    top: y,
    width: w,
    height: h,
  }));
  const at = new Map(placed.map((box) => [box.id, box]));
  return {
    width,
    height,
    boxes: placed,
    links: links.flatMap(({ from, to, ...link }) => {
      const [start, end] = [at.get(from), at.get(to)];
      return start && end ? [{ ...link, ...curveBetween(start, end) }] : [];
    }),
  };
}

function layOutMessages(
  lanes: readonly Lane[],
  messages: readonly Message[],
  mostMessages: number,
): LaidOut {
  const laneWidth = PAGE_WIDTH / Math.max(1, lanes.length);
  const shownFrom = Math.max(0, messages.length - mostMessages);
  const rows = Math.min(mostMessages, Math.max(3, messages.length));
  const height = LANE_HEAD_HEIGHT + 20 + rows * MESSAGE_HEIGHT;
  const middleOfLane = (id: string): number =>
    (lanes.findIndex((lane) => lane.id === id) + 0.5) * laneWidth;
  const boxes = lanes.flatMap((lane, index): PlacedBox[] => [
    {
      id: `lane ${lane.id}`,
      left: index * laneWidth + LANE_ROOM / 2,
      top: 0,
      width: laneWidth - LANE_ROOM,
      height: LANE_HEAD_HEIGHT,
      text: lane.name,
      sub: lane.sub,
      tone: "plain",
      look: "card",
    },
    {
      id: `line ${lane.id}`,
      left: (index + 0.5) * laneWidth - 1,
      top: LANE_HEAD_HEIGHT,
      width: 2,
      height: height - LANE_HEAD_HEIGHT,
      tone: "plain",
      look: "lifeline",
    },
  ]);
  if (shownFrom > 0) {
    boxes.push({
      id: "earlier",
      left: 0,
      top: LANE_HEAD_HEIGHT + 3,
      width: PAGE_WIDTH,
      height: 16,
      sub: `${shownFrom} earlier`,
      tone: "plain",
      look: "words",
    });
  }
  const links: PlacedLink[] = [];
  messages.forEach(({ from, to, text, tone }, index) => {
    if (index < shownFrom) {
      return;
    }
    const y = LANE_HEAD_HEIGHT + 40 + (index - shownFrom) * MESSAGE_HEIGHT;
    const [start, end] = [middleOfLane(from), middleOfLane(to)];
    const isLast = index === messages.length - 1;
    const shownTone = tone === "plain" ? (isLast ? "lit" : "faint") : tone;
    if (from === to) {
      const width = Math.min(laneWidth * 1.6, text.length * 7.2 + 26);
      boxes.push({
        id: `message ${index}`,
        left: Math.max(0, Math.min(PAGE_WIDTH - width, start - width / 2)),
        top: y - 17,
        width,
        height: 28,
        text,
        tone: shownTone,
        look: "said",
      });
      return;
    }
    const way = Math.sign(end - start);
    links.push({
      id: `message ${index}`,
      path: arrowPath({ x: start + way * 4, y }, { x: end - way * 5, y }),
      middle: { x: (start + end) / 2, y },
      text,
      tone: shownTone,
      isDashed: false,
    });
  });
  return { width: PAGE_WIDTH, height, boxes, links };
}

function layOutText(rows: readonly TextRow[]): LaidOut {
  const lengthOf = (row: TextRow): number =>
    row.parts.reduce((total, part) => total + Math.max(1, part.text.length), 0);
  const longest = Math.max(1, ...rows.map(lengthOf));
  const mostParts = Math.max(1, ...rows.map((row) => row.parts.length));
  const room = PAGE_WIDTH - NAME_WIDTH - mostParts * 11;
  const letter = Math.min(WIDEST_LETTER, room / longest);
  const boxes = rows.flatMap((row, index): PlacedBox[] => {
    const top = index * ROW_HEIGHT + 8;
    let left = NAME_WIDTH;
    const cells = row.parts.map(({ id, text, tone }, number): PlacedBox => {
      const width = Math.max(1, text.length) * letter + 8;
      const cell: PlacedBox = {
        id: `${row.name} ${id ?? number}`,
        left,
        top,
        width,
        height: CELL_HEIGHT,
        text,
        tone,
        look: "cell",
        letter,
      };
      left += width + 3;
      return cell;
    });
    const name: PlacedBox = {
      id: `name ${row.name}`,
      left: 0,
      top,
      width: NAME_WIDTH - 14,
      height: CELL_HEIGHT,
      text: row.name,
      tone: "plain",
      look: "name",
    };
    return [name, ...cells];
  });
  return { width: PAGE_WIDTH, height: rows.length * ROW_HEIGHT + 4, boxes, links: [] };
}

function layOutTree(root: TreeNode): LaidOut {
  const boxes: PlacedBox[] = [];
  const pairs: (readonly [PlacedBox, PlacedBox])[] = [];
  let deepest = 0;
  const place = (node: TreeNode, left: number, depth: number): PlacedBox & { room: number } => {
    deepest = Math.max(deepest, depth);
    const longest = Math.max(node.text.length, (node.sub?.length ?? 0) * 0.85);
    const own = Math.max(NARROWEST_NODE, longest * TREE_LETTER + 22);
    let at = left;
    const children = node.children.map((child) => {
      const placed = place(child, at, depth + 1);
      at += placed.room + TREE_GAP;
      return placed;
    });
    const below = Math.max(0, at - left - TREE_GAP);
    const room = Math.max(own, below);
    const [first, last] = [children[0], children.at(-1)];
    const middle = first && last ? (middleOf(first).x + middleOf(last).x) / 2 : left + room / 2;
    const box: PlacedBox = {
      id: node.id,
      left: Math.max(left, middle - own / 2),
      top: depth * TREE_LEVEL + 4,
      width: own,
      height: TREE_NODE_HEIGHT,
      text: node.text,
      sub: node.sub,
      tone: node.tone,
      look: "card",
    };
    boxes.push(box);
    children.forEach((child) => pairs.push([box, child]));
    return { ...box, room };
  };
  const { room } = place(root, 0, 0);
  const width = Math.max(PAGE_WIDTH, room);
  const shift = (width - room) / 2;
  const moved = (box: PlacedBox): PlacedBox => ({ ...box, left: box.left + shift });
  return {
    width,
    height: deepest * TREE_LEVEL + TREE_NODE_HEIGHT + 12,
    boxes: boxes.map(moved),
    links: pairs.map(([parent, child]) => ({
      id: `${parent.id} to ${child.id}`,
      ...curveBetween(moved(parent), moved(child), true),
      tone: child.tone === "faint" ? "faint" : child.tone === "plain" ? "plain" : child.tone,
      isDashed: false,
    })),
  };
}

export function layOut(drawing: Drawing, mostMessages: number): LaidOut {
  switch (drawing.kind) {
    case "shapes":
      return layOutShapes(drawing.shapes);
    case "messages":
      return layOutMessages(drawing.lanes, drawing.messages, mostMessages);
    case "text":
      return layOutText(drawing.rows);
    case "tree":
      return layOutTree(drawing.tree);
  }
}
