// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** The steps of a run for the view. Pure: no vscode import. */

import { bodyEnding } from '../api/entryView';
import { headText } from '../api/httpText';
import { responseText } from '../api/responseView';
import type { StepRunView } from './protocol';
import type { StepRun } from './runTypes';

/** Without "form": the view shows "request", which has the same text. */
export function stepView(run: StepRun, withBody = true): StepRunView {
  const { response } = run;
  const step = { ...run };
  delete step.response;
  delete step.form;
  if (!response) {
    return step;
  }
  return {
    ...step,
    status: response.status,
    head: headText(response),
    bodyEnding: bodyEnding(response),
    ...(withBody ? { body: responseText(response.headers, response.body) } : {}),
  };
}

/** Each body only once: a script can report a change ten times in a second. */
export class ProgressViews {
  private readonly sent = new Set<string>();

  of(steps: readonly StepRun[]): StepRunView[] {
    return steps.map((step) => {
      const isNew = step.response !== undefined && !this.sent.has(step.id);
      if (isNew) {
        this.sent.add(step.id);
      }
      return stepView(step, isNew);
    });
  }

  /** A new page has no bodies. */
  restart(): void {
    this.sent.clear();
  }
}
