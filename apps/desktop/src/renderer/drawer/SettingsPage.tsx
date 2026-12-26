import type { StashGesture } from "@irudd-text/authority";
import { Button } from "@ui-sdk/react/button";
import { Radio, RadioGroup, RadioIndicator } from "@ui-sdk/react/radio";
import { Switch, SwitchThumb } from "@ui-sdk/react/switch";
import { useState, type ReactNode } from "react";
import { useDesk, useDeskState } from "../app/desk-context.ts";
import { LARGEST_TEXT, SMALLEST_TEXT } from "../app/desk-window.ts";
import { useUpdates } from "../app/use-updates.ts";
import { Icon } from "../shared/Icon.tsx";
import { IS_MAC } from "../shared/shortcut-text.ts";

const STASH_GESTURES: readonly (readonly [StashGesture, string, string])[] = [
  [
    "swipe_top_edge",
    "Swipe up on the top edge",
    "Two fingers up on a touchpad, or turn the wheel up.",
  ],
  [
    "swipe_anywhere",
    `${IS_MAC ? "Option" : "Alt"} and swipe up anywhere`,
    "The same, with the pointer anywhere on the file.",
  ],
  ["double_click", "Double-click the top edge", "One spot, no pulling."],
  ["drag_only", "Only by dragging", "Nothing happens by accident."],
];

function StashGestureSetting(): ReactNode {
  const desk = useDesk();
  const chosen = useDeskState((state) => state.settings.stashGesture);
  return (
    <div className="setting setting-choices">
      <span id="stash-gesture">
        Put a file away in the stash
        <small>
          Dragging its top edge up always works. This is the quick way, so try them and keep the one
          that feels right.
        </small>
      </span>
      <RadioGroup
        className="radio-group"
        aria-labelledby="stash-gesture"
        value={chosen}
        onValueChange={(next) => desk.changeSettings({ stashGesture: next as StashGesture })}
      >
        {STASH_GESTURES.map(([value, name, how]) => (
          <label key={value} className="radio-choice">
            <Radio className="radio" value={value} aria-label={name}>
              <RadioIndicator />
            </Radio>
            <span>
              {name}
              <small>{how}</small>
            </span>
          </label>
        ))}
      </RadioGroup>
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
      <StashGestureSetting />
      <UpdatesSetting />
    </div>
  );
}
