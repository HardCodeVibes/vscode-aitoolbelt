// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * Pure logic of the changelog view: reads CHANGELOG.md and decides what to show.
 * No `vscode` and no Node.js imports (also used by the WebView types).
 */

export interface ChangelogSection {
  version: string;
  /** Date of the release, "YYYY-MM-DD". */
  date: string;
  /** Markdown below the version heading. */
  body: string;
}

const HEADING = /^## \[(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\] - (\d{4}-\d{2}-\d{2})\s*$/;

/** Reads the "## [x.y.z] - YYYY-MM-DD" sections, in the order of the file (newest first). */
export function parseChangelog(text: string): ChangelogSection[] {
  const sections: ChangelogSection[] = [];
  let current: { version: string; date: string; lines: string[] } | undefined;
  const flush = (): void => {
    if (current) {
      sections.push({
        version: current.version,
        date: current.date,
        body: current.lines.join('\n').trim(),
      });
    }
  };
  for (const line of text.split(/\r?\n/)) {
    const match = HEADING.exec(line);
    if (match?.[1] && match[2]) {
      flush();
      current = { version: match[1], date: match[2], lines: [] };
    } else {
      current?.lines.push(line);
    }
  }
  flush();
  return sections;
}

const VERSION = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

/**
 * Compares two versions (semantic versioning, simple pre-release rule: "1.0.0-x" < "1.0.0").
 * Returns < 0, 0 or > 0, or undefined if a version cannot be read.
 */
export function compareVersions(a: string, b: string): number | undefined {
  const pa = VERSION.exec(a.trim());
  const pb = VERSION.exec(b.trim());
  if (!pa || !pb) {
    return undefined;
  }
  for (let i = 1; i <= 3; i++) {
    const diff = Number(pa[i]) - Number(pb[i]);
    if (diff !== 0) {
      return diff;
    }
  }
  const preA = pa[4];
  const preB = pb[4];
  if (preA === preB) {
    return 0;
  }
  if (preA === undefined) {
    return 1;
  }
  if (preB === undefined) {
    return -1;
  }
  return preA.localeCompare(preB, 'en', { numeric: true });
}

/** The sections with `since < version <= until`. Without `since`: all up to `until`. */
export function selectSections(
  sections: readonly ChangelogSection[],
  since: string | undefined,
  until: string,
): ChangelogSection[] {
  return sections.filter((section) => {
    const upper = compareVersions(section.version, until);
    if (upper === undefined || upper > 0) {
      return false;
    }
    if (since === undefined) {
      return true;
    }
    const lower = compareVersions(section.version, since);
    return lower !== undefined && lower > 0;
  });
}

/**
 * Decides on start if the changelog opens: only after a real update (the last version is known
 * and older) and only if the setting is on.
 */
export function decideChangelogOnStart(
  last: string | undefined,
  current: string,
  enabled: boolean,
): { show: boolean; since?: string } {
  if (!enabled || last === undefined) {
    return { show: false };
  }
  const order = compareVersions(current, last);
  return order !== undefined && order > 0 ? { show: true, since: last } : { show: false };
}
