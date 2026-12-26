import type { UnsavedWork } from "@irudd-text/authority";
import type { DocumentUri } from "@irudd-text/core";
import { Button } from "@ui-sdk/react/button";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useDesk, useDeskState } from "../app/desk-context.ts";
import { fileNameOf, folderPathOf } from "../shared/file-names.ts";
import { useStore } from "../shared/store.ts";

export function UnsavedPage(): ReactNode {
  const desk = useDesk();
  const statuses = useStore(desk.fileStatus, (known) => known);
  const isProtected = useDeskState((state) => state.recovery.isProtected);
  const [work, setWork] = useState<readonly UnsavedWork[]>();
  const [askingAbout, setAskingAbout] = useState<DocumentUri>();
  const load = useCallback(() => {
    desk.bridge.listUnsavedWork({}).then(setWork, () => undefined);
  }, [desk]);
  useEffect(load, [load, statuses]);

  const warning = !isProtected && (
    <p>Unsaved work is not being protected right now. Save your open files to keep changes.</p>
  );

  if (work?.length === 0) {
    return (
      <>
        {warning}
        <p>Everything is saved.</p>
      </>
    );
  }
  return (
    <>
      {warning}
      <ul className="rows">
        {work?.map(({ uri, unsavedSinceMs, isOpen }) => (
          <li key={uri}>
            <b>{fileNameOf(uri)}</b>
            <span>
              {folderPathOf(uri, undefined)}, {new Date(unsavedSinceMs).toLocaleString()}
            </span>
            <div className="row-actions">
              <Button
                className="key small-key"
                onClick={() => {
                  desk.state.patch({ drawerPage: undefined });
                  void desk.openUri(uri);
                }}
              >
                Show
              </Button>
              <Button
                className="key small-key"
                onClick={() => {
                  if (askingAbout !== uri) {
                    setAskingAbout(uri);
                    return;
                  }
                  setAskingAbout(undefined);
                  void (
                    isOpen
                      ? desk.throwAway(uri)
                      : desk.attempt(() => desk.bridge.discardUnsavedWork({ uri }))
                  ).then(load);
                }}
              >
                {askingAbout === uri ? "Yes, throw it away" : "Throw away"}
              </Button>
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}
