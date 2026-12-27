// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Types of the parts of MicroPython that we use. The package has no own types.

declare module '@micropython/micropython-webassembly-pyscript/micropython.mjs' {
  export interface MicroPython {
    /** Its result can be a proxy of a Python object. Never use it. */
    runPython(code: string): unknown;
    /** The file system in the memory. */
    FS: {
      /** The highest number of an open file. The numbers start at 0. */
      MAX_OPEN_FDS: number;
      /** A string would become a list of numbers in the JavaScript memory. */
      writeFile(path: string, data: Uint8Array): void;
      unlink(path: string): void;
    };
  }
  export function loadMicroPython(options: {
    /** Path of the WebAssembly file. */
    url: string;
    /** Bytes for the data of the script. */
    heapsize: number;
    /** Bytes for the calls of functions. */
    pystack: number;
    /** The next byte of the input. */
    stdin: () => number | null;
  }): Promise<MicroPython>;
}
