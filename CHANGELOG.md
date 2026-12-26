# Changelog

All notable changes to "AI ToolBelt for Visual Studio Code" are in this file.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project uses [Semantic Versioning](https://semver.org/).

## [1.1.0] - 2026-12-26

### Added

- **Kanban boards:** `.ai-board` files open as a board with epics, stories, bugs and tasks. Create one
  with **AI Tools: Create board** and open one with **AI Tools: Open board**.
- Drag cards to another column, another epic or another place. Write comments, use checklists and link
  files and images.
- Every change is saved at once. `Ctrl+Z` in the board undoes it, also a change of an agent, until you
  reload or close the window.
- Send a card to your agent with **Send to Agent**. See the board as text with
  **AI Tools: Open board as JSON**.
- **Agents work with your boards:** they read, add, change and comment on cards with few tokens. Turn
  this off per board with **Available to agents**. The switch hides the board from their tools, but an
  agent can still read and change the file. Agents need the VS Code bridge and find only boards in
  `workspace/.aitools`.
- The license texts of all npm packages in the extension are now in the file
  `dist/THIRD-PARTY-NOTICES.txt` of the installed extension.

## [1.0.1] - 2026-12-26

### Added

- **Website:** AI ToolBelt now has its own [website](https://hardcodevibes.github.io/vscode-aitoolbelt/).
  It shows all tools, what the container can reach, and the first steps.

### Changed

- The demo recordings in the README start with a picture that shows the result.

## [1.0.0] - 2026-12-25

The first release of AI ToolBelt.

### Added

- **Coding environments:** create a safe Docker environment for Claude Code, opencode and pi with one
  command. Open an agent in a terminal, and update all agents with one more command. Your logins,
  settings and tools stay in a Docker volume.
- **Coding sessions:** see the sessions of all agents in one tab. Search, rename, mark favorites and
  resume a session with one click.
- **VS Code bridge:** agents in the container can open files in your VS Code window, also as a Markdown
  preview.
- **AI progress:** cards show what your agents do, also in other windows, and who waits for you. At the
  end, an agent can write a handover.
- **Design mockups:** an agent shows HTML designs in tabs. Choose designs, write comments, and send the
  feedback with one click. Export them as PNG, SVG, HTML or ZIP, or bring them to Figma.
- **Prompt templates:** `.ai-prompt` files are Markdown files with placeholders. Fill a form, and send
  the prompt to an agent.
- **Send any text:** submit or send text from an editor to an agent (editor menu **AI Tools**).
- **AI apps:** small React apps that run in a VS Code panel, built by you or by an agent. You review an
  app of an agent before it is saved. Hot reload is optional.
- **Archives:** open, search and extract archives in a tab. Change 7z, zip, tar, wim, tar.gz, tar.bz2
  and tar.xz archives in **Write** mode.
- **Tables:** open CSV, TSV, XLSX, XLSM, XLS, XLSB, ODS and Parquet files as a table. Change CSV and TSV
  files in **Write** mode.
- **Changelog:** after an update, a tab shows what is new.
- Works on Windows 11, macOS, Linux and WSL, in local and remote windows (SSH, WSL, Dev Containers).
