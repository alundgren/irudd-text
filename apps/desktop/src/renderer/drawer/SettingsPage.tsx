import { Switch, SwitchThumb } from "@ui-sdk/react/switch";
import type { ReactNode } from "react";
import { useDesk, useDeskState } from "../app/desk-context.ts";
import { LARGEST_TEXT, SMALLEST_TEXT } from "../app/desk-window.ts";
import { Icon } from "../shared/Icon.tsx";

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
    </div>
  );
}
