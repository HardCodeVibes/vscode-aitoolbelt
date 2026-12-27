// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

interface Step {
  if?: string | boolean;
  uses?: string;
  run?: string;
  env?: Record<string, string>;
}

interface Job {
  needs?: string | string[];
  if?: string;
  environment?: string;
  permissions?: Record<string, string>;
  env?: Record<string, string>;
  steps: Step[];
}

const text = readFileSync(join(__dirname, '..', '.github', 'workflows', 'release.yml'), 'utf8');
const workflow = parse(text) as {
  permissions?: Record<string, string>;
  jobs: Record<string, Job>;
};

function job(name: string): Job {
  const found = workflow.jobs[name];
  if (!found) {
    throw new Error(`release.yml has no job "${name}"`);
  }
  return found;
}

/** The only step of the job that has this text in its command. */
function stepWith(name: string, command: string): Step {
  const steps = job(name).steps.filter((step) => step.run?.includes(command));
  expect(steps).toHaveLength(1);
  return steps[0] ?? {};
}

describe('release.yml', () => {
  it.each([
    ['publish', 'marketplace', 'npx vsce publish'],
    ['publish-open-vsx', 'open-vsx', 'npx ovsx publish'],
  ])('publishes the file of the release in the job %s', (name, environment, command) => {
    // Only the release: a problem of one store must not stop the other one.
    expect([job(name).needs].flat()).toEqual(['release']);
    expect(job(name).if).toBe("github.event_name == 'push' && !contains(github.ref_name, '-')");
    expect(job(name).environment).toBe(environment);
    expect(job(name).permissions).toEqual({ contents: 'read', 'id-token': 'write' });
    expect(stepWith(name, 'gh release download').run).toContain(
      '--pattern "vscode-aitoolbelt-${TAG#v}.vsix" --dir dist',
    );
    const { run } = stepWith(name, command);
    expect(run).toContain('"dist/vscode-aitoolbelt-${TAG#v}.vsix"');
    expect(run).toContain('--skip-duplicate');
    // A condition could skip the publishing, and the job would still be green.
    expect(job(name).steps.filter((step) => step.if !== undefined)).toEqual([]);
    // A new build could be another file than the one of the release.
    expect(job(name).steps.some((step) => /npm run (build|package)/.test(step.run ?? ''))).toBe(
      false,
    );
  });

  it('publishes in no other job', () => {
    const names = Object.entries(workflow.jobs)
      .filter(([, { steps }]) => steps.some((step) => /(vsce|ovsx) publish/.test(step.run ?? '')))
      .map(([name]) => name);
    expect(names).toEqual(['publish', 'publish-open-vsx']);
  });

  it('gives the token of Open VSX only to the step of ovsx', () => {
    expect(stepWith('publish-open-vsx', 'npx ovsx publish').env).toEqual({
      OVSX_PAT: '${{ secrets.OVSX_PAT }}',
    });
    expect(text.match(/secrets\s*[.[]/g)).toHaveLength(1);
    expect(text).not.toContain('secrets: inherit');
  });

  it('gives each job only the permissions that it needs', () => {
    // The default of all jobs has no right to write.
    expect(workflow.permissions).toEqual({ contents: 'read' });
    const permissions = Object.entries(workflow.jobs).map(([name, job]) => [name, job.permissions]);
    expect(Object.fromEntries(permissions)).toEqual({
      release: { contents: 'write' },
      publish: { contents: 'read', 'id-token': 'write' },
      'publish-open-vsx': { contents: 'read', 'id-token': 'write' },
    });
  });

  it('uses the same actions in both publish jobs', () => {
    const actions = (name: string): string[] =>
      job(name).steps.flatMap((step) => (step.uses === undefined ? [] : [step.uses]));
    expect(actions('publish-open-vsx')).toEqual(actions('publish'));
  });

  it('pins all actions to a commit, with the version as a comment', () => {
    const lines = text.split(/\r?\n/).filter((line) => /^\s*(- )?uses:/.test(line));
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.filter((line) => !/@[0-9a-f]{40} # v\d+\.\d+\.\d+$/.test(line))).toEqual([]);
  });
});
