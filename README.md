# irudd-text

A personal text editor for macOS (Apple Silicon) and Windows 11 x64 where
the human and local coding agents operate on the same live state. Agents connect
over the Model Context Protocol (MCP) and share the same open buffers,
revisions, and commands as the desktop UI.

Focuses on fast text editing, direct filesystem folder browsing, folder text
search, syntax highlighting, and Markdown and HTML editing with preview.

One or two files fill the window, and the ones you want at hand wait in a stash
above it. You draw on them, send the marks, and the agent's answers land beside
them.

Start it with `vp run @irudd-text/desktop#start`.

## Connecting an agent

An agent has the editor's tools once `irudd-text` is in its list of MCP servers:
a stdio server that runs `node` with the absolute path of
`packages/mcp-bridge/src/bin/mcp-shim.ts`. The drawer's Agent page has the
finished command or settings to copy. Add it once; agents started after that
have the tools whenever the editor is running. An agent that lacks them should
say so and offer to add the server, not talk to the bridge by hand.

## Folders and search

Folder browsing reads the filesystem directly on demand. Ripgrep (`rg`) on
`PATH` is optional and accelerates folder text search when available.
