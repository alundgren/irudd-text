# Personas and journeys

> - **Job:** Decide who `irudd-text` serves, what they need first, and what is deliberately left out, before anyone builds.
> - **Read when:** Scoping a feature, deciding what goes on a screen, or cutting scope.
> - **Does not hold:** Architecture, implementation details, or component and visual token rules.

## Personas

`irudd-text` has one user working across Windows 11 x64 and macOS Apple
Silicon. The personas are that person in different situations.

| Persona                    | Knows                                                           | Doesn't know                             | Wants                                                                               |
| -------------------------- | --------------------------------------------------------------- | ---------------------------------------- | ----------------------------------------------------------------------------------- |
| **Editing**                | Which file they want to change                                  | Anything about app internals             | To open it, type naturally, and save without friction                               |
| **Previewing**             | The Markdown or HTML file they are working on                   | How it renders as they edit              | To edit and preview either format side by side or nearly full screen                |
| **Exploring a folder**     | The folder (plain directory, git repo, or worktree) they opened | Where a file or piece of text lives      | To browse files and search text quickly                                             |
| **Co-editing with agents** | That coding agents are active on the same files                 | Exactly when or where an agent will edit | To keep reading, previewing, and typing without losing their place, cursor, or undo |

Everyone includes keyboard users and non-US keyboard layouts (such as Nordic
AltGr and dead-key characters).

## Standing viewing principle

Anything that can be viewed can be viewed nearly full screen. Formats that
render to a separate preview (such as Markdown and HTML) support the same
editing and previewing modes.

## Anchor journeys

### 1. Editing: open and edit a file in its own text format

Start: open a file from disk.

| Step | What they do                                                              | Where they might get stuck                                                   |
| ---- | ------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| 1    | Open the file and place the cursor                                        | Startup or modal prompts delay typing                                        |
| 2    | Type code or prose, including AltGr/dead-key characters (`{ [ ] } \ @ ~`) | Special characters fail, trigger shortcuts instead, or lag behind keystrokes |
| 3    | Wrap, scroll, copy/paste, and undo                                        | Long lines overflow, clipboard fails, or undo jumps unpredictably            |

### 2. Previewing: edit and preview a file whose rendered view differs from its source

Start: open a file with a rendered preview format (such as Markdown or HTML).

| Step | What they do                                                                              | Where they might get stuck                                                |
| ---- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| 1    | Switch between editing the source, split source + preview, and nearly full-screen preview | One rendered format lacks modes another has, or chrome crowds the content |
| 2    | Edit the source while watching the rendered preview                                       | The preview lags or drifts away from the section being edited             |
| 3    | Expand either the editor or the rendered preview nearly full screen                       | Extra panels or toolbars cannot be cleared out of the way                 |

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

## Deliberately left out

- Mobile and narrow-screen layouts
- IDE-style language-specific code navigation (go-to-definition, find-references) inside the editor; syntax highlighting is the extent of per-language editor support
