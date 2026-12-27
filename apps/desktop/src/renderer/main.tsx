import "./theme/index.css";
import { createRoot } from "react-dom/client";
import { App } from "./app/App.tsx";
import { runCommand, stepBack } from "./app/commands.ts";
import { DeskContext } from "./app/desk-context.ts";
import { DeskWindow } from "./app/desk-window.ts";
import { runWindowRequest } from "./app/window-requests.ts";
import { menuActionForKeyChord } from "../shell-shortcuts.ts";
import { IS_MAC } from "./shared/shortcut-text.ts";

const EXTENDED_FONTS_DELAY_MS = 200;
const FONTS_FILES_ARE_DRAWN_WITH = ['14px "JetBrains Mono Variable"', '14px "Archivo Variable"'];

function nextFrameDrawn(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => resolve();
      channel.port2.postMessage(undefined);
    });
  });
}

async function start(): Promise<void> {
  const fontsLoaded = Promise.allSettled(
    FONTS_FILES_ARE_DRAWN_WITH.map((font) => document.fonts.load(font)),
  );
  const desk = new DeskWindow(window.iruddDesktop, runWindowRequest);
  window.iruddDesktop.onMenuAction((action) => runCommand(desk, action));
  window.iruddDesktop.onProblem(desk.reportProblem);
  const root = document.querySelector("#app");
  if (!root) {
    return;
  }
  window.addEventListener("keydown", (event) => {
    const action = menuActionForKeyChord(event, IS_MAC ? "mac" : "other");
    if (action) {
      event.preventDefault();
      runCommand(desk, action);
    } else if (event.key === "Escape" && !event.defaultPrevented && stepBack(desk)) {
      event.preventDefault();
    }
  });
  window.addEventListener("pagehide", () => {
    void desk.tree.saveNow();
    void desk.saveArrangementNow();
  });
  window.addEventListener("focus", () => desk.tree.refresh());
  createRoot(root).render(
    <DeskContext value={desk}>
      <App />
    </DeskContext>,
  );
  try {
    await desk.start(fontsLoaded);
  } finally {
    await nextFrameDrawn();
    await window.iruddDesktop.revealWindow();
    setTimeout(() => {
      void import("./theme/fonts-extended.css").catch(() => undefined);
    }, EXTENDED_FONTS_DELAY_MS);
  }
}

void start();
