// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { VscodeButton } from '@vscode-elements/react-elements';
import { Fragment, useEffect, useState, type KeyboardEvent, type ReactNode } from 'react';

import { QR_SIZE, type RemoteFromWebview, type RemoteToWebview } from '../../remote/protocol';
import type { RemoteStatus } from '../../remote/types';
import { formatRelativeTime } from '../sessions/relativeTime';
import { t } from '../strings';
import type { VsCodeApi } from '../vscodeApi';

type Tab = 'local' | 'internet';
const TABS = ['local', 'internet'] as const;

/** VS Code drops the page while it is hidden. */
export interface ViewState {
  tab: Tab;
}

type Send = (message: RemoteFromWebview) => void;
interface PartProps {
  view: RemoteToWebview;
  send: Send;
}

const locale = (): string => document.documentElement.lang;

export function App({ api }: { api: VsCodeApi<RemoteFromWebview, ViewState> }) {
  const [view, setView] = useState<RemoteToWebview>();
  /** Of the last message. The times of the devices are compared with it. */
  const [now, setNow] = useState(0);
  const [tab, setTab] = useState<Tab>(() => api.getState()?.tab ?? 'local');

  useEffect(() => {
    const onMessage = (event: MessageEvent<unknown>): void => {
      const message = event.data as RemoteToWebview | null;
      if (message?.type === 'state') {
        setView(message);
        setNow(Date.now());
      }
    };
    window.addEventListener('message', onMessage);
    api.postMessage({ type: 'ready' });
    return () => {
      window.removeEventListener('message', onMessage);
    };
  }, [api]);

  const send: Send = (message) => {
    api.postMessage(message);
  };
  if (!view) {
    return null;
  }
  if (!view.status.isOn) {
    return <Off view={view} send={send} />;
  }
  return (
    <main>
      <header>
        <h1>{t('Remote Control')}</h1>
        <Button send={send} type="stop" secondary>
          {t('Stop Server')}
        </Button>
      </header>
      <p className="dim">{summary(view.status)}</p>
      {view.isRemoteWindow && (
        <p className="note">
          {t(
            'This window runs on another machine (SSH, WSL or a container). The addresses are those of that machine. The local network often cannot reach WSL and containers.',
          )}
        </p>
      )}
      <Tabs
        tab={tab}
        onChange={(next) => {
          setTab(next);
          api.setState({ tab: next });
        }}
      />
      <div id="panel" role="tabpanel" aria-labelledby={`tab-${tab}`}>
        {tab === 'local' ? (
          <LocalNetwork view={view} send={send} />
        ) : (
          <Internet view={view} send={send} />
        )}
      </div>
      <Security status={view.status} now={now} send={send} />
    </main>
  );
}

function summary({ state, isHost, windowCount }: RemoteStatus): string {
  return [
    t('Port {0}.', String(state?.port)),
    isHost ? t('This window is the host.') : t('Another window is the host.'),
    windowCount === 1 ? t('1 window is connected.') : t('{0} windows are connected.', windowCount),
  ].join(' ');
}

interface ButtonProps {
  send: Send;
  type: Exclude<RemoteFromWebview['type'], 'copy' | 'signOut' | 'setInput'>;
  secondary?: boolean;
  children: ReactNode;
}

function Button({ send, type, secondary = false, children }: ButtonProps) {
  return (
    <VscodeButton
      secondary={secondary}
      onClick={() => {
        send({ type });
      }}
    >
      {children}
    </VscodeButton>
  );
}

function Link({ send, type, children }: Omit<ButtonProps, 'secondary'>) {
  return (
    <button
      type="button"
      className="link"
      onClick={() => {
        send({ type });
      }}
    >
      {children}
    </button>
  );
}

function Off({ view, send }: PartProps) {
  return (
    <main>
      <h1>{t('Remote Control')}</h1>
      <p className="dim">
        {t('The remote control is off. Start it to see your VS Code windows on your phone.')}
      </p>
      <p className="buttons">
        <Button send={send} type="start">
          {t('Start Server')}
        </Button>
      </p>
      {view.status.isInputAllowed && (
        <p>
          {t('Input in terminals is still allowed, also after the next start.')}{' '}
          <InputButton isAllowed send={send} />
        </p>
      )}
      {view.forwardedPort !== undefined && (
        <div className="note is-warning">
          <p>
            {t(
              'The port {0} can still be forwarded. Check it in the view Ports.',
              String(view.forwardedPort),
            )}
          </p>
          <PortsButton view={view} send={send} />
        </div>
      )}
    </main>
  );
}

/** The extension asks the user before it allows input. */
function InputButton({ isAllowed, send }: { isAllowed: boolean; send: Send }) {
  return (
    <button
      type="button"
      className="link"
      onClick={() => {
        send({ type: 'setInput', isAllowed: !isAllowed });
      }}
    >
      {isAllowed ? t('Turn Off') : t('Allow Input')}
    </button>
  );
}

function PortsButton({ view, send }: PartProps) {
  return (
    view.extras.includes('openPorts') && (
      <Button send={send} type="openPorts" secondary>
        {t('Open Ports View')}
      </Button>
    )
  );
}

function Tabs({ tab, onChange }: { tab: Tab; onChange: (tab: Tab) => void }) {
  const onKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      event.preventDefault();
      const next = tab === 'local' ? 'internet' : 'local';
      document.getElementById(`tab-${next}`)?.focus();
      onChange(next);
    }
  };
  return (
    <div className="tabs" role="tablist" aria-label={t('How to connect')} onKeyDown={onKeyDown}>
      {TABS.map((name) => (
        <button
          key={name}
          type="button"
          id={`tab-${name}`}
          role="tab"
          aria-selected={name === tab}
          aria-controls="panel"
          tabIndex={name === tab ? 0 : -1}
          onClick={() => {
            onChange(name);
          }}
        >
          {name === 'local' ? t('Local Network') : t('Internet')}
        </button>
      ))}
    </div>
  );
}

/** Always dark on white: many scanners cannot read it the other way round. */
function QrCode({ path, address }: { path: string; address: string }) {
  return (
    <div className="qr">
      <svg
        role="img"
        aria-label={t('QR code for {0}', address)}
        viewBox={`0 0 ${QR_SIZE} ${QR_SIZE}`}
        shapeRendering="crispEdges"
      >
        <path fill="#000" d={path} />
      </svg>
    </div>
  );
}

interface AddressProps {
  address: string;
  what: Tab;
  send: Send;
  children?: ReactNode;
}

function Address({ address, what, send, children }: AddressProps) {
  return (
    <>
      <h2>{t('Address')}</h2>
      <div className="address">{address}</div>
      <div className="buttons">
        <VscodeButton
          onClick={() => {
            send({ type: 'copy', what });
          }}
        >
          {t('Copy Address')}
        </VscodeButton>
        {children}
      </div>
    </>
  );
}

function ScanText({ view, send, children }: PartProps & { children?: ReactNode }) {
  const time = new Intl.DateTimeFormat(locale(), { timeStyle: 'short' });
  return (
    <>
      <p>{t('Scan the code with your phone. It signs you in once and is valid for 5 minutes.')}</p>
      {children}
      <p>
        <Link send={send} type="newCode">
          {t('New Code')}
        </Link>
        {view.codeEndsAt !== undefined && (
          <span className="dim"> {t('Valid until {0}', time.format(view.codeEndsAt))}</span>
        )}
      </p>
    </>
  );
}

function LocalNetwork({ view, send }: PartProps) {
  const { localUrl = '', localQr, status } = view;
  const { state, certificate } = status;
  const isNetwork = state?.access === 'network';
  const hasAddress = state?.address !== undefined;
  return (
    <div className="two">
      {localQr !== undefined && <QrCode path={localQr} address={localUrl} />}
      <div className="facts">
        {!isNetwork && (
          <p>
            {t(
              'Only this computer can open the page. Change the access to use it from devices in the local network.',
            )}
          </p>
        )}
        {isNetwork && !hasAddress && (
          <p>{t('No network address was found. Connect this computer to a network.')}</p>
        )}
        <Address address={localUrl} what="local" send={send}>
          {isNetwork && (
            <Button send={send} type="changeNetwork" secondary>
              {t('Change Network')}
            </Button>
          )}
          <Button send={send} type="changeAccess" secondary>
            {t('Change Access')}
          </Button>
        </Address>
        {localQr !== undefined && <ScanText view={view} send={send} />}
        {hasAddress && certificate && (
          <p className="dim">
            {t(
              'The browser shows a warning, because the certificate is self-signed. Compare its fingerprint with the one below.',
            )}
          </p>
        )}
      </div>
    </div>
  );
}

function Internet({ view, send }: PartProps) {
  const { tunnelUrl, tunnelQr, isRemoteWindow, forwarding } = view;
  if (tunnelUrl === undefined) {
    if (isRemoteWindow) {
      return (
        <p>
          {t('The internet address works only from local windows of VS Code, not from this one.')}
        </p>
      );
    }
    return forwarding === 'failed' ? (
      <ByHand view={view} send={send} />
    ) : (
      <Forward view={view} send={send} />
    );
  }
  return (
    <div className="two">
      {tunnelQr !== undefined && <QrCode path={tunnelQr} address={tunnelUrl} />}
      <div className="facts">
        <Address address={tunnelUrl} what="internet" send={send}>
          <PortsButton view={view} send={send} />
        </Address>
        <p className="dim">
          {t(
            'New forwarded ports are private: the browser asks for your GitHub login. Check it in the view Ports.',
          )}
        </p>
        {tunnelQr !== undefined && (
          <ScanText view={view} send={send}>
            <p>
              {t('If your phone must sign in to GitHub first, scan the code again after that.')}
            </p>
          </ScanText>
        )}
      </div>
    </div>
  );
}

function Forward({ view, send }: PartProps) {
  const isWaiting = view.forwarding === 'waiting';
  return (
    <div className="facts">
      <p>
        {t(
          'VS Code can forward the port, so your phone reaches this computer from everywhere. This needs a GitHub login.',
        )}
      </p>
      {!isWaiting && (
        <p className="buttons">
          <Button send={send} type="forward">
            {t('Forward Port')}
          </Button>
        </p>
      )}
      {/* Always there: a screen reader reads only changes of it. */}
      <div role="status">
        {isWaiting && (
          <p>
            <span
              className="codicon codicon-loading codicon-modifier-spin"
              aria-hidden="true"
            ></span>{' '}
            {t(
              'VS Code forwards the port. If it asks for a GitHub login, sign in. This can take some minutes.',
            )}
          </p>
        )}
        {isWaiting && !view.status.isHost && (
          <p>{t('VS Code asks in the window that is the host.')}</p>
        )}
      </div>
    </div>
  );
}

function ByHand({ view, send }: PartProps) {
  // The dialog forwards the port in its own window, so only the host can use it.
  const canForward = view.status.isHost && view.extras.includes('forwardByHand');
  return (
    <div className="facts">
      <p>{t('VS Code gave no internet address. Forward the port by hand:')}</p>
      {!view.status.isHost && <p>{t('Do these steps in the window that is the host.')}</p>}
      <ol>
        <li>
          {t(
            'Open the view Ports, click "Forward a Port" and enter {0}. Sign in to GitHub if VS Code asks for it.',
            String(view.status.state?.port),
          )}
        </li>
        <li>{t('Click "Check Again".')}</li>
      </ol>
      <p className="buttons">
        {canForward && (
          <Button send={send} type="forwardByHand">
            {t('Forward a Port')}
          </Button>
        )}
        <Button send={send} type="checkAgain" secondary={canForward}>
          {t('Check Again')}
        </Button>
      </p>
      <p className="dim">
        {t(
          'If there is still no address here, copy it from the view Ports and sign in with your password.',
        )}
      </p>
    </div>
  );
}

/** Groups of 8 bytes. They have no spaces, so a copy is the same text as in the browser. */
function Fingerprint({ text }: { text: string }) {
  return (
    <div className="fingerprint">
      <div>{t('SHA-256 fingerprint')}</div>
      <code>
        {text.match(/.{1,24}/g)?.map((group, index) => (
          <Fragment key={index}>
            <span>{group}</span>
            <wbr />
          </Fragment>
        ))}
      </code>
    </div>
  );
}

interface SecurityProps {
  status: RemoteStatus;
  now: number;
  send: Send;
}

function Security({ status, now, send }: SecurityProps) {
  const { certificate, devices, isInputAllowed, userName } = status;
  const date = new Intl.DateTimeFormat(locale(), { dateStyle: 'medium' });
  return (
    <section>
      <h2>{t('Security')}</h2>
      <table>
        <tbody>
          <tr>
            <th scope="row">{t('Login')}</th>
            <td>{t('{0}, with password', userName)}</td>
            <td>
              <Link send={send} type="changePassword">
                {t('Change Password')}
              </Link>
            </td>
          </tr>
          <tr>
            <th scope="row">{t('HTTPS')}</th>
            <td>
              {certificate ? (
                <>
                  {t(
                    'Self-signed certificate, valid until {0}',
                    date.format(certificate.validUntil),
                  )}
                  <Fingerprint text={certificate.fingerprint} />
                </>
              ) : (
                t('Off. Devices in the local network use HTTP.')
              )}
            </td>
            <td>
              {certificate && (
                <Link send={send} type="newCertificate">
                  {t('Make New Certificate')}
                </Link>
              )}
            </td>
          </tr>
          <tr>
            <th scope="row">{t('Input in terminals')}</th>
            <td>
              {isInputAllowed
                ? t('Allowed. Signed-in devices can type in the terminals of all windows.')
                : t('Off. Devices can only watch terminals.')}
            </td>
            <td>
              <InputButton isAllowed={isInputAllowed} send={send} />
            </td>
          </tr>
          {devices.length === 0 && (
            <tr>
              <th scope="row">{t('Signed in')}</th>
              <td>{t('No devices')}</td>
              <td />
            </tr>
          )}
          {devices.map(({ hash, device, usedAt }) => {
            const name = device === 'Unknown device' ? t('Unknown device') : device;
            return (
              <tr key={hash}>
                <th scope="row">{t('Signed in')}</th>
                <td>{`${name}, ${formatRelativeTime(usedAt, now, locale())}`}</td>
                <td>
                  <button
                    type="button"
                    className="link"
                    aria-label={t('Sign Out {0}', name)}
                    onClick={() => {
                      send({ type: 'signOut', hash });
                    }}
                  >
                    {t('Sign Out')}
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}
