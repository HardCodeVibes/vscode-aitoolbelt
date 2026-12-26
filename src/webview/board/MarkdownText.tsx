// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { createContext, memo, use, useEffect, useMemo, type ReactNode } from 'react';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';

import { linkKind } from '../../boards/linkKind';
import { MAX_LINK } from '../../boards/protocol';

interface Links {
  /** Address in the text to the "data:" address of the extension. */
  images: ReadonlyMap<string, string>;
  onLink: (href: string) => void;
  onImage: (src: string) => void;
}

const LinksContext = createContext<Links>({
  images: new Map(),
  onLink: () => undefined,
  onImage: () => undefined,
});
/** A link can have a picture inside, but a button cannot have another button. */
const InsideLink = createContext(false);

/** What the extension makes of a local image. */
const IMAGE_DATA = /^data:image\/(png|jpeg|gif|webp);base64,/;

/** The extension reads only files, and it never sends an SVG. */
function isLocalImage(src: string): boolean {
  const link = linkKind(src);
  return src.length <= MAX_LINK && link.kind === 'file' && !/\.svgz?$/i.test(link.path);
}

/** A button, because VS Code opens every <a href> itself, without the checks of the extension. */
function LinkButton({ href, children }: { href: string | undefined; children: ReactNode }) {
  const { onLink } = use(LinksContext);
  // "#...": the marks of footnotes. They have no target here.
  if (use(InsideLink) || !href || href.startsWith('#') || href.length > MAX_LINK) {
    return <span>{children}</span>;
  }
  return (
    <button
      type="button"
      className="link"
      title={href}
      onClick={() => {
        onLink(href);
      }}
    >
      <InsideLink value={true}>{children}</InsideLink>
    </button>
  );
}

function Picture({ src, alt }: { src: string; alt: string }) {
  const { images, onImage } = use(LinksContext);
  const data = images.get(src);
  const isMissing = data === undefined && isLocalImage(src);
  useEffect(() => {
    if (isMissing) {
      onImage(src);
    }
  }, [isMissing, onImage, src]);
  if (data !== undefined && IMAGE_DATA.test(data)) {
    return <img src={data} alt={alt} />;
  }
  return (
    <LinkButton href={src}>
      <span className="codicon codicon-file-media" aria-hidden="true" /> {alt || src}
    </LinkButton>
  );
}

/** Not made new for each text, else the links lose the focus. */
const COMPONENTS: Components = {
  a: ({ href, children }) => <LinkButton href={href}>{children}</LinkButton>,
  img: ({ src, alt }) => <Picture src={typeof src === 'string' ? src : ''} alt={alt ?? ''} />,
};
const PLUGINS = [remarkGfm];
/** The extension checks each address and says when it cannot open one. None goes into an href. */
const sameUrl = (url: string): string => url;

/** Markdown of users and agents. react-markdown shows raw HTML as text. */
export const MarkdownText = memo(function MarkdownText({
  text,
  images,
  onLink,
  onImage,
}: Links & { text: string }): ReactNode {
  const links = useMemo(() => ({ images, onLink, onImage }), [images, onLink, onImage]);
  // Not again for each new image: a text can have many of them.
  const content = useMemo(
    () => (
      <Markdown remarkPlugins={PLUGINS} components={COMPONENTS} urlTransform={sameUrl}>
        {text}
      </Markdown>
    ),
    [text],
  );
  return (
    <div className="markdown">
      <LinksContext value={links}>{content}</LinksContext>
    </div>
  );
});
