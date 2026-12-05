import ReactMarkdown from "react-markdown";
import rehypePrism from "rehype-prism-plus";
import remarkGfm from "remark-gfm";

import styles from "./markdown-content.module.css";

function getImageWidth(title?: string | null) {
  const match = title?.match(/^width=(\d{1,3}%|\d{2,4}px)$/);
  if (!match) return undefined;

  const width = match[1];
  if (width.endsWith("%")) {
    const percent = Number.parseInt(width, 10);
    return percent >= 1 && percent <= 100 ? width : undefined;
  }

  const pixels = Number.parseInt(width, 10);
  return pixels >= 120 && pixels <= 1600 ? width : undefined;
}

function isSafeImageSource(src: string) {
  return (
    src.startsWith("/uploads/") ||
    src.startsWith("https://") ||
    src.startsWith("http://")
  );
}

export function MarkdownContent({
  content,
  headingIds,
}: {
  content: string;
  headingIds?: ReadonlyMap<number, string>;
}) {
  function getHeadingAnchor(offset?: number) {
    const id = offset === undefined ? undefined : headingIds?.get(offset);
    return id ? { id, tabIndex: -1 } : undefined;
  }

  return (
    <div className={styles.markdown}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[[rehypePrism, { ignoreMissing: true }]]}
        components={{
          h1: ({ node, ...props }) => (
            <h1
              {...props}
              {...getHeadingAnchor(node?.position?.start.offset)}
            />
          ),
          h2: ({ node, ...props }) => (
            <h2
              {...props}
              {...getHeadingAnchor(node?.position?.start.offset)}
            />
          ),
          h3: ({ node, ...props }) => (
            <h3
              {...props}
              {...getHeadingAnchor(node?.position?.start.offset)}
            />
          ),
          p: ({ node, children }) => {
            const image = node?.children.length === 1 ? node.children[0] : null;
            if (
              image?.type === "element" &&
              image.tagName === "img" &&
              typeof image.properties.src === "string" &&
              isSafeImageSource(image.properties.src)
            ) {
              const alt = image.properties.alt;
              return (
                <figure>
                  {children}
                  {typeof alt === "string" && alt ? (
                    <figcaption>{alt}</figcaption>
                  ) : null}
                </figure>
              );
            }
            return <p>{children}</p>;
          },
          a: ({
            href,
            children,
            id,
            title,
            "aria-label": ariaLabel,
            "aria-describedby": ariaDescribedBy,
          }) => {
            const external = /^https?:\/\//.test(href ?? "");
            return (
              <a
                href={href}
                id={id}
                title={title}
                aria-label={ariaLabel}
                aria-describedby={ariaDescribedBy}
                target={external ? "_blank" : undefined}
                rel={external ? "noreferrer" : undefined}
              >
                {children}
              </a>
            );
          },
          img: ({ src, alt, title }) => {
            if (typeof src !== "string" || !isSafeImageSource(src)) return null;
            const width = getImageWidth(title);
            return (
              // Markdown images can have external URLs and unknown dimensions.
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={src}
                alt={alt ?? ""}
                title={width ? undefined : title}
                loading="lazy"
                decoding="async"
                style={width ? { width } : undefined}
              />
            );
          },
          pre: ({ children }) => <pre tabIndex={0}>{children}</pre>,
          table: ({ children }) => (
            <div
              className={styles.tableScroll}
              role="region"
              aria-label="表格"
              tabIndex={0}
            >
              <table>{children}</table>
            </div>
          ),
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}
