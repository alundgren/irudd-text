import { useLayoutEffect, useRef, type ReactNode } from "react";
import { useDeskState } from "../app/desk-context.ts";
import { lastNameIn, parentPathOf, pathFromHome } from "../shared/file-names.ts";
import { cutNameToFit, cutPathToFit, keepCutToFit } from "./cut-to-fit.ts";

export function FolderHeading(): ReactNode {
  const rootPath = useDeskState((state) => state.folder?.rootPath ?? "");
  const homePath = useDeskState((state) => state.homePath);
  const name = lastNameIn(rootPath);
  const place = pathFromHome(parentPathOf(rootPath), homePath);
  const nameElement = useRef<HTMLHeadingElement>(null);
  const placeElement = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => keepCutToFit(nameElement.current!, name, cutNameToFit), [name]);
  useLayoutEffect(() => keepCutToFit(placeElement.current!, place, cutPathToFit), [place]);
  return (
    <div className="folder-heading" title={rootPath}>
      <h2 ref={nameElement} aria-label={name} />
      <span className="unseen">{place}</span>
      <p ref={placeElement} aria-hidden="true" />
    </div>
  );
}
