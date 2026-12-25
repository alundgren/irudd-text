import type { PartOfWindow } from "./arrangement.ts";
import { PAGE_WIDTH, type Box, type Size } from "./window-layout.ts";

const WIDEST_CARD = 330;
const NARROWEST_CARD = 200;
const CARD_HEIGHT_PER_WIDTH = 0.8;
const GAP = 26;
const SIDE_ROOM = 34;
const ROOM_FOR_SEARCH = 76;
const ROOM_ABOVE_BAR = 24;
const BAR_PART = 0.135;
const LOWEST_BAR = 84;
const HIGHEST_BAR = 125;
const ROOM_IN_BAR = 10;
const PARTS_IN_BAR = 3;

export interface StashLayout {
  readonly columns: number;
  readonly card: Size;
  readonly zoom: number;
  readonly grid: Box;
  readonly height: number;
  readonly bar: Box;
  readonly parts: Readonly<Record<PartOfWindow, Box>>;
}

function widthOfCard(columns: number, room: number): number {
  return Math.min(WIDEST_CARD, Math.floor((room - GAP * (columns - 1)) / columns));
}

function heightOf(count: number, columns: number, cardWidth: number): number {
  const rows = Math.ceil(count / columns);
  return Math.max(0, rows * (cardWidth * CARD_HEIGHT_PER_WIDTH + GAP) - GAP);
}

function chooseColumns(count: number, room: Size): number {
  const most = Math.max(1, Math.floor((room.width + GAP) / (NARROWEST_CARD + GAP)));
  let best: number | undefined;
  for (let columns = 1; columns <= most; columns++) {
    const card = widthOfCard(columns, room.width);
    const isAsLarge = best === undefined || card === widthOfCard(best, room.width);
    if (isAsLarge && heightOf(count, columns, card) <= room.height) {
      best = columns;
    }
  }
  return best ?? most;
}

function partsOf(bar: Box): StashLayout["parts"] {
  const width = (bar.width - ROOM_IN_BAR * (PARTS_IN_BAR + 1)) / PARTS_IN_BAR;
  const partAt = (index: number): Box => ({
    left: ROOM_IN_BAR + index * (width + ROOM_IN_BAR),
    top: bar.top + ROOM_IN_BAR,
    width,
    height: bar.height - 2 * ROOM_IN_BAR,
  });
  return { left: partAt(0), full: partAt(1), right: partAt(2) };
}

export function layOutStash(count: number, window: Size): StashLayout {
  const barHeight = Math.max(LOWEST_BAR, Math.min(HIGHEST_BAR, window.height * BAR_PART));
  const bar: Box = {
    left: 0,
    top: window.height - barHeight,
    width: window.width,
    height: barHeight,
  };
  const room = {
    width: Math.max(NARROWEST_CARD, window.width - 2 * SIDE_ROOM),
    height: Math.max(0, bar.top - ROOM_FOR_SEARCH - ROOM_ABOVE_BAR),
  };
  const columns = chooseColumns(count, room);
  const cardWidth = widthOfCard(columns, room.width);
  const inRow = Math.max(1, Math.min(columns, count));
  const gridWidth = inRow * (cardWidth + GAP) - GAP;
  return {
    columns,
    card: { width: cardWidth, height: cardWidth * CARD_HEIGHT_PER_WIDTH },
    zoom: cardWidth / PAGE_WIDTH,
    grid: {
      left: (window.width - gridWidth) / 2,
      top: ROOM_FOR_SEARCH,
      width: gridWidth,
      height: room.height,
    },
    height: heightOf(count, columns, cardWidth),
    bar,
    parts: partsOf(bar),
  };
}

export function cardBoxAt({ grid, card, columns }: StashLayout, index: number): Box {
  return {
    left: grid.left + (index % columns) * (card.width + GAP),
    top: grid.top + Math.floor(index / columns) * (card.height + GAP),
    ...card,
  };
}

export function cardIndexAt(
  { grid, card, columns }: StashLayout,
  x: number,
  y: number,
  last: number,
): number {
  const part = (at: number, size: number): number => Math.floor((at + GAP / 2) / (size + GAP));
  const column = Math.max(0, Math.min(columns - 1, part(x - grid.left, card.width)));
  const row = Math.max(0, part(y - grid.top, card.height));
  return Math.min(last, row * columns + column);
}

export function furthestScroll({ grid, height }: StashLayout): number {
  return Math.max(0, height - grid.height);
}

const STASH_OVERSCAN_ROWS = 1;

export interface StashRange {
  readonly start: number;
  readonly end: number;
}

export function visibleStashRange(
  layout: StashLayout,
  scroll: number,
  scrollGoal: number,
  count: number,
): StashRange {
  if (count === 0) {
    return { start: 0, end: 0 };
  }
  const rowStep = layout.card.height + GAP;
  const minTop = Math.min(scroll, scrollGoal) - STASH_OVERSCAN_ROWS * rowStep;
  const maxBottom =
    Math.max(scroll, scrollGoal) + layout.grid.height + STASH_OVERSCAN_ROWS * rowStep;
  const firstRow = Math.max(0, Math.floor(minTop / rowStep));
  const lastRow = Math.max(firstRow, Math.floor(maxBottom / rowStep));
  const start = Math.min(count, firstRow * layout.columns);
  const end = Math.min(count, (lastRow + 1) * layout.columns);
  return { start, end };
}

export function scrollToSee(layout: StashLayout, index: number, scroll: number): number {
  const box = cardBoxAt(layout, index);
  const top = box.top - layout.grid.top;
  const lowest = top + box.height - layout.grid.height;
  return Math.max(0, Math.min(top, Math.max(lowest, scroll)));
}
