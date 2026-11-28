import Link from "next/link";
import { Suspense } from "react";

import { ReaderAuthStatus } from "@/components/site/reader-auth-status";
import {
  getGitHubReaderConfig,
  getReaderSession,
} from "@/lib/auth/reader-session";
import type { SiteConfig } from "@/types/content";

const hiddenFooterLinks = new Set([
  "https://github.com/",
  "/api/rss",
  "/admin",
]);

export async function SiteFooter({ config }: { config: SiteConfig }) {
  const links = config.footerLinks.filter(
    (item) => !hiddenFooterLinks.has(item.href),
  );
  const readerAuthEnabled = Boolean(getGitHubReaderConfig());
  const reader = readerAuthEnabled ? await getReaderSession() : null;

  return (
    <footer className="border-t border-black/5 bg-white/60">
      <div className="mx-auto grid w-full max-w-6xl gap-6 px-6 py-10 md:grid-cols-[1fr_auto] md:px-10">
        <div className="space-y-2">
          <p className="text-base font-semibold text-slate-900">
            {config.title}
          </p>
          <p className="max-w-2xl text-sm leading-7 text-slate-600">
            {config.description}
          </p>
        </div>
        {(links.length > 0 || readerAuthEnabled) && (
          <div className="space-y-3 text-sm text-slate-700">
            {links.length > 0 && (
              <div className="flex flex-wrap items-start gap-4">
                {links.map((item) => (
                  <Link key={item.href} href={item.href}>
                    {item.label}
                  </Link>
                ))}
              </div>
            )}
            {readerAuthEnabled && (
              <div id="reader-account" className="space-y-1">
                <form
                  action={
                    reader
                      ? "/api/auth/github/logout"
                      : "/api/auth/github/start"
                  }
                  method="post"
                  className="flex flex-wrap items-center gap-x-3 gap-y-1"
                >
                  {reader && <span>已通过 GitHub 登录 @{reader.username}</span>}
                  <button
                    type="submit"
                    className="cursor-pointer font-medium underline underline-offset-4"
                  >
                    {reader ? "退出读者登录" : "使用 GitHub 登录"}
                  </button>
                </form>
                {!reader && (
                  <p className="max-w-xs text-xs leading-5 text-slate-600">
                    登录后，本站会将浏览记录与你的 GitHub 用户名关联。
                  </p>
                )}
                <Suspense fallback={null}>
                  <ReaderAuthStatus />
                </Suspense>
              </div>
            )}
          </div>
        )}
      </div>
    </footer>
  );
}
