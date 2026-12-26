import "../theme/reading-font.css";
import { Button } from "@ui-sdk/react/button";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@ui-sdk/react/menu";
import { Textarea } from "@ui-sdk/react/textarea";
import type { KeyboardEvent, ReactNode } from "react";
import {
  useCanMark,
  useDesk,
  useDeskState,
  useDrafts,
  useGlass,
  useStage,
} from "../app/desk-context.ts";
import { nameOfAgent, receiverOf, receiversHere } from "./agent-status.ts";
import { useMessagePlace } from "./message-place.ts";
import { fileNameOf } from "../shared/file-names.ts";
import { Icon } from "../shared/Icon.tsx";
import { shortcutText } from "../shared/shortcut-text.ts";
import { turnedOffWhen } from "../shared/turned-off.ts";

function Receiver(): ReactNode {
  const { glass } = useDesk();
  const agents = useDeskState((state) => state.presence.agents);
  const chosenAgentId = useGlass((state) => state.chosenAgentId);
  const receivers = receiversHere(agents);
  const receiver = receiverOf(agents, chosenAgentId);
  if (receivers.length === 0) {
    return null;
  }
  if (receiver && receivers.length === 1) {
    const name = nameOfAgent(receiver);
    return (
      <span className="composer-receiver" title={name}>
        To {name}
      </span>
    );
  }
  const choices = receiver ? receivers.filter((agent) => agent !== receiver) : receivers;
  const label = receiver ? `To ${nameOfAgent(receiver)}` : "Choose who gets this";
  return (
    <Menu onAction={(agentId) => glass.chooseAgent(agentId)}>
      <MenuTrigger className="key small-key composer-receiver" title={label}>
        <span>{label}</span>
        <Icon name="down" />
      </MenuTrigger>
      <MenuContent className="menu">
        {choices.map((agent) => (
          <MenuItem key={agent.agentId} value={agent.agentId}>
            {nameOfAgent(agent)}
          </MenuItem>
        ))}
      </MenuContent>
    </Menu>
  );
}

export function Composer(): ReactNode {
  const desk = useDesk();
  const { glass } = desk;
  const drafts = useDrafts();
  const message = useGlass((state) => state.message);
  const isWritingToAgent = useGlass((state) => state.isWritingToAgent);
  const place = useMessagePlace();
  const isSending = useGlass((state) => state.isSending);
  const canMark = useCanMark();
  const agents = useDeskState((state) => state.presence.agents);
  const chosenAgentId = useGlass((state) => state.chosenAgentId);
  const receiver = receiverOf(agents, chosenAgentId);
  const isStashOpen = useStage((stage) => stage.isStashOpen);
  const canSend = receiver && (drafts.length > 0 || message.trim().length > 0);
  const hasSomething = drafts.length > 0 || isWritingToAgent || message.length > 0;
  if (!canMark || !hasSomething || isStashOpen) {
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
        className="well"
        rows={1}
        autoFocus={isWritingToAgent}
        aria-label="Message to the agent"
        placeholder={drafts.length > 0 ? "Say something about all of them" : "Write to the agent"}
        value={message}
        onValueChange={(next) => glass.setMessage(next)}
        onKeyDown={onKeyDown}
      />
      <div className="composer-actions">
        <Receiver />
        <div className="composer-keys">
          <Button type="button" className="key small-key" onClick={() => glass.wipeDrafts()}>
            Wipe
          </Button>
          <Button
            type="submit"
            className="key go"
            {...turnedOffWhen(isSending || !canSend)}
            title={shortcutText("sendMarks")}
          >
            <Icon name="send" />
            Send
          </Button>
        </div>
      </div>
    </form>
  );
}
