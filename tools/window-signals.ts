import type { ElectronApplication, Page } from "@playwright/test";

const RESIZE_LIMIT_MS = 5_000;

export interface WindowSize {
  readonly width: number;
  readonly height: number;
}

export async function whenStill(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    const isMoving = document.querySelector("[data-desk][data-moving]") !== null;
    const isChangingStyle = document.getAnimations().some((animation) => {
      const isEndless = animation.effect?.getComputedTiming().endTime === Infinity;
      return !isEndless && animation.playState === "running";
    });
    return !isMoving && !isChangingStyle;
  });
}

export async function moveMouse(
  page: Page,
  x: number,
  y: number,
  options?: { readonly steps?: number },
): Promise<void> {
  const arrival = await page.evaluateHandle(
    (wanted) => {
      const arrived = new Promise<void>((resolve) => {
        const look = (event: PointerEvent): void => {
          if (Math.hypot(event.clientX - wanted.x, event.clientY - wanted.y) < 1.5) {
            window.removeEventListener("pointermove", look, true);
            setTimeout(resolve, 0);
          }
        };
        window.addEventListener("pointermove", look, true);
      });
      return { arrived };
    },
    { x, y },
  );
  await page.mouse.move(x, y, options);
  await arrival.evaluate(({ arrived }) => arrived);
}

export async function turnWheel(page: Page, deltaY: number): Promise<void> {
  const arrival = await page.evaluateHandle(() => {
    const arrived = new Promise<void>((resolve) => {
      window.addEventListener("wheel", () => setTimeout(resolve, 0), { capture: true, once: true });
    });
    return { arrived };
  });
  await page.mouse.wheel(0, deltaY);
  await arrival.evaluate(({ arrived }) => arrived);
}

export function waitForNextPaint(page: Page): Promise<void> {
  return page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );
}

export async function resizeWindow(
  app: ElectronApplication,
  page: Page,
  size: WindowSize,
): Promise<void> {
  const window = await app.browserWindow(page);
  const actual = await window.evaluate((shown, { width, height }) => {
    shown.setContentSize(width, height);
    const [contentWidth, contentHeight] = shown.getContentSize();
    const bounds = shown.getBounds();
    return {
      content: { width: contentWidth ?? 0, height: contentHeight ?? 0 },
      bounds: { width: bounds.width, height: bounds.height },
    };
  }, size);
  if (actual.content.width !== size.width || actual.content.height !== size.height) {
    throw new Error(`The window cannot be ${size.width}x${size.height}. 480x360 is the smallest.`);
  }
  const hasSize = ({
    content,
    bounds,
  }: {
    readonly content: WindowSize;
    readonly bounds: WindowSize;
  }): boolean =>
    (innerWidth === content.width && innerHeight === content.height) ||
    (innerWidth === bounds.width && innerHeight === bounds.height);
  await page.waitForFunction(hasSize, actual, { timeout: RESIZE_LIMIT_MS }).catch(() => {
    throw new Error(`The window cannot be ${size.width}x${size.height}. 480x360 is the smallest.`);
  });
  await waitForNextPaint(page);
  await whenStill(page);
}
