# Personas and journeys

> - **Job:** Decide who `irudd-text` serves, what they need first, and what is deliberately left out, before anyone builds.
> - **Read when:** Scoping a feature, deciding what goes on a screen, or cutting scope.
> - **Does not hold:** Architecture, implementation details, or component and visual token rules.

## Personas

`irudd-text` has one user working across Windows 11 x64 and macOS Apple
Silicon. The personas are that person in different situations.

| Persona                    | Knows                                          | Doesn't know                                     | Wants                                                                  |
| -------------------------- | ---------------------------------------------- | ------------------------------------------------ | ---------------------------------------------------------------------- |
| **Editing**                | Which file or note they want to change         | Anything about workspace machinery               | To open it, type naturally, and save without friction                  |
| **Reading & Previewing**   | The Markdown or HTML file they are working on  | How it renders as they edit                      | To edit and view either format side by side or nearly full screen      |
| **Inspecting a repo**      | The repo or git worktree they want to explore  | Where a symbol, file, or change lives            | To find files, search text, and follow code references quickly         |
| **Co-editing with agents** | That coding agents are active in the same repo | Exactly when or where an agent will touch a file | To keep reading and typing without losing their place, cursor, or undo |

Everyone includes keyboard users and non-US keyboard layouts (such as Nordic
AltGr and dead-key characters).

## Standing viewing principle

Anything that can be viewed (code, Markdown preview, HTML preview, or future
custom views) can be viewed nearly full screen, leaving at most a narrow
sidebar, and both Markdown and HTML support the same editing and viewing modes.

## Anchor journeys

### 1. Editing: open a file and type immediately

Start: open a source or Markdown file from disk.

| Step | What they do                                                               | Where they might get stuck                                                   |
| ---- | -------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| 1    | Open the file and place the cursor                                         | Startup or modal prompts delay typing                                        |
| 2    | Type code and prose, including AltGr/dead-key characters (`{ [ ] } \ @ ~`) | Special characters fail, trigger shortcuts instead, or lag behind keystrokes |
| 3    | Wrap, scroll, copy/paste, and undo                                         | Long prose lines overflow, clipboard fails, or undo jumps unpredictably      |

### 2. Reading & Previewing: edit and view Markdown or HTML

Start: open a Markdown or HTML file.

| Step | What they do                                                              | Where they might get stuck                                              |
| ---- | ------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| 1    | Switch between edit-only, split edit+preview, and nearly full-screen view | HTML lacks view/edit parity with Markdown, or chrome crowds the content |
| 2    | Edit the document while watching the preview                              | Preview falls out of sync with the section being edited                 |
| 3    | Expand the preview nearly full screen to read or inspect it               | Extra toolbars or panels cannot be cleared out of the way               |

### 3. Co-editing: keep working while an agent touches the repo

Start: a file is open and scrolled partway down; an agent edits files on disk or
through MCP.

| Step | What they do                                             | Where they might get stuck                                             |
| ---- | -------------------------------------------------------- | ---------------------------------------------------------------------- |
| 1    | Keep reading while an agent updates a clean open file    | The view jumps back to the top or drops the user's selection           |
| 2    | Keep typing while an agent tries to edit the same region | The agent silently overwrites in-progress typing or breaks composition |
| 3    | Press undo after an agent made an edit elsewhere         | Undo reverts the agent's edit instead of the user's own edit           |

### 4. Inspecting a repo: explore a git repo or worktree

Start: open a repository root or a git worktree.

| Step | What they do                            | Where they might get stuck                                                    |
| ---- | --------------------------------------- | ----------------------------------------------------------------------------- |
| 1    | Browse files and run a workspace search | Ignored build artifacts flood results, or unsaved edits are missing from hits |
| 2    | Jump to a definition or find references | Worktree files fail to resolve or navigation feels sluggish                   |

## Deliberately left out

- Mobile and narrow-screen layouts
