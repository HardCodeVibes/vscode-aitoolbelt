// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** "What it does": the short list that the user sees before a workflow is approved. Pure. */

import { parseHttpText } from '../api/httpText';
import type { PlaceholderType } from '../prompts/template';
import { hostsOfWorkflow } from './hosts';
import type { ScriptLanguage, Workflow } from './types';
import { fieldsOfWorkflow } from './workflowFields';

export interface WorkflowSummary {
  hosts: string[];
  /** Ids of the request steps whose host is not known before the run. */
  open: string[];
  /** Only of the request steps: a script can send any method to the hosts. */
  changing: { method: string; count: number }[];
  secrets: string[];
  /** Names of "env" and "dotenv". */
  environment: string[];
  /** "path" is written in the request, or it is the default. Without it, the user chooses the file. */
  files: { name: string; path?: string }[];
  scripts: { language: ScriptLanguage; count: number }[];
}

/** Methods that only read data. */
const READING = new Set(['GET', 'HEAD', 'OPTIONS', 'QUERY', 'TRACE']);

/** Each item once, in the order of the first one. */
function countsOf<T>(items: readonly T[]): [T, number][] {
  const counts = new Map<T, number>();
  for (const item of items) {
    counts.set(item, (counts.get(item) ?? 0) + 1);
  }
  return [...counts];
}

export function summaryOf(workflow: Workflow, server: string | undefined): WorkflowSummary {
  const { fields, details } = fieldsOfWorkflow(workflow, server);
  const { hosts, open } = hostsOfWorkflow(workflow, server);
  const fieldsWith = (...types: PlaceholderType[]) =>
    fields.filter(({ type }) => types.includes(type));
  const methods = workflow.steps.flatMap((step) =>
    step.type === 'request' ? [parseHttpText(step.request).request.method] : [],
  );
  const languages = workflow.steps.flatMap((step) =>
    step.type === 'script' ? [step.language] : [],
  );
  return {
    hosts,
    open,
    changing: countsOf(methods.filter((method) => !READING.has(method))).map(([method, count]) => ({
      method,
      count,
    })),
    secrets: fieldsWith('secret').map(({ name }) => name),
    environment: fieldsWith('env', 'dotenv').map(({ name }) => name),
    files: fieldsWith('file', 'upload').map(({ name, argument }) => {
      const path = [argument, details.get(name)?.default].find((text) => text);
      return path === undefined ? { name } : { name, path };
    }),
    scripts: countsOf(languages).map(([language, count]) => ({ language, count })),
  };
}
