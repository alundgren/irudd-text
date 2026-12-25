export const SHOW_ANYWAY_AFTER_MS = 3_000;

const SEE_THROUGH = 0;
const SOLID = 1;
const ONE_PIXEL_RECT = { x: 0, y: 0, width: 1, height: 1 } as const;

export interface HiddenWindow {
  readonly webContents: {
    capturePage(rect?: {
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
    }): Promise<unknown>;
  };
  isDestroyed(): boolean;
  setOpacity(opacity: number): void;
  setIgnoreMouseEvents(isIgnored: boolean): void;
  maximize(): void;
  show(): void;
}

export function openFilledOnceDrawn(win: HiddenWindow): () => void {
  let isSeen = false;
  win.setOpacity(SEE_THROUGH);
  win.setIgnoreMouseEvents(true);
  win.maximize();
  win.show();
  const reveal = (): void => {
    clearTimeout(timer);
    if (isSeen || win.isDestroyed()) {
      return;
    }
    isSeen = true;
    win.setOpacity(SOLID);
    win.setIgnoreMouseEvents(false);
  };
  const timer = setTimeout(reveal, SHOW_ANYWAY_AFTER_MS);
  return () => {
    if (!isSeen && !win.isDestroyed()) {
      void win.webContents.capturePage(ONE_PIXEL_RECT).then(reveal, reveal);
    }
  };
}
