# Situations and journeys

> - **Job:** Decide what situation each area is for, what is needed there first, and what is deliberately left out, before anyone builds.
> - **Read when:** Scoping a feature, deciding what goes on a screen or in the top bar, or cutting scope.
> - **Does not hold:** Component and copy rules ([system.md](./system.md)), per-area decisions ([areas/](./areas/)), or a list of bugs.

`irudd-text` serves one user. The personas are that same person in different
situations. These are the owner's decisions
([index.md](./index.md#the-decision-rule)).

## Situations

| Situation                 | Knows                              | Doesn't know                                    | Wants                                              |
| :------------------------ | :--------------------------------- | :---------------------------------------------- | :------------------------------------------------- |
| **Writing**               | The file, and what should be in it | What the rendered page will look like           | To type, see it, and not be disturbed              |
| **Juggling files**        | Which few files matter right now   | Where each one was put a while ago              | To swap between them without losing their place    |
| **Looking for something** | Part of a name, or some words      | Which file or folder it is in                   | To be there, or to be sure it isn't there          |
| **Working with an agent** | What is odd, and can point at it   | What the agent has changed or is thinking about | To ask by pointing, and to go on reading meanwhile |

Everything can be reached with the mouse, every control has a name for screen
readers, and text works with AltGr, dead keys and input methods.

## Areas and what they leave out

| Area                                            | For                   | Top jobs                                      | Not designed for                   | What we leave out                                       |
| :---------------------------------------------- | :-------------------- | :-------------------------------------------- | :--------------------------------- | :------------------------------------------------------ |
| [Window and stash](./areas/window.md)           | Juggling files        | Read one or two files, keep others at hand    | Dozens of open files               | Tabs, more than two files side by side, sorting         |
| [Text and preview](./areas/text-and-preview.md) | Writing               | Edit, see the rendered page, look closely     | Designing a page, publishing       | A viewing mode, wrapping lines, zoom outside a close-up |
| [Files](./areas/files.md)                       | Looking for something | Open a file, find by name, find by words      | Managing a disk                    | Version control, file buttons outside the menu          |
| [Glass](./areas/glass.md)                       | Working with an agent | Point, ask, read the answer                   | Drawing, chatting at length        | A chat panel, marks when no agent can get them          |
| [Drawer](./areas/drawer.md)                     | Looking for something | Settings, unsaved work, folders, agents, keys | Anything needed many times an hour | A second place to work                                  |

## Standing viewing principle

Anything that can be viewed can be viewed nearly full screen. Formats that
render to a separate preview, such as Markdown and HTML, support the same
editing and previewing modes.

## Anchor journeys

Walk the ones a change touches, in a [separate copy of the app](./review.md#2-walk-the-journey).

### 1. Writing: open and edit a file in its own text format

Start: open a file from disk.

| Step | What they do                                                                        | Where they might get stuck                                                             |
| :--- | :---------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------- |
| 1    | Open the file and place the cursor                                                  | Startup or modal prompts delay typing                                                  |
| 2    | Type code or prose, including AltGr/dead-key characters (`{ [ ] } \ @ ~`)           | Special characters fail, trigger shortcuts instead, or lag behind keystrokes           |
| 3    | Scroll, copy/paste, and undo; the editor never wraps, so long lines scroll sideways | The caret leaves the view on a long line, clipboard fails, or undo jumps unpredictably |

### 2. Writing: edit and preview a file whose rendered view differs from its source

Start: open a file with a rendered preview format.

| Step | What they do                                        | Where they might get stuck                                                        |
| :--- | :-------------------------------------------------- | :-------------------------------------------------------------------------------- |
| 1    | Switch between Text, Both, and Preview              | One rendered format lacks a mode another has, or panels and toolbars cannot clear |
| 2    | Edit the source while watching the rendered preview | The preview lags or drifts away from the section being edited                     |

### 3. Working with an agent: keep working while it touches open files

Start: a file is open in the editor (and optionally in a separate rendered
preview) and scrolled partway down; an agent edits files on disk or through
MCP.

| Step | What they do                                                                         | Where they might get stuck                                             |
| :--- | :----------------------------------------------------------------------------------- | :--------------------------------------------------------------------- |
| 1    | Keep reading the editor view or rendered preview while an agent updates a clean file | Either view jumps back to the top or drops the user's selection        |
| 2    | Keep typing in the editor while an agent tries to edit the same region               | The agent silently overwrites in-progress typing or breaks composition |
| 3    | Press undo after an agent made an edit elsewhere                                     | Undo reverts the agent's edit instead of the user's own edit           |

### 4. Working with an agent: ask about something by pointing at it

Start: a file is open and an agent that takes marks is connected.

| Step | What they do                                         | Where they might get stuck                                                             |
| :--- | :--------------------------------------------------- | :------------------------------------------------------------------------------------- |
| 1    | Choose the box and draw around some lines            | The mark lands on other lines than the ones drawn on                                   |
| 2    | Write what is odd, on the mark or in the message box | The field doesn't look like something to type in, or it's unclear who gets the message |
| 3    | Send, and go on reading                              | The view moves, or it's unclear whether the message arrived                            |
| 4    | Open the answer when it comes                        | The news goes unnoticed, or the answer covers the lines it is about                    |

### 5. Looking for something: browse and search files

Start: open a folder from disk.

| Step | What they do                          | Where they might get stuck                                                         |
| :--- | :------------------------------------ | :--------------------------------------------------------------------------------- |
| 1    | Browse the folder tree and open files | Opening or expanding large directories stalls, or real files on disk are hidden    |
| 2    | Search text across the folder         | Binary files corrupt results, or unsaved edits in open files are missing from hits |

### 6. Juggling files: swap between a few files

Start: a folder with several files is open and one fills the window.

| Step | What they do                                          | Where they might get stuck                                            |
| :--- | :---------------------------------------------------- | :-------------------------------------------------------------------- |
| 1    | Put the file in the stash and open another            | It's unclear where the file went, or whether its unsaved text is safe |
| 2    | Open the stash and take a file down, or put it beside | The places it can go are not seen, or it lands somewhere unexpected   |
| 3    | Come back to the folder another day                   | The window or the stash is not as it was left                         |
