// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * The AI coding agents that a coding environment can contain.
 *
 * To add a new agent, add one entry to `AGENTS`. Everything else
 * (quick pick, Dockerfile, agent detection, open terminal) reads from this list.
 *
 * All agent data (logins, settings, plugins, MCP servers, sessions) is in /home/node,
 * which is one Docker volume. So agents need no volumes of their own.
 */

export type AgentId = 'claude' | 'opencode' | 'pi';

export interface AgentDefinition {
  id: AgentId;
  /** Name in the UI. */
  label: string;
  /** Short text in the UI. */
  description: string;
  /** Command that starts the agent inside the container. */
  command: string;
  /** Home page of the agent. */
  url: string;
  /** Dockerfile lines that install the agent. They run as user `node`. */
  dockerfile: string;
  /** Command and arguments that update the agent in the container. */
  updateArgs: readonly string[];
  /** Runs when `updateArgs` fails. */
  updateFallbackArgs?: readonly string[];
}

export const AGENTS: readonly AgentDefinition[] = [
  {
    id: 'claude',
    label: 'Claude Code',
    description: 'Anthropic',
    command: 'claude',
    url: 'https://code.claude.com/',
    dockerfile: `# Claude Code (https://code.claude.com/)
# CLAUDE_CODE_VERSION: "latest", "stable" or a fixed version like "2.1.0"
ARG CLAUDE_CODE_VERSION=latest
# Keeps all Claude Code data, also .claude.json (MCP servers), in one folder
ENV CLAUDE_CONFIG_DIR=/home/node/.claude
RUN if [ "\${CLAUDE_CODE_VERSION}" = "latest" ]; then \\
      wget -qO- https://claude.ai/install.sh | bash; \\
    else \\
      wget -qO- https://claude.ai/install.sh | bash -s "\${CLAUDE_CODE_VERSION}"; \\
    fi`,
    updateArgs: ['claude', 'update'],
  },
  {
    id: 'opencode',
    label: 'opencode',
    description: 'SST / Anomaly',
    command: 'opencode',
    url: 'https://opencode.ai/',
    dockerfile: `# opencode (https://opencode.ai/)
ENV PATH=$PATH:/home/node/.opencode/bin
RUN wget -qO- https://opencode.ai/v2/install | bash`,
    updateArgs: ['opencode', 'upgrade'],
  },
  {
    id: 'pi',
    label: 'pi',
    description: 'Earendil',
    command: 'pi',
    url: 'https://pi.dev/',
    dockerfile: `# pi (https://pi.dev/)
# PI_VERSION: "latest" or a fixed version like "1.10.0"
ARG PI_VERSION=latest
RUN npm install -g --ignore-scripts "@earendil-works/pi-coding-agent@\${PI_VERSION}"`,
    updateArgs: ['pi', 'update'],
    // pi is installed with npm; if its own update does not work, npm can do it.
    updateFallbackArgs: [
      'npm',
      'install',
      '-g',
      '--ignore-scripts',
      '@earendil-works/pi-coding-agent@latest',
    ],
  },
];

export const DEFAULT_AGENT_IDS: readonly AgentId[] = ['claude'];

export function isAgentId(value: unknown): value is AgentId {
  return typeof value === 'string' && AGENTS.some((agent) => agent.id === value);
}

/** Finds the agent that is started with the given command, for example "claude". */
export function findAgentByCommand(command: string): AgentDefinition | undefined {
  return AGENTS.find((agent) => agent.command === command);
}

/** Returns the agents for the given IDs, in the order of `AGENTS`. Unknown IDs are ignored. */
export function getAgents(ids: readonly string[]): AgentDefinition[] {
  return AGENTS.filter((agent) => ids.includes(agent.id));
}

/** Finds the agent by the client name that it sends to MCP servers. */
export function agentOfClient(name: string | undefined): AgentId | undefined {
  // Claude Code uses "claude-code"; its other forms start in the same way.
  return name?.startsWith('claude') === true ? 'claude' : AGENTS.find((a) => a.id === name)?.id;
}

/** Name of an agent in the UI. */
export function agentLabel(id: AgentId): string {
  return AGENTS.find((agent) => agent.id === id)?.label ?? id;
}

/** A name to store: only a fixed name of an agent that we know, never the text of the client. */
export function agentNameOfClient(client: string | undefined): string {
  const agent = agentOfClient(client);
  return agent === undefined ? 'Agent' : agentLabel(agent);
}
