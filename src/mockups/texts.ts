// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: the texts that an agent gets about its design mockups. Every text says when the agent must
// stop: the agent must never loop (CLAUDE.md "No endless loops").
import { MAX_CALLS } from './callLimit';
import type { MockupSet } from './sets';

const STOP_TEXT =
  'Do not call this tool again to wait. The feedback comes into your terminal. Stop now and wait for the user.';

function quoted(title: string): string {
  return `"${title.replace(/"/g, "'")}"`;
}

/** The answer of vscode_show_design_mockups. */
export function shownText(
  designs: readonly { title: string; path: string; external: readonly string[] }[],
): string {
  const lines = [
    `Opened ${designs.length} ${designs.length === 1 ? 'design' : 'designs'} in VS Code:`,
    ...designs.map((design) => `- ${quoted(design.title)} (${design.path})`),
  ];
  for (const design of designs) {
    if (design.external.length > 0) {
      lines.push(
        `Warning: ${design.path} loads files from the network. They are blocked: ${design.external.join(', ')}. Put them into the file the next time you change it.`,
      );
    }
  }
  return [...lines, STOP_TEXT].join('\n');
}

/** The feedback of the user about all designs of a set. */
export function feedbackText(set: MockupSet): string {
  return [
    'AI ToolBelt: the user reviewed your design mockups.',
    ...set.designs.map((design, index) => {
      const comment = design.comment.trim();
      return `${index + 1}. ${quoted(design.title)} (${design.path}): ${design.chosen ? 'chosen' : 'not chosen'}. ${comment === '' ? 'No comment.' : `Comment: ${comment}`}`;
    }),
    'If the comments ask for changes, change the files and call vscode_show_design_mockups once.',
    'If not, continue with the chosen designs. Do not call the tool only to wait.',
  ].join('\n');
}

/** The refusal after too many calls in a row. */
export function limitText(): string {
  return [
    `You showed mockups ${MAX_CALLS} times in a row without feedback from the user, so this call was refused.`,
    'Do not call this tool again. Stop now and ask the user to send feedback in the design tab,',
    'or to click "Allow More Mockups" in the VS Code notification.',
  ].join(' ');
}

/** Asks the agent to import a static HTML file into Figma. */
export function figmaAgentText(path: string): string {
  return [
    `AI ToolBelt: the user wants to have the design in ${path} in Figma.`,
    'Use the tool html_to_figma of the Figma MCP server once with the HTML of this file.',
    'First ask the user which Figma file to use, if you do not know it.',
    'If you do not have the tool html_to_figma, do not try another way: tell the user in one sentence and stop.',
  ].join(' ');
}

/**
 * A text for a notification. VS Code makes "[label](command:...)" clickable there, and an error text
 * can have a file name of the agent.
 */
export function noticeText(text: string): string {
  return text.replace(/\]\(/g, '] (');
}
