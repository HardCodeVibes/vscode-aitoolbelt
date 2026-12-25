// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

import { type Catalog, parseCatalog } from '../scripts/demos/lib/catalog.ts';
import { addressesOf } from '../scripts/website/lib/addresses.ts';
import {
  escapeHtml,
  fillTemplate,
  renderAgentTools,
  renderDemo,
  renderMoreTools,
} from '../scripts/website/lib/render.ts';
import { planSite } from '../scripts/website/lib/site.ts';
import { stillFrame } from '../scripts/website/lib/stillFrame.ts';
import { type PageTool, pageTools, parseTools, type Tool } from '../scripts/website/lib/tools.ts';

const ROOT = path.join(__dirname, '..');
const read = (...parts: string[]): string => readFileSync(path.join(ROOT, ...parts), 'utf8');

const TOOL: Tool = { id: 'one', name: 'One', section: 'more', text: 'Does one thing.', still: 1 };
const DEMO = {
  id: 'one',
  title: 'One',
  alt: 'Shows one.',
  wikiPage: 'One-Page',
  agent: false,
  covers: [],
};
const PAGE_TOOL: PageTool = { ...TOOL, alt: DEMO.alt, wikiPage: DEMO.wikiPage };
const catalog = (changes: Partial<Catalog> = {}): Catalog => ({
  demos: [DEMO],
  exceptions: [],
  pending: [],
  ...changes,
});
const PENDING = [{ id: 'one', reason: 'No container.', since: '2026-12-25' }];

describe('pageTools', () => {
  it('joins a tool with its demo', () => {
    expect(pageTools([TOOL], catalog())).toEqual({ tools: [PAGE_TOOL], warnings: [] });
  });

  it('keeps the order of tools.json', () => {
    const demos = [DEMO, { ...DEMO, id: 'two' }];
    const { tools } = pageTools([{ ...TOOL, id: 'two' }, TOOL], catalog({ demos }));
    expect(tools.map((tool) => tool.id)).toEqual(['two', 'one']);
  });

  it('leaves out a pending demo and warns', () => {
    expect(pageTools([TOOL], catalog({ pending: PENDING }))).toEqual({
      tools: [],
      warnings: ['one has no GIF yet (pending). The page leaves it out.'],
    });
  });

  it('needs no entry for a pending demo', () => {
    expect(pageTools([], catalog({ pending: PENDING }))).toEqual({ tools: [], warnings: [] });
  });

  it('names all problems at once', () => {
    expect(() => pageTools([{ ...TOOL, id: 'old' }], catalog())).toThrow(
      'website/tools.json: one is missing. old has no demo in demos.json.',
    );
  });
});

describe('parseTools', () => {
  const START = { id: 'start', name: 'Start', section: 'start', still: 0 };
  const AGENT = {
    id: 'agent',
    name: 'Agent',
    section: 'agents',
    text: 'Helps.',
    color: '#1fb0cc',
    icon: '<path d="M0 0"/>',
    still: 1.5,
  };
  const parse = (...tools: object[]): Tool[] => parseTools(JSON.stringify({ tools }));

  it('reads all sections', () => {
    expect(parse(START, AGENT, TOOL)).toEqual([{ ...START, text: '' }, AGENT, TOOL]);
  });

  it.each([
    ['an unknown section', [START, { ...TOOL, section: 'other' }]],
    ['a tool without a text', [START, { ...TOOL, text: ' ' }]],
    ['an agent tool without a color', [START, { ...AGENT, color: undefined }]],
    ['an agent tool without an icon', [START, { ...AGENT, icon: undefined }]],
    ['a color by name', [START, { ...AGENT, color: 'red' }]],
    ['a negative time', [START, { ...TOOL, still: -1 }]],
    ['the same id twice', [START, TOOL, TOOL]],
    ['an id with a path', [START, { ...TOOL, id: '../one' }]],
    ['no start tool', [TOOL]],
    ['two start tools', [START, { ...START, id: 'again' }]],
  ])('refuses %s', (_name, tools) => {
    expect(() => parse(...tools)).toThrow('website/tools.json');
  });
});

describe('addressesOf', () => {
  const pkg = (url: string): string =>
    JSON.stringify({
      name: 'my-tool',
      publisher: 'me',
      repository: { type: 'git', url },
      engines: { vscode: '^1.150.0' },
    });

  it.each([
    'https://github.com/Other/My-Repo.git',
    'git+https://github.com/Other/My-Repo.git',
    'https://github.com/Other/My-Repo',
  ])('follows the repository %s', (url) => {
    expect(addressesOf(pkg(url))).toEqual({
      repository: 'https://github.com/Other/My-Repo',
      wiki: 'https://github.com/Other/My-Repo/wiki',
      issues: 'https://github.com/Other/My-Repo/issues',
      changelog: 'https://github.com/Other/My-Repo/blob/main/CHANGELOG.md',
      marketplace: 'https://marketplace.visualstudio.com/items?itemName=me.my-tool',
      owner: 'https://other.github.io/',
      page: 'https://other.github.io/My-Repo/',
      base: '/My-Repo/',
      vscode: '1.150',
    });
  });

  it('refuses another host', () => {
    expect(() => addressesOf(pkg('https://gitlab.com/a/b.git'))).toThrow('repository.url');
  });
});

describe('rendering of the website', () => {
  it('escapes all special characters', () => {
    expect(escapeHtml(`<a href="x">&'</a>`)).toBe(
      '&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;',
    );
  });

  it('shows texts as written', () => {
    const html = renderMoreTools([{ ...PAGE_TOOL, text: 'a < b & "c" $& $1' }], 'https://x/wiki');
    const page = fillTemplate(
      '<p>{{note}}</p><!-- tools:more -->',
      { note: '<$&>' },
      { 'tools:more': html },
    );
    expect(page).toContain('a &lt; b &amp; &quot;c&quot; $&amp; $1');
    expect(page).toContain('<p>&lt;$&amp;&gt;</p>');
  });

  it('links each heading to the wiki page', () => {
    const agent = { ...PAGE_TOOL, color: '#1fb0cc', icon: '<path d="M0 0"/>' };
    const link = '<a href="https://x/wiki/One-Page">One</a>';
    expect(renderMoreTools([PAGE_TOOL], 'https://x/wiki')).toContain(link);
    expect(renderAgentTools([agent], 'https://x/wiki')).toContain(link);
    expect(renderAgentTools([agent], 'https://x/wiki')).toContain('--color: #1fb0cc');
  });

  it('loads GIF and still late', () => {
    const html = renderDemo(PAGE_TOOL);
    expect(html.match(/loading="lazy"/g)).toHaveLength(2);
    expect(html).toContain('src="demos/one.gif"');
    expect(html).toContain('src="stills/one.png"');
  });

  it('does not load the GIF when the system asks for less motion', () => {
    // display: none alone does not stop the download.
    expect(renderDemo(PAGE_TOOL)).toMatch(
      /<source media="\(prefers-reduced-motion: reduce\)" srcset="stills\/one\.png">\s*<img src="demos\/one\.gif"/,
    );
  });

  it('refuses a placeholder without a value', () => {
    expect(() => fillTemplate('{{a}}', {}, {})).toThrow('{{a}}');
    expect(() => fillTemplate('<!-- a -->', {}, {})).toThrow('<!-- a -->');
  });

  it('refuses a value that the template does not use', () => {
    expect(() => fillTemplate('', { a: '1' }, {})).toThrow('{{a}}');
    expect(() => fillTemplate('', {}, { b: '1' })).toThrow('<!-- b -->');
  });

  it('does not fill placeholders inside of values', () => {
    expect(fillTemplate('{{a}}', { a: '{{b}}' }, {})).toBe('{{b}}');
  });
});

describe('stillFrame', () => {
  it.each([
    [0, 0],
    [0.5, 1],
    [1.49, 1],
    [1.5, 2],
  ])('at %d s it is picture %d', (seconds, frame) => {
    expect(stillFrame([50, 100, 50], seconds)).toBe(frame);
  });

  it('refuses a time after the end', () => {
    expect(() => stillFrame([50, 100, 50], 2)).toThrow('The GIF has only 2 s.');
  });
});

describe('files of the website', () => {
  const template = read('website', 'template.html');
  const missing = read('website', '404.html');
  const css = read('website', 'styles.css');

  it('has the agreed copy', () => {
    const text = template.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ');
    for (const part of [
      'Run AI coding agents in Docker, right from VS Code.',
      'For Claude Code, opencode and pi. With tools that let you and your agents work in the same window.',
      'The agent dialog in the GIFs is replayed and shortened. VS Code and AI ToolBelt are real.',
      'AI Tools: Create coding environment',
      'VS Code {{vscode}} or newer',
      'Try it, and tell us what is missing.',
      'A project of HardCodeVibes',
    ]) {
      expect(text).toContain(part);
    }
  });

  it('loads nothing from other servers and has no scripts', () => {
    for (const html of [template, missing]) {
      expect(html).not.toMatch(/<script|[–—]/);
      expect(html).not.toMatch(/(?:src|<link[^>]*href)="https?:/);
    }
    expect(css).not.toMatch(/url\(["']?(?:https?:)?\/\//);
  });

  it('has no fixed address of this repository, because the project can move', () => {
    for (const html of [template, missing]) {
      expect(html).not.toMatch(/github\.com\/HardCodeVibes|hardcodevibes\.github\.io/i);
    }
  });

  it('has a 404 page that works below any address', () => {
    const links = [...missing.matchAll(/(?:src|href)="([^"]*)"/g)].map((match) => match[1]);
    expect(links.length).toBeGreaterThan(3);
    for (const link of links) {
      expect(link).toMatch(/^(?:\{\{|#)/);
    }
  });

  it('stops motion on request', () => {
    expect(css).toMatch(/prefers-reduced-motion: reduce/);
    expect(css).toMatch(/:has\(#pause:checked\)/);
    expect(template).toContain('id="pause"');
  });
});

describe('website of this repository', () => {
  const tools = parseTools(read('website', 'tools.json'));
  const demos = parseCatalog(read('scripts', 'demos', 'demos.json'));

  it('has a still for each tool on the page, and no others', () => {
    const files = readdirSync(path.join(ROOT, 'website', 'stills'));
    const shown = pageTools(tools, demos).tools.map((tool) => `${tool.id}.png`);
    expect(files.sort()).toEqual(shown.sort());
    for (const file of files) {
      const png = readFileSync(path.join(ROOT, 'website', 'stills', file));
      expect([png.readUInt32BE(16), png.readUInt32BE(20)], file).toEqual([960, 540]);
    }
  });

  it('can be built from the real files', () => {
    const { pages, files } = planSite(read, (file) => existsSync(path.join(ROOT, file)));
    expect(Object.keys(pages)).toEqual(['index.html', '404.html']);
    for (const html of Object.values(pages)) {
      expect(html).not.toMatch(/\{\{|<!--/);
    }
    // Each local file that a page or the styles ask for is in the result.
    const targets = files.map(({ to }) => to.replaceAll(path.sep, '/'));
    const wanted = [...pages['index.html'].matchAll(/(?:src|srcset|href)="([^":#{/][^":]*)"/g)]
      .map((match) => match[1] ?? '')
      .filter((file) => !file.startsWith('fonts/'));
    expect(wanted.length).toBeGreaterThan(20);
    for (const file of wanted) {
      expect(targets).toContain(file);
    }
  });

  it('names a missing still and what to do', () => {
    const still = path.join('website', 'stills', 'tables.png');
    expect(() => planSite(read, (file) => file !== still)).toThrow(
      `Missing: ${still}. Run: npm run website:stills`,
    );
  });

  it('has every recorded demo', () => {
    const waiting = demos.pending.map((entry) => entry.id);
    const recorded = demos.demos.map((demo) => demo.id).filter((id) => !waiting.includes(id));
    const shown = pageTools(tools, demos).tools.map((tool) => tool.id);
    expect(shown.sort()).toEqual(recorded.sort());
  });
});
