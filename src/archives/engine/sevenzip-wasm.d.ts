// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Types of the parts of sevenzip-wasm that we use. The package has no own types.

/** Gets one byte of the input or output. */
export type SevenZipOutput = (byte: number | null) => void;

export interface SevenZipFs {
  init(input: () => number | null, output: SevenZipOutput, error: SevenZipOutput): void;
  mkdirTree(path: string): void;
  mount(type: object, options: { root: string }, mountPoint: string): void;
  writeFile(path: string, content: string | Uint8Array): void;
  readFile(path: string): Uint8Array;
  /** With "." and "..". */
  readdir(path: string): string[];
  lstat(path: string): { mode: number };
  isDir(mode: number): boolean;
  isFile(mode: number): boolean;
  symlink(target: string, path: string): void;
  chdir(path: string): void;
  /** Open files. nfd: the file descriptor of Node.js, only for files of real folders. */
  streams: (SevenZipStream | null | undefined)[];
  close(stream: SevenZipStream): void;
}

export interface SevenZipStream {
  nfd?: number;
}

export interface SevenZipModule {
  FS: SevenZipFs;
  /** File system type of real folders. */
  NODEFS: object;
  /** Runs 7-Zip and returns its exit code. Throws when 7-Zip aborts. */
  callMain(args: string[]): number;
}
