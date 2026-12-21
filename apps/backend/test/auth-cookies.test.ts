import { beforeAll, describe, expect, test } from "bun:test";
import { Memory } from "@alchemy.run/better-auth/Memory";
import { RuntimeContext } from "alchemy";
import { Stack } from "alchemy/Stack";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { Auth } from "../config/auth.ts";
import { Email } from "../config/email.ts";
import { Authenticated, SessionCookieName } from "../src/contracts/auth.ts";
import { AuthenticatedLive } from "../src/middlewares/authentication.ts";

/**
 * The cookies people's browsers get, from the app's own auth settings run in
 * memory. On a deployed stage every one is Secure; under `alchemy dev` none is,
 * because Safari refuses a Secure cookie on http://localhost. The names never
 * change: a renamed cookie signs everyone out.
 */

const Day = 24 * 60 * 60 * 1000;
const origin = "https://proof.test";

beforeAll(() => {
  // Auth.make as the deployed Worker runs it: past the deploy, so no migration to register.
  (globalThis as { __ALCHEMY_RUNTIME__?: boolean }).__ALCHEMY_RUNTIME__ = true;
});

interface StoredSession {
  expiresAt: Date;
}

/** Auth.make over an in-memory database, on a deployed stage or under `alchemy dev`. */
const makeAuth = (config: Record<string, string>) => {
  const db: { session: StoredSession[] } & Record<string, unknown[]> = { session: [] };
  const live = Layer.effect(Auth, Auth.make).pipe(
    Layer.provide(Layer.succeed(Email, { mode: "captured", send: () => Effect.void })),
    Layer.provide(Memory(db)),
    Layer.provide(Layer.succeed(Stack, { name: "Test", stage: "pr-0", resources: {}, bindings: {}, actions: {} } as never)),
  );
  const run = <A, R>(effect: Effect.Effect<A, unknown, R>) =>
    Effect.runPromise(
      effect.pipe(
        Effect.provide(AuthenticatedLive),
        Effect.provide(live),
        Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ AUTH_ALLOWED_HOSTS: "proof.test", ...config }))),
        // What the Worker serves for the generated signing secret.
        Effect.provideService(RuntimeContext, { set: Effect.succeed, get: () => Effect.succeed(Redacted.make("a secret long enough to sign a test cookie")) } as never),
        Effect.scoped,
      ) as Effect.Effect<A>,
    );

  let jar = "";
  const call = async (path: string, body?: unknown) => {
    const headers = new Headers({ origin, "content-type": "application/json", cookie: jar });
    const request = new Request(`${origin}/api/auth${path}`, body === undefined ? { headers } : { method: "POST", headers, body: JSON.stringify(body) });
    const response = await run(
      Effect.gen(function* () {
        const auth = yield* (yield* Auth).auth;
        return yield* Effect.promise(() => auth.handler(request));
      }),
    );
    expect(response.status).toBe(200);
    const cookies = response.headers.getSetCookie();
    if (cookies.length > 0) jar = cookies.map((cookie) => cookie.split(";")[0]).join("; ");
    return cookies;
  };

  return {
    db,
    signIn: async () => {
      const email = "123456@dev.example.com";
      await call("/email-otp/send-verification-otp", { email, type: "sign-in" });
      return call("/sign-in/email-otp", { email, otp: "123456" });
    },
    readSession: () => call("/get-session"),
    signOut: () => call("/sign-out", {}),
    /** Any typed API call: the session resolved by the app's own middleware. */
    callApi: () =>
      run(
        Effect.gen(function* () {
          const authenticated = yield* Authenticated;
          const request = HttpServerRequest.fromWeb(new Request(`${origin}/api/caller`, { headers: { host: "proof.test", cookie: jar } }));
          return yield* authenticated
            .session(Effect.succeed(HttpServerResponse.empty()), {} as never)
            .pipe(Effect.provideService(HttpServerRequest.HttpServerRequest, request));
        }),
      ),
  };
};

const nameOf = (cookie: string) => cookie.split("=")[0];
const isSecure = (cookie: string) => /;\s*secure\b/i.test(cookie);

describe("auth cookies", () => {
  test("on a deployed stage, every cookie is Secure at sign in, on renewal and at sign out, under the same names", async () => {
    const auth = makeAuth({});

    const signedIn = await auth.signIn();
    expect(signedIn.map(nameOf)).toEqual([SessionCookieName]);
    expect(signedIn.every(isSecure)).toBe(true);

    auth.db.session[0]!.expiresAt = new Date(Date.now() + 5 * Day);
    const renewed = await auth.readSession();
    expect(renewed.map(nameOf)).toEqual([SessionCookieName]);
    expect(renewed.every(isSecure)).toBe(true);

    const signedOut = await auth.signOut();
    expect(signedOut.map(nameOf)).toEqual(["better-auth.session_token", "better-auth.session_data", "better-auth.dont_remember"]);
    expect(signedOut.every(isSecure)).toBe(true);
  });

  test("under alchemy dev none is Secure, so signing in works on http://localhost", async () => {
    const auth = makeAuth({ ALCHEMY_DEV: "true" });
    const cookies = [...(await auth.signIn()), ...(await auth.signOut())];
    expect(cookies.map(nameOf)).toContain(SessionCookieName);
    expect(cookies.some(isSecure)).toBe(false);
  });

  test("an API call leaves a renewal that is due to the session read, which can carry the new cookie", async () => {
    const auth = makeAuth({});
    await auth.signIn();
    const due = new Date(Date.now() + 5 * Day);
    auth.db.session[0]!.expiresAt = due;

    await auth.callApi();
    expect(auth.db.session[0]!.expiresAt).toEqual(due);

    expect(await auth.readSession()).toHaveLength(1);
    expect(auth.db.session[0]!.expiresAt.getTime()).toBeGreaterThan(Date.now() + 6 * Day);
  });
});
