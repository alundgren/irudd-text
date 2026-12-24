import type { Text } from "@irudd-text/core";
import type { DocumentUri } from "@irudd-text/core";
import { createContext, useContext, useSyncExternalStore } from "react";
import { useStore } from "../shared/store.ts";
import type { GlassState } from "../glass/glass.ts";
import type { DeskState, DeskWindow } from "./desk-window.ts";
import type { StageView } from "../sheets/stage.ts";
import type { Arrangement } from "../sheets/arrangement.ts";

export const DeskContext = createContext<DeskWindow | undefined>(undefined);

export function useDesk(): DeskWindow {
  const desk = useContext(DeskContext);
  if (!desk) {
    throw new Error("This part of the window needs a desk around it.");
  }
  return desk;
}

export function useDeskState<Part>(select: (state: DeskState) => Part): Part {
  return useStore(useDesk().state, select);
}

export function useArrangement<Part>(select: (state: Arrangement) => Part): Part {
  return useStore(useDesk().arrangement, select);
}

export function useGlass<Part>(select: (state: GlassState) => Part): Part {
  return useStore(useDesk().glass.state, select);
}

export function useStage<Part>(select: (state: StageView) => Part): Part {
  return useStore(useDesk().stage.view, select);
}

export function useText(uri: DocumentUri): Text | undefined {
  const { lastTextChange, surfaces } = useDesk();
  return useSyncExternalStore(lastTextChange.subscribe, () => surfaces.at(uri)?.grid().text);
}
