import { Button } from "@ui-sdk/react/button";
import { Switch, SwitchThumb } from "@ui-sdk/react/switch";
import { useEffect, useState, type ReactNode } from "react";
import type { UpdateStatus } from "../../ipc.contract.ts";
import { useDesk, useDeskState } from "../app/desk-context.ts";
import { LARGEST_TEXT, SMALLEST_TEXT } from "../app/desk-window.ts";
import { useUpdates } from "../app/use-updates.ts";
import { Icon } from "../shared/Icon.tsx";
import { IS_MAC } from "../shared/shortcut-text.ts";

function UpdatesActions({
  updates,
  restarting,
  onRestart,
  onCheck,
  onCancel,
}: {
  readonly updates: UpdateStatus;
  readonly restarting: boolean;
  readonly onRestart: () => void;
  readonly onCheck: () => void;
  readonly onCancel: () => void;
}): ReactNode {
  if (updates.phase === "unmanaged") {
    return null;
  }
  const isBusy = updates.phase === "checking" || updates.phase === "building";
  const isRestarting = Boolean(updates.restarting);
  const isActivating = updates.phase === "ready" && (restarting || isRestarting);
  return (
    <div className="setting-actions">
      {!isRestarting &&
        (updates.phase === "ready" ? (
          <Button className="key go" disabled={isActivating} onClick={onRestart}>
            Restart to update
          </Button>
        ) : (
          <Button className="key" disabled={isBusy} onClick={onCheck}>
            {updates.phase === "error" ? "Retry update" : "Check for updates"}
          </Button>
        ))}
      {(isBusy || updates.phase === "ready" || isRestarting) && (
        <Button className="key small-key" disabled={isActivating} onClick={onCancel}>
          Cancel
        </Button>
      )}
    </div>
  );
}

function UpdatesSetting(): ReactNode {
  const { bridge } = useDesk();
  const updates = useUpdates();
  const [restarting, setRestarting] = useState(false);
  const [error, setError] = useState<string>();
  if (!updates) {
    return null;
  }
  const runAction = (work: () => Promise<void>): void => {
    setError(undefined);
    work().catch((cause: unknown) => {
      setError(cause instanceof Error ? cause.message : "Could not complete the update action.");
    });
  };
  return (
    <div className="setting setting-choices">
      <span>
        Updates
        <small role="status">{updates.message}</small>
        {updates.currentCommit && <small>Build {updates.currentCommit.slice(0, 8)}</small>}
      </span>
      <UpdatesActions
        updates={updates}
        restarting={restarting}
        onRestart={() => {
          setRestarting(true);
          runAction(() => bridge.restartToUpdate().finally(() => setRestarting(false)));
        }}
        onCheck={() => runAction(() => bridge.checkForUpdates())}
        onCancel={() => runAction(() => bridge.cancelUpdate())}
      />
      {updates.output && (
        <details className="update-output" open={updates.phase === "error"}>
          <summary className="key small-key">
            {updates.phase === "error" ? "Error details" : "Build output"}
            <Icon name="down" />
          </summary>
          <pre>{updates.output}</pre>
        </details>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}

const DEFAULT_FILES_WORDS = IS_MAC
  ? {
      whatHappens:
        "macOS asks about Markdown and text files in turn. Pick irudd-text for each one you want it to open.",
      failure:
        "Not every file type was changed. Select a file in Finder, press ⌘I, pick irudd-text under Open with and press Change All.",
    }
  : {
      whatHappens:
        "Windows Settings opens. Pick irudd-text for each file type you want it to open.",
      failure: "Windows Settings did not open. Open it from the Start menu and go to Default apps.",
    };

function DefaultFilesSetting(): ReactNode {
  const { bridge } = useDesk();
  const [isChoosing, setIsChoosing] = useState(false);
  const [opensAll, setOpensAll] = useState(false);
  const [hasFailed, setHasFailed] = useState(false);
  const [canChoose, setCanChoose] = useState(false);
  useEffect(() => {
    bridge.canChooseDefaultFiles().then(setCanChoose, () => undefined);
  }, [bridge]);
  const choose = (): void => {
    setHasFailed(false);
    setOpensAll(false);
    setIsChoosing(true);
    bridge
      .chooseDefaultFiles()
      .then(
        (outcome) => setOpensAll(outcome === "nothingLeft"),
        () => setHasFailed(true),
      )
      .finally(() => setIsChoosing(false));
  };
  return canChoose ? (
    <div className="setting setting-choices">
      <span>
        Open files with irudd-text
        <small role="status">
          {opensAll
            ? "irudd-text already opens Markdown and text files."
            : DEFAULT_FILES_WORDS.whatHappens}
        </small>
      </span>
      <div className="setting-actions">
        <Button className="key" disabled={isChoosing} onClick={choose}>
          Choose file types
        </Button>
      </div>
      {hasFailed && <p role="alert">{DEFAULT_FILES_WORDS.failure}</p>}
    </div>
  ) : null;
}

export function SettingsPage(): ReactNode {
  const desk = useDesk();
  const { textSize, calmMotion } = useDeskState((state) => state.settings);
  const changeSize = (step: number): void => {
    desk.changeSettings({ textSize: textSize + step });
  };
  return (
    <div className="settings">
      <div className="setting" role="group" aria-label="Text size">
        <span>Text size</span>
        <span className="stepper">
          <button
            type="button"
            className="key icon-key"
            aria-label="Smaller text"
            disabled={textSize <= SMALLEST_TEXT}
            onClick={() => changeSize(-1)}
          >
            <Icon name="less" />
          </button>
          <output aria-live="polite">{textSize}</output>
          <button
            type="button"
            className="key icon-key"
            aria-label="Larger text"
            disabled={textSize >= LARGEST_TEXT}
            onClick={() => changeSize(1)}
          >
            <Icon name="plus" />
          </button>
        </span>
      </div>
      <label className="setting">
        <span>
          Less movement
          <small>Pages stop where you let go of them.</small>
        </span>
        <Switch
          className="switch"
          checked={calmMotion}
          onCheckedChange={(isOn) => desk.changeSettings({ calmMotion: isOn })}
        >
          <SwitchThumb />
        </Switch>
      </label>
      <DefaultFilesSetting />
      <UpdatesSetting />
    </div>
  );
}
