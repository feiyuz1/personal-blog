"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { MAX_VISIBLE_SECONDS } from "@/lib/analytics/limits";
import type { ApiResponse } from "@/types/api";

type VisitProps =
  | { postId?: never; initialCount?: never }
  | { postId: string; initialCount: number };

type VisitResult = { articleViewCount: number | null; visitId: string | null };

let documentVisitStarted = false;
const CHECKPOINT_MS = 15_000;

async function sendVisit(pathname: string, postId?: string) {
  const query = new URLSearchParams(window.location.search);
  const referrer = documentVisitStarted
    ? undefined
    : document.referrer.slice(0, 2048);
  documentVisitStarted = true;

  const response = await fetch("/api/visits", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      postId,
      path: postId ? undefined : pathname,
      referrer,
      utmSource: query.get("utm_source")?.slice(0, 100),
      utmMedium: query.get("utm_medium")?.slice(0, 100),
      utmCampaign: query.get("utm_campaign")?.slice(0, 100),
    }),
    keepalive: true,
  });
  if (!response.ok) return null;

  const { data } = (await response.json()) as ApiResponse<VisitResult>;
  return data ?? null;
}

function trackReading(
  pending: Promise<VisitResult | null>,
  article: Element | null,
) {
  let visibleSince =
    document.visibilityState === "visible" ? performance.now() : null;
  let elapsedMs = 0;
  let maxScrollPercent = 0;
  let lastSeconds = 0;
  let lastScrollPercent = 0;
  let scrollFrame = 0;

  function measureScroll() {
    if (!article || visibleSince === null) return;

    const { top, bottom, height } = article.getBoundingClientRect();
    if (height <= 0) return;
    const viewportBottom = window.innerHeight;
    // 浏览器按像素滚动时，正文底部可能比视口边缘多出不到一个像素。
    const depth =
      bottom <= viewportBottom + 1
        ? 100
        : Math.floor(((viewportBottom - top) / height) * 100);
    maxScrollPercent = Math.max(maxScrollPercent, depth);
  }

  function report() {
    measureScroll();
    const openMs = visibleSince === null ? 0 : performance.now() - visibleSince;
    const visibleSeconds = Math.min(
      MAX_VISIBLE_SECONDS,
      Math.floor((elapsedMs + openMs) / 1_000),
    );
    if (
      visibleSeconds === lastSeconds &&
      maxScrollPercent === lastScrollPercent
    )
      return;

    lastSeconds = visibleSeconds;
    lastScrollPercent = maxScrollPercent;
    const reading = { visibleSeconds, maxScrollPercent };
    void pending
      .then((visit) => {
        if (!visit?.visitId) return;
        return fetch("/api/visits", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ visitId: visit.visitId, ...reading }),
          keepalive: true,
        });
      })
      .catch(() => {});
  }

  function onVisibilityChange() {
    const now = performance.now();
    if (document.visibilityState === "visible") {
      visibleSince ??= now;
      measureScroll();
    } else if (visibleSince !== null) {
      measureScroll();
      elapsedMs += now - visibleSince;
      visibleSince = null;
      report();
    }
  }

  function onScroll() {
    if (!scrollFrame)
      scrollFrame = window.requestAnimationFrame(() => {
        scrollFrame = 0;
        measureScroll();
      });
  }

  measureScroll();
  if (article) {
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
  }
  document.addEventListener("visibilitychange", onVisibilityChange);
  window.addEventListener("pagehide", report);
  const checkpoint = window.setInterval(report, CHECKPOINT_MS);

  return () => {
    report();
    window.clearInterval(checkpoint);
    if (article) {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      window.cancelAnimationFrame(scrollFrame);
    }
    document.removeEventListener("visibilitychange", onVisibilityChange);
    window.removeEventListener("pagehide", report);
  };
}

const numberFormat = new Intl.NumberFormat("zh-CN");

export function SiteVisit({ postId, initialCount }: VisitProps) {
  const pathname = usePathname();
  const [count, setCount] = useState(initialCount);
  const visit = useRef<{
    pathname: string;
    postId?: string;
    result: Promise<VisitResult | null>;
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
        result: sendVisit(pathname, postId).catch(() => null),
      };
    }

    let active = true;
    const result = visit.current.result;
    const stopTracking = trackReading(
      result,
      postId ? document.querySelector("[data-analytics-article]") : null,
    );
    void result.then((record) => {
      if (active && record?.articleViewCount != null)
        setCount(record.articleViewCount);
    });
    return () => {
      active = false;
      stopTracking();
    };
  }, [pathname, postId]);

  if (count === undefined) return null;
  return <span>浏览 {numberFormat.format(count)} 次</span>;
}
