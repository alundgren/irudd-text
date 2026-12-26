import type { Page } from "@playwright/test";
import { whenStill } from "./window-signals.ts";

export interface Finding {
  readonly isFailure: boolean;
  readonly kind: string;
  readonly where: string;
  readonly detail: string;
}

interface Rect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

interface ScanLimits {
  readonly smallestText: number;
  readonly smallestTarget: number;
  readonly nearlySolid: number;
  readonly mainButton: string;
  readonly mainButtonPlace: string;
  readonly mayCover: string;
  readonly parkedOutside: string;
}

const LIMITS: ScanLimits = {
  smallestText: 12,
  smallestTarget: 24,
  nearlySolid: 0.9,
  mainButton: ".key.go:not(.agent-button)",
  mainButtonPlace: ".composer, .reply, .notice, .question, .sheet-question, .drawer",
  mayCover: "[role=menu], .notice, [role=separator], .composer, .reply, .note, .stash-bar",
  parkedOutside: ".window-bar:not([data-shown]), .stash-edge:not([data-shown])",
};

function scanPage(limits: ScanLimits): Finding[] {
  const CONTROLS =
    "button, a[href], input:not([type=hidden]), select, textarea, summary, [role=separator][tabindex], [role=treeitem]";
  const findings = new Map<string, Finding>();
  const add = (isFailure: boolean, kind: string, where: string, detail: string): void => {
    findings.set(`${kind}|${where}|${detail}`, { isFailure, kind, where, detail });
  };

  const styles = new Map<Element, CSSStyleDeclaration>();
  const styleOf = (element: Element): CSSStyleDeclaration => {
    const known = styles.get(element) ?? getComputedStyle(element);
    styles.set(element, known);
    return known;
  };
  const parentsOf = (element: Element): Element[] => {
    const parents: Element[] = [];
    for (let parent = element.parentElement; parent; parent = parent.parentElement) {
      parents.push(parent);
    }
    return parents;
  };
  const wordsOf = (element: Element): string =>
    ((element as HTMLElement).innerText ?? "").trim().replace(/\s+/g, " ");
  const describe = (element: Element): string => {
    const names = [element, ...parentsOf(element)].slice(0, 3).map((each) => {
      const classes = [...each.classList].slice(0, 2).map((name) => `.${name}`);
      return `${each.tagName.toLowerCase()}${classes.join("")}`;
    });
    const words = (element.getAttribute("aria-label") ?? wordsOf(element)).slice(0, 50);
    const { left, top, width, height } = element.getBoundingClientRect();
    const place = [left, top, width, height].map(Math.round);
    return `${names.toReversed().join(" > ")} "${words}" at ${place.slice(0, 2).join(",")}, ${place.slice(2).join("x")}`;
  };

  const isShown = (element: Element): boolean => {
    const { width, height } = element.getBoundingClientRect();
    return (
      width > 0 &&
      height > 0 &&
      element.checkVisibility({ opacityProperty: true, visibilityProperty: true })
    );
  };
  const isForScreenReadersOnly = (element: Element): boolean =>
    [element, ...parentsOf(element)].some((each) => styleOf(each).clipPath === "inset(50%)");
  const modals = [...document.querySelectorAll("dialog:modal, [aria-modal='true']")].filter(
    isShown,
  );
  const isBehindSomething = (element: Element): boolean =>
    element.closest("[inert], [aria-hidden='true']") !== null ||
    (modals.length > 0 &&
      !modals.some((modal) => modal.contains(element)) &&
      element.closest(":popover-open") === null);
  const isLeftOut = (element: Element): boolean =>
    element.closest(limits.parkedOutside) !== null ||
    !isShown(element) ||
    isBehindSomething(element) ||
    isForScreenReadersOnly(element);

  const locks = (overflow: string): boolean => overflow === "hidden" || overflow === "clip";
  const partInView = (element: Element, whole: DOMRect): Rect | undefined => {
    let { left, top, right, bottom } = whole;
    for (const parent of [element, ...parentsOf(element)]) {
      const { overflowX, overflowY, position } = styleOf(parent);
      const room = parent.getBoundingClientRect();
      if (overflowX !== "visible") {
        left = Math.max(left, room.left);
        right = Math.min(right, room.right);
      }
      if (overflowY !== "visible") {
        top = Math.max(top, room.top);
        bottom = Math.min(bottom, room.bottom);
      }
      if (position === "fixed") {
        break;
      }
    }
    left = Math.max(left, 0);
    top = Math.max(top, 0);
    right = Math.min(right, innerWidth);
    bottom = Math.min(bottom, innerHeight);
    return right - left > 1 && bottom - top > 1 ? { left, top, right, bottom } : undefined;
  };
  const pointsIn = ({ left, top, right, bottom }: Rect): readonly (readonly [number, number])[] => {
    const [x, y] = [(left + right) / 2, (top + bottom) / 2];
    return [
      [x, y],
      [left + 3, y],
      [right - 3, y],
      [x, top + 3],
      [x, bottom - 3],
    ];
  };
  const belongTogether = (one: Element, other: Element): boolean =>
    one.contains(other) || other.contains(one);

  const elements = [...document.body.querySelectorAll("*")].filter(
    (element) => element.closest("svg") === null && !isLeftOut(element),
  );

  const reachesOutside = (element: Element, axis: "x" | "y"): number => {
    const room = element.getBoundingClientRect();
    const parts = [...element.childNodes].flatMap((child) => {
      if (child instanceof Element) {
        return isLeftOut(child) ? [] : [child.getBoundingClientRect()];
      }
      const words = document.createRange();
      words.selectNodeContents(child);
      return child.textContent?.trim() ? [words.getBoundingClientRect()] : [];
    });
    const past = parts.map((inner) =>
      axis === "x" ? inner.right - room.right : inner.bottom - room.bottom,
    );
    return Math.round(Math.max(0, ...past));
  };
  const cutOff = elements.flatMap((element) => {
    const { overflowX, overflowY, textOverflow } = styleOf(element);
    const hiddenWidth = element.scrollWidth - element.clientWidth;
    if (locks(overflowX) && hiddenWidth > 1 && textOverflow === "ellipsis") {
      add(false, "shortened-words", describe(element), `${hiddenWidth}px behind an ellipsis`);
      return [];
    }
    const pastRight = locks(overflowX) ? reachesOutside(element, "x") : 0;
    const pastBottom = locks(overflowY) ? reachesOutside(element, "y") : 0;
    return pastRight > 1 || pastBottom > 1
      ? [{ element, detail: `${pastRight}px cut on the right, ${pastBottom}px at the bottom` }]
      : [];
  });
  cutOff
    .filter(
      ({ element }) =>
        !cutOff.some((other) => other.element !== element && element.contains(other.element)),
    )
    .forEach(({ element, detail }) => add(true, "cut-off-content", describe(element), detail));

  const { scrollWidth, clientWidth } = document.documentElement;
  if (scrollWidth > clientWidth + 1) {
    add(true, "page-too-wide", "the page", `${scrollWidth - clientWidth}px wider than the window`);
  }

  const mainButtons = Map.groupBy(
    elements.filter((element) => element.matches(limits.mainButton)),
    (button) => button.closest(limits.mainButtonPlace),
  );
  [...mainButtons.values()]
    .filter((buttons) => buttons.length > 1)
    .forEach((buttons) =>
      add(true, "several-main-buttons", buttons.map(describe).join("; "), "only one can be gold"),
    );

  const canScrollIntoView = (control: Element): boolean => {
    const whole = control.getBoundingClientRect();
    return parentsOf(control).some((parent) => {
      const { overflowX, overflowY } = styleOf(parent);
      const room = parent.getBoundingClientRect();
      const scrollsAcross =
        ["auto", "scroll"].includes(overflowX) && parent.scrollWidth > parent.clientWidth;
      const scrollsDown =
        ["auto", "scroll"].includes(overflowY) && parent.scrollHeight > parent.clientHeight;
      const isOutsideAcross = whole.right <= room.left + 1 || whole.left >= room.right - 1;
      const isOutsideDown = whole.bottom <= room.top + 1 || whole.top >= room.bottom - 1;
      return (scrollsAcross && isOutsideAcross) || (scrollsDown && isOutsideDown);
    });
  };
  const isInScroller = (control: Element): boolean =>
    parentsOf(control).some((parent) => {
      const { overflowX, overflowY } = styleOf(parent);
      return [overflowX, overflowY].some((overflow) => ["auto", "scroll"].includes(overflow));
    });
  const checkControl = (control: Element): void => {
    if (styleOf(control).pointerEvents === "none") {
      return;
    }
    const { width, height } = control.getBoundingClientRect();
    if (width < limits.smallestTarget || height < limits.smallestTarget) {
      add(false, "small-control", describe(control), `${Math.round(width)}x${Math.round(height)}`);
    }
    if (styleOf(control).getPropertyValue("app-region") === "drag") {
      add(true, "control-moves-window", describe(control), "app-region: drag takes the click");
    }
    const inView = partInView(control, control.getBoundingClientRect());
    if (!inView) {
      if (!canScrollIntoView(control)) {
        add(true, "unreachable-control", describe(control), "scrolling cannot bring it into view");
      }
      return;
    }
    const isWhole =
      inView.right - inView.left > width - 2 && inView.bottom - inView.top > height - 2;
    if (!isWhole && !isInScroller(control)) {
      add(true, "cut-off-control", describe(control), "only a part of it is in view");
    }
    const labels = [...((control as HTMLInputElement).labels ?? [])];
    const cover = pointsIn(inView)
      .map(([x, y]) => document.elementFromPoint(x, y))
      .find(
        (onTop) =>
          onTop &&
          !onTop.closest(limits.mayCover) &&
          ![control, ...labels].some((each) => belongTogether(each, onTop)),
      );
    if (cover) {
      add(true, "covered-control", describe(control), `under ${describe(cover)}`);
    }
  };
  elements.filter((element) => element.matches(CONTROLS)).forEach(checkControl);

  const lines: { readonly owner: Element; readonly rect: Rect }[] = [];
  const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const readLines = (text: Node): void => {
    const owner = text.parentElement;
    if (!owner || !text.textContent?.trim() || isLeftOut(owner)) {
      return;
    }
    const size = Number.parseFloat(styleOf(owner).fontSize);
    if (size < limits.smallestText) {
      add(false, "small-words", describe(owner), `${size}px`);
    }
    const range = document.createRange();
    range.selectNodeContents(text);
    for (const line of range.getClientRects()) {
      const rect = partInView(owner, line);
      if (rect) {
        lines.push({ owner, rect });
      }
    }
  };
  for (let text = texts.nextNode(); text; text = texts.nextNode()) {
    readLines(text);
  }
  const hidesWhatIsBelow = (element: Element): boolean => {
    const { backgroundColor, backgroundImage } = styleOf(element);
    const alpha = /(?:^rgba.*,|\/) ([\d.]+)\)$/.exec(backgroundColor)?.[1] ?? "1";
    const isSolid = Number(alpha) > limits.nearlySolid;
    return backgroundImage.includes("gradient") || isSolid;
  };
  lines.forEach((one, index) => {
    for (const other of lines.slice(index + 1)) {
      const left = Math.max(one.rect.left, other.rect.left);
      const top = Math.max(one.rect.top, other.rect.top);
      const right = Math.min(one.rect.right, other.rect.right);
      const bottom = Math.min(one.rect.bottom, other.rect.bottom);
      const lower = Math.min(one.rect.bottom - one.rect.top, other.rect.bottom - other.rect.top);
      const isTouching = right - left > 2 && bottom - top > lower * 0.4;
      if (!isTouching || belongTogether(one.owner, other.owner)) {
        continue;
      }
      const stack = document.elementsFromPoint((left + right) / 2, (top + bottom) / 2);
      const [upper, below] = [stack.indexOf(one.owner), stack.indexOf(other.owner)].toSorted(
        (a, b) => a - b,
      ) as [number, number];
      if (upper >= 0 && !stack.slice(upper, below).some(hidesWhatIsBelow)) {
        add(true, "overlapping-words", describe(one.owner), `touches ${describe(other.owner)}`);
      }
    }
  });

  return [...findings.values()];
}

export function watchPageErrors(page: Page): readonly string[] {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") {
      errors.push(message.text());
    }
  });
  page.on("pageerror", (error) => errors.push(error.message));
  return errors;
}

export async function checkPage(page: Page, errors: readonly string[]): Promise<Finding[]> {
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  await whenStill(page);
  const found = await page.evaluate(scanPage, LIMITS);
  const failures = errors.map((detail): Finding => ({
    isFailure: true,
    kind: "console-error",
    where: "the page",
    detail,
  }));
  return [...failures, ...found].toSorted(
    (one, other) => Number(other.isFailure) - Number(one.isFailure),
  );
}

export function describeFindings(findings: readonly Finding[]): string {
  const lines = findings.map(
    ({ isFailure, kind, where, detail }) =>
      `${isFailure ? "FAIL" : "note"} ${kind}: ${where} (${detail})\n`,
  );
  const failureCount = findings.filter((finding) => finding.isFailure).length;
  const verdict = failureCount === 0 ? "No mistakes found.\n" : `${failureCount} to fix.\n`;
  return `${lines.join("")}${verdict}`;
}
