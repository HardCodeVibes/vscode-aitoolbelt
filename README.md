<p align="center">
  <img src="images/icon-128.png" alt="AI ToolBelt icon" width="128" height="128">
</p>

# AI ToolBelt for Visual Studio Code

Run AI coding agents like [Claude Code](https://code.claude.com/), [opencode](https://opencode.ai/)
and [pi](https://pi.dev/) safely in Docker coding environments, right from VS Code.

## Why AI ToolBelt

### Safe coding environments

![Create a coding environment, select the agents, build it and open an agent](media/demos/create-environment.gif)

_The agent dialog in the GIFs is replayed and shortened. VS Code and AI ToolBelt are real._

One command creates a Docker environment for your agents. The defaults are strict: all Linux
capabilities are dropped, privilege escalation is blocked, and the container sees only the
`workspace` folder. Your logins, settings and tools stay in a Docker volume. The extension never
recreates or removes an existing container.

### AI agents, ready to use

Pick Claude Code, opencode or pi when you create the environment. Open an agent in a terminal with
one command, and update all agents with one more.

### VS Code bridge

![Ask the agent to open a file and to write SQL, then copy the SQL with one click](media/demos/vscode-bridge.gif)

Agents in the container can open files in your VS Code window. Say _"Open README.md in VS Code"_,
and it opens, also as a rendered Markdown preview. It works with several windows at once.

Agents can also open a text in a new editor without a file, with the colors of its language. And they can
offer a text for your clipboard: a small popup asks you, and only your click on **Copy** copies it.

### AI progress

![Follow the tasks of an agent, answer its question and read the handover](media/demos/ai-progress.gif)

See what your agents do, in one place. The robot in the Activity Bar opens cards for the work of all
agents, also those in other windows: the current task, what is left, and who waits for you. One click
brings the right window to the front.

At the end, the agent can write a handover: what is done, what needs your attention, changed files,
decisions and next steps. Ask your agent, for example: _"Report your progress in VS Code, and write a
handover at the end."_

### Remote control

![Start the remote control and allow input, sign in on a phone, read a Markdown file with a diagram, and answer the question of an agent in its live terminal](media/demos/remote-control.gif)

See your VS Code windows on your phone: open tabs with their text, files, live terminals, and the progress of your agents. Run
**AI Tools: Open remote control**, choose who can reach it, set a password and scan the QR code. You can open files and
close tabs, but not edit files.

- **Terminals** show live what your agents and shells do. When you allow input in VS Code, you can also send text and answer the
  questions of an agent, also with pictures. Input is off at first.
- **Scroll up** through up to 5,000 lines. For this, Claude Code starts in its classic view (setting
  `aitoolbelt.claudeCode.classicView`).
- **Markdown files** can be shown as rendered text, with the pictures of your project and Mermaid diagrams.
- **Off by default:** the server runs only after you start it, or with the setting `aitoolbelt.remoteControl.autoStart`.
- **In the local network** it uses HTTPS with a self-signed certificate, so the browser shows a warning on the first visit.
- **Over the internet** it uses the port forwarding of VS Code, which needs a GitHub login.

> A signed-in device can read all open tabs, all files in the folders of your windows, and the terminals that can be shown. With
> input allowed, it can also run commands on your computer. Sign in only on your own devices.
> See [Remote Control](https://github.com/HardCodeVibes/vscode-aitoolbelt/wiki/Remote-Control) for security and limits.

### Kanban boards

![Drag a card on a Kanban board, let the agent add two cards and open one of them](media/demos/boards.gif)

An `.ai-board` file opens as a board: epics, stories, bugs and tasks in four columns. Drag cards,
write comments and link files. Every change is saved at once, and `Ctrl+Z` undoes it until you reload
or close the window. Your agents can read and change the board too, and they need only a few tokens for
it. Say for example _"Plan the checkout as cards on the board"_. The switch **Available to agents**
hides a board from their tools.

> The switch is no protection: when the board is in the workspace folder, an agent can still read and change the file there. See
> [Boards](https://github.com/HardCodeVibes/vscode-aitoolbelt/wiki/Boards).

### Files of open tabs

![Open a board from another folder, let the agent add a card, close the tab and open it again from the warning](media/demos/open-tabs.gif)

Your agents can also use boards, OpenAPI files and API workflows of other folders, while you have them open as tabs. You do
not need to copy these files into the environment. The rights stay the same: a run of a workflow still needs your
click. The agent gets an address, not the place of the file on your computer.

When you close such a tab, a warning says that agents lost the file, and **Open Again** brings it back. To turn this off,
set `aitoolbelt.openTabs.share` to false. Then agents can use only the files of the environment, and there is no warning.

> An open OpenAPI file also shares the files that its `$ref` name, and the workflow file beside it. See
> [Files of open tabs](https://github.com/HardCodeVibes/vscode-aitoolbelt/wiki/VS-Code-Bridge#files-of-open-tabs) for the limits.

### Design mockups

![Compare two login pages, choose one and send the feedback to the agent](media/demos/design-mockups.gif)

Ask your agent for a design, for example _"Show me two ideas for the login page in VS Code"_. Each
HTML mockup opens in its own tab, as smartphone, tablet or desktop, and it can be clickable. Choose
the designs that you like, write comments, and send the feedback to the agent with one click. Export
designs as PNG, SVG, HTML or ZIP, or bring them to Figma.

### Prompt templates

![Fill the form of a prompt template and submit it to the agent](media/demos/prompt-templates.gif)

An `.ai-prompt` file is a Markdown file with placeholders like `${Name:text}`. AI ToolBelt shows a
form for the placeholders and a preview of the final prompt. **Send** pastes the prompt into the
terminal of an agent. **Submit** also presses Enter.

> Scripts in a prompt file run on your computer with your rights. An agent in the container can
> change files in the workspace folder. Approve only files that you trust.

### Send any text

![Select an error in a log file and submit it to the agent](media/demos/send-text.gif)

Right-click in a text editor and open **AI Tools**. **Submit text** pastes your selection (or the
whole text) into an open agent and presses Enter. **Send text** only pastes it.

These two commands are not in the Command Palette. You can set your own keyboard shortcuts for them
in `keybindings.json` (the keys are only a suggestion):

```json
[
  {
    "key": "ctrl+alt+enter",
    "command": "aitoolbelt.submitText",
    "when": "editorTextFocus && aitoolbelt.hasCodingEnvironment"
  },
  {
    "key": "ctrl+alt+s",
    "command": "aitoolbelt.sendText",
    "when": "editorTextFocus && aitoolbelt.hasCodingEnvironment"
  }
]
```

**Pictures:** copy a picture or take a screenshot, click into the terminal of the agent and press `Ctrl+Alt+V` (macOS:
`Cmd+Alt+V`), or run **AI Tools: Paste image into agent**. AI ToolBelt saves the picture in the workspace and pastes its path. This
works only in local windows. On Linux it needs `wl-clipboard` or `xclip`.

### AI apps

![Review an app of the agent, try it, approve it and run it](media/demos/apps.gif)

Build small React apps that run in a VS Code panel. An app is a folder with `view.tsx` (and an
optional `editor.ts`), or one `.ai-app` file. Run **AI Tools: Create app** to start from a working
example, and **AI Tools: Run app** to open one. Your agent can build apps for you too: it sends the
app, you review it (with **Try It**), ask for changes or approve it, and you choose where to save it.
Missed the message? **AI Tools: Show app reviews** lists the reviews that wait for you.
Optional hot reload (setting `aitoolbelt.apps.hotReload`, off by default) reloads an open app when its files change.

> An app runs on your computer with your rights. Run only apps that you trust. AI ToolBelt asks
> before an app runs the first time.

### Coding sessions

![Search the sessions of all agents, mark a favorite and resume it](media/demos/coding-sessions.gif)

See the sessions of all agents in one tab. Search, mark favorites, rename and resume a session in
one click.

### Archives

![Open a ZIP file, change a file in it and save the archive](media/demos/archives.gif)

Click an archive to open it in a tab. Browse its folders, search, open files and extract them, without
another program. It works with every format that 7-Zip can open, also in remote windows.

Each archive opens **Read-only**. In **Write** mode you can add, delete and edit files in 7z, zip,
tar, wim, tar.gz, tar.bz2 and tar.xz archives. Changes go into the archive only when you save, and
you can undo them. See [Archives](https://github.com/HardCodeVibes/vscode-aitoolbelt/wiki/Archives) for
the limits.

### Tables

![Open a CSV file as a table, search a customer, change a cell and save](media/demos/tables.gif)

Open CSV, TSV, XLSX, XLSM, XLS, XLSB, ODS and Parquet files as a clean table. Search and copy,
without another program. Excel, ODS and Parquet files open with one click. CSV and TSV files open as
text, and the button **Open as table** shows the table.

Each table opens **Read-only**. CSV and TSV files can be changed in **Write** mode, and a save changes
only what you changed. All other formats are always read-only. To see the files inside an XLSX or ODS
file, use **Open With...** > **Archive Editor**. See
[Tables](https://github.com/HardCodeVibes/vscode-aitoolbelt/wiki/Tables) for the limits.

### API client

![Open an OpenAPI file as an API client, fill in a request and send it, then upload a photo in a form](media/demos/api-client.gif)

Open an OpenAPI or Swagger file and click **Open as API client**. Pick an endpoint, fill in the request and
send it. The request is plain HTTP text, and older requests stay in a history.

- **Secrets:** `${token:secret}` keeps a value in the secret storage of VS Code, and `${API_TOKEN:dotenv}`
  reads it from a `.env` file beside the OpenAPI file. VS Code asks before a secret goes to a new server.
- **Send files:** `${photo:upload}` sends a file, as a part of a form (`multipart/form-data`) or as the whole body, up to
  50 MB. This also works in workflows.
- **Basic login:** write `user:password` or `${user}:${password:secret}` after `Basic`. AI ToolBelt makes the
  Base64 text.
- **Copy As** copies the request as code in 16 formats, for example cURL, PowerShell, JavaScript and Python.
  Secrets are copied only as names, and files only as paths. Some formats cannot send a form.

The client also builds workflows, see below.

> The history hides the values of secrets, but not new tokens that a server sends. See
> [API Client](https://github.com/HardCodeVibes/vscode-aitoolbelt/wiki/API-Client) for the limits.

### API workflows

![Build a workflow from requests and a script, run it and see the result of each step](media/demos/api-workflows.gif)

Send several requests one after the other, and use the answer of one step in the next. Click **Add to Workflow** in
the API client, add small scripts in TypeScript or Python, and click **Run**. Then you see the result and the debug
data of each step.

- **Scripts run isolated:** they have no files, programs, packages or own network. They send requests only to the
  allowed hosts.
- **Secrets:** a script does not get their values. It only says where a secret goes. Exception: it sees a secret when
  a server repeats it in its answer. Use placeholders: what you type directly into a request or a script is in the
  workflow file.
- **Review:** a workflow from Git or from an agent runs only after you read and approve it.

> An approved script can also change and delete data on the allowed hosts. See
> [API Workflows](https://github.com/HardCodeVibes/vscode-aitoolbelt/wiki/API-Workflows) for the limits.

### API tools for agents

![Review and save a workflow that the agent suggests, allow one run, and the agent reads the result](media/demos/api-agent.gif)

Your agent can read the endpoints of an OpenAPI file in the workspace folder or in an open tab with few tokens, suggest a workflow and ask you for a run. Say for
example _"Read /workspace/docs/shop-api.yaml and suggest a workflow in VS Code that fills a cart"_. You read each suggestion,
then save it, ask for changes or reject it. A run starts only when you click **Run Once**, each time.

You choose if the agent gets the steps of the run, or only if it passed. AI ToolBelt hides known secrets, logins and tokens in
what the agent gets. Missed the message? **AI Tools: Show workflows from agents** lists all that waits for you.

> Hiding has limits, for example for a changed form of a token or an unknown name. When you share the steps, the agent can
> also read the text of files that the workflow uses, so look at the secrets and files on the page before you approve. In a run
> of an agent, `file` and `upload` fields read only files in the workspace folder, and the agent can read all files there itself. See [API Workflows](https://github.com/HardCodeVibes/vscode-aitoolbelt/wiki/API-Workflows#workflows-from-agents).

## Getting started

Requirements:

- [Docker](https://docs.docker.com/get-started/get-docker/) with Docker Compose v2
- Visual Studio Code 1.150 or newer

Install AI ToolBelt from the
[VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=mkloubert.vscode-aitoolbelt). It is also
on [Open VSX](https://open-vsx.org/extension/mkloubert/vscode-aitoolbelt), for editors that use this registry.

Steps:

1. Open the Command Palette (`Ctrl+Shift+P`, on macOS `Cmd+Shift+P`).
2. Run **AI Tools: Create coding environment** and select a folder.
3. Select the agents to install. A new window opens and builds the image.
4. Start the environment when AI ToolBelt asks.
5. Pick an agent or a shell. A terminal opens in the container.

It works on Windows 11, macOS, Linux and WSL, locally and in remote windows (SSH, WSL, Dev
Containers). In a remote window, Docker must run on the remote machine.

## Main commands

| Command                              | What it does                                   |
| ------------------------------------ | ---------------------------------------------- |
| AI Tools: Create coding environment  | Creates and builds a new environment           |
| AI Tools: Open coding environment    | Starts the container and opens an agent        |
| AI Tools: Open coding sessions       | Lists and resumes sessions of all agents       |
| AI Tools: Update coding environment  | Updates the installed agents                   |
| AI Tools: Show AI progress           | Shows the tasks of all agents                  |
| AI Tools: Open remote control        | Shows your windows on your phone               |
| AI Tools: Stop remote control        | Stops the remote control for all windows       |
| AI Tools: Paste image into agent     | Gives the picture of the clipboard to an agent |
| AI Tools: Create board               | Creates a new Kanban board                     |
| AI Tools: Open board                 | Opens a board of a coding environment          |
| AI Tools: Open board as JSON         | Shows a board as text                          |
| AI Tools: Open prompt form           | Fills the placeholders of an `.ai-prompt` file |
| AI Tools: Create app                 | Creates an AI app from a working example       |
| AI Tools: Run app                    | Runs an AI app in a VS Code panel              |
| AI Tools: Show app reviews           | Opens the reviews of apps that agents sent     |
| AI Tools: Open as table              | Shows a CSV or TSV file as a table             |
| AI Tools: Open as text               | Goes back from the table to the text           |
| AI Tools: Open as API client         | Opens an OpenAPI file as an API client         |
| AI Tools: Open API file as text      | Goes back from the API client to the text      |
| AI Tools: Create workflows file      | Creates a file for API workflows               |
| AI Tools: Open workflows as JSON     | Shows a workflows file as text                 |
| AI Tools: Show workflows from agents | Opens suggestions and run requests of agents   |

Also: send text from the editor menu (**AI Tools**), run an app from the Explorer menu
(**Run AI app**), set up or remove the VS Code bridge, and show the changelog.

## Documentation

See the [wiki](https://github.com/HardCodeVibes/vscode-aitoolbelt/wiki) for details:
[Create Coding Environment](https://github.com/HardCodeVibes/vscode-aitoolbelt/wiki/Create-Coding-Environment),
[Open Coding Environment](https://github.com/HardCodeVibes/vscode-aitoolbelt/wiki/Open-Coding-Environment),
[VS Code Bridge](https://github.com/HardCodeVibes/vscode-aitoolbelt/wiki/VS-Code-Bridge),
[AI Progress](https://github.com/HardCodeVibes/vscode-aitoolbelt/wiki/AI-Progress),
[Remote Control](https://github.com/HardCodeVibes/vscode-aitoolbelt/wiki/Remote-Control),
[Boards](https://github.com/HardCodeVibes/vscode-aitoolbelt/wiki/Boards),
[Design Mockups](https://github.com/HardCodeVibes/vscode-aitoolbelt/wiki/Design-Mockups),
[Prompt Templates](https://github.com/HardCodeVibes/vscode-aitoolbelt/wiki/Prompt-Templates),
[Send Text](https://github.com/HardCodeVibes/vscode-aitoolbelt/wiki/Send-Text),
[Apps](https://github.com/HardCodeVibes/vscode-aitoolbelt/wiki/Apps),
[Archives](https://github.com/HardCodeVibes/vscode-aitoolbelt/wiki/Archives),
[Tables](https://github.com/HardCodeVibes/vscode-aitoolbelt/wiki/Tables),
[API Client](https://github.com/HardCodeVibes/vscode-aitoolbelt/wiki/API-Client),
[API Workflows](https://github.com/HardCodeVibes/vscode-aitoolbelt/wiki/API-Workflows),
[Coding Sessions](https://github.com/HardCodeVibes/vscode-aitoolbelt/wiki/Coding-Sessions) and
[Troubleshooting](https://github.com/HardCodeVibes/vscode-aitoolbelt/wiki/Troubleshooting).

## License

[MIT](LICENSE)

The archive editor uses [7-Zip](https://www.7-zip.org/) (as WebAssembly):
7-Zip, Copyright (C) Igor Pavlov, GNU LGPL with unRAR restriction, BSD 3-clause. The license text is
in the file `dist/sevenzip/LICENSE` of the installed extension, and on
[7-zip.org](https://www.7-zip.org/license.txt). The files in `dist/sevenzip/` are not bundled, so you
can replace them.

The license texts of all other packages in the extension are in the file
`dist/THIRD-PARTY-NOTICES.txt` of the installed extension.
