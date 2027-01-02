# Changelog

All notable changes to "AI ToolBelt for Visual Studio Code" are in this file.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project uses [Semantic Versioning](https://semver.org/).

## [1.12.0] - 2027-01-02

### Added

- **Tab key in the remote control:** the keys of a terminal on your phone now have **Tab**. In Claude Code, it takes over a suggestion
  without sending it. Then press Enter, or write more and press Send. In other agents and in shells, Tab completes. See
  [Type into a terminal](https://github.com/HardCodeVibes/vscode-aitoolbelt/wiki/Remote-Control#type-into-a-terminal).

## [1.11.0] - 2026-12-31

### Added

- **Setting `aitoolbelt.claudeCode.classicView`** (on): Claude Code starts in its classic view in terminals that AI ToolBelt opens in
  the container. So you can scroll up in the terminal and on the phone. In its fullscreen view, the terminal keeps no old lines, and the
  phone shows only the visible part. See
  [Claude Code: scroll up](https://github.com/HardCodeVibes/vscode-aitoolbelt/wiki/Open-Coding-Environment#claude-code-scroll-up).

### Changed

- **Claude Code can look different:** the classic view can flicker more, and `/tui fullscreen` has no effect while the setting is on.
  Turn the setting off to let Claude Code choose its view. The change works for terminals that you open after the update.
- **Remote control:** the phone shows up to 5,000 lines above the visible part of a terminal, no longer 1,000.

## [1.10.1] - 2026-12-31

### Fixed

- **Closing a terminal** now always ends its agent or shell in the container in the same way as a normal terminal does. In
  containers with a newer Linux, the agent got another signal. An agent whose terminal you closed directly after its start could
  go on.

## [1.10.0] - 2026-12-30

### Added

- **Live terminals in the remote control:** the new area **Terminals** on your phone shows the screen of your agents and the output
  of your shells while they work. Agents and shells that AI ToolBelt opens in the container are shown as on the computer. Other
  shells need the shell integration of VS Code, and their output is shown from the next command on. See
  [Terminals](https://github.com/HardCodeVibes/vscode-aitoolbelt/wiki/Remote-Control#terminals).
- **Answer from your phone:** send text to a terminal, or press Esc, Up, Down, Enter and Ctrl+C. This is **off** until you click
  **Allow Input** on the page "Remote Control" in VS Code. Then each signed-in device can run commands on your computer. The choice
  is saved and holds for all windows. **Turn Off** ends it at once.
- **Pictures for your agents:** **AI Tools: Paste image into agent** (`Ctrl+Alt+V` in the terminal, macOS: `Cmd+Alt+V`) gives the
  picture of your clipboard to an agent in the container. On your phone, **Add picture** sends up to 4 pictures with a message. AI
  ToolBelt saves them in `workspace/.aitools/images` and deletes them after 7 days, when it saves the next one. See
  [Pictures](https://github.com/HardCodeVibes/vscode-aitoolbelt/wiki/Send-Text#pictures).

### Changed

- **Remote control:** terminals are in their own area **Terminals**, no longer in the list of tabs. You can now also close
  terminals of the panel, and terminals that have the same name.
- **Agents and shells in the container are recorded there**, also while the remote control is off, so your phone can show the whole
  screen later. Each recording keeps about the last 16 MB in the folder `/tmp/aitoolbelt-terminals` of the container. Agents in the
  same container can read it. See
  [Recording](https://github.com/HardCodeVibes/vscode-aitoolbelt/wiki/Open-Coding-Environment#recording).
- **Closing a terminal ends its agent or shell in the container.** Before, it went on there without a terminal. A reload of the
  window does not end it. When you close VS Code itself, it may go on.
- **Agents and shells of the container that were open before this update** cannot be shown on the phone. Quit the agent or close
  the shell, then open it again.

## [1.9.0] - 2026-12-30

### Added

- **Markdown preview in the remote control:** the new button at the top of a Markdown file shows the rendered text on your phone:
  headings, tables, task lists, footnotes and code with colors. Another tap shows the source again. The page remembers your choice.
- **Mermaid diagrams** are drawn like on GitHub. A tap opens a diagram on the full screen, where you can make it larger. When a
  diagram has an error, you see the reason and its source.
- **Pictures of your project** are shown in the preview (PNG, JPEG, GIF and WebP). Pictures from the internet are only links, so no
  other server learns what you read.
- **Links in the preview:** a link to a file opens this file in VS Code and on the phone. A link to a heading scrolls to it.

## [1.8.0] - 2026-12-30

### Added

- **Remote control:** a web page for your phone shows all VS Code windows of your computer: open tabs with their text, files, and
  the progress of your agents. You can open files and close tabs. It is off until you run **AI Tools: Open remote control** and
  start it. See [Remote Control](https://github.com/HardCodeVibes/vscode-aitoolbelt/wiki/Remote-Control).
- **Sign in with a QR code:** it works once and for 5 minutes. Or use your user name and a password that you set for the remote
  control. A password is always needed.
- **In the local network** the page uses HTTPS with a self-signed certificate. The browser shows a warning on the first visit, and
  you can compare the fingerprint.
- **Over the internet** the page uses the port forwarding of VS Code, which needs a GitHub login.
- **Safe closing:** the phone asks before it closes a tab. A file with unsaved changes is saved first.
- **AI Tools: Stop remote control** stops it for all windows. The page in VS Code lists the signed-in devices, and you can sign them
  out there.
- **Three settings:** `aitoolbelt.remoteControl.port` (default 21071), `aitoolbelt.remoteControl.https` (on) and
  `aitoolbelt.remoteControl.autoStart` (off).

## [1.7.0] - 2026-12-29

### Added

- **Send files:** `${photo:upload}` sends a file in the API client and in request steps of workflows, as a part of a form
  (`multipart/form-data`) or as the whole body. You choose the file below the request. All files and texts of one body
  together can have 50 MB. See
  [Send files](https://github.com/HardCodeVibes/vscode-aitoolbelt/wiki/API-Client#send-files).
- **Forms as short lines:** with `Content-Type: multipart/form-data`, write one line for each part, like `title=Shoe`. The
  client makes the `multipart` text when it sends, and the editor shows **Sent as multipart**.
- **API client:** a click on an endpoint also fills in forms with files, and endpoints that take one file as the body.
- **Copy As** writes code for forms and files, with the path of the file. Some formats cannot send a form. Their code has a
  comment that says so.
- **Workflows:** the review page and the page of a run request show which steps send a file. Scripts do not get the file.
- **Workflows for agents:** a run that an agent asks for sends only files inside of the `workspace` folder. In the
  requests that the agent can read, a file has only its name and size. When a server sends the content back in its answer, the
  agent can read it there.

### Changed

- **API client and workflows:** a body with `Content-Type: multipart/form-data` and no `boundary` is now read as form lines.
  Before, it was sent as it was written, and servers could not read it. With a `boundary`, nothing changes.

### Fixed

- **API client and workflows:** when a server refuses a big body before it has read all of it, for example with the status 413,
  the client now reads its answer. Before, the answer was often lost, and you saw a network error.

## [1.6.0] - 2026-12-28

### Added

- **Files of open tabs for agents:** your agents can use boards, OpenAPI files and API workflows that you have open as tabs, also
  from folders outside of the coding environment. They have the same rights as before: a workflow is saved and runs only after
  your click. It needs the VS Code bridge. See
  [Files of open tabs](https://github.com/HardCodeVibes/vscode-aitoolbelt/wiki/VS-Code-Bridge#files-of-open-tabs).
- **A warning when agents lose a file:** when you close such a tab, VS Code tells you. **Open Again** brings the file back, and
  **Don't Show Again** turns the warning off.
- **Two settings:** `aitoolbelt.openTabs.share` turns off the files of open tabs, and `aitoolbelt.openTabs.warnOnClose` turns off
  the warning. Both are on by default.
- **Boards:** **Available to agents** and **Send to Agent** also work for boards outside of the coding environment.

### Changed

- **API client:** for an OpenAPI file outside of the folders of the window, `$ref` to other files now works in the folder of the
  file and below.

## [1.5.0] - 2026-12-27

### Added

- **API tools for agents:** your agent can read the endpoints of an OpenAPI file in short form, suggest API workflows and
  ask you for a run. It needs the VS Code bridge. See
  [API Workflows](https://github.com/HardCodeVibes/vscode-aitoolbelt/wiki/API-Workflows#workflows-from-agents).
- **Suggestions:** read each step first. Then click **Approve and Save**, **Request Changes** (with comments, also for single
  steps) or **Reject**. Saving never runs a workflow. The comparison warns you when you never approved the version in the file.
- **Run requests:** the page shows the reason, the hosts, the server and all values. The workflow runs only when you click **Run Once**.
  You choose if the agent gets the steps, or only if the run passed or failed.
- AI ToolBelt hides known secrets, logins and tokens in what the agent gets. This has limits, for example for a changed form of
  a token or an unknown name. The text of files that the workflow uses is not hidden: look at the
  secrets and files on the page before you approve. The wiki has more about this.
- A run that an agent asks for reads only files inside of the `workspace` folder.
- **AI Tools: Show workflows from agents** lists all suggestions and run requests that wait for you.
- **API client:** workflow files in `.aitools/api` that belong to the open OpenAPI file are below **Linked Files**.
- The list of runs shows which agent asked for a run.

## [1.4.1] - 2026-12-27

### Fixed

- **API workflows:** Python scripts read long texts fast. An answer with one text of 5 MB took more than 10 seconds,
  and could reach the time limit of the step. Now it takes less than one second.

## [1.4.0] - 2026-12-27

### Added

- **API workflows:** send several requests one after the other, and use the answer of one step in the next. In the
  API client, click **Add to Workflow**, or run **AI Tools: Create workflows file**. See
  [API Workflows](https://github.com/HardCodeVibes/vscode-aitoolbelt/wiki/API-Workflows).
- **Small scripts as steps**, in TypeScript or Python. They can read earlier answers, check them and send requests.
  They run isolated: without your files, programs and packages.
- **Results of each step:** after a run, see the response, the result, the debug data and the log. Older runs are
  stored, and you can save a run as JSON.
- **Review before the first run:** a workflow from Git or from an agent runs only after you read and approve it. The
  same is true after a change outside of the view, or when it would call a new host.
- Scripts never get the values of your secrets. They only say where a secret goes. A script can see a secret only
  when a server repeats it in its answer.
- Workflows are in a file `.http-workflows` beside the OpenAPI file. It has only the names of `secret`, `dotenv` and
  `env` placeholders, not their values. What you type directly into a request or a script is in the file, so use a
  placeholder for each secret before you commit it to Git. **AI Tools: Open workflows as JSON** shows it as text.
- **Open VSX:** AI ToolBelt is also on [Open VSX](https://open-vsx.org/extension/mkloubert/vscode-aitoolbelt), for
  editors that use this registry.

## [1.3.0] - 2026-12-27

### Added

- **Text for your clipboard:** agents can offer you a finished text, for example a command or a commit
  message. A small popup shows the start of the text. Click **Copy** to copy it, or **Show Text** to read all of
  it first. Nothing is copied without your click.
- **Editor without a file:** agents can open a text in a new editor, with the colors of its language. Nothing is
  saved until you save it.
- Both need the VS Code bridge. See
  [VS Code Bridge](https://github.com/HardCodeVibes/vscode-aitoolbelt/wiki/VS-Code-Bridge).

### Fixed

- API client: a request that you cancel at once leaves no open connection behind.

## [1.2.0] - 2026-12-27

### Added

- **API client:** open an OpenAPI or Swagger file (JSON or YAML) and click **Open as API client**. Pick an
  endpoint, fill in the request, send it and read the response. The OpenAPI file is never changed. See
  [API Client](https://github.com/HardCodeVibes/vscode-aitoolbelt/wiki/API-Client).
- The request is plain HTTP text with the placeholders of prompt templates. The new type
  `${token:secret}` keeps a value in the secret storage of VS Code.
- `${API_TOKEN:dotenv}` reads a value from a `.env` file beside the OpenAPI file. Choose between files like
  `.env` and `.env.staging`.
- **Basic login:** write `user:password` or `${user}:${password:secret}` after `Basic`. AI ToolBelt makes the
  Base64 text.
- VS Code asks before a secret goes to a server for the first time.
- **History:** open older requests with their responses, use them again, or save a response to a file.
- **Copy As:** copy a request as code in 16 formats, for example cURL, PowerShell, JavaScript, Python, C# and
  Java. Secrets are copied only as names.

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
