// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * Content of all files of a new coding environment. Pure functions only.
 */

import type { AgentDefinition } from './agents';
import type { ResourceSettings, SystemInfo } from './resources';
import { formatGiB } from './resources';

export interface TemplateOptions {
  /** Docker Compose project name, see `toProjectName`. */
  projectName: string;
  agents: readonly AgentDefinition[];
  resources: ResourceSettings;
  system: SystemInfo;
}

export interface EnvironmentFile {
  /** Path relative to the environment folder, always with "/". */
  path: string;
  content: string;
}

export const AGENTS_MD = `The project instructions for this repository live in CLAUDE.md in the same directory.

Before starting any task, read CLAUDE.md in full and follow every instruction in it as if it were written directly in this file. It is the single source of truth for conventions, commands and rules in this project.

@CLAUDE.md
`;

export const WORKSPACE_GITIGNORE = `/.aitools/**/settings.user.json
/.env
`;

export const EMPTY_JSON = '{}\n';

/** Version of the file layout. 2 = one Docker volume for /home/node. */
export const LAYOUT_VERSION = 2;

/** Name of the Docker volume for /home/node. */
export const HOME_VOLUME = 'home';

/**
 * Makes a Docker Compose project name from a folder name and a short ID.
 * Compose allows lowercase letters, digits, "-" and "_", and the name must start
 * with a letter or digit. The ID keeps the name unique, and the name is written into
 * docker-compose.yaml, so the volumes stay the same when the folder is renamed.
 */
export function toProjectName(folderName: string, id: string): string {
  const base = folderName
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^[^a-z0-9]+/, '')
    .replace(/-+$/, '')
    .slice(0, 40);
  return `${base || 'aitoolbelt'}-${id}`;
}

/**
 * Reads the top-level project name (`name: ...`) from the text of a docker-compose.yaml.
 * Returns undefined if there is none (layout 1).
 */
export function readProjectName(composeYaml: string): string | undefined {
  const match = /^name:[ \t]*["']?([a-z0-9][a-z0-9_-]*)["']?[ \t]*(?:#.*)?$/m.exec(composeYaml);
  return match?.[1];
}

/**
 * Reads the layout version from the text of a docker-compose.yaml.
 * It is in a top-level "x-..." block, normally "x-aitoolbelt". Files without it have layout 1.
 */
export function readLayoutVersion(composeYaml: string): number {
  const match = /^x-[a-z]+:[ \t]*\r?\n(?:[ \t]+.*\r?\n)*?[ \t]+layout:[ \t]*(\d+)/m.exec(
    composeYaml,
  );
  return match?.[1] ? Number(match[1]) : 1;
}

export function renderDockerfile(options: TemplateOptions): string {
  const agentBlocks = options.agents.map((agent) => agent.dockerfile).join('\n\n');
  const agentNames = options.agents.map((agent) => agent.id).join(', ') || 'none';

  return `# Created by AI ToolBelt for Visual Studio Code
# Agents: ${agentNames}
FROM node:24

ARG TZ
ENV TZ="$TZ"

# Install basic development tools
RUN apt-get update && apt-get install -y --no-install-recommends \\
  less \\
  git \\
  procps \\
  fzf \\
  zsh \\
  man-db \\
  unzip \\
  gnupg2 \\
  gh \\
  iproute2 \\
  dnsutils \\
  jq \\
  nano \\
  vim \\
  && apt-get clean && rm -rf /var/lib/apt/lists/*

# Set \`DEVCONTAINER\` environment variable to help with orientation
ENV DEVCONTAINER=true

# Create the workspace folder and set permissions
RUN mkdir -p /workspace && \\
  chown -R node:node /workspace /home/node

WORKDIR /workspace

ARG GIT_DELTA_VERSION=0.18.2
RUN ARCH=$(dpkg --print-architecture) && \\
  wget "https://github.com/dandavison/delta/releases/download/\${GIT_DELTA_VERSION}/git-delta_\${GIT_DELTA_VERSION}_\${ARCH}.deb" && \\
  dpkg -i "git-delta_\${GIT_DELTA_VERSION}_\${ARCH}.deb" && \\
  rm "git-delta_\${GIT_DELTA_VERSION}_\${ARCH}.deb"

# Set up non-root user
USER node

# /home/node is a Docker volume (see docker-compose.yaml). Everything below it stays when
# the container is recreated: logins, settings, plugins, MCP servers, sessions, shell history,
# and tools that you install with "npm install -g", pip, uv, cargo or go.
# Note: when the volume already exists, a new image does not change it. The agents update
# themselves inside the container.
ENV NPM_CONFIG_PREFIX=/home/node/.npm-global
ENV PATH=$PATH:/home/node/.npm-global/bin:/home/node/.local/bin
RUN mkdir -p /home/node/.npm-global /home/node/.local/bin /home/node/.local/share

# Set the default shell to zsh rather than sh
ENV SHELL=/bin/zsh

# Set the default editor and visual
ENV EDITOR=nano
ENV VISUAL=nano

# Default powerline10k theme
ARG ZSH_IN_DOCKER_VERSION=1.2.0
RUN sh -c "$(wget -O- https://github.com/deluan/zsh-in-docker/releases/download/v\${ZSH_IN_DOCKER_VERSION}/zsh-in-docker.sh)" -- \\
  -p git \\
  -p fzf \\
  -a "source /usr/share/doc/fzf/examples/key-bindings.zsh" \\
  -a "source /usr/share/doc/fzf/examples/completion.zsh" \\
  -a "export HISTFILE=/home/node/.zsh_history" \\
  -x

${agentBlocks}
`;
}

export function renderDockerCompose(options: TemplateOptions): string {
  const { resources: r, system } = options;
  const platform = r.platform
    ? `    platform: ${r.platform}`
    : `    # platform: linux/amd64   # could not detect the CPU architecture`;
  const source = system.source === 'docker' ? 'Docker' : 'this computer (Docker was not found)';

  return `# Created by AI ToolBelt for Visual Studio Code

# Fixed project name: the Docker volumes keep their names when you rename this folder.
name: ${options.projectName}

# Used by AI ToolBelt. Do not remove.
x-aitoolbelt:
  layout: ${LAYOUT_VERSION}

services:
  dev:
    build:
      context: .
      dockerfile: ./Dockerfile
      #args:
      #  UID: \${UID-1000}
      #  GID: \${GID-1000}

    # Native CPU architecture of the Docker host, no emulation
${platform}

    volumes:
      # Only your project folder is visible
      - ./workspace:/workspace
      - ./workspace/.empty:/workspace/.empty:ro
      # The home folder: logins, settings, plugins, MCP servers, sessions, history and
      # installed tools stay when the container is recreated.
      # "docker compose down -v" DELETES this volume.
      - ${HOME_VOLUME}:/home/node

    # Temp files in RAM: much faster than the VM disk for many small files.
    tmpfs:
      - /tmp:rw,exec,nosuid,nodev,size=${r.tmpfsSize}

    working_dir: /workspace

    env_file:
      - ./workspace/.env

    # user: "\${UID-1000}:\${GID-1000}"   # matches host permissions

    # A small init as PID 1: reaps zombies and passes signals on (Ctrl+C, test helpers that
    # start background processes)
    init: true

    cap_drop:
      - ALL                        # drop all kernel capabilities
    security_opt:
      - no-new-privileges:true     # no privilege escalation
      # seccomp: Docker's default profile remains active (recommended)
      # AppArmor/SELinux also apply if active on the host

    # Resources: set by AI ToolBelt from ${source}:
    # ${system.cpus} CPUs, ${formatGiB(system.memoryBytes)} GiB memory. Change them as you need.
    deploy:
      resources:
        limits:
          cpus: '${r.cpusLimit.toFixed(1)}'
          memory: ${r.memoryLimit}
          pids: ${r.pidsLimit}
        reservations:
          cpus: '${r.cpusReservation.toFixed(1)}'
          memory: ${r.memoryReservation}

    ulimits:
      nofile:
        soft: 65536
        hard: 65536

    # Network stays on (the AI agents need internet for login and API)
    # If you want to build completely offline, you can set "network_mode: none" here,
    # but then the agents won't work.
    # network_mode: none

    tty: true

    extra_hosts:
      - "host.docker.internal:host-gateway"

volumes:
  ${HOME_VOLUME}:
`;
}

/** All files of a new coding environment. */
export function renderEnvironmentFiles(options: TemplateOptions): EnvironmentFile[] {
  return [
    { path: 'docker-compose.yaml', content: renderDockerCompose(options) },
    { path: 'Dockerfile', content: renderDockerfile(options) },
    { path: 'workspace/.env', content: '' },
    { path: 'workspace/CLAUDE.md', content: '' },
    { path: 'workspace/.empty', content: '' },
    { path: 'workspace/AGENTS.md', content: AGENTS_MD },
    { path: 'workspace/.gitignore', content: WORKSPACE_GITIGNORE },
    { path: 'workspace/.aitools/settings.json', content: EMPTY_JSON },
    { path: 'workspace/.aitools/settings.user.json', content: EMPTY_JSON },
  ];
}
