const POINTS_FOR_WORD_START = 8;
const POINTS_FOR_NEXT_LETTER = 6;
const POINTS_IN_FILE_NAME = 4;
const COST_PER_SKIPPED_LETTER = 0.2;
const COST_PER_LETTER = 0.02;

export interface NameFound {
  readonly path: string;
  readonly letters: readonly number[];
}

export interface PreparedPath {
  readonly path: string;
  readonly lowerPath: string;
  readonly nameStart: number;
}

interface ScoredMatch {
  readonly path: string;
  readonly letters: readonly number[];
  readonly points: number;
}

const SLASH_CODE = "/".charCodeAt(0);
const BACKSLASH_CODE = "\\".charCodeAt(0);
const UNDERSCORE_CODE = "_".charCodeAt(0);
const HYPHEN_CODE = "-".charCodeAt(0);
const DOT_CODE = ".".charCodeAt(0);
const SPACE_CODE = " ".charCodeAt(0);
const UPPER_A_CODE = "A".charCodeAt(0);
const UPPER_Z_CODE = "Z".charCodeAt(0);
const ASCII_LIMIT = 128;

function isWordSeparator(code: number): boolean {
  return (
    code === SLASH_CODE ||
    code === BACKSLASH_CODE ||
    code === UNDERSCORE_CODE ||
    code === HYPHEN_CODE ||
    code === DOT_CODE ||
    code === SPACE_CODE
  );
}

function isCamelBoundary(path: string, index: number): boolean {
  const letterCode = path.charCodeAt(index);
  const beforeCode = path.charCodeAt(index - 1);
  if (letterCode >= UPPER_A_CODE && letterCode <= UPPER_Z_CODE) {
    if (beforeCode < ASCII_LIMIT) {
      return beforeCode < UPPER_A_CODE || beforeCode > UPPER_Z_CODE;
    }
    const before = path[index - 1]!;
    return before === before.toLowerCase();
  }
  if (letterCode < ASCII_LIMIT) {
    return false;
  }
  const letter = path[index]!;
  const before = path[index - 1]!;
  return letter !== letter.toLowerCase() && before === before.toLowerCase();
}

function startsWord(path: string, index: number): boolean {
  if (index === 0) {
    return true;
  }
  return isWordSeparator(path.charCodeAt(index - 1)) || isCamelBoundary(path, index);
}

function matchFrom(
  prepared: PreparedPath,
  wanted: string,
  start: number,
): { readonly letters: readonly number[]; readonly points: number } | undefined {
  const { path, lowerPath, nameStart } = prepared;
  const letters: number[] = [];
  let points = 0;
  let from = start;
  let previousIndex = -2;
  for (let i = 0; i < wanted.length; i++) {
    const index = lowerPath.indexOf(wanted[i]!, from);
    if (index < 0) {
      return undefined;
    }
    if (startsWord(path, index)) {
      points += POINTS_FOR_WORD_START;
    }
    if (previousIndex === index - 1) {
      points += POINTS_FOR_NEXT_LETTER;
    }
    if (index >= nameStart) {
      points += POINTS_IN_FILE_NAME;
    }
    if (i > 0) {
      points -= (index - from) * COST_PER_SKIPPED_LETTER;
    }
    letters.push(index);
    previousIndex = index;
    from = index + 1;
  }
  return { letters, points: points - path.length * COST_PER_LETTER };
}

function bestMatch(
  prepared: PreparedPath,
  wanted: string,
): { readonly letters: readonly number[]; readonly points: number } | undefined {
  const { lowerPath, nameStart } = prepared;
  if (lowerPath.indexOf(wanted[0]!) < 0) {
    return undefined;
  }
  let best = matchFrom(prepared, wanted, 0);
  if (!best) {
    return undefined;
  }
  if (nameStart > 0) {
    const atName = matchFrom(prepared, wanted, nameStart);
    if (atName && atName.points > best.points) {
      best = atName;
    }
  }
  const firstExact = lowerPath.indexOf(wanted);
  if (firstExact > 0 && firstExact !== nameStart) {
    const atFirst = matchFrom(prepared, wanted, firstExact);
    if (atFirst && atFirst.points > best.points) {
      best = atFirst;
    }
  }
  if (firstExact >= 0) {
    const lastExact = lowerPath.lastIndexOf(wanted);
    if (lastExact > firstExact && lastExact !== nameStart) {
      const atLast = matchFrom(prepared, wanted, lastExact);
      if (atLast && atLast.points > best.points) {
        best = atLast;
      }
    }
  }
  return best;
}

export function preparePaths(paths: readonly string[]): readonly PreparedPath[] {
  const prepared: PreparedPath[] = [];
  for (let index = 0; index < paths.length; index++) {
    const path = paths[index]!;
    prepared.push({
      path,
      lowerPath: path.toLowerCase(),
      nameStart: path.lastIndexOf("/") + 1,
    });
  }
  return prepared;
}

export function findPreparedByName(
  preparedPaths: readonly PreparedPath[],
  wanted: string,
  limit: number,
): readonly NameFound[] {
  const letters = wanted.toLowerCase().replaceAll("\\", "/").replace(/\s+/g, "");
  if (letters.length === 0) {
    const count = Math.min(limit, preparedPaths.length);
    const result: NameFound[] = [];
    for (let index = 0; index < count; index++) {
      result.push({ path: preparedPaths[index]!.path, letters: [] });
    }
    return result;
  }
  const matches: ScoredMatch[] = [];
  for (let index = 0; index < preparedPaths.length; index++) {
    const prepared = preparedPaths[index]!;
    const match = bestMatch(prepared, letters);
    if (match) {
      matches.push({ path: prepared.path, letters: match.letters, points: match.points });
    }
  }
  matches.sort((left, right) => right.points - left.points);
  const count = Math.min(limit, matches.length);
  const result: NameFound[] = [];
  for (let index = 0; index < count; index++) {
    const entry = matches[index]!;
    result.push({ path: entry.path, letters: entry.letters });
  }
  return result;
}

export function findByName(
  paths: readonly string[],
  wanted: string,
  limit: number,
): readonly NameFound[] {
  return findPreparedByName(preparePaths(paths), wanted, limit);
}
