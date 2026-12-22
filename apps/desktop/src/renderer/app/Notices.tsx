import type { Scene } from "@irudd-text/authority";
import { Button } from "@ui-sdk/react/button";
import type { ReactNode } from "react";
import { fileNameOf } from "../files/file-names.ts";
import { Icon } from "../shared/Icon.tsx";
import { useDesk, useDeskState } from "./desk-context.ts";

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
  const isShown = useDeskState((state) => state.shownScene?.sceneId === scene.sceneId);
  if (isShown) {
    return (
      <Notice isScene>
        <p>
          <b>{scene.title}</b> from {scene.agentName}
        </p>
        <Button className="key go" onClick={() => desk.backToOwnStrip()}>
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
        {scene.agentName} wants to show you <b>{scene.title}</b>
      </p>
      <Button className="key go" onClick={() => desk.lookAtScene(scene)}>
        Look
      </Button>
    </Notice>
  );
}

export function Notices(): ReactNode {
  const desk = useDesk();
  const file = useDeskState((state) => state.offeredFile);
  const folder = useDeskState((state) => state.offeredFolder);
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
      {scenes.map((scene) => (
        <SceneNotice key={scene.sceneId} scene={scene} />
      ))}
      {folder && (
        <Notice onHide={() => desk.state.patch({ offeredFolder: undefined })}>
          <p title={folder.rootPath}>
            An agent opened the folder <b>{folder.rootPath.split(/[\\/]/).at(-1)}</b>
          </p>
          <Button className="key go" onClick={() => void desk.openFolder(folder)}>
            Go there
          </Button>
        </Notice>
      )}
      {file && (
        <Notice onHide={() => desk.state.patch({ offeredFile: undefined })}>
          <p>
            {file.agentName} opened <b>{fileNameOf(file.uri)}</b>
          </p>
          <Button
            className="key go"
            onClick={() => {
              desk.state.patch({ offeredFile: undefined });
              void desk.openUri(file.uri, { line: file.line });
            }}
          >
            Show
          </Button>
        </Notice>
      )}
    </div>
  );
}
