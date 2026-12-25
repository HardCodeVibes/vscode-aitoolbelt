// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: checks the name of a new AI app and makes the files of the example app.
import type { AppFile } from './contentHash';
import { AI_APP_EXT } from './manifest';

const FORBIDDEN_CHARACTERS = /[/\\:*?"<>|]/;
// Windows cannot create these names, also not with an extension ("nul.txt").
const RESERVED_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

function hasControlCharacter(text: string): boolean {
  for (let index = 0; index < text.length; index++) {
    if (text.charCodeAt(index) < 32) {
      return true;
    }
  }
  return false;
}

export type AppNameProblem =
  | 'empty'
  | 'badCharacter'
  | 'leadingDot'
  | 'trailingDotOrSpace'
  | 'aiAppExtension'
  | 'reserved'
  | 'exists';

/**
 * Returns the problem of an app name as a code, or undefined when the name is fine.
 * The caller shows a translated text for the code.
 * `existing` are the names in the chosen folder; they are compared without letter case.
 */
export function validateAppName(
  name: string,
  existing: readonly string[],
): AppNameProblem | undefined {
  if (name.trim() === '') {
    return 'empty';
  }
  if (FORBIDDEN_CHARACTERS.test(name) || hasControlCharacter(name)) {
    return 'badCharacter';
  }
  if (name.startsWith('.')) {
    return 'leadingDot';
  }
  if (name.endsWith('.') || name.endsWith(' ')) {
    return 'trailingDotOrSpace';
  }
  if (name.toLowerCase().endsWith(AI_APP_EXT)) {
    return 'aiAppExtension';
  }
  const firstPart = name.split('.')[0] ?? name;
  if (RESERVED_NAMES.test(firstPart.trimEnd())) {
    return 'reserved';
  }
  const lower = name.toLowerCase();
  if (existing.some((entry) => entry.toLowerCase() === lower)) {
    return 'exists';
  }
  return undefined;
}

/** A valid npm package name for the package.json of the example app. */
function packageName(name: string): string {
  const cleaned = name
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[._-]+|-+$/g, '');
  return cleaned === '' ? 'app' : cleaned;
}

const VIEW = [
  "import { useEffect, useState } from 'react';",
  "import { useVSCode } from '@vscode-aitoolbelt/react';",
  "import '@vscode-aitoolbelt/base.css';",
  '',
  '// The view runs in the WebView. It talks to editor.ts with messages.',
  'export default function View() {',
  '  const vscode = useVSCode();',
  '  const [count, setCount] = useState(0);',
  "  const [answer, setAnswer] = useState('No answer yet.');",
  '',
  '  useEffect(() => {',
  '    // editor.ts sends its answer back to this handler.',
  '    const onMessage = (data: unknown): void => {',
  '      setAnswer(JSON.stringify(data));',
  '    };',
  '    vscode.registerOnMessageReceive(onMessage);',
  '    return () => {',
  '      vscode.unregisterOnMessageReceive(onMessage);',
  '    };',
  '  }, [vscode]);',
  '',
  '  const ping = (): void => {',
  '    const next = count + 1;',
  '    setCount(next);',
  "    vscode.postMessage({ type: 'ping', count: next });",
  '  };',
  '',
  '  return (',
  '    <main>',
  '      <h1>Hello from your new app</h1>',
  '      <p>Click the button. The view sends a message to editor.ts. The editor sends an answer back.</p>',
  '      <button onClick={ping}>Ping the editor ({count})</button>',
  '      <p>Answer: {answer}</p>',
  '    </main>',
  '  );',
  '}',
];

const EDITOR = [
  "import { APP } from '@vscode-aitoolbelt/node';",
  '',
  '// editor.ts runs in the extension host. It gets each message of the view.',
  '// Use postMessage to send an answer back to the view.',
  'export async function onMessageReceive(',
  '  e: { data: unknown; postMessage(data: unknown): Promise<boolean> },',
  '): Promise<void> {',
  '  const { data, postMessage } = e;',
  '  await postMessage({ app: APP.name, received: data });',
  '}',
  '',
  '// Optional: runs when the panel closes.',
  'export function onClose(): void {',
  '  // Clean up here.',
  '}',
];

const DECLARATIONS = [
  '// Types of the virtual modules that AI ToolBelt gives to every app.',
  "declare module '@vscode-aitoolbelt/react' {",
  '  export interface UseVSCode {',
  '    /** Sends data to editor.ts. */',
  '    postMessage(data: unknown): void;',
  '    /** Calls fn for each message that editor.ts sends. */',
  '    registerOnMessageReceive(fn: (data: unknown) => void): void;',
  '    unregisterOnMessageReceive(fn: (data: unknown) => void): void;',
  '    /** The saved state of the view. */',
  '    getState(): unknown;',
  '    setState(state: unknown): void;',
  '  }',
  '  export function useVSCode(): UseVSCode;',
  '  export const APP: { name: string; displayName: string; version?: string };',
  '}',
  '',
  "declare module '@vscode-aitoolbelt/node' {",
  '  interface Uri {',
  '    readonly scheme: string;',
  '    readonly path: string;',
  '    readonly fsPath: string;',
  '    toString(): string;',
  '  }',
  '  export const __FILENAME__: string;',
  '  export const __DIRNAME__: string;',
  '  export const APP: {',
  '    name: string;',
  '    displayName: string;',
  '    version?: string;',
  '    /** The folder of the app. */',
  '    root: Uri;',
  '  };',
  '  /** A folder where the app can keep its data. */',
  '  export const storageUri: Uri;',
  '}',
  '',
  "declare module '@vscode-aitoolbelt/base.css' {}",
];

const TSCONFIG = {
  compilerOptions: {
    target: 'ES2022',
    module: 'ESNext',
    moduleResolution: 'Bundler',
    jsx: 'react-jsx',
    strict: true,
    noEmit: true,
    skipLibCheck: true,
  },
  include: ['*.ts', '*.tsx', 'aitoolbelt.d.ts'],
};

/** The files of a new app. The app has no dependencies, so it needs no install. */
export function scaffoldFiles(name: string): AppFile[] {
  const encoder = new TextEncoder();
  const file = (path: string, text: string): AppFile => ({ path, bytes: encoder.encode(text) });
  const json = (value: unknown): string => JSON.stringify(value, null, 2) + '\n';
  return [
    file('view.tsx', VIEW.join('\n') + '\n'),
    file('editor.ts', EDITOR.join('\n') + '\n'),
    // JSON is valid JSON5, so JSON.stringify quotes every name safely.
    file(
      '.manifest',
      json({ displayName: name, description: 'My first AI app.', version: '0.1.0' }),
    ),
    file(
      'package.json',
      json({
        name: packageName(name),
        version: '0.1.0',
        private: true,
        // Only for the types in your code editor. It is not a dependency, so the app runs without an install.
        devDependencies: { '@types/react': '19.3.4' },
      }),
    ),
    file('tsconfig.json', json(TSCONFIG)),
    file('aitoolbelt.d.ts', DECLARATIONS.join('\n') + '\n'),
    file('.gitignore', 'node_modules\n'),
  ];
}
