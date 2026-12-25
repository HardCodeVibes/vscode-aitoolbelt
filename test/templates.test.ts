// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import { getAgents } from '../src/environment/agents';
import { computeResources, type SystemInfo } from '../src/environment/resources';
import {
  LAYOUT_VERSION,
  readLayoutVersion,
  readProjectName,
  renderDockerCompose,
  renderDockerfile,
  renderEnvironmentFiles,
  toProjectName,
  type TemplateOptions,
} from '../src/environment/templates';

const system: SystemInfo = {
  cpus: 12,
  memoryBytes: 32 * 1024 ** 3,
  architecture: 'aarch64',
  source: 'docker',
};

function options(ids: string[]): TemplateOptions {
  return {
    projectName: 'my-env-a1b2c3',
    agents: getAgents(ids),
    resources: computeResources(system),
    system,
  };
}

describe('renderEnvironmentFiles', () => {
  it('creates all expected files', () => {
    const paths = renderEnvironmentFiles(options(['claude'])).map((f) => f.path);
    expect(paths.sort()).toEqual(
      [
        'Dockerfile',
        'docker-compose.yaml',
        'workspace/.aitools/settings.json',
        'workspace/.aitools/settings.user.json',
        'workspace/.empty',
        'workspace/.env',
        'workspace/.gitignore',
        'workspace/AGENTS.md',
        'workspace/CLAUDE.md',
      ].sort(),
    );
  });

  it('writes {} into both settings files', () => {
    const files = renderEnvironmentFiles(options(['claude']));
    for (const path of [
      'workspace/.aitools/settings.json',
      'workspace/.aitools/settings.user.json',
    ]) {
      expect(JSON.parse(files.find((f) => f.path === path)?.content ?? '')).toEqual({});
    }
  });

  it('lets AGENTS.md point to CLAUDE.md', () => {
    const agentsMd = renderEnvironmentFiles(options(['claude'])).find(
      (f) => f.path === 'workspace/AGENTS.md',
    );
    expect(agentsMd?.content).toContain('@CLAUDE.md');
  });
});

describe('renderDockerCompose', () => {
  it('sets platform and resources', () => {
    const yaml = renderDockerCompose(options(['claude']));
    expect(yaml).toContain('platform: linux/arm64');
    expect(yaml).toContain("cpus: '10.0'");
    expect(yaml).toContain('memory: 24g');
    expect(yaml).toContain('size=8g');
    expect(yaml).toContain('- ./workspace/.env');
  });

  it('keeps the whole home folder in one volume', () => {
    const yaml = renderDockerCompose(options(['claude', 'opencode', 'pi']));
    expect(yaml).toContain('- home:/home/node');
    expect(yaml).toMatch(/^volumes:\n {2}home:\n$/m);
    expect(yaml).not.toContain('claude-config');
  });

  it('sets a fixed project name and the layout version', () => {
    const yaml = renderDockerCompose(options(['claude']));
    expect(yaml).toMatch(/^name: my-env-a1b2c3$/m);
    expect(readLayoutVersion(yaml)).toBe(LAYOUT_VERSION);
  });

  it('comments out the platform if the architecture is unknown', () => {
    const yaml = renderDockerCompose({
      ...options(['pi']),
      resources: computeResources({ ...system, architecture: 'mips' }),
    });
    expect(yaml).toContain('# platform:');
  });

  it('never uses tabs (YAML)', () => {
    expect(renderDockerCompose(options(['claude', 'opencode', 'pi']))).not.toContain('\t');
  });
});

describe('renderDockerfile', () => {
  it('installs only the selected agents', () => {
    const dockerfile = renderDockerfile(options(['pi']));
    expect(dockerfile).toContain('@earendil-works/pi-coding-agent');
    expect(dockerfile).not.toContain('claude.ai/install.sh');
    expect(dockerfile).not.toContain('opencode.ai');
  });

  it('installs all agents', () => {
    const dockerfile = renderDockerfile(options(['claude', 'opencode', 'pi']));
    expect(dockerfile).toContain('claude.ai/install.sh');
    expect(dockerfile).toContain('opencode.ai/v2/install');
    expect(dockerfile).toContain('@earendil-works/pi-coding-agent');
  });

  it('installs global npm packages into the home folder', () => {
    const dockerfile = renderDockerfile(options(['pi']));
    expect(dockerfile).toContain('ENV NPM_CONFIG_PREFIX=/home/node/.npm-global');
    expect(dockerfile).toContain('/home/node/.npm-global/bin');
    expect(dockerfile).toContain('chown -R node:node /workspace /home/node');
  });

  it('keeps all Claude Code data in ~/.claude', () => {
    expect(renderDockerfile(options(['claude']))).toContain(
      'ENV CLAUDE_CONFIG_DIR=/home/node/.claude',
    );
  });

  it('has no firewall setup', () => {
    const dockerfile = renderDockerfile(options(['claude']));
    expect(dockerfile).not.toContain('init-firewall');
    expect(dockerfile).not.toContain('iptables');
  });
});

describe('toProjectName', () => {
  it.each([
    ['My Env', 'abc123', 'my-env-abc123'],
    ['__x', 'abc123', 'x-abc123'],
    ['Äpfel & Birnen!', 'abc123', 'pfel-birnen-abc123'],
    ['', 'abc123', 'aitoolbelt-abc123'],
    ['---', 'abc123', 'aitoolbelt-abc123'],
  ])('%s -> %s', (folder, id, expected) => {
    expect(toProjectName(folder, id)).toBe(expected);
  });

  it('always gives a valid Compose project name', () => {
    for (const folder of ['A', 'a.b.c', '  spaces  ', '9lives', 'x'.repeat(100), '日本語']) {
      expect(toProjectName(folder, 'ff00aa')).toMatch(/^[a-z0-9][a-z0-9_-]*$/);
    }
  });
});

describe('readLayoutVersion', () => {
  it('returns 1 for files without a layout block', () => {
    expect(readLayoutVersion('services:\n  dev:\n    image: x\n')).toBe(1);
  });
  it('reads the layout number', () => {
    expect(readLayoutVersion('name: a\n\nx-aitoolbelt:\n  layout: 7\n\nservices: {}\n')).toBe(7);
  });
  it('reads the layout from any x- block', () => {
    expect(readLayoutVersion('name: a\n\nx-other:\n  layout: 2\n\nservices: {}\n')).toBe(2);
  });
  it('works with Windows line ends', () => {
    expect(readLayoutVersion('x-aitoolbelt:\r\n  layout: 2\r\n')).toBe(2);
  });
});

describe('readProjectName', () => {
  it('reads the name from a generated file', () => {
    expect(readProjectName(renderDockerCompose(options(['pi'])))).toBe('my-env-a1b2c3');
  });
  it('accepts quotes and comments', () => {
    expect(readProjectName('name: "abc-1"  # comment\n')).toBe('abc-1');
  });
  it('returns undefined without a top-level name', () => {
    expect(readProjectName('services:\n  dev:\n    name: x\n')).toBeUndefined();
    expect(readProjectName('')).toBeUndefined();
  });
});
