// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import type { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';

import { describe, expect, it, vi } from 'vitest';

import { endRecording } from '../src/terminals/endRecording';
import { END_SCRIPT } from '../src/terminals/record';

const id = '0b0e7c9e-6f0a-4f4e-9d53-0a4c1f0f3a11';
const folder = '/work/my shop';

describe('endRecording', () => {
  it('runs one hidden command in the folder, with the id only as an argument', () => {
    const run = vi.fn(() => new EventEmitter());
    endRecording({ id, folder }, run as unknown as typeof spawn);
    expect(run.mock.calls).toEqual([
      [
        'docker',
        ['compose', 'exec', '-T', 'dev', 'sh', '-c', END_SCRIPT, 'aitoolbelt-end', id],
        { cwd: folder, stdio: 'ignore', windowsHide: true, timeout: 15_000 },
      ],
    ]);
    expect(END_SCRIPT).not.toContain(id);
  });

  it('does nothing with a wrong id', () => {
    const run = vi.fn(() => new EventEmitter());
    for (const wrong of ['', '../x', `${id}/..`, `${id}; reboot`]) {
      endRecording({ id: wrong, folder }, run as unknown as typeof spawn);
    }
    expect(run).not.toHaveBeenCalled();
  });

  it('is quiet when Docker cannot start', () => {
    const child = new EventEmitter();
    endRecording({ id, folder }, (() => child) as unknown as typeof spawn);
    expect(() => child.emit('error', new Error('spawn docker ENOENT'))).not.toThrow();
    const fail = () => {
      throw new Error('bad folder');
    };
    expect(() => {
      endRecording({ id, folder }, fail);
    }).not.toThrow();
  });
});
