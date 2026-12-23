# irudd-text

A personal text editor for macOS (Apple Silicon) and Windows 11 x64 where
the human and local coding agents operate on the same live state. Agents connect
over the Model Context Protocol (MCP) and share the same open buffers,
revisions, and commands as the desktop UI.

Focuses on fast text editing, direct filesystem folder browsing, folder text
search, syntax highlighting, and Markdown and HTML editing with preview.

Files lie side by side on a strip. You draw on them, send the marks, and the
agent's answers land beside them.

Start it with `vp run @irudd-text/desktop#start`. The drawer's Agent page shows
how to connect an agent.

Folder browsing reads the filesystem directly on demand. Ripgrep (`rg`) on
`PATH` is optional and accelerates folder text search when available.
