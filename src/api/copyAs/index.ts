// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: "Copy As", the text of a request as code for a tool or a language.
import { type BuildProblem, readRequest } from '../build';
import { csharpCode } from './csharp';
import { dartCode } from './dart';
import type { CopyFormat } from './formats';
import { goCode } from './go';
import { javaCode } from './java';
import { fetchCode, nodeHttpCode, xhrCode } from './javascript';
import { kotlinCode } from './kotlin';
import { type CopyRequest, toCopyRequest } from './parts';
import { phpCode } from './php';
import { curlPowerShellCommand, powershellCode } from './powershell';
import { pythonCode } from './python';
import { rubyCode } from './ruby';
import { curlCommand, wgetCommand } from './shell';
import { swiftCode } from './swift';

export { COPY_FORMATS, COPY_GROUPS, type CopyFormat } from './formats';
export type { Part } from './parts';

const WRITERS: Readonly<Record<CopyFormat, (request: CopyRequest) => string>> = {
  curl: curlCommand,
  curlPowerShell: curlPowerShellCommand,
  powershell: powershellCode,
  wget: wgetCommand,
  fetch: fetchCode,
  xhr: xhrCode,
  nodeHttp: nodeHttpCode,
  csharp: csharpCode,
  dart: dartCode,
  go: goCode,
  java: javaCode,
  kotlin: kotlinCode,
  php: phpCode,
  python: pythonCode,
  ruby: rubyCode,
  swift: swiftCode,
};

/** The values of hidden placeholders are only checked. They are never in the code. */
export function copyAs(
  format: CopyFormat,
  text: string,
  values: Readonly<Record<string, string>>,
  server: string | undefined,
): { ok: true; code: string } | { ok: false; problems: BuildProblem[] } {
  const result = readRequest(text, values, server);
  return result.ok
    ? { ok: true, code: WRITERS[format](toCopyRequest(result.parts)) }
    : { ok: false, problems: result.problems };
}
