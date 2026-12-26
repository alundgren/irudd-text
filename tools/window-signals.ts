import type { ElectronApplication, Page } from "@playwright/test";

const SWIPES_ARE_APART_MS = 500;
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

export async function swipe(page: Page, deltaY: number): Promise<void> {
  await page.waitForTimeout(SWIPES_ARE_APART_MS);
  await turnWheel(page, deltaY);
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
  await window.evaluate((shown, { width, height }) => shown.setContentSize(width, height), size);
  const hasSize = ({ width, height }: WindowSize): boolean =>
    innerWidth === width && innerHeight === height;
  await page.waitForFunction(hasSize, size, { timeout: RESIZE_LIMIT_MS }).catch(() => {
    throw new Error(`The window cannot be ${size.width}x${size.height}. 480x360 is the smallest.`);
  });
  await waitForNextPaint(page);
  await whenStill(page);
}
