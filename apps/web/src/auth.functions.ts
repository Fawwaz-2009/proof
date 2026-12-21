import { createServerFn } from "@tanstack/react-start";
import { getRequest, getResponseHeaders } from "@tanstack/react-start/server";
import { env } from "cloudflare:workers";
import { ApiPrefix } from "@app/backend/contract";

/**
 * Read the session server-side before rendering a protected route. The web
 * worker holds no auth instance: the check rides the BACKEND service
 * binding to better-auth's native session endpoint, forwarding the
 * incoming request's cookies.
 *
 * Better Auth renews a session on this read once a day, and answers with a
 * new cookie: it goes on to the browser, or the old one would run out a week
 * after sign-in however often the app is opened.
 */
export const getSession = createServerFn({ method: "GET" }).handler(async () => {
  const incoming = getRequest();
  const url = new URL(`${ApiPrefix}/auth/get-session`, incoming.url);
  const response = await env.BACKEND.fetch(
    new Request(url, {
      headers: incoming.headers,
    }),
  );
  if (!response.ok) return null;
  const outgoing = getResponseHeaders();
  for (const cookie of response.headers.getSetCookie()) outgoing.append("set-cookie", cookie);
  return response.json();
});
