// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** Types of the .ai-handover files. Imports only types, so WebViews can use it. */

import type { HandoverInput, ProgressResult, TaskStatus } from '../progress/types';

export interface HandoverTask {
  id: string;
  title: string;
  status: TaskStatus;
  note?: string;
  url?: string;
}

export interface HandoverFile extends HandoverInput {
  formatVersion: 1;
  title: string;
  url?: string;
  /** Name of the agent, for example "Claude Code". */
  agent?: string;
  result: ProgressResult;
  /** ISO 8601, UTC. */
  openedAt: string;
  closedAt: string;
  tasks: HandoverTask[];
}
