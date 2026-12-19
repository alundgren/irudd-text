# irudd-text

A personal text editor for macOS and Windows 11 x64 built around a headless core
shared between the desktop UI and a Model Context Protocol (MCP) server. It
focuses on fast text editing, folder search, syntax highlighting, and Markdown
and HTML editing and preview, while letting coding agents read and edit through
the same state model as the human.

## Install

`irudd-text` will use the same local-build installer workflow as
[irudd-scope](https://github.com/alundgren/irudd-scope) on macOS and Windows 11
x64 (standalone `install.sh` / `install.ps1` scripts that clone locally, build
with Vite+, and install the app with no prebuilt release binaries). Installer
commands will be added here once the desktop app builds.

Requires `git` and ripgrep (`rg`) on `PATH` for folder discovery and search.
