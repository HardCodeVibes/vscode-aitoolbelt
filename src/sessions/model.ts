// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * Data model of coding sessions. Used by the extension, the collector (in the container)
 * and the WebView, so it MUST NOT import `vscode` or Node.js modules.
 */

export type SessionAgent = 'claude' | 'opencode' | 'pi';

export const SESSION_AGENT_LABELS: Record<SessionAgent, string> = {
  claude: 'Claude Code',
  opencode: 'opencode',
  pi: 'pi',
};

/** A session as the agent stores it. */
export interface AgentSession {
  agent: SessionAgent;
  id: string;
  /** The title from the agent (name, generated title or first prompt). */
  title: string;
  /** Working folder of the session in the container. Empty if unknown. */
  cwd: string;
  cwdExists: boolean;
  /** Milliseconds since 1970. */
  createdAt: number;
  /** Last change or use, milliseconds since 1970. */
  updatedAt: number;
  /** What the resume command needs: a session ID, or the session file (pi). */
  resumeArg: string;
}

export interface CollectResult {
  sessions: AgentSession[];
  errors: { agent: SessionAgent; message: string }[];
}

/** What AI ToolBelt stores for one session (in settings.user.json). */
export interface SessionSettings {
  title?: string;
  favorite?: boolean;
}

/** A session as the UI shows it. */
export interface SessionView extends AgentSession {
  /** Unique key: "<agent>:<id>". */
  key: string;
  /** The title to show: the own title, else the agent's title. */
  displayTitle: string;
  hasCustomTitle: boolean;
  favorite: boolean;
}

export function sessionKey(session: Pick<AgentSession, 'agent' | 'id'>): string {
  return `${session.agent}:${session.id}`;
}

/** Joins the sessions with the stored titles and favorites, and sorts them. */
export function buildSessionViews(
  sessions: readonly AgentSession[],
  settings: Readonly<Record<string, SessionSettings>>,
): SessionView[] {
  return sortSessions(
    sessions.map((session) => {
      const key = sessionKey(session);
      const own = settings[key];
      const customTitle = own?.title?.trim();
      return {
        ...session,
        key,
        displayTitle: customTitle || session.title,
        hasCustomTitle: Boolean(customTitle),
        favorite: own?.favorite === true,
      };
    }),
  );
}

/** Order: favorites first, then the newest change first, then by title. */
export function sortSessions<
  T extends Pick<SessionView, 'favorite' | 'updatedAt' | 'displayTitle'>,
>(sessions: readonly T[]): T[] {
  return [...sessions].sort(
    (a, b) =>
      Number(b.favorite) - Number(a.favorite) ||
      b.updatedAt - a.updatedAt ||
      a.displayTitle.localeCompare(b.displayTitle),
  );
}

/** Filters by a search text (title, folder, agent, ID) and an agent ("all" for every agent). */
export function filterSessions(
  sessions: readonly SessionView[],
  search: string,
  agent: SessionAgent | 'all',
): SessionView[] {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  return sessions.filter((session) => {
    if (agent !== 'all' && session.agent !== agent) {
      return false;
    }
    const text = [
      session.displayTitle,
      session.title,
      session.cwd,
      SESSION_AGENT_LABELS[session.agent],
      session.id,
    ]
      .join(' ')
      .toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

/** The folder where the resumed session runs: its own folder, or /workspace if it is gone. */
export const DEFAULT_SESSION_CWD = '/workspace';

/** Command and arguments that resume a session inside the container. */
export function resumeCommand(session: AgentSession): { cwd: string; command: string[] } {
  const cwd = session.cwd && session.cwdExists ? session.cwd : DEFAULT_SESSION_CWD;
  switch (session.agent) {
    case 'claude':
      return { cwd, command: ['claude', '--resume', session.resumeArg] };
    case 'opencode':
      return { cwd, command: ['opencode', '--session', session.resumeArg] };
    case 'pi':
      return { cwd, command: ['pi', '--session', session.resumeArg] };
  }
}
