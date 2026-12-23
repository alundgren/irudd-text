import { Button } from "@ui-sdk/react/button";
import {
  Dialog,
  DialogBackdrop,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@ui-sdk/react/dialog";
import { useState, type ReactNode } from "react";
import { useDesk, useDeskState } from "../app/desk-context.ts";
import type { Naming } from "../app/desk-window.ts";
import { lastNameIn } from "../shared/file-names.ts";

const WORDS = {
  file: { title: "New file", action: "Create" },
  folder: { title: "New folder", action: "Create" },
  rename: { title: "Rename", action: "Rename" },
} as const satisfies Record<Naming["kind"], object>;

function selectNameWithoutEnding(input: HTMLInputElement): void {
  const dot = input.value.lastIndexOf(".");
  input.setSelectionRange(0, dot > 0 ? dot : input.value.length);
}

function NameForm({ naming }: { readonly naming: Naming }): ReactNode {
  const desk = useDesk();
  const { title, action } = WORDS[naming.kind];
  const currentName = lastNameIn(naming.path);
  const [name, setName] = useState(naming.kind === "rename" ? currentName : "");
  const [problem, setProblem] = useState<string>();
  const [isWorking, setIsWorking] = useState(false);

  const giveName = async (): Promise<void> => {
    setIsWorking(true);
    try {
      await desk.giveName(naming, name.trim());
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
      setIsWorking(false);
    }
  };

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (!isWorking && name.trim().length > 0) {
          void giveName();
        }
      }}
    >
      <DialogTitle>{title}</DialogTitle>
      <DialogDescription>
        {naming.kind === "rename" ? currentName : `In ${currentName}`}
      </DialogDescription>
      <input
        className="name-field"
        aria-label="Name"
        aria-invalid={problem !== undefined}
        autoFocus
        spellCheck={false}
        value={name}
        onFocus={(event) => selectNameWithoutEnding(event.target)}
        onChange={(event) => {
          setName(event.target.value);
          setProblem(undefined);
        }}
      />
      {problem !== undefined && (
        <p className="name-problem" role="alert">
          {problem}
        </p>
      )}
      <div className="question-actions">
        <Button className="key" onClick={() => desk.state.patch({ naming: undefined })}>
          Cancel
        </Button>
        <Button className="key go" type="submit" disabled={isWorking || name.trim().length === 0}>
          {action}
        </Button>
      </div>
    </form>
  );
}

export function NameQuestion(): ReactNode {
  const desk = useDesk();
  const naming = useDeskState((state) => state.naming);
  return (
    <Dialog
      open={naming !== undefined}
      onOpenChange={(isOpen) => {
        if (!isOpen) {
          desk.state.patch({ naming: undefined });
        }
      }}
    >
      <DialogBackdrop className="backdrop" />
      <DialogContent className="question">{naming && <NameForm naming={naming} />}</DialogContent>
    </Dialog>
  );
}
