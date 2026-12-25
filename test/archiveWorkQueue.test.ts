// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import { WorkQueue } from '../src/archives/workQueue';

function gate(): { wait: Promise<void>; open: () => void } {
  let open = (): void => undefined;
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { wait, open };
}

const turn = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe('WorkQueue', () => {
  it('lets a write wait for reads, and later reads wait for the write', async () => {
    const queue = new WorkQueue();
    const [read, write] = [gate(), gate()];
    const events: string[] = [];
    const log = (name: string) => (): void => {
      events.push(name);
    };
    const all = [
      queue.read(() => read.wait).then(log('read')),
      queue.change(log('change next to a read')),
      queue.write(() => write.wait).then(log('write')),
      queue.read(log('late read')),
      queue.change(log('late change')),
    ];
    await turn();
    expect(events).toEqual(['change next to a read']);
    read.open();
    await turn();
    expect(events).toEqual(['change next to a read', 'read']);
    write.open();
    await Promise.all(all);
    expect(events[2]).toBe('write');
    expect(events.slice(3).sort()).toEqual(['late change', 'late read']);
  });

  it('goes on after an error, and is idle only without work', async () => {
    const queue = new WorkQueue();
    const events: string[] = [];
    await expect(queue.write(() => Promise.reject(new Error('x')))).rejects.toThrow('x');
    await expect(queue.read(() => Promise.reject(new Error('y')))).rejects.toThrow('y');
    void queue.change(async () => {
      await turn();
      void queue.read(async () => {
        await turn();
        events.push('read');
      });
      events.push('change');
    });
    await queue.idle();
    expect(events).toEqual(['change', 'read']);
  });
});
