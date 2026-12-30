// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** The rendered text of a Markdown tab, only to read. Load it with `import()`: it is large. */

import type { Element as HtmlElement, Nodes } from 'hast';
import {
  Children,
  cloneElement,
  Component,
  createContext,
  isValidElement,
  use,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';

import { linkKind } from '../../boards/linkKind';
import { CodeBlock } from './CodeBlock';
import { DiagramView } from './Diagram';
import { Icon } from './Icon';
import {
  blockKeys,
  collectBlocks,
  HEADING_PREFIX,
  headingIds,
  hideComments,
  splitFrontMatter,
  type KeyedBlock,
} from './markdownText';
import type { Pictures } from './pictures';
import { codeColors } from './TextView';

interface Actions {
  /** `src` as it is written in the text, and the name of the file for the user. */
  onLink: (src: string, name: string) => void;
  onDiagram: (text: string) => void;
  pictures: Pictures;
  /** Another number: try the pictures again that failed. */
  pictureTry: number;
}

interface PreviewProps extends Actions {
  text: string;
  isLarge: boolean;
  /** For screen readers. */
  label: string;
}

const PageContext = createContext<(Actions & { page: RefObject<HTMLElement | null> }) | null>(null);
/** A link can have a picture inside, but no other link. */
const InsideLink = createContext(false);

function usePage() {
  const page = use(PageContext);
  if (!page) {
    throw new Error('This part works only in the preview.');
  }
  return page;
}

/** The address stays the same: "#..." in it would be read as a new code, see useNewCode.ts. */
function InnerLink({ run, children }: { run: () => void; children: ReactNode }) {
  return (
    <a
      role="link"
      tabIndex={0}
      onClick={run}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          run();
        }
      }}
    >
      {children}
    </a>
  );
}

function decoded(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** Decides what an address of the text may do. All others are plain text. */
function Link({ href, children }: { href: string; children: ReactNode }) {
  const { onLink, page } = usePage();
  const link = linkKind(href);
  if (use(InsideLink)) {
    return children;
  }
  const inside = <InsideLink value={true}>{children}</InsideLink>;
  if (link.kind === 'web') {
    return (
      <a href={link.url} target="_blank" rel="noopener noreferrer">
        {inside}
      </a>
    );
  }
  if (/^#./.test(href)) {
    const name = decoded(href.slice(1));
    const scroll = (): void => {
      const find = (id: string) => page.current?.querySelector(`[id="${CSS.escape(id)}"]`);
      (find(HEADING_PREFIX + name.toLowerCase()) ?? find(name))?.scrollIntoView();
    };
    return <InnerLink run={scroll}>{inside}</InnerLink>;
  }
  if (link.kind === 'file') {
    const open = (): void => {
      onLink(href, link.path.split('/').at(-1) || link.path);
    };
    return <InnerLink run={open}>{inside}</InnerLink>;
  }
  return inside;
}

function Picture({ src, alt }: { src: string; alt: string }) {
  const { pictures, pictureTry } = usePage();
  const [loaded, setLoaded] = useState<{ src: string; url: string }>();
  // The computer never sends an SVG: it can hold scripts.
  const isFile = linkKind(src).kind === 'file' && !/\.svgz?([?#]|$)/i.test(src);

  useEffect(() => {
    if (!isFile) {
      return undefined;
    }
    let isOld = false;
    void pictures.get(src).then((url) => {
      if (!isOld && url !== undefined) {
        setLoaded({ src, url });
      }
    });
    return () => {
      isOld = true;
    };
  }, [isFile, pictures, pictureTry, src]);

  if (loaded?.src === src) {
    return <img src={loaded.url} alt={alt} />;
  }
  const placeholder = (
    <span className="no-picture">
      <Icon name="file-media" /> {alt || src}
    </span>
  );
  // A picture from the internet would tell its server that the user reads this file.
  return linkKind(src).kind === 'web' ? <Link href={src}>{placeholder}</Link> : placeholder;
}

const textOf = (node: Nodes): string =>
  node.type === 'text' ? node.value : 'children' in node ? node.children.map(textOf).join('') : '';

function Code({ node }: { node: HtmlElement | undefined }) {
  const { onDiagram } = usePage();
  const code = node?.children[0];
  if (code?.type !== 'element') {
    return null;
  }
  const names = code.properties['className'];
  const language = Array.isArray(names)
    ? names.map(String).find((name) => name.startsWith('language-'))
    : undefined;
  const text = textOf(code).replace(/\n$/, '');
  if (language === 'language-mermaid') {
    const open = (): void => {
      onDiagram(text);
    };
    return <DiagramView text={text} onOpen={open} />;
  }
  return <CodeBlock code={text} language={language?.slice('language-'.length) ?? ''} />;
}

/** Not made new for each text, else the pictures load again and links lose the focus. */
const COMPONENTS: Components = {
  a: ({ href = '', children }) => <Link href={href}>{children}</Link>,
  img: ({ src, alt = '' }) => <Picture src={typeof src === 'string' ? src : ''} alt={alt} />,
  pre: ({ node }) => <Code node={node} />,
  table: ({ children }) => (
    <div className="table" tabIndex={0}>
      <table>{children}</table>
    </div>
  ),
  // Only task lists have it.
  input: ({ checked = false }) => (
    <span role="checkbox" aria-checked={checked} aria-disabled="true">
      <Icon name={checked ? 'pass-filled' : 'circle-large'} />
    </span>
  ),
};
const REMARK = [remarkGfm, hideComments];
/** `Link` and `Picture` check each address. */
const sameUrl = (url: string): string => url;

/** The styles of `codeColors`. The source view adds them itself, but it can be closed. */
const COLOR_RULES = codeColors.module?.getRules() ?? '';

interface Shown {
  text: string;
  blocks: KeyedBlock[];
  content: ReactNode;
}

/** react-markdown shows raw HTML as text. */
function show(text: string, old: readonly KeyedBlock[]): Shown {
  const { yaml, body } = splitFrontMatter(text);
  let blocks: KeyedBlock[] = [];
  const collect = collectBlocks(body, (found) => {
    blocks = blockKeys(old, found);
  });
  // Called as a function, because its elements get other keys.
  const { children } = Markdown({
    children: body,
    remarkPlugins: REMARK,
    rehypePlugins: [headingIds, collect],
    components: COMPONENTS,
    urlTransform: sameUrl,
  }).props as { children?: ReactNode };
  // `collectBlocks` leaves only elements, one for each block.
  const parts = Children.toArray(children)
    .filter((part) => isValidElement(part))
    .map((part, index) => cloneElement(part, { key: blocks[index]?.key ?? null }));
  const content = (
    <>
      {yaml !== undefined && <CodeBlock code={yaml} language="yaml" />}
      {parts}
    </>
  );
  return { text, blocks, content };
}

interface PageProps {
  isLarge: boolean;
  label: string;
  /** Another one when the text changed. */
  content: ReactNode;
  page: RefObject<HTMLElement | null>;
}

const topOf = (element: Element): number => element.getBoundingClientRect().top;

/**
 * Keeps the first visible block at its place when the text changes. A class, because only it can look at
 * the page right before a change. Not all browsers do this themselves.
 */
class Page extends Component<PageProps> {
  override getSnapshotBeforeUpdate(before: PageProps): { block: Element; top: number } | null {
    const page = this.props.page.current;
    const isSame = before.content === this.props.content && before.isLarge === this.props.isLarge;
    if (isSame || !page || page.scrollTop === 0) {
      return null;
    }
    const top = topOf(page);
    const block = [...page.children].find((child) => child.getBoundingClientRect().bottom > top);
    return block ? { block, top: topOf(block) } : null;
  }

  override componentDidUpdate(
    _before: PageProps,
    _state: unknown,
    place: { block: Element; top: number } | null,
  ): void {
    const page = this.props.page.current;
    if (page && place?.block.isConnected) {
      page.scrollTop += topOf(place.block) - place.top;
    }
  }

  override render() {
    const { isLarge, label, content, page } = this.props;
    return (
      <article
        className={isLarge ? 'md is-large' : 'md'}
        aria-label={label}
        tabIndex={0}
        ref={page}
      >
        {content}
      </article>
    );
  }
}

export function Preview(props: PreviewProps) {
  const { text, isLarge, label, onLink, onDiagram, pictures, pictureTry } = props;
  const page = useRef<HTMLElement>(null);
  const actions = useMemo(
    () => ({ onLink, onDiagram, pictures, pictureTry, page }),
    [onLink, onDiagram, pictures, pictureTry],
  );
  // Not again for each other change of the page: a text can be long.
  const [shown, setShown] = useState(() => show(text, []));
  if (shown.text !== text) {
    setShown(show(text, shown.blocks));
  }
  return (
    <>
      <style nonce={document.getElementById('root')?.dataset['nonce']}>{COLOR_RULES}</style>
      <PageContext value={actions}>
        <Page isLarge={isLarge} label={label} content={shown.content} page={page} />
      </PageContext>
    </>
  );
}
