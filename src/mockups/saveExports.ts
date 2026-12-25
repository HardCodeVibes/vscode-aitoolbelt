// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Saves exported designs where the user wants.

import * as vscode from 'vscode';

import { buildZip, decodePng, fileBaseName } from './exportFiles';
import type { ExportFailure, ExportFormat, SavedFormat, ZipItem } from './protocol';
import type { MockupDesign } from './sets';

/** Returns true when the file was saved, false when the user cancelled. */
async function saveFile(
  environment: vscode.Uri,
  name: string,
  extension: string,
  bytes: Uint8Array,
): Promise<boolean> {
  const target = await vscode.window.showSaveDialog({
    title: vscode.l10n.t('Export Design'),
    defaultUri: vscode.Uri.joinPath(environment, `${name}.${extension}`),
    filters: { [extension.toUpperCase()]: [extension] },
  });
  if (!target) {
    return false;
  }
  await vscode.workspace.fs.writeFile(target, bytes);
  return true;
}

function showSaved(): void {
  void vscode.window.showInformationMessage(vscode.l10n.t('The design was exported.'));
}

/** The bytes and the file extension of an export. The data comes from the WebView: check it. */
function exportedFile(format: SavedFormat, data: string): { extension: string; bytes: Uint8Array } {
  const encode = (text: string): Uint8Array => new TextEncoder().encode(text);
  switch (format) {
    case 'pngScreen':
    case 'pngFull': {
      const bytes = decodePng(data);
      if (!bytes) {
        throw new Error(vscode.l10n.t('The export is not a valid PNG file.'));
      }
      return { extension: 'png', bytes };
    }
    case 'svg':
      if (!/^\s*(?:<\?xml[^>]*>\s*)?<svg[\s>]/.test(data)) {
        throw new Error(vscode.l10n.t('The export is not a valid SVG file.'));
      }
      return { extension: 'svg', bytes: encode(data) };
    case 'figmaHtml':
      return { extension: 'html', bytes: encode(data) };
  }
}

export async function saveExport(
  environment: vscode.Uri,
  design: MockupDesign,
  format: SavedFormat,
  data: string,
): Promise<void> {
  const { extension, bytes } = exportedFile(format, data);
  const base = fileBaseName(design.title);
  const name = format === 'figmaHtml' ? `${base}.figma` : base;
  if (await saveFile(environment, name, extension, bytes)) {
    showSaved();
  }
}

/** The original file of the agent. */
export async function saveHtml(environment: vscode.Uri, design: MockupDesign): Promise<void> {
  const bytes = new TextEncoder().encode(design.html);
  if (await saveFile(environment, fileBaseName(design.title), 'html', bytes)) {
    showSaved();
  }
}

export async function saveZip(
  environment: vscode.Uri,
  designs: readonly MockupDesign[],
  items: readonly ZipItem[],
): Promise<void> {
  const { zip, missing } = buildZip(designs, items);
  if (!(await saveFile(environment, 'designs', 'zip', zip))) {
    return;
  }
  if (missing.length === 0) {
    showSaved();
    return;
  }
  void vscode.window.showWarningMessage(
    vscode.l10n.t(
      'The ZIP file was saved, but these files could not be made: {0}',
      missing.join(', '),
    ),
  );
}

const FORMAT_NAMES: Record<ExportFormat, string> = {
  pngScreen: 'PNG',
  pngFull: 'PNG',
  svg: 'SVG',
  html: 'HTML',
  zip: 'ZIP',
  figmaClipboard: 'Figma',
  figmaHtml: 'HTML',
  figmaAgent: 'HTML',
};

function failureText(reason: ExportFailure): string {
  switch (reason) {
    case 'timeout':
      return vscode.l10n.t('It took too long.');
    case 'tooBig':
      return vscode.l10n.t('The file is bigger than 50 MB.');
    case 'failed':
      return vscode.l10n.t('The mockup could not be converted.');
  }
}

export function showExportFailed(format: ExportFormat, failure: ExportFailure): void {
  const reason = failureText(failure);
  void vscode.window.showErrorMessage(
    format === 'figmaClipboard'
      ? vscode.l10n.t(
          'The design could not be copied for Figma: {0} Try the exports "SVG" or "HTML for Figma".',
          reason,
        )
      : vscode.l10n.t(
          'The {0} export failed: {1} Try another format.',
          FORMAT_NAMES[format],
          reason,
        ),
  );
}
