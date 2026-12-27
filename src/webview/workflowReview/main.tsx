// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import type {
  WorkflowReviewFromWebview,
  WorkflowReviewState,
} from '../../workflows/reviewProtocol';
import { getVsCodeApi } from '../vscodeApi';
import { App } from './App';

const root = document.getElementById('root');
if (root) {
  createRoot(root).render(
    <StrictMode>
      <App api={getVsCodeApi<WorkflowReviewFromWebview, WorkflowReviewState>()} />
    </StrictMode>,
  );
}
