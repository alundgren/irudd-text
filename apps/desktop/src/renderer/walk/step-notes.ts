const ROOM_FOR_ROUNDING = 2;
const ROOM_OUTSIDE_DRAWING = 14;
const SMALLEST_READABLE_SCALE = 0.62;
const LEAST_TO_SCROLL = 100;
const LOOKS_WITH_TEXT = '[data-look="card"], [data-look="pill"], [data-look="words"]';
const SOLID_LOOKS = '[data-look="card"], [data-look="pill"]';

interface Edges {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

function reachesOutside(inner: Edges, outer: Edges, room: number): boolean {
  return (
    inner.left < outer.left - room ||
    inner.top < outer.top - room ||
    inner.right > outer.right + room ||
    inner.bottom > outer.bottom + room
  );
}

function covers(one: Edges, other: Edges): boolean {
  return (
    Math.min(one.right, other.right) - Math.max(one.left, other.left) > ROOM_FOR_ROUNDING &&
    Math.min(one.bottom, other.bottom) - Math.max(one.top, other.top) > ROOM_FOR_ROUNDING
  );
}

function nameOf(box: HTMLElement): string {
  return `"${box.dataset["name"] ?? ""}"`;
}

function hasWords(element: HTMLElement): boolean {
  return element.innerText.trim() !== "";
}

function notesOnDrawing(page: HTMLElement): readonly string[] {
  const edges = page.getBoundingClientRect();
  const scale = edges.width / page.offsetWidth;
  const boxes = [...page.querySelectorAll<HTMLElement>(".walk-box")];
  const solid = boxes.filter((box) => box.matches(SOLID_LOOKS));
  const withText = boxes.filter((box) => box.matches(LOOKS_WITH_TEXT));
  const labels = [...page.querySelectorAll<HTMLElement>(".walk-link-text i")];
  const edgesOf = (element: Element): Edges => element.getBoundingClientRect();
  return [
    ...(scale < SMALLEST_READABLE_SCALE && [...withText, ...labels].some(hasWords)
      ? [
          `A drawing is shown at ${Math.round(scale * 100)}% of its size, so its text is small. Make it smaller, or give the step the whole window with alone.`,
        ]
      : []),
    ...withText
      .filter((box) =>
        [...box.querySelectorAll("b, small")].some((text) =>
          reachesOutside(edgesOf(text), edgesOf(box), ROOM_FOR_ROUNDING),
        ),
      )
      .map((box) => `The text of ${nameOf(box)} does not fit in its box.`),
    ...boxes
      .filter((box) => reachesOutside(edgesOf(box), edges, ROOM_OUTSIDE_DRAWING * scale))
      .map((box) => `${nameOf(box)} reaches outside its drawing, where it is cut off.`),
    ...solid.flatMap((box, index) =>
      solid
        .slice(index + 1)
        .filter((other) => covers(edgesOf(box), edgesOf(other)))
        .map((other) => `${nameOf(box)} and ${nameOf(other)} cover each other.`),
    ),
    ...labels.flatMap((label) =>
      solid
        .filter((box) => covers(edgesOf(label), edgesOf(box)))
        .map((box) => `The link text "${label.textContent}" lies over ${nameOf(box)}.`),
    ),
  ];
}

export function notesOnPage(page: HTMLElement): readonly string[] {
  const tooTall = page.scrollHeight - page.clientHeight;
  const drawings = [...page.querySelectorAll<HTMLElement>(".walk-drawing-page")];
  return [
    ...drawings.flatMap(notesOnDrawing),
    ...(tooTall > LEAST_TO_SCROLL
      ? [
          `The step is ${tooTall} pixels taller than the window, so the user has to scroll and the picture shows only its top.`,
        ]
      : []),
  ];
}
