// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The loop guard around the read tools for APIs and workflows (CLAUDE.md "No endless loops").

import { MAX_SAME_ANSWERS, type ToolCallLimits } from '../../bridge/callLimits';
import type { Parsed } from '../../bridge/checks';
import type { CallResponse } from '../../bridge/protocol';

export const READ_LIMIT_TEXT =
  'The limit of API and workflow calls per hour is reached. Stop calling these tools and tell the user.';
export const repeatedAnswerText = (max: number): string =>
  `You already got this answer ${String(max)} times. Stop calling this tool with these arguments and use the answer that you have.`;
/** After an error with one file. */
export const UNTIL_CHANGED =
  ' Do not call this tool with this path again until the file has changed.';
/** Several subagents of one environment read the documentation, and they share the count. */
export const MAX_SAME_DOCUMENTATION = 10;

const CORRECT_ONCE = ' Correct it once, then stop and tell the user.';

/** Counts the call before the work, and checks the answer for repeats after it. */
export async function limitedRead<T>(
  limits: ToolCallLimits,
  environment: string,
  tool: string,
  args: Parsed<T>,
  read: (args: T) => Promise<CallResponse>,
  maxSameAnswers = MAX_SAME_ANSWERS,
): Promise<CallResponse> {
  if (!limits.countRead(environment, Date.now())) {
    return { isError: true, text: READ_LIMIT_TEXT };
  }
  const answer = args.ok
    ? await read(args.value)
    : { isError: true, text: args.error + CORRECT_ONCE };
  const call = JSON.stringify([tool, args]);
  return limits.sameAnswer(environment, call, answer.text, Date.now(), maxSameAnswers) === 'same'
    ? { isError: true, text: repeatedAnswerText(maxSameAnswers) }
    : answer;
}
