import type { Scene } from "@irudd-text/authority";
import { Button } from "@ui-sdk/react/button";
import { useState, type ReactNode } from "react";
import { Icon } from "../shared/Icon.tsx";
import { MOST_SHOWN } from "../sheets/arrangement.ts";
import { useDesk, useDeskState } from "./desk-context.ts";
import { useUpdates } from "./use-updates.ts";

function Notice({
  children,
  isProblem = false,
  isScene = false,
  onHide,
}: {
  readonly children: ReactNode;
  readonly isProblem?: boolean;
  readonly isScene?: boolean;
  readonly onHide?: (() => void) | undefined;
}): ReactNode {
  return (
    <div
      className="notice"
      role={isProblem ? "alert" : "status"}
      data-problem={isProblem || undefined}
      data-scene={isScene || undefined}
    >
      {children}
      {onHide && (
        <button type="button" className="plain-icon" aria-label="Hide" onClick={onHide}>
          <Icon name="close" />
        </button>
      )}
    </div>
  );
}

function SceneNotice({ scene }: { readonly scene: Scene }): ReactNode {
  const desk = useDesk();
  const others = new Set(scene.sheets.map(({ place }) => place.uri)).size - MOST_SHOWN;
  const isShown = useDeskState((state) => state.shownScene?.sceneId === scene.sceneId);
  if (isShown) {
    return (
      <Notice isScene>
        <p>
          <b>{scene.title}</b> from {scene.agentName}
          {others > 0 && `. ${others} more in the stash`}
        </p>
        <Button className="key go" onClick={() => desk.backToOwnFiles()}>
          Back to yours
        </Button>
        <Button className="key" onClick={() => desk.keepScene()}>
          Keep these files
        </Button>
      </Notice>
    );
  }
  return (
    <Notice onHide={() => desk.removeScene(scene)}>
      <p>
        {scene.agentName} showed you <b>{scene.title}</b>
      </p>
      <Button className="key go" onClick={() => desk.lookAtScene(scene)}>
        Look
      </Button>
    </Notice>
  );
}

function UpdateNotice(): ReactNode {
  const { bridge } = useDesk();
  const updates = useUpdates();
  const [restarting, setRestarting] = useState(false);
  const [error, setError] = useState<string>();
  if (updates?.phase !== "ready") {
    return null;
  }
  return (
    <Notice isProblem={error !== undefined}>
      <p>{error ?? updates.message}</p>
      <Button
        className="key go"
        disabled={restarting}
        onClick={() => {
          setRestarting(true);
          setError(undefined);
          bridge
            .restartToUpdate()
            .catch((cause: unknown) => {
              setError(cause instanceof Error ? cause.message : "Could not restart. Try again.");
            })
            .finally(() => setRestarting(false));
        }}
      >
        Restart to update
      </Button>
    </Notice>
  );
}

export function Notices(): ReactNode {
  const desk = useDesk();
  const scenes = useDeskState((state) => state.scenes);
  const problem = useDeskState((state) => state.problem);
  const authorityLost = useDeskState((state) => state.authorityLost);
  return (
    <div className="notices" data-over-desk>
      {authorityLost && (
        <Notice isProblem>
          <p>The part that keeps your files stopped. Your changes are safe. Restart the app.</p>
        </Notice>
      )}
      {problem !== undefined && !authorityLost && (
        <Notice isProblem onHide={() => desk.state.patch({ problem: undefined })}>
          <p>{problem}</p>
        </Notice>
      )}
      <UpdateNotice />
      {scenes.map((scene) => (
        <SceneNotice key={scene.sceneId} scene={scene} />
      ))}
    </div>
  );
}
