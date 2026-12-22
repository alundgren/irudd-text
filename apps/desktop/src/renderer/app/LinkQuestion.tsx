import { Button } from "@ui-sdk/react/button";
import {
  Dialog,
  DialogBackdrop,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@ui-sdk/react/dialog";
import type { ReactNode } from "react";
import { useDesk, useDeskState } from "./desk-context.ts";

export function LinkQuestion(): ReactNode {
  const desk = useDesk();
  const link = useDeskState((state) => state.linkToConfirm);
  const close = (): void => desk.state.patch({ linkToConfirm: undefined });
  return (
    <Dialog
      open={link !== undefined}
      onOpenChange={(isOpen) => {
        if (!isOpen) {
          close();
        }
      }}
    >
      <DialogBackdrop className="backdrop" />
      <DialogContent className="question">
        <DialogTitle>Open this in your browser?</DialogTitle>
        <DialogDescription className="address">{link}</DialogDescription>
        <div className="question-actions">
          <Button className="key" onClick={close}>
            Cancel
          </Button>
          <Button
            className="key go"
            autoFocus
            onClick={() => {
              close();
              if (link !== undefined) {
                void desk.attempt(() => desk.bridge.openLink({ url: link }));
              }
            }}
          >
            Open
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
