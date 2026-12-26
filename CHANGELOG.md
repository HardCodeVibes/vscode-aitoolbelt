# Changelog

All notable changes to "AI ToolBelt for Visual Studio Code" are in this file.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project uses [Semantic Versioning](https://semver.org/).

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
