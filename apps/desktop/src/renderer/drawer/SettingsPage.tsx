import { Switch, SwitchThumb } from "@ui-sdk/react/switch";
import type { ReactNode } from "react";
import { useDesk, useDeskState } from "../app/desk-context.ts";
import { Icon } from "../shared/Icon.tsx";

const SMALLEST_TEXT = 10;
const LARGEST_TEXT = 24;

export function SettingsPage(): ReactNode {
  const desk = useDesk();
  const { textSize, calmMotion } = useDeskState((state) => state.settings);
  const changeSize = (step: number): void => {
    const next = Math.max(SMALLEST_TEXT, Math.min(LARGEST_TEXT, textSize + step));
    desk.changeSettings({ textSize: next });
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
