# UI shell: the strip

The window is a desk. Files lie on it as sheets, side by side on one endless
strip, and a pane of glass lies over them. You and an agent both read, write
and point at the same sheets.

## The strip

- **Sideways only.** Every sheet is one whole file. New sheets never resize the
  others. There is no grid and there are no tabs, because the strip itself is
  what you look through.
- **Two views, nothing between.** Normal is for reading and writing, Overview
  for arranging. There is no zoom level to tend. Pinching, or the wheel with
  Ctrl or Command, switches between the two on the strip, and clicking a sheet
  in the Overview opens it.
- **At most two files share the window.** They fill it together, so what one
  gains the other gives. A third file never squeezes in: it goes beside them.
  There are no layouts to choose from.
- **One loose sheet.** Clicking around in the file list shows each file on the
  same loose sheet, next to the sheet you were on. It becomes a kept sheet when
  you type in it, mark it, move it, set its width, or say Keep. Looking
  around never fills the strip.
- **Widths are set on the strip.** Drag the right edge of a sheet that stands
  alone and the sheets after it move along. Drag the middle of two that share
  the window and nothing outside them moves. Both catch lightly at the widths
  people mostly want, which follow the room beside the file list. The Overview
  does not change widths.
- **The strip prefers to rest well.** Moving sideways slows down weakly where a
  sheet, or neighbours that together fill the window, stand with even room on
  both sides. It never holds you there.
- **Moving a sheet.** Pick it up by its header, and the strip steps back to the
  Overview with the sheet in your hand. Letting go returns you to it. In the
  Overview any part of a sheet can be picked up, and you stay there. A file
  can also be dragged in from the file list, or back to it to take it off the
  strip.
- **You see where it lands before you let go.** Over the left or right half of a
  sheet, that sheet makes room inside its own place. Between sheets, a gap
  opens. Every point means something and nothing else moves while you aim.
  Dropping it on its old place, Escape or a right click leaves everything as it
  was.
- **Arranging can be undone in the Overview.** In Normal, undo always means the
  text.
- Dragging the desk or using the wheel sideways moves the strip.
- **A thin line at the bottom** says how much strip there is and where you are.
  It is not a control, and it is gone when everything fits.
- **New files are added.** A new file gets its own sheet next to the current
  one and never takes the loose sheet's place.
- **A place per folder.** Each folder remembers its own strip.

## The two edges

- **Left, the file list:** the tree of the open folder. It stands beside
  the strip and nothing goes under it: showing it makes the room for the strip
  smaller, the same as a smaller window does. Its edge can be dragged and it can
  be hidden. Files on the
  strip are marked in it, and clicking one goes there. Opening a subfolder only
  unfolds it: the open folder decides which strip you see, nothing else does.
  Finding a file by name and searching in the folder open over the desk and
  leave with your choice.
  Making, renaming and deleting files, and copying their paths, live in its
  right-click menu and nowhere else. A right-click on empty space is about the
  open folder. A renamed file stays open where it is, with its unsaved text and
  marks. Deleting goes to the system trash, so it does not ask, and a file with
  unsaved text stays on the strip.
- **Right, the drawer:** everything that must be reachable but not always
  visible, as a list of pages. It lies over the strip and pushes nothing. New
  features that need a place start as a page here.

## Text and preview

Formats with a preview show Text, Both, or Preview, chosen in the sheet's
header. Both is one wide sheet, not two, so it moves and closes as one. Text is
always editable. There is no separate mode for viewing.

- **A close-up for looking.** A preview or picture can fill the window for a
  while, whatever view its file is in. The strip and the file list wait where
  they were, and Escape or the same button goes back to them.
- **Zoom lives in the close-up only.** There, pinching or the wheel with Ctrl or
  Command enlarges the page around the pointer. It is forgotten when you go
  back, so the strip still has no zoom level to tend.

## The glass

- **Over everything.** You can mark text and previews.
- **Marks stay until wiped.** They follow the lines they were drawn on when
  you or an agent edits, and what they were drawn on in a page or picture that
  is shown at another size.
- **Marks are sent together.** They collect in one message box, with room for
  words about all of them, until you send them as one question. Agent turns are
  slow, so you can go on reading and mark new things. A message can also be only
  words, and its answer opens in a card of its own.
- **The box gives way.** The message box, and a card in its place, can be
  dragged off what they cover. They stay where you put them, inside the strip,
  and a double-click sends them back.
- **Answers land beside the mark.** The view never moves by itself. An answer
  is announced, and opens when you ask for it. It takes its room from its own
  sheet, not from the others. In a narrow sheet it lies over the text.
- **Always at hand.** The marking tools stand in the top bar whenever a file is
  open, with or without an agent. What you send before one is connected waits
  for the first that is.
- **Marking happens in Normal.** Choosing a marking tool in the Overview goes
  back to the file.
- **Without an agent it is a text editor.** The window says where to connect
  one, and nothing else asks for it.
- **An agent uses the window as you do.** What it opens, opens. To explain
  something across files it can also lay out a strip of its own, with pointers
  between the sheets and the same limit of two files to a window. You can go
  back to yours, or keep the sheets.

## Motion

- **What you hold has weight.** Throwing the strip, dragging a sheet and
  pulling past the end move like things do.
- **Jumps show the way.** Switching view and going to a sheet move there
  briefly, so you see where things went. They never make you wait: you can
  type or drag before they are done.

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
