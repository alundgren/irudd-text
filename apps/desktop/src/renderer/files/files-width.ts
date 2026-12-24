export const STARTING_FILES_WIDTH = 246;
export const NARROWEST_FILES = 150;
export const WIDEST_FILES = 720;

export function withinFilesWidth(width: number): number {
  return Math.round(Math.max(NARROWEST_FILES, Math.min(WIDEST_FILES, width)));
}
