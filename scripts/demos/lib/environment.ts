// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** A coding environment with the replayed agent. */

import { spawnSync } from 'node:child_process';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import * as path from 'node:path';

import type * as Agents from '../../../src/environment/agents.ts';
import type * as Resources from '../../../src/environment/resources.ts';
import type * as Templates from '../../../src/environment/templates.ts';
import type { FakeDocker } from '../fake/docker.ts';
import { copyFixture } from './fixtures.ts';
import type { Stage } from './stage.ts';
import { CACHE, load } from './tools.ts';

/** Loads a module of the extension. Node.js cannot read its imports without file endings. */
function loadSource(name: string): unknown {
  const file = path.join(CACHE, 'modules', `${path.basename(name)}.cjs`);
  const esbuild = load('esbuild') as typeof import('esbuild');
  esbuild.buildSync({
    entryPoints: [path.join('src', `${name}.ts`)],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: file,
  });
  return load(file);
}

/** Writes the same files as "AI Tools: Create coding environment". */
export async function writeEnvironment(folder: string, agentIds: readonly string[]): Promise<void> {
  const { renderEnvironmentFiles } = loadSource('environment/templates') as typeof Templates;
  const { computeResources } = loadSource('environment/resources') as typeof Resources;
  const { AGENTS } = loadSource('environment/agents') as typeof Agents;
  const system: Resources.SystemInfo = {
    cpus: 8,
    memoryBytes: 16 * 1024 ** 3,
    architecture: 'aarch64',
    source: 'docker',
  };
  const files = renderEnvironmentFiles({
    projectName: 'demo-shop-3f9a1c',
    agents: AGENTS.filter((agent) => agentIds.includes(agent.id)),
    resources: computeResources(system),
    system,
  });
  for (const file of files) {
    const target = path.join(folder, file.path);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, file.content);
  }
}

/** The folder "demo-shop" with an environment and the files of the project. */
export async function writeDemoShop(workDir: string, agentIds: readonly string[]): Promise<string> {
  const folder = path.join(workDir, 'demo-shop');
  await writeEnvironment(folder, agentIds);
  await copyFixture('demo-shop', path.join(folder, 'workspace'));
  return folder;
}

/** Puts the fake "docker" into the first folder of the PATH, and the agents into the "container". */
export async function writeFakeDocker(root: string, docker: FakeDocker): Promise<void> {
  await writeFile(path.join(root, 'docker.json'), JSON.stringify(docker));
  const node = `'${process.execPath}' --disable-warning=MODULE_TYPELESS_PACKAGE_JSON`;
  const writeProgram = async (file: string, script: string, args = ''): Promise<string> => {
    const program = path.join(root, file);
    const source = path.join(process.cwd(), 'scripts', 'demos', 'fake', script);
    await mkdir(path.dirname(program), { recursive: true });
    await writeFile(
      program,
      `#!/bin/sh\nDEMO_ROOT='${root}' exec ${node} '${source}' ${args} "$@"\n`,
    );
    await chmod(program, 0o755);
    return program;
  };
  const program = await writeProgram(path.join('bin', 'docker'), 'docker.ts');
  for (const agent of docker.agents) {
    await writeProgram(path.join('container-bin', agent), 'agent.ts', agent);
  }
  const test = spawnSync(program, ['info', '--format', '{{.ServerVersion}}'], { encoding: 'utf8' });
  if (test.status !== 0) {
    throw new Error(`The fake docker does not work: ${test.stderr}`);
  }
}

/** Opens an agent with the real command. Use it in `prepare`. */
export async function openAgent(stage: Stage, label: string): Promise<void> {
  const { page } = stage;
  await stage.command('AI Tools: Open coding environment');
  const setUp = page.getByRole('button', { name: 'Set Up', exact: true });
  const agent = page.locator('.quick-input-list .monaco-list-row', { hasText: label }).first();
  await setUp.or(agent).first().waitFor();
  if (await setUp.isVisible()) {
    await setUp.click();
  }
  await agent.click();
  await page.locator('.xterm-rows', { hasText: label }).first().waitFor();
}

/** Opens an agent on the left. Files open next to it, on the right. Use it in `prepare`. */
export async function openAgentBeside(stage: Stage, label: string): Promise<void> {
  await openAgent(stage, label);
  await stage.command('View: Lock Editor Group');
}
