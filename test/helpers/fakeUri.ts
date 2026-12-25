// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// vscode.Uri for tests, with the parts and the encoding of the real one. On Windows it also changes
// file names like the real one: "C:\a" has the path "/C:/a" and the fsPath "c:\a".

import process from 'node:process';

export interface UriParts {
  scheme: string;
  authority?: string;
  path?: string;
  query?: string;
  fragment?: string;
}

const PARTS = /^([^:/?#]+):(?:\/\/([^/?#]*))?([^?#]*)(?:\?([^#]*))?(?:#(.*))?$/s;

function encode(text: string): string {
  return encodeURIComponent(text).replace(
    /[!'()*]/g,
    (char) => '%' + char.charCodeAt(0).toString(16).toUpperCase(),
  );
}

export class FakeUri {
  readonly scheme: string;
  readonly authority: string;
  readonly path: string;
  readonly query: string;
  readonly fragment: string;

  constructor(parts: UriParts) {
    this.scheme = parts.scheme;
    this.authority = parts.authority ?? '';
    const path = parts.path ?? '';
    this.path = this.scheme === 'file' && path === '' ? '/' : path;
    this.query = parts.query ?? '';
    this.fragment = parts.fragment ?? '';
    if (this.authority !== '' && !/^(\/|$)/.test(this.path)) {
      throw new Error('[UriError]: the path must begin with a slash');
    }
    if (this.authority === '' && this.path.startsWith('//')) {
      throw new Error('[UriError]: the path cannot begin with two slashes');
    }
  }

  static from(parts: UriParts): FakeUri {
    return new FakeUri(parts);
  }

  static file(file: string): FakeUri {
    const path = process.platform === 'win32' ? file.replaceAll('\\', '/') : file;
    return new FakeUri({ scheme: 'file', path: path.startsWith('/') ? path : '/' + path });
  }

  static parse(text: string): FakeUri {
    const match = PARTS.exec(text);
    if (match === null) {
      throw new Error('[UriError]: Scheme is missing');
    }
    const [scheme = '', authority = '', path = '', query = '', fragment = ''] = match
      .slice(1)
      .map((part: string | undefined) => decodeURIComponent(part ?? ''));
    return new FakeUri({ scheme, authority, path, query, fragment });
  }

  static joinPath(uri: FakeUri, ...parts: string[]): FakeUri {
    const found: string[] = [];
    for (const name of [uri.path, ...parts].join('/').split('/')) {
      if (name === '..') {
        found.pop();
      } else if (name !== '' && name !== '.') {
        found.push(name);
      }
    }
    return uri.with({ path: '/' + found.join('/') });
  }

  with(change: Partial<UriParts>): FakeUri {
    const { scheme, authority, path, query, fragment } = this;
    return new FakeUri({ scheme, authority, path, query, fragment, ...change });
  }

  /** Without the server, because tests have none. */
  get fsPath(): string {
    if (process.platform !== 'win32') {
      return this.path;
    }
    return this.path
      .replace(/^\/([a-z]:)/i, (_, drive: string) => drive.toLowerCase())
      .replaceAll('/', '\\');
  }

  toString(): string {
    const authority = this.authority.toLowerCase();
    return [
      this.scheme + ':',
      authority !== '' || this.scheme === 'file' ? '//' + encode(authority) : '',
      this.path
        .replace(/^\/[A-Z]:/, (drive) => drive.toLowerCase())
        .split('/')
        .map(encode)
        .join('/'),
      this.query === '' ? '' : '?' + encode(this.query),
      this.fragment === '' ? '' : '#' + encode(this.fragment),
    ].join('');
  }
}
