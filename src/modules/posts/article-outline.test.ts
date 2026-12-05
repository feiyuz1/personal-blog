import assert from "node:assert/strict";
import test from "node:test";

import { getArticleOutline } from "./article-outline";

test("uses rendered Markdown headings and keeps the outline two levels deep", () => {
  const content = [
    "# 文章标题",
    "### 开场",
    "```md",
    "## 代码示例里的标题",
    "```",
    "> ## 引用里的标题",
    "## **安装** [指南](/docs)",
    "### 使用 `npm`",
    "#### 具体参数",
    "常见问题",
    "--------",
  ].join("\n");
  const { sections, headingIds } = getArticleOutline(content);

  assert.deepEqual(sections, [
    { id: "section-开场", title: "开场", children: [] },
    {
      id: "section-安装-指南",
      title: "安装 指南",
      children: [{ id: "section-使用-npm", title: "使用 npm" }],
    },
    { id: "section-常见问题", title: "常见问题", children: [] },
  ]);
  assert.deepEqual(
    [...headingIds],
    [
      [content.indexOf("### 开场"), "section-开场"],
      [content.indexOf("## **安装**"), "section-安装-指南"],
      [content.indexOf("### 使用"), "section-使用-npm"],
      [content.indexOf("常见问题"), "section-常见问题"],
    ],
  );
});

test("gives repeated headings distinct anchors even when a suffix is taken", () => {
  const { headingIds } = getArticleOutline("## 标题\n### 标题-2\n## 标题！");

  assert.deepEqual(
    [...headingIds.values()],
    ["section-标题", "section-标题-2", "section-标题-3"],
  );
});

test("omits the directory when the body has no eligible headings", () => {
  const { sections } = getArticleOutline("普通正文\n\n#### 备注");

  assert.deepEqual(sections, []);
});
