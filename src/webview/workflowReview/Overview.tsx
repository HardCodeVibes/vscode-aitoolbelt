// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { VscodeButton } from '@vscode-elements/react-elements';
import { type ReactNode, useId } from 'react';
import Markdown, { type Components } from 'react-markdown';

import type {
  ReviewHost,
  ReviewServer,
  ReviewStep,
  ReviewValue,
  WorkflowReviewContent,
} from '../../workflows/reviewProtocol';
import { t } from '../strings';

export function Icon({ name }: { name: string }) {
  return <i className={'codicon codicon-' + name} aria-hidden="true" />;
}

const LANGUAGES = { typescript: 'TypeScript', python: 'Python' } as const;
const TYPES = {
  secret: 'Secret',
  env: 'Environment variable of this computer',
  dotenv: 'Value of the .env file',
  file: 'File',
  upload: 'File',
} as const;

const isFile = ({ type }: ReviewValue): boolean => type === 'file' || type === 'upload';

export const stepKind = ({ language }: ReviewStep): string =>
  t(language === undefined ? 'Request' : LANGUAGES[language]);

/** Only on a page with a comparison. */
export function ChangeChip({ step: { change } }: { step: ReviewStep }) {
  return change && <span className={'chip is-' + change}>{t(change)}</span>;
}

// A heading would look like a section of this page.
const Heading = ({ children }: { children?: ReactNode }) => (
  <p>
    <strong>{children}</strong>
  </p>
);
const COMPONENTS: Components = {
  ...{ h1: Heading, h2: Heading, h3: Heading, h4: Heading, h5: Heading, h6: Heading },
  // An address can be another one than its text says, so both are shown, and nothing can be clicked.
  a: ({ href, children }) => (
    <span>
      {children} ({href})
    </span>
  ),
  img: ({ src, alt }) => (
    <span>
      {alt} ({typeof src === 'string' ? src : ''})
    </span>
  ),
};
/** Else react-markdown hides addresses like "javascript:". They are only text here. */
const sameUrl = (url: string): string => url;

/** Markdown of an agent. react-markdown shows raw HTML as text. The frame says whose text it is. */
export function Description({ text }: { text: string }) {
  const id = useId();
  return (
    <div className="description" role="group" aria-labelledby={id}>
      <div className="dim" id={id}>
        {t('Description from the workflow file')}
      </div>
      <div className="markdown" tabIndex={0}>
        <Markdown components={COMPONENTS} urlTransform={sameUrl}>
          {text}
        </Markdown>
      </div>
    </div>
  );
}

const SOURCES = {
  file: 'The server is written in this file.',
  openapi: 'The server comes from the OpenAPI file.',
  client: 'The server is the one that you typed in the API client.',
} as const;

/** A host as it is written, and its real form when it only looks like another one. */
function HostText({ text, ascii }: Pick<ReviewHost, 'text' | 'ascii'>) {
  return (
    <>
      <code>
        <bdi>{text}</bdi>
      </code>
      {ascii !== undefined && (
        <div>
          <Icon name="warning" />{' '}
          {t('This host has letters that are not ASCII. Its real form: {0}', ascii)}
        </div>
      )}
    </>
  );
}

function Server({ server }: { server: ReviewServer }) {
  return (
    <li>
      <Icon name="server" />
      <div>
        <HostText {...server} />
        <div className="dim">
          {t(SOURCES[server.source])}{' '}
          {t('Addresses that start with "/" go to it, also the ones in scripts.')}
        </div>
      </div>
    </li>
  );
}

const methodsOf = ({ changing }: WorkflowReviewContent): string =>
  changing.map(({ method, count }) => String(count) + ' ' + method).join(', ') ||
  t('None in the request steps');
const scriptsOf = ({ scripts }: WorkflowReviewContent): string =>
  scripts.map(({ language, count }) => String(count) + ' ' + t(LANGUAGES[language])).join(', ') ||
  t('None');

interface FactsProps {
  content: WorkflowReviewContent;
  /** For a page without the list of the hosts: the approval does not always cover the path of the server. */
  showsServer?: boolean;
}

export function Facts({ content, showsServer = false }: FactsProps) {
  const { hosts, open, values, server } = content;
  const names = [...hosts, ...open.map(({ text }) => ({ text, isNew: false }))];
  return (
    <dl>
      <dt>{t('Hosts')}</dt>
      <dd>
        {names.length === 0
          ? t('None')
          : names.map(({ text, isNew }, index) => (
              <bdi key={index}>
                {text} {isNew && <span className="chip is-new">{t('new')}</span>}
              </bdi>
            ))}
      </dd>
      {showsServer && server && (
        <>
          <dt>{t('Server')}</dt>
          <dd>
            <HostText {...server} />
            <div className="dim">{t(SOURCES[server.source])}</div>
          </dd>
        </>
      )}
      <dt>{t('Requests that change data')}</dt>
      <dd>{methodsOf(content)}</dd>
      <dt>{t('Secrets and files')}</dt>
      <dd>
        {values.length === 0
          ? t('None')
          : values.map(({ name }, index) => <bdi key={index}>{name}</bdi>)}
      </dd>
      <dt>{t('Scripts')}</dt>
      <dd>{scriptsOf(content)}</dd>
    </dl>
  );
}

/** The short form beside each part of the page. */
export function WhatItDoes({ content }: { content: WorkflowReviewContent }) {
  return (
    <section className="what" aria-label={t('What It Does')}>
      <h2>{t('What It Does')}</h2>
      <Facts content={content} />
    </section>
  );
}

export function Section({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id}>
      <h2 id={id}>{title}</h2>
      {children}
    </section>
  );
}

function stateText({ state, isServerNew, server, hosts }: WorkflowReviewContent): string {
  if (isServerNew) {
    return t(
      'Your change made this workflow use the server of the file. You did not review this server for this workflow yet: {0}',
      server?.text ?? '',
    );
  }
  switch (state) {
    case 'new':
      return t(
        'This workflow is new here. It can come from an agent or from Git. Read it before you approve it.',
      );
    case 'changed':
      return t(
        'This workflow or its server was changed outside of the view after you approved it. The comparison shows the changes.',
      );
    case 'newHost':
      return t(
        'You approved this content before, but now it would call a new host: {0}',
        hosts
          .filter(({ isNew }) => isNew)
          .map(({ text }) => text)
          .join(', '),
      );
    case 'approved':
      return t('You approved this workflow already.');
  }
}

function hiddenText(count: number): string {
  const example = '[U+202E]';
  return count === 1
    ? t('1 invisible character is in this workflow. It is shown like {0}.', example)
    : t('{0} invisible characters are in this workflow. They are shown like {1}.', count, example);
}

function sentText({ type, steps }: ReviewValue): string {
  const text =
    type !== 'upload'
      ? 'Sent by step {0}.'
      : steps.length === 1
        ? 'Step {0} sends this file.'
        : 'Steps {0} send this file.';
  return t(text, steps.join(', '));
}

/** Which steps and scripts use the value. */
export function usageText(value: ReviewValue): string {
  const { steps, namedIn, signedIn, isForScripts } = value;
  const texts = [
    ...(steps.length > 0 ? [sentText(value)] : []),
    ...(namedIn.length > 0 ? [t('Named in script {0}.', namedIn.join(', '))] : []),
    ...(signedIn.length > 0
      ? [
          t(
            'Script {0} signs with it (ctx.hmac). The signature can go to each host of this workflow.',
            signedIn.join(', '),
          ),
        ]
      : []),
    ...(isForScripts ? [t('Every script of this workflow can send it.')] : []),
  ];
  return texts.length === 0 ? t('No step sends it.') : texts.join(' ');
}

interface OverviewProps {
  content: WorkflowReviewContent;
  onShowHost: () => void;
  /** Other texts for a page that is not about a workflow of the file. */
  note?: string;
  approval?: string;
  /** Below the title. */
  children?: ReactNode;
}

export function Overview({ content, onShowHost, note, approval, children }: OverviewProps) {
  const {
    title,
    description,
    server,
    hosts,
    open,
    fields,
    values,
    scripts,
    steps,
    unknown,
    hidden,
  } = content;
  const others = fields.filter(({ isInHost }) => !isInHost);
  return (
    <div className="overview">
      <div className={'note' + (content.state === 'approved' ? '' : ' is-warning')}>
        <bdi>{note ?? stateText(content)}</bdi>
      </div>
      {hidden > 0 && <div className="note is-warning">{hiddenText(hidden)}</div>}
      <h1>
        <bdi>{title}</bdi>
      </h1>
      {children}

      <Section title={t('Hosts')}>
        {hosts.length === 0 && <p>{t('This workflow calls no host.')}</p>}
        <ul className="rows">
          {server && <Server server={server} />}
          {hosts.map(({ text, ascii, isNew, isOpen, steps: callers }, index) => (
            <li key={index}>
              <Icon name={isOpen ? 'question' : 'globe'} />
              <div>
                {isNew && <span className="chip is-new">{t('new')}</span>}{' '}
                <HostText text={text} {...(ascii === undefined ? {} : { ascii })} />
                <div className="dim">
                  {isOpen && t('This host comes from a placeholder.') + ' '}
                  {callers.length > 0 && t('Called by step {0}.', callers.join(', '))}
                </div>
                {isOpen && (
                  <div>
                    <Icon name="warning" />{' '}
                    {t(
                      'The real host can be another one than this text suggests. Check it with "Show Real Host" before you approve.',
                    )}
                  </div>
                )}
              </div>
              {isOpen && (
                <VscodeButton secondary onClick={onShowHost}>
                  {t('Show Real Host')}
                </VscodeButton>
              )}
            </li>
          ))}
        </ul>
        {fields
          .filter(({ isInHost }) => isInHost)
          .map(({ name, default: start }) => (
            <div className="note is-warning" key={'field ' + name}>
              <bdi>
                {start === undefined
                  ? t('The field {0} is a part of a host. It has no default in the file.', name)
                  : t(
                      'The field {0} is a part of a host. Its default in the file: {1}',
                      name,
                      start,
                    )}
              </bdi>
            </div>
          ))}
        {open.map(({ step, text, ascii }) => (
          <div className="note is-warning" key={step}>
            <bdi>
              {t(
                'The host of step {0} comes from a placeholder: {1}. The step works only when it is one of the hosts above.',
                step,
                text,
              )}{' '}
              {ascii !== undefined &&
                t('This host has letters that are not ASCII. Its real form: {0}', ascii)}
            </bdi>
          </div>
        ))}
        <p className="dim">{t('A request to another host fails.')}</p>
      </Section>

      <Section title={t('What the Approval Covers')}>
        <p>
          {approval ??
            t(
              'Approve covers exactly this content and these hosts. After another change from outside, or with a new host, this page opens again.',
            )}
        </p>
        {server && (
          <p>
            {server.source === 'file'
              ? t('The approval also covers the server of this file, with its path.')
              : t('The approval covers only the host of this server, not its path.') +
                ' ' +
                t(SOURCES[server.source])}
          </p>
        )}
        {scripts.length > 0 && (
          <p>
            <Icon name="warning" />{' '}
            {t(
              'Scripts can send requests with any method to these hosts, so they can also change and delete data there.',
            )}
          </p>
        )}
        <dl>
          <dt>{t('Requests that change data')}</dt>
          <dd>{methodsOf(content)}</dd>
          <dt>{t('Scripts')}</dt>
          <dd>{scriptsOf(content)}</dd>
        </dl>
      </Section>

      {description !== undefined && <Description text={description} />}

      <Section title={t('Secrets, Environment and Files')}>
        {values.length === 0 ? (
          <p>{t('This workflow uses no secrets, no environment values and no files.')}</p>
        ) : (
          <>
            <ul className="rows">
              {values.map((value, index) => (
                <li key={index}>
                  <Icon name={isFile(value) ? 'file' : 'key'} />
                  <div>
                    <code>
                      <bdi>{value.name}</bdi>
                    </code>{' '}
                    <span className="dim">{t(TYPES[value.type])}</span>
                    {isFile(value) && (
                      <div>
                        {value.path === undefined ? (
                          t('You choose the file before the run.')
                        ) : (
                          <code>
                            <bdi>{value.path}</bdi>
                          </code>
                        )}
                      </div>
                    )}
                    <div className="dim">{usageText(value)}</div>
                  </div>
                </li>
              ))}
            </ul>
            <p className="dim">
              {t(
                'The page shows only names. A script never sees a secret or an environment value, but it sees it when a server repeats it in an answer.',
              )}
            </p>
          </>
        )}
      </Section>

      {others.length > 0 && (
        <Section title={t('Text Fields with a Default')}>
          <ul className="rows">
            {others.map(({ name, default: start, steps: users }) => (
              <li key={name}>
                <Icon name="symbol-string" />
                <div>
                  <code>
                    <bdi>{name}</bdi>
                  </code>
                  <div className="default">
                    <code>
                      <bdi>{start}</bdi>
                    </code>
                  </div>
                  {users.length > 0 && (
                    <div className="dim">{t('Used by step {0}.', users.join(', '))}</div>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {unknown.length > 0 && (
        <Section title={t('Fields without a Function')}>
          <p>
            {t(
              'AI ToolBelt does not know these fields. They do nothing, but they are part of the approval:',
            )}
          </p>
          <ul className="names">
            {unknown.map((name, index) => (
              <li key={index}>
                <code>
                  <bdi>{name}</bdi>
                </code>
              </li>
            ))}
          </ul>
        </Section>
      )}

      <Section title={t('Steps')}>
        {steps.length === 0 && <p>{t('This workflow has no steps.')}</p>}
        <ol className="steps">
          {steps.map((step, index) => (
            <li key={index}>
              <span className="dim">{index + 1}</span>
              <div>
                <ChangeChip step={step} />
                <bdi>
                  <b>{step.title ?? step.id}</b>
                </bdi>
              </div>
              <span>{stepKind(step)}</span>
              <code>
                <bdi>{lineOf(step)}</bdi>
              </code>
            </li>
          ))}
        </ol>
      </Section>
    </div>
  );
}

function lineOf({ line, text }: ReviewStep): string {
  if (line !== undefined) {
    return line;
  }
  const lines = text.split('\n');
  return lines.length === 1 ? t('1 line') : t('{0} lines', lines.length);
}
