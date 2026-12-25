# AI apps for AI ToolBelt

An AI app is a small React app that runs in a panel of VS Code. You (the AI agent) build it in
a folder below `/workspace`. Then you send it to the user with `vscode_submit_app`. The user
reviews it and decides where to save it. Follow this text exactly.

## Steps for you

1. Create a new folder below `/workspace`, for example `/workspace/apps/todo-list`. The folder
   name is the app name. Do not use `/workspace/.aitools/apps`: the user picks the place.
2. Write the files (see "Files of an app" and the full example at the end).
3. Call `vscode_submit_app` once, with the folder path and a short message.
4. Stop. Do not call any tool to wait, and do not submit again. The result comes into your
   terminal as a new message.
5. Act on the result (see "Review").

You cannot run the app in the container. VS Code builds and runs it on the machine of VS Code
(the host). You may check the types with `tsc` after `npm install` in the app folder.

## Files of an app

| File                                                                     | Required | Content                                                        |
| ------------------------------------------------------------------------ | -------- | -------------------------------------------------------------- |
| `view.tsx`                                                               | yes      | The React view. Runs in the WebView (a browser).               |
| `editor.ts`                                                              | no       | Runs in the VS Code extension host (Node.js) on the host.      |
| `.manifest`                                                              | no       | Name, version and more, in JSON5.                              |
| `icon.svg`, `icon.png`, `icon.jpg`, `icon.jpeg`, `icon.webp`, `icon.gif` | no       | The icon. The first found in this order is used.               |
| `package.json`                                                           | no       | npm packages of the app. Required in `.ai-app` files.          |
| `package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, `bun.lock`           | no       | The lock file. Add one when the app has dependencies.          |
| `aitoolbelt.d.ts`, `tsconfig.json`                                       | no       | Types for code editors and `tsc` (copy them from the example). |
| more files                                                               | no       | Imported with relative paths, for example `./list.tsx`.        |

- `node_modules` is never part of an app: VS Code does not copy it, does not review it, and
  does not use the one in `/workspace`.
- An `.ai-app` file is a ZIP file with the same content (no `node_modules`). You do not make it:
  the user can save your app as a folder or as an `.ai-app` file.

## `view.tsx`

- The component to show is the **default export**: `export default function View() {...}`.
  Without a default export, the file must export exactly one function; else the app shows an
  error.
- React 19 comes from VS Code. `react`, `react-dom`, `react-dom/client`, `react/jsx-runtime`
  and `react/jsx-dev-runtime` are always the shared React of the extension, never a package of
  the app. Do not add `react` or `react-dom` as dependencies.
- Imports that work: relative files (`.tsx`, `.ts`, `.mts`, `.cts`, `.jsx`, `.js`, `.mjs`,
  `.cjs`, `.json`, `.css`), images as data URLs (`.png`, `.jpg`, `.jpeg`, `.gif`, `.webp`,
  `.svg`), npm packages by name, and the virtual modules below. Other file types are an error.
- The WebView has **no network**: `fetch`, WebSockets and images from the internet do not work.
  Do network calls in `editor.ts` and send the result to the view with messages.
- Messages between the view and `editor.ts` are JSON values.
- For type checks of your own `.css` imports, add a `css.d.ts` file (see the example).
- Use the VS Code theme: import `@vscode-aitoolbelt/base.css` and use the CSS variables
  `--vscode-*` (for example `var(--vscode-foreground)`).

## Virtual modules

| Module                        | Use in      | Exports                                                                                                                  |
| ----------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------ |
| `@vscode-aitoolbelt/react`    | `view.tsx`  | `useVSCode()` returns `{ postMessage, registerOnMessageReceive, unregisterOnMessageReceive, getState, setState }`; `APP` |
| `@vscode-aitoolbelt/base.css` | `view.tsx`  | Nothing. The import adds the base style of VS Code WebViews (theme colors, fonts).                                       |
| `@vscode-aitoolbelt/node`     | `editor.ts` | `__FILENAME__`, `__DIRNAME__`, `APP`, `storageUri`                                                                       |

`@vscode-aitoolbelt/react`:

| Export                           | Meaning                                                                                          |
| -------------------------------- | ------------------------------------------------------------------------------------------------ |
| `useVSCode()`                    | Returns the API object. It is always the same object, so it is safe in `useEffect` dependencies. |
| `postMessage(data)`              | Sends `data` to `onMessageReceive` of `editor.ts`.                                               |
| `registerOnMessageReceive(fn)`   | Calls `fn(data)` for each message that `editor.ts` sends.                                        |
| `unregisterOnMessageReceive(fn)` | Removes `fn`. Call it in the cleanup of `useEffect`.                                             |
| `getState()`                     | The state that `setState` saved, or `undefined`. Kept while the panel is open.                   |
| `setState(state)`                | Saves a JSON value for `getState`.                                                               |
| `APP`                            | `{ name, displayName, version? }` of the app.                                                    |

`@vscode-aitoolbelt/node`:

| Export         | Meaning                                                                                                                         |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `__FILENAME__` | Path of `editor.ts` on the host.                                                                                                |
| `__DIRNAME__`  | Path of the app folder on the host.                                                                                             |
| `APP`          | `{ name, displayName, version?, root }`. `root` is the app folder as `vscode.Uri`.                                              |
| `storageUri`   | A `vscode.Uri` of a folder for the data of the app. It exists. Use `vscode.Uri.parse(storageUri.toString())` for the full type. |

## `editor.ts`

- Optional. It runs in the VS Code extension host on the host, with the rights of the user.
  Paths are host paths, not container paths.
- It must export `async function onMessageReceive(e)`. `e` is one object:
  `const { data, postMessage } = e;`. `data` is the message of the view. `postMessage(data)`
  sends data to the view and resolves to `true` when it was delivered.
- It may export `onClose()`. It runs when the panel closes.
- Imports that work: `vscode` (the full VS Code API), Node.js built-in modules (`node:fs`, ...),
  `@vscode-aitoolbelt/node`, relative files of the app, and npm packages by name.
- An error in `onMessageReceive` is shown in the panel. The panel stays open and handles the next
  messages.

## `.manifest`

JSON5. All keys are optional. Unknown keys are ignored with a warning.

| Key           | Type   | Meaning                                         |
| ------------- | ------ | ----------------------------------------------- |
| `author`      | string | The author.                                     |
| `displayName` | string | The title of the panel. Default: the app name.  |
| `description` | string | A short text about the app.                     |
| `version`     | string | A semantic version like `1.0.0`. Else an error. |

## `package.json` and packages

- Packages in `dependencies`, `optionalDependencies` or `peerDependencies` are installed by
  VS Code on the host. Without them (only `devDependencies`, or no `package.json`), no install
  is needed and the app runs without Node.js on the host. Prefer apps without dependencies.
- Put types only into `devDependencies`: `@types/react` for `view.tsx`, and `@types/vscode` (and
  `@types/node` when you use Node.js modules) for `editor.ts`. `aitoolbelt.d.ts` has no types of
  `vscode` or Node.js.
- Add a lock file when there are dependencies: run `npm install` in the app folder, which
  writes `package-lock.json`. VS Code uses the manager of the lock file. Without a lock file it
  uses the first one found of npm, pnpm, yarn, bun, and the versions can differ.
- The install never runs package scripts (`--ignore-scripts`). Packages that need an install
  script do not work.
- For apps in `/workspace`, VS Code never uses their own `node_modules`. It installs the
  packages from `package.json` and the lock file into its own folder on the host.
- Config files of package managers (`.npmrc`, `.pnpmfile.cjs`, `.yarnrc.yml`, ...) are part of
  the app and of the review. `.pnpmfile.cjs` and yarn plugins run code during an install by the
  user. Do not add them.
- Packages for `view.tsx` must work in a browser.

## Import rules

- Relative imports must stay inside the app folder. Never use `../` to leave it, absolute paths
  or URLs.
- Import packages only by their name (`import { format } from 'date-fns'`), never with a path
  like `./node_modules/...`.
- Symbolic links are not allowed in a submitted app.

## Limits

| Limit                          | Value                                                  |
| ------------------------------ | ------------------------------------------------------ |
| Files of an app                | 5,000 files at most, without `node_modules`            |
| Size of an app                 | 200 MB at most, without `node_modules`                 |
| `message` of vscode_submit_app | 2,000 characters at most                               |
| Rounds of one review           | 20 rounds at most; round 21 is refused and blocks      |
| Waiting reviews                | 3 apps per environment at most                         |
| vscode_get_app_review          | 3 calls per review and round                           |
| Reviews                        | Removed 7 days after their last change                 |
| Approved app versions          | 500 approved versions are kept; older ones are dropped |
| Explorer entry "Run app"       | For the first 1,000 `view.tsx` files of a window       |
| Cache on the host              | Folders that were not used for 30 days are removed     |

## Hot reload

Hot reload is off by default (setting `aitoolbelt.apps.hotReload`). Then nothing happens when you
change an app: the user sees the new version only when they run the app again. The user may turn
hot reload on. Only then, and only for an app below `/workspace`, the open panel shows "The app
was changed on disk." with **Review and Reload**. It never runs your changes without the approval
of the user. To get a changed app reviewed, call `vscode_submit_app` once and stop. Do not expect
that the app reloads on its own.

## Review

`vscode_submit_app` copies the files at once and answers at once with the review id and the
round. Later changes to the folder are not part of this round. The user then can try the app,
and request changes, reject it, or approve and save it. The result comes into your terminal as
a new message:

| Result            | What you do                                                                                                                     |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Changes requested | Change the app in the same folder, then call `vscode_submit_app` again with the same path.                                      |
| Rejected          | Stop working on this app. Do not submit it again unless the user asks you to.                                                   |
| Approved          | The message gives the /workspace path of the saved app, or says "saved on the host, outside the container". Nothing more to do. |

Rules (they prevent endless loops):

- Submit only once per round, then wait for the result in your terminal. While the user has
  not decided, a new submit of the same app is refused: "The review of round 1 is still open.
  Do not submit again. The result comes into your terminal." Never submit in a loop.
- If the call of `vscode_submit_app` times out, do not submit again. The result comes into your
  terminal.
- Only after "Changes requested" a submit of the same app name is the next round of the same
  review.
- A review has at most 20 rounds. Round 21 is refused, and the review is closed as rejected.
  Then every submit of this app name is refused until the user allows new submissions:
  "Ask the user to allow new submissions in VS Code. Do not submit again." The user can do this
  with the command **AI Tools: Show app reviews**.
- At most 3 apps of one environment wait for the review of the user at the same time. Then a
  submit of a new app name is refused: "Three apps are waiting for the user's review. Do not
  submit again. The results come into your terminal."
- After a rejection or an approval the review is closed. A new submit starts a new review.
- Do not call `vscode_get_app_review` to wait. Call it only when the user says that the result
  did not arrive in your terminal. While the user did not decide, it answers:
  "Do not call this tool again. The result comes into your terminal."
  After 3 calls in one round it answers with an error and without new data.
- Call `vscode_get_app_documentation` once per task. The text does not change.

## Full example: `todo-list`

A todo list. The view sends the items to `editor.ts`, which saves them in `storageUri`. The
app has no dependencies, so it needs no install.

#### `view.tsx`

```tsx
import { useEffect, useState } from 'react';
import { APP, useVSCode } from '@vscode-aitoolbelt/react';
import '@vscode-aitoolbelt/base.css';
import './view.css';

interface Todo {
  id: number;
  text: string;
  done: boolean;
}

// The messages that editor.ts sends to the view.
type FromEditor = { type: 'todos'; todos: Todo[] } | { type: 'saved'; count: number };

export default function View() {
  const vscode = useVSCode();
  const [todos, setTodos] = useState<Todo[]>([]);
  // The draft text survives when the panel is hidden and shown again.
  const [draft, setDraft] = useState(
    () => (vscode.getState() as { draft?: string } | undefined)?.draft ?? '',
  );
  const [status, setStatus] = useState('Loading...');

  useEffect(() => {
    const onMessage = (data: unknown): void => {
      const message = data as FromEditor;
      if (message.type === 'todos') {
        setTodos(message.todos);
        setStatus(`${String(message.todos.length)} items`);
      } else if (message.type === 'saved') {
        setStatus(`Saved ${String(message.count)} items.`);
      }
    };
    vscode.registerOnMessageReceive(onMessage);
    // Ask editor.ts for the saved items.
    vscode.postMessage({ type: 'load' });
    return () => {
      vscode.unregisterOnMessageReceive(onMessage);
    };
  }, [vscode]);

  const changeDraft = (text: string): void => {
    setDraft(text);
    vscode.setState({ draft: text });
  };

  const save = (next: Todo[]): void => {
    setTodos(next);
    vscode.postMessage({ type: 'save', todos: next });
  };

  const add = (): void => {
    if (draft.trim() === '') {
      return;
    }
    save([...todos, { id: Date.now(), text: draft.trim(), done: false }]);
    changeDraft('');
  };

  const toggle = (id: number): void => {
    save(todos.map((todo) => (todo.id === id ? { ...todo, done: !todo.done } : todo)));
  };

  return (
    <main>
      <h1>{APP.displayName}</h1>
      <div className="row">
        <input
          value={draft}
          placeholder="New item"
          onChange={(event) => {
            changeDraft(event.target.value);
          }}
        />
        <button onClick={add}>Add</button>
      </div>
      <ul>
        {todos.map((todo) => (
          <li key={todo.id} className={todo.done ? 'done' : ''}>
            <label>
              <input
                type="checkbox"
                checked={todo.done}
                onChange={() => {
                  toggle(todo.id);
                }}
              />{' '}
              {todo.text}
            </label>
          </li>
        ))}
      </ul>
      <p>{status}</p>
    </main>
  );
}
```

#### `view.css`

```css
.row {
  display: flex;
  gap: 8px;
}

.done {
  text-decoration: line-through;
  opacity: 0.7;
}
```

#### `css.d.ts`

```ts
// Lets TypeScript accept `import './view.css';`. The bundler of AI ToolBelt loads the CSS.
declare module '*.css';
```

#### `editor.ts`

```ts
import * as vscode from 'vscode';
import { APP, storageUri } from '@vscode-aitoolbelt/node';

interface Todo {
  id: number;
  text: string;
  done: boolean;
}

// The messages that the view sends to editor.ts.
type FromView = { type: 'load' } | { type: 'save'; todos: Todo[] };

// storageUri is a vscode.Uri. aitoolbelt.d.ts gives it a small type, so parse it for the full type.
const file = vscode.Uri.joinPath(vscode.Uri.parse(storageUri.toString()), 'todos.json');

async function readTodos(): Promise<Todo[]> {
  try {
    const bytes = await vscode.workspace.fs.readFile(file);
    return JSON.parse(new TextDecoder().decode(bytes)) as Todo[];
  } catch {
    return []; // No file yet.
  }
}

// Runs in the extension host for each message of the view.
export async function onMessageReceive(e: {
  data: unknown;
  postMessage(data: unknown): Promise<boolean>;
}): Promise<void> {
  const { data, postMessage } = e;
  const message = data as FromView;
  if (message.type === 'load') {
    await postMessage({ type: 'todos', todos: await readTodos() });
  } else if (message.type === 'save') {
    const text = JSON.stringify(message.todos, null, 2);
    await vscode.workspace.fs.writeFile(file, new TextEncoder().encode(text));
    await postMessage({ type: 'saved', count: message.todos.length });
  }
}

// Optional: runs when the panel closes.
export function onClose(): void {
  console.log(`${APP.displayName} was closed.`);
}
```

#### `.manifest`

```json5
{
  author: 'AI ToolBelt',
  displayName: 'Todo List',
  description: 'A small todo list. The items are saved in the storage folder of the app.',
  version: '1.0.0',
}
```

#### `package.json`

```json
{
  "name": "todo-list",
  "version": "1.0.0",
  "private": true,
  "devDependencies": {
    "@types/react": "19.3.4",
    "@types/vscode": "1.150.0"
  }
}
```

#### `tsconfig.json`

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "jsx": "react-jsx",
    "strict": true,
    "noEmit": true,
    "skipLibCheck": true
  },
  "include": ["*.ts", "*.tsx", "aitoolbelt.d.ts"]
}
```

#### `aitoolbelt.d.ts`

```ts
// Types of the virtual modules that AI ToolBelt gives to every app.
declare module '@vscode-aitoolbelt/react' {
  export interface UseVSCode {
    /** Sends data to editor.ts. */
    postMessage(data: unknown): void;
    /** Calls fn for each message that editor.ts sends. */
    registerOnMessageReceive(fn: (data: unknown) => void): void;
    unregisterOnMessageReceive(fn: (data: unknown) => void): void;
    /** The saved state of the view. */
    getState(): unknown;
    setState(state: unknown): void;
  }
  export function useVSCode(): UseVSCode;
  export const APP: { name: string; displayName: string; version?: string };
}

declare module '@vscode-aitoolbelt/node' {
  interface Uri {
    readonly scheme: string;
    readonly path: string;
    readonly fsPath: string;
    toString(): string;
  }
  export const __FILENAME__: string;
  export const __DIRNAME__: string;
  export const APP: {
    name: string;
    displayName: string;
    version?: string;
    /** The folder of the app. */
    root: Uri;
  };
  /** A folder where the app can keep its data. */
  export const storageUri: Uri;
}

declare module '@vscode-aitoolbelt/base.css' {}
```
