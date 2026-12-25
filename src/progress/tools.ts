// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * Definitions of the MCP tools for the progress of a task list. Pure.
 * It must not import bridge/tools.ts, which imports this file.
 */

import type { BridgeToolDefinition, ToolProperty } from '../bridge/protocol';
import { CHECK_RESULTS, FILE_CHANGES, LIMITS, PROGRESS_RESULTS, TASK_STATUSES } from './types';

const EXAMPLE_ID = '5f0c2a9e-3b1d-4c7e-9a42-1f6d8e0b7c31';

const WHEN_TO_USE = [
  'Use it for work with 3 or more steps, for example the tasks of a spec or a plan.',
  'Report only when the status of a task changes, not for every small step.',
  'Set a task to "waiting" before you ask the user something, and write the question into its "note".',
  'VS Code cannot see your question by itself. Set the task to "running" again after the answer.',
].join('\n');

const STATUS_TEXT =
  'queued: not started. running: you work on it now. waiting: you need the user. done: finished. failed: did not work. skipped: not needed any more.';

const URL_TEXT =
  'a web page about it, for example an issue. Absolute address with http or https, at most 2,000 characters, without user name or password. The user can open it with a click.';

const PROGRESS_ID: ToolProperty = {
  type: 'string',
  description: `The id from the answer of vscode_open_progress, for example "${EXAMPLE_ID}".`,
};

const text = (description: string, maxLength: number, minLength = 1): ToolProperty => ({
  type: 'string',
  minLength,
  maxLength,
  description,
});

const list = (description: string, maxItems: number, items: ToolProperty): ToolProperty => ({
  type: 'array',
  maxItems,
  description,
  items,
});

const object = (
  description: string,
  properties: Record<string, ToolProperty>,
  required: string[],
): ToolProperty => ({
  type: 'object',
  description,
  properties,
  required,
  additionalProperties: false,
});

const TASK_ID = text(
  'Your own short id of the task, for example "T012". Each id is there only once in a progress. 1 to 50 characters.',
  LIMITS.taskId,
);

export const OPEN_PROGRESS_TOOL: BridgeToolDefinition = {
  name: 'vscode_open_progress',
  title: 'Show the progress of your tasks in VS Code',
  description: [
    'Shows your task list to the user in the view "AI Progress" of VS Code, and returns the id of this progress.',
    WHEN_TO_USE,
    'Call it once at the start of the work, with all tasks that you know. You can add tasks later.',
    'Then call vscode_update_progress for changes, and vscode_close_progress at the end.',
    'At most 10 progresses can be open per coding environment.',
    'The tool answers at once. Keep the id and continue with your work.',
    '',
    'Example: {"title": "Checkout redesign", "url": "https://github.com/acme/shop/issues/214", "tasks": [{"id": "T1", "title": "Read the spec", "status": "running"}, {"id": "T2", "title": "Add the address step"}]}',
    `-> "Progress opened. Id: ${EXAMPLE_ID}. ... Continue with your work."`,
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      title: text(
        'Title of the whole work, for example "Checkout redesign". One line, 1 to 100 characters.',
        LIMITS.title,
      ),
      url: { type: 'string', description: `Optional. Address of ${URL_TEXT} Default: no link.` },
      tasks: {
        ...list(
          'All tasks in the order of the work, 1 to 100.',
          LIMITS.tasks,
          object(
            'One task with its own id, a title and a status.',
            {
              id: TASK_ID,
              title: text('What the task does. One line, 1 to 200 characters.', LIMITS.taskTitle),
              status: {
                type: 'string',
                enum: TASK_STATUSES,
                description: `Optional. ${STATUS_TEXT} Default: queued.`,
              },
              note: text(
                'Optional. A short note, for example the question to the user or the reason of a failure. One line, at most 300 characters. Default: no note.',
                LIMITS.note,
                0,
              ),
              url: {
                type: 'string',
                description: `Optional. Address of ${URL_TEXT} Default: no link.`,
              },
            },
            ['id', 'title'],
          ),
        ),
        minItems: 1,
      },
    },
    required: ['title', 'tasks'],
    additionalProperties: false,
  },
};

export const UPDATE_PROGRESS_TOOL: BridgeToolDefinition = {
  name: 'vscode_update_progress',
  title: 'Update the progress of your tasks in VS Code',
  description: [
    'Changes a progress that you opened with vscode_open_progress.',
    WHEN_TO_USE,
    'Send only new or changed tasks. A known task id changes only the fields that you send.',
    'A new task id adds a task at the end and needs a title. One wrong task refuses the whole call.',
    'Finish one task and start the next one in the same call. At most 500 updates per progress.',
    'The tool answers at once with the number of finished tasks.',
    '',
    `Example: {"id": "${EXAMPLE_ID}", "tasks": [{"id": "T1", "status": "done"}, {"id": "T2", "status": "running"}]}`,
    '-> "Updated: 1 of 2 tasks finished. Continue with your work."',
    `Example: {"id": "${EXAMPLE_ID}", "tasks": [{"id": "T2", "status": "waiting", "note": "Which library do you want?"}]}`,
    '-> "Updated: 1 of 2 tasks finished. Continue with your work."',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      id: PROGRESS_ID,
      title: text(
        'Optional. New title of the whole work. One line, 1 to 100 characters. Default: no change.',
        LIMITS.title,
      ),
      url: {
        type: 'string',
        description: `Optional. New address of ${URL_TEXT} An empty text removes it. Default: no change.`,
      },
      tasks: list(
        'Optional. Only new or changed tasks, at most 100. The same id must not be there twice. Default: no change.',
        LIMITS.tasks,
        object(
          'A change of one task, or a new task.',
          {
            id: TASK_ID,
            title: text(
              'New title. Required for a new task id. One line, 1 to 200 characters. Default: no change.',
              LIMITS.taskTitle,
            ),
            status: {
              type: 'string',
              enum: TASK_STATUSES,
              description: `Optional. ${STATUS_TEXT} Default: no change, "queued" for a new task.`,
            },
            note: text(
              'Optional. New note, one line, at most 300 characters. An empty text removes it. Default: no change.',
              LIMITS.note,
              0,
            ),
            url: {
              type: 'string',
              description: `Optional. New address of ${URL_TEXT} An empty text removes it. Default: no change.`,
            },
          },
          ['id'],
        ),
      ),
      removeTaskIds: list(
        'Optional. Ids of tasks to remove, for example tasks that you added by mistake. Use the status "skipped" for tasks that are not needed any more. Default: none.',
        LIMITS.tasks,
        TASK_ID,
      ),
    },
    required: ['id'],
    additionalProperties: false,
  },
};

export const CLOSE_PROGRESS_TOOL: BridgeToolDefinition = {
  name: 'vscode_close_progress',
  title: 'Close the progress of your tasks in VS Code',
  description: [
    'Closes a progress that you opened with vscode_open_progress. Call it once, at the end of the work.',
    'Tasks that are queued, running or waiting become skipped. Failed tasks stay failed.',
    'With "handover", VS Code writes a file below /workspace/.aitools/handovers and shows it to the user:',
    'what was done, what the user must do, and what comes next. Send it when files changed or the user must know something.',
    'Write short, plain sentences. A wrong handover is refused, and the progress stays open, so you can correct it.',
    'The whole request can have at most 64 KB. A closed progress cannot be changed.',
    'Returns the path of the handover file, if there is one.',
    '',
    `Example: {"id": "${EXAMPLE_ID}", "result": "done", "handover": {"summary": "The checkout has two steps now.", "openPoints": ["Set STRIPE_KEY on the server."], "files": [{"path": "/workspace/src/checkout.ts", "change": "changed"}], "checks": [{"name": "npm test", "result": "done", "note": "142 tests"}]}}`,
    '-> "Progress closed. Handover: /workspace/.aitools/handovers/2026-12-25-1758-checkout-redesign.ai-handover"',
    `Example: {"id": "${EXAMPLE_ID}", "result": "cancelled"}`,
    '-> "Progress closed. Tasks that are skipped now: Write the tests."',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      id: PROGRESS_ID,
      result: {
        type: 'string',
        enum: PROGRESS_RESULTS,
        description:
          'Result of the whole work. done: it is finished. failed: it did not work. cancelled: the work was stopped.',
      },
      handover: object(
        'Optional. The report for the user. Default: no report, no file.',
        {
          summary: text(
            'What was done and what is different now. Markdown with several lines is fine, without raw HTML and images. 1 to 5,000 characters.',
            LIMITS.summary,
          ),
          openPoints: list(
            'Optional. What the user must do or decide, at most 50. Default: none.',
            LIMITS.points,
            text('One open point. One line, 1 to 500 characters.', LIMITS.handoverText),
          ),
          nextSteps: list(
            'Optional. Ideas for the next work, at most 50. Default: none.',
            LIMITS.points,
            text('One next step. One line, 1 to 500 characters.', LIMITS.handoverText),
          ),
          decisions: list(
            'Optional. Decisions that you made, at most 50. Default: none.',
            LIMITS.decisions,
            object(
              'One decision and its reason.',
              {
                text: text('The decision. One line, 1 to 500 characters.', LIMITS.handoverText),
                why: text(
                  'Optional. The reason. One line, at most 500 characters. Default: no reason.',
                  LIMITS.handoverText,
                  0,
                ),
              },
              ['text'],
            ),
          ),
          files: list(
            'Optional. The important files that changed, at most 200. Default: none.',
            LIMITS.files,
            object(
              'One file and what happened to it.',
              {
                path: {
                  type: 'string',
                  description:
                    'Absolute path of the file in this container, below /workspace, for example "/workspace/src/app.ts".',
                },
                change: {
                  type: 'string',
                  enum: FILE_CHANGES,
                  description: 'What happened to the file: added, changed or removed.',
                },
                note: text(
                  'Optional. What changed in it. One line, at most 500 characters. Default: no note.',
                  LIMITS.handoverText,
                  0,
                ),
              },
              ['path', 'change'],
            ),
          ),
          checks: list(
            'Optional. Tests and other checks that you ran, at most 50. Default: none.',
            LIMITS.checks,
            object(
              'One check and its result.',
              {
                name: text(
                  'Name or command, for example "npm test". One line, 1 to 500 characters.',
                  LIMITS.handoverText,
                ),
                result: {
                  type: 'string',
                  enum: CHECK_RESULTS,
                  description: 'done: it passed. failed: it did not pass. skipped: it did not run.',
                },
                note: text(
                  'Optional. For example the number of tests, or why it was skipped. One line, at most 500 characters. Default: no note.',
                  LIMITS.handoverText,
                  0,
                ),
              },
              ['name', 'result'],
            ),
          ),
        },
        ['summary'],
      ),
    },
    required: ['id', 'result'],
    additionalProperties: false,
  },
};

export const GET_PROGRESS_TOOL: BridgeToolDefinition = {
  name: 'vscode_get_progress',
  title: 'Get the open progresses of this coding environment',
  description: [
    'Returns all open progresses of this coding environment as JSON: id, title, agent and tasks.',
    'Use it only when you lost the id of your progress, for example after a restart or when your context was shortened.',
    'Change only a progress that you opened, or that belongs to the work you continue. Others can belong to another agent.',
    'Do not call this tool in a loop. At most 3 calls in a row are answered. The tool has no parameters.',
    '',
    'Example: {}',
    `-> [{"id": "${EXAMPLE_ID}", "title": "Checkout redesign", "agent": "Claude Code", "tasks": [{"id": "T1", "title": "Read the spec", "status": "done"}]}]`,
  ].join('\n'),
  inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
};
