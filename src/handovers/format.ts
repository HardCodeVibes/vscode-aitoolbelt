// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** Format of the .ai-handover files, and their names. Pure. */

import { hasHiddenCharacters } from '../bridge/checks';
import { parseOpenArgs, readHandover } from '../progress/args';
import {
  LIMITS,
  PROGRESS_RESULTS,
  type HandoverInput,
  type ProgressRecord,
} from '../progress/types';
import type { HandoverFile } from './types';

export const HANDOVER_EXTENSION = '.ai-handover';
export const HANDOVER_VIEW_TYPE = 'aitoolbelt.handover';
export const HANDOVERS_CONTAINER_FOLDER = '/workspace/.aitools/handovers';
/** Parts of the folder below the environment folder. */
export const HANDOVERS_FOLDER = ['workspace', '.aitools', 'handovers'] as const;

const MAX_NAME_LENGTH = 60;

/** The record must be closed. */
export function createHandover(
  record: ProgressRecord,
  input: HandoverInput,
  agent: string | undefined,
): HandoverFile {
  return {
    formatVersion: 1,
    title: record.title,
    ...(record.url === undefined ? {} : { url: record.url }),
    ...(agent === undefined ? {} : { agent }),
    result: record.result ?? 'done',
    openedAt: new Date(record.openedAt).toISOString(),
    closedAt: new Date(record.closedAt ?? record.updatedAt).toISOString(),
    ...input,
    tasks: record.tasks.map(({ id, title, status, note, url }) => ({
      id,
      title,
      status,
      ...(note === undefined ? {} : { note }),
      ...(url === undefined ? {} : { url }),
    })),
  };
}

function isIsoTime(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 40 && !Number.isNaN(Date.parse(value));
}

/** Checks everything: the file can come from anywhere. Unknown fields are ignored. */
export function parseHandoverFile(
  text: string,
): { ok: true; value: HandoverFile } | { ok: false; reason: 'broken' | 'newer' } {
  const broken = { ok: false, reason: 'broken' } as const;
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return broken;
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    return broken;
  }
  const file = data as Record<string, unknown>;
  const version = file['formatVersion'];
  if (typeof version === 'number' && version > 1) {
    return { ok: false, reason: 'newer' };
  }
  const { title, url, agent, openedAt, closedAt } = file;
  const result = PROGRESS_RESULTS.find((known) => known === file['result']);
  const work = parseOpenArgs({
    title,
    ...(url === undefined ? {} : { url }),
    tasks: file['tasks'],
  });
  const { summary, openPoints, nextSteps, decisions, files, checks } = file;
  const input = readHandover({
    summary,
    ...(openPoints === undefined ? {} : { openPoints }),
    ...(nextSteps === undefined ? {} : { nextSteps }),
    ...(decisions === undefined ? {} : { decisions }),
    ...(files === undefined ? {} : { files }),
    ...(checks === undefined ? {} : { checks }),
  });
  const agentOk =
    agent === undefined ||
    (typeof agent === 'string' && agent.length <= LIMITS.title && !hasHiddenCharacters(agent));
  if (
    version !== 1 ||
    result === undefined ||
    !work.ok ||
    !input.ok ||
    !agentOk ||
    !isIsoTime(openedAt) ||
    !isIsoTime(closedAt)
  ) {
    return broken;
  }
  return {
    ok: true,
    value: {
      formatVersion: 1,
      ...(agent === undefined ? {} : { agent }),
      ...input.value,
      ...work.value,
      result,
      openedAt,
      closedAt,
    },
  };
}

/** For example "2026-12-25-1758-checkout-redesign.ai-handover", in local time. */
export function handoverFileName(title: string, date: Date, attempt: number): string {
  let slug = title
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, '-')
    .replace(/^-/, '');
  while (slug.length > MAX_NAME_LENGTH) {
    // Whole characters, so no half of a surrogate pair stays.
    slug = Array.from(slug).slice(0, -1).join('');
  }
  slug = slug.replace(/-$/, '');
  const two = (value: number): string => String(value).padStart(2, '0');
  const day = [String(date.getFullYear()), two(date.getMonth() + 1), two(date.getDate())].join('-');
  const time = two(date.getHours()) + two(date.getMinutes());
  const number = attempt > 1 ? `-${attempt}` : '';
  return `${day}-${time}-${slug === '' ? 'handover' : slug}${number}${HANDOVER_EXTENSION}`;
}
