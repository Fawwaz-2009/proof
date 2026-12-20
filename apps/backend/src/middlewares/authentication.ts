import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import { Auth } from "../../config/auth.ts";
import { clientIp, RateLimits } from "../../config/rate-limit.ts";
import { AgentAuthenticated, Authenticated, type Credential, CurrentCredential, CurrentUser, SessionUser, Unauthorized } from "../contracts/auth.ts";
import { AgentKeys } from "../domain/agent-keys.ts";

/**
 * The Better Auth session behind the current request, as the user it
 * belongs to, or a 401. Consumes the `Auth` service (provided by
 * `Auth.Live`) and, per call, the request's RuntimeContext, which the
 * contract declares via `requires`.
 */
const sessionUser = Effect.gen(function* () {
  const auth = yield* Auth;

  return Effect.gen(function* () {
    const request = yield* HttpServerRequest;
    const session = yield* auth.getSession(new Headers(request.headers)).pipe(Effect.orDie);

    if (!session?.user) {
      return yield* new Unauthorized({
        message: "Authentication required",
      });
    }

    return new SessionUser({
      id: session.user.id,
      email: session.user.email,
      name: session.user.name || session.user.email,
    });
  });
});

const sessionCredential: Credential = { _tag: "Session" };

/** Stamps the caller on every log line an effect writes: who, and with which key or the session. */
export const annotateCaller = (user: SessionUser, credential: Credential) =>
  Effect.annotateLogs({ userId: user.id, credential: credential._tag === "AgentKey" ? `agent-key:${credential.prefix}` : "session" });

/**
 * Runs the rest of a request as its caller: provides `CurrentUser` and
 * `CurrentCredential`, and stamps both on its log lines, so an audit trail
 * never depends on a resource remembering to log them.
 */
const asCaller = <A, E, R>(effect: Effect.Effect<A, E, R>, user: SessionUser, credential: Credential) =>
  effect.pipe(Effect.provideService(CurrentUser, user), Effect.provideService(CurrentCredential, credential), annotateCaller(user, credential));

/**
 * Resolves a presented agent key to its owner and the key's identity. A
 * key that resolves to nobody (unknown, revoked, expired, malformed) is a
 * failed attempt: it counts against the auth rate limit for the caller's
 * IP, and once that budget is spent the caller gets the plain 429 instead
 * of another 401. Shared by the HttpApi middleware and the MCP endpoint, so
 * both doors reject alike.
 *
 * Per-key scopes, when keys get them, are checked here and nowhere else:
 * this is the one function every door resolves a key through, and it holds
 * the key's row. The door would pass the operation it is about to run (the
 * endpoint; a tool is cut from one and shares its name), and a key whose
 * scopes do not cover it would be refused here, before the domain runs.
 */
export const agentKeyOwner = Effect.gen(function* () {
  const agentKeys = yield* AgentKeys;
  const rateLimits = yield* RateLimits;

  return (key: string) =>
    Effect.gen(function* () {
      const owner = yield* agentKeys.authenticate(key);
      if (Option.isSome(owner)) return { _tag: "Owner", user: owner.value.user, credential: owner.value.credential } as const;

      const request = yield* HttpServerRequest;
      const allowed = yield* rateLimits.auth(`agent-key:${clientIp(request)}`);
      return allowed.success ? ({ _tag: "Rejected" } as const) : ({ _tag: "RateLimited", response: rateLimits.tooManyRequests } as const);
    });
});

/** The 401 message for a key that resolves to nobody; unknown, revoked and expired read the same on purpose. */
export const unknownAgentKeyMessage = "Unknown, revoked or expired agent key";

/**
 * Session-only authentication: resolves the Better Auth session per
 * request and runs the rest of it as that user, with a session
 * credential, or fails 401. Key management and the profile sit behind
 * this one. The cookie the contract declares for the docs is not read
 * here: Better Auth reads and verifies its own.
 */
export const AuthenticatedLive = Layer.effect(
  Authenticated,
  Effect.gen(function* () {
    const resolveSession = yield* sessionUser;

    return {
      session: (httpEffect) => Effect.flatMap(resolveSession, (user) => asCaller(httpEffect, user, sessionCredential)),
    };
  }),
);

/**
 * Agent authentication: an `Authorization: Bearer <agent key>` header when
 * the request carries one, the browser session otherwise. Both provide the
 * same `CurrentUser`, so a resource behaves alike for a person and their
 * agents; `CurrentCredential` says which it was, for code that must know.
 * A presented key never falls back to the session: a wrong key is a 401
 * even in a signed-in browser.
 */
export const AgentAuthenticatedLive = Layer.effect(
  AgentAuthenticated,
  Effect.gen(function* () {
    const resolveSession = yield* sessionUser;
    const resolveAgentKey = yield* agentKeyOwner;

    return {
      agentKey: (httpEffect, { credential }) =>
        Effect.gen(function* () {
          const key = Redacted.value(credential);
          if (key === "") {
            const user = yield* resolveSession;
            return yield* asCaller(httpEffect, user, sessionCredential);
          }

          const resolved = yield* resolveAgentKey(key);
          switch (resolved._tag) {
            case "Owner":
              return yield* asCaller(httpEffect, resolved.user, resolved.credential);
            case "RateLimited":
              return resolved.response;
            case "Rejected":
              return yield* new Unauthorized({ message: unknownAgentKeyMessage });
          }
        }),
    };
  }),
);
