// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { VscodeButton } from '@vscode-elements/react-elements';
import { useMemo } from 'react';

import type { ApiOperation, Schema } from '../../api/types';
import { t } from '../strings';
import { Method } from './EndpointBar';
import { schemaText } from './schemaText';

interface Props {
  operation: ApiOperation;
  onFill: () => void;
}

export function EndpointDetails({ operation, onFill }: Props) {
  const { endpoint, description, parameters, body, responses, problems } = operation;
  return (
    <section className="details" aria-label={t('Details')} tabIndex={0}>
      <div className="details-head">
        <h2>{endpoint.title === '' ? endpoint.path : endpoint.title}</h2>
        {endpoint.deprecated && <span className="chip">{t('Deprecated')}</span>}
        <VscodeButton secondary onClick={onFill}>
          {t('Fill Request')}
        </VscodeButton>
      </div>
      <p className="dim">
        <Method method={endpoint.method} /> <code>{endpoint.path}</code>
      </p>
      {description !== '' && <p className="text">{description}</p>}
      {problems.length > 0 && (
        <div className="note">
          <p>{t('Some parts of this endpoint cannot be read.')}</p>
          <ul>
            {problems.map((problem, index) => (
              <li key={index}>{problem}</li>
            ))}
          </ul>
        </div>
      )}
      {parameters.length > 0 && (
        <>
          <h3>{t('Parameters')}</h3>
          <table>
            <tbody>
              {parameters.map((parameter, index) => (
                <tr key={index}>
                  <th scope="row">
                    <code>{parameter.name}</code>
                  </th>
                  <td className="dim">{parameter.in}</td>
                  <td>
                    <SchemaText schema={parameter.schema} />
                  </td>
                  <td>
                    {parameter.required && <span className="chip">{t('Required')}</span>}{' '}
                    <span className="text">{parameter.description}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      {body && (
        <>
          <h3>{t('Body')}</h3>
          <p className="dim">{body.contentType}</p>
          <SchemaText schema={body.schema} />
        </>
      )}
      {responses.length > 0 && (
        <>
          <h3>{t('Responses')}</h3>
          {responses.map((response, index) => (
            <div key={index} className="response-type">
              <p>
                <code>{response.status}</code> <span className="text">{response.description}</span>{' '}
                <span className="dim">{response.contentType}</span>
              </p>
              {response.schema && <SchemaText schema={response.schema} />}
            </div>
          ))}
        </>
      )}
    </section>
  );
}

function SchemaText({ schema }: { schema: Schema }) {
  const text = useMemo(() => schemaText(schema), [schema]);
  return text.includes('\n') ? <pre>{text}</pre> : <code>{text}</code>;
}
