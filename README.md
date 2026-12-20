# irudd-text

A personal text editor for macOS (Apple Silicon) and Windows 11 x64 where the
human and local coding agents operate on the same live state. Agents connect
over the Model Context Protocol (MCP) and share the same open buffers,
revisions, and commands as the desktop UI.

Focuses on fast text editing, folder search, syntax highlighting, and Markdown
and HTML editing with preview.

Requires ripgrep (`rg`) on `PATH` for folder discovery and search (and `git` for
git repository discovery).
