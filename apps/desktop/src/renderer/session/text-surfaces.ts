import {
  createSelection,
  normalizeSelection,
  type ChangeSet,
  type DocumentUri,
  type Text,
} from "@irudd-text/core";
import {
  EditorSurface,
  gutterColumnsFor,
  languageForName,
  type FoundText,
  type TextDescription,
  type TextSpan,
} from "@irudd-text/editor-view";
import { fileNameOf } from "../shared/file-names.ts";
import type { TextGrid } from "../glass/mark-geometry.ts";
import type { MountSurfaceOptions, MountedEditorSurface } from "./open-file.ts";

const LINE_HEIGHT_PER_TEXT_SIZE = 1.57;
const SPACE_BELOW_TEXT = 160;
const MAX_LINES_CHECKED = 4_000;
const INITIAL_TEXT_PROBE_CHARS = 16_384;
const TEXT_PROBE_CHUNK_CHARS = 65_536;
const PICTURE_RESOLUTION = 0.5;

export interface AttachedTextSurface {
  readonly host: HTMLElement;
  readonly surface: EditorSurface;
}

export interface InitialScroll {
  readonly top: number;
  readonly left: number;
}

export interface TextSurface {
  readonly isText: boolean;
  readonly textElement: HTMLElement | undefined;
  readonly selectedText: { readonly selection: TextSpan; readonly text: string };
  readonly grid: () => TextGrid;
  focus(): void;
  select(span: TextSpan): void;
  reveal(offset: number): void;
  attach(parent: HTMLElement, initialScroll: InitialScroll): AttachedTextSurface;
  detach(uri?: DocumentUri, expected?: AttachedTextSurface): void;
}

export interface TextSurfacesOptions {
  readonly textSize: number;
  readonly onTextChange: (uri: DocumentUri, change: ChangeSet | undefined) => void;
}

interface SurfaceEntry {
  readonly options: MountSurfaceOptions;
  readonly publicSurface: TextSurface;
  found: FoundText | undefined;
  attached: AttachedTextSurface | undefined;
  pendingFocus: boolean;
  pendingReveal: "nearest" | "center" | undefined;
  pendingRevealOffset: number | undefined;
}

function hasOnlyText(text: Text): boolean {
  const lastCheckedLine = Math.min(text.lines, MAX_LINES_CHECKED);
  const endOffset = lastCheckedLine > 0 ? text.line(lastCheckedLine).to : 0;
  if (endOffset === 0) {
    return true;
  }
  let offset = 0;
  let chunkSize = INITIAL_TEXT_PROBE_CHARS;
  while (offset < endOffset) {
    const next = Math.min(endOffset, offset + chunkSize);
    if (text.slice(offset, next).includes("\0")) {
      return false;
    }
    offset = next;
    chunkSize = TEXT_PROBE_CHUNK_CHARS;
  }
  return true;
}

function describeFile(uri: DocumentUri): TextDescription {
  const label = fileNameOf(uri);
  return { label, language: languageForName(label) };
}

function lineHeightFor(textSize: number): number {
  return Math.round(textSize * LINE_HEIGHT_PER_TEXT_SIZE);
}

export class TextSurfaces {
  private readonly options: TextSurfacesOptions;
  private readonly entries = new Map<DocumentUri, SurfaceEntry>();
  private readonly pictured = new Set<DocumentUri>();
  private readonly batchedAttaches = new Map<SurfaceEntry, InitialScroll>();
  private attachBatchDepth = 0;
  private textSize: number;
  private measuredColumnWidth: number | undefined;

  constructor(options: TextSurfacesOptions) {
    this.options = options;
    this.textSize = options.textSize;
  }

  get columnWidth(): number {
    this.measuredColumnWidth ??= this.measureColumn();
    return this.measuredColumnWidth;
  }

  at(uri: DocumentUri | undefined): TextSurface | undefined {
    return uri === undefined ? undefined : this.entries.get(uri)?.publicSurface;
  }

  setTextSize(textSize: number): void {
    this.textSize = textSize;
    this.measuredColumnWidth = undefined;
    document.documentElement.style.setProperty("--text-size", `${textSize}px`);
    const height = lineHeightFor(textSize);
    for (const { attached } of this.entries.values()) {
      attached?.surface.setLineHeight(height);
    }
  }

  isPictured(uri: DocumentUri): boolean {
    return this.pictured.has(uri);
  }

  setPictured(uri: DocumentUri, isPictured: boolean): void {
    if (this.pictured.has(uri) === isPictured) {
      return;
    }
    if (isPictured) {
      this.pictured.add(uri);
    } else {
      this.pictured.delete(uri);
    }
    this.entries.get(uri)?.attached?.surface.setPictured(this.resolutionFor(uri));
  }

  clearPendingFocus(exceptUri?: DocumentUri): void {
    for (const [uri, entry] of this.entries) {
      if (uri !== exceptUri) {
        entry.pendingFocus = false;
      }
    }
  }

  setFoundText(uri: DocumentUri, found: FoundText | undefined): void {
    const entry = this.entries.get(uri);
    if (!entry) {
      return;
    }
    entry.found = found;
    entry.attached?.surface.setFoundText(found);
  }

  readonly batchAttach = (work: () => void): void => {
    this.attachBatchDepth++;
    try {
      work();
    } finally {
      this.attachBatchDepth--;
      if (this.attachBatchDepth === 0 && this.batchedAttaches.size > 0) {
        const entries = [...this.batchedAttaches];
        this.batchedAttaches.clear();
        for (const [entry, initialScroll] of entries) {
          this.finishAttach(entry, initialScroll);
        }
      }
    }
  };

  readonly mount = (options: MountSurfaceOptions): MountedEditorSurface => {
    const { controller } = options;
    const isText = hasOnlyText(controller.text);
    const entry: SurfaceEntry = {
      options,
      found: undefined,
      attached: undefined,
      pendingFocus: false,
      pendingReveal: undefined,
      pendingRevealOffset: undefined,
      publicSurface: {
        isText,
        get textElement() {
          return entry.attached?.surface.textElement;
        },
        get selectedText() {
          return {
            selection: normalizeSelection(controller.selection),
            text: controller.getSelectedText(),
          };
        },
        grid: () => ({
          text: controller.text,
          lineHeight: lineHeightFor(this.textSize),
          columnWidth: this.columnWidth,
          textLeft: gutterColumnsFor(controller.text.lines) * this.columnWidth,
        }),
        focus: () => {
          this.clearPendingFocus(controller.uri);
          if (entry.attached && !this.batchedAttaches.has(entry)) {
            entry.attached.surface.focus();
          } else {
            entry.pendingFocus = true;
          }
        },
        select: (span) => {
          if (entry.attached && !this.batchedAttaches.has(entry)) {
            entry.attached.surface.select(span);
          } else {
            controller.setSelection(createSelection(span.from, span.to));
            entry.pendingReveal = "nearest";
          }
        },
        reveal: (offset) => {
          if (entry.attached && !this.batchedAttaches.has(entry)) {
            entry.attached.surface.reveal(offset);
          } else {
            entry.pendingRevealOffset = offset;
          }
        },
        attach: (parent, initialScroll) => this.attachEntry(entry, parent, initialScroll),
        detach: (uri, expected) => this.detachEntry(entry, uri, expected),
      },
    };
    this.entries.set(controller.uri, entry);
    return {
      focus: () => entry.publicSurface.focus(),
      receiveCommit: (commit) => {
        if (entry.attached && !this.batchedAttaches.has(entry)) {
          entry.attached.surface.receiveCommit(commit);
        } else {
          controller.receiveAuthorityCommit(commit);
        }
      },
      resync: (content, rev, selection) => {
        if (entry.attached && !this.batchedAttaches.has(entry)) {
          entry.attached.surface.resync(content, rev, selection);
        } else {
          controller.resync(content, rev, selection);
        }
      },
      revealSelection: (align) => {
        if (entry.attached && !this.batchedAttaches.has(entry)) {
          entry.attached.surface.revealSelection(align);
        } else {
          entry.pendingReveal = align ?? "nearest";
        }
      },
      refresh: () => {
        if (!this.batchedAttaches.has(entry)) {
          entry.attached?.surface.refresh();
        }
      },
      reportViewport: () => {
        if (!this.batchedAttaches.has(entry)) {
          entry.attached?.surface.reportViewport();
        }
      },
      moveTo: (uri) => {
        const previousUri = controller.uri;
        this.entries.delete(previousUri);
        if (this.pictured.delete(previousUri)) {
          this.pictured.add(uri);
        }
        controller.moveTo(uri);
        this.entries.set(uri, entry);
        entry.attached?.surface.describeAs(describeFile(uri));
      },
      textChanged: (change) => {
        entry.attached?.surface.textChanged(change);
        this.options.onTextChange(controller.uri, change);
      },
      destroy: () => {
        this.detachEntry(entry);
        this.entries.delete(controller.uri);
        this.pictured.delete(controller.uri);
      },
    };
  };

  private attachEntry(
    entry: SurfaceEntry,
    parent: HTMLElement,
    initialScroll: InitialScroll,
  ): AttachedTextSurface {
    if (entry.attached) {
      if (entry.attached.host.parentElement !== parent) {
        parent.append(entry.attached.host);
      }
      return entry.attached;
    }
    const { controller } = entry.options;
    const host = document.createElement("div");
    host.className = "text-host";
    host.dataset["scrolls"] = "";
    host.dataset["pane"] = "text";
    parent.append(host);
    const surface = new EditorSurface({
      ...entry.options,
      container: host,
      lineHeight: lineHeightFor(this.textSize),
      deferInitialRender: true,
      ...describeFile(controller.uri),
    });
    surface.setSpaceBelow(SPACE_BELOW_TEXT);
    if (entry.found !== undefined) {
      surface.setFoundText(entry.found);
    }
    entry.attached = { host, surface };
    if (this.attachBatchDepth > 0) {
      this.batchedAttaches.set(entry, initialScroll);
    } else {
      this.finishAttach(entry, initialScroll);
    }
    return entry.attached;
  }

  private finishAttach(entry: SurfaceEntry, initialScroll: InitialScroll): void {
    const { attached } = entry;
    if (!attached) {
      return;
    }
    const { surface } = attached;
    const { uri } = entry.options.controller;
    surface.batch(() => {
      if (this.pictured.has(uri)) {
        surface.setPictured(this.resolutionFor(uri));
      }
      if (entry.pendingFocus) {
        entry.pendingFocus = false;
        surface.focus();
      }
      if (entry.pendingRevealOffset !== undefined) {
        const offset = entry.pendingRevealOffset;
        entry.pendingRevealOffset = undefined;
        entry.pendingReveal = undefined;
        surface.reveal(offset);
      } else if (entry.pendingReveal !== undefined) {
        const align = entry.pendingReveal;
        entry.pendingReveal = undefined;
        if (initialScroll.top !== 0 || initialScroll.left !== 0) {
          surface.restoreScroll(initialScroll.top, initialScroll.left);
        }
        surface.revealSelection(align);
      } else {
        surface.restoreScroll(initialScroll.top, initialScroll.left);
      }
    });
  }

  private detachEntry(
    entry: SurfaceEntry,
    forUri?: DocumentUri,
    expected?: AttachedTextSurface,
  ): void {
    this.batchedAttaches.delete(entry);
    const { attached } = entry;
    if (!attached || (expected !== undefined && attached !== expected)) {
      return;
    }
    entry.attached = undefined;
    entry.pendingFocus = false;
    const { controller } = entry.options;
    if (controller.isComposing) {
      controller.endComposition();
    }
    attached.surface.destroy();
    attached.host.remove();
    if (forUri === undefined || forUri === controller.uri) {
      this.pictured.delete(controller.uri);
    }
  }

  private resolutionFor(uri: DocumentUri): number | undefined {
    return this.pictured.has(uri) ? PICTURE_RESOLUTION * devicePixelRatio : undefined;
  }

  private measureColumn(): number {
    const pen = document.createElement("canvas").getContext("2d");
    if (!pen) {
      return this.textSize * 0.6;
    }
    pen.font = `${this.textSize}px "JetBrains Mono Variable", Consolas, monospace`;
    return pen.measureText("0".repeat(100)).width / 100;
  }
}
