import { toString } from "mdast-util-to-string";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";

export type ArticleOutlineSection = {
  id: string;
  title: string;
  children: ArticleOutlineSection[];
};

const markdown = unified().use(remarkParse).use(remarkGfm);

export function getArticleOutline(content: string) {
  const headingIds = new Map<number, string>();
  const usedIds = new Set<string>();
  const sections: ArticleOutlineSection[] = [];
  const parents: { depth: number; section: ArticleOutlineSection }[] = [];

  for (const node of markdown.parse(content).children) {
    if (node.type !== "heading" || node.depth > 3) {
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
    // Keep existing section anchors stable when a first-level heading shares their text.
    const prefix = node.depth === 1 ? "chapter" : "section";
    const baseId = `${prefix}-${slug || "heading"}`;
    let id = baseId;
    for (let suffix = 2; usedIds.has(id); suffix++) {
      id = `${baseId}-${suffix}`;
    }
    usedIds.add(id);
    headingIds.set(offset, id);

    while (parents.length && parents[parents.length - 1].depth >= node.depth) {
      parents.pop();
    }
    const siblings = parents.at(-1)?.section.children ?? sections;
    const section = { id, title, children: [] };
    siblings.push(section);
    parents.push({ depth: node.depth, section });
  }

  return { headingIds, sections };
}
