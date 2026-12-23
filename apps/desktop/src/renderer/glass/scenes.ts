import type { Place, Scene } from "@irudd-text/authority";
import { uriAfterMove, type ChangeSet, type DocumentUri, type FileMove } from "@irudd-text/core";
import { followText } from "./mark-geometry.ts";

export function sceneTouches(scene: Scene, uri: DocumentUri): boolean {
  return scene.sheets.some((sheet) => sheet.place.uri === uri);
}

export function sceneFollowing(scene: Scene, uri: DocumentUri, change: ChangeSet): Scene {
  return sceneTouches(scene, uri)
    ? withPlaces(scene, (place) =>
        place.uri === uri ? { ...place, anchor: followText(place.anchor, change) } : place,
      )
    : scene;
}

export function sceneAfterMove(scene: Scene, move: FileMove): Scene {
  return withPlaces(scene, (place) => ({ ...place, uri: uriAfterMove(place.uri, move) }));
}

function withPlaces(scene: Scene, follow: (place: Place) => Place): Scene {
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
