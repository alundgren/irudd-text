const CUT = "…";
const ROUNDING_SLACK_PX = 0.5;
const SEPARATOR = /[/\\]/;
const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export type Fits = (text: string) => boolean;
export type CutText = (text: string, fits: Fits) => string;

export function cutNameToFit(name: string, fits: Fits): string {
  if (fits(name)) {
    return name;
  }
  const graphemes = [...GRAPHEMES.segment(name)].map(({ segment }) => segment);
  for (let kept = graphemes.length - 1; kept > 2; kept--) {
    const start = graphemes.slice(0, Math.ceil(kept / 2)).join("");
    const cut = start + CUT + graphemes.slice(-Math.floor(kept / 2)).join("");
    if (fits(cut)) {
      return cut;
    }
  }
  return graphemes[0] + CUT + graphemes.at(-1);
}

export function cutPathToFit(path: string, fits: Fits): string {
  const separator = SEPARATOR.exec(path)?.[0];
  if (separator === undefined || fits(path)) {
    return cutNameToFit(path, fits);
  }
  const names = path.split(separator);
  const last = names.pop()!;
  for (let kept = names.length - 1; kept > 0; kept--) {
    const cut = [...names.slice(0, kept), CUT, last].join(separator);
    if (fits(cut)) {
      return cut;
    }
  }
  const leading = (names.length > 1 ? CUT : names[0]) + separator;
  return leading + cutNameToFit(last, (cut) => fits(leading + cut));
}

export function keepCutToFit(element: HTMLElement, text: string, cut: CutText): () => void {
  const pen = document.createElement("canvas").getContext("2d")!;
  const refit = (): void => {
    const { font, width } = getComputedStyle(element);
    const room = Number.parseFloat(width) + ROUNDING_SLACK_PX;
    pen.font = font;
    element.textContent = cut(text, (candidate) => pen.measureText(candidate).width <= room);
  };
  refit();
  const resizeObserver = new ResizeObserver(refit);
  resizeObserver.observe(element);
  document.fonts.addEventListener("loadingdone", refit);
  return () => {
    resizeObserver.disconnect();
    document.fonts.removeEventListener("loadingdone", refit);
  };
}
