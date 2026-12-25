// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Text editor features of .ai-prompt files: completion, hover and diagnostics.
// Thin: the decisions are in completion.ts and paths.ts.

import path from 'node:path';

import * as vscode from 'vscode';

import { findEnvironmentFolders } from '../environment/detection';
import {
  buildNameEntries,
  completionSiteAt,
  describePlaceholder,
  escapeArgument,
  unescapeArgument,
  pathCheckTargets,
  placeholderAt,
  splitPathPrefix,
  takesPathArgument,
  templateProblems,
  TYPE_DESCRIPTIONS,
  type NameEntry,
} from './completion';
import type { MessageRef } from './messages';
import { checkInside, resolveArgumentPath } from './paths';
import { readEnvironmentVariable } from './resolver';
import { CONSTANT_NAMES, PLACEHOLDER_TYPES, collectFields, parseTemplate } from './template';
import { translatePromptMessage } from './translate';

const LANGUAGE_ID = 'ai-prompt';
const DEBOUNCE_MS = 300;
const CONTAINER_WORKSPACE = '/workspace';

/** The coding environment folder that contains the document, if there is one. */
async function environmentOf(
  document: vscode.TextDocument,
): Promise<vscode.WorkspaceFolder | undefined> {
  const folder = vscode.workspace.getWorkspaceFolder(document.uri);
  if (!folder) {
    return undefined;
  }
  const environments = await findEnvironmentFolders();
  return environments.find((e) => e.uri.toString() === folder.uri.toString());
}

function translate(message: MessageRef): string {
  return translatePromptMessage(vscode.l10n, message.id, message.args);
}

function toRange(document: vscode.TextDocument, start: number, end: number): vscode.Range {
  return new vscode.Range(document.positionAt(start), document.positionAt(end));
}

function entryKind(kind: NameEntry['kind']): vscode.CompletionItemKind {
  switch (kind) {
    case 'constant':
      return vscode.CompletionItemKind.Constant;
    case 'field':
      return vscode.CompletionItemKind.Variable;
    case 'env':
      return vscode.CompletionItemKind.Value;
    case 'snippet':
      return vscode.CompletionItemKind.Snippet;
  }
}

class PromptCompletionProvider implements vscode.CompletionItemProvider {
  async provideCompletionItems(
    document: vscode.TextDocument,
    position: vscode.Position,
  ): Promise<vscode.CompletionItem[]> {
    const line = document.lineAt(position.line).text;
    const site = completionSiteAt(line, position.character);
    const replace = (start: number, end: number): vscode.Range =>
      new vscode.Range(position.line, start, position.line, end);

    if (site.kind === 'name') {
      const parsed = parseTemplate(document.getText());
      const entries = buildNameEntries(
        collectFields(parsed).fields,
        Object.keys(process.env).sort(),
      );
      // The editor may have added the closing brace already.
      const needsBrace = line.charAt(position.character) !== '}';
      return entries.map((entry, index) => {
        const label = entry.labelMessage ? translate(entry.labelMessage) : entry.label;
        const item = new vscode.CompletionItem(label, entryKind(entry.kind));
        item.detail = translate(entry.detail);
        item.sortText = `${entry.kind === 'env' ? '1' : '0'}${String(index).padStart(5, '0')}`;
        const text = entry.insertText + (needsBrace ? '}' : '');
        item.insertText = entry.snippet ? new vscode.SnippetString(text) : text;
        item.range = replace(site.replace.start, site.replace.end);
        return item;
      });
    }

    if (site.kind === 'type') {
      return PLACEHOLDER_TYPES.map((type, index) => {
        const item = new vscode.CompletionItem(type, vscode.CompletionItemKind.Keyword);
        item.detail = translatePromptMessage(vscode.l10n, TYPE_DESCRIPTIONS[type]);
        item.sortText = String(index).padStart(2, '0');
        item.range = replace(site.replace.start, site.replace.end);
        return item;
      });
    }

    if (site.kind === 'argument' && takesPathArgument(site.type)) {
      return this.pathItems(
        document,
        site.prefix,
        replace(site.replace.end - splitPathPrefix(site.prefix).base.length, site.replace.end),
      );
    }
    return [];
  }

  private async pathItems(
    document: vscode.TextDocument,
    prefix: string,
    range: vscode.Range,
  ): Promise<vscode.CompletionItem[]> {
    // The typed text can have escapes (for example "it\\'s"): the folder name has none.
    const dir = unescapeArgument(splitPathPrefix(prefix).dir);
    let folderUri: vscode.Uri;
    if (dir === CONTAINER_WORKSPACE + '/' || dir.startsWith(CONTAINER_WORKSPACE + '/')) {
      const environment = await environmentOf(document);
      if (!environment) {
        return [];
      }
      const rest = dir
        .slice(CONTAINER_WORKSPACE.length)
        .split('/')
        .filter((p) => p !== '');
      folderUri = vscode.Uri.joinPath(environment.uri, 'workspace', ...rest);
    } else if (dir.startsWith('/') || /^[A-Za-z]:/.test(dir)) {
      return [];
    } else {
      folderUri = vscode.Uri.joinPath(
        document.uri,
        '..',
        ...dir.split('/').filter((p) => p !== ''),
      );
    }

    let entries: [string, vscode.FileType][];
    try {
      entries = await vscode.workspace.fs.readDirectory(folderUri);
    } catch {
      return [];
    }
    return entries.map(([name, type]) => {
      const isFolder = (type & vscode.FileType.Directory) !== 0;
      const item = new vscode.CompletionItem(
        isFolder ? `${name}/` : name,
        isFolder ? vscode.CompletionItemKind.Folder : vscode.CompletionItemKind.File,
      );
      // The name goes into an argument in single quotes: quotes and backslashes need a "\\".
      item.insertText = escapeArgument(isFolder ? `${name}/` : name);
      item.range = range;
      item.sortText = `${isFolder ? '0' : '1'}${name}`;
      if (isFolder) {
        // Show the content of the folder right away.
        item.command = { command: 'editor.action.triggerSuggest', title: '' };
      }
      return item;
    });
  }
}

class PromptHoverProvider implements vscode.HoverProvider {
  async provideHover(
    document: vscode.TextDocument,
    position: vscode.Position,
  ): Promise<vscode.Hover | undefined> {
    const parsed = parseTemplate(document.getText());
    const placeholder = placeholderAt(parsed, document.offsetAt(position));
    if (!placeholder) {
      return undefined;
    }
    const { title, description } = describePlaceholder(placeholder);
    const markdown = new vscode.MarkdownString();
    markdown.appendText(title);
    markdown.appendMarkdown('\n\n');
    markdown.appendText(translate(description));

    if (placeholder.type === 'env') {
      // Same rules as the form (on Windows the names are case-insensitive).
      const value =
        readEnvironmentVariable(process.env, process.platform, placeholder.name) ??
        placeholder.argument;
      markdown.appendMarkdown('\n\n');
      markdown.appendText(
        value === undefined
          ? vscode.l10n.t('Value: this variable is not set.')
          : vscode.l10n.t('Value: {0}', value),
      );
    } else if (placeholder.type === 'const') {
      let value: string | undefined = CONTAINER_WORKSPACE;
      if (placeholder.name === CONSTANT_NAMES[0]) {
        value = (await environmentOf(document))?.name;
      }
      markdown.appendMarkdown('\n\n');
      markdown.appendText(
        value === undefined
          ? vscode.l10n.t('Value: depends on the coding environment.')
          : vscode.l10n.t('Value: {0}', value),
      );
    }
    return new vscode.Hover(
      markdown,
      toRange(document, placeholder.range.start, placeholder.range.end),
    );
  }
}

async function computeDiagnostics(document: vscode.TextDocument): Promise<vscode.Diagnostic[]> {
  const parsed = parseTemplate(document.getText());
  const diagnostics = templateProblems(parsed).map(
    (problem) =>
      new vscode.Diagnostic(
        toRange(document, problem.range.start, problem.range.end),
        translatePromptMessage(vscode.l10n, problem.id, problem.args),
        vscode.DiagnosticSeverity.Error,
      ),
  );

  const targets = pathCheckTargets(parsed);
  const environment = targets.length > 0 ? await environmentOf(document) : undefined;
  if (!environment) {
    // Not in a coding environment: the paths cannot be checked.
    return diagnostics;
  }
  const environmentDir = environment.uri.fsPath;
  const workspaceDir = path.join(environmentDir, 'workspace');
  const promptDir = path.dirname(document.uri.fsPath);

  for (const { placeholder, root } of targets) {
    const range = placeholder.argumentRange;
    if (placeholder.argument === undefined || !range) {
      continue;
    }
    const target = resolveArgumentPath(placeholder.argument, promptDir, workspaceDir);
    const rootDir = root === 'workspace' ? workspaceDir : environmentDir;
    const result = await checkInside(rootDir, target);
    if (result === 'missing') {
      diagnostics.push(
        new vscode.Diagnostic(
          toRange(document, range.start, range.end),
          vscode.l10n.t('The file or folder does not exist.'),
          vscode.DiagnosticSeverity.Warning,
        ),
      );
    } else if (result === 'outside') {
      diagnostics.push(
        new vscode.Diagnostic(
          toRange(document, range.start, range.end),
          root === 'workspace'
            ? vscode.l10n.t(
                'The path must be inside the "workspace" folder of the coding environment.',
              )
            : vscode.l10n.t('The path must be inside the folder of the coding environment.'),
          vscode.DiagnosticSeverity.Error,
        ),
      );
    }
  }
  return diagnostics;
}

export function registerPromptLanguageFeatures(context: vscode.ExtensionContext): void {
  const selector: vscode.DocumentSelector = { language: LANGUAGE_ID };
  const collection = vscode.languages.createDiagnosticCollection('aitoolbelt.prompt');
  const timers = new Map<string, ReturnType<typeof setTimeout>>();

  const update = async (document: vscode.TextDocument): Promise<void> => {
    if (document.languageId !== LANGUAGE_ID) {
      return;
    }
    const version = document.version;
    const diagnostics = await computeDiagnostics(document);
    // The text changed while we checked: a newer run will set the result.
    if (document.version === version && !document.isClosed) {
      collection.set(document.uri, diagnostics);
    }
  };

  const schedule = (document: vscode.TextDocument): void => {
    const key = document.uri.toString();
    clearTimeout(timers.get(key));
    timers.set(
      key,
      setTimeout(() => {
        timers.delete(key);
        void update(document);
      }, DEBOUNCE_MS),
    );
  };

  context.subscriptions.push(
    collection,
    {
      dispose: () => {
        for (const timer of timers.values()) {
          clearTimeout(timer);
        }
      },
    },
    vscode.languages.registerCompletionItemProvider(
      selector,
      new PromptCompletionProvider(),
      '{',
      ':',
      "'",
      '/',
    ),
    vscode.languages.registerHoverProvider(selector, new PromptHoverProvider()),
    vscode.workspace.onDidOpenTextDocument((document) => void update(document)),
    vscode.workspace.onDidChangeTextDocument((event) => {
      if (event.document.languageId === LANGUAGE_ID) {
        schedule(event.document);
      }
    }),
    vscode.workspace.onDidCloseTextDocument((document) => {
      const key = document.uri.toString();
      clearTimeout(timers.get(key));
      timers.delete(key);
      collection.delete(document.uri);
    }),
  );

  for (const document of vscode.workspace.textDocuments) {
    void update(document);
  }
}
