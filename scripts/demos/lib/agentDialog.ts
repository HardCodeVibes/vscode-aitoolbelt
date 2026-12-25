// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** The dialog of the replayed agent: what it waits for, what it says and which real tools it calls. */

export type AgentStep =
  /** Waits until the user sends a text that has these words. An empty text: any input. */
  | { waitFor: string }
  | { say: string }
  /** A call of a real MCP tool. The text "$id" becomes the last id that a tool returned. */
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

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/;

export function fillIn(args: Record<string, unknown>, id: string): Record<string, unknown> {
  return JSON.parse(JSON.stringify(args).replaceAll('"$id"', JSON.stringify(id))) as Record<
    string,
    unknown
  >;
}

/** Plays all steps. Throws when something is not as the scene expects it. */
export async function runDialog(steps: readonly AgentStep[], io: AgentIo): Promise<void> {
  let id = '';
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
      await io.showCall(step.call, step.arguments);
      const result = await io.callTool(step.call, fillIn(step.arguments, id));
      if (result.isError) {
        throw new Error(`${step.call} failed: ${result.text}`);
      }
      id = UUID.exec(result.text)?.[0] ?? id;
    }
  }
}
