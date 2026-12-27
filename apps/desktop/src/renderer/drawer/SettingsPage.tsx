import { Button } from "@ui-sdk/react/button";
import { Switch, SwitchThumb } from "@ui-sdk/react/switch";
import { useState, type ReactNode } from "react";
import { useDesk, useDeskState } from "../app/desk-context.ts";
import { LARGEST_TEXT, SMALLEST_TEXT } from "../app/desk-window.ts";
import { useUpdates } from "../app/use-updates.ts";
import { Icon } from "../shared/Icon.tsx";

function UpdatesSetting(): ReactNode {
  const { bridge } = useDesk();
  const updates = useUpdates();
  const [restarting, setRestarting] = useState(false);
  const [error, setError] = useState<string>();
  if (!updates) {
    return null;
  }
  const isBusy = updates.phase === "checking" || updates.phase === "building";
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
      {updates.phase !== "unmanaged" && (
        <div className="update-actions">
          {updates.phase === "ready" ? (
            <Button
              className="key go"
              disabled={restarting}
              onClick={() => {
                setRestarting(true);
                runAction(() => bridge.restartToUpdate().finally(() => setRestarting(false)));
              }}
            >
              Restart to update
            </Button>
          ) : (
            <Button
              className="key"
              disabled={isBusy || restarting}
              onClick={() => runAction(() => bridge.checkForUpdates())}
            >
              {updates.phase === "error" ? "Retry update" : "Check for updates"}
            </Button>
          )}
          {(isBusy || updates.phase === "ready") && (
            <Button
              className="key small-key"
              disabled={restarting}
              onClick={() => runAction(() => bridge.cancelUpdate())}
            >
              Cancel
            </Button>
          )}
        </div>
      )}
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
      <UpdatesSetting />
    </div>
  );
}
