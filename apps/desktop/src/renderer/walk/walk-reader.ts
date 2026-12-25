const MOST_PROBLEMS = 12;
const NOT_RELATIVE = /^[a-z][a-z\d+.-]*:|^[\\/]|\\/i;

export type Read = WalkReader;

export class WalkReader {
  readonly problems: string[];
  private readonly at: string;
  private readonly value: Readonly<Record<string, unknown>>;

  constructor(value: unknown, path = "", problems: string[] = []) {
    this.at = path;
    this.problems = problems;
    const isObject = typeof value === "object" && value !== null && !Array.isArray(value);
    this.value = isObject ? (value as Readonly<Record<string, unknown>>) : {};
    if (!isObject) {
      this.fail("has to be an object");
    }
  }

  fail(problem: string): void {
    if (this.problems.length < MOST_PROBLEMS) {
      this.problems.push(this.at === "" ? problem : `${this.at}: ${problem}`);
    }
  }

  allowOnly(names: readonly string[]): void {
    for (const name of Object.keys(this.value)) {
      if (!names.includes(name) && this.value[name] !== undefined) {
        this.fail(`"${name}" means nothing here`);
      }
    }
  }

  has(name: string): boolean {
    return this.value[name] !== undefined;
  }

  inside(name: string, value: unknown): WalkReader {
    return new WalkReader(value, this.pathTo(name), this.problems);
  }

  part(name: string): WalkReader {
    return this.inside(name, this.value[name]);
  }

  text(name: string): string {
    return this.maybeText(name) ?? this.missing(name, "");
  }

  maybeText(name: string): string | undefined {
    return this.maybe(name, "string", "text");
  }

  number(name: string): number {
    return this.maybeNumber(name) ?? this.missing(name, 0);
  }

  maybeNumber(name: string): number | undefined {
    return this.maybe(name, "number", "a number");
  }

  maybeLine(name: string): number | undefined {
    const line = this.maybeNumber(name);
    if (line !== undefined && !(Number.isSafeInteger(line) && line >= 1)) {
      this.fail(`${name} has to be a whole number, from 1`);
      return undefined;
    }
    return line;
  }

  line(name: string): number {
    return this.maybeLine(name) ?? this.missing(name, 1);
  }

  size(name: string): number {
    const size = this.number(name);
    if (this.has(name) && !(size > 0)) {
      this.fail(`${name} has to be more than 0`);
    }
    return size;
  }

  maybePath(name: string): string | undefined {
    const file = this.maybeText(name);
    if (file !== undefined && (file === "" || NOT_RELATIVE.test(file))) {
      this.fail(
        `${name} has to be a path with / from the folder of the walk or its root, such as src/a.ts`,
      );
      return undefined;
    }
    return file;
  }

  path(name: string): string {
    return this.maybePath(name) ?? this.missing(name, "");
  }

  flag(name: string): boolean {
    return this.maybe(name, "boolean", "true or false") ?? false;
  }

  oneOf<Choice extends string>(
    name: string,
    choices: readonly Choice[],
    otherwise: Choice,
  ): Choice {
    const wanted = this.maybeText(name);
    const choice = choices.find((known) => known === wanted);
    if (wanted !== undefined && choice === undefined) {
      this.fail(`${name} has to be one of ${choices.join(", ")}`);
    }
    return choice ?? otherwise;
  }

  record(name: string): Readonly<Record<string, unknown>> {
    return this.has(name) ? this.part(name).value : {};
  }

  list<Item>(name: string, readItem: (read: WalkReader) => Item): Item[] {
    const items = this.value[name];
    if (items === undefined) {
      return [];
    }
    if (!Array.isArray(items)) {
      this.fail(`${name} has to be a list`);
      return [];
    }
    return items.map((item: unknown, index) => readItem(this.inside(`${name}[${index}]`, item)));
  }

  private maybe<Kind extends "string" | "number" | "boolean">(
    name: string,
    kind: Kind,
    words: string,
  ): (Kind extends "string" ? string : Kind extends "number" ? number : boolean) | undefined {
    const value = this.value[name];
    if (value !== undefined && typeof value !== kind) {
      this.fail(`${name} has to be ${words}`);
      return undefined;
    }
    return value as never;
  }

  private missing<Value>(name: string, instead: Value): Value {
    if (!this.has(name)) {
      this.fail(`${name} is missing`);
    }
    return instead;
  }

  private pathTo(name: string): string {
    return this.at === "" ? name : `${this.at}.${name}`;
  }
}
