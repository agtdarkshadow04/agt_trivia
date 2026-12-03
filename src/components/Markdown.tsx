import { useState } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';

/**
 * The one way the app renders Markdown (SEC-12): `react-markdown` with
 * `remark-gfm`. Raw HTML becomes plain text (`rawHtmlAsText`), never
 * elements; only `http:` and `https:` URLs survive (`webUrlsOnly`); links open
 * in a new tab with `rel="noopener noreferrer"` (SEC-13); images load lazily,
 * without a referrer, and show their text when they fail. The Markdown itself
 * is stored exactly as written.
 */

interface MarkdownNode {
  type: string;
  value?: string;
  children?: MarkdownNode[];
}

/** A remark plugin: every raw HTML node (`html`) becomes a text node with the same characters. */
function rawHtmlAsText() {
  const visit = (node: MarkdownNode) => {
    if (node.type === 'html') node.type = 'text';
    node.children?.forEach(visit);
  };
  return visit;
}

/** `urlTransform`: keeps only absolute `http:` and `https:` URLs; anything else is dropped. */
export function webUrlsOnly(url: string): string | null {
  return /^https?:\/\//i.test(url.trim()) ? url : null;
}

function MarkdownImage({ src, alt }: { src?: string; alt?: string }) {
  const [failed, setFailed] = useState(false);
  if (!src || failed) return alt ? <span className="markdown-image-fallback">{alt}</span> : null;
  return <img src={src} alt={alt ?? ''} loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(true)} />;
}

const components: Components = {
  // A link whose URL was dropped stays as its text.
  a: ({ href, children }) => (href
    ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>
    : <span>{children}</span>),
  img: ({ src, alt }) => <MarkdownImage src={typeof src === 'string' ? src : undefined} alt={alt} />,
};

interface MarkdownProps {
  text: string;
  /** When set, only these elements are rendered; the others are replaced by their content. */
  allowedElements?: readonly string[];
  className?: string;
}

export function Markdown({ text, allowedElements, className }: MarkdownProps) {
  return (
    <div className={className ? `markdown ${className}` : 'markdown'}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm, rawHtmlAsText]}
        urlTransform={webUrlsOnly}
        components={components}
        allowedElements={allowedElements}
        unwrapDisallowed={allowedElements !== undefined}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}
