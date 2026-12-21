# UI Shell

Wireframe-level specification of how the desktop shell works. Visual look and
feel (exact colors, icons, typography, spacing, focus indicator styling) and the
full contents of the right-side Drawer are intentionally deferred and will be
designed later.

## Design stance

- **Single dark-ish appearance:** Opinionated dark palette with no light/dark
  switching and no user theme customization.
- **Mouse-first discoverability (strong preference):** Standard OS-wide
  shortcuts (copy, paste, select all, undo, save, `Cmd/Ctrl+F`) are always
  supported, while app-specific actions should be reachable by click or through
  the Drawer rather than shortcut-only unless there is a concrete reason.
- **Plain user language:** Keep implementation terms out of user-facing copy
  (for example, "untitled file" and "unsaved changes", not "untitled buffer" or
  "dirty buffer").
- **No bottom status bar:** Keep the bottom edge clear for the editor's
  horizontal scrollbar (lines never wrap).
- **No security-theater chrome:** The trust boundary is the user and their local
  agents. Do not add Workspace Trust prompts, anti-spoofing bezels or
  `"Isolated"` headers on previews, or external-link confirmation dialogs.

## Window layout

The window has three zones under a single permanent top bar:

### Top bar

- **Platform window controls:** Shares the top bar with native window buttons
  (macOS traffic lights top-left; Windows minimize/maximize/close top-right). Do
  not assume the far-right corner is free on Windows — right-side controls sit
  left of the window buttons.
- **Left:** A single toggle button to fold or unfold the left sidebar.
- **Center (tab strip):** Open single and paired tabs, plus an overflow menu
  (`+N`) on the tab strip when tabs exceed available width. Off-screen tabs
  (including untitled files, files outside the open folder, and tabs opened
  while the sidebar is folded) live in this overflow menu, never in the Drawer.
- **Right:**
  - **View-mode switcher:** Shown only when the active file or folder supports
    more than one view (plain code files show nothing here). Two to three modes
    (such as `Text | Split | Preview`) render inline; four or more modes (such
    as future custom file or folder views) or narrow window widths collapse the
    same slot into a single dropdown.
  - **`Drawer` button:** Opens and closes the right-side Drawer. Never carries
    notification counts or inbox badges.

### Left sidebar (folder and search)

Foldable away to maximize editing width (especially with two files side by
side).

- **Top:** `Search folder…` input.
- **Middle:** Folder tree with a collapse-all icon in the upper-right area.
- **Bottom:** Repository and branch footer (`repo · branch`).
- **Context-menu-only file actions:** `New file`, `New folder`, `Rename`,
  `Delete`, `Copy full path`, and `Copy relative path` live in right-click menus
  rather than permanent sidebar buttons. Right-clicking empty tree space or the
  bottom footer (plus `This folder` in the Drawer) covers empty or scrolled
  folders.
- **No `Open to the side` in the Explorer:** Clicking a file in the Explorer
  always opens a normal full-width tab and never clobbers or splits a parked
  paired tab.

### Right Drawer

A filterable slide-over panel that replaces a multipurpose top search/command
bar. Organized into four conceptual areas whose exact items will be designed
later:

1. Direct workspace/view controls (for example, nearly full screen)
2. `This file` (actions scoped to the active file, such as `Find in file`)
3. `This folder` (actions scoped to the open folder)
4. `App` (app-wide actions and settings)

Non-goals for the Drawer: it does **not** list open files and does **not** act
as a notification inbox.

## Tabs and side-by-side viewing

- **No extra buttons on tabs:** A tab shows only the filename, an optional
  single quiet status dot, and `×` to close. Never place `Preview`, `Unpair`, or
  join controls on or between tabs, and never draw colored stripes on tab edges.
- **Filename disambiguation:** Do not show parent-folder markers by default;
  expand the tab label with only enough parent path when two open tabs share the
  same filename.
- **Markdown/HTML `Split` stays one tab:** Switching between `Text`, `Split`,
  and `Preview` uses the top-right switcher and never splits or alters the tab.
- **Paired tabs (`file A | file B`):** Two different files viewed side by side
  appear as one joined tab, capped at **two columns maximum** (no unbounded
  nested split grids, and no three-column pileups with Markdown/HTML `Split`
  preview — pairing a file currently in `Split` drops it to `Text`, and while
  paired a previewable file only switches between `Text` and `Preview`).
  - **Pair:** Drag a tab onto another tab (or drag a file onto the left or right
    half of the editor), or right-click an inactive tab and choose `Pair with
    current`.
  - **Unpair vs. close:** Drag one half out or right-click the paired tab and
    choose `Unpair` to separate back into two normal tabs without closing
    either. Clicking `×` on one half closes only that file.
  - **Active-pane focus cue:** Keep a subtle focus cue on the active half of a
    paired tab (exact styling TBD) so the typing target and the top-right
    `Text | Preview` target (when both sides are previewable) remain clear.
  - _Sequencing note:_ Side-by-side paired tabs are deferred past the initial
    core slices; the shell and window-owned view model simply accommodate them.

## Cold start and empty canvas

- Launching with no restored tabs (or closing the last tab) shows a centered
  start canvas with `Open folder…`, `Open file…`, `New file`, and a `Recent`
  list. Never create a phantom `Untitled` tab on launch.

## In-file find

- Opens as a slim bar at the **top of the targeted pane** (avoids covering
  line-1 matches, avoids colliding with the bottom horizontal scrollbar, and
  clearly scopes to one half of a paired tab).
- Triggered via `Cmd/Ctrl+F`, Drawer (`This file → Find in file`), right-click
  inside the file, or the OS `Edit → Find` menu — no permanent `Find` button on
  the top bar.

## Previews

- Markdown and HTML previews render **edge-to-edge** directly under the top bar
  (and honor nearly full screen cleanly).
- Clicking an external `http(s)` link inside a preview opens it in the default
  OS browser rather than navigating the editor window; hovering shows the target
  URL in a subtle floating bottom-left pill.

## States, errors, and temporary notices

- **Saved normal tabs have zero markers.**
- **Single tab indicator slot:** Even when multiple states apply simultaneously
  (for example, unsaved changes + changed on disk + opened by an agent), the tab
  shows at most one highest-priority dot. Hovering the tab shows the full
  plain-English breakdown in a standard hover tooltip.
- **Persistent states and actionable errors never auto-dismiss** and never steal
  focus with modal dialogs. They appear as slim inline strips with concrete
  recovery actions:
  - _Pane-scoped_ (top of that pane): changed on disk while unsaved (`Keep
    mine` / `Reload`), deleted on disk (`Save again` / `Close`), restored after
    crash, or save failed (`Save As…` / `Retry` / dismiss).
  - _Window-scoped_ (full width directly under the top bar): lost connection to
    the editor service (`Reconnect`).
  - _Non-text / binary files:_ Calm centered state inside the pane with `Open in
    system app` and `Reveal in folder`.
- **Temporary notices and completions** (such as `Copied relative path`,
  `Finished processing`, or a clean external file update) appear as a single
  quiet auto-fading floating pill at **top-center** just below the top bar,
  clear of both the bottom horizontal scrollbar and the right-side Drawer.
