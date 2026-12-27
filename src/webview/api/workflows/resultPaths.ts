// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** Pure: the values of a step that later steps can use. */

import type { StepRunView } from '../../../workflows/protocol';

const MAX_PATHS = 40;
const MAX_DEPTH = 4;
/** Other names do not work in a placeholder. */
const NAME = /^[^\s.:{}$'"]+$/;

/** "steps.login.body.token" and others, without "${" and "}". The ones near to the top come first. */
export function resultPaths(step: StepRunView): string[] {
  const start = 'steps.' + step.id;
  if (step.status !== undefined) {
    return [start + '.body', ...below(start + '.body', bodyOf(step)), start + '.status'];
  }
  return step.result === undefined ? [] : [start, ...below(start, step.result)];
}

function bodyOf({ body }: StepRunView): unknown {
  if (body?.kind !== 'json' || body.cut) {
    return undefined;
  }
  try {
    return JSON.parse(body.raw) as unknown;
  } catch {
    return undefined;
  }
}

function below(start: string, value: unknown): string[] {
  const paths: string[] = [];
  let level: [path: string, value: unknown][] = [[start, value]];
  for (let depth = 0; depth < MAX_DEPTH && paths.length < MAX_PATHS; depth++) {
    level = level.flatMap(([path, item]) =>
      childrenOf(item).map(([key, child]): [string, unknown] => [path + '.' + key, child]),
    );
    paths.push(...level.map(([path]) => path));
  }
  return paths.slice(0, MAX_PATHS);
}

/** The first item stands for the whole list. */
function childrenOf(value: unknown): [string, unknown][] {
  if (typeof value !== 'object' || value === null) {
    return [];
  }
  const entries: [string, unknown][] = Object.entries(value);
  return Array.isArray(value) ? entries.slice(0, 1) : entries.filter(([key]) => NAME.test(key));
}
