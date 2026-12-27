// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** The hosts that a workflow may call, and if it needs a server. Pure: no vscode import. */

import { buildRequest, hostOf } from '../api/build';
import { parseHttpText } from '../api/httpText';
import { API_PLACEHOLDER_TYPES, parseTemplate } from '../prompts/template';
import type { ScriptLanguage, ScriptStep, Workflow } from './types';

/** "request('GET', " or "request(method='GET', address=", and the start of a text. */
const CALL_WITH_PATH = /\brequest\s*\([^,]{0,200},\s*(?:address\s*=\s*)?[a-z]{0,2}["'`]\//i;

/**
 * The texts and the comments of a script. The texts are found too, because "//" in an address is no
 * comment. An end that is missing counts as found: else a long script would be read again and again.
 */
const TEXTS = String.raw`"[^"\\\n]*(?:\\[^][^"\\\n]*)*"?|'[^'\\\n]*(?:\\[^][^'\\\n]*)*'?`;
const TEXT_OR_COMMENT: Record<ScriptLanguage, RegExp> = {
  typescript: new RegExp(
    TEXTS +
      String.raw`|\x60[^\x60\\]*(?:\\[^][^\x60\\]*)*\x60?|(\/\*[^]*?(?:\*\/|$)|(?<!\S)\/\/.*)`,
    'g',
  ),
  python: new RegExp(String.raw`"""[^]*?(?:"""|$)|'''[^]*?(?:'''|$)|${TEXTS}|((?<!\S)#.*)`, 'g'),
};

function isRelative(request: string): boolean {
  return parseHttpText(request).request.address.startsWith('/');
}

/** A script without comments. */
export function codeOf({ script, language }: ScriptStep): string {
  return script.replace(TEXT_OR_COMMENT[language], (found, comment?: string) =>
    comment === undefined ? found : ' ',
  );
}

const scriptsOf = ({ steps }: Workflow): string[] =>
  steps.flatMap((step) => (step.type === 'script' ? [codeOf(step)] : []));

/** There is an address that starts with "/", also as a text in a script. */
export function needsServer(workflow: Workflow): boolean {
  return (
    workflow.steps.some((step) => step.type === 'request' && isRelative(step.request)) ||
    scriptsOf(workflow).some((script) => CALL_WITH_PATH.test(script))
  );
}

/** The workflow can call the server. Every script with a request counts: it can make any address. */
export function canUseServer(workflow: Workflow): boolean {
  return needsServer(workflow) || scriptsOf(workflow).some((script) => /\brequest\b/.test(script));
}

/** The server that is written in the workflow file, when the workflow can use it: the approval has it. */
export function coveredServer(workflow: Workflow, server: unknown): string | undefined {
  return typeof server === 'string' && canUseServer(workflow) ? server : undefined;
}

/**
 * The host of an address. 'open': it depends on a placeholder. undefined: there is none. The address
 * is built with two different values, so this has the same rules as the request that is sent.
 */
function targetOf(
  address: string,
  server: string | undefined,
): { host: string } | 'open' | undefined {
  const used = address.startsWith('/') ? (server ?? '') + address : address;
  const { placeholders } = parseTemplate(used, API_PLACEHOLDER_TYPES);
  const [host, other] = ['1', '2'].map((value) => {
    const values = Object.fromEntries(placeholders.map(({ name }) => [name, value]));
    const built = buildRequest('GET ' + address, values, server);
    return built.ok ? hostOf(built.request.url) : undefined;
  });
  if (host !== undefined && host === other) {
    return { host };
  }
  return placeholders.length > 0 ? 'open' : undefined;
}

/** "open" has the request steps whose host is a placeholder: only the run knows it. */
export function hostsOfWorkflow(
  workflow: Workflow,
  server: string | undefined,
): { hosts: string[]; open: string[] } {
  const hosts = new Set<string>();
  const open: string[] = [];
  for (const step of workflow.steps) {
    if (step.type !== 'request') {
      continue;
    }
    const target = targetOf(parseHttpText(step.request).request.address, server);
    if (target === 'open') {
      open.push(step.id);
    } else if (target) {
      hosts.add(target.host);
    }
  }
  if (workflow.hosts) {
    return { hosts: [...new Set(workflow.hosts.map(hostOf))], open };
  }
  const target = canUseServer(workflow) ? targetOf('/', server) : undefined;
  if (target && target !== 'open') {
    hosts.add(target.host);
  }
  return { hosts: [...hosts], open };
}
