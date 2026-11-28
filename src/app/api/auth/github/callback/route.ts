import type { NextRequest } from "next/server";

import { notFound } from "@/lib/api-response";
import {
  clearReaderCookie,
  getGitHubReaderConfig,
  readerCookieName,
  setReaderCookie,
  verifyReaderCookie,
} from "@/lib/auth/reader-session";

import { fetchGitHubReader, readerRedirect, readerReturnUrl } from "../oauth";

export async function GET(request: NextRequest) {
  const config = getGitHubReaderConfig();
  if (!config) return notFound("GitHub 读者登录未启用");

  const params = request.nextUrl.searchParams;
  const states = params.getAll("state");
  const token = request.cookies.get(readerCookieName(config, "oauth"))?.value;
  const flow = await verifyReaderCookie(config, "oauth", token);
  if (
    states.length !== 1 ||
    !flow ||
    states[0] !== flow.sub ||
    typeof flow.verifier !== "string" ||
    typeof flow.returnUrl !== "string"
  ) {
    return readerRedirect(readerReturnUrl(config, null), "expired");
  }

  const returnUrl = readerReturnUrl(config, flow.returnUrl);
  const codes = params.getAll("code");
  const code = codes[0];
  const providerError = params.get("error");
  const reader =
    !providerError && codes.length === 1 && code && code.length <= 512
      ? await fetchGitHubReader(config, code, flow.verifier).catch(() => null)
      : null;

  const response = readerRedirect(
    returnUrl,
    reader
      ? undefined
      : providerError === "access_denied"
        ? "cancelled"
        : "failed",
  );
  clearReaderCookie(response, config, "oauth");
  if (reader) {
    await setReaderCookie(response, config, "session", reader.githubId, {
      username: reader.username,
    });
  }
  return response;
}
