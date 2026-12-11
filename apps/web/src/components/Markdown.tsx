import DOMPurify from 'dompurify';
import ReactMarkdown from 'react-markdown';

const safeHref = (href?: string) =>
  href && /^(https?:|mailto:)/i.test(href) && DOMPurify.isValidAttribute('a', 'href', href) ? href : undefined;

/**
 * Raw HTML is dropped (skipHtml), links are limited to http(s)/mailto and checked by DOMPurify,
 * and images are not rendered so user content cannot embed tracking pixels.
 */
export function Markdown({ children }: { children: string }) {
  return (
    <div className="prose-sm text-sm break-words text-slate-700">
      <ReactMarkdown
        skipHtml
        components={{
          a: ({ href, children: c }) => {
            const h = safeHref(href);
            return h ? (
              <a href={h} target="_blank" rel="noopener noreferrer nofollow">
                {c}
              </a>
            ) : (
              <span>{c}</span>
            );
          },
          img: () => null,
        }}
      >
        {children}
      </ReactMarkdown>
    </div>
  );
}
