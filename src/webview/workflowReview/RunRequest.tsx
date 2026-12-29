// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The parts of the page that only a run has that an agent asks for.

import { VscodeButton } from '@vscode-elements/react-elements';
import { type ReactNode, useEffect, useId, useRef } from 'react';

import type { RunDetail } from '../../workflows/agent/runRequestStore';
import { withMarks } from '../../workflows/hiddenMarks';
import type {
  ReviewRunRequest,
  WorkflowReviewContent,
  WorkflowReviewFromWebview,
} from '../../workflows/reviewProtocol';
import { stillEmpty } from '../api/viewState';
import { StateText } from '../api/workflows/parts';
import { ValueFields } from '../api/workflows/ValueFields';
import { t } from '../strings';
import { Facts, Icon, Section, usageText } from './Overview';

type Post = (message: WorkflowReviewFromWebview) => void;
type Run = NonNullable<ReviewRunRequest['run']>;

const ENDS = {
  passed: 'The run passed.',
  failed: 'The run failed.',
  cancelled: 'The run was cancelled.',
} as const;
const DETAILS = {
  steps: 'Steps with their requests, answers, results and logs',
  result: 'Only passed or failed',
} as const;

interface DetailsProps {
  request: ReviewRunRequest;
  content: WorkflowReviewContent;
  isTrusted: boolean;
  detail: RunDetail;
  /** The last click on Run Once. A new object for each click. */
  clicked: object | undefined;
  onDetail: (detail: RunDetail) => void;
  post: Post;
}

/** In the place of the overview: who wants what, the values, and what the agent gets. */
export function RunDetails(props: DetailsProps) {
  const { request, content, detail, onDetail } = props;
  const { agent, reason, problem, run } = request;
  const { title, state, changing, scripts } = content;
  const id = useId();
  return (
    <div className="overview run-request">
      <h1>
        <bdi>{t('{0} wants to run "{1}"', agent, title)}</bdi>
      </h1>
      <div className="description" role="group" aria-labelledby={id}>
        <div className="dim" id={id}>
          {t('Reason from {0}', agent)}
        </div>
        {/* Plain text: an agent is not trusted. */}
        <div className="message" tabIndex={0}>
          <bdi>{reason}</bdi>
        </div>
      </div>
      {run ? (
        <RunSteps content={content} run={run} />
      ) : (
        <>
          {problem !== undefined && (
            <div className="note is-warning">
              {t('The workflow cannot run now. Nothing ran.')} <bdi>{problem}</bdi>
            </div>
          )}
          {state !== 'approved' && (
            <div className="note is-warning">
              {t('This workflow needs a review before it can run. Run Once opens it.')}
            </div>
          )}
        </>
      )}
      <Section title={t('What It Does')}>
        {(changing.length > 0 || scripts.length > 0) && !run && (
          <p>
            <Icon name="warning" /> {t('This run can change data on these hosts.')}
          </p>
        )}
        <Facts content={content} showsServer />
      </Section>
      {!run && (
        <>
          <Values {...props} />
          <Section title={t('The Agent Gets')}>
            <div role="radiogroup" aria-label={t('The Agent Gets')}>
              {(['steps', 'result'] as const).map((item) => (
                <label key={item} className="choice">
                  <input
                    type="radio"
                    name={id}
                    checked={detail === item}
                    onChange={() => {
                      onDetail(item);
                    }}
                  />
                  {t(DETAILS[item])}
                </label>
              ))}
            </div>
            <p>
              {t(
                'Known secrets are hidden, but not a changed form of them, for example Base64. If you share the steps, the agent can read normal values and the text of files that the workflow uses.',
              )}
            </p>
          </Section>
        </>
      )}
    </div>
  );
}

function Values({ request, content, isTrusted, clicked, post }: DetailsProps) {
  const { agent, fields, agentValues, dotenvFile, empty: names } = request;
  const empty = stillEmpty({ emptyFields: { names }, fields: { fields } });
  const box = useRef<HTMLDivElement>(null);
  const answered = useRef<object>(undefined);
  // Once for each click on Run Once, not each time a field changes.
  useEffect(() => {
    if (clicked !== answered.current && names.length > 0) {
      answered.current = clicked;
      box.current
        ?.querySelector<HTMLElement>('.is-empty :is(input, textarea, vscode-button, button)')
        ?.focus();
    }
  }, [clicked, names]);

  /** The user decides here if a run of an agent may send the file. */
  const uploadNote = (name: string): ReactNode => {
    // The names of the content have marks for invisible characters.
    const upload = content.values.find(
      (value) => value.type === 'upload' && value.name === withMarks(name),
    );
    return upload && <p className="field-message">{usageText(upload)}</p>;
  };
  const agentNote = (name: string): ReactNode => {
    const value = agentValues.find((item) => item.name === name);
    return (
      value && (
        <div className="field-message agent-value">
          <Icon name="hubot" /> {t('Value from {0}', agent)}
          {value.text !== undefined && (
            <>
              <div>{t('The full text, with marks for invisible characters:')}</div>
              <pre tabIndex={0}>{value.text}</pre>
            </>
          )}
        </div>
      )
    );
  };
  const noteOf = (name: string): ReactNode => (
    <>
      {uploadNote(name)}
      {agentNote(name)}
    </>
  );
  return (
    <Section title={t('Values')}>
      {fields.length === 0 ? (
        <p className="dim">{t('This workflow needs no values.')}</p>
      ) : (
        <div className="value-fields" ref={box}>
          {empty.length > 0 && (
            <div className="note is-warning" role="alert">
              {t('These fields are empty: {0}', empty.join(', '))}
            </div>
          )}
          <ValueFields
            {...{ fields, empty, dotenvFile, noteOf }}
            trusted={isTrusted}
            onValue={(name, value) => {
              post({ type: 'setValue', name, value });
            }}
            onChoose={(name) => {
              post({ type: 'choosePath', name });
            }}
            onUseSecret={(name) => {
              post({ type: 'useSecret', name });
            }}
          />
          <p className="dim">
            {t(
              'Values that you change here count only for this run. Secrets and chosen files are saved, like in the view of the workflow.',
            )}
          </p>
        </div>
      )}
    </Section>
  );
}

function RunSteps({ content, run }: { content: WorkflowReviewContent; run: Run }) {
  return (
    <ol className="run-steps" aria-label={t('Steps of the run')}>
      {content.steps.map(({ id, title }, index) => {
        const step = run.steps.find((item) => item.id === id);
        return (
          <li key={id}>
            <span className="dim">{index + 1}</span>
            <bdi>{title ?? id}</bdi>
            {step ? (
              <>
                <StateText state={step.state} status={step.status} />
                <span className="dim">{t('{0} ms', step.durationMs)}</span>
              </>
            ) : run.current === id ? (
              <StateText state="running" />
            ) : (
              run.end !== undefined && <span className="dim">{t('Not run')}</span>
            )}
          </li>
        );
      })}
    </ol>
  );
}

interface BarProps {
  request: ReviewRunRequest;
  content: WorkflowReviewContent;
  /** The page waits: for the pause after new content, or for the answer to a click. */
  isWaiting: boolean;
  isTrusted: boolean;
  showsSteps: boolean;
  onShowSteps: () => void;
  onDeny: () => void;
  onRun: () => void;
  post: Post;
  children: ReactNode;
}

export function RunBar(props: BarProps) {
  const { request, content, isWaiting, isTrusted, showsSteps, onShowSteps, onDeny, onRun } = props;
  const { run } = request;
  const phase = run ? (run.end ?? 'running') : 'waiting';
  const status = useRef<HTMLSpanElement>(null);
  const lastPhase = useRef(phase);
  // The clicked button is gone. Its place must not lose the focus, and Enter must not press the next one.
  useEffect(() => {
    if (lastPhase.current !== phase) {
      lastPhase.current = phase;
      if (document.activeElement === null || document.activeElement === document.body) {
        status.current?.focus();
      }
    }
  }, [phase]);
  return (
    <footer>
      <VscodeButton secondary aria-expanded={showsSteps} onClick={onShowSteps}>
        <Icon name="code" /> {t(showsSteps ? 'Hide Steps' : 'Show All Steps')}
      </VscodeButton>
      {run ? (
        <span role="status" tabIndex={-1} ref={status}>
          {run.end === undefined
            ? t(
                'Running step {0} of {1}',
                Math.max(
                  content.steps.findIndex(({ id }) => id === run.current) + 1,
                  run.steps.length,
                  1,
                ),
                content.steps.length,
              )
            : t(ENDS[run.end])}
        </span>
      ) : (
        props.children
      )}
      <span className="grow" />
      {!run && (
        <>
          <VscodeButton secondary disabled={isWaiting} onClick={onDeny}>
            {t('Deny')}
          </VscodeButton>
          <VscodeButton disabled={isWaiting || !isTrusted} onClick={onRun}>
            <Icon name="play" /> {t('Run Once')}
          </VscodeButton>
        </>
      )}
      {run && run.end === undefined && (
        <VscodeButton
          secondary
          onClick={({ detail }) => {
            // It is in the place of Run Once: the second click of a double-click is not for it.
            if (detail < 2) {
              props.post({ type: 'cancelRun' });
            }
          }}
        >
          {t('Cancel')}
        </VscodeButton>
      )}
      {run?.end !== undefined && (
        <VscodeButton
          onClick={() => {
            props.post({ type: 'openWorkflow' });
          }}
        >
          <Icon name="go-to-file" /> {t('Open Workflow')}
        </VscodeButton>
      )}
    </footer>
  );
}
