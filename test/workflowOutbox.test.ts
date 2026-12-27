// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { Outbox } from '../src/workflows/engine/outbox';

const { postMessage } = vi.hoisted(() => ({ postMessage: vi.fn() }));
vi.mock('node:worker_threads', () => ({ parentPort: { postMessage } }));

beforeEach(() => {
  postMessage.mockReset();
});

const UNREADABLE = { type: 'broken', message: 'The error of the script cannot be read.' };

describe('errors of a script', () => {
  it('sends the text and the line', () => {
    new Outbox('last').say(
      'F{"message":"no","stack":"File \\"step.py\\", line 2\\nFile \\"step.py\\", line 7"}',
    );
    expect(postMessage.mock.calls).toEqual([[{ type: 'failed', message: 'no', line: 7 }]]);
  });

  it.each([
    'null',
    '1',
    '{}',
    '{bad',
    '{"message":{"type":"read","id":1}}',
    `{"message":${'['.repeat(25_000)}${']'.repeat(25_000)}}`,
    '{"message":"a","stack":5}',
    '{"message":"a","stack":null}',
  ])('ends the step when the error is no text: %s', (data) => {
    const outbox = new Outbox('last');
    outbox.say(`F${data}`);
    expect(postMessage.mock.calls).toEqual([[UNREADABLE]]);
    expect(outbox.ended).toBe(true);
  });

  it('ends the step also when the message cannot be sent', () => {
    postMessage.mockImplementationOnce(() => {
      throw new RangeError('Maximum call stack size exceeded');
    });
    new Outbox('last').say('D1');
    expect(postMessage).toHaveBeenCalledTimes(2);
    expect(postMessage).toHaveBeenLastCalledWith({
      type: 'broken',
      message: 'The result of the script cannot be sent.',
    });
  });
});
