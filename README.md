<img src="apps/desktop/icons/dock.png" alt="irudd-text" width="96" height="96" />

# irudd-text

A personal text editor for macOS (Apple Silicon) and Windows 11 x64 where the
human and local coding agents operate on the same live state. Agents connect
over the Model Context Protocol (MCP) and share the same open buffers,
revisions, and commands as the desktop UI.

Focuses on fast text editing, direct filesystem folder browsing, folder text
search, syntax highlighting, and Markdown and HTML editing with preview.

One or two files fill the window, and the ones you want at hand wait in a stash
above it. With an agent in [T3 Code](https://github.com/pingdotgg/t3code) you can
draw on them and send the marks to its chat, and its answers land beside them.

## Install on macOS

```sh
curl -fsSL https://raw.githubusercontent.com/alundgren/irudd-text/main/install.sh | bash
```

The installer keeps its own clone and builds in `~/.local/share/irudd-text`,
installs Vite+ if needed, and builds `irudd-text` locally. It installs a
complete `irudd-text.app` in `~/Applications` for Finder and Spotlight, links
the MCP launcher at `~/.local/share/irudd-text/bin/irudd-text-mcp`, and opens
the app. Apple's command line tools are required (`xcode-select --install`).

Finder lists `irudd-text` under **Open With** for Markdown, text and HTML files.
To make it the default, go to Drawer → Settings and press **Choose file types**.
macOS then asks about Markdown and text files. Before macOS 27, select a file in
Finder, press ⌘I, pick `irudd-text` under **Open with** and press **Change All**.

Use **Open With** for HTML files. macOS makes the default app for HTML files your
default browser too.

### Keep folder access after updates

macOS asks before `irudd-text` may use Desktop, Documents or Downloads. It asks
again after every update unless the app is signed with the same certificate each
time. Create one once:

1. Open **Keychain Access** and choose **Keychain Access → Certificate Assistant →
   Create a Certificate…**.
2. Name it `irudd-text Local Signing`. Choose **Self Signed Root** and **Code
   Signing**.
3. Run the installer with that name:

```sh
curl -fsSL https://raw.githubusercontent.com/alundgren/irudd-text/main/install.sh |
  IRUDD_TEXT_SIGNING_IDENTITY='irudd-text Local Signing' bash
```

Later updates use the same certificate. Any other code signing certificate in
your keychain works too, by name or fingerprint. If macOS asks whether
`codesign` may use the key, choose **Always Allow**. To stop signing, run the
installer with `IRUDD_TEXT_SIGNING_IDENTITY=-`.

## Install on Windows 11 x64

Install Git for Windows, then run this in native PowerShell:

```powershell
irm https://raw.githubusercontent.com/alundgren/irudd-text/main/install.ps1 | iex
```

The installer keeps its clone and builds in `%LOCALAPPDATA%\irudd-text`,
installs the pinned Vite+ if needed, builds `irudd-text` locally, adds a Start
Menu shortcut, and installs the MCP launcher at
`%LOCALAPPDATA%\irudd-text\bin\irudd-text-mcp.exe`. It uses Windows PowerShell
and the .NET Framework compiler included with Windows. No administrator access,
Developer Mode, Visual Studio, separate Node installation, or WSL is needed.
Windows ARM is not supported.

To open Markdown, text and HTML files from Explorer, go to Drawer → Settings and
press **Choose file types**. Windows opens its own settings, where you pick
`irudd-text` for each file type.

## Updates

On startup, the installed app checks the latest commit on `main`. A new commit
builds in the background while you keep working. Choose **Restart to update**
when ready. Failed builds leave the current app usable. Drawer → Settings shows
update status, build output, Cancel, and Retry.

## Connecting an agent

Add the installed MCP launcher to Claude Code or Codex. On macOS:

```sh
claude mcp add irudd-text --scope user -- ~/.local/share/irudd-text/bin/irudd-text-mcp
codex mcp add irudd-text -- ~/.local/share/irudd-text/bin/irudd-text-mcp
```

On Windows, in PowerShell:

```powershell
claude mcp add irudd-text --scope user -- "$env:LOCALAPPDATA\irudd-text\bin\irudd-text-mcp.exe"
codex mcp add irudd-text -- "$env:LOCALAPPDATA\irudd-text\bin\irudd-text-mcp.exe"
```

Any other MCP client takes the same launcher as its command. The launcher uses
the app's bundled runtime and automatically follows app updates, also in agents
that are already running.

Add it once; agents started after that have the editor's tools whenever
`irudd-text` is running. An agent that lacks them should say so and offer to add
the server, not talk to the bridge by hand.

Sending marks needs an agent that runs in T3 Code, because that is where
`irudd-text` can wake it. The pen and the message box stay hidden otherwise.
Agents elsewhere can still open, read and edit files.

## Folders and search

Folder browsing reads the filesystem directly on demand. Ripgrep (`rg`) on
`PATH` is optional and accelerates folder text search when available.
