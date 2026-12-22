import type { Place, Scene } from "@irudd-text/authority";
import type { ChangeSet, DocumentUri } from "@irudd-text/core";
import { followText } from "./mark-geometry.ts";

export function sceneTouches(scene: Scene, uri: DocumentUri): boolean {
  return scene.sheets.some((sheet) => sheet.place.uri === uri);
}

export function sceneFollowing(scene: Scene, uri: DocumentUri, change: ChangeSet): Scene {
  if (!sceneTouches(scene, uri)) {
    return scene;
  }
  const follow = (place: Place): Place =>
    place.uri === uri ? { ...place, anchor: followText(place.anchor, change) } : place;
  return {
    ...scene,
    sheets: scene.sheets.map((sheet) => ({ ...sheet, place: follow(sheet.place) })),
    pointers: scene.pointers.map((pointer) => ({
      ...pointer,
      from: follow(pointer.from),
      to: follow(pointer.to),
    })),
  };
}
