"use client";

import type { MDEditorProps, RefMDEditor } from "@uiw/react-md-editor";
import {
  getCommands,
  getExtraCommands,
} from "@uiw/react-md-editor/commands-cn";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  type RefAttributes,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";

import { AdminShell } from "@/components/admin/admin-shell";
import { MarkdownContent } from "@/components/content/markdown-content";
import type { ApiResponse } from "@/types/api";

const MarkdownEditor = dynamic<MDEditorProps & RefAttributes<RefMDEditor>>(
  () => import("@uiw/react-md-editor"),
  {
    ssr: false,
    loading: () => (
      <p
        role="status"
        className="grid min-h-[320px] place-items-center rounded-xl border border-slate-200 text-sm text-slate-500"
      >
        正在加载 Markdown 编辑器…
      </p>
    ),
  },
);

const editorCommands = getCommands();
const previewLabels: Record<string, string> = {
  edit: "仅编辑",
  live: "分屏预览",
  preview: "仅预览",
};
const editorExtraCommands = getExtraCommands().map((command) => {
  const label = previewLabels[command.name ?? ""];
  return label
    ? {
        ...command,
        buttonProps: {
          ...command.buttonProps,
          title: label,
          "aria-label": label,
        },
      }
    : command;
});

const editorComponents: MDEditorProps["components"] = {
  preview: (content) =>
    content.trim() ? (
      <MarkdownContent content={content} />
    ) : (
      <p className="py-16 text-center text-sm text-slate-400">
        开始输入 Markdown 后在这里预览效果。
      </p>
    ),
};

interface PostFormData {
  title: string;
  slug: string;
  summary: string;
  content: string;
  readingTime: string;
  categoryId: number | "";
  isTop: boolean;
  status: "DRAFT" | "PUBLISHED" | "OFFLINE";
  tagSlugs: string[];
}

interface CategoryOption {
  id: string;
  name: string;
  slug: string;
}

interface TagOption {
  name: string;
  slug: string;
}

interface AdminCategoryRow {
  id: string;
  values: {
    name: string;
    slug: string;
  };
}

interface MediaRow {
  id: string;
  values: {
    fileName: string;
    type: string;
    size: string;
    url: string;
    createdAt: string;
  };
}

interface MediaListResponse {
  rows: MediaRow[];
  total: number;
  page: number;
  pageSize: number;
}

interface PostEditorRecord {
  title: string;
  slug: string;
  summary: string;
  content: string;
  readingTime: string;
  categoryId: string | null;
  isTop: boolean;
  status: "DRAFT" | "PUBLISHED" | "OFFLINE";
  tagSlugs: string[];
}

const defaultForm: PostFormData = {
  title: "",
  slug: "",
  summary: "",
  content: "",
  readingTime: "5 min",
  categoryId: "",
  isTop: false,
  status: "PUBLISHED",
  tagSlugs: [],
};

export function AdminPostEditorPage({ editId }: { editId?: string }) {
  const router = useRouter();
  const [form, setForm] = useState<PostFormData>({ ...defaultForm });
  const [categories, setCategories] = useState<CategoryOption[]>([]);
  const [tags, setTags] = useState<TagOption[]>([]);
  const [loaded, setLoaded] = useState(!editId);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);
  const [mediaRows, setMediaRows] = useState<MediaRow[]>([]);
  const [imageSize, setImageSize] = useState("100%");
  const markdownEditorRef = useRef<RefMDEditor>(null);
  const lastTextareaRef = useRef<HTMLTextAreaElement>(null);
  const contentSelectionRef = useRef({ start: 0, end: 0 });

  const attachMarkdownEditor = useCallback((editor: RefMDEditor | null) => {
    markdownEditorRef.current = editor;
    const textarea = editor?.textarea;
    if (!textarea?.isConnected || textarea === lastTextareaRef.current) return;

    // UIW remounts the textarea when leaving preview-only mode.
    if (lastTextareaRef.current) {
      const { start, end } = contentSelectionRef.current;
      textarea.setSelectionRange(start, end);
    }
    lastTextareaRef.current = textarea;
  }, []);

  useEffect(() => {
    let cancelled = false;

    fetch("/api/admin/categories")
      .then((response) => response.json())
      .then((data: ApiResponse<AdminCategoryRow[]>) => {
        if (cancelled || !Array.isArray(data.data)) return;

        setCategories(
          data.data.map((row) => ({
            id: row.id,
            name: row.values.name,
            slug: row.values.slug,
          })),
        );
      })
      .catch(() => {});

    fetch("/api/tags")
      .then((response) => response.json())
      .then((data: ApiResponse<TagOption[]>) => {
        if (cancelled || !Array.isArray(data.data)) return;
        setTags(data.data);
      })
      .catch(() => {});

    fetch("/api/admin/media?page=1&pageSize=100")
      .then((response) => response.json())
      .then((data: ApiResponse<MediaListResponse>) => {
        if (!cancelled && Array.isArray(data.data?.rows)) {
          setMediaRows(
            data.data.rows.filter((row) =>
              row.values.type.startsWith("image/"),
            ),
          );
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!editId) return;

    let cancelled = false;

    (async () => {
      try {
        const response = await fetch(`/api/admin/posts/${editId}`);
        const data = (await response.json()) as ApiResponse<PostEditorRecord>;

        if (!cancelled && response.ok && data.code === 0 && data.data) {
          const post = data.data;
          setForm({
            title: post.title ?? "",
            slug: post.slug ?? "",
            summary: post.summary ?? "",
            content: post.content ?? "",
            readingTime: post.readingTime ?? "5 min",
            categoryId: post.categoryId ? Number(post.categoryId) : "",
            isTop: Boolean(post.isTop),
            status: post.status ?? "DRAFT",
            tagSlugs: post.tagSlugs ?? [],
          });
        }
      } catch {
        if (!cancelled) {
          setMessage({ type: "error", text: "加载文章失败" });
        }
      } finally {
        if (!cancelled) {
          setLoaded(true);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [editId]);

  const updateField = useCallback(
    <K extends keyof PostFormData>(field: K, value: PostFormData[K]) => {
      setForm((current) => ({ ...current, [field]: value }));
      setMessage(null);
    },
    [],
  );

  function generateSlug(title: string) {
    return title
      .toLowerCase()
      .trim()
      .replace(/[\s_]+/g, "-")
      .replace(/[^\w\u4e00-\u9fff-]/g, "")
      .replace(/-+/g, "-")
      .replace(/^-|-$/g, "");
  }

  function handleTitleBlur() {
    if (!form.slug) {
      updateField("slug", generateSlug(form.title));
    }
  }

  function toggleTag(tagSlug: string) {
    setForm((current) => ({
      ...current,
      tagSlugs: current.tagSlugs.includes(tagSlug)
        ? current.tagSlugs.filter((slug) => slug !== tagSlug)
        : [...current.tagSlugs, tagSlug],
    }));
  }

  function rememberSelection(input: HTMLTextAreaElement) {
    contentSelectionRef.current = {
      start: input.selectionStart,
      end: input.selectionEnd,
    };
  }

  function insertMedia(url: string, fileName: string) {
    const editor = markdownEditorRef.current;
    if (editor?.textarea?.isConnected) rememberSelection(editor.textarea);

    const sizeTitle = imageSize === "100%" ? "" : ` "width=${imageSize}"`;
    const altText = fileName.replace(/[\\[\]]/g, "\\$&");
    const markdown = `![${altText}](${url}${sizeTitle})`;
    const { start, end } = contentSelectionRef.current;
    const source = form.content.replace(/\r\n?/g, "\n");
    const before = source.slice(0, start);
    const after = source.slice(end);
    const prefix = before && !before.endsWith("\n") ? "\n\n" : "";
    const suffix = after && !after.startsWith("\n") ? "\n" : "";
    const content = `${before}${prefix}${markdown}${suffix}${after}`;
    const cursor = before.length + prefix.length + markdown.length;

    updateField("content", content);
    contentSelectionRef.current = { start: cursor, end: cursor };
    if (editor?.preview === "preview") {
      editor.dispatch?.({ preview: "edit" });
    }
    requestAnimationFrame(() => {
      const input =
        markdownEditorRef.current?.container?.querySelector("textarea");
      input?.focus();
      input?.setSelectionRange(cursor, cursor);
    });
    setMessage({ type: "success", text: "图片已插入当前光标位置" });
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setMessage(null);
    setSaving(true);

    try {
      const payload: Record<string, unknown> = {
        title: form.title,
        slug: form.slug,
        summary: form.summary,
        content: form.content,
        readingTime: form.readingTime,
        isTop: form.isTop,
        status: form.status,
        tagSlugs: form.tagSlugs,
      };

      // 显式传 null，编辑已有文章时才能解除原分类关联。
      payload.categoryId = form.categoryId || null;

      const url = editId ? `/api/admin/posts/${editId}` : "/api/admin/posts";
      const method = editId ? "PUT" : "POST";

      const response = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await response.json();

      if (response.ok && data.code === 0) {
        setMessage({
          type: "success",
          text: editId ? "文章已更新" : "文章已创建",
        });
        if (!editId) {
          setTimeout(() => router.push("/admin/posts"), 1000);
        }
      } else {
        setMessage({ type: "error", text: data.message ?? "保存失败" });
      }
    } catch {
      setMessage({ type: "error", text: "网络错误，请重试" });
    } finally {
      setSaving(false);
    }
  }

  const isLoading = Boolean(editId) && !loaded;

  return (
    <AdminShell
      title={editId ? "编辑文章" : "新建文章"}
      description="填写文章标题、内容、分类和标签。可在编辑器中切换预览并检查正文排版。"
    >
      {isLoading ? (
        <div className="rounded-2xl border border-slate-100 bg-white/80 p-6 text-sm text-slate-500">
          正在加载文章...
        </div>
      ) : null}

      <div className="flex items-center justify-between rounded-xl border border-black/5 bg-white/80 px-4 py-3">
        <div className="flex items-center gap-3">
          <span className="text-xs text-slate-400">状态</span>
          <select
            className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm focus:border-emerald-500 focus:outline-none"
            value={form.status}
            onChange={(e) =>
              updateField("status", e.target.value as PostFormData["status"])
            }
          >
            <option value="DRAFT">草稿</option>
            <option value="PUBLISHED">发布</option>
            <option value="OFFLINE">下线</option>
          </select>

          <label
            className="flex items-center gap-2 text-sm text-slate-600"
            title="勾选后，文章会显示在首页的“推荐文章”区域"
          >
            <input
              type="checkbox"
              checked={form.isTop}
              onChange={(e) => updateField("isTop", e.target.checked)}
              className="h-4 w-4 rounded border-slate-300"
            />
            首页精华文章
          </label>
        </div>
        <div className="flex gap-2">
          <button
            type="submit"
            onClick={handleSubmit}
            disabled={saving || isLoading}
            className="rounded-full bg-emerald-700 px-5 py-2 text-sm font-medium text-white hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {saving ? "保存中..." : editId ? "更新文章" : "发布文章"}
          </button>
          <Link
            href="/admin/posts"
            className="rounded-full border border-slate-200 px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-50"
          >
            取消返回
          </Link>
        </div>
      </div>

      {message ? (
        <div
          className={`rounded-xl px-4 py-3 text-sm ${
            message.type === "success"
              ? "bg-emerald-50 text-emerald-800"
              : "bg-red-50 text-red-700"
          }`}
        >
          {message.text}
        </div>
      ) : null}

      <form onSubmit={handleSubmit} className="space-y-6">
        <div className="grid gap-6 md:grid-cols-2">
          <label className="space-y-2">
            <span className="text-sm font-medium text-slate-700">
              标题 <span className="text-red-400">*</span>
            </span>
            <input
              className="w-full rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none"
              placeholder="输入文章标题..."
              value={form.title}
              onChange={(e) => updateField("title", e.target.value)}
              onBlur={handleTitleBlur}
              required
            />
          </label>
          <label className="space-y-2">
            <span className="text-sm font-medium text-slate-700">URL Slug</span>
            <input
              className="w-full rounded-xl border border-slate-200 bg-white px-4 py-3 font-mono text-sm placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none"
              placeholder="url-friendly-slug"
              value={form.slug}
              onChange={(e) => updateField("slug", e.target.value)}
              required
            />
          </label>
        </div>

        <div className="grid gap-6 md:grid-cols-[2fr_1fr]">
          <label className="space-y-2">
            <span className="text-sm font-medium text-slate-700">摘要</span>
            <textarea
              className="min-h-24 w-full resize-y rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none"
              placeholder="简短描述文章内容，用于列表展示和 SEO。"
              value={form.summary}
              onChange={(e) => updateField("summary", e.target.value)}
            />
          </label>
          <label className="space-y-2">
            <span className="text-sm font-medium text-slate-700">阅读时长</span>
            <input
              className="w-full rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none"
              placeholder="8 min"
              value={form.readingTime}
              onChange={(e) => updateField("readingTime", e.target.value)}
            />
          </label>
        </div>

        <div className="grid gap-6 md:grid-cols-2">
          <label className="space-y-2">
            <span className="text-sm font-medium text-slate-700">分类</span>
            <select
              className="w-full rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm focus:border-emerald-500 focus:outline-none"
              value={form.categoryId === "" ? "" : String(form.categoryId)}
              onChange={(e) =>
                updateField(
                  "categoryId",
                  e.target.value ? Number(e.target.value) : "",
                )
              }
            >
              <option value="">不选择</option>
              {categories.map((category) => (
                <option key={category.id} value={category.id}>
                  {category.name}
                </option>
              ))}
            </select>
          </label>

          <label className="space-y-2">
            <span className="text-sm font-medium text-slate-700">标签</span>
            <div className="flex flex-wrap gap-2">
              {tags.map((tag) => (
                <button
                  key={tag.slug}
                  type="button"
                  onClick={() => toggleTag(tag.slug)}
                  className={`rounded-full border px-3 py-1 text-xs font-medium transition ${
                    form.tagSlugs.includes(tag.slug)
                      ? "border-emerald-500 bg-emerald-50 text-emerald-700"
                      : "border-slate-200 bg-white text-slate-600 hover:border-slate-400"
                  }`}
                >
                  {tag.name}
                </button>
              ))}
            </div>
            {form.tagSlugs.length > 0 ? (
              <p className="mt-1 text-xs text-slate-400">
                已选：{form.tagSlugs.join(", ")}
              </p>
            ) : null}
          </label>
        </div>

        <section className="min-w-0 space-y-2">
          <div className="text-sm font-medium text-slate-700">
            <label htmlFor="post-content">正文内容</label>{" "}
            <span className="font-normal text-slate-400">(Markdown)</span>
          </div>
          {mediaRows.length > 0 ? (
            <div className="flex flex-wrap items-center gap-3 rounded-xl border border-emerald-100 bg-emerald-50/60 px-3 py-2">
              <select
                aria-label="从媒体库选择图片"
                defaultValue=""
                onChange={(event) => {
                  const selected = mediaRows.find(
                    (row) => row.id === event.target.value,
                  );
                  if (selected)
                    insertMedia(selected.values.url, selected.values.fileName);
                  event.target.value = "";
                }}
                className="min-w-56 rounded-lg border border-emerald-200 bg-white px-3 py-1.5 text-sm text-slate-700 focus:border-emerald-500 focus:outline-none"
              >
                <option value="">从媒体库选择图片并插入...</option>
                {mediaRows.map((row) => (
                  <option key={row.id} value={row.id}>
                    {row.values.fileName}
                  </option>
                ))}
              </select>
              <label className="flex items-center gap-2 text-xs text-slate-600">
                图片宽度
                <select
                  value={imageSize}
                  onChange={(event) => setImageSize(event.target.value)}
                  className="rounded-lg border border-emerald-200 bg-white px-2 py-1 text-xs text-slate-700 focus:border-emerald-500 focus:outline-none"
                >
                  <option value="100%">自适应（100%）</option>
                  <option value="75%">75%</option>
                  <option value="50%">50%</option>
                  <option value="25%">25%</option>
                  <option value="640px">640px</option>
                </select>
              </label>
              <Link
                href="/admin/media"
                className="text-xs font-medium text-emerald-700 hover:underline"
              >
                查看和管理图片
              </Link>
            </div>
          ) : (
            <p className="text-xs text-slate-400">
              媒体库暂无图片，先去{" "}
              <Link
                href="/admin/media"
                className="text-emerald-700 hover:underline"
              >
                上传图片
              </Link>
              。
            </p>
          )}
          <MarkdownEditor
            ref={attachMarkdownEditor}
            id="post-content"
            data-color-mode="light"
            placeholder={"# 标题\n\n## 第一段\n\n写点东西…"}
            height={400}
            minHeight={240}
            preview="edit"
            overflow={false}
            defaultTabEnable
            commands={editorCommands}
            extraCommands={editorExtraCommands}
            components={editorComponents}
            value={form.content}
            textareaProps={{
              onBlur: (event) => rememberSelection(event.currentTarget),
              onSelect: (event) => rememberSelection(event.currentTarget),
            }}
            onChange={(content, event) => {
              if (event) rememberSelection(event.target);
              updateField("content", content);
            }}
          />
        </section>
      </form>
    </AdminShell>
  );
}
