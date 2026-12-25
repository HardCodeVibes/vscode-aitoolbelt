// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// esbuild loads .md files as text (loader ".md": "text" in esbuild.mjs).
declare module '*.md' {
  const text: string;
  export default text;
}
