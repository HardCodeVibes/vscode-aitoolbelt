// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** The questions of the remote control, with the native UI of VS Code. undefined: the user cancelled. */

import * as vscode from 'vscode';

import type { NetworkAddress } from './addresses';
import { MAX_PASSWORD, MIN_PASSWORD } from './password';
import type { Access } from './types';

export async function askAccess(): Promise<Access | undefined> {
  const items: (vscode.QuickPickItem & { access: Access })[] = [
    {
      access: 'computer',
      label: vscode.l10n.t('This Computer Only'),
      detail: vscode.l10n.t('Other devices need the port forwarding of VS Code.'),
    },
    {
      access: 'network',
      label: vscode.l10n.t('Local Network'),
      detail: vscode.l10n.t('Devices in the same network can open the page.'),
    },
  ];
  const picked = await vscode.window.showQuickPick(items, {
    title: vscode.l10n.t('Remote Control'),
    placeHolder: vscode.l10n.t('Who can reach the remote control?'),
    ignoreFocusOut: true,
  });
  return picked?.access;
}

export async function askNetwork(
  networks: readonly NetworkAddress[],
  current: string | undefined,
): Promise<string | undefined> {
  if (networks.length === 0) {
    void vscode.window.showWarningMessage(
      vscode.l10n.t('No network address was found. Connect this computer to a network.'),
    );
    return undefined;
  }
  const picked = await vscode.window.showQuickPick(
    networks.map(({ name, address }) => ({
      label: address,
      description: address === current ? vscode.l10n.t('{0}, in use', name) : name,
    })),
    {
      title: vscode.l10n.t('Remote Control'),
      placeHolder: vscode.l10n.t('Which address do your devices use?'),
    },
  );
  return picked?.label;
}

function passwordProblem({ length }: string): string | undefined {
  if (length < MIN_PASSWORD) {
    return vscode.l10n.t('Use at least {0} characters.', MIN_PASSWORD);
  }
  return length > MAX_PASSWORD
    ? vscode.l10n.t('Use at most {0} characters.', MAX_PASSWORD)
    : undefined;
}

export async function askNewPassword(): Promise<string | undefined> {
  const password = await vscode.window.showInputBox({
    title: vscode.l10n.t('Password for the Remote Control'),
    prompt: vscode.l10n.t(
      'Choose a new password for this feature. Do not use the password of your computer.',
    ),
    password: true,
    ignoreFocusOut: true,
    validateInput: passwordProblem,
  });
  if (password === undefined) {
    return undefined;
  }
  return vscode.window.showInputBox({
    title: vscode.l10n.t('Repeat the Password'),
    prompt: vscode.l10n.t('Type the same password again.'),
    password: true,
    ignoreFocusOut: true,
    validateInput: (text) =>
      text === password ? undefined : vscode.l10n.t('The passwords are not the same.'),
  });
}

/** Only the button allows it. */
export async function askInput(): Promise<boolean> {
  const allow = vscode.l10n.t('Allow Input');
  const answer = await vscode.window.showWarningMessage(
    vscode.l10n.t('Allow input in terminals?'),
    {
      modal: true,
      detail: vscode.l10n.t(
        'Every signed-in device can then run commands on this computer and send messages to AI agents. This is also true over the internet, if you forward the port.',
      ),
    },
    allow,
  );
  return answer === allow;
}
