import { formatTranslation } from '../translations';
import { useI18n } from './I18n';
import { ExternalLinkIcon, LightbulbIcon } from './Icons';
import { Markdown } from './Markdown';

/** #106: what an explanation may use: short text with emphasis, links, lists and code; no images, headings or tables. */
export const EXPLANATION_ELEMENTS = ['p', 'strong', 'em', 'del', 'a', 'ul', 'ol', 'li', 'code', 'pre', 'blockquote', 'br'] as const;

/** The site a source link points to, for its text: `en.wikipedia.org`. */
export function sourceSite(url: string) {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

/**
 * A question's "Did you know?" (#106), shown once the answer is checked: the
 * explanation in Markdown (SEC-12, in English like the question) and its
 * source link (SEC-13). Nothing when the question has neither.
 */
export function Explanation({ text, sourceUrl }: { text: string; sourceUrl: string }) {
  const { t } = useI18n();
  if (!text.trim() && !sourceUrl) return null;
  return (
    <div className="explanation">
      <p className="explanation-title"><LightbulbIcon />{t.quiz.didYouKnow}</p>
      {text.trim() && <div lang="en"><Markdown text={text} newTabHint={t.quiz.opensInNewTab} allowedElements={EXPLANATION_ELEMENTS} /></div>}
      {sourceUrl && (
        <p className="explanation-source">
          <a href={sourceUrl} target="_blank" rel="noopener noreferrer">
            {formatTranslation(t.quiz.explanationSource, { site: sourceSite(sourceUrl) })}
            <ExternalLinkIcon />
            <span className="sr-only">{t.quiz.opensInNewTab}</span>
          </a>
        </p>
      )}
    </div>
  );
}
