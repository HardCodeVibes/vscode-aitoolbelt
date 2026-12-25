// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { installSavedApp, isAgentWritablePath } from '../src/apps/agentWritable';

let dir: string;
let env: string;

beforeEach(async () => {
  dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'aitoolbelt-writable-')));
  env = path.join(dir, 'env');
  await fs.mkdir(path.join(env, 'workspace', 'apps', 'x'), { recursive: true });
});

afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

describe('isAgentWritablePath', () => {
  it('is true when docker-compose.yaml is a file, also when workspace/.aitools is a file', async () => {
    await fs.writeFile(path.join(env, 'docker-compose.yaml'), 'services: {}\n');
    // The agent controls workspace/: it can replace .aitools with a file.
    await fs.writeFile(path.join(env, 'workspace', '.aitools'), 'not a folder');
    expect(await isAgentWritablePath(path.join(env, 'workspace', 'apps', 'x'))).toBe(true);
  });

  it('is true for an .ai-app file below workspace', async () => {
    await fs.writeFile(path.join(env, 'docker-compose.yaml'), 'services: {}\n');
    const file = path.join(env, 'workspace', 'tool.ai-app');
    await fs.writeFile(file, 'zip');
    expect(await isAgentWritablePath(file)).toBe(true);
  });

  it('is false without docker-compose.yaml or when it is a folder', async () => {
    const app = path.join(env, 'workspace', 'apps', 'x');
    expect(await isAgentWritablePath(app)).toBe(false);
    await fs.mkdir(path.join(env, 'docker-compose.yaml'));
    expect(await isAgentWritablePath(app)).toBe(false);
  });

  it('is false for folders outside of workspace', async () => {
    await fs.writeFile(path.join(env, 'docker-compose.yaml'), 'services: {}\n');
    await fs.mkdir(path.join(env, 'apps', 'y'), { recursive: true });
    expect(await isAgentWritablePath(path.join(env, 'apps', 'y'))).toBe(false);
    expect(await isAgentWritablePath(path.join(env, 'workspace'))).toBe(false);
  });

  it('follows symbolic links to the real folder', async () => {
    await fs.writeFile(path.join(env, 'docker-compose.yaml'), 'services: {}\n');
    const link = path.join(dir, 'link');
    // A junction on Windows needs no admin rights; other systems ignore the type.
    await fs.symlink(path.join(env, 'workspace', 'apps', 'x'), link, 'junction');
    expect(await isAgentWritablePath(link)).toBe(true);
  });
});

describe('installSavedApp', () => {
  function steps(install: () => Promise<boolean> = () => Promise.resolve(true)) {
    return {
      ask: vi.fn(() => Promise.resolve(true)),
      install: vi.fn(install),
      approve: vi.fn(() => Promise.resolve()),
    };
  }

  it('does not offer the install in an agent-writable folder', async () => {
    await fs.writeFile(path.join(env, 'docker-compose.yaml'), 'services: {}\n');
    await fs.writeFile(path.join(env, 'workspace', '.aitools'), 'not a folder');
    const s = steps();
    expect(await installSavedApp(path.join(env, 'workspace', 'apps', 'x'), s)).toBe(
      'agentWritable',
    );
    expect(s.ask).not.toHaveBeenCalled();
    expect(s.install).not.toHaveBeenCalled();
    expect(s.approve).not.toHaveBeenCalled();
  });

  it('installs and approves again in a folder of the user', async () => {
    const s = steps();
    expect(await installSavedApp(path.join(env, 'workspace', 'apps', 'x'), s)).toBe('approved');
    expect(s.install).toHaveBeenCalledTimes(1);
    expect(s.approve).toHaveBeenCalledTimes(1);
  });

  it('does nothing when the user says no', async () => {
    const s = steps();
    s.ask.mockResolvedValue(false);
    expect(await installSavedApp(path.join(env, 'workspace', 'apps', 'x'), s)).toBe('declined');
    expect(s.install).not.toHaveBeenCalled();
    expect(s.approve).not.toHaveBeenCalled();
  });

  it('does not approve after a canceled install', async () => {
    const s = steps(() => Promise.resolve(false));
    expect(await installSavedApp(path.join(env, 'workspace', 'apps', 'x'), s)).toBe('canceled');
    expect(s.approve).not.toHaveBeenCalled();
  });

  it('does not approve when the folder became agent-writable during the install', async () => {
    const s = steps(async () => {
      await fs.writeFile(path.join(env, 'docker-compose.yaml'), 'services: {}\n');
      return true;
    });
    expect(await installSavedApp(path.join(env, 'workspace', 'apps', 'x'), s)).toBe(
      'agentWritable',
    );
    expect(s.approve).not.toHaveBeenCalled();
  });
});
