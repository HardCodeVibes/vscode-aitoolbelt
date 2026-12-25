// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ folder: '' }));

vi.mock('vscode', async () => {
  const { FakeUri } = await import('./helpers/fakeUri.js');
  return {
    Uri: FakeUri,
    workspace: {
      getWorkspaceFolder: (uri: InstanceType<typeof FakeUri>) =>
        state.folder !== '' && uri.toString().startsWith(state.folder + '/') ? {} : undefined,
    },
  };
});

import * as vscode from 'vscode';

import { canReadArchive, entryUri, placeOf } from '../src/archives/archivePlaces';
import { renamedUri } from '../src/archives/archiveRenames';

function nested(text: string, depth: number): vscode.Uri {
  let uri = vscode.Uri.parse(text);
  for (let count = 0; count < depth; count += 1) {
    uri = entryUri(uri, 'a.zip') ?? uri;
  }
  return uri;
}

function check(uri: vscode.Uri | string, platform: NodeJS.Platform, open: string[] = []): boolean {
  const archive = typeof uri === 'string' ? vscode.Uri.parse(uri) : uri;
  return canReadArchive(archive, (known) => open.includes(known.toString()), platform);
}

beforeEach(() => {
  state.folder = '';
});

describe('canReadArchive', () => {
  it('allows local files', () => {
    expect(check('file:///home/me/a.zip', 'linux')).toBe(true);
    expect(check('file:///c%3A/a.zip', 'win32')).toBe(true);
  });

  it('allows no other place that is not open', () => {
    for (const text of [
      'vscode-vfs://github/a.zip',
      'https://example.com/a.zip',
      'untitled:a.zip',
    ]) {
      expect(check(text, 'linux'), text).toBe(false);
      expect(check(text, 'linux', [vscode.Uri.parse(text).toString()]), text).toBe(true);
    }
  });

  it('allows a server only in the workspace or when it is open', () => {
    const text = 'file://server/share/a.zip';
    for (const platform of ['win32', 'linux', 'darwin'] as const) {
      state.folder = '';
      expect(check(text, platform)).toBe(false);
      expect(check(text, platform, [text])).toBe(true);
      state.folder = 'file://server/share/project';
      expect(check(text, platform)).toBe(false);
      expect(check('file://server/share/project/a.zip', platform)).toBe(true);
      expect(check('file://server/share/project/../../other/a.zip', platform)).toBe(false);
      expect(check('file://server/share/project/..%5C..%5Cother/a.zip', platform)).toBe(false);
    }
  });

  it('finds other ways to name a server on Windows', () => {
    // As file names these are: \\server\share, \??\UNC\server, \\.\pipe
    for (const path of [
      '/%5Cserver/share/a.zip',
      '/%3F%3F/UNC/server/share/a.zip',
      '/%5C.%5Cpipe',
    ]) {
      expect(check('file://' + path, 'win32'), path).toBe(false);
    }
    expect(check('file:///%5Cserver/share/a.zip', 'linux')).toBe(true);
  });

  it('checks an archive in an archive in the same way, up to a limit', () => {
    expect(check(nested('file:///a.zip', 1), 'linux')).toBe(true);
    expect(check(nested('file:///a.zip', 4), 'linux')).toBe(true);
    expect(check(nested('file:///a.zip', 5), 'linux')).toBe(false);
    expect(check(nested('vscode-vfs://github/a.zip', 3), 'linux')).toBe(false);
    const outer = vscode.Uri.parse('vscode-vfs://github/a.zip').toString();
    expect(check(nested('vscode-vfs://github/a.zip', 3), 'linux', [outer])).toBe(true);
    // The top folder is no archive.
    expect(check(nested('file:///a.zip', 1).with({ path: '/' }), 'linux')).toBe(false);
  });
});

describe('renamedUri', () => {
  it('sees no difference between C: and c:', () => {
    const [from, to] = [vscode.Uri.parse('file:///c%3A/old'), vscode.Uri.parse('file:///c%3A/new')];
    const uri = from.with({ path: '/C:/old/A.zip' });
    expect(renamedUri(uri, from, to)?.path).toBe('/c:/new/A.zip');
    expect(renamedUri(uri, uri.with({ path: '/c:/old/A.zip' }), to)).toBe(to);
    expect(renamedUri(uri, from.with({ path: '/c:/OLD' }), to)).toBeUndefined();
  });
});

describe('placeOf', () => {
  it('reads the addresses of entryUri', () => {
    const uri = entryUri(vscode.Uri.parse('file:///a.zip'), 'd/b.txt') as vscode.Uri;
    expect(placeOf(uri)?.archive.toString()).toBe('file:///a.zip');
    expect(placeOf(uri)?.entry).toBe('d/b.txt');
    expect(placeOf(uri.with({ scheme: 'file' }))).toBeUndefined();
  });
});
