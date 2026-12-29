// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// English texts of the pure prompt modules (parser, completion, script runner), by a stable id.
// Pure: no imports. The extension translates them with `translatePromptMessage` (translate.ts),
// which calls `vscode.l10n.t` with literal strings.

export const PROMPT_MESSAGES = {
  // template.ts
  notClosed: 'The placeholder is not closed. Add "}".',
  argumentNeedsQuotes: "The argument must be in single quotes, like 'value'.",
  argumentNotClosed: 'The argument is not closed. Add a single quote.',
  onlyBraceAfterArgument: 'Only "}" is allowed after the argument.',
  unknownType: 'Unknown type "{0}". Use: {1}.',
  emptyName: 'The name is empty.',
  notAConstant: '"{0}" is not a constant. Known constants: {1}.',
  // {1} is the whole placeholder: VS Code's l10n.t does not format "{0}" right after a "{".
  constantWithType: '{0} is a constant. Use {1} without a type.',
  noArgument: 'The type "{0}" has no argument.',
  onlyInApi: 'The type "{0}" works only in API requests.',
  badVariableName:
    '"{0}" is not a name of a variable. Use only letters (A to Z), digits, "_", "-" and ".".',
  nameUsedTwice: 'The name "{0}" is already used with another type or argument.',
  // completion.ts
  typeText: 'One line of text. You type it in the form. This is the default type.',
  typeMultiline: 'Several lines of text. You type it in the form.',
  typeFile: "The text of a file, copied 1:1. Optional argument: the file path, like './notes.md'.",
  typePath:
    "The full path of a file or folder, as the agent sees it. Optional argument: the path, like './src'.",
  typeScript:
    "The result of a script (.ts or .js). Optional argument: the script path, like './info.ts'.",
  typeEnv:
    "The value of an environment variable. Optional argument: the default value, like 'dev'.",
  typeConst: 'A known constant. The type can be left out.',
  typeSecret: 'A secret of an API request. VS Code stores it and never shows it.',
  typeDotenv: 'The value of a variable in the .env file beside the OpenAPI file.',
  typeUpload:
    "A file of an API request. It is sent as it is. Optional argument: the file path, like './photo.png'.",
  constantWorkspaceName: 'The name of the workspace folder of the coding environment.',
  constantWorkspacePath: 'The path of the workspace in the container: /workspace.',
  usedInFile: 'Already used in this file ({0}).',
  newField: 'New {0} field',
  environmentVariable: 'Environment variable of this machine.',
  // scriptRunner.ts
  scriptCancelled: 'The script was cancelled.',
  cannotReadScript: 'Cannot read the script: {0}',
  noExecute: 'The script has no exported function execute(ctx).',
  moduleNotFound: "Cannot find the module '{0}'.",
  moduleNotLoaded: 'The module was not loaded.',
} as const;

export type PromptMessageId = keyof typeof PROMPT_MESSAGES;

/** A text of a pure module: its id and the values for "{0}", "{1}", ... */
export interface MessageRef {
  id: PromptMessageId;
  args: string[];
}

/** Puts the arguments into "{0}", "{1}", ... (like vscode.l10n.t). */
export function formatMessage(text: string, args: readonly string[]): string {
  return text.replace(/\{(\d+)\}/g, (match, index: string) => args[Number(index)] ?? match);
}

/** The English text of a message. */
export function englishMessage(id: PromptMessageId, ...args: string[]): string {
  return formatMessage(PROMPT_MESSAGES[id], args);
}
