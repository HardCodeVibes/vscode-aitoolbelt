// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Entry of dist/webview/mockup-export.js: added to a mockup frame at the first export.
import { runExport } from './exportLibrary';

Object.assign(globalThis, { __aitoolbeltExport: runExport });
