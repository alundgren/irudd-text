# UI shell: the window and the stash

The window is a desk for reading and writing in one or two files. Above it is a
stash for the files you want at hand, and a pane of glass lies over it all. You
and an agent both read, write and point at the same sheets.

## The window and the stash

- **A file is in the window or in the stash, never in both.** So there are two
  ways to be done with one: put it in the stash or close it. They stand beside
  each other on the file. There are no tabs and no list of open files to tend.
- **At most two files share the window.** They fill it together, so what one
  gains the other gives, by dragging the middle.
- **Clicking a file in the list shows it in place of the one you were in.** That
  one goes back to the stash, where it was, if it came from there, and is gone
  if not. A file with unsaved text, unsent marks or a conflict goes to the stash
  instead, so looking around never loses anything.
- **The stash only holds what was put there,** by you, by an agent, or because it
  would otherwise be lost. It stays in the order you laid it out. Nothing in it
  is sorted, grouped or removed for you.
- **The stash fills the window while it is open.** Typing filters it. Along its
  bottom lie the places in the window: left, full and right. A file in the window
  stands in the one it has.
- **Taking down.** Clicking a file fills the window with it and closes the stash.
  Dropping it on the full place does the same. Dropped on the left or right it
  stays there, and the stash closes once the other side has a file too. Closing
  the stash before that lets the one file fill the window.
- **Every drag there has a click beside it.** Pointing at a file in the stash
  hints at the three places along its bottom edge. Pointing at those makes them
  buttons that do what dropping it there does.
- **Putting a file there never takes you anywhere.** The stash stays shut
  meanwhile and only shows its edge, and a window left empty stays empty. The
  stash opens when you ask for it.
- **Dragging from the file list shows the same three places,** along the bottom,
  each saying what it does: beside which file, or instead of which. The pointer
  need not go down there, being over that part of the window is enough. The
  stash is along the top.
- **One quick gesture for putting away, chosen in the settings.** Hands and
  devices differ, so there are a few to pick from. Dragging works with all of
  them.
- **You see where it lands before you let go.** Every point means something, and
  a file that stays makes room while you aim. Dropping it on its old place, Escape or a
  right click leaves everything as it was. Dropping it on the file list closes it.
- **Arranging can be undone in the stash.** In the window, undo always means the
  text.
- **A place per folder.** Each folder remembers its window and its stash.

## The two edges

- **Left, the file list:** the tree of the open folder. It stands beside
  the files and nothing goes under it: showing it makes the room for them
  smaller, the same as a smaller window does. Its edge can be dragged and it can
  be hidden. Files in the window and in the stash are marked in it. Opening a
  subfolder only unfolds it: the open folder decides which files you see, nothing
  else does.
  Finding a file by name and searching in the folder open over the desk and
  leave with your choice.
  Making, renaming and deleting files, and copying their paths, live in its
  right-click menu and nowhere else. A right-click on empty space is about the
  open folder. A renamed file stays open where it is, with its unsaved text and
  marks. Deleting goes to the system trash, so it does not ask, and a file with
  unsaved text stays open.
- **Right, the drawer:** everything that must be reachable but not always
  visible, as a list of pages. It lies over the files and pushes nothing. New
  features that need a place start as a page here.

## Text and preview

Formats with a preview show Text, Both, or Preview, chosen in the sheet's
header. Both is one wide sheet, not two, so it moves and closes as one. Text is
always editable. There is no separate mode for viewing.

- **A close-up for looking.** A preview or picture can fill the window for a
  while, whatever view its file is in. The other files and the file list wait
  where they were, and Escape or the same button goes back to them.
- **Zoom lives in the close-up only.** There, pinching or the wheel with Ctrl or
  Command enlarges the page around the pointer. It is forgotten when you go
  back, so there is no zoom level to tend anywhere else.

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
  dragged off what they cover. They stay where you put them, inside the
  window, and a double-click sends them back.
- **Answers land beside the mark.** The view never moves by itself. An answer
  is announced, and opens when you ask for it. It takes its room from its own
  sheet, not from the others. In a narrow sheet it lies over the text.
- **Only when someone gets them.** Marks go straight into the agent's own chat
  and wake it. The marking tools are there when irudd-text can reach such a
  chat, and gone when it cannot, so you never send marks to nobody. With several
  chats you pick which one gets them. If sending fails, the window says so and
  your marks stay.
- **Old answers stay readable,** also when no chat can be reached.
- **Marking happens in the window.** Choosing a marking tool in the stash goes
  back to the file.
- **Without an agent it is a text editor.** The window says where to connect
  one, and nothing else asks for it. An agent that cannot be woken still reads
  and edits files with you.
- **An agent uses the window as you do.** What it opens, opens. To explain
  something across files it can also lay out files of its own, with
  pointers between them: two in the window and the others in a stash. You can go
  back to yours, or keep them.

## Motion

- **What you hold has weight.** Dragging a sheet and pulling one up move like
  things do.
- **Jumps show the way.** Opening the stash, taking a file down and
  putting it away move there briefly, so you see where things went. They never make you wait: you can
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
- **The window starts out filling the screen,** with the system's own bars still
  in view, and is seen only once its files are drawn. It never starts in macOS
  full screen, which hides the other windows.
- **Native window buttons share the top bar:** left on macOS, right on Windows.
