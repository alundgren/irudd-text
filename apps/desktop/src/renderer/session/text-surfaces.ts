import type { ChangeSet, DocumentUri, Text } from "@irudd-text/core";
import {
  EditorSurface,
  gutterColumnsFor,
  languageForName,
  type FoundText,
  type TextDescription,
} from "@irudd-text/editor-view";
import { fileNameOf } from "../shared/file-names.ts";
import type { TextGrid } from "../glass/mark-geometry.ts";
import type { MountSurfaceOptions, MountedEditorSurface } from "./open-file.ts";

const LINE_HEIGHT_PER_TEXT_SIZE = 1.57;
const SPACE_BELOW_TEXT = 160;
const MAX_LINES_CHECKED = 4_000;
const PICTURE_RESOLUTION = 0.5;

export interface TextSurface {
  readonly host: HTMLElement;
  readonly surface: EditorSurface;
  readonly isText: boolean;
  readonly grid: () => TextGrid;
}

export interface TextSurfacesOptions {
  readonly textSize: number;
  readonly onTextChange: (uri: DocumentUri, change: ChangeSet | undefined) => void;
}

function hasOnlyText(text: Text): boolean {
  for (let line = 1; line <= Math.min(text.lines, MAX_LINES_CHECKED); line++) {
    if (text.line(line).text.includes("\0")) {
      return false;
    }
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
  private readonly surfaces = new Map<DocumentUri, TextSurface>();
  private readonly pictured = new Set<DocumentUri>();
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

  setTextSize(textSize: number): void {
    this.textSize = textSize;
    this.measuredColumnWidth = undefined;
    document.documentElement.style.setProperty("--text-size", `${textSize}px`);
    for (const { surface } of this.surfaces.values()) {
      surface.setLineHeight(lineHeightFor(textSize));
    }
  }

  setPictured(uri: DocumentUri, isPictured: boolean): void {
    if (isPictured) {
      this.pictured.add(uri);
    } else {
      this.pictured.delete(uri);
    }
    this.surfaces.get(uri)?.surface.setPictured(this.resolutionFor(uri));
  }

  setFoundText(uri: DocumentUri, found: FoundText | undefined): void {
    this.surfaces.get(uri)?.surface.setFoundText(found);
  }

  readonly mount = (options: MountSurfaceOptions): MountedEditorSurface => {
    const { controller } = options;
    const { text } = controller;
    const host = document.createElement("div");
    host.className = "text-host";
    const surface = new EditorSurface({
      ...options,
      container: host,
      lineHeight: lineHeightFor(this.textSize),
      ...describeFile(controller.uri),
    });
    surface.setSpaceBelow(SPACE_BELOW_TEXT);
    const mounted: TextSurface = {
      host,
      surface,
      isText: hasOnlyText(text),
      grid: () => ({
        text: controller.text,
        lineHeight: lineHeightFor(this.textSize),
        columnWidth: this.columnWidth,
        textLeft: gutterColumnsFor(controller.text.lines) * this.columnWidth,
      }),
    };
    this.surfaces.set(controller.uri, mounted);
    surface.setPictured(this.resolutionFor(controller.uri));
    return {
      focus: () => surface.focus(),
      receiveCommit: (commit) => surface.receiveCommit(commit),
      resync: (content, rev, selection) => surface.resync(content, rev, selection),
      revealSelection: (align) => surface.revealSelection(align),
      refresh: () => surface.refresh(),
      reportViewport: () => surface.reportViewport(),
      moveTo: (uri) => {
        this.surfaces.delete(controller.uri);
        controller.moveTo(uri);
        this.surfaces.set(uri, mounted);
        surface.describeAs(describeFile(uri));
      },
      textChanged: (change) => {
        surface.textChanged(change);
        this.options.onTextChange(controller.uri, change);
      },
      destroy: () => {
        surface.destroy();
        host.remove();
        this.surfaces.delete(controller.uri);
      },
    };
  };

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
