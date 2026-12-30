// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** Mermaid text becomes a picture. Mermaid itself is large and loads only for the first diagram. */

import { t } from './strings';

/** A longer text could block the page for a long time. */
export const MAX_DIAGRAM = 50_000;

export type Drawn = { svg: string; width: number } | { problem: string };

/** Rejects only when Mermaid did not load. */
export async function drawDiagram(text: string, isDark: boolean): Promise<Drawn> {
  if (text.length > MAX_DIAGRAM) {
    return { problem: t('This diagram is too large to show.') };
  }
  const { default: mermaid } = await import('mermaid');
  try {
    const { svg } = await mermaid.render('diagram', text, {
      config: { theme: isDark ? 'dark' : 'default', securityLevel: 'strict' },
    });
    const width = Number(/ viewBox="\S+ \S+ (\S+) /.exec(svg)?.[1]);
    return { svg, width: width > 0 ? width : 300 };
  } catch (error) {
    // The other lines repeat the text of the diagram.
    const [reason = ''] = error instanceof Error ? error.message.split('\n') : [];
    return { problem: `${t('This diagram has an error.')} ${reason}`.trim() };
  }
}
