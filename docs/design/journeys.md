# Journeys

`irudd-text` serves one user across everyday editing workflows (with
click/Drawer access alongside standard OS shortcuts), including non-US keyboard
layouts (such as Nordic AltGr and dead-key characters).

## Standing viewing principle

Anything that can be viewed can be viewed nearly full screen. Formats that
render to a separate preview (such as Markdown and HTML) support the same
editing and previewing modes.

## Anchor journeys

### 1. Editing: open and edit a file in its own text format

Start: open a file from disk.

| Step | What they do                                                                        | Where they might get stuck                                                             |
| ---- | ----------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| 1    | Open the file and place the cursor                                                  | Startup or modal prompts delay typing                                                  |
| 2    | Type code or prose, including AltGr/dead-key characters (`{ [ ] } \ @ ~`)           | Special characters fail, trigger shortcuts instead, or lag behind keystrokes           |
| 3    | Scroll, copy/paste, and undo; the editor never wraps, so long lines scroll sideways | The caret leaves the view on a long line, clipboard fails, or undo jumps unpredictably |

### 2. Previewing: edit and preview a file whose rendered view differs from its source

Start: open a file with a rendered preview format.

| Step | What they do                                               | Where they might get stuck                                                        |
| ---- | ---------------------------------------------------------- | --------------------------------------------------------------------------------- |
| 1    | Switch between source, split source + preview, and preview | One rendered format lacks a mode another has, or panels and toolbars cannot clear |
| 2    | Edit the source while watching the rendered preview        | The preview lags or drifts away from the section being edited                     |

### 3. Co-editing: keep working while an agent touches open files

Start: a file is open in the editor (and optionally in a separate rendered
preview) and scrolled partway down; an agent edits files on disk or through
MCP.

| Step | What they do                                                                         | Where they might get stuck                                             |
| ---- | ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------- |
| 1    | Keep reading the editor view or rendered preview while an agent updates a clean file | Either view jumps back to the top or drops the user's selection        |
| 2    | Keep typing in the editor while an agent tries to edit the same region               | The agent silently overwrites in-progress typing or breaks composition |
| 3    | Press undo after an agent made an edit elsewhere                                     | Undo reverts the agent's edit instead of the user's own edit           |

### 4. Exploring a folder: browse and search files

Start: open a folder (plain directory, git repository, or git worktree).

| Step | What they do                          | Where they might get stuck                                                                  |
| ---- | ------------------------------------- | ------------------------------------------------------------------------------------------- |
| 1    | Browse the folder tree and open files | Too much noise from ignored files, or slow opening                                          |
| 2    | Search text across the folder         | Ignored build artifacts flood results, or unsaved edits in open files are missing from hits |
