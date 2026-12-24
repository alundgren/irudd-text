import type { StashGesture } from "@irudd-text/authority";
import { Radio, RadioGroup, RadioIndicator } from "@ui-sdk/react/radio";
import { Switch, SwitchThumb } from "@ui-sdk/react/switch";
import type { ReactNode } from "react";
import { useDesk, useDeskState } from "../app/desk-context.ts";
import { LARGEST_TEXT, SMALLEST_TEXT } from "../app/desk-window.ts";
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
    </div>
  );
}
