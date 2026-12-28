// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * Definitions and argument checks of the MCP tools. Pure: no `vscode` import.
 * Rules (CLAUDE.md): names start with "vscode_", full descriptions with examples.
 */

import * as path from 'node:path';

import {
  GET_BOARD_CARDS_TOOL,
  GET_BOARD_TOOL,
  LIST_BOARDS_TOOL,
  UPDATE_BOARD_TOOL,
} from '../boards/tools';
import {
  DEFAULT_ORIENTATION,
  DEVICE_SIZES,
  type MockupDevice,
  type MockupOrientation,
  type MockupSize,
} from '../mockups/devices';
import {
  CLOSE_PROGRESS_TOOL,
  GET_PROGRESS_TOOL,
  OPEN_PROGRESS_TOOL,
  UPDATE_PROGRESS_TOOL,
} from '../progress/tools';
import {
  GET_API_ENDPOINTS_TOOL,
  GET_WORKFLOW_DOCUMENTATION_TOOL,
  GET_WORKFLOW_RUN_TOOL,
  GET_WORKFLOWS_TOOL,
  RUN_WORKFLOW_TOOL,
  SUBMIT_WORKFLOW_TOOL,
} from '../workflows/agent/tools';
import { type Parsed, hasHiddenCharacters, unknownKeys } from './checks';
import type { BridgeToolDefinition } from './protocol';
import { GET_LANGUAGES_TOOL, OPEN_EDITOR_TOOL, SUBMIT_TO_CLIPBOARD_TOOL } from './textTools';

export const OPEN_FILE_TOOL: BridgeToolDefinition = {
  name: 'vscode_open_file',
  title: 'Open a file in VS Code',
  description: [
    'Opens a file of the project in the VS Code window of the user, as a tab in the main editor area.',
    'Use it when the user should look at a file, for example a file that you created or changed.',
    'Markdown files (.md, .markdown) open as the rendered preview. Other files open in the default',
    'editor of VS Code (text editor, image viewer, ...). The keyboard focus does not move.',
    'Only files below /workspace can be opened (the folder of the project in this container).',
    'Returns a short text that says what was opened, or an error with the reason.',
    '',
    'Example: {"path": "/workspace/src/app.ts", "line": 42, "column": 5}',
    '-> "Opened /workspace/src/app.ts at line 42, column 5 in VS Code."',
    'Example: {"path": "/workspace/README.md"}',
    '-> "Opened /workspace/README.md as Markdown preview in VS Code."',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      path: {
        type: 'string',
        description:
          'Absolute path of the file in this container. It must be below /workspace, for example "/workspace/src/app.ts". Relative paths are not allowed.',
      },
      line: {
        type: 'integer',
        minimum: 1,
        description:
          'Optional. Line number to show and to put the cursor on. The first line is 1. Ignored for Markdown previews. Default: the editor keeps its position.',
      },
      column: {
        type: 'integer',
        minimum: 1,
        description:
          'Optional, only together with "line". Column for the cursor in that line. The first column is 1. Default: 1.',
      },
    },
    required: ['path'],
    additionalProperties: false,
  },
};

/** Max length of the `message` of vscode_submit_app, in characters. */
export const MAX_SUBMIT_MESSAGE_LENGTH = 2000;
/** Max length of a review id. */
const MAX_REVIEW_ID_LENGTH = 100;

export const GET_APP_DOCUMENTATION_TOOL: BridgeToolDefinition = {
  name: 'vscode_get_app_documentation',
  title: 'Get the documentation of AI apps',
  description: [
    'Returns the full documentation of AI apps for AI ToolBelt, as Markdown text.',
    'An AI app is a small React app (view.tsx, optional editor.ts) that runs in a panel of VS Code.',
    'Call this tool once before you build or change an AI app, and follow the text exactly.',
    'It describes the files of an app, the modules that apps can import, the rules and limits,',
    'a full working example app, and how to submit the app with vscode_submit_app.',
    'The tool has no parameters. The text is the same for every call: call it only once per task.',
    '',
    'Example: {}',
    '-> "# AI apps for AI ToolBelt ..." (the Markdown text of the documentation)',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {},
    required: [],
    additionalProperties: false,
  },
};

export const SUBMIT_APP_TOOL: BridgeToolDefinition = {
  name: 'vscode_submit_app',
  title: 'Submit an AI app for review',
  description: [
    'Sends a finished AI app to the user in VS Code for review. Read vscode_get_app_documentation first.',
    'Use it when the app folder below /workspace is complete. The folder name is the app name.',
    'VS Code copies the files of the folder at once (without node_modules), so later changes are not',
    'part of this review. Symbolic links, more than 5,000 files or more than 200 MB are refused.',
    'The tool answers at once with the review id and the round number. It does not wait for the user.',
    'The user then reviews the app and requests changes, rejects it, or approves and saves it.',
    'The result comes into your terminal as a new message. Do not call vscode_submit_app or',
    'vscode_get_app_review to wait for it.',
    'Submit only once per round. While the user has not decided, a new submit of the same app is refused.',
    'Only after the user requested changes, a new submit of the same app name is the next round.',
    'If this call times out, do not submit again. The result comes into your terminal.',
    'A review has at most 20 rounds; round 21 is refused, and the user must allow new submissions of this app.',
    'Returns a short text with the review id and the round, or an error with the reason.',
    '',
    'Example: {"path": "/workspace/apps/todo-list", "message": "A todo list with a save button."}',
    '-> "The app \\"todo-list\\" was sent to the user for review. Review id: 5f0c2a9e-3b1d-4c7e-9a42-1f6d8e0b7c31. Round: 1 of at most 20. ... Do not call any tool to wait. The result comes into your terminal."',
    'Example: {"path": "/workspace/apps/todo-list"}',
    '-> "The app \\"todo-list\\" was sent to the user for review. Review id: 5f0c2a9e-3b1d-4c7e-9a42-1f6d8e0b7c31. Round: 2 of at most 20. ..."',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      path: {
        type: 'string',
        description:
          'Absolute path of the app folder in this container. It must be a folder below /workspace that contains view.tsx, for example "/workspace/apps/todo-list". Relative paths are not allowed.',
      },
      message: {
        type: 'string',
        description:
          'Optional. A short note for the user who reviews the app: what the app does, or what changed since the last round. Plain text, at most 2,000 characters. Default: no message.',
      },
    },
    required: ['path'],
    additionalProperties: false,
  },
};

export const GET_APP_REVIEW_TOOL: BridgeToolDefinition = {
  name: 'vscode_get_app_review',
  title: 'Get the review result of an AI app',
  description: [
    'Returns the state of the review of an app that you sent with vscode_submit_app, and the comment of the user.',
    'You normally do not need this tool: the result comes into your terminal as a new message.',
    'Use it only once, when the user tells you that the result did not arrive in your terminal.',
    'States: waiting for the user, changes requested (with the comment), rejected (with the reason),',
    'approved (with the /workspace path of the saved app, or "saved on the host, outside the container").',
    'While the user did not decide, the answer says: "Do not call this tool again. The result comes into your terminal."',
    'Do not call this tool in a loop. At most 3 calls per review and round are answered;',
    'more calls get an error without new data.',
    '',
    'Example: {"reviewId": "5f0c2a9e-3b1d-4c7e-9a42-1f6d8e0b7c31"}',
    '-> "AI ToolBelt: your app \\"todo-list\\" (review 5f0c2a9e-3b1d-4c7e-9a42-1f6d8e0b7c31, round 1) waits for the review of the user. Do not call this tool again. The result comes into your terminal."',
    'Example: {"reviewId": "5f0c2a9e-3b1d-4c7e-9a42-1f6d8e0b7c31"}',
    '-> "AI ToolBelt: your app \\"todo-list\\" (review 5f0c2a9e-3b1d-4c7e-9a42-1f6d8e0b7c31, round 1) was approved by the user and saved as /workspace/.aitools/apps/todo-list. Nothing more to do."',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      reviewId: {
        type: 'string',
        description:
          'The review id from the answer of vscode_submit_app, for example "5f0c2a9e-3b1d-4c7e-9a42-1f6d8e0b7c31". Only reviews of this coding environment are found.',
      },
    },
    required: ['reviewId'],
    additionalProperties: false,
  },
};

/** The only folder of mockup files, as a path in the container. */
export const MOCKUPS_CONTAINER_FOLDER = '/workspace/.aitools/mockups';
const MAX_MOCKUPS = 10;
const MAX_MOCKUP_MESSAGE_LENGTH = 2000;
const MAX_MOCKUP_TITLE_LENGTH = 100;
const MAX_MOCKUP_DESCRIPTION_LENGTH = 1000;
const MIN_MOCKUP_SIDE = 100;
const MAX_MOCKUP_SIDE = 8000;

export const SHOW_DESIGN_MOCKUPS_TOOL: BridgeToolDefinition = {
  name: 'vscode_show_design_mockups',
  title: 'Show design mockups in VS Code',
  description: [
    'Shows one or more HTML design mockups to the user in VS Code. Each design opens in its own tab.',
    'Use it to discuss a design with the user before you write the real code. Mockups can be static or clickable.',
    `First write each mockup as one .html file below ${MOCKUPS_CONTAINER_FOLDER} (create the folder if it is missing).`,
    'Rules for each file: at most 5 MB, UTF-8, and everything inline: CSS in <style>, JavaScript in <script>,',
    'images and fonts as data: addresses. The network is blocked, so CDN files do not load.',
    'Links with # and scripts work. Links to other files or web pages, localStorage, cookies and nested frames (<iframe>) do not work.',
    'Show several screens in one file with # links or a script, or send them as several designs.',
    'The user chooses designs, writes comments and sends the feedback. It comes into your terminal as a new message.',
    'The tool answers at once and does not wait for the user. Do not call this tool again to wait.',
    'After the call, stop and wait for the feedback. To show a changed design, call the tool once with the same path:',
    'it updates the open tab. After 5 calls in a row without feedback from the user, more calls are refused.',
    'Returns a short text with the opened designs and warnings about blocked addresses, or an error with the reason.',
    'If one design has an error, no design opens.',
    '',
    `Example: {"message": "Two ideas for the login page.", "designs": [{"path": "${MOCKUPS_CONTAINER_FOLDER}/login-a.html", "title": "Login, variant A", "description": "Form in the center.", "device": "smartphone"}, {"path": "${MOCKUPS_CONTAINER_FOLDER}/login-b.html", "title": "Login, variant B", "device": "smartphone", "orientation": "landscape"}]}`,
    '-> "Opened 2 designs in VS Code: ... Do not call this tool again to wait. The feedback comes into your terminal. Stop now and wait for the user."',
    `Example: {"designs": [{"path": "${MOCKUPS_CONTAINER_FOLDER}/watch.html", "title": "Watch face", "device": "custom", "width": 400, "height": 480}]}`,
    '-> "Opened 1 design in VS Code: ... Do not call this tool again to wait. The feedback comes into your terminal. Stop now and wait for the user."',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      message: {
        type: 'string',
        maxLength: MAX_MOCKUP_MESSAGE_LENGTH,
        description:
          'Optional. A short note for the user, shown in the tab of every design of this call. Plain text, at most 2,000 characters. Default: no message.',
      },
      designs: {
        type: 'array',
        minItems: 1,
        maxItems: MAX_MOCKUPS,
        description:
          'The designs to show, 1 to 10. Each design opens in its own tab, the first one in front. The same path must not be there twice.',
        items: {
          type: 'object',
          description: 'One design: an HTML file with a title and a device.',
          properties: {
            path: {
              type: 'string',
              description: `Absolute path of the .html file in this container. It must be below ${MOCKUPS_CONTAINER_FOLDER}, for example "${MOCKUPS_CONTAINER_FOLDER}/login-a.html".`,
            },
            title: {
              type: 'string',
              minLength: 1,
              maxLength: MAX_MOCKUP_TITLE_LENGTH,
              description:
                'Title of the design and of its tab, for example "Login, variant A". One line, 1 to 100 characters.',
            },
            description: {
              type: 'string',
              maxLength: MAX_MOCKUP_DESCRIPTION_LENGTH,
              description:
                'Optional. What the design shows and what the user should look at. Plain text, at most 1,000 characters. Default: no description.',
            },
            device: {
              type: 'string',
              enum: ['smartphone', 'tablet', 'desktop', 'custom'],
              description:
                'Device of the design. Sizes in CSS pixels: smartphone 390 x 844, tablet 820 x 1180, desktop 1440 x 900. "custom" needs "width" and "height".',
            },
            orientation: {
              type: 'string',
              enum: ['portrait', 'landscape'],
              description:
                'Optional. Orientation of the device. Not allowed with "custom". Default: portrait for smartphone and tablet, landscape for desktop.',
            },
            width: {
              type: 'integer',
              minimum: MIN_MOCKUP_SIDE,
              maximum: MAX_MOCKUP_SIDE,
              description:
                'Width in CSS pixels, a whole number from 100 to 8000. Required for "custom", not allowed for other devices.',
            },
            height: {
              type: 'integer',
              minimum: MIN_MOCKUP_SIDE,
              maximum: MAX_MOCKUP_SIDE,
              description:
                'Height in CSS pixels, a whole number from 100 to 8000. Required for "custom", not allowed for other devices.',
            },
          },
          required: ['path', 'title', 'device'],
          additionalProperties: false,
        },
      },
    },
    required: ['designs'],
    additionalProperties: false,
  },
};

/** All tools of this version. The window sends this list; `mcp.js` uses it as a fallback. */
export const BRIDGE_TOOLS: readonly BridgeToolDefinition[] = [
  OPEN_FILE_TOOL,
  SUBMIT_TO_CLIPBOARD_TOOL,
  GET_LANGUAGES_TOOL,
  OPEN_EDITOR_TOOL,
  GET_APP_DOCUMENTATION_TOOL,
  SUBMIT_APP_TOOL,
  GET_APP_REVIEW_TOOL,
  SHOW_DESIGN_MOCKUPS_TOOL,
  OPEN_PROGRESS_TOOL,
  UPDATE_PROGRESS_TOOL,
  CLOSE_PROGRESS_TOOL,
  GET_PROGRESS_TOOL,
  LIST_BOARDS_TOOL,
  GET_BOARD_TOOL,
  GET_BOARD_CARDS_TOOL,
  UPDATE_BOARD_TOOL,
  GET_API_ENDPOINTS_TOOL,
  GET_WORKFLOWS_TOOL,
  GET_WORKFLOW_DOCUMENTATION_TOOL,
  SUBMIT_WORKFLOW_TOOL,
  RUN_WORKFLOW_TOOL,
  GET_WORKFLOW_RUN_TOOL,
];

/** A short, stable hash of the tool list (FNV-1a, hex). Changes when any tool changes. */
export function toolsHash(tools: readonly BridgeToolDefinition[]): string {
  let hash = 0x811c9dc5;
  for (const char of JSON.stringify(tools)) {
    hash ^= char.charCodeAt(0);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

export interface OpenFileArgs {
  path: string;
  line?: number;
  column?: number;
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1;
}

export function parseOpenFileArgs(args: unknown): Parsed<OpenFileArgs> {
  if (typeof args !== 'object' || args === null) {
    return { ok: false, error: 'The arguments must be an object with "path".' };
  }
  const a = args as Record<string, unknown>;
  const unknownKeys = Object.keys(a).filter((key) => !['path', 'line', 'column'].includes(key));
  if (unknownKeys.length > 0) {
    return { ok: false, error: `Unknown argument: ${unknownKeys.join(', ')}.` };
  }
  if (typeof a['path'] !== 'string' || a['path'] === '') {
    return { ok: false, error: '"path" must be a text, for example "/workspace/src/app.ts".' };
  }
  const value: OpenFileArgs = { path: a['path'] };
  if (a['line'] !== undefined) {
    if (!isPositiveInteger(a['line'])) {
      return { ok: false, error: '"line" must be a whole number, 1 or higher.' };
    }
    value.line = a['line'];
  }
  if (a['column'] !== undefined) {
    if (value.line === undefined) {
      return { ok: false, error: '"column" needs "line".' };
    }
    if (!isPositiveInteger(a['column'])) {
      return { ok: false, error: '"column" must be a whole number, 1 or higher.' };
    }
    value.column = a['column'];
  }
  return { ok: true, value };
}

export interface SubmitAppArgs {
  path: string;
  message?: string;
}

export function parseSubmitAppArgs(args: unknown): Parsed<SubmitAppArgs> {
  if (typeof args !== 'object' || args === null) {
    return { ok: false, error: 'The arguments must be an object with "path".' };
  }
  const a = args as Record<string, unknown>;
  const extra = unknownKeys(a, ['path', 'message']);
  if (extra.length > 0) {
    return { ok: false, error: `Unknown argument: ${extra.join(', ')}.` };
  }
  if (typeof a['path'] !== 'string' || a['path'] === '') {
    return { ok: false, error: '"path" must be a text, for example "/workspace/apps/todo-list".' };
  }
  const value: SubmitAppArgs = { path: a['path'] };
  const message = a['message'];
  if (message !== undefined) {
    if (typeof message !== 'string') {
      return { ok: false, error: '"message" must be a text.' };
    }
    if (message.length > MAX_SUBMIT_MESSAGE_LENGTH) {
      return {
        ok: false,
        error: `"message" is too long: at most ${String(MAX_SUBMIT_MESSAGE_LENGTH)} characters.`,
      };
    }
    if (message !== '') {
      value.message = message;
    }
  }
  return { ok: true, value };
}

export interface GetAppReviewArgs {
  reviewId: string;
}

export function parseGetAppReviewArgs(args: unknown): Parsed<GetAppReviewArgs> {
  if (typeof args !== 'object' || args === null) {
    return { ok: false, error: 'The arguments must be an object with "reviewId".' };
  }
  const a = args as Record<string, unknown>;
  const extra = unknownKeys(a, ['reviewId']);
  if (extra.length > 0) {
    return { ok: false, error: `Unknown argument: ${extra.join(', ')}.` };
  }
  const id = a['reviewId'];
  if (typeof id !== 'string' || id === '' || id.length > MAX_REVIEW_ID_LENGTH) {
    return {
      ok: false,
      error: '"reviewId" must be the review id from the answer of vscode_submit_app.',
    };
  }
  return { ok: true, value: { reviewId: id } };
}

export interface MockupInput {
  /** Normalized container path. */
  path: string;
  title: string;
  description?: string;
  device: MockupDevice;
  size: MockupSize;
}

export interface ShowMockupsArgs {
  message?: string;
  designs: MockupInput[];
}

export function parseShowMockupsArgs(args: unknown): Parsed<ShowMockupsArgs> {
  if (typeof args !== 'object' || args === null) {
    return { ok: false, error: 'The arguments must be an object with "designs".' };
  }
  const a = args as Record<string, unknown>;
  const extra = unknownKeys(a, ['message', 'designs']);
  if (extra.length > 0) {
    return { ok: false, error: `Unknown argument: ${extra.join(', ')}.` };
  }
  const message = a['message'];
  if (
    message !== undefined &&
    (typeof message !== 'string' || message.length > MAX_MOCKUP_MESSAGE_LENGTH)
  ) {
    return {
      ok: false,
      error: `"message" must be a text with at most ${MAX_MOCKUP_MESSAGE_LENGTH} characters.`,
    };
  }
  const list: unknown = a['designs'];
  if (!Array.isArray(list) || list.length < 1 || list.length > MAX_MOCKUPS) {
    return { ok: false, error: `"designs" must be a list with 1 to ${MAX_MOCKUPS} designs.` };
  }
  const designs: MockupInput[] = [];
  for (const [index, item] of (list as unknown[]).entries()) {
    const parsed = parseMockup(item);
    if (!parsed.ok) {
      return { ok: false, error: `designs[${index}]: ${parsed.error}` };
    }
    if (designs.some((design) => design.path === parsed.value.path)) {
      return { ok: false, error: `designs[${index}]: the path is there twice.` };
    }
    designs.push(parsed.value);
  }
  return {
    ok: true,
    value: { ...(message === undefined || message === '' ? {} : { message }), designs },
  };
}

function parseMockup(item: unknown): Parsed<MockupInput> {
  if (typeof item !== 'object' || item === null || Array.isArray(item)) {
    return { ok: false, error: 'a design must be an object.' };
  }
  const d = item as Record<string, unknown>;
  const extra = unknownKeys(d, [
    'path',
    'title',
    'description',
    'device',
    'orientation',
    'width',
    'height',
  ]);
  if (extra.length > 0) {
    return { ok: false, error: `unknown field: ${extra.join(', ')}.` };
  }
  const { title, description } = d;
  const mapped = typeof d['path'] === 'string' ? toWorkspaceParts(d['path']) : undefined;
  const normalized = mapped?.ok === true ? `/workspace/${mapped.parts.join('/')}` : '';
  if (
    !normalized.startsWith(`${MOCKUPS_CONTAINER_FOLDER}/`) ||
    !/\.html$/i.test(normalized) ||
    hasHiddenCharacters(normalized)
  ) {
    return {
      ok: false,
      error: `"path" must be an .html file below ${MOCKUPS_CONTAINER_FOLDER}, for example "${MOCKUPS_CONTAINER_FOLDER}/login-a.html".`,
    };
  }
  if (
    typeof title !== 'string' ||
    title.trim() === '' ||
    title.length > MAX_MOCKUP_TITLE_LENGTH ||
    hasHiddenCharacters(title)
  ) {
    return {
      ok: false,
      error: `"title" must be one line of text with 1 to ${MAX_MOCKUP_TITLE_LENGTH} characters.`,
    };
  }
  if (
    description !== undefined &&
    (typeof description !== 'string' || description.length > MAX_MOCKUP_DESCRIPTION_LENGTH)
  ) {
    return {
      ok: false,
      error: `"description" must be a text with at most ${MAX_MOCKUP_DESCRIPTION_LENGTH} characters.`,
    };
  }
  const size = parseMockupSize(d);
  if (!size.ok) {
    return size;
  }
  return {
    ok: true,
    value: {
      path: normalized,
      title,
      ...(description === undefined || description === '' ? {} : { description }),
      ...size.value,
    },
  };
}

function isMockupSide(value: unknown): value is number {
  return isPositiveInteger(value) && value >= MIN_MOCKUP_SIDE && value <= MAX_MOCKUP_SIDE;
}

function parseMockupSize(
  d: Record<string, unknown>,
): Parsed<{ device: MockupDevice; size: MockupSize }> {
  const { device, orientation, width, height } = d;
  if (device === 'custom') {
    if (orientation !== undefined) {
      return { ok: false, error: '"orientation" is not allowed with the device "custom".' };
    }
    if (!isMockupSide(width) || !isMockupSide(height)) {
      return {
        ok: false,
        error: `the device "custom" needs "width" and "height", whole numbers from ${MIN_MOCKUP_SIDE} to ${MAX_MOCKUP_SIDE}.`,
      };
    }
    return { ok: true, value: { device, size: { width, height } } };
  }
  if (device !== 'smartphone' && device !== 'tablet' && device !== 'desktop') {
    return { ok: false, error: '"device" must be smartphone, tablet, desktop or custom.' };
  }
  if (width !== undefined || height !== undefined) {
    return { ok: false, error: '"width" and "height" are only allowed with the device "custom".' };
  }
  if (orientation !== undefined && orientation !== 'portrait' && orientation !== 'landscape') {
    return { ok: false, error: '"orientation" must be portrait or landscape.' };
  }
  const direction: MockupOrientation = orientation ?? DEFAULT_ORIENTATION[device];
  return { ok: true, value: { device, size: DEVICE_SIZES[device][direction] } };
}

export const CONTAINER_WORKSPACE = '/workspace';

/**
 * Splits a container path below /workspace into its parts, for example
 * "/workspace/src/app.ts" -> ["src", "app.ts"]. Rejects everything that leaves /workspace.
 */
export function toWorkspaceParts(
  containerPath: string,
): { ok: true; parts: string[] } | { ok: false; error: string } {
  if (!containerPath.startsWith('/')) {
    return {
      ok: false,
      error: `"${containerPath}" is not an absolute path. Use a path like "/workspace/src/app.ts".`,
    };
  }
  // On a Windows host, "\\" and ":" would have a meaning in the host path.
  if (/[\\:\0]/.test(containerPath)) {
    return {
      ok: false,
      error: `"${containerPath}" has a character that is not allowed in a path (\\, : or NUL).`,
    };
  }
  const normalized = path.posix.normalize(containerPath);
  if (
    !normalized.startsWith(`${CONTAINER_WORKSPACE}/`) ||
    normalized === `${CONTAINER_WORKSPACE}/`
  ) {
    return { ok: false, error: `"${containerPath}" is not a file below /workspace.` };
  }
  const parts = normalized
    .slice(CONTAINER_WORKSPACE.length + 1)
    .split('/')
    .filter((part) => part !== '');
  return { ok: true, parts };
}

export function isMarkdownPath(containerPath: string): boolean {
  return /\.(md|markdown)$/i.test(containerPath);
}

/** Is `child` the folder `parent` or inside it? Both are absolute paths of the same system. */
export function isInsideFolder(
  parent: string,
  child: string,
  pathApi: typeof path = path,
): boolean {
  const relative = pathApi.relative(parent, child);
  return (
    relative === '' ||
    (relative !== '..' && !relative.startsWith(`..${pathApi.sep}`) && !pathApi.isAbsolute(relative))
  );
}
