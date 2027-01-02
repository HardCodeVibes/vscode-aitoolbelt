// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** What the page in the browser and the host send to each other, and the texts of the page. Pure. */

import { STATUS_STRINGS, type CardView } from '../progress/protocol';
import type { RemoteStatus, WindowView } from './types';

export interface RemoteCard extends CardView {
  /** Name of the environment. */
  window: string;
  agent?: string;
}

/** Answer of `GET /api/state`. */
export interface PageState {
  /** The window with the last focus is first. */
  windows: WindowView[];
  cards: RemoteCard[];
  /** The switch of the user for input in terminals. */
  isInputAllowed: boolean;
}

/**
 * A message of `GET /api/events`: the page then loads what changed. Only kinds and ids: other servers on
 * this computer can read the events, see `checkKey` in `hostApi.ts`.
 */
export type RemoteEvent =
  | { kind: 'tabs' }
  | { kind: 'progress' }
  | { kind: 'text'; windowId: string; tabId: string }
  /** The screen of this terminal has something new. The output itself is never in an event. */
  | { kind: 'screen'; windowId: string; terminalId: string };

/** The picture of a QR code, with its white border, has this width and height. */
export const QR_SIZE = 100;

/** Commands of VS Code that can be missing. Then the page shows only the text. */
export type RemoteExtra = 'forwardByHand' | 'openPorts';

/** To the page "Remote Control" in VS Code. */
export type RemoteToWebview = {
  type: 'state';
  status: RemoteStatus;
  isRemoteWindow: boolean;
  localUrl?: string;
  tunnelUrl?: string;
  /** Path of an SVG with the size QR_SIZE. It holds the code, so it is only a picture, never a text. */
  localQr?: string;
  tunnelQr?: string;
  codeEndsAt?: number;
  /** The last try to get an internet address. */
  forwarding?: 'waiting' | 'failed';
  /** The server is off, but this port can still be forwarded. */
  forwardedPort?: number;
  extras: readonly RemoteExtra[];
};

const PLAIN_MESSAGES = [
  'ready',
  'start',
  'stop',
  'newCode',
  'changeAccess',
  'changeNetwork',
  'changePassword',
  'newCertificate',
  'forward',
  'forwardByHand',
  'checkAgain',
  'openPorts',
] as const;

/** From the page "Remote Control" in VS Code. */
export type RemoteFromWebview =
  | { type: (typeof PLAIN_MESSAGES)[number] }
  | { type: 'copy'; what: 'local' | 'internet' }
  | { type: 'signOut'; hash: string }
  /** `true` only asks the user. */
  | { type: 'setInput'; isAllowed: boolean };

export function isRemoteMessage(value: unknown): value is RemoteFromWebview {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const { type, what, hash, isAllowed } = value as Record<string, unknown>;
  switch (type) {
    case 'copy':
      return what === 'local' || what === 'internet';
    case 'signOut':
      return typeof hash === 'string';
    case 'setInput':
      return typeof isAllowed === 'boolean';
    default:
      return PLAIN_MESSAGES.some((name) => name === type);
  }
}

/** The pages cannot call vscode.l10n.t, so they get these texts. */
export const REMOTE_STRINGS = [
  ...STATUS_STRINGS,
  'Remote Control',
  'This code was used or is too old. Scan a new one, or sign in with your password.',
  'The user name or the password is wrong.',
  'Connecting again',
  'Windows',
  'Terminals',
  'Agents',
  'Unsaved',
  'No windows are open. Open VS Code on your computer.',
  'This tab changed. Look at the list again.',
  '{0}, read-only',
  'Only the first 2 MB are shown.',
  'This tab is closed.',
  'Open',
  'No files found.',
  '{0} is open in the window {1}.',
  'Loading',
  'User Name',
  'Password',
  'Sign In',
  'Sign in with the user name of your computer and the password that you set for the remote control.',
  'Too many wrong passwords. Wait a moment.',
  'Your browser did not keep the sign-in. Allow cookies for this page, then try it again.',
  'Wait {0} s',
  'Menu',
  'You are signed in on this device.',
  'Sign Out',
  'Back',
  'No folder',
  'Group {0}',
  'No text to show',
  'Terminal, no text to show',
  'Not saved to a file',
  'Select a tab to read its text.',
  'Try Again',
  'Language',
  'Changes only the colors in this view.',
  'Find a Language',
  'No languages found.',
  'Plain Text',
  'No terminals are open.',
  '1 terminal',
  '{0} terminals',
  'Live',
  'Idle',
  'Waiting for the next command',
  'Cannot be shown',
  'Select a terminal to see its output.',
  'Output of {0}',
  'To the End',
  'Whole Width',
  'The output of the next command shows up here.',
  'Output from before the remote control started is not shown.',
  'The start of this session is not shown.',
  'This can look wrong here. Open the agent with AI ToolBelt to see it as on the computer.',
  'Open this session again to see it here.',
  'This terminal cannot be shown. VS Code gives the output only of terminals that AI ToolBelt opened, and of shells with shell integration.',
  'This terminal is closed.',
  'The terminal is still open. Close it on your computer.',
  'The output cannot be read now.',
  'Input is off. To allow it, open the page "Remote Control" in VS Code on your computer.',
  'This terminal cannot take input right now.',
  'Message to the agent',
  'Command',
  'Send',
  'Keys',
  'Esc',
  'Tab',
  'Up',
  'Down',
  'Enter',
  'Ctrl+C',
  'Send this text?',
  'This text starts with "!". {0} can run it as a shell command.',
  'Cancel',
  '{0}: {1}',
  'Not sure if the text arrived. Look at the terminal first.',
  'Not sure if the key arrived. Look at the terminal first.',
  'This text is too long: {0} of {1} characters.',
  'Add picture',
  'Remove picture {0}',
  'Picture {0}',
  'This file is not a picture that the browser can read.',
  'At most {0} pictures.',
  'This terminal does not take pictures.',
  'The picture could not be used here.',
  'Pictures are being sent ...',
  'Other pictures are being sent. Try again in a moment.',
  'The pictures are too large.',
  'Wrap Long Lines',
  'Large Text',
  'Show Preview',
  'Show Source',
  'Diagram',
  'Open Diagram',
  'This diagram has an error.',
  'This diagram is too large to show.',
  'Smaller',
  'Larger',
  'Close',
  'Files',
  'Files of {0}',
  'Folder',
  'Find a File',
  'This folder is empty.',
  'This window is closed.',
  'This file or folder is not there any more.',
  'Close {0}',
  'Close {0}?',
  'The tab closes in the window {0} on your computer. The file stays.',
  'The tab closes in the window {0} on your computer. What it shows can be lost.',
  'Close Tab',
  '{0} has unsaved changes',
  'Save the file, then close the tab in the window {0}.',
  'Save and Close',
  '{0} has no file yet',
  'Closing it now would lose the text. Save it on your computer first.',
  'Close the terminal {0}?',
  'This stops the program that runs in it. An agent in it cannot go on.',
  'Stop and Close',
  'Keep Open',
  '{0} is closed.',
  'The file was not saved, so its tab is still open. Look at it on your computer.',
  'This tab cannot be closed from here. Close it on your computer.',
  'This address does not work here. Open the address that the page "Remote Control" in VS Code shows.',
  'No connection to your computer. Try it again.',
  'That did not work. Try it again.',
  'waiting',
  'No AI agent reports progress yet.',
  '{0} of {1}',
  '{0} min',
  'window {0}',
  'No update for {0} min',
  'Open Link',
  // The page "Remote Control" in VS Code.
  'The remote control is off. Start it to see your VS Code windows on your phone.',
  'Start Server',
  'Stop Server',
  'The port {0} can still be forwarded. Check it in the view Ports.',
  'Port {0}.',
  'This window is the host.',
  'Another window is the host.',
  '1 window is connected.',
  '{0} windows are connected.',
  'This window runs on another machine (SSH, WSL or a container). The addresses are those of that machine. The local network often cannot reach WSL and containers.',
  'How to connect',
  'Local Network',
  'Internet',
  'Address',
  'Copy Address',
  'Change Access',
  'Change Network',
  'Only this computer can open the page. Change the access to use it from devices in the local network.',
  'No network address was found. Connect this computer to a network.',
  'QR code for {0}',
  'Scan the code with your phone. It signs you in once and is valid for 5 minutes.',
  'If your phone must sign in to GitHub first, scan the code again after that.',
  'New Code',
  'Valid until {0}',
  'The browser shows a warning, because the certificate is self-signed. Compare its fingerprint with the one below.',
  'VS Code can forward the port, so your phone reaches this computer from everywhere. This needs a GitHub login.',
  'Forward Port',
  'VS Code forwards the port. If it asks for a GitHub login, sign in. This can take some minutes.',
  'VS Code asks in the window that is the host.',
  'VS Code gave no internet address. Forward the port by hand:',
  'Open the view Ports, click "Forward a Port" and enter {0}. Sign in to GitHub if VS Code asks for it.',
  'Click "Check Again".',
  'If there is still no address here, copy it from the view Ports and sign in with your password.',
  'Do these steps in the window that is the host.',
  'Forward a Port',
  'Check Again',
  'Open Ports View',
  'New forwarded ports are private: the browser asks for your GitHub login. Check it in the view Ports.',
  'The internet address works only from local windows of VS Code, not from this one.',
  'Security',
  'Login',
  '{0}, with password',
  'Change Password',
  'HTTPS',
  'Self-signed certificate, valid until {0}',
  'SHA-256 fingerprint',
  'Off. Devices in the local network use HTTP.',
  'Make New Certificate',
  'Input in terminals',
  'Off. Devices can only watch terminals.',
  'Allow Input',
  'Allowed. Signed-in devices can type in the terminals of all windows.',
  'Turn Off',
  'Input in terminals is still allowed, also after the next start.',
  'Signed in',
  'No devices',
  'Unknown device',
  'Sign Out {0}',
] as const;
export type RemoteString = (typeof REMOTE_STRINGS)[number];
