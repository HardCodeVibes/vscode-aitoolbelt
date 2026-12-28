// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** The dialog of the replayed agent: what it waits for, what it says and which real tools it calls. */

export type AgentStep =
  /** Waits until the user sends a text that has these words. An empty text: any input. */
  | { waitFor: string }
  | { say: string }
  /**
   * A call of a real MCP tool. The text "$id" becomes the last id that a tool returned, and "$tab" the last
   * path of an open tab.
   */
  | { call: string; arguments: Record<string, unknown> }
  | { pause: number };

export interface AgentIo {
  /** The next text that the user sends with Enter. */
  input: () => Promise<string>;
  say: (text: string) => Promise<void>;
  pause: (ms: number) => Promise<void>;
  showCall: (name: string, args: Record<string, unknown>) => Promise<void>;
  callTool: (
    name: string,
    args: Record<string, unknown>,
  ) => Promise<{ text: string; isError: boolean }>;
}

const TAB_PATH = /\/vscode-tabs\/[0-9a-f]{8}\/\S+/;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/;

function replaceText(
  args: Record<string, unknown>,
  text: string,
  value: string,
): Record<string, unknown> {
  // A function: "$" has a meaning in a replacement text.
  const filled = JSON.stringify(args).replaceAll(JSON.stringify(text), () => JSON.stringify(value));
  return JSON.parse(filled) as Record<string, unknown>;
}

export const fillIn = (args: Record<string, unknown>, id: string): Record<string, unknown> =>
  replaceText(args, '$id', id);

/** Plays all steps. Throws when something is not as the scene expects it. */
export async function runDialog(steps: readonly AgentStep[], io: AgentIo): Promise<void> {
  let id = '';
  let tab = '';
  for (const step of steps) {
    if ('waitFor' in step) {
      const input = await io.input();
      if (!input.includes(step.waitFor)) {
        throw new Error(`The agent expected "${step.waitFor}", but got: ${input}`);
      }
    } else if ('say' in step) {
      await io.say(step.say);
    } else if ('pause' in step) {
      await io.pause(step.pause);
    } else {
      // The path is shown, the id is not.
      const args = replaceText(step.arguments, '$tab', tab);
      await io.showCall(step.call, args);
      const result = await io.callTool(step.call, fillIn(args, id));
      if (result.isError) {
        throw new Error(`${step.call} failed: ${result.text}`);
      }
      id = UUID.exec(result.text)?.[0] ?? id;
      tab = TAB_PATH.exec(result.text)?.[0] ?? tab;
    }
  }
}
