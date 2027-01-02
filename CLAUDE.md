# CLAUDE.md: Project Rules for AI ToolBelt for Visual Studio Code

This file is the single source of truth for every AI coding agent and LLM that works on this
repository (Claude Code, opencode, pi, Codex, Copilot and others). `AGENTS.md` only points here.

**MUST** and **NEVER** are strict rules. **SHOULD** is the default: you may break it only if you
have a clear reason, and you MUST say so in your final summary.

These rules can change. If a rule blocks good work, or is wrong or out of date, do not quietly
ignore it: tell the user and suggest a change to this file. Change this file only when the user
agrees or asks for it.

---

## 1. The project

| Item          | Value                                                       |
| ------------- | ----------------------------------------------------------- |
| Internal name | `vscode-aitoolbelt`                                         |
| Short name    | AI ToolBelt                                                 |
| Long name     | AI ToolBelt for Visual Studio Code                          |
| Publisher     | `mkloubert` (Visual Studio Marketplace, Open VSX)           |
| Repository    | https://github.com/HardCodeVibes/vscode-aitoolbelt          |
| License       | MIT, see `LICENSE`                                          |
| Icon source   | `app-icon.png` (1024 x 1024), the only source of all icons  |
|               | Exceptions, by hand: `resources/ai-prompt.svg` (file icon), |
|               | `resources/ai-progress.svg` (icon in the Activity Bar)      |

The extension helps developers work with AI coding agents. Supported agents today:
Claude Code (`claude`), opencode (`opencode`) and pi (`pi`).

It also has an archive editor: a custom editor for archives. It has no command.
It also has a table editor: custom editors for table files. Only CSV and TSV have commands.
It also has Kanban boards: a custom editor for `.ai-board` files, three commands and four MCP tools.
It also has an API client: a custom editor for OpenAPI files (JSON, YAML) and two commands.
It also has API workflows: a mode of the API client, a custom editor for `.http-workflows` files and two commands.
It also has API tools for agents: six MCP tools, pages for suggestions and run requests, and one command.
It also has a remote control: a web page for phones that shows all VS Code windows of a computer and their terminals, a page in VS Code and two commands.

### Features

| Command (Command Palette)            | ID                                   |
| ------------------------------------ | ------------------------------------ |
| AI Tools: Create coding environment  | `aitoolbelt.createCodingEnvironment` |
| AI Tools: Open coding environment    | `aitoolbelt.openCodingEnvironment`   |
| AI Tools: Open coding sessions       | `aitoolbelt.openCodingSessions`      |
| AI Tools: Update coding environment  | `aitoolbelt.updateCodingEnvironment` |
| AI Tools: Set up VS Code bridge      | `aitoolbelt.setUpBridge`             |
| AI Tools: Remove VS Code bridge      | `aitoolbelt.removeBridge`            |
| AI Tools: Show changelog             | `aitoolbelt.showChangelog`           |
| AI Tools: Open prompt form           | `aitoolbelt.openPromptForm`          |
| AI Tools: Open prompt text           | `aitoolbelt.openPromptText`          |
| AI Tools: Submit text (editor menu)  | `aitoolbelt.submitText`              |
| AI Tools: Send text (editor menu)    | `aitoolbelt.sendText`                |
| AI Tools: Paste image into agent     | `aitoolbelt.pasteImage`              |
| AI Tools: Create app                 | `aitoolbelt.createApp`               |
| AI Tools: Run app                    | `aitoolbelt.runApp`                  |
| AI Tools: Run AI app (Explorer)      | `aitoolbelt.runAiApp`                |
| AI Tools: Show app reviews           | `aitoolbelt.showAppReviews`          |
| AI Tools: Open as table              | `aitoolbelt.openAsTable`             |
| AI Tools: Open as text               | `aitoolbelt.openTableAsText`         |
| AI Tools: Show AI progress           | `aitoolbelt.showProgress`            |
| AI Tools: Open handover              | `aitoolbelt.openHandover`            |
| AI Tools: Open handover as JSON      | `aitoolbelt.openHandoverAsJson`      |
| AI Tools: Create board               | `aitoolbelt.createBoard`             |
| AI Tools: Open board                 | `aitoolbelt.openBoard`               |
| AI Tools: Open board as JSON         | `aitoolbelt.openBoardAsJson`         |
| AI Tools: Open as API client         | `aitoolbelt.openApiClient`           |
| AI Tools: Open API file as text      | `aitoolbelt.openApiFileAsText`       |
| AI Tools: Create workflows file      | `aitoolbelt.createWorkflowsFile`     |
| AI Tools: Open workflows as JSON     | `aitoolbelt.openWorkflowsAsJson`     |
| AI Tools: Show workflows from agents | `aitoolbelt.showWorkflowReviews`     |
| AI Tools: Open remote control        | `aitoolbelt.openRemoteControl`       |
| AI Tools: Stop remote control        | `aitoolbelt.stopRemoteControl`       |

Update this table, `README.md`, `CHANGELOG.md` and the wiki when you add or change a feature. Check the
website too (section 8, "The website").

---

## 2. Hard rules (always)

1. **Language.** All UI text, code, comments, commit-style messages, docs and the wiki MUST be
   in **Simple English**: short sentences, common words, active voice, no idioms.
   The user may write to you in another language. Answer the user in their language, but write
   all project content in Simple English.
2. **Git is read-only for you.** You MAY run reading git commands (`status`, `diff`, `log`,
   `show`, `blame`, `branch --list`, ...). You MUST NEVER run a git command that writes, in this
   repository or in `.wiki/`. That includes `add`, `commit`, `push`, `pull`, `fetch`, `merge`,
   `rebase`, `checkout`/`switch`, `reset`, `restore`, `stash`, `tag`, `clean`, `rm`, `mv`,
   `cherry-pick` and `config`. The user does all of these.
3. **License header.** Every source file that we write MUST start with exactly this header.
   `test/licenseHeader.test.ts` checks it.

   ```ts
   // Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
   // Licensed under the MIT License. See LICENSE in the project root for details.
   // SPDX-License-Identifier: MIT
   ```

   Shell scripts use the same three lines with `# ` instead of `// `, directly after the shebang.
   Do not change the year in existing files. New files use the same header text.
   Files that are not code (JSON, Markdown, YAML, images) do not get a header.

4. **Command names.** Every command title in the Command Palette MUST start with `AI Tools: `.
   Do this with `"category": "%command.category%"` (value `AI Tools`) in `package.json`, not in
   the title itself. Every command ID MUST start with `aitoolbelt.`. Every setting, context key,
   view ID and `globalState` key MUST also start with `aitoolbelt.`.
5. **Dependencies are exactly pinned and up to date.**
   - Every npm package MUST be the newest version, pinned exactly (`"1.2.3"`, never `^` or `~`).
     `.npmrc` has `save-exact=true`.
   - Every GitHub Action MUST be the newest release, pinned to the full commit SHA with the
     version as a comment: `uses: actions/checkout@<sha> # v7.0.1`.
   - Check the newest version with `npm view <pkg> version`, or with the GitHub API for actions.
   - If the newest version cannot be used (peer dependency conflict, bug, breaking change),
     you MUST NOT choose an older version yourself. Stop and ask the user. Write the decision
     into section 9 ("Version exceptions").
6. **Every platform, local and remote.** Every feature MUST work on Windows 11, macOS, Linux and
   WSL (main focus: Ubuntu / Debian), in local windows and in remote windows (SSH, WSL, Dev
   Containers). If that is not possible, stop and ask the user how to solve it.
   See section 5 for how.
7. **WebViews use React.** Every WebView UI MUST be written in React with TypeScript (`.tsx`).
   Use the VS Code theme CSS variables (`--vscode-*`) and codicons, so it looks like VS Code.
8. **UI and UX.** UI MUST be simple, clean and feel like current VS Code. Prefer native UI
   (Quick Pick, Input Box, notifications, modal dialogs, progress, tree views) over WebViews.
   Use title case for dialog titles and buttons. Never block the user without a way to cancel.
9. **Keep the wiki and the website current.** See section 8.
10. **Show your progress in VS Code.** When you work on a task with several phases, and the MCP tools of the
    VS Code bridge are available, you MUST show the phases with `vscode_open_progress`,
    `vscode_update_progress` and `vscode_close_progress`. Update the progress when a phase starts, ends or
    waits for the user. If the tools are not available, go on without them.

---

## 3. Your environment

Before you start, check if you run inside a container:

```sh
test -f /.dockerenv && echo docker; echo "DEVCONTAINER=$DEVCONTAINER"
```

- **In a container:** you MAY install every tool that you are missing, as your own user,
  without asking (for example into `~/.local/bin`, `~/.docker/cli-plugins`, or with
  `npm install -g` when the npm prefix is writable). Do not use `sudo`.
- **Not in a container:** ask the user before you install anything outside this repository.

Use the machine well. Check `nproc` and `free -g` and run independent work in parallel
(for example typecheck, lint and test at the same time, or parallel subagents for independent
tasks). Do not start more parallel jobs than there are CPUs.

Useful tools that are not always there:

- `docker` CLI and the `docker compose` plugin: `docker compose config -q` checks a compose file
  without a Docker daemon.
- ImageMagick (`convert` / `magick`): needed by `npm run icons` and `npm run website:stills`.

---

## 4. Commands

| Task                                         | Command                  |
| -------------------------------------------- | ------------------------ |
| Install dependencies                         | `npm ci`                 |
| Build (development, with source map)         | `npm run build`          |
| Build on change                              | `npm run watch`          |
| Type check                                   | `npm run typecheck`      |
| Lint                                         | `npm run lint`           |
| Format all files                             | `npm run format`         |
| Unit tests                                   | `npm test`               |
| **All checks (MUST pass before you finish)** | `npm run check`          |
| Create the `.vsix` file in `dist/`           | `npm run package`        |
| Create all icons from `app-icon.png`         | `npm run icons`          |
| Build the website into `dist/website/`       | `npm run website`        |
| Make the still pictures of the website       | `npm run website:stills` |
| Install the tools for the demo GIFs          | `npm run demos:setup`    |
| Record demo GIFs (all, or `-- <id> ...`)     | `npm run demos`          |
| Make the overview GIF from the recordings    | `npm run demos:overview` |
| Debug in VS Code                             | F5 ("Run Extension")     |

Definition of done for every change:

1. `npm run check` passes (typecheck, lint, format check, tests).
2. `npm run build` passes.
3. New logic has tests. Bug fixes have a test that failed before the fix.
4. `README.md`, `CHANGELOG.md` (a new version, see section 7) and the wiki are updated. The website is
   checked, and updated if needed (see section 8, "The website").
5. The demo GIF of the feature is new or recorded again (see section 8, "Demo GIFs").
6. Your final summary says what you could NOT test (for example: no Docker daemon, no VS Code UI).

---

## 5. Architecture and code rules

### Structure

```text
src/
  extension.ts                 activate(): registers commands, resumes pending work
  commands/                    one file per command; thin: UI flow only
  environment/                 coding environment feature
    agents.ts                  list of AI agents (add new agents here)
    resources.ts               pure: CPU/memory/platform values
    templates.ts               pure: content of all generated files
    compose.ts                 pure: reads Docker Compose output, decides the start action
    detection.ts               finds coding environments, sets the context key
    dockerDaemon.ts            checks Docker and starts it (after asking)
    state.ts                   globalState / workspaceState access
    setupFlow.ts               build -> start -> open, in the new window
    openFlow.ts                start (never recreate) -> pick agent -> recorded terminal
    update.ts                  pure: version parsing and update summary
    updateFlow.ts              start (never recreate) -> update each installed agent
    agentPaths.ts              pure: folders below /workspace that agents use
    agentFiles.ts              finds files below .aitools for agents, real path checks (boards, workflows)
  changelog/                   changelog view
    changelog.ts               pure: reads CHANGELOG.md, compares versions, decides on start
    protocol.ts                pure: messages and texts of the Changelog WebView
    changelogPanel.ts          the WebView panel
    onStart.ts                 opens the panel once after an update
  bridge/                      VS Code bridge (MCP): agents in the container use this window
    protocol.ts                pure: registration file, private API types, window choice
    tools.ts                   pure: MCP tool definitions (vscode_*), argument and path checks
    httpApi.ts                 HTTP server of the window (token, /v1/tools, /v1/call), no vscode
    bindAddress.ts             pure: where the server listens (never all interfaces)
    agentConfig.ts             pure: add / remove commands of the MCP server per agent
    bridgeMain.ts              entry of dist/bridge.js = workspace/.aitools/bridge/mcp.js
    bridgeManager.ts           server per window, registrations, heartbeat
    checks.ts                  pure: checks for the arguments of tools (texts, addresses)
    openFile.ts                tool vscode_open_file (VS Code API)
    textTools.ts               pure: tools for text without a file: definitions, checks, texts
    textToolCalls.ts           clipboard popup, languages, editor without a file (VS Code API)
    callWindow.ts              pure: limit of calls in a time
    callLimits.ts              pure: loop limits of the tools for boards, APIs and workflows
    agentSetup.ts              ask once, set up and remove the agent entries
  prompts/                     prompt templates (.ai-prompt) feature
    template.ts                pure: parse, validate and render placeholders
    paths.ts                   pure: host, relative and container paths, inside checks
    resolver.ts                values of the fields for the form and the prompt, files of "upload" fields
    cleanText.ts               pure: clean text, text that an agent can run as a shell command (the phone uses it too)
    send.ts                    pure: paste sequences, agent of a terminal, target choice
    rawText.ts                 pure: text of an editor for Submit text / Send text
    completion.ts              pure: completion sites, hover text, problems
    protocol.ts                pure: WebView messages and PROMPT_STRINGS
    messages.ts, translate.ts  ids and texts of messages for the user (pure), their translation
    scriptRunner.ts            loads scripts with sucrase and an own require (no vscode)
    promptState.ts             field values and script approval in workspaceState
    fieldSession.ts            fields, values and scripts, shared by the form, the API client and workflows
    promptEditor.ts            the form (CustomTextEditorProvider)
    targets.ts                 agent terminals, Quick Pick, paste into the terminal
    languageFeatures.ts        completion, hover and diagnostics
  apps/                        AI apps feature (folder or .ai-app: view.tsx + editor.ts)
    manifest.ts                pure: reads .manifest (JSON5), names of the app files
    discovery.ts               pure: base folders where apps live (also Windows paths)
    contentHash.ts             pure: SHA-256 hash of the files of an app
    aiAppZip.ts                pure: checks, packs and unpacks .ai-app files (ZIP, fflate)
    approval.ts                pure: approval per app and content hash
    dependencies.ts            pure: do the packages need an install, where do they come from
    packageManager.ts          pure: choice of npm / pnpm / yarn / bun, install arguments
    dispatch.ts                pure: hands view messages to editor.ts, reports errors
    panelHtml.ts               pure: HTML and CSP of an app WebView
    protocol.ts                pure: messages between the extension and the app WebView
    scaffold.ts                pure: name check and files of the example app (Create app)
    reviewStore.ts             pure: reviews, rounds and all loop limits
    reviewProtocol.ts          pure: messages and texts of the review panel
    feedback.ts                pure: texts that the agent gets (terminal and tool)
    appDocumentation.md        the text of the tool vscode_get_app_documentation
    appFiles.ts                lists the files of an app, hash, limits (node:fs)
    appCache.ts                caches in globalStorage: apps, deps, bundles, 30-day cleanup
    packageInstall.ts          runs the package manager (no shell, --ignore-scripts)
    editorHost.ts              loads editor.ts with the sucrase loader (no vscode)
    appRegistry.ts             finds apps, sets the context key aitoolbelt.appFolders
    appPanel.ts                the WebView panel of a running app
    runFlow.ts                 run: trust -> files -> approval -> packages -> bundle -> panel
    submission.ts              reads an app of an agent and writes the snapshot (node:fs)
    agentTools.ts              the three MCP tools for apps (the answers of the bridge)
    reviewPanel.ts             review notification, panel, Try It, result to the agent
    hotReload.ts               pure: reload action per change, loop guard (5 reloads in 10 s)
    agentWritable.ts           can an agent change the app? (docker-compose.yaml + workspace/)
    requireCache.ts            clears the Node.js require cache of the node_modules of an app
    saveApp.ts                 saves an approved app as folder or .ai-app (node:fs)
    bundler/                   bundles view.tsx with esbuild-wasm in a Worker
      core.ts                  pure: build call with injected esbuild and fs (tests use it)
      plugin.ts                pure: esbuild plugin (virtual modules, import fence, assets)
      resolve.ts               pure: Node.js-like resolution for the browser
      worker.ts                entry of dist/appBundler.js (worker_threads, node:fs)
      client.ts                talks to the Worker, replaces a stuck Worker
  mockups/                     design mockups feature (tool vscode_show_design_mockups)
    devices.ts                 pure: devices and their sizes
    sets.ts                    pure: designs of a call, choices, comments, revisions
    callLimit.ts               pure: loop guard (5 calls in a row, 30 minutes)
    html.ts                    pure: puts CSP and runtime into a mockup, finds blocked addresses
    files.ts                   pure: folder of the mockups, path check with symbolic links
    texts.ts                   pure: texts that the agent gets (tool answers and terminal)
    exportFiles.ts             pure: file names, PNG check, ZIP content
    protocol.ts                pure: messages and texts of the mockup WebView
    panelHtml.ts               pure: HTML and CSP of the panel (exception, see section 9)
    mockupPanels.ts            one WebView panel per design
    saveExports.ts             save dialog and messages of the exports
    showMockups.ts             the tool: checks, tabs, feedback, Figma, mockups folder
  progress/                    AI Progress feature (tools vscode_*_progress, view in the sidebar)
    types.ts                   pure: types and limits of a progress
    tools.ts, args.ts          pure: the four tool definitions, checks of their arguments
    model.ts                   pure: open, update, close, status, limits, reading a file of the store
    texts.ts                   pure: answers for the agent
    viewModel.ts, protocol.ts  pure: cards of the view, messages and texts of the WebView
    store.ts                   one file per progress in globalStorage, watched by all windows
    progressTools.ts           the tools: trust, order of the calls, limits, handover
    windowFocus.ts             brings the window or the terminal of an agent to the front
    progressView.ts            WebView view, number on the icon, status bar item
  remote/                      remote control: web page for phones, one server per computer
    types.ts, protocol.ts      pure: types and limits; messages and texts of both pages
    election.ts, addresses.ts, paths.ts, cards.ts
                               pure: who is the host, network addresses, path rules, progress cards
    access.ts, password.ts     sessions, codes, wrong tries, host and origin, hash (no vscode)
    certificate.ts, listener.ts, qrCode.ts
                               certificate, HTTP and HTTPS on one port, QR code (no vscode)
    remoteProblem.ts, errorText.ts
                               problems of the modules without vscode (pure), their texts for the user
    store.ts                   state, windows, sessions, codes and the switch for input as files, lock files (node:fs)
    messages.ts, windowApi.ts  checks of requests, internal API between the windows (no vscode)
    hostApi.ts                 public API of the host: page, login, windows, events (no vscode)
    tabs.ts, files.ts          tabs without terminals, text and close; browse, find and open files; pictures and links of a Markdown tab
    remoteManager.ts           start, stop, takeover, network address, status bar
    questions.ts, tunnel.ts    native questions, port forwarding of VS Code
    remotePanel.ts             page "Remote Control" in VS Code
  terminals/                   terminals for the remote control: recording, screen, input
    record.ts                  pure: command that records a terminal in the container, quoting for sh
    timing.ts                  pure: sizes from the timing file of `script`
    followerMain.ts            entry of dist/follower.js, runs IN the container (node built-ins only): sends a recording
    follow.ts, recorded.ts     starts and ends the follower, screen of one recording (no vscode)
    endRecording.ts            ends the program of a closed terminal in the container (no vscode)
    screen.ts                  terminal emulator to numbered lines with styles (no vscode)
    input.ts, throttle.ts      pure: codes of keys and text, agent of a command line; at most 5 events per second
    shells.ts                  output of commands with shell integration, as a screen
    watch.ts                   which command runs in each shell (always on, also without the remote control)
    remember.ts                recording of each terminal in workspaceState, for a reload of the window
    openTerminal.ts, registry.ts
                               one terminal: view, screen, input, close; all terminals of the window
  images/                      pictures for agents: from the clipboard and from the phone
    format.ts                  pure: PNG or JPEG by the first bytes, names, limits (the phone uses it too)
    base64.ts                  pictures in the messages of the remote control, strict check (no vscode)
    saveImage.ts               saves in workspace/.aitools/images, removes own old pictures (node:fs)
    clipboard.ts               reads the clipboard with osascript, PowerShell, wl-paste or xclip (no vscode)
  boards/                      Kanban boards (.ai-board, tools vscode_*_board*)
    types.ts                   pure: types, limits and labels (imports nothing)
    format.ts, jsonLoss.ts     pure: read, check and write the JSON, smallest text change
    tree.ts, revision.ts       pure: parents, rows, moves; short hashes of cards and board
    operations.ts, operationArgs.ts
                               pure: all changes and their rules, checks of one operation
    links.ts, linkKind.ts      pure: links in Markdown, names of copied files
    tools.ts, toolArgs.ts, toolTexts.ts
                               the four tools: definitions, arguments, answers
    protocol.ts, cardDraft.ts  pure: messages and texts of the view, unsaved text of the dialog
    problemTexts.ts, userText.ts, saveOutcome.ts
                               texts for the user, result of a save
    boardFiles.ts              finds boards, copies files
    boardImages.ts             reads the images of a tab: one after the other, with limits
    boardService.ts            the only code that writes a board
    boardTools.ts              runs the tools for the bridge
    boardEditor.ts             custom editor
    author.ts                  name of the user for cards (Git, else login)
  openTabs/                    files of open tabs for agents (boards, OpenAPI files, workflows)
    address.ts, tabIds.ts      pure: addresses (/vscode-tabs/<id>/<name>), kinds and ids of files
    sharedFiles.ts             open tabs, path checks, from an address to a file and back
    closedTabs.ts              pure: which tabs were closed between two looks
    closeWarning.ts            warning when agents lose a file
  handovers/                   handover files (.ai-handover)
    types.ts, format.ts        pure: file format, checks, file names
    protocol.ts                pure: messages and texts of the view, text for the agent
    handoverFiles.ts           writes a new file, never overwrites one
    handoverEditor.ts          read-only custom editor
  archives/                    archive editor feature (7-Zip as WebAssembly)
    types.ts                   types of the extension and the WebView (imports nothing)
    formats.ts                 pure: endings, types, what can be written and why not
    listing.ts                 pure: reads the output of `7z l -slt`
    model.ts                   pure: entries, unsaved changes, undo steps, folder view, search
    commands.ts                pure: 7-Zip job of each operation, names in list files
    safePaths.ts, links.ts     pure: name and link checks
    extractPlan.ts             pure: what extract may write
    saveCheck.ts               pure: what must be in the archive after a save
    protocol.ts, texts.ts      pure: messages and texts of the view, texts for the user
    archiveUri.ts, archiveView.ts, visibleText.ts, l10n.ts
                               pure: addresses, view data, safe names, l10n type
    engine/                    one Worker per 7-Zip job: worker.ts (entry of
                               dist/archiveWorker.js), core.ts, client.ts, types of sevenzip-wasm
    reader.ts, tar.ts          open and list an archive, what a change would break in a tar
    addSources.ts              finds and copies the files that the user adds
    extract.ts, extractTarget.ts  extract into a folder of the user (node:fs)
    save.ts, saveCopies.ts     safe save on a copy, then one rename (node:fs)
    storage.ts                 work folders and hot exit backups in globalStorage
    archiveDocument.ts         one open archive: entries, changes, mode (no vscode)
    editorDirtyState.ts, workQueue.ts
                               unsaved state of VS Code, order of reads and writes (no vscode)
    archiveEditor.ts           custom editors, hot exit, file watchers
    archivePanel.ts, dialogs.ts  WebView of one tab, questions and progress
    archiveRenames.ts, archiveTabs.ts, archivePlaces.ts
                               renamed archives, open tabs, which addresses may open
    archiveFileSystem.ts       FileSystemProvider of `aitoolbelt-archive`
  tables/                      table editor feature (CSV, TSV, Excel, ODS, Parquet)
    types.ts, limits.ts, formats.ts
                               pure: shared types, limits, endings
    cellText.ts                pure: shown text of a value
    csv/parse.ts               pure: delimiter, cells and their places
    csv/edit.ts, clipboard.ts  pure: text changes of an edit, copy and paste text
    csv/checks.ts, marks.ts    pure: may the file be changed, marks of changed cells
    csv/csvSource.ts           pure: the rows of a parsed text
    read/                      limits and readers of all other formats (only read),
                               worker.ts (entry of dist/tableWorker.js), client.ts
    protocol.ts, tableView.ts, texts.ts
                               pure: messages, state of a tab (sheet, search, rows), texts
    tablePanel.ts              WebView of one tab, checks its messages
    tableEditor.ts             read-only editor, registers both editors
    csvEditor.ts               editor of CSV and TSV (CustomTextEditorProvider)
    csvFileCheck.ts, csvSaveWatch.ts, csvApply.ts
                               its parts: may the file be changed, did a save change more, edits
  api/                         API client for OpenAPI files
    types.ts                   types and limits (imports nothing)
    detect.ts                  pure: does a text look like OpenAPI?
    openapi.ts, parse.ts, data.ts, refs.ts
                               pure: reads a file, resolves $ref, with limits
    sample.ts, fill.ts         pure: example values, request text of an endpoint
    httpText.ts, pieces.ts, basicAuth.ts, build.ts
                               pure: request text and values become a request
    multipart.ts, requestBody.ts
                               pure: form lines, multipart bytes, body of a request (text, form or file)
    uploads.ts                 reads the files of a request right before it is built (no vscode)
    copyAs/                    pure: a request as code, one file per tool or language
    hidden.ts, findValue.ts, mask.ts
                               pure: which texts are secret, find and replace them
    responseView.ts, entryView.ts
                               pure: charset, shown text, saved files, entry for the view
    requestFields.ts, sendFlow.ts
                               fields of a request, steps of a send and their order (no vscode)
    dotenv.ts, dotenvFiles.ts  reads .env files beside the OpenAPI file
    protocol.ts, texts.ts      pure: messages and texts of the view, texts for the user
    send.ts                    sends with node:http(s), redirects, limits (no vscode)
    historyStore.ts, secretStore.ts, apiState.ts
                               history in globalStorage, SecretStorage, draft in workspaceState
    realFiles.ts, refSources.ts  real path checks, files of a $ref and their watchers
    apiEditor.ts, entryActions.ts, dialogs.ts
                               custom editor, actions of a history entry, messages
    openApiContext.ts          context key aitoolbelt.isOpenApi
    messageChecks.ts           pure: checks of the messages of the client and of its workflows
    places.ts, responseActions.ts, secretQuestion.ts
                               environment of a file, save a response, question before a secret is sent
    schemaText.ts, endpointText.ts
                               pure: types and endpoints in short form for agents
    agentEndpoints.ts, agentApiFiles.ts
                               tool vscode_get_api_endpoints, OpenAPI files and workflow paths for agents
  workflows/                   API workflows (.http-workflows)
    types.ts, format.ts        pure: file format, limits, checks
    operations.ts, hosts.ts, workflowFields.ts
                               pure: changes of a file, allowed hosts, fields of a workflow
    runner.ts                  pure: runs the steps; sender, engine and questions are passed in
    scriptCalls.ts, scriptRequest.ts, secretMarkers.ts, runMask.ts
                               pure: calls of a script, its requests, markers of secrets, hides secrets
    approval.ts, review*.ts    approval of a workflow, page that shows it before the first run
    runStore.ts                runs in globalStorage
    workflowService.ts         the only code that writes a workflow file
    workflowSession.ts         one open file, shared by the API client and the own editor
    workflowEditor.ts          custom editor
    runPreparation.ts, runExecution.ts, runOpener.ts
                               check, run and open a workflow, shared by the view and the run requests
    reviewTab.ts, reviewTarget.ts
                               tab of a review page, the file that it shows
    linkedFiles.ts             other workflow files of an OpenAPI file, for the API client
    agent/                     the tools for agents
      tools.ts, toolArgs.ts, toolTexts.ts, runText.ts
                               pure: definitions, arguments, all texts for agents
      workflowDocumentation.md the text of the tool vscode_get_workflow_documentation
      workflowTools.ts, workflowFiles.ts, limitedRead.ts
                               runs the tools, finds the files, limits of reading
      secretNames.ts, secretFields.ts, agentMask.ts, maskedRun.ts
                               pure: what is hidden from agents, the masked copy of a run
      suggestionStore.ts, runRequestStore.ts
                               pure: suggestions, run requests and all loop limits
      suggestionPage.ts, runRequestPage.ts, runRequestPages.ts, agentUi.ts
                               pages, messages, list, result to the agent
    engine/                    scripts in a Worker: worker.ts (entry of dist/scriptWorker.mjs),
                               QuickJS, MicroPython and its locks, client.ts
  sessions/                    coding sessions feature
    collector.ts               runs IN the container (node built-ins only): reads sessions
    collectorMain.ts           entry of dist/collector.js (sent to `node -` on stdin)
    model.ts                   pure: types, sort, filter, resume command (no node, no vscode)
    protocol.ts                pure: messages between extension and WebView
    settings.ts                pure: titles and favorites in settings.user.json
    sessionsPanel.ts           the WebView panel (loads, saves, resumes)
  webview/                     React WebViews (browser code, own tsconfig.json)
    sessions/                  "Coding Sessions" UI
    changelog/                 "Changelog" UI (react-markdown, no raw HTML)
    prompt/                    "Prompt form" UI
    apps/                      shared runtime of running apps (React, virtual modules, base.css)
    review/                    "Review" UI of apps that agents submitted
    mockups/                   "Design Mockup" UI, runtime and export code inside the mockup frame
    archive/                   "Archive Editor" UI (list, path bar, password, Add menu)
    table/                     "Table Editor" UI (grid, toolbar, sheets, cell editor)
    progress/                  "AI Progress" UI (cards)
    handover/                  "Handover" UI
    remote/                    "Remote Control" UI in VS Code
    phone/                     page of the remote control in a browser, own style, built to dist/remote/,
                               with the preview of Markdown files (react-markdown, mermaid) and live terminals
    board/                     "Board" UI (rows, cards, dialog, drag and drop)
    api/                       "API Client" UI (endpoints, request, fields, response, history)
      workflows/               UI of the workflows, also in the editor "API Workflows"
    workflowReview/            "Workflow Review" UI, also "Workflow Suggestion" and "Run Request"
    shared/                    code editor (CodeMirror), colors of HTTP text, typed values
    StatusIcon.tsx             status icon, used by both
  utils/                       small helpers (docker, exec, tasks, folders, sizes, WebView HTML)
syntaxes/                      TextMate grammars of .ai-prompt files
language-configuration.json    brackets and auto-closing of .ai-prompt files
licenses/                      license texts that npm packages do not have in their folders
test/                          Vitest unit tests (*.test.ts) for pure modules
  webview/                     React tests (*.test.tsx, happy-dom)
scripts/                       build helper scripts
  build/notices.ts             makes the text of dist/THIRD-PARTY-NOTICES.txt
  build/scriptWorker.ts        packages and files of both script engines
  build/remotePage.ts          build options and fonts of dist/remote/
  build/follower.ts            build options of dist/follower.js
  demos/                       records the demo GIFs (see section 8, "Demo GIFs")
    overview.ts                makes overview.gif from the last recordings
    demos.json                 list of the demos and what they cover, exceptions, pending recordings
    scenes/                    one file per demo: what happens in the GIF
    fixtures/                  sample files of the demos
    fake/docker.ts, agent.ts   fake "docker", and the replayed agent that it starts
    lib/                       tools, VS Code server, pointer, recording, GIF, checks
  website/                     builds the website (see section 8, "The website")
    main.ts                    fills the templates, copies all files to dist/website/
    stills.ts                  makes website/stills/ from the demo GIFs
    lib/                       pure: tools.json, addresses, HTML, list of files, picture of a GIF
website/                       the website: template, 404 page, styles, fonts, pictures
  tools.json                   texts and order of the tools, moment of each still picture
media/demos/                   the demo GIFs (made by `npm run demos`)
images/                        generated icons (do not edit, run `npm run icons`)
resources/                     hand-drawn icons (ai-prompt.svg, ai-progress.svg)
.wiki/                         GitHub wiki (separate git repository, read-only git for you)
```

### Rules

- **TypeScript strict mode** stays on, with all flags in `tsconfig.json`. No `any`, no `@ts-ignore`,
  no non-null `!` without a comment that says why it is safe.
- **Pure logic in pure modules.** Code that does not need the `vscode` API MUST NOT import it.
  This keeps it easy to unit test with Vitest. Modules that use `vscode` stay thin.
- **Bundling:** esbuild (`esbuild.mjs`) builds `dist/extension.js` (CommonJS, `vscode` is
  external), `dist/collector.js` and `dist/follower.js` (Node.js, run in the container), `dist/bridge.js`,
  `dist/appBundler.js` (Worker of the app bundler, esbuild-wasm inside), `dist/archiveWorker.js`
  (Worker of 7-Zip), `dist/tableWorker.js` (Worker of the table readers), `dist/scriptWorker.mjs` (Worker of
  the workflow scripts, ES module), `dist/webview/*` (browser), `dist/remote/` (the page for phones, ES modules in
  parts, with the fonts of the website and their licenses)
  and copies the codicon font to `dist/codicons/`,
  `esbuild.wasm`, `quickjs.wasm` and `micropython.wasm` to `dist/` and `sevenzip-wasm` (JS, WASM, license) to `dist/sevenzip/`. It writes the
  licenses of all bundled npm packages to `dist/THIRD-PARTY-NOTICES.txt`. Runtime npm
  dependencies are bundled; keep them few. Exception: `sevenzip-wasm` is not bundled, so users can
  replace it (LGPL).
- **WebViews:** React + `@vscode-elements/react-elements` + codicons. Strict CSP with a nonce,
  `localResourceRoots` only `dist/`. The WebView only sends messages (`protocol.ts`); the
  extension checks each message and does the work. No Node.js or `vscode` imports in
  `src/webview/`.
- **Workflow scripts are hostile.** A script of a workflow MUST NEVER get files, programs, packages, the network or an
  object of the extension, only the functions of `ctx`. The extension MUST check each message of the Worker as if a
  stranger wrote it.
- **Agent data is read-only.** Never write into the session files or databases of an agent.
  Own data (titles, favorites) goes into `workspace/.aitools/settings.user.json`. Keep all
  other keys of that file, and never overwrite it when it is not valid JSON.
- **Text in the UI** MUST use `vscode.l10n.t(...)`. Text in `package.json` MUST use `%key%`
  with the value in `package.nls.json`.
  WebViews cannot call `vscode.l10n.t`: add every WebView text to `WEBVIEW_STRINGS`
  (`src/sessions/protocol.ts`) and use `t(...)` from `src/webview/strings.ts`.
- **Errors:** every command handler runs inside `runSafely` (see `extension.ts`). Show clear,
  short messages that say what to do next. Never fail silently.
- **Files:** use `vscode.workspace.fs` and `vscode.Uri`, never `node:fs` with string paths, in
  code that touches user folders. This makes remote windows work. Exception: the code of AI apps
  (bundler Worker, package install, app files, snapshot, cache and save code) may use `node:fs`,
  because the extension runs where the files are (see section 9). The same is true for the archive code in
  `src/archives/`, but not for its pure modules: 7-Zip needs real paths. Path checks of the bridge, the
  mockups, the API client and the files of agents (`src/environment/agentFiles.ts`: boards and workflows) may use
  `realpath` and `stat` of `node:fs`, because `vscode.workspace.fs` cannot resolve links.
  The Worker of the workflow scripts may use `node:fs` to read its two WASM files.
  The remote control may use `node:fs` for its files in the global storage (`src/remote/store.ts`: lock files need the
  flag `wx`), to read its own page (`src/remote/hostApi.ts`), and for path checks (`src/remote/files.ts`: `realpath`).
  Pictures for agents may use `node:fs` too (`src/images/saveImage.ts`: `lstat`, and the flag `wx`).
- **The remote control talks to strangers.** The host MUST check each request as if a stranger sent it, and the window MUST check
  it again. It MUST NEVER listen on all interfaces, and a password is ALWAYS needed. Before the login, it MUST NOT show a name of a
  user, a window or the computer. Passwords, codes, session keys, tokens and private keys MUST NEVER be in a log or an error text.
- **The remote control types into terminals only when the user allowed it.** Host and window MUST both check it, and missing or
  not readable means off.
- **Never use `unzipper` or the `stream` API of ExcelJS.** ExcelJS 4.4.0 brings an `unzipper` with a
  security hole (GHSA-2756-j7rr-9464: a prepared ZIP file can write outside of the target folder).
  Read Excel files with `workbook.xlsx.load` and ZIP files with `fflate`. ESLint checks the imports.
  Never run `npm audit fix --force`: it installs the very old ExcelJS 1.7.0.
- **Paths:** use `vscode.Uri.joinPath` or `node:path`. Never build paths with `/` or `\` by hand.
- **External programs:** run them without a shell. Use `vscode.Task` with `ProcessExecution`
  (see `utils/tasks.ts`) when the user should see the output, `child_process.execFile` when not,
  and `createTerminal({ shellPath, shellArgs })` for interactive programs. Never build shell
  command strings. This avoids quoting problems on Windows. Exception: `script` in the container takes its command only as one
  text. `quoteForSh` (`src/terminals/record.ts`) quotes it for `sh` and `zsh`. Use it for nothing on the host.
- **Extension kind** is `workspace`: the extension runs where the files and Docker are
  (on the remote machine in a remote window).
- **Workspace trust:** tasks do not run in untrusted folders. Wait for trust, and tell the user.
- **State between windows:** use `context.globalState` with keys that start with `aitoolbelt.`.
  Pending work MUST have a time limit. State for one environment (last opened agent, notes
  that were shown) goes into `context.workspaceState`, keyed by the folder URI.
- **Command visibility:** a command that only works in some windows is hidden with
  `menus.commandPalette` and a `when` clause on a context key that starts with `aitoolbelt.`
  (see `detection.ts`). The command MUST still check the condition itself, because it can be
  run in other ways (for example with a key binding).
- **Generated files** (Dockerfile, docker-compose.yaml, ...) are built in `templates.ts`.
  After a change, check the output with `docker compose config -q` for every agent combination.
- Prefer small functions, clear names and early returns. Comments say _why_, not _what_.

### MCP tools (VS Code bridge)

- Every MCP tool name MUST start with `vscode_` (for example `vscode_open_file`), in snake case.
- Every tool MUST be fully and clearly defined: a description that says what it does, when to
  use it and what it returns; every parameter with type, meaning, unit or format (for example
  "absolute path in the container"), whether it is required, and its default.
- Every tool MUST have at least one example call (input and result) in its description and in
  the wiki. A description must not leave room for a second meaning.
- Every tool MUST be documented in the wiki in the same task, and covered by tests.
- Tools are defined only in the extension (`BRIDGE_TOOLS` in `src/bridge/tools.ts`). `mcp.js`
  in the container only forwards; it gets the list from the window and sends
  `notifications/tools/list_changed`. Change `BRIDGE_PROTOCOL` only when old `mcp.js` files
  cannot handle a change.
- The window server MUST check the token on every request, refuse requests with an `Origin`
  header, and NEVER listen on all interfaces. Tools that use files MUST stay inside
  `<environment>/workspace` (also after resolving symbolic links). Exception: files of open tabs (`src/openTabs/`).
- The agent setup asks once per environment. The entries stay when the bridge is turned off;
  only **AI Tools: Remove VS Code bridge** removes them.
- **No endless loops between an agent and VS Code.** The communication between an AI agent
  (Claude Code, opencode, pi, ...) and VS Code MUST NEVER be able to run in an endless loop,
  because every round costs tokens. This covers MCP tool calls, tool answers,
  `notifications/tools/list_changed`, and text that the extension pastes into an agent terminal.
  Every step that makes the agent act again MUST need a new action of the user, or MUST have a
  fixed limit (number of rounds or time). A tool answer that may lead to a new call MUST say
  clearly when the agent must stop (for example "Do not call this tool again. The result comes
  into your terminal."). Check this for every change to the bridge, the tools and the terminal
  paste, and add a test for the limit.
- **The app documentation stays current.** After every change that touches the app feature,
  directly or indirectly (for example the virtual modules `@vscode-aitoolbelt/*`, the bundler,
  the loader of `editor.ts`, the `.manifest` format, the search folders, `package.json` and
  `node_modules` handling, the React version, the review flow), check the text that the tool
  `vscode_get_app_documentation` returns. It MUST stay complete, short and correct. Update it in
  the same task.
- **The workflow documentation stays current.** After every change of the workflows (file format, placeholders, `ctx`,
  limits, review, runs), check `src/workflows/agent/workflowDocumentation.md`, the text of the tool
  `vscode_get_workflow_documentation`. Update it in the same task.
- **An agent is not trusted.** A tool call never saves or runs a workflow. An agent MUST NEVER get a secret value, a
  credential from an answer, a path of the host, or a run that no agent of its environment asked for. Hiding
  has limits (wiki page API-Workflows): NEVER write that an agent "never" sees secret values.

### Formatting and linting

- Prettier (`.prettierrc.json`): single quotes, 100 characters, trailing commas.
- ESLint flat config (`eslint.config.mjs`) with `typescript-eslint` `strictTypeChecked`.
- Do not disable a lint rule for a line without a comment that says why.

---

## 6. Coding environments (feature details)

The command **AI Tools: Create coding environment** creates this layout in the selected folder:

```text
docker-compose.yaml   Dockerfile
workspace/.env  workspace/CLAUDE.md  workspace/.empty  workspace/AGENTS.md
workspace/.gitignore  workspace/.aitools/settings.json  workspace/.aitools/settings.user.json
```

Rules for the generated files:

- `workspace/AGENTS.md` MUST stay exactly like this repository's `AGENTS.md` text (it points to
  `CLAUDE.md`). `settings.json` and `settings.user.json` contain `{}`.
- `deploy.resources`, `platform` and the `tmpfs` size come from `docker info` (the Docker VM),
  with the host values as fallback. The rules are in `computeResources` in `resources.ts`.
- Security defaults MUST stay: `cap_drop: ALL`, `no-new-privileges:true`, only `./workspace`
  is mounted. There is no firewall script (the user decided this: it cannot work with these
  defaults).
- **Never lose user data.** `/home/node` is ONE named Docker volume (`home`). Everything that
  the user or an agent writes there stays: logins, settings, plugins, MCP servers, sessions,
  history, and tools (`NPM_CONFIG_PREFIX` is `~/.npm-global`). New agents MUST keep all their
  data below `/home/node`. Do not add more volumes for single folders.
- `docker-compose.yaml` MUST contain a fixed project name (`name:`, see `toProjectName`) so the
  volume does not change when the folder is renamed, and the block `x-aitoolbelt: { layout: N }`.
  Increase `LAYOUT_VERSION` in `templates.ts` when the layout changes in a way that matters
  for existing environments. Environments without the block are layout 1.
- **The extension MUST NEVER recreate, remove or rebuild an existing container on its own.**
  Allowed: `start`, `unpause`, `up --detach --no-recreate --no-build` (only when there is no
  container), and `build` (only when there is no image, after the user agrees). Forbidden:
  `up` without `--no-recreate`, `--force-recreate`, `down`, `rm`, `-v`, `--volumes`.
- Create flow: write files -> open the folder in a new window -> (new window) `docker compose
build --no-cache` -> ask "start?" (default yes) -> `docker compose up -d` -> ask "open?" ->
  the open flow.
- Open flow (`openFlow.ts`): Docker running? (else ask, then start it) -> container state ->
  start / unpause / create, never recreate -> note if the config hash changed -> note once for
  old layouts (no migration, the user decided this) -> VS Code bridge (ask once, keep the agent
  entries current, `bridgeOnOpen`) -> pick an installed agent or "Shell (zsh)"
  -> terminal with `docker compose exec dev <command>`. The command is wrapped (`recordCommand` in `src/terminals/record.ts`), so
  that the terminal is recorded in the container. Resumed sessions use the same way. `--env` starts Claude Code in its classic
  view (setting `aitoolbelt.claudeCode.classicView`), because a fullscreen program leaves no lines to scroll up to.
- Update flow (`updateFlow.ts`): same start as the open flow -> for each installed agent:
  `--version` -> visible task with its `updateArgs` (pi: `updateFallbackArgs` on failure) ->
  `--version` -> one summary message. Agents update themselves in the home volume; never
  rebuild the image to update them.
- The agent selection for new environments is remembered in `globalState`; the last opened
  agent per environment in `workspaceState`.

To add a new AI agent: add one entry to `AGENTS` in `src/environment/agents.ts` (with its
`updateArgs`), add tests,
update README, CHANGELOG and wiki.

---

## 7. Release (Visual Studio Marketplace and Open VSX)

- The version is in `package.json` (semantic versioning). `CHANGELOG.md` has one section per
  version, newest first, in the format `## [x.y.z] - YYYY-MM-DD`.
- **A documented version is a released version.** As soon as a version is in `CHANGELOG.md`,
  the wiki or any other documentation, you MUST treat it as released, even if it is not
  published yet. NEVER add changes to the section of an existing version. NEVER write
  "unreleased" or a similar section.
- **Add the entry on your own, without being asked.** Every new version gets its section in
  `CHANGELOG.md` in the same task. Then treat this version as released at once: the next change gets the
  next version. Before you choose a version, also look at the tags (`git tag`). A tag counts as released
  too. If a tag has no section in `CHANGELOG.md`, add the section.
- **Every change gets a new version.** Bump the version in `package.json` (run `npm install`
  to update `package-lock.json`) and add a new section on top of `CHANGELOG.md` with today's
  date:
  - New features or changed behavior: bump the **minor** version, and set patch to 0
    (`1.0.3` -> `1.1.0`).
  - Fixes and hotfixes: bump the **patch** version (`1.1.0` -> `1.1.1`).
  - Bump the **major** version only when the user asks for it.
  - Several changes in one task get one bump: the highest kind wins (feature + fix = minor).
  - A change only to the website gets no new version and no entry in `CHANGELOG.md`. It does not
    change the extension. Exception: the user releases it with a version tag. Then the version needs a
    section, because the release workflow stops without it.
- `.github/workflows/release.yml` runs when the user pushes a tag `v<version>`: it sets the version of
  the extension from the tag (the version in `package.json` does not have to match, but `CHANGELOG.md`
  MUST have a section for it), checks, builds the `.vsix` file, creates a GitHub release with it, and
  then publishes the same file to the Marketplace with **Trusted Publishing** (`vsce publish --oidc`), so there is no token. The job `publish-open-vsx`
  publishes the same file to Open VSX. The two publish jobs are independent. The notes are the section
  of the version in `CHANGELOG.md` of the default branch.
- A run by hand (with a tag) and tags like `v1.2.3-beta` only create the GitHub release. They never
  publish.
- The Trusted Publishing policy on the Marketplace names the repository, the file `release.yml` and the
  environment `marketplace`. Do not rename the file or the environment, and keep the publish job in this
  file. If one of them must change, tell the user to change the policy too.
- Open VSX: the job `publish-open-vsx` uses the environment `open-vsx` and its secret `OVSX_PAT`. When the
  trusted publisher is set up on Open VSX, the user deletes the secret, and `ovsx` uses Trusted Publishing by
  itself. Do not rename the job, the file or the environment. NEVER write the token into a file, a log or a
  chat, and give it only to the step of `ovsx`. `test/release.test.ts` checks
  that only the step of `ovsx` has the token.
- A release created by a workflow (`GITHUB_TOKEN`) does not start other workflows. Do not
  build a chain "release published -> publish" on it.
- **`CHANGELOG.md` is shown to users** in the extension (after an update and with
  "AI Tools: Show changelog"). Write each entry for users: what they can do now, what changed
  for them, in Simple English. Notes only for developers go into the wiki.
- `test/changelog.test.ts` checks `CHANGELOG.md`: versions newest first, no "### " heading twice in one version.
- `.vscodeignore` is an allowlist: only `dist/extension.js`, `dist/collector.js`, `dist/follower.js`,
  `dist/bridge.js`, `dist/appBundler.js`, `dist/esbuild.wasm`, `dist/archiveWorker.js`,
  `dist/sevenzip/`, `dist/tableWorker.js`, `dist/scriptWorker.mjs`, `dist/quickjs.wasm`, `dist/micropython.wasm`, `dist/webview/*.js`, `dist/webview/*.css`, `dist/remote/`,
  `dist/THIRD-PARTY-NOTICES.txt`, `dist/codicons/`, `package.json`,
  `package.nls.json`,
  `README.md`, `CHANGELOG.md`, `LICENSE` and the needed icons go into the `.vsix` file.
- Images in `README.md` MUST be PNG (no SVG). Exception: the demo GIFs in `media/demos/`. Icons in `images/` are generated from
  `app-icon.png` with `npm run icons`. Never edit them by hand. Two exceptions are drawn by hand and
  not generated from `app-icon.png`: the file icon of `.ai-prompt` files (`resources/ai-prompt.svg`, a
  robot in Claude orange `#D97757`), and the icon in the Activity Bar (`resources/ai-progress.svg`, a
  robot with a check mark; VS Code sets its color).
- You MUST NOT publish, tag or create releases. The user does that.

---

## 8. The wiki (`.wiki/`) and the website (`website/`)

- `.wiki/` is a clone of the GitHub wiki. It is a separate git repository. The git rules from
  section 2 apply to it too (read-only).
- After every change to a feature, update the wiki in the same task.
- The wiki is a short, clear reference: first a **user guide**, then notes for developers.
  Short pages, tables and lists, no long text. Simple English.
- Pages: `Home.md` (start page and index), one page per feature, `Development.md`,
  `_Sidebar.md` (navigation). Link pages with `[[Page Name]]`.
- **Diagrams:** use Mermaid diagrams in ` ```mermaid ` code blocks where a picture explains
  better than text: flows with several steps or decisions, how parts work together, folder and
  volume layouts, release steps. Do not add a diagram when a short list or table is enough.
  - Keep diagrams small (about 15 nodes at most). Split big ones.
  - Put labels with special characters in quotes: `A["docker compose up -d"]`.
    Do not use `<` or `>` in labels.
  - Do not set colors or themes: GitHub renders them in light and dark mode.
  - Update the diagram in the same task when the flow changes.
  - Check every diagram before you finish: render it with `@mermaid-js/mermaid-cli` (`mmdc`),
    or, if Chrome cannot start, call `mermaid.parse()` from the `mermaid` npm package in Node.js
    with `jsdom` as the DOM. Install these tools in a temp folder, not in this project.

### Demo GIFs

Each important feature has a short GIF in `README.md` and on its wiki page. The GIFs are made by scripts
in `scripts/demos/`. How to record: wiki page Development.

- A new feature MUST get a demo in the same task. After a change that a user can see in a GIF, record
  that GIF again in the same task.
- `scripts/demos/demos.json` MUST name every command, custom editor, view and bridge tool: in the
  `covers` of a demo, or in `exceptions` with a reason. `npm run check` fails if something is missing.
- If you cannot record, add the demo to `pending` with a reason and the date, and say so in your final
  summary. Record the pending demos as soon as you can.
- After each recording you MUST look at pictures of the GIF: it is readable, the story is right, and
  there is no private data in it.
- GIFs MUST look like the real VS Code. Only Docker and the dialog of the agent are replayed. VS Code,
  the extension and the bridge calls are real. Keep the note about this in `README.md` and on the wiki
  pages.
- The GIFs are only in `media/demos/`, never a second time in the wiki. Wiki pages show them with a
  relative address (`../raw/main/media/demos/<id>.gif`). NEVER write full addresses of files of this
  repository into the wiki: the project can move to another owner.
- Keep the GIFs small: a window of 960 x 540, shown 1:1, about 10 to 30 seconds, at most 3 MB each and
  20 MB together.
- Exception: `overview.gif` shows the most important features for pages outside of this project. It is
  960 x 580 (the window and a line with a caption below it) and at most 2.5 minutes long. It has no entry in
  `demos.json`, no poster, and is not in `README.md`, the wiki or the website. `npm run demos:overview`
  makes it from the last recordings. Its parts are in `scripts/demos/lib/overview.ts`.

### The website

The website of AI ToolBelt (GitHub Pages) is in `website/` of this repository. `website.yml` builds and
deploys it after a push to `main`.

- After every change to a feature, check if the website is still correct and complete: texts, feature
  list, requirements, supported agents, links and demo GIFs. If something must change, update the
  website in the same task.
- Say in your final summary what you changed on the website, or that no change was needed.
- A new demo needs an entry in `website/tools.json`. After each recording, run `npm run website:stills`
  and look at the picture: it MUST show the feature. A test fails if an entry or a still is missing.
- The build uses only Node.js, no npm packages. The page works without JavaScript and loads nothing from
  other servers. Texts: no advertising language, and no claims without proof.
- The addresses come from `package.json`. NEVER write the address of this repository into the templates.
- The style comes from https://github.com/HardCodeVibes/hardcodevibes.github.io (`site/styles.css`). Keep
  both pages alike.

---

## 9. Decisions and version exceptions

Record decisions of the user here, newest first, with the date.

| Date       | Decision                                                                                                                                                                                                                                |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2027-01-02 | Remote control: the keys of a terminal have Tab, to take over a suggestion without sending it. Not chosen: an own button for suggestions, right arrow.                                                                                  |
| 2026-12-31 | Terminals: Claude Code starts in its classic view (setting `aitoolbelt.claudeCode.classicView`, on), and the phone gets 5,000 lines. Not chosen: buttons to scroll in the agent, an own view of the conversation.                       |
| 2026-12-30 | Pictures for agents: saved in `workspace/.aitools/images`, and the agent gets the path as its own paste. Not chosen: a clipboard program in the container, `docker cp`.                                                                 |
| 2026-12-30 | Terminals: closing a terminal ends its program in the container, because `docker compose exec` leaves it running. Not chosen: also when the window closes, because a reload cannot be told apart.                                       |
| 2026-12-30 | Remote control: a third area "Terminals" shows all terminals live (variant B). They are no longer in the list of tabs.                                                                                                                  |
| 2026-12-30 | Terminals: agents and shells in the container are recorded there with `script`, always, also while the remote control is off. The recording keeps the last 16 MB.                                                                       |
| 2026-12-30 | Remote control: input in terminals is off at first. The choice of the user is saved and holds for all windows of the computer.                                                                                                          |
| 2026-12-30 | Remote control: the phone gets lines of a terminal, not its raw data. The CSP of the page did not change.                                                                                                                               |
| 2026-12-30 | Terminals: `@xterm/headless` 6.0.0 makes the lines, with `@xterm/addon-unicode11` 0.9.0 for the same widths of characters as in VS Code.                                                                                                |
| 2026-12-30 | Remote control: no input into terminals that cannot be shown.                                                                                                                                                                           |
| 2026-12-30 | Remote control: a button at the top of a Markdown file switches between source and preview (variant C).                                                                                                                                 |
| 2026-12-30 | Remote control: Markdown is rendered on the phone, without raw HTML. Pictures only from the project, as `blob:` addresses in the CSP.                                                                                                   |
| 2026-12-30 | Remote control: `mermaid` 13.0.0 draws the diagrams on the phone. They are shown only as `<img>`, never as SVG code in the page.                                                                                                        |
| 2026-12-30 | Demo GIFs: `overview.gif` may be up to 2.5 minutes long, so that it can show the remote control.                                                                                                                                        |
| 2026-12-30 | Remote control: the page shows the full SHA-256 fingerprint of the certificate. A part of it is no protection.                                                                                                                          |
| 2026-12-30 | Remote control: a session needs two keys, a cookie and a key in the storage of the page (header `X-Remote-Key`). Browsers send a cookie to all ports of a computer.                                                                     |
| 2026-12-30 | Remote control: a new QR code ends the code before it.                                                                                                                                                                                  |
| 2026-12-29 | Remote control: one server per computer (machine). It shows only the windows of this computer, not those of others.                                                                                                                     |
| 2026-12-29 | Remote control: one window is the host, and others take over the same port. No own background process.                                                                                                                                  |
| 2026-12-29 | Remote control: layout A of the page for phones. All windows with their tabs are on one page, "Agents" is the second area.                                                                                                              |
| 2026-12-29 | Remote control: a password is always needed, also with "This Computer Only". Containers can reach the loopback address of the host.                                                                                                     |
| 2026-12-29 | Remote control: it listens on loopback, and on one chosen network address after the user agrees. Never on all interfaces. The rule of the bridge stays as it is.                                                                        |
| 2026-12-29 | Remote control: the page in the browser has its own style, that of the website. A browser does not have the theme of VS Code (exception to rule 7 in section 2).                                                                        |
| 2026-12-29 | Remote control: `node:fs` is allowed for its files in the global storage and for path checks (`realpath`).                                                                                                                              |
| 2026-12-29 | Remote control: server-sent events, no WebSockets. Safari can refuse WebSockets with a self-signed certificate.                                                                                                                         |
| 2026-12-29 | API client: files are sent with the own type `upload`. `file` stays text.                                                                                                                                                               |
| 2026-12-29 | API client: `multipart/form-data` without a `boundary` has form lines (`name=value`, `;type=`). With a `boundary`, the body is sent as it is written.                                                                                   |
| 2026-12-29 | API client and workflows: all files and texts of one body together have at most 50 MB.                                                                                                                                                  |
| 2026-12-29 | Workflows: scripts never get an `upload` file. A run that an agent asks for sends only files inside of `workspace`.                                                                                                                     |
| 2026-12-28 | Demo GIFs: `overview.gif` may be 960 x 580 and up to 2 minutes long (exception to the size rule).                                                                                                                                       |
| 2026-12-28 | Open tabs: agents can use boards, OpenAPI files and workflows of open tabs, with the same rights as before.                                                                                                                             |
| 2026-12-28 | Open tabs: the address of a file outside of `workspace` is `/vscode-tabs/<id>/<name>`.                                                                                                                                                  |
| 2026-12-28 | Open tabs: files behind symbolic links are not shared, because path checks use only `realpath` and `stat`.                                                                                                                              |
| 2026-12-28 | Workflows for agents: a run that an agent asks for reads `file` fields only inside of `workspace`, also after links. Runs of the user keep the old rule.                                                                                |
| 2026-12-28 | Workflows for agents: a suggestion is compared only with a version that the user approved. The page warns when the file has another one.                                                                                                |
| 2026-12-27 | Workflows for agents: an agent only suggests and asks. Saving never runs anything. Every run needs a click on **Run Once**, there is no "always allow".                                                                                 |
| 2026-12-27 | Workflows for agents: only `.http-workflows` files below `workspace/.aitools`, and OpenAPI files below `workspace`. Since 2026-12-28 also open tabs, see above.                                                                         |
| 2026-12-27 | Workflows for agents: limits per environment are 3 open suggestions, 20 rounds, 7 days, 1 open run request, 20 per hour, 30 minutes, and 10 minutes pause after **Deny**.                                                               |
| 2026-12-27 | Workflows for agents: the user picks for each run what the agent gets: the steps (first choice) or only passed or failed. The choice is not remembered.                                                                                 |
| 2026-12-27 | Workflows for agents: agents read a masked copy of the run. Results of `ctx.hmac` with a secret key are hidden under every name.                                                                                                        |
| 2026-12-27 | Workflows for agents: runs of agents are in the run list of the user, with the name of the agent.                                                                                                                                       |
| 2026-12-27 | Workflows for agents: in the API client, workflow files of `.aitools/api` are only links (**Linked Files**). They are edited in the editor "API Workflows".                                                                             |
| 2026-12-27 | Boards and workflows: the path checks for files of agents are in `src/environment/agentFiles.ts` (only `realpath`).                                                                                                                     |
| 2026-12-27 | Release: a pushed version tag also publishes to Open VSX, with a token until Trusted Publishing is set up there.                                                                                                                        |
| 2026-12-27 | Workflows: the approval covers the content, the hosts, and the `server` text of the file. Another server is covered only by its host.                                                                                                   |
| 2026-12-27 | Workflows: own workflows run at once. Workflows from outside, and changes outside of the view, need the review page first.                                                                                                              |
| 2026-12-27 | Workflows: a change of the user in the view keeps the approval. It does not approve a `server` of the file that the user did not review.                                                                                                |
| 2026-12-27 | Workflows: approved hosts are stored as SHA-256. The page shows placeholders, and the real host only on request.                                                                                                                        |
| 2026-12-27 | Workflows: scripts get a marker from `ctx.secret(name)`, never the value. `${...}` in a script is plain text.                                                                                                                           |
| 2026-12-27 | Workflows: scripts run in QuickJS (TypeScript) and MicroPython (Python), one Worker per script. Check the locks at each new version (wiki page Development).                                                                            |
| 2026-12-27 | Workflows: the file system of MicroPython is read-only for scripts. QuickJS has 96 MB of WASM memory.                                                                                                                                   |
| 2026-12-27 | Workflows: the `openapi` link of the file wins in both editors. `server` may have placeholders.                                                                                                                                         |
| 2026-12-27 | Workflows: text that is not saved yet may stay in the state of the WebView. Values of fields and secrets never do.                                                                                                                      |
| 2026-12-27 | Bridge, clipboard: the tool answers at once. The agent does not learn if the user copied the text.                                                                                                                                      |
| 2026-12-27 | Bridge, clipboard: one popup per text (**Copy**, **Show Text**), at most 3 at once. No list of waiting texts.                                                                                                                           |
| 2026-12-26 | API client: layout B. The endpoints are in a search bar, the request is next to the response, the history is below.                                                                                                                     |
| 2026-12-26 | API client: three releases. First the client (1.2.0), then workflows, then the tools for agents.                                                                                                                                        |
| 2026-12-26 | Workflows: scripts of workflows run isolated, without access to files and programs. Scripts of placeholders in the client run like in prompt templates.                                                                                 |
| 2026-12-26 | API client: certificates are always checked. `http.proxyStrictSSL: false` is not followed. System certificates work.                                                                                                                    |
| 2026-12-26 | API client: a basic login is written as `user:password`, also with placeholders, and sent as Base64.                                                                                                                                    |
| 2026-12-26 | API client: **Copy As** with 16 formats. Secrets are copied only as names.                                                                                                                                                              |
| 2026-12-26 | API client: `.env` files are read only from the folder of the OpenAPI file. A missing file or variable stops the send.                                                                                                                  |
| 2026-12-26 | API client: no `User-Agent` is added. The user writes one into the request when a server needs it.                                                                                                                                      |
| 2026-12-26 | Licenses: the build writes the license texts of all bundled npm packages to `dist/THIRD-PARTY-NOTICES.txt`. It stops when a text is missing.                                                                                            |
| 2026-12-26 | Boards: only boards below `workspace/.aitools` are there for agents. No boards in the home folder.                                                                                                                                      |
| 2026-12-26 | Boards: one row per epic, card details in a dialog. Every change is saved at once, with undo.                                                                                                                                           |
| 2026-12-26 | Boards: agents delete only cards that an agent made and that have no comment of the user.                                                                                                                                               |
| 2026-12-26 | Boards: the technical detail line of a broken file stays English (exception from the l10n rule). It names what to repair.                                                                                                               |
| 2026-12-26 | Boards: `node:fs` is allowed in `src/boards/` only in path checks (`realpath`, `stat`). Reading and writing files uses `vscode.workspace.fs`.                                                                                           |
| 2026-12-26 | Release: the tag sets the version of the extension, for the GitHub release and the Marketplace. `package.json` does not have to match.                                                                                                  |
| 2026-12-26 | Website: all findings of the design critique are fixed. "More tools" and phones show still pictures that link to the GIFs. The header has "Install" as its button.                                                                      |
| 2026-12-26 | Demo GIFs: each GIF starts with its best picture for 1.5 seconds (`poster` in `demos.json`).                                                                                                                                            |
| 2026-12-25 | Website: in `website/`, built by a small script without npm packages and without a website generator, deployed by `website.yml`.                                                                                                        |
| 2026-12-25 | Website: it shows the state of `main`. It can be ahead of the Marketplace until the version tag is pushed.                                                                                                                              |
| 2026-12-25 | Website: a change only to the website gets no new version and no changelog entry.                                                                                                                                                       |
| 2026-12-25 | After every change to a feature, agents check the website too, like the wiki, and update it if needed.                                                                                                                                  |
| 2026-12-25 | A pushed version tag publishes to the Marketplace without another question (one workflow, `release.yml`).                                                                                                                               |
| 2026-12-25 | Demo GIFs: the agent is replayed (fake `docker`, scripted dialog). VS Code, the extension and the bridge calls are real.                                                                                                                |
| 2026-12-25 | Demo GIFs: recorded in the official VS Code server in a browser, with Playwright.                                                                                                                                                       |
| 2026-12-25 | Demo GIFs and wiki: no copies and no full addresses of this repository, so the project can move to another owner.                                                                                                                       |
| 2026-12-25 | Demo GIFs: in `media/demos/` of this repository, 960 x 540, shown 1:1 (exception to the PNG rule).                                                                                                                                      |
| 2026-12-25 | Agents show the phases of their work with the progress tools of the VS Code bridge (rule 10 in section 2).                                                                                                                              |
| 2026-12-25 | AI Progress: cards in a WebView, not a native tree (exception to "prefer native UI").                                                                                                                                                   |
| 2026-12-25 | AI Progress: the icon in the Activity Bar is a robot with a check mark, drawn by hand in `resources/ai-progress.svg` (exception to the icon rule).                                                                                      |
| 2026-12-25 | Handovers: files in `workspace/.aitools/handovers`. AI ToolBelt creates the folder without a `.gitignore`: the user decides about Git.                                                                                                  |
| 2026-12-25 | `minimatch` is forced to **11.0.23** for `@vscode/vsce` (`overrides`): `vsce` 4.1.1 asks for a version with security holes. Remove it when a stable `vsce` uses `minimatch` 11.0.8 or newer.                                            |
| 2026-12-25 | Tables: only CSV and TSV can be changed. All other table formats are always read-only.                                                                                                                                                  |
| 2026-12-25 | Tables: everything that is not 100% safe is read-only.                                                                                                                                                                                  |
| 2026-12-25 | Tables: ExcelJS reads Excel files (XLSX, XLSM).                                                                                                                                                                                         |
| 2026-12-25 | Tables: the view is only the table, edited in the cells, without row details.                                                                                                                                                           |
| 2026-12-24 | Archives: one editor tab per archive with a folder by folder view and a path bar. Not a tree, and not a folder in the Explorer.                                                                                                         |
| 2026-12-24 | Archives: each one opens Read-only. Changes go into the file only on Save, with undo, redo and Revert File.                                                                                                                             |
| 2026-12-24 | Archives: 7-Zip is `sevenzip-wasm`, pinned. It is not bundled, so users can replace it (LGPL).                                                                                                                                          |
| 2026-12-24 | Archives: `sevenzip-wasm` 26.6.0 was checked with a build from source: same JS and WASM files. Check each new version again (wiki page Development).                                                                                    |
| 2026-12-24 | Archives: `node:fs` is allowed in `src/archives/`, not in its pure modules.                                                                                                                                                             |
| 2026-12-24 | Archives: files open through the scheme `aitoolbelt-archive` and can be edited in **Write** mode (two saves: file tab, then archive tab).                                                                                               |
| 2026-12-24 | Archives: when auto save is on, the switch to **Write** warns first, because VS Code then writes the archive without a question.                                                                                                        |
| 2026-12-24 | Bridge and mockups: `node:fs` is allowed only in path checks (`realpath` for symbolic links, `stat`: `src/bridge/openFile.ts`, `src/mockups/files.ts`). Reading and writing files uses `vscode.workspace.fs`.                           |
| 2026-12-24 | Mockups: CSP exception. Only the mockup panel allows `'unsafe-inline'` scripts without a nonce: the sandboxed `srcdoc` frame inherits its CSP. The panel never puts text of an agent into its HTML without escaping.                    |
| 2026-12-24 | Mockups: files only in `workspace/.aitools/mockups`. AI ToolBelt creates the folder without a `.gitignore`: the user decides about Git.                                                                                                 |
| 2026-12-24 | Mockups: the user chooses designs and writes comments in the tab; one click sends all feedback together. No comments on single elements.                                                                                                |
| 2026-12-24 | Mockups: rendering and export happen in the tab (`@zumer/snapdom`), not in the container and not with a browser on the host.                                                                                                            |
| 2026-12-24 | Send text: **Submit text** asks first when the text starts with `!` (an agent can run it as a shell command). **Send text** never asks. The text is not changed.                                                                        |
| 2026-12-24 | Send text: submenu **AI Tools** at the top of the editor menu, **Submit text** before **Send text**. Both are hidden in the Command Palette; key bindings are documented.                                                               |
| 2026-12-19 | App panels: `localResourceRoots` are `dist/`, the app folder and the bundles cache (exception to the rule "`dist/` only").                                                                                                              |
| 2026-12-19 | Apps: `aitoolbelt.apps.hotReload` is off by default (the user turns it on in the settings).                                                                                                                                             |
| 2026-12-19 | Apps: hot reload variant A. Own apps reload without a question; apps below `<environment>/workspace` show "Review and Reload"; loop guard 5 reloads in 10 s; Try It panels never reload; a run of an open app loads the newest version. |
| 2026-12-19 | Apps: `editor.ts` gets ONE object `e = { data, postMessage }` (not two arguments).                                                                                                                                                      |
| 2026-12-19 | Apps: a submit while a review is open is refused. After 20 rounds the app name is blocked until "Allow New Submissions" (or 7 days). At most 3 pending reviews per environment.                                                         |
| 2026-12-19 | Apps: import fence for `view.tsx` and `editor.ts`: only files inside the app, packages by name, the virtual modules `@vscode-aitoolbelt/*`; no `../` out of the app, no symbolic links.                                                 |
| 2026-12-19 | Apps: `node:fs` is allowed in the bundler Worker, the package install, and the app files, snapshot, cache and save code (the extension runs where the files are). Everything else uses `vscode.workspace.fs`.                           |
| 2026-12-19 | Apps: `view.tsx` is bundled by the esbuild-wasm browser build in an own `worker_threads` Worker. Not native esbuild (one `.vsix` per platform) and not its Node API (it starts `process.execPath`, the VS Code binary).                 |
| 2026-12-19 | Apps: Node.js on the host is required for apps with dependencies. Package manager: the owner of the lock file, else npm, pnpm, yarn, bun. `--ignore-scripts` always.                                                                    |
| 2026-12-19 | Apps: the result of a review goes to the agent by a message in its terminal AND by the tool `vscode_get_app_review` (fallback).                                                                                                         |
| 2026-12-19 | Apps: the review has **Try It** (modal warning first), Request Changes, Reject and Approve and Save.                                                                                                                                    |
| 2026-12-19 | Apps: approval per content hash (Run Once / Always Run This Version / Cancel). In an untrusted workspace no app runs.                                                                                                                   |
| 2026-12-19 | Apps: in windows with a coding environment, the base folders are below `<environment>/workspace/`. Apps there and `.ai-app` files never use their own `node_modules`.                                                                   |
| 2026-12-19 | Apps: npm packages come from `node_modules` like in Node.js scripts. A folder app uses its own; an `.ai-app` file needs a `package.json` and gets its own install in the extension cache.                                               |
| 2026-12-19 | Apps: an app is a folder or an `.ai-app` file (ZIP). The name comes from the folder or file. `view.tsx` is required, `editor.ts` is optional.                                                                                           |
| 2026-12-19 | No endless loops between AI agents and VS Code (tool calls, tool list notifications, terminal paste): every repeat needs a user action or has a fixed limit.                                                                            |
| 2026-12-19 | Apps: after every direct or indirect change to the app feature, check the documentation that `vscode_get_app_documentation` returns.                                                                                                    |
| 2026-12-19 | Prompt templates: `.ai-prompt` files have their own file icon, a robot in Claude orange (#D97757), drawn by hand in `resources/ai-prompt.svg` (exception to the icon rule).                                                             |
| 2026-12-19 | Prompt templates: `file` and `script` may be anywhere inside the environment folder; `path` only inside `workspace/`.                                                                                                                   |
| 2026-12-19 | Prompt templates: scripts run on their own only after approval per file (and in a trusted workspace).                                                                                                                                   |
| 2026-12-19 | Prompt templates: the environment is the one that holds the file, else it comes from the target or a dropdown.                                                                                                                          |
| 2026-12-19 | Prompt templates: targets are agent terminals only, never the zsh shell.                                                                                                                                                                |
| 2026-12-19 | Prompt templates: two editors (text editor is the default, custom form editor) and `sucrase` to load scripts.                                                                                                                           |
| 2026-12-19 | Prompt templates: `env` reads the host (extension) environment.                                                                                                                                                                         |
| 2026-12-19 | Prompt templates: paths in prompts are container paths (`/workspace`).                                                                                                                                                                  |
| 2026-12-19 | VS Code bridge: one server per window, registration files in `workspace/.aitools/bridge/`, stdio script `mcp.js` in the container. Only windows with an environment root as workspace folder.                                           |
| 2026-12-19 | VS Code bridge: on by default; ask once per environment; entries stay when turned off, plus a remove command. pi without `pi mcp` (before 0.99.0) is skipped, no third-party adapter.                                                   |
| 2026-12-19 | Session titles and favorites are stored by AI ToolBelt in `workspace/.aitools/settings.user.json` (key `sessions`), not in the files of the agents.                                                                                     |
| 2026-12-19 | WebView tests use **happy-dom**, not jsdom: jsdom 31 needs Node.js >= 24.15, the dev container has 24.14 (`engine-strict`). happy-dom has no ElementInternals, so tests mock vscode-elements.                                           |
| 2026-12-19 | Environments with layout 1 are **not migrated**. "Open coding environment" opens them as they are and shows a note once.                                                                                                                |
| 2026-12-19 | `/home/node` is **one Docker volume**. Trade-off: a new image does not update the agents; they update themselves.                                                                                                                       |
| 2026-12-19 | If Docker does not run, the extension **asks, then starts it** (`docker desktop start`, Linux: `systemctl --user start docker-desktop`).                                                                                                |
| 2026-12-18 | TypeScript is pinned to **6.0.3**, not 7.x: `typescript-eslint` 8.76.0 supports only TypeScript < 6.1. Check again when typescript-eslint supports TS 7.                                                                                |
| 2026-12-18 | Coding environments have **no firewall** (`init-firewall.sh` removed): it needs `NET_ADMIN` and `sudo`, which conflict with `cap_drop: ALL` and `no-new-privileges`.                                                                    |
| 2026-12-18 | "Open environment" opens a terminal with `docker compose exec dev <agent>` (no Dev Containers attach).                                                                                                                                  |
| 2026-12-18 | The agent selection is a multi-select Quick Pick that remembers the last choice.                                                                                                                                                        |
