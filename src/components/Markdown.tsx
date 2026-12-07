import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { isWebUrl } from '../lib/validation';
import { ExternalLinkIcon } from './Icons';

/**
 * The one way the app renders Markdown (SEC-12): `react-markdown` with
 * `remark-gfm`. Raw HTML becomes plain text (`rawHtmlAsText`), never
 * elements; only `http:` and `https:` URLs survive (`webUrlsOnly`, the same
 * check as a question's source link); links open in a new tab with
 * `rel="noopener noreferrer"` (SEC-13) and say so to screen readers. Images
 * are never loaded (the CSP allows only the app's own, and SEC-14 rules out
 * other sites): an image shows its text instead. The Markdown itself is
 * stored as written.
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
  return isWebUrl(url.trim()) ? url : null;
}

interface MarkdownProps {
  text: string;
  /** The translated "(opens in a new tab)" every link carries for screen readers. */
  newTabHint: string;
  /** When set, only these elements are rendered; the others are replaced by their content. */
  allowedElements?: readonly string[];
  className?: string;
}

export function Markdown({ text, newTabHint, allowedElements, className }: MarkdownProps) {
  const components: Components = {
    // A link whose URL was dropped stays as its text.
    a: ({ href, children }) => (href
      ? <a href={href} target="_blank" rel="noopener noreferrer">{children}<ExternalLinkIcon /><span className="sr-only">{newTabHint}</span></a>
      : <span>{children}</span>),
    img: ({ alt }) => (alt ? <span className="markdown-image-text">{alt}</span> : null),
  };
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
