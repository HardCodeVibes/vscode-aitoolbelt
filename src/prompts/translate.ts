// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Translations of the English texts of the pure prompt modules. Every text is a literal string
// in an `l10n.t` call, so the l10n tooling finds it. No vscode import: the extension passes
// `vscode.l10n`, and the tests pass a fake that checks every text.

import type { PromptMessageId } from './messages';
import { PathChangedError } from './paths';
import type { ResolveMessage } from './resolver';
import { ScriptError } from './scriptRunner';
import { SEND_BLOCK_REASONS } from './send';

/** The part of `vscode.l10n` that this module uses. */
export interface L10n {
  t(message: string, ...args: string[]): string;
}

/** Translates a text of messages.ts. */
export function translatePromptMessage(
  l10n: L10n,
  id: PromptMessageId,
  args: readonly string[] = [],
): string {
  const a = (index: number): string => args[index] ?? '';
  switch (id) {
    case 'notClosed':
      return l10n.t('The placeholder is not closed. Add "}".');
    case 'argumentNeedsQuotes':
      return l10n.t("The argument must be in single quotes, like 'value'.");
    case 'argumentNotClosed':
      return l10n.t('The argument is not closed. Add a single quote.');
    case 'onlyBraceAfterArgument':
      return l10n.t('Only "}" is allowed after the argument.');
    case 'unknownType':
      return l10n.t('Unknown type "{0}". Use: {1}.', a(0), a(1));
    case 'emptyName':
      return l10n.t('The name is empty.');
    case 'notAConstant':
      return l10n.t('"{0}" is not a constant. Known constants: {1}.', a(0), a(1));
    case 'constantWithType':
      return l10n.t('{0} is a constant. Use {1} without a type.', a(0), a(1));
    case 'noArgument':
      return l10n.t('The type "{0}" has no argument.', a(0));
    case 'onlyInApi':
      return l10n.t('The type "{0}" works only in API requests.', a(0));
    case 'badVariableName':
      return l10n.t(
        '"{0}" is not a name of a variable. Use only letters (A to Z), digits, "_", "-" and ".".',
        a(0),
      );
    case 'nameUsedTwice':
      return l10n.t('The name "{0}" is already used with another type or argument.', a(0));
    case 'typeText':
      return l10n.t('One line of text. You type it in the form. This is the default type.');
    case 'typeMultiline':
      return l10n.t('Several lines of text. You type it in the form.');
    case 'typeFile':
      return l10n.t(
        "The text of a file, copied 1:1. Optional argument: the file path, like './notes.md'.",
      );
    case 'typePath':
      return l10n.t(
        "The full path of a file or folder, as the agent sees it. Optional argument: the path, like './src'.",
      );
    case 'typeScript':
      return l10n.t(
        "The result of a script (.ts or .js). Optional argument: the script path, like './info.ts'.",
      );
    case 'typeEnv':
      return l10n.t(
        "The value of an environment variable. Optional argument: the default value, like 'dev'.",
      );
    case 'typeConst':
      return l10n.t('A known constant. The type can be left out.');
    case 'typeSecret':
      return l10n.t('A secret of an API request. VS Code stores it and never shows it.');
    case 'typeDotenv':
      return l10n.t('The value of a variable in the .env file beside the OpenAPI file.');
    case 'typeUpload':
      return l10n.t(
        "A file of an API request. It is sent as it is. Optional argument: the file path, like './photo.png'.",
      );
    case 'constantWorkspaceName':
      return l10n.t('The name of the workspace folder of the coding environment.');
    case 'constantWorkspacePath':
      return l10n.t('The path of the workspace in the container: /workspace.');
    case 'usedInFile':
      return l10n.t('Already used in this file ({0}).', a(0));
    case 'newField':
      return l10n.t('New {0} field', a(0));
    case 'environmentVariable':
      return l10n.t('Environment variable of this machine.');
    case 'scriptCancelled':
      return l10n.t('The script was cancelled.');
    case 'cannotReadScript':
      return l10n.t('Cannot read the script: {0}', a(0));
    case 'noExecute':
      return l10n.t('The script has no exported function execute(ctx).');
    case 'moduleNotFound':
      return l10n.t("Cannot find the module '{0}'.", a(0));
    case 'moduleNotLoaded':
      return l10n.t('The module was not loaded.');
  }
}

/** Translates a text of RESOLVE_MESSAGES (resolver.ts). */
export function translateResolveMessage(
  l10n: L10n,
  key: ResolveMessage,
  ...args: string[]
): string {
  switch (key) {
    case 'noEnvironment':
      return l10n.t('This file is not in a coding environment.');
    case 'missing':
      return l10n.t('The file or folder does not exist.');
    case 'outsideEnvironment':
      return l10n.t('The path must be inside the folder of the coding environment.');
    case 'outsideWorkspace':
      return l10n.t('The path must be inside the "workspace" folder of the coding environment.');
    case 'outsideFolder':
      return l10n.t('The path must be inside the workspace folder of this file.');
    case 'notAFile':
      return l10n.t('This is not a file.');
    case 'tooBig':
      return l10n.t('The file is larger than 1 MB.');
    case 'binary':
      return l10n.t('The file is not a text file. It contains a NUL byte.');
    case 'readFailed':
      return l10n.t('Cannot read the file: {0}', args[0] ?? '');
    case 'changed':
      return l10n.t('The file changed while it was read. Try again.');
    case 'untrusted':
      return l10n.t('Trust this folder to run scripts.');
    case 'queued':
      return l10n.t('Waits for the other scripts.');
    case 'notSet':
      return l10n.t('The variable is not set.');
    case 'notInDotenv':
      return l10n.t('{0} is not in {1}.', args[0] ?? '', args[1] ?? '');
    case 'noDotenv':
      return l10n.t('There is no .env file for {0}.', args[0] ?? '');
    case 'uploadTooBig':
      return l10n.t('The file is larger than 50 MB.');
    case 'uploadFailed':
      return l10n.t('Cannot read the file.');
  }
}

/** Translates a reason of SEND_BLOCK_REASONS (send.ts). Other text is returned as it is. */
export function translateSendBlockReason(
  l10n: L10n,
  reason: string,
  canChooseEnvironment: boolean,
): string {
  switch (reason) {
    case SEND_BLOCK_REASONS.noEnvironment:
      // A file outside every environment: the user picks one in the form.
      return canChooseEnvironment
        ? l10n.t('Choose a coding environment first.')
        : l10n.t('Save this file in a coding environment to use it.');
    case SEND_BLOCK_REASONS.untrusted:
      return l10n.t('Trust this folder to run the scripts of this file.');
    case SEND_BLOCK_REASONS.templateErrors:
      return l10n.t('Fix the errors in the template first.');
    case SEND_BLOCK_REASONS.fieldErrors:
      return l10n.t('Fix the errors in the fields first.');
    case SEND_BLOCK_REASONS.needsApproval:
      return l10n.t('Allow or run the scripts of this file first.');
    case SEND_BLOCK_REASONS.running:
      return l10n.t('Wait until the scripts are done.');
    case SEND_BLOCK_REASONS.missingChoices:
      return l10n.t('Choose a file for every field first.');
    case SEND_BLOCK_REASONS.noTarget:
      return l10n.t('Open an AI agent of this coding environment first.');
    default:
      return reason;
  }
}

/** The text of an error of a script run: translated when it is a text of this extension. */
export function translateErrorText(l10n: L10n, error: unknown): string {
  if (error instanceof ScriptError && error.messageId !== undefined) {
    return translatePromptMessage(l10n, error.messageId, error.messageArgs);
  }
  if (error instanceof PathChangedError) {
    return translateResolveMessage(l10n, 'changed');
  }
  return error instanceof Error ? error.message : String(error);
}
