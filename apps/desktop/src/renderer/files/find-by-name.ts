const START_OF_WORD = /[/\\_\-. ]/;
const POINTS_FOR_WORD_START = 8;
const POINTS_FOR_NEXT_LETTER = 6;
const POINTS_IN_FILE_NAME = 4;
const COST_PER_SKIPPED_LETTER = 0.2;
const COST_PER_LETTER = 0.02;

export interface NameFound {
  readonly path: string;
  readonly letters: readonly number[];
}

function startsWord(path: string, index: number): boolean {
  const letter = path[index]!;
  const before = path[index - 1];
  return (
    before === undefined ||
    START_OF_WORD.test(before) ||
    (letter !== letter.toLowerCase() && before === before.toLowerCase())
  );
}

function matchFrom(path: string, lowerPath: string, wanted: string, start: number) {
  const nameStart = path.lastIndexOf("/") + 1;
  const letters: number[] = [];
  let points = 0;
  let from = start;
  for (const letter of wanted) {
    const index = lowerPath.indexOf(letter, from);
    if (index < 0) {
      return undefined;
    }
    points += startsWord(path, index) ? POINTS_FOR_WORD_START : 0;
    points += letters.at(-1) === index - 1 ? POINTS_FOR_NEXT_LETTER : 0;
    points += index >= nameStart ? POINTS_IN_FILE_NAME : 0;
    points -= letters.length === 0 ? 0 : (index - from) * COST_PER_SKIPPED_LETTER;
    letters.push(index);
    from = index + 1;
  }
  return { letters, points: points - path.length * COST_PER_LETTER };
}

function bestMatch(path: string, wanted: string) {
  const lowerPath = path.toLowerCase();
  const nameStart = path.lastIndexOf("/") + 1;
  const starts = new Set([0, nameStart, lowerPath.indexOf(wanted), lowerPath.lastIndexOf(wanted)]);
  let best: ReturnType<typeof matchFrom>;
  for (const start of starts) {
    const match = start < 0 ? undefined : matchFrom(path, lowerPath, wanted, start);
    if (match && (!best || match.points > best.points)) {
      best = match;
    }
  }
  return best;
}

export function findByName(
  paths: readonly string[],
  wanted: string,
  limit: number,
): readonly NameFound[] {
  const letters = wanted.toLowerCase().replaceAll("\\", "/").replace(/\s+/g, "");
  if (letters.length === 0) {
    return paths.slice(0, limit).map((path) => ({ path, letters: [] }));
  }
  return paths
    .flatMap((path) => {
      const match = bestMatch(path, letters);
      return match ? [{ path, ...match }] : [];
    })
    .toSorted((left, right) => right.points - left.points)
    .slice(0, limit)
    .map(({ path, letters: found }) => ({ path, letters: found }));
}
