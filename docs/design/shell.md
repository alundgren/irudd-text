# UI Shell

Wireframe-level direction for the desktop UI — open
[shell-wireframe.html](shell-wireframe.html) to see the layout and interactions.
This is a rough target, not a final spec: exact look and feel (colors, icons,
typography, spacing, focus styling) and the detailed contents of the right-side
Drawer will be designed later, and the roadmap decides what ships when.

## Notes not obvious from the wireframe

- **Single dark-ish appearance:** One opinionated dark palette; no light/dark
  switching or user theme customization.
- **Mouse-first discoverability (preference):** Standard OS shortcuts always
  work, and app actions should generally be reachable by click or the Drawer
  rather than shortcut-only unless there is a good reason.
- **Plain user language:** Keep internal implementation terms (such as "buffer"
  or "dirty") out of user-facing copy.
- **Platform window controls:** Native window buttons share the top bar (left on
  macOS, right on Windows — so right-side controls sit left of the window
  buttons on Windows).
- **Duplicate tab names:** Expand a tab's label with parent-folder context only
  when two open tabs share the same filename.
