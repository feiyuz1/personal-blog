import { createHash, randomBytes } from "node:crypto";

import { forbidden, notFound } from "@/lib/api-response";
import {
  getGitHubReaderConfig,
  setReaderCookie,
} from "@/lib/auth/reader-session";

import { isReaderAuthOrigin, readerRedirect, readerReturnUrl } from "../oauth";

export async function POST(request: Request) {
  const config = getGitHubReaderConfig();
  if (!config) return notFound("GitHub 读者登录未启用");
  if (!isReaderAuthOrigin(request, config)) return forbidden("来源校验失败");

  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const returnUrl = readerReturnUrl(config, request.headers.get("referer"));

  const github = new URL("https://github.com/login/oauth/authorize");
  github.search = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.callbackUrl,
    scope: "",
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
  }).toString();

  const response = readerRedirect(github);
  await setReaderCookie(response, config, "oauth", state, {
    verifier,
    returnUrl: returnUrl.href,
  });
  return response;
}
