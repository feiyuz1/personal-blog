"use client";

import { useEffect, useState, type MouseEvent } from "react";

import type { ArticleOutlineSection } from "./article-outline";

function closeMobileContents(event: MouseEvent<HTMLAnchorElement>) {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.currentTarget.closest("details")?.removeAttribute("open");
}

export function ArticleTableOfContents({
  sections,
}: {
  sections: ArticleOutlineSection[];
}) {
  const [activeId, setActiveId] = useState<string | null>(null);

  useEffect(() => {
    const headings = sections
      .flatMap((section) => [section, ...section.children])
      .map(({ id }) => document.getElementById(id))
      .filter((heading) => heading !== null);
    if (headings.length === 0) return;

    let frame: number | undefined;

    function updateActiveHeading() {
      frame = undefined;
      const offset = Number.parseFloat(
        getComputedStyle(headings[0]).scrollMarginTop,
      );
      let current: HTMLElement | undefined;
      for (const heading of headings) {
        if (heading.getBoundingClientRect().top > offset + 2) break;
        current = heading;
      }
      setActiveId(current?.id ?? null);
    }

    function scheduleUpdate() {
      frame ??= requestAnimationFrame(updateActiveHeading);
    }

    scheduleUpdate();
    window.addEventListener("scroll", scheduleUpdate, { passive: true });
    window.addEventListener("resize", scheduleUpdate);

    return () => {
      window.removeEventListener("scroll", scheduleUpdate);
      window.removeEventListener("resize", scheduleUpdate);
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, [sections]);

  function renderLink(id: string, title: string, nested = false) {
    return (
      <a
        href={`#${encodeURIComponent(id)}`}
        aria-current={id === activeId ? "location" : undefined}
        onClick={closeMobileContents}
        className={`block rounded-md px-2.5 py-1.5 leading-5 wrap-anywhere transition-colors hover:bg-emerald-50 hover:text-emerald-900 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-emerald-700 aria-[current=location]:bg-emerald-100/80 aria-[current=location]:text-emerald-950 ${nested ? "text-slate-600" : "font-medium text-slate-800"}`}
      >
        {title}
      </a>
    );
  }

  const navigation = (
    <nav aria-label="文章目录">
      <ul className="space-y-1 text-sm" role="list">
        {sections.map(({ id, title, children }) => (
          <li key={id}>
            {renderLink(id, title)}
            {children.length > 0 && (
              <ul
                className="mt-1 ml-3 space-y-1 border-l border-emerald-900/15 pl-2"
                role="list"
              >
                {children.map((child) => (
                  <li key={child.id}>
                    {renderLink(child.id, child.title, true)}
                  </li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ul>
    </nav>
  );

  return (
    <>
      <aside className="sticky top-[var(--article-anchor-offset)] hidden w-48 shrink-0 self-start rounded-2xl border border-emerald-900/10 bg-white/70 p-3 lg:block xl:w-52">
        <p className="px-2.5 pt-1 pb-2.5 text-sm font-semibold text-slate-900">
          本文目录
        </p>
        <div className="max-h-[calc(100dvh-var(--article-anchor-offset)-4.5rem)] overflow-y-auto overscroll-contain">
          {navigation}
        </div>
      </aside>
      <details className="group rounded-xl border border-emerald-900/10 bg-white/70 lg:hidden">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-3 rounded-xl px-4 py-3 text-sm font-semibold text-slate-900 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-emerald-700 [&::-webkit-details-marker]:hidden">
          本文目录
          <svg
            aria-hidden="true"
            viewBox="0 0 16 16"
            fill="none"
            className="size-4 text-emerald-800 transition-transform group-open:rotate-180"
          >
            <path
              d="m4 6 4 4 4-4"
              stroke="currentColor"
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth="1.5"
            />
          </svg>
        </summary>
        <div className="max-h-[50dvh] overflow-y-auto overscroll-contain px-3 pb-3">
          {navigation}
        </div>
      </details>
    </>
  );
}
