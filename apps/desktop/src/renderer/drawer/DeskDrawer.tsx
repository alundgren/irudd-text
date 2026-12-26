import "../theme/drawer.css";
import "../theme/reading-font.css";
import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogTitle,
} from "@ui-sdk/react/dialog";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
import type { ReactNode } from "react";
import { useDesk, useDeskState } from "../app/desk-context.ts";
import { useFocusAfterDialog } from "../app/focus-after-dialog.ts";
import type { DrawerPage } from "@irudd-text/authority";
import { Icon } from "../shared/Icon.tsx";
import { AgentPage } from "./AgentPage.tsx";
import { FoldersPage } from "./FoldersPage.tsx";
import { KeysPage } from "./KeysPage.tsx";
import { SettingsPage } from "./SettingsPage.tsx";
import { UnsavedPage } from "./UnsavedPage.tsx";

const PAGES: readonly (readonly [DrawerPage, string, () => ReactNode])[] = [
  ["agent", "Agent", () => <AgentPage />],
  ["unsaved", "Unsaved", () => <UnsavedPage />],
  ["folders", "Folders", () => <FoldersPage />],
  ["settings", "Settings", () => <SettingsPage />],
  ["keys", "Keys", () => <KeysPage />],
];

export function Drawer(): ReactNode {
  const desk = useDesk();
  const page = useDeskState((state) => state.drawerPage);
  const focusAfter = useFocusAfterDialog(page !== undefined);
  return (
    <Dialog
      open={page !== undefined}
      onOpenChange={(isOpen) => {
        if (!isOpen) {
          desk.state.patch({ drawerPage: undefined });
        }
      }}
    >
      <DialogBackdrop className="backdrop" />
      <DialogContent className="drawer" finalFocus={focusAfter}>
        <DialogTitle className="unseen">Drawer</DialogTitle>
        <Tabs
          value={page ?? "agent"}
          onValueChange={(next) => desk.state.patch({ drawerPage: next as DrawerPage })}
        >
          <div className="drawer-top">
            <TabsList aria-label="Drawer" className="choice drawer-tabs">
              {PAGES.map(([value, name]) => (
                <TabsTab key={value} value={value}>
                  {name}
                </TabsTab>
              ))}
            </TabsList>
            <DialogClose className="key icon-key small-key" aria-label="Close the drawer">
              <Icon name="close" />
            </DialogClose>
          </div>
          {PAGES.map(([value, , draw]) => (
            <TabsPanel key={value} value={value} className="drawer-page">
              {page === value && draw()}
            </TabsPanel>
          ))}
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}
