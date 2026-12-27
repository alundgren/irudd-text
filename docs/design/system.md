# irudd-text design system

> - **Job:** The identity, the emphasis ladder, the principles, the tokens and components to use, standing decisions, which tool checks each rule, and the shared words.
> - **Read when:** You build or style anything people see, write UI copy, or review a UI change.
> - **Does not hold:** What an area shows ([areas/](./areas/)), who it is for ([journeys.md](./journeys.md)), review steps ([review.md](./review.md)) or token values ([base.css](../../apps/desktop/src/renderer/theme/base.css)).

## Identity

The owner decided this. A change keeps it and never trades it for a generic look.

- **Look:** Stone and paper in soft light: low, raised keys, paper sheets that
  cast shadows on a slate desk, pale cards for marks and answers. The lightest
  surface is a soft off-white, never pure white. With the name hidden, every
  screen, including the empty, asking and failing ones, still looks like
  irudd-text.
- **Depth says what a thing does.** This is the rule that matters most:
  - **Raised:** you can press it.
  - **Light, with one thin edge:** you can type in it. The edge turns blue while
    you type and red when something is wrong. There is never a second edge.
  - **Sunk and shaded:** it holds a choice, a value or text to copy.
  - **Flat:** words to read. Nothing flat does anything, except a row in a list
    that lights up under the pointer.
- **Type:** Archivo for the interface, slightly narrowed for file names.
  Literata for words people and agents write to each other, and for previews.
  JetBrains Mono for file text, paths and commands only.
- **Colour:** Colour means something, see [Signals](#signals). Everything else
  is stone, paper and slate.
- **Corners, density and icons:** Soft corners, rounder on cards than on keys.
  Desktop density. One icon set, Phosphor bold, in
  [icons.ts](../../apps/desktop/src/renderer/shared/icons.ts). Each icon's frame
  is set so the drawing looks centred in its key. The stash is four squares.
- **Motion:** What you hold has weight: a sheet lifts off the desk, leans a
  little and settles where you drop it. Nothing shoots past its place or bounces.
  Jumps show the way: opening the stash, taking a file down and putting it away
  move there briefly, so you see where things went. You can type or drag before a
  movement is done. A key goes down fast and comes up a little slower. "Less
  movement" in the settings and the system's reduced motion both calm it.
- **Appearances:** One look, neither dark nor glaring.
- **Subject first:** The sheets are the biggest and calmest things in the
  window. The top bar is quiet: its keys are the bar's own slate, and only the
  chosen tool is bright.
- **Borrowed surfaces:** The system's menu bar, dialogs and window buttons, and
  the page inside an HTML preview, keep their own look.
- **Not us:** Flat design. No buttons that are only text, no text fields without
  an edge, no link styling on an action, no grey placeholder as the only sign
  that you can type. No rings or heavy outlines around controls, no underline as
  a sign that something is chosen. No small spaced-out capitals above headings,
  no coloured stripes on card edges, no glows.
- **Reference:** The running app: draw a mark with an agent connected, and the
  message box shows a field, keys, the main action and a sheet together.

## Signals

Each meaning has one colour and one form.

| Meaning                                                                      | Colour                    | Form and place                                                                                             |
| :--------------------------------------------------------------------------- | :------------------------ | :--------------------------------------------------------------------------------------------------------- |
| You: your marks, and your words to the agent, also above its answer          | `--you`                   | Ink, numbered discs and words                                                                              |
| Typing here                                                                  | `--field-on`              | The field's own thin edge turns blue                                                                       |
| The agent: the line from a mark to its answer, the dot while it works        | None                      | Quiet ink                                                                                                  |
| Chosen: the current file or folder, the row Enter takes, a switch that is on | `--chosen`                | A filled row or control with light text                                                                    |
| Chosen from a few choices or tabs, in `.choice`                              | None                      | A raised stone key in a shaded trough                                                                      |
| Chosen in the stash: the file Enter takes                                    | `--gold`                  | A frame around the sheet                                                                                   |
| Next: the main action, a new answer, where a dragged file lands              | `--gold`, `--go`          | A gold key, a gold disc, or a gold frame around the place                                                  |
| Something went wrong, or deletes a file                                      | `--danger`, `--field-bad` | Words that say what happened, and the field's edge. Never colour alone. Nothing else is red, code included |
| About a file: unsaved, can't be edited                                       | None                      | Plain quiet words beside its name                                                                          |
| Pressed or switched on                                                       | None                      | The key stays sunk                                                                                         |
| Can't be used now                                                            | None                      | The key loses its height and its words fade                                                                |

## Emphasis ladder

Emphasis follows the size of the decision, not how often it is made.

| Rung             | Holds                                   | Treatment                                          |
| :--------------- | :-------------------------------------- | :------------------------------------------------- |
| 1. Main action   | The one next step in a question or card | `.key.go`. At most one in each; reading needs none |
| 2. Where you are | The current file, folder or row         | `--chosen`                                         |
| 3. Other actions | Other moves                             | `.key`                                             |
| 4. Tools         | Small, frequent adjustments, and close  | `.small-key`, or `.choice` for one of several      |
| 5. Rare actions  | Wipe, throw away, cancel                | `.small-key` or an ordinary `.key`, never gold     |
| 6. Words         | Names, facts and statuses               | No container                                       |

## Principles

When work breaks one of these, fix the work, not the principle.

1. **You can see what to do with it.** _Why:_ a message box that looked like a
   sentence was mistaken for one. Say no to anything pressable or typeable that
   only shows itself on hover.
2. **Mouse first.** Everything can be reached by clicking, and standard
   shortcuts always work. Controls carry no marker for the Tab key. _Why:_ this
   is a text editor used with a mouse, and the markers were noise. Say no to a
   feature that only has a shortcut.
3. **Closing never asks.** The window can close or restart at any time. Unsaved
   work is kept and comes back. Only closing a single file with unsaved changes
   asks, on the sheet itself. _Why:_ nothing is lost, so there is nothing to
   ask. Say no to "are you sure" on the way out.
4. **Everything has a name.** Every control can be found by its name. _Why:_
   people using a screen reader, tests and agents all find controls that way.
   Say no to an icon without a name.
5. **The view never moves by itself.** _Why:_ you are reading. Say no to
   anything that opens or scrolls without being asked for.

## Tokens and components

Values live in [base.css](../../apps/desktop/src/renderer/theme/base.css). Use
these roles; don't copy values.

| Role                                            | Token                                                |
| :---------------------------------------------- | :--------------------------------------------------- |
| Desk, stash, sheet, file list and card surfaces | `--desk`, `--stash`, `--sheet`, `--list`, `--card`   |
| Text, quieter text, text on dark                | `--ink`, `--soft`, `--on-bar`                        |
| A raised key, a low one, and one held down      | `--up`, `--up-low`, `--down`                         |
| The same on the top bar                         | `--bar-key`, `--up-bar`, `--down-bar`                |
| A field, one you type in, one that is wrong     | `--well` with `--field`, `--field-on`, `--field-bad` |
| A shaded trough                                 | `--trough`, `--down`                                 |
| A chosen row                                    | `--chosen`                                           |
| Small changes, and things that travel           | `--quick`, `--steady`, `--settle`                    |
| Cards, menus and questions over the files       | `--floating`                                         |
| A thin line between parts                       | `--groove`                                           |
| Interface, reading and code type                | `--window-font`, `--reading-font`, `--code-font`     |

| Need                                | Use                                                                                            | Not                                      |
| :---------------------------------- | :--------------------------------------------------------------------------------------------- | :--------------------------------------- |
| The one main action                 | `.key.go`                                                                                      | A second gold key in the same card       |
| Any other action                    | `.key`, or `.key.small-key` for small and rare ones                                            | Bare text or an underline                |
| An icon you press                   | [IconButton](../../apps/desktop/src/renderer/shared/IconButton.tsx), `isSmall` in tight places | A bare icon                              |
| A key that opens a menu             | `.key` with the `down` icon                                                                    | Text that happens to open something      |
| A list where a whole row is pressed | `.key.row-key`                                                                                 | A row that looks like the facts above it |
| Any text field                      | `.well`, on the field or on a label around an icon and the field                               | A placeholder on the card itself         |
| One of a few choices, or tabs       | `.choice`                                                                                      | Words with a tint behind the chosen one  |
| A read-only fact                    | Flat text                                                                                      | Anything raised                          |

## Contrast

Text reaches 4.5:1 against what is behind it, placeholders included. Large text
and icons reach 3:1. Controls that can't be used now may be fainter.

## Cost

Typing and moving sheets must stay smooth. Surfaces are plain gradients and
shadows, without background blur. Movement uses position, scale and opacity,
plus the size of the slider behind a choice and of the stash's edge, and the
width of the files while the list beside them slides. Only the
caret and the dot of a busy agent keep moving.

## Standing decisions

Settled. Reviewers don't raise these as gaps.

- **Platforms:** macOS and Windows 11. Native window buttons share the top bar:
  left on macOS, right on Windows. Shortcuts are written the way the platform
  writes them.
- **Window:** One window. It starts out filling the screen, with the system's
  own bars still in view, and is seen only once its files are drawn. It never
  starts in macOS full screen, which hides the other windows.
- **One look:** No dark theme. The surfaces are already between dark and
  glaring.
- **Zoom:** Text size is a setting. The rest of the window doesn't scale, except
  a [close-up](./areas/text-and-preview.md).
- **Casing:** Sentence case.
- **Wiping a mark** shows its button when you point at the mark or reach it by
  keyboard. Always showing it would cover the text beside the mark.

## Enforced rules

| Rule                                                                        | Checked by            |
| :-------------------------------------------------------------------------- | :-------------------- |
| Names passed to `Icon` exist in the icon set                                | `vp lint`             |
| Controls keep the names people and agents find them by                      | `vp test run`         |
| Nothing is cut off, covered, out of reach or written over other words       | `vp run look --check` |
| One gold key in each card, no control that drags the window, no page errors | `vp run look --check` |

## Judgment rules

No tool checks these. Review judges them, so build to them.

- **Depth tells the truth.** Everything pressable is raised, every text field has
  its own light surface and edge, and nothing else has either.
- **A press can be seen.** Every key lights under the pointer and sinks when
  pressed.
- **Nothing is a dead end.** Empty and failed states say why, and offer the way
  on when there is one. A failed load never looks empty.
- **No plumbing on screen.** Implementation words such as "buffer" or "dirty",
  internal names, ids and raw errors stay out of the window.
- **What the screen says is true now.** Two places showing the same thing agree.
- **Nothing moves under the pointer** because you pointed at it.
- **Every icon comes from the one icon set.** No other drawings in the code.

## Words

- Buttons are a verb, or a verb and its object. A question's title and its
  button share one verb.
- Problems say what happened and what to do next.

| Concept                                 | Use        | Avoid                         |
| :-------------------------------------- | :--------- | :---------------------------- |
| Files kept at hand                      | Stash      | Tabs, open files, shelf       |
| A drawing on a file for the agent       | Mark       | Annotation, comment           |
| Removing marks, questions and answers   | Wipe       | Delete, clear                 |
| Giving up unsaved changes               | Throw away | Discard, revert               |
| Moving a file to the system trash       | Delete     | Remove                        |
| Text not yet on disk                    | Unsaved    | Dirty, modified               |
| A program that works on files with you  | Agent      | AI, assistant, client, server |
| A preview or picture filling the window | Close-up   | Full screen, focus mode       |
