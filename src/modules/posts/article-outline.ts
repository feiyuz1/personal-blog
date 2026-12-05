import { toString } from "mdast-util-to-string";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";

type ArticleHeading = { id: string; title: string };

export type ArticleOutlineSection = ArticleHeading & {
  children: ArticleHeading[];
};

const markdown = unified().use(remarkParse).use(remarkGfm);

export function getArticleOutline(content: string) {
  const headingIds = new Map<number, string>();
  const usedIds = new Set<string>();
  const sections: ArticleOutlineSection[] = [];
  let currentSection: ArticleOutlineSection | undefined;

  for (const node of markdown.parse(content).children) {
    if (node.type !== "heading" || (node.depth !== 2 && node.depth !== 3)) {
      continue;
    }

    const offset = node.position?.start.offset;
    const title = toString(node).replace(/\s+/g, " ").trim();
    if (offset === undefined || !title) continue;

    const slug = title
      .normalize("NFC")
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}]+/gu, "-")
      .replace(/^-|-$/g, "");
    const baseId = `section-${slug || "heading"}`;
    let id = baseId;
    for (let suffix = 2; usedIds.has(id); suffix++) {
      id = `${baseId}-${suffix}`;
    }
    usedIds.add(id);
    headingIds.set(offset, id);

    if (node.depth === 2) {
      currentSection = { id, title, children: [] };
      sections.push(currentSection);
    } else if (currentSection) {
      currentSection.children.push({ id, title });
    } else {
      sections.push({ id, title, children: [] });
    }
  }

  return { headingIds, sections };
}
