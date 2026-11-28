import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { afterEach, beforeEach, test } from "node:test";

import { SignJWT, decodeJwt } from "jose";
import { NextRequest, type NextResponse } from "next/server";

import { verifySessionToken } from "@/lib/auth/token";

import { GET as callback } from "./callback/route";
import { POST as logout } from "./logout/route";
import { POST as start } from "./start/route";

const origin = "https://blog.example";
const prefix = "/api/auth/github/";
const clientId = "example-client";
const clientSecret = "example-secret";
const sessionSecret = "test-only-session-secret-32-bytes";
const returnUrl = `${origin}/posts/example?from=archive`;
const stateCookieName = "__Host-github_reader_oauth";
const readerCookieName = "__Host-github_reader_session";
const environment = { ...process.env };
const originalFetch = globalThis.fetch;

beforeEach(() => {
  Object.assign(process.env, {
    APP_ORIGIN: `${origin}, https://alias.example`,
    NEXT_PUBLIC_SITE_URL: `${origin}/`,
    GITHUB_OAUTH_CLIENT_ID: clientId,
    GITHUB_OAUTH_CLIENT_SECRET: clientSecret,
    SESSION_SECRET: sessionSecret,
  });
});

afterEach(() => {
  for (const key of [
    "APP_ORIGIN",
    "NEXT_PUBLIC_SITE_URL",
    "GITHUB_OAUTH_CLIENT_ID",
    "GITHUB_OAUTH_CLIENT_SECRET",
    "SESSION_SECRET",
  ]) {
    if (environment[key] === undefined) delete process.env[key];
    else process.env[key] = environment[key];
  }
  globalThis.fetch = originalFetch;
});

function post(
  path: string,
  headers: HeadersInit = { origin, referer: returnUrl },
) {
  return new Request(`${origin}${prefix}${path}`, { method: "POST", headers });
}

async function startFlow(headers?: HeadersInit) {
  const response = await start(post("start", headers));
  assert.equal(response.status, 303);
  const url = new URL(response.headers.get("location")!);
  const cookie = response.cookies.get(stateCookieName)!;
  assert.ok(cookie);
  return { url, cookie };
}

function callbackRequest(
  state: string,
  cookie?: string,
  params = "code=one-time-code",
) {
  return new NextRequest(
    `${origin}${prefix}callback?state=${state}&${params}`,
    {
      headers: cookie ? { cookie: `${stateCookieName}=${cookie}` } : {},
    },
  );
}

function assertNoReader(response: NextResponse, error: string) {
  assert.equal(response.status, 303);
  const location = new URL(response.headers.get("location")!);
  assert.equal(location.origin, origin);
  assert.equal(location.searchParams.get("reader_auth"), error);
  assert.equal(response.cookies.get(readerCookieName), undefined);
}

test("OAuth requires configuration and a protected canonical origin", async () => {
  delete process.env.GITHUB_OAUTH_CLIENT_SECRET;
  assert.equal((await start(post("start"))).status, 404);

  process.env.GITHUB_OAUTH_CLIENT_SECRET = clientSecret;
  process.env.NEXT_PUBLIC_SITE_URL = "http://blog.example";
  process.env.APP_ORIGIN = "http://blog.example";
  assert.equal((await start(post("start"))).status, 404);

  process.env.NEXT_PUBLIC_SITE_URL = "http://localhost:3000";
  process.env.APP_ORIGIN = "http://localhost:3000";
  const response = await start(
    post("start", { origin: "http://localhost:3000" }),
  );
  assert.equal(response.status, 303);
  assert.equal(response.cookies.get("github_reader_oauth")?.secure, false);
});

test("OAuth start and logout reject missing or noncanonical origins", async () => {
  const invalidHeaders: HeadersInit[] = [
    {},
    { origin: "https://alias.example" },
  ];
  for (const endpoint of [start, logout]) {
    for (const headers of invalidHeaders) {
      const response = await endpoint(post("start", headers));
      assert.equal(response.status, 403);
      assert.equal(response.headers.has("set-cookie"), false);
    }
  }
});

test("GitHub identity is exchanged with PKCE and kept only as a reader session", async () => {
  const { url, cookie } = await startFlow();
  assert.equal(
    url.origin + url.pathname,
    "https://github.com/login/oauth/authorize",
  );
  assert.equal(url.searchParams.get("scope"), "");
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.equal(
    url.searchParams.get("redirect_uri"),
    `${origin}${prefix}callback`,
  );
  assert.equal(cookie.httpOnly, true);
  assert.equal(cookie.secure, true);
  assert.equal(cookie.sameSite, "lax");

  const calls: string[] = [];
  globalThis.fetch = async (resource, options) => {
    calls.push(String(resource));
    if (String(resource) === "https://github.com/login/oauth/access_token") {
      assert.equal(options?.method, "POST");
      const body = new URLSearchParams(String(options.body));
      assert.equal(body.get("code"), "one-time-code");
      assert.equal(body.get("client_id"), clientId);
      assert.equal(body.get("client_secret"), clientSecret);
      assert.equal(
        body.get("redirect_uri"),
        url.searchParams.get("redirect_uri"),
      );
      assert.equal(
        createHash("sha256")
          .update(body.get("code_verifier")!)
          .digest("base64url"),
        url.searchParams.get("code_challenge"),
      );
      return Response.json({
        access_token: "example-token",
        token_type: "bearer",
      });
    }
    assert.equal(String(resource), "https://api.github.com/user");
    assert.equal(
      new Headers(options?.headers).get("Authorization"),
      "Bearer example-token",
    );
    return Response.json({
      id: 42,
      login: "Example-Account",
      email: "private@example.org",
    });
  };

  const response = await callback(
    callbackRequest(url.searchParams.get("state")!, cookie.value),
  );
  assert.equal(response.status, 303);
  assert.equal(response.headers.get("location"), returnUrl);
  assert.equal(response.headers.get("referrer-policy"), "no-referrer");
  assert.equal(calls.length, 2);
  assert.equal(response.cookies.get(stateCookieName)?.maxAge, 0);
  assert.equal(response.cookies.get("admin_session"), undefined);

  const reader = response.cookies.get(readerCookieName)!;
  assert.equal(reader.httpOnly, true);
  assert.equal(reader.secure, true);
  assert.equal(reader.sameSite, "lax");
  const { sub, username, ...claims } = decodeJwt(reader.value);
  assert.equal(sub, "42");
  assert.equal(username, "Example-Account");
  assert.deepEqual(Object.keys(claims).sort(), ["aud", "exp", "iat"]);
  assert.equal(await verifySessionToken(reader.value), null);
});

test("missing, mismatched, forged and expired state never reach GitHub", async () => {
  const { url, cookie } = await startFlow();
  const state = url.searchParams.get("state")!;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    throw new Error("unexpected provider call");
  };
  const key = createHmac("sha256", sessionSecret)
    .update("github-reader:oauth")
    .digest();
  const expired = await new SignJWT({ verifier: "a".repeat(43), returnUrl })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(state)
    .setAudience("github-reader:oauth")
    .setIssuedAt()
    .setExpirationTime("1 second ago")
    .sign(key);

  for (const request of [
    callbackRequest(state),
    callbackRequest("a".repeat(43), cookie.value),
    callbackRequest(state, `${cookie.value}forged`),
    callbackRequest(state, expired),
    callbackRequest(state, cookie.value, `state=${state}&code=one-time-code`),
  ]) {
    assertNoReader(await callback(request), "expired");
  }
  assert.equal(calls, 0);
});

test("untrusted return locations and GitHub errors are bounded", async () => {
  const { url, cookie } = await startFlow({
    origin,
    referer: "https://blog.example@evil.example/",
  });
  const denied = await callback(
    callbackRequest(
      url.searchParams.get("state")!,
      cookie.value,
      "error=access_denied&error_description=arbitrary",
    ),
  );
  assertNoReader(denied, "cancelled");
  const location = new URL(denied.headers.get("location")!);
  assert.equal(location.pathname, "/");
  assert.equal(location.searchParams.has("error_description"), false);
  assert.equal(denied.cookies.get(stateCookieName)?.maxAge, 0);

  globalThis.fetch = async (resource) =>
    String(resource).startsWith("https://github.com/")
      ? Response.json({ access_token: "example-token", token_type: "bearer" })
      : Response.json({ id: 42, login: "someone@example.org" });
  assertNoReader(
    await callback(
      callbackRequest(url.searchParams.get("state")!, cookie.value),
    ),
    "failed",
  );
});

test("logout clears only GitHub credentials and returns to the content page", async () => {
  const response = await logout(post("logout"));
  assert.equal(response.status, 303);
  assert.equal(response.headers.get("location"), returnUrl);
  assert.equal(response.cookies.get(readerCookieName)?.maxAge, 0);
  assert.equal(response.cookies.get(stateCookieName)?.maxAge, 0);
  assert.equal(response.cookies.get("admin_session"), undefined);
});
