import { NextResponse } from "next/server";
import { z } from "zod";

import {
  isGitHubUsername,
  type GitHubReaderConfig,
  type ReaderSession,
} from "@/lib/auth/reader-session";
import { verifySameOrigin } from "@/lib/request-origin";

const githubToken = z.object({
  access_token: z.string().min(1),
  token_type: z.literal("bearer"),
});

const githubProfile = z.object({
  id: z.number().int().positive(),
  login: z.string().refine(isGitHubUsername),
});

type LoginError = "cancelled" | "expired" | "failed";

export function isReaderAuthOrigin(
  request: Request,
  config: GitHubReaderConfig,
) {
  return (
    verifySameOrigin(request) && request.headers.get("origin") === config.origin
  );
}

export function readerReturnUrl(
  config: GitHubReaderConfig,
  raw: string | null,
) {
  const url = raw && raw.length <= 1500 ? URL.parse(raw) : null;
  if (
    !url ||
    url.origin !== config.origin ||
    url.username ||
    url.password ||
    /^\/(?:admin|api)(?:\/|$)/i.test(url.pathname)
  ) {
    return new URL("/", config.origin);
  }

  url.hash = "";
  url.searchParams.delete("reader_auth");
  return url;
}

export function readerRedirect(url: URL, error?: LoginError) {
  if (error) {
    url.searchParams.set("reader_auth", error);
    url.hash = "reader-account";
  }

  return NextResponse.redirect(url, {
    status: 303,
    headers: {
      "Cache-Control": "private, no-store",
      "Referrer-Policy": "no-referrer",
    },
  });
}

export async function fetchGitHubReader(
  config: GitHubReaderConfig,
  code: string,
  verifier: string,
): Promise<ReaderSession | null> {
  const requestOptions = {
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(8_000),
  } as const;
  const tokenResponse = await fetch(
    "https://github.com/login/oauth/access_token",
    {
      ...requestOptions,
      method: "POST",
      headers: { Accept: "application/json" },
      body: new URLSearchParams({
        client_id: config.clientId,
        client_secret: config.clientSecret,
        code,
        redirect_uri: config.callbackUrl,
        code_verifier: verifier,
      }),
    },
  );
  if (!tokenResponse.ok) return null;
  const token = githubToken.safeParse(await tokenResponse.json());
  if (!token.success) return null;

  const profileResponse = await fetch("https://api.github.com/user", {
    ...requestOptions,
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token.data.access_token}`,
      "User-Agent": "Feiyuz-Blog",
      "X-GitHub-Api-Version": "2026-03-10",
    },
  });
  if (!profileResponse.ok) return null;
  const profile = githubProfile.safeParse(await profileResponse.json());
  if (!profile.success) return null;

  return { githubId: String(profile.data.id), username: profile.data.login };
}
