// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** The fields of a workflow: "fields" and the placeholders of its request steps. Pure. */

import { englishMessage } from '../prompts/messages';
import { API_PLACEHOLDER_TYPES, type FieldDefinition, parseTemplate } from '../prompts/template';
import { canUseServer } from './hosts';
import { isStepName } from './stepValues';
import type { Workflow } from './types';

export interface WorkflowFields {
  /** Without constants and "steps." names. */
  fields: FieldDefinition[];
  details: ReadonlyMap<string, { description?: string; default?: string }>;
  /** "message" is an English detail. Without a step, the problem is in "fields" or in the server. */
  problems: { step?: string; line?: number; message: string }[];
}

const stepNameMessage = (name: string): string =>
  `"${name}" is the value of a step. It cannot be a field or have a type.`;

/** "server" is text like the address, see serverText in fill.ts. Its placeholders count when it is used. */
export function fieldsOfWorkflow(workflow: Workflow, server: string | undefined): WorkflowFields {
  const fields = new Map<string, FieldDefinition>();
  const details = new Map<string, { description?: string; default?: string }>();
  const problems: WorkflowFields['problems'] = [];
  /** Names of "fields" that have no argument of a placeholder yet. */
  const withoutArgument = new Set<string>();

  for (const { name, type, description, default: start } of workflow.fields ?? []) {
    if (isStepName(name)) {
      problems.push({ message: stepNameMessage(name) });
      continue;
    }
    fields.set(name, { name, type });
    withoutArgument.add(name);
    if (description !== undefined || start !== undefined) {
      details.set(name, {
        ...(description === undefined ? {} : { description }),
        ...(start === undefined ? {} : { default: start }),
      });
    }
  }

  const problemOf = ({ name, type, argument }: FieldDefinition): string | undefined => {
    if (type === 'script' || type === 'path') {
      return `The type "${type}" does not work in workflows.`;
    }
    const field: FieldDefinition = { name, type, ...(argument === undefined ? {} : { argument }) };
    const known = fields.get(name);
    const isFirst = withoutArgument.has(name) && known?.type === type;
    if (!known || (isFirst && argument !== undefined)) {
      fields.set(name, field);
      withoutArgument.delete(name);
      return undefined;
    }
    return known.type === type && (isFirst || known.argument === argument)
      ? undefined
      : englishMessage('nameUsedTwice', name);
  };

  const read = (text: string, step?: string): void => {
    const { placeholders, errors } = parseTemplate(text, API_PLACEHOLDER_TYPES);
    const add = (start: number, message: string): void => {
      problems.push({
        ...(step === undefined ? {} : { step, line: text.slice(0, start).split('\n').length }),
        message,
      });
    };
    for (const { message, range } of errors) {
      add(range.start, message);
    }
    for (const placeholder of placeholders) {
      const { name, type, range } = placeholder;
      if (type === 'const') {
        continue;
      }
      let message: string | undefined;
      if (!isStepName(name)) {
        message = problemOf(placeholder);
      } else if (step === undefined) {
        message = `The server cannot use "${name}", the value of a step.`;
      } else if (type !== 'text') {
        message = stepNameMessage(name);
      } else if (name.split('.').includes('')) {
        message = `"${name}" has an empty part. Write it like "steps.login.body.token".`;
      }
      if (message !== undefined) {
        add(range.start, message);
      }
    }
  };

  if (server !== undefined && canUseServer(workflow)) {
    read(server);
  }
  for (const step of workflow.steps) {
    if (step.type === 'request') {
      read(step.request, step.id);
    }
  }
  return { fields: [...fields.values()], details, problems };
}
