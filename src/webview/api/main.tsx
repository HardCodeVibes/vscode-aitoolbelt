// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import type { ApiFromWebview } from '../../api/protocol';
import type { WorkflowsFromWebview } from '../../workflows/protocol';
import { getVsCodeApi } from '../vscodeApi';
import { App, type PageState } from './App';
import { WorkflowsApp, type WorkflowsPage } from './workflows/WorkflowsApp';

const root = document.getElementById('root');
if (root) {
  createRoot(root).render(
    <StrictMode>
      {root.dataset['mode'] === 'workflows' ? (
        <WorkflowsApp api={getVsCodeApi<WorkflowsFromWebview, WorkflowsPage>()} />
      ) : (
        <App api={getVsCodeApi<ApiFromWebview, PageState>()} />
      )}
    </StrictMode>,
  );
}
