"use client";

import { group } from "@uiw/react-md-editor/commands-cn";
import Link from "next/link";
import { createContext, useContext, useState } from "react";

export interface MediaRow {
  id: string;
  values: {
    fileName: string;
    type: string;
    url: string;
  };
}

export const PostMediaMenuContext = createContext<{
  rows: MediaRow[];
  onInsert: (url: string, fileName: string, width: string) => void;
} | null>(null);

function PostMediaMenu({ close }: { close: () => void }) {
  const media = useContext(PostMediaMenuContext);
  const [imageWidth, setImageWidth] = useState("100%");
  if (!media) return null;

  const selectClassName =
    "block w-full min-w-0 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-sm text-slate-800 focus:border-emerald-500 focus:outline-none";

  return (
    <div
      id="post-media-menu-panel"
      role="dialog"
      aria-label="媒体库"
      className="grid grid-cols-1 gap-3 p-3 text-sm text-slate-700"
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        close();
        event.currentTarget.closest("li")?.querySelector("button")?.focus();
      }}
    >
      {media.rows.length > 0 ? (
        <>
          <label className="grid gap-1">
            图片宽度
            <select
              value={imageWidth}
              onChange={(event) => setImageWidth(event.target.value)}
              className={selectClassName}
            >
              <option value="100%">自适应（100%）</option>
              <option value="75%">75%</option>
              <option value="50%">50%</option>
              <option value="25%">25%</option>
              <option value="640px">640px</option>
            </select>
          </label>
          <label className="grid gap-1">
            从媒体库选择图片
            <select
              value=""
              onChange={(event) => {
                const row = media.rows.find(
                  (item) => item.id === event.target.value,
                );
                if (!row) return;
                media.onInsert(row.values.url, row.values.fileName, imageWidth);
                close();
              }}
              className={selectClassName}
            >
              <option value="">选择图片后插入正文…</option>
              {media.rows.map((row) => (
                <option key={row.id} value={row.id}>
                  {row.values.fileName}
                </option>
              ))}
            </select>
          </label>
        </>
      ) : (
        <p className="text-slate-500">媒体库暂无图片</p>
      )}
      <Link
        href="/admin/media"
        className="justify-self-start font-medium text-emerald-700 hover:underline"
      >
        查看和管理图片
      </Link>
    </div>
  );
}

export const postMediaCommand = group(undefined, {
  children: ({ close }) => <PostMediaMenu close={close} />,
  name: "media-library",
  groupName: "media-library",
  icon: <span className="text-xs">媒体库</span>,
  liProps: { id: "post-media-toolbar" },
  buttonProps: {
    title: "媒体库",
    "aria-label": "媒体库",
    "aria-haspopup": "dialog",
    "aria-controls": "post-media-menu-panel",
    // Choosing an image from preview mode returns the user to editing.
    disabled: false,
  },
});
