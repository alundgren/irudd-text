import type { ChangeSet, DocumentUri, Text } from "@irudd-text/core";
import {
  EditorSurface,
  gutterColumnsFor,
  languageForName,
  type FoundText,
} from "@irudd-text/editor-view";
import { fileNameOf } from "../files/file-names.ts";
import type { TextGrid } from "../glass/mark-geometry.ts";
import { FAR_ZOOM, columnsToFit } from "../strip/strip-layout.ts";
import type { MountSurfaceOptions, MountedEditorSurface } from "./open-file.ts";

const LINE_HEIGHT_PER_TEXT_SIZE = 1.57;
const SPACE_BELOW_TEXT = 160;
const MAX_LINES_MEASURED = 4_000;

export interface TextSurface {
  readonly host: HTMLElement;
  readonly surface: EditorSurface;
  readonly columns: number;
  readonly isText: boolean;
  readonly grid: () => TextGrid;
}

export interface TextSurfacesOptions {
  readonly textSize: number;
  readonly onTextChange: (uri: DocumentUri, change: ChangeSet | undefined) => void;
}

function measureLines(text: Text): { readonly columns: number; readonly isText: boolean } {
  const lengths: number[] = [];
  let isText = true;
  for (let line = 1; line <= Math.min(text.lines, MAX_LINES_MEASURED); line++) {
    const content = text.line(line).text;
    lengths.push(content.length);
    isText &&= !content.includes("\0");
  }
  return { columns: columnsToFit(lengths), isText };
}

function lineHeightFor(textSize: number): number {
  return Math.round(textSize * LINE_HEIGHT_PER_TEXT_SIZE);
}

export class TextSurfaces {
  private readonly options: TextSurfacesOptions;
  private readonly surfaces = new Map<DocumentUri, TextSurface>();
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
    return uri === undefined ? undefined : this.surfaces.get(uri);
  }

  measure(uri: DocumentUri): void {
    const surface = this.at(uri);
    if (surface) {
      this.surfaces.set(uri, { ...surface, ...measureLines(surface.grid().text) });
    }
  }

  setTextSize(textSize: number): void {
    this.textSize = textSize;
    this.measuredColumnWidth = undefined;
    document.documentElement.style.setProperty("--text-size", `${textSize}px`);
    for (const { surface } of this.surfaces.values()) {
      surface.setLineHeight(lineHeightFor(textSize));
    }
  }

  setPictured(uri: DocumentUri, isPictured: boolean): void {
    const resolution = isPictured ? FAR_ZOOM * devicePixelRatio : undefined;
    this.surfaces.get(uri)?.surface.setPictured(resolution);
  }

  setFoundText(uri: DocumentUri, found: FoundText | undefined): void {
    this.surfaces.get(uri)?.surface.setFoundText(found);
  }

  readonly mount = (options: MountSurfaceOptions): MountedEditorSurface => {
    const { controller } = options;
    const { uri, text } = controller;
    const name = fileNameOf(uri);
    const host = document.createElement("div");
    host.className = "text-host";
    const surface = new EditorSurface({
      ...options,
      container: host,
      lineHeight: lineHeightFor(this.textSize),
      language: languageForName(name),
      label: name,
    });
    surface.setSpaceBelow(SPACE_BELOW_TEXT);
    this.surfaces.set(uri, {
      host,
      surface,
      ...measureLines(text),
      grid: () => ({
        text: controller.text,
        lineHeight: lineHeightFor(this.textSize),
        columnWidth: this.columnWidth,
        textLeft: gutterColumnsFor(controller.text.lines) * this.columnWidth,
      }),
    });
    return {
      focus: () => surface.focus(),
      receiveCommit: (commit) => surface.receiveCommit(commit),
      resync: (content, rev, selection) => surface.resync(content, rev, selection),
      revealSelection: (align) => surface.revealSelection(align),
      refresh: () => surface.refresh(),
      reportViewport: () => surface.reportViewport(),
      textChanged: (change) => {
        surface.textChanged(change);
        this.options.onTextChange(uri, change);
      },
      destroy: () => {
        surface.destroy();
        host.remove();
        this.surfaces.delete(uri);
      },
    };
  };

  private measureColumn(): number {
    const pen = document.createElement("canvas").getContext("2d");
    if (!pen) {
      return this.textSize * 0.6;
    }
    pen.font = `${this.textSize}px "JetBrains Mono Variable", Consolas, monospace`;
    return pen.measureText("0".repeat(100)).width / 100;
  }
}
