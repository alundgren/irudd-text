export const SHOW_ANYWAY_AFTER_MS = 3_000;

const SEE_THROUGH = 0;
const SOLID = 1;

export interface HiddenWindow {
  isDestroyed(): boolean;
  setOpacity(opacity: number): void;
  maximize(): void;
  show(): void;
}

export function openFilledOnceDrawn(win: HiddenWindow): () => void {
  win.setOpacity(SEE_THROUGH);
  win.maximize();
  win.show();
  const reveal = (): void => {
    clearTimeout(timer);
    if (!win.isDestroyed()) {
      win.setOpacity(SOLID);
    }
  };
  const timer = setTimeout(reveal, SHOW_ANYWAY_AFTER_MS);
  return reveal;
}
