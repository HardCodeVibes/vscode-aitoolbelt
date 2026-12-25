// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Checks if the table editor may change a CSV or TSV file: rights, size, encoding, settings, formatter.

import * as vscode from 'vscode';

import { findWriteProblem, type SaveSettings, type WriteProblem } from './csv/checks';
import type { CsvTable } from './csv/parse';
import { MAX_WRITE_BYTES } from './limits';

interface DiskText {
  key: string;
  bytes: Uint8Array;
  decodedText: string;
  encodedAgain: Uint8Array;
}

export class CsvFileCheck {
  /** The state of the file at the last check. */
  private checkedFile: string | undefined;
  private disk: DiskText | undefined;

  constructor(private readonly document: vscode.TextDocument) {}

  /** Some file systems keep size and time after a change. */
  forgetFile(): void {
    this.disk = undefined;
  }

  /** Undefined: the file can be changed. */
  async findProblem(table: CsvTable, isDelimiterClear: boolean): Promise<WriteProblem | undefined> {
    const { document } = this;
    const { fs } = vscode.workspace;
    if (fs.isWritableFileSystem(document.uri.scheme) !== true) {
      return { reason: 'place' };
    }
    let disk: DiskText | undefined;
    try {
      const { key, size, permissions } = await this.fileState();
      this.checkedFile = key;
      if (permissions !== 0) {
        return { reason: 'place' };
      }
      if (size > MAX_WRITE_BYTES || table.text.length > MAX_WRITE_BYTES) {
        return { reason: 'size' };
      }
      disk = await this.readDisk(key);
    } catch {
      // For example an untitled document or a deleted file.
      return { reason: 'place' };
    }
    if (disk === undefined) {
      return { reason: 'encoding' };
    }
    const problem = findWriteProblem({
      ...{ isWritable: true, ...disk, table },
      isDelimiterClear,
      ...this.saveSettings,
      formatterChanges: false,
    });
    // Last, because it is slow. It matters only when all other checks are good.
    return problem ?? ((await this.formatterChanges()) ? { reason: 'formatter' } : undefined);
  }

  private async fileState(): Promise<{ key: string; size: number; permissions: number }> {
    const { uri, encoding } = this.document;
    const { size, mtime, permissions = 0 } = await vscode.workspace.fs.stat(uri);
    return { key: [size, mtime, permissions, encoding].join(), size, permissions };
  }

  /** Not each change on the disk changes the document: the line ends or the rights can be new. */
  async isFileChanged(): Promise<boolean> {
    try {
      return (await this.fileState()).key !== this.checkedFile;
    } catch {
      return true;
    }
  }

  get saveSettings(): SaveSettings {
    const config = vscode.workspace.getConfiguration('files', this.document);
    return {
      trimsWhitespace: config.get('trimTrailingWhitespace') === true,
      trimsFinalNewlines: config.get('trimFinalNewlines') === true,
    };
  }

  /** Undefined: VS Code cannot decode the bytes. Rejects when the file cannot be read. */
  private async readDisk(key: string): Promise<DiskText | undefined> {
    if (this.disk?.key === key) {
      return this.disk;
    }
    this.disk = undefined;
    const { encoding, uri } = this.document;
    const bytes = await vscode.workspace.fs.readFile(uri);
    try {
      const decodedText = await vscode.workspace.decode(bytes, { encoding });
      const encodedAgain = await vscode.workspace.encode(decodedText, { encoding });
      this.disk = { key, bytes, decodedText, encodedAgain };
    } catch {
      return undefined;
    }
    return this.disk;
  }

  private async formatterChanges(): Promise<boolean> {
    const { document } = this;
    const config = vscode.workspace.getConfiguration('editor', document);
    if (config.get('formatOnSave') !== true) {
      return false;
    }
    try {
      const edits = await vscode.commands.executeCommand<vscode.TextEdit[] | undefined>(
        'vscode.executeFormatDocumentProvider',
        document.uri,
        {
          tabSize: config.get<number>('tabSize') ?? 4,
          insertSpaces: config.get<boolean>('insertSpaces') ?? true,
        },
      );
      return (edits?.length ?? 0) > 0;
    } catch {
      // Not known: do not risk it.
      return true;
    }
  }
}
