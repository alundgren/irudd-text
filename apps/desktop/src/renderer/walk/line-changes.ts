export interface ChangedLine {
  readonly key: string;
  readonly text: string;
  readonly kind: "same" | "gone" | "new";
}

const MOST_COMPARISONS = 4_000_000;

function longestCommon(before: readonly string[], after: readonly string[]): readonly number[][] {
  const lengths = Array.from({ length: before.length + 1 }, () =>
    Array.from({ length: after.length + 1 }, () => 0),
  );
  for (let one = before.length - 1; one >= 0; one--) {
    for (let two = after.length - 1; two >= 0; two--) {
      lengths[one]![two] =
        before[one] === after[two]
          ? lengths[one + 1]![two + 1]! + 1
          : Math.max(lengths[one + 1]![two]!, lengths[one]![two + 1]!);
    }
  }
  return lengths;
}

function sameAtStart(before: readonly string[], after: readonly string[]): number {
  const most = Math.min(before.length, after.length);
  let same = 0;
  while (same < most && before[same] === after[same]) {
    same++;
  }
  return same;
}

export function changedLines(beforeText: string, afterText: string): readonly ChangedLine[] {
  const [before, after] = [beforeText.split("\n"), afterText.split("\n")];
  const same = sameAtStart(before, after);
  const lines = before
    .slice(0, same)
    .map((text, index): ChangedLine => ({ key: `same ${index}`, text, kind: "same" }));
  let [one, two] = [same, same];
  if ((before.length - same) * (after.length - same) > MOST_COMPARISONS) {
    return [
      ...lines,
      ...before.slice(same).map((text, index) => ({
        key: `gone ${same + index}`,
        text,
        kind: "gone" as const,
      })),
      ...after.slice(same).map((text, index) => ({
        key: `new ${same + index}`,
        text,
        kind: "new" as const,
      })),
    ];
  }
  const lengths = longestCommon(before.slice(same), after.slice(same));
  const commonFrom = (first: number, second: number): number =>
    lengths[first - same]![second - same]!;
  while (one < before.length || two < after.length) {
    if (one < before.length && two < after.length && before[one] === after[two]) {
      lines.push({ key: `same ${one}`, text: before[one]!, kind: "same" });
      one++;
      two++;
    } else if (
      two >= after.length ||
      (one < before.length && commonFrom(one + 1, two) >= commonFrom(one, two + 1))
    ) {
      lines.push({ key: `gone ${one}`, text: before[one]!, kind: "gone" });
      one++;
    } else {
      lines.push({ key: `new ${two}`, text: after[two]!, kind: "new" });
      two++;
    }
  }
  return lines;
}
