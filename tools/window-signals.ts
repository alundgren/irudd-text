import type { Page } from "@playwright/test";

const SWIPES_ARE_APART_MS = 500;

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
