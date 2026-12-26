import type { Mark } from "@irudd-text/authority";
import { createContext, useContext } from "react";
import { useStore } from "../shared/store.ts";
import type { GlassState } from "../glass/glass.ts";
import type { DeskState, DeskWindow } from "./desk-window.ts";
import type { StageView } from "../sheets/stage.ts";
import type { Arrangement } from "../sheets/arrangement.ts";

const NO_MARKS: readonly Mark[] = [];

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

export function useCanMark(): boolean {
  return useDeskState((state) => state.presence.canSendMarks);
}

export function useDrafts(): readonly Mark[] {
  const drafts = useGlass((state) => state.drafts);
  return useCanMark() ? drafts : NO_MARKS;
}

export function useIsOnNewEmptyFile(): boolean {
  const desk = useDesk();
  const uri = useArrangement(({ activeUri }) => activeUri);
  const isStashOpen = useStage((view) => view.isStashOpen);
  const isNewAndEmpty = (): boolean => uri !== undefined && desk.isNewAndEmpty(uri);
  const hasNoWords = useStore(desk.fileStatus, isNewAndEmpty);
  const hasNoMarks = useGlass(isNewAndEmpty);
  return !isStashOpen && hasNoWords && hasNoMarks;
}

export function useStage<Part>(select: (state: StageView) => Part): Part {
  return useStore(useDesk().stage.view, select);
}
