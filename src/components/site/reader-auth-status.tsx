"use client";

import { useSearchParams } from "next/navigation";

export function ReaderAuthStatus() {
  const result = useSearchParams().get("reader_auth");
  const message =
    result === "cancelled"
      ? "已取消 GitHub 登录。"
      : result === "expired"
        ? "GitHub 登录请求已失效，请重新登录。"
        : result === "failed"
          ? "GitHub 登录暂时失败，请稍后重试。"
          : null;

  return message ? (
    <p role="status" className="text-sm text-slate-700">
      {message}
    </p>
  ) : null;
}
