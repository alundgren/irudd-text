# UI shell: the strip

The window is a desk. Files lie on it as sheets, side by side on one endless
strip, and a pane of glass lies over them. You and an agent both read, write
and point at the same sheets.

## The strip

- **Sideways only.** Every sheet is one whole file. New sheets never resize the
  others. There is no grid and there are no tabs, because the strip itself is
  the overview.
- **One loose sheet.** Clicking around in the file list shows each file on the
  same loose sheet, next to the sheet you were on. It becomes a kept sheet when
  you type in it, mark it, move it, set its width, or say Keep. Looking around never fills the
  strip.
- **Four distances, one strip.** Read gives one file nearly the whole window.
  Strip shows files side by side. Outline shows what is in each file. Overview
  shows every sheet at its relative length. Zooming moves between the first
  and the last without a mode switch.
- **Moving a sheet.** Drag its header, or any part of it when it is far away.
  From Read, the sheet comes along back to the strip.
  Dragging the desk or using the wheel sideways moves the strip instead.
- **As wide as you want.** Drag a sheet's right edge. Double-clicking the edge
  fits the longest line. The width stays with the sheet.
- **New files are added.** A new file gets its own sheet next to the current
  one and never takes the loose sheet's place.
- **A place per folder.** Each folder remembers its own strip.

## The two edges

- **Left, the file list:** the tree of the open folder. It pushes the strip
  aside, because it is used together with it. Its edge can be dragged and it can
  be hidden. Files on the
  strip are marked in it, and clicking one goes there. Opening a subfolder only
  unfolds it: the open folder decides which strip you see, nothing else does.
  Finding a file by name and searching in the folder open over the desk and
  leave with your choice.
- **Right, the drawer:** everything that must be reachable but not always
  visible, as a list of pages. It lies over the strip and pushes nothing. New
  features that need a place start as a page here.

## Text and preview

Formats with a preview show Text, Both, or Preview, chosen in the sheet's
header. Both is one wide sheet, not two, so it moves and closes as one. Text is
always editable. There is no separate mode for viewing.

## The glass

- **Over everything.** You can mark text and previews, in Read and in Strip.
  Farther away, marks shrink to a count.
- **Marks stay until wiped.** They follow the lines they were drawn on when
  you or an agent edits.
- **Marks are sent together.** They collect in one message box, with room for
  words about all of them, until you send them as one question. Agent turns are
  slow, so you can go on reading and mark new things. A message can also be only
  words, and its answer opens in a card of its own.
- **Answers land beside the mark.** The view never moves by itself. An answer
  out of sight is announced instead.
- **Without an agent it is a text editor.** The marking tools stay away until
  an agent connects or something is marked. The window says where to connect
  one, and nothing else asks for it.
- **An agent opening a file does not move you.** The window tells you, and you
  go there when you want.
- **An agent never rearranges your strip.** To explain something across files
  it lays out a strip of its own, with pointers between the sheets. You look at
  it when you want, go back to yours, or keep the sheets.

## Motion

- **What you hold has weight.** Throwing the strip, dragging a sheet and
  pulling past the end move like things do.
- **What you ask for is there at once.** Opening, reading and going somewhere
  put the result in place on the first frame. It may settle by a few pixels,
  but it never travels.

## Look

Lit stone and paper with depth: raised keys, sheets that cast shadows, frosted
glass for marks and answers. Neither dark nor glaring. Colour means something:
blue is you, rust is the agent.

## Principles

- **Mouse first.** Everything can be reached by clicking. Standard shortcuts
  always work.
- **Plain user language.** Implementation words such as "buffer" or "dirty"
  stay out of the window.
- **Closing never asks.** The window can close or restart at any time. Unsaved
  work is kept and comes back. Only closing a single file with unsaved changes
  asks, on the sheet itself.
- **Everything has a name.** Every control can be found by its name, by people
  using a screen reader and by tests alike.
- **Native window buttons share the top bar:** left on macOS, right on Windows.

The earlier tabbed [wireframe](shell-wireframe.html) is kept for comparison
until the strip has proven itself.
