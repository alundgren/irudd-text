const UINT32_RANGE = 0x1_0000_0000;
const MULBERRY_INCREMENT = 0x6d2b79f5;

export interface SeededRandom {
  readonly fraction: () => number;
  readonly integerBelow: (exclusiveMax: number) => number;
  readonly chance: (probability: number) => boolean;
  readonly pick: <Item>(items: readonly Item[]) => Item;
}

export function createSeededRandom(seed: number): SeededRandom {
  let state = seed >>> 0;
  const fraction = (): number => {
    state = (state + MULBERRY_INCREMENT) >>> 0;
    let mixed = state;
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / UINT32_RANGE;
  };
  const integerBelow = (exclusiveMax: number): number => Math.floor(fraction() * exclusiveMax);
  return {
    fraction,
    integerBelow,
    chance: (probability) => fraction() < probability,
    pick: (items) => {
      if (items.length === 0) {
        throw new Error("Cannot pick from an empty list.");
      }
      return items[integerBelow(items.length)]!;
    },
  };
}
