import { uriAfterMove, type DocumentUri, type FileMove } from "@irudd-text/core";
import type { TextSpan } from "@irudd-text/editor-view";
import type { TextSurfaces } from "../session/text-surfaces.ts";
import { Store } from "../shared/store.ts";
import { findInText, indexAfter } from "./find-in-text.ts";

export interface FindState {
  readonly uri: DocumentUri | undefined;
  readonly wanted: string;
  readonly spans: readonly TextSpan[];
  readonly currentIndex: number;
}

const CLOSED: FindState = { uri: undefined, wanted: "", spans: [], currentIndex: 0 };

export class FindInSheet {
  readonly state = new Store<FindState>(CLOSED);
  private readonly surfaces: TextSurfaces;

  constructor(surfaces: TextSurfaces) {
    this.surfaces = surfaces;
  }

  open(uri: DocumentUri): void {
    const { uri: before, wanted } = this.state.get();
    if (before !== undefined && before !== uri) {
      this.surfaces.setFoundText(before, undefined);
    }
    const { selection, text } = this.surfaces.at(uri)?.surface.selectedText ?? {
      selection: undefined,
      text: "",
    };
    const isOneLine = text.length > 0 && !text.includes("\n");
    this.state.patch({ uri });
    this.look(isOneLine ? text : wanted, selection?.from ?? 0);
  }

  close(): void {
    const { uri, spans, currentIndex, wanted } = this.state.get();
    this.state.set({ ...CLOSED, wanted });
    if (uri === undefined) {
      return;
    }
    this.surfaces.setFoundText(uri, undefined);
    const surface = this.surfaces.at(uri)?.surface;
    const current = spans[currentIndex];
    if (current) {
      surface?.select(current);
    }
    surface?.focus();
  }

  sheetClosed(uri: DocumentUri): void {
    const { uri: searched, wanted } = this.state.get();
    if (searched === uri) {
      this.state.set({ ...CLOSED, wanted });
    }
  }

  entryMoved(move: FileMove): void {
    const { uri } = this.state.get();
    this.state.patch({ uri: uri && uriAfterMove(uri, move) });
  }

  look(wanted: string, startAt?: number): void {
    const { uri, spans, currentIndex } = this.state.get();
    const text = this.surfaces.at(uri)?.grid().text;
    if (!text) {
      return;
    }
    const found = findInText(text, wanted);
    const from = startAt ?? spans[currentIndex]?.from ?? 0;
    this.show({ wanted, spans: found, currentIndex: indexAfter(found, from) }, true);
  }

  step(by: 1 | -1): void {
    const { wanted, spans, currentIndex } = this.state.get();
    if (spans.length > 0) {
      const next = (currentIndex + by + spans.length) % spans.length;
      this.show({ wanted, spans, currentIndex: next }, true);
    }
  }

  textChanged(uri: DocumentUri): void {
    const { uri: searched, wanted, spans, currentIndex } = this.state.get();
    const text = this.surfaces.at(uri)?.grid().text;
    if (searched !== uri || !text) {
      return;
    }
    const found = findInText(text, wanted);
    const from = spans[currentIndex]?.from ?? 0;
    this.show({ wanted, spans: found, currentIndex: indexAfter(found, from) }, false);
  }

  private show(found: Omit<FindState, "uri">, reveals: boolean): void {
    this.state.patch(found);
    const { uri } = this.state.get();
    if (uri === undefined) {
      return;
    }
    this.surfaces.setFoundText(uri, found);
    const current = found.spans[found.currentIndex];
    if (current && reveals) {
      this.surfaces.at(uri)?.surface.reveal(current.from);
    }
  }
}
