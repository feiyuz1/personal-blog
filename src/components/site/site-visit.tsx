"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import type { ApiResponse } from "@/types/api";

type VisitProps =
  | { postId?: never; initialCount?: never }
  | { postId: string; initialCount: number };

async function sendVisit(postId?: string) {
  const response = await fetch("/api/visits", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ postId }),
    keepalive: true,
  });
  if (!response.ok) return null;

  const { data } = (await response.json()) as ApiResponse<{
    articleViewCount: number | null;
  }>;
  return data?.articleViewCount ?? null;
}

const numberFormat = new Intl.NumberFormat("zh-CN");

export function SiteVisit({ postId, initialCount }: VisitProps) {
  const pathname = usePathname();
  const [count, setCount] = useState(initialCount);
  const visit = useRef<{
    pathname: string;
    postId?: string;
    result: Promise<number | null>;
  } | null>(null);

  useEffect(() => {
    // React 开发模式会重新运行 effect，同一次页面访问沿用已有请求。
    if (
      visit.current?.pathname !== pathname ||
      visit.current.postId !== postId
    ) {
      visit.current = {
        pathname,
        postId,
        result: sendVisit(postId).catch(() => null),
      };
    }

    let active = true;
    void visit.current.result.then((viewCount) => {
      if (active && viewCount !== null) setCount(viewCount);
    });
    return () => {
      active = false;
    };
  }, [pathname, postId]);

  if (count === undefined) return null;
  return <span>浏览 {numberFormat.format(count)} 次</span>;
}
