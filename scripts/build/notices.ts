// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Makes the text of dist/THIRD-PARTY-NOTICES.txt: the licenses of all npm packages in the bundles.
// The list comes from esbuild (metafile), so it cannot get old.
import { readdirSync, readFileSync } from 'node:fs';
import * as path from 'node:path';

/** The part of the esbuild metafile that we need. */
export interface BundleMetafile {
  outputs: Record<string, { inputs: Record<string, unknown> }>;
}

/** License texts that are not in the folder of a package. The paths start at the project root. */
export interface ExtraTexts {
  /** For packages without a license file. Key: name@version, so a new version is checked again. */
  missing: Record<string, string>;
  /** Texts that are needed in addition to the files of a package. Key: name. */
  additional: Record<string, string>;
}

interface Notice {
  title: string;
  text: string;
}

const LICENSE_FILE = /^(licen[cs]e|copying|notice|third[-_]party[-_]notices)/i;

/** The folder of the package that a bundled file belongs to, or undefined for our own files. */
export function packageFolder(input: string): string | undefined {
  return /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(input.replaceAll('\\', '/'))?.[1];
}

/** The folders of all packages in these bundles, relative to the project root. */
export function bundledPackages(metafiles: readonly BundleMetafile[]): string[] {
  const folders = new Set<string>();
  for (const metafile of metafiles) {
    for (const output of Object.values(metafile.outputs)) {
      for (const input of Object.keys(output.inputs)) {
        const folder = packageFolder(input);
        if (folder !== undefined) {
          folders.add(folder);
        }
      }
    }
  }
  return [...folders];
}

function readText(file: string): string {
  return readFileSync(file, 'utf8').replaceAll('\r\n', '\n').trim();
}

function readNotice(root: string, folder: string, extra: ExtraTexts): Notice {
  const directory = path.join(root, folder);
  const pkg = JSON.parse(readFileSync(path.join(directory, 'package.json'), 'utf8')) as {
    name: string;
    version: string;
    license?: unknown;
  };
  const files = readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isFile() && LICENSE_FILE.test(entry.name))
    .map((entry) => path.join(directory, entry.name))
    .sort();
  if (files.length === 0) {
    const file = extra.missing[`${pkg.name}@${pkg.version}`];
    if (file === undefined) {
      throw new Error(
        `${pkg.name}@${pkg.version} has no license file. Put its license text into licenses/ ` +
          'and add it to "missing" in esbuild.mjs.',
      );
    }
    files.push(path.join(root, file));
  }
  const additional = extra.additional[pkg.name];
  if (additional !== undefined) {
    files.push(path.join(root, additional));
  }
  const license = typeof pkg.license === 'string' ? ` (${pkg.license})` : '';
  return {
    title: `${pkg.name} ${pkg.version}${license}`,
    text: files.map(readText).join('\n\n'),
  };
}

/** The notices of these packages. Packages with the same text share one section. */
export function thirdPartyNotices(
  root: string,
  folders: readonly string[],
  extra: ExtraTexts,
): string {
  const sections = new Map<string, Set<string>>();
  for (const folder of folders) {
    const { title, text } = readNotice(root, folder, extra);
    sections.set(text, (sections.get(text) ?? new Set()).add(title));
  }
  const line = '='.repeat(80);
  const parts = [...sections]
    .map(([text, titles]) => ({ text, titles: [...titles].sort() }))
    .sort((a, b) => ((a.titles[0] ?? '') < (b.titles[0] ?? '') ? -1 : 1))
    .map(({ text, titles }) => [line, ...titles, line, '', text].join('\n'));
  return (
    [
      'AI ToolBelt contains the software below. Each section names the packages and their license.\n' +
        'The license of 7-Zip is in the file sevenzip/LICENSE next to this file.',
      ...parts,
    ].join('\n\n') + '\n'
  );
}
