import type { DocumentUri } from "@irudd-text/core";
import { Button } from "@ui-sdk/react/button";
import type { ReactNode } from "react";
import { leaveCloseUp, showCloseUp } from "../app/close-up.ts";
import { useDesk, useStage } from "../app/desk-context.ts";
import { Icon } from "../shared/Icon.tsx";
import { shortcutText } from "../shared/shortcut-text.ts";
import { CLOSEST_ZOOM } from "./lens.ts";

function ZoomControls({ zoom }: { readonly zoom: number }): ReactNode {
  const { stage } = useDesk();
  const percent = `${Math.round(zoom * 100)} %`;
  return (
    <div className="close-up-zoom" role="group" aria-label="Zoom">
      <Button
        className="key icon-key small-key"
        aria-label="Zoom out"
        title={`Zoom out  ${shortcutText("zoomOut")}`}
        disabled={zoom === 1}
        onClick={() => stage.stepCloseUp(-1)}
      >
        <Icon name="less" />
      </Button>
      <Button
        className="key small-key"
        aria-label={`${percent}, back to 100 %`}
        title={`Back to 100 %  ${shortcutText("backToFiles")}`}
        disabled={zoom === 1}
        onClick={() => stage.zoomCloseUpTo(1)}
      >
        {percent}
      </Button>
      <Button
        className="key icon-key small-key"
        aria-label="Zoom in"
        title={`Zoom in  ${shortcutText("zoomIn")}`}
        disabled={zoom === CLOSEST_ZOOM}
        onClick={() => stage.stepCloseUp(1)}
      >
        <Icon name="plus" />
      </Button>
    </div>
  );
}

export function CloseUpControls({ uri }: { readonly uri: DocumentUri }): ReactNode {
  const desk = useDesk();
  const zoom = useStage(({ closeUp }) => (closeUp?.uri === uri ? closeUp.zoom : undefined));
  const isShown = zoom !== undefined;
  return (
    <>
      {isShown && <ZoomControls zoom={zoom} />}
      <Button
        className="key icon-key"
        aria-label="Close-up"
        aria-pressed={isShown}
        title={`${isShown ? "Back to the files" : "Close-up"}  ${shortcutText("closeUp")}`}
        onClick={() =>
          isShown ? leaveCloseUp(desk) : void desk.attempt(async () => showCloseUp(desk, uri))
        }
      >
        <Icon name="closeUp" />
      </Button>
    </>
  );
}
