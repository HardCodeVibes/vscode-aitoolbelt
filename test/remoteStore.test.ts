// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { type FSWatcher, watch } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RemoteStore } from '../src/remote/store';
import type { RemoteState, SessionEntry, WindowEntry } from '../src/remote/types';

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return { ...actual, watch: vi.fn(actual.watch) };
});
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    rename: vi.fn(actual.rename),
    rm: vi.fn(actual.rm),
    stat: vi.fn(actual.stat),
    unlink: vi.fn(actual.unlink),
  };
});

// Near the real time, because the age of a lock comes from the time of its file.
// Full seconds: a file system can round the time of a file.
const START = Math.floor(Date.now() / 1000) * 1000;

let dir: string;
let folder: string;
let time: number;
let store: RemoteStore;

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'aitoolbelt remote '));
  folder = path.join(dir, 'remote');
  time = START;
  store = new RemoteStore(folder, () => time);
});

afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

const STATE: RemoteState = {
  version: 1,
  port: 21071,
  access: 'network',
  address: '192.168.1.20',
  tunnel: 'https://abc-21071.euw.devtunnels.ms',
  hostId: 'one',
  startedAt: START,
};

function windowEntry(id: string, updatedAt = time): WindowEntry {
  return { id, port: 40000, token: `token-${id}`, updatedAt, focusedAt: START };
}

function session(hash: string): SessionEntry {
  return { hash, keyHash: `key-${hash}`, device: 'Phone', createdAt: START, usedAt: START };
}

const errorWith = (code: string): Error => Object.assign(new Error(code), { code });

async function ids(): Promise<string[]> {
  return (await store.windows()).map((entry) => entry.id).sort();
}

describe('state', () => {
  it('is undefined at first', async () => {
    expect(await store.readState()).toBeUndefined();
  });

  it('survives a round trip, also for another window', async () => {
    await store.writeState(STATE);
    expect(await new RemoteStore(folder).readState()).toEqual(STATE);
  });

  it('reads a broken file as undefined', async () => {
    await store.writeState(STATE);
    for (const text of ['{', 'null', '{"version":2}']) {
      await fs.writeFile(path.join(folder, 'state.json'), text);
      expect(await store.readState()).toBeUndefined();
    }
  });

  it('turns off: removes the state and the codes, keeps the sessions', async () => {
    await store.writeState(STATE);
    await store.changeSessions(() => [session('a')]);
    await store.addCode('c0de', time + 1000);

    await store.writeState(undefined);

    expect(await store.readState()).toBeUndefined();
    expect(await store.useCode('c0de')).toBe(false);
    expect(await store.sessions()).toEqual([session('a')]);
  });

  it('tries the rename again when another process reads the target', async () => {
    const busy = Object.assign(new Error('busy'), { code: 'EPERM' });
    vi.mocked(fs.rename).mockRejectedValueOnce(busy).mockRejectedValueOnce(busy);
    await store.writeState(STATE);
    expect(await store.readState()).toEqual(STATE);
  });

  it('reports another error of the rename and leaves no temporary file', async () => {
    vi.mocked(fs.rename).mockRejectedValueOnce(
      Object.assign(new Error('full'), { code: 'ENOSPC' }),
    );
    await expect(store.writeState(STATE)).rejects.toThrow('full');
    expect(await fs.readdir(folder)).toEqual([]);
  });
});

describe('input in terminals', () => {
  const file = (): string => path.join(folder, 'input.json');

  it('is off without a file, and with a broken one', async () => {
    expect(await store.isInputAllowed()).toBe(false);
    await store.writeInputAllowed(true);
    for (const text of ['', '{', '{}', '"true"', '1', '[true]', 'null', 'false']) {
      await fs.writeFile(file(), text);
      expect(await store.isInputAllowed(), text).toBe(false);
    }
  });

  it('stays on after a stop, and each window sees a change at once', async () => {
    const other = new RemoteStore(folder);
    await store.writeInputAllowed(true);
    await store.writeState(STATE);
    await store.writeState(undefined);
    expect([await store.isInputAllowed(), await other.isInputAllowed()]).toEqual([true, true]);
    await other.writeInputAllowed(false);
    expect([await store.isInputAllowed(), await other.isInputAllowed()]).toEqual([false, false]);
  });

  it('is off after a turn off that cannot write, because then the file goes away', async () => {
    await store.writeInputAllowed(true);
    vi.mocked(fs.rename).mockRejectedValueOnce(errorWith('ENOSPC'));
    await store.writeInputAllowed(false);
    expect(await store.isInputAllowed()).toBe(false);
    expect(await fs.readdir(folder)).toEqual([]);
  });

  it('tells that a change failed', async () => {
    vi.mocked(fs.rename).mockRejectedValueOnce(errorWith('ENOSPC'));
    await expect(store.writeInputAllowed(true)).rejects.toThrow('ENOSPC');
    expect(await store.isInputAllowed()).toBe(false);

    await store.writeInputAllowed(true);
    vi.mocked(fs.rename).mockRejectedValueOnce(errorWith('ENOSPC'));
    // The first call removes the temporary file, the second one is for the file itself.
    vi.mocked(fs.rm).mockResolvedValueOnce(undefined).mockRejectedValueOnce(errorWith('EROFS'));
    await expect(store.writeInputAllowed(false)).rejects.toThrow('ENOSPC');
    expect(await store.isInputAllowed()).toBe(true);
  });

  it('is off when the file cannot be read', async () => {
    // A folder with this name gives an error that is not "missing".
    await fs.mkdir(file(), { recursive: true });
    expect(await store.isInputAllowed()).toBe(false);
  });
});

describe('windows', () => {
  it('survive a round trip', async () => {
    await store.writeWindow(windowEntry('one'));
    expect(await store.windows()).toEqual([windowEntry('one')]);
  });

  it('leave out broken files', async () => {
    await store.writeWindow(windowEntry('one'));
    await fs.writeFile(path.join(folder, 'windows', 'two.json'), '{');
    await fs.writeFile(path.join(folder, 'windows', 'three.json'), '{"id":"three"}');
    expect(await ids()).toEqual(['one']);
  });

  it('leave out an entry that is older than 90 s', async () => {
    await store.writeWindow(windowEntry('old', time - 90_001));
    await store.writeWindow(windowEntry('live', time - 90_000));
    expect(await ids()).toEqual(['live']);
    expect(await fs.readdir(path.join(folder, 'windows'))).toHaveLength(2);
  });

  it('remove files that are older than 24 hours when an entry is written', async () => {
    await store.writeWindow(windowEntry('dead'));
    time += 24 * 60 * 60_000 + 1;
    await store.writeWindow(windowEntry('new'));
    expect(await fs.readdir(path.join(folder, 'windows'))).toEqual(['new.json']);
  });

  it('are removed at once on dispose', async () => {
    await store.writeWindow(windowEntry('one'));
    store.removeWindowSync('one');
    store.removeWindowSync('one');
    expect(await store.windows()).toEqual([]);
  });
});

describe('isOn', () => {
  it('is false without a state', async () => {
    await store.writeWindow(windowEntry('one'));
    expect(await store.isOn('one')).toBe(false);
  });

  it('is true with a live window', async () => {
    await store.writeState(STATE);
    await store.writeWindow(windowEntry('one'));
    expect(await store.isOn('other')).toBe(true);
  });

  it('is false when only old entries of other windows exist', async () => {
    await store.writeState(STATE);
    await store.writeWindow(windowEntry('one', time - 90_001));
    expect(await store.isOn('two')).toBe(false);
  });

  it('stays true for a window after a sleep of the computer', async () => {
    await store.writeState(STATE);
    await store.writeWindow(windowEntry('one'));
    time += 10 * 60_000;
    expect(await store.isOn('one')).toBe(true);
    expect(await store.readState()).toEqual(STATE);
  });
});

describe('lock', () => {
  const later = (): Promise<string> =>
    new Promise((resolve) => {
      setTimeout(() => {
        resolve('done');
      }, 50);
    });

  it('runs only one of two works at the same time', async () => {
    const work = vi.fn(later);
    const results = await Promise.all([store.withLock(work), store.withLock(work)]);
    expect(work).toHaveBeenCalledTimes(1);
    expect(results.sort()).toEqual(['done', undefined]);
  });

  it('is free again after the work, also after an error', async () => {
    await expect(store.withLock(() => Promise.reject(new Error('no')))).rejects.toThrow('no');
    expect(await store.withLock(later)).toBe('done');
    expect(await store.withLock(later)).toBe('done');
  });

  it.each(['EPERM', 'EBUSY'])('counts as taken when its file gives %s', async (code) => {
    await fs.mkdir(folder, { recursive: true });
    await fs.writeFile(path.join(folder, 'start.lock'), '');
    vi.mocked(fs.stat).mockRejectedValueOnce(errorWith(code));
    expect(await store.withLock(later)).toBeUndefined();
  });

  it('ignores a lock that is older than 10 s', async () => {
    const lock = path.join(folder, 'start.lock');
    await fs.mkdir(folder, { recursive: true });
    await fs.writeFile(lock, '');
    await fs.utimes(lock, START / 1000, START / 1000);

    time = START + 10_000;
    expect(await store.withLock(later)).toBeUndefined();
    time = START + 10_001;
    expect(await store.withLock(later)).toBe('done');
  });
});

describe('sessions', () => {
  it('without the hash of a key are not valid', async () => {
    const old = { ...session('old'), keyHash: undefined } as unknown as SessionEntry;
    await store.changeSessions(() => [old, session('new')]);
    expect(await store.sessions()).toEqual([session('new')]);
  });

  it('keeps both changes of two windows at the same time', async () => {
    const other = new RemoteStore(folder);
    await Promise.all([
      store.changeSessions((all) => [...all, session('a')]),
      other.changeSessions((all) => [...all, session('b')]),
    ]);
    expect((await store.sessions()).map((entry) => entry.hash).sort()).toEqual(['a', 'b']);
  });

  it('gives up after 2 s when the lock stays taken', async () => {
    await fs.mkdir(folder, { recursive: true });
    await fs.writeFile(path.join(folder, 'sessions.lock'), '');
    const real = new RemoteStore(folder);
    await expect(real.changeSessions(() => [])).rejects.toMatchObject({ code: 'devices-locked' });
  });

  it('reads a broken file as empty', async () => {
    await fs.mkdir(folder, { recursive: true });
    await fs.writeFile(path.join(folder, 'sessions.json'), '{');
    expect(await store.sessions()).toEqual([]);
  });
});

describe('codes', () => {
  it('can be used by one caller only', async () => {
    await store.addCode('c0de', time + 1000);
    const results = await Promise.all(Array.from({ length: 10 }, () => store.useCode('c0de')));
    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it('work once when several callers remove the same file with success, like on macOS', async () => {
    await store.addCode('c0de', time + 1000);
    vi.mocked(fs.unlink).mockResolvedValue();
    vi.mocked(fs.rm).mockResolvedValue();
    try {
      const other = new RemoteStore(folder, () => time);
      const results = await Promise.all(
        Array.from({ length: 10 }, (_, i) => (i % 2 ? store : other).useCode('c0de')),
      );
      expect(results.filter(Boolean)).toHaveLength(1);
      expect(await store.useCode('c0de')).toBe(false);
    } finally {
      vi.mocked(fs.unlink).mockReset();
      vi.mocked(fs.rm).mockReset();
    }
  });

  it.each(['EPERM', 'EBUSY'])('work once when a virus scanner gives %s', async (code) => {
    await store.addCode('c0de', time + 1000);
    vi.mocked(fs.rm).mockRejectedValueOnce(errorWith(code)).mockRejectedValueOnce(errorWith(code));
    expect(await store.useCode('c0de')).toBe(true);
    expect(await store.useCode('c0de')).toBe(false);
  });

  it('can not be used after their end', async () => {
    await store.addCode('c0de', time + 1000);
    time += 1001;
    expect(await store.useCode('c0de')).toBe(false);
  });

  it('are removed after their end when a new code is added', async () => {
    await store.addCode('old', time + 1000);
    time += 1001;
    await store.addCode('new', time + 1000);
    expect(await fs.readdir(path.join(folder, 'codes'))).toEqual(['new']);
  });

  it('leave a mark after the use, only until their end', async () => {
    await store.addCode('used', time + 1000);
    await store.useCode('used');
    await store.addCode('second', time + 5000);
    expect(await fs.readdir(path.join(folder, 'codes'))).toHaveLength(2);
    expect(await store.hasCode('used')).toBe(false);
    time += 1001;
    await store.addCode('third', time + 1000);
    expect((await fs.readdir(path.join(folder, 'codes'))).sort()).toEqual(['second', 'third']);
  });
});

describe.skipIf(process.platform === 'win32')('files', () => {
  it('only the user can read them', async () => {
    await store.writeState(STATE);
    await store.writeWindow(windowEntry('one'));
    await store.changeSessions(() => [session('a')]);
    await store.addCode('c0de', time + 1000);

    for (const name of ['state.json', 'windows/one.json', 'sessions.json', 'codes/c0de']) {
      expect((await fs.stat(path.join(folder, name))).mode & 0o777).toBe(0o600);
    }
  });
});

describe('watch', () => {
  /** The systems differ in when and how often they tell a change, so the events are made here. */
  function fakeWatch() {
    const listeners: ((event: string, name: string | null) => void)[] = [];
    const close = vi.fn();
    vi.mocked(watch).mockImplementation(((_folder: string, listener: (typeof listeners)[0]) => {
      listeners.push(listener);
      return { on: vi.fn(), close } as unknown as FSWatcher;
    }) as never);
    vi.useFakeTimers();
    return {
      close,
      tell: (...names: (string | null)[]) => {
        for (const name of names) {
          listeners.forEach((listener) => {
            listener('rename', name);
          });
        }
      },
    };
  }

  afterEach(() => {
    vi.useRealTimers();
    vi.mocked(watch).mockReset();
  });

  it('makes one call for several changes, and one more for a later change', () => {
    const system = fakeWatch();
    const changed = vi.fn();
    store.watch(changed);
    system.tell('state.json', 'one.json', 'c0de', null);
    expect(changed).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1000);
    expect(changed).toHaveBeenCalledTimes(1);
    system.tell('state.json');
    vi.advanceTimersByTime(1000);
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it('says nothing about locks and temporary files, and nothing after dispose', () => {
    const system = fakeWatch();
    const changed = vi.fn();
    const watcher = store.watch(changed);
    system.tell('start.lock', 'sessions.lock', 'a.tmp');
    vi.advanceTimersByTime(1000);
    expect(changed).not.toHaveBeenCalled();

    system.tell('state.json');
    watcher.dispose();
    vi.advanceTimersByTime(1000);
    expect(changed).not.toHaveBeenCalled();
    expect(system.close).toHaveBeenCalledTimes(3);
  });

  it.each([
    ['the state', () => store.writeState(STATE)],
    ['a window', () => store.writeWindow(windowEntry('one'))],
    ['a code', () => store.addCode('c0de', time + 1000)],
    ['input in terminals', () => store.writeInputAllowed(true)],
  ])('hears from the real system about %s', async (_name, change) => {
    const changed = vi.fn();
    const watcher = store.watch(changed);
    try {
      // Again and again: a system can need a moment until it watches.
      await vi.waitFor(
        async () => {
          await change();
          expect(changed).toHaveBeenCalled();
        },
        { timeout: 20_000, interval: 200 },
      );
    } finally {
      watcher.dispose();
    }
  });

  it('does not throw when the folder can not be watched', async () => {
    await fs.writeFile(folder, 'a file, not a folder');
    expect(() => {
      store.watch(vi.fn()).dispose();
    }).not.toThrow();
  });
});
