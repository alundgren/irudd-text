import type { NamedWidth, SheetWidth } from "@irudd-text/authority";
import {
  Menu,
  MenuContent,
  MenuItemIcon,
  MenuRadioGroup,
  MenuRadioItem,
  MenuTrigger,
} from "@ui-sdk/react/menu";
import type { ReactNode } from "react";
import { useDesk } from "../app/desk-context.ts";
import { fileNameOf } from "../files/file-names.ts";
import { Icon } from "../shared/Icon.tsx";
import type { Sheet } from "./strip-model.ts";

type WidthChoice = NamedWidth | "normal";

export const WIDTH_NAMES: Readonly<Record<WidthChoice, string>> = {
  third: "A third",
  half: "Half",
  twoThirds: "Two thirds",
  window: "Window",
  fit: "Fit text",
  normal: "Normal",
};

const CHOICES = Object.keys(WIDTH_NAMES) as readonly WidthChoice[];

function choiceFor(width: SheetWidth | undefined): WidthChoice | undefined {
  return typeof width === "number" ? undefined : (width ?? "normal");
}

function WidthPicture({ choice }: { readonly choice: WidthChoice | undefined }): ReactNode {
  return choice === undefined ? (
    <Icon name="setByHand" />
  ) : (
    <span className="width-picture" data-width={choice} />
  );
}

export function WidthMenu({ sheet }: { readonly sheet: Sheet }): ReactNode {
  const desk = useDesk();
  const { uri, width } = sheet;
  const choice = choiceFor(width);
  const name = choice === undefined ? "Set by hand" : WIDTH_NAMES[choice];
  return (
    <Menu>
      <MenuTrigger
        className="key width-key"
        data-quiet={choice === "normal" || undefined}
        aria-label={`Width of ${fileNameOf(uri)}: ${name}`}
        title={`Width: ${name}`}
      >
        <WidthPicture choice={choice} />
      </MenuTrigger>
      <MenuContent className="menu width-menu">
        <MenuRadioGroup
          value={choice ?? ""}
          onValueChange={(next) => desk.chooseWidth(uri, next as WidthChoice)}
        >
          {CHOICES.map((value) => (
            <MenuRadioItem key={value} value={value} closeOnSelect>
              <MenuItemIcon>
                <WidthPicture choice={value} />
              </MenuItemIcon>
              {WIDTH_NAMES[value]}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuContent>
    </Menu>
  );
}
