import { forbidden, notFound } from "@/lib/api-response";
import {
  clearReaderCookie,
  getGitHubReaderConfig,
} from "@/lib/auth/reader-session";

import { isReaderAuthOrigin, readerRedirect, readerReturnUrl } from "../oauth";

export async function POST(request: Request) {
  const config = getGitHubReaderConfig();
  if (!config) return notFound("GitHub 读者登录未启用");
  if (!isReaderAuthOrigin(request, config)) return forbidden("来源校验失败");

  const response = readerRedirect(
    readerReturnUrl(config, request.headers.get("referer")),
  );
  clearReaderCookie(response, config, "session");
  clearReaderCookie(response, config, "oauth");
  return response;
}
