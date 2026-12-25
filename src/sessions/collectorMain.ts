// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * Entry point of the collector script (bundled to dist/collector.js).
 * The extension sends it to `docker compose exec -T dev node -` on stdin.
 * It prints one JSON object (`CollectResult`) to stdout.
 */

import * as os from 'node:os';

import { collectSessions } from './collector';

process.stdout.write(
  JSON.stringify(
    collectSessions({ home: os.homedir(), env: process.env, workspaceDir: process.cwd() }),
  ),
);
