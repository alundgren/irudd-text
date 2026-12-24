import { Button } from "@ui-sdk/react/button";
import { Textarea } from "@ui-sdk/react/textarea";
import type { KeyboardEvent, ReactNode } from "react";
import { useDesk, useDeskState, useGlass, useStage } from "../app/desk-context.ts";
import { useMessagePlace } from "./message-place.ts";
import { fileNameOf } from "../shared/file-names.ts";
import { Icon } from "../shared/Icon.tsx";
import { shortcutText } from "../shared/shortcut-text.ts";

export function Composer(): ReactNode {
  const desk = useDesk();
  const { glass } = desk;
  const drafts = useGlass((state) => state.drafts);
  const message = useGlass((state) => state.message);
  const isWritingToAgent = useGlass((state) => state.isWritingToAgent);
  const place = useMessagePlace();
  const isSending = useGlass((state) => state.isSending);
  const hasAgent = useDeskState((state) => state.presence.agents.length > 0);
  const isStashOpen = useStage((stage) => stage.isStashOpen);
  const hasSomething = drafts.length > 0 || isWritingToAgent || message.length > 0;
  if (!hasSomething || isStashOpen) {
    return null;
  }
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === "Escape") {
      event.stopPropagation();
      glass.writeToAgent(false);
      const { activeUri } = desk.arrangement.get();
      if (activeUri !== undefined) {
        desk.focusText(activeUri);
      }
    }
  };
  return (
    <form
      className="composer"
      aria-label="Message to the agent"
      data-over-desk
      {...place}
      data-sending={isSending || undefined}
      onSubmit={(event) => {
        event.preventDefault();
        void glass.send();
      }}
    >
      {drafts.length > 0 && (
        <div className="composer-marks">
          {drafts.map((mark) => (
            <button
              key={mark.markId}
              type="button"
              className="mark-chip"
              aria-label={`Go to mark ${mark.number} in ${fileNameOf(mark.uri)}`}
              title={mark.words || fileNameOf(mark.uri)}
              onClick={() => {
                desk.goToPlace(mark.uri, mark.anchor);
                glass.write(mark.markId);
              }}
            >
              {mark.number}
            </button>
          ))}
        </div>
      )}
      <Textarea
        autoResize
        rows={1}
        autoFocus={isWritingToAgent}
        aria-label="Message to the agent"
        placeholder={drafts.length > 0 ? "Say something about all of them" : "Write to the agent"}
        value={message}
        onValueChange={(next) => glass.setMessage(next)}
        onKeyDown={onKeyDown}
      />
      <div className="composer-actions">
        {!hasAgent && (
          <button
            type="button"
            className="composer-hint"
            onClick={() => desk.state.patch({ drawerPage: "agent" })}
          >
            No agent is connected
          </button>
        )}
        <Button type="button" className="quiet" onClick={() => glass.wipeDrafts()}>
          Wipe
        </Button>
        <Button
          type="submit"
          className="key go"
          disabled={isSending}
          title={shortcutText("sendMarks")}
        >
          <Icon name="send" />
          Send
        </Button>
      </div>
    </form>
  );
}
