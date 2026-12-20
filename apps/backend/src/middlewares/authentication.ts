import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import { Auth } from "../../config/auth.ts";
import { clientIp, RateLimits } from "../../config/rate-limit.ts";
import { AgentAuthenticated, Authenticated, CurrentUser, SessionUser, Unauthorized } from "../contracts/auth.ts";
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

/**
 * Resolves a presented agent key to its owner. A key that resolves to
 * nobody (unknown, revoked, malformed) is a failed attempt: it counts
 * against the auth rate limit for the caller's IP, and once that budget is
 * spent the caller gets the plain 429 instead of another 401. Shared by the
 * HttpApi middleware and the MCP endpoint, so both doors reject alike.
 */
export const agentKeyOwner = Effect.gen(function* () {
  const agentKeys = yield* AgentKeys;
  const rateLimits = yield* RateLimits;

  return (key: string) =>
    Effect.gen(function* () {
      const owner = yield* agentKeys.authenticate(key);
      if (Option.isSome(owner)) return { _tag: "Owner", user: owner.value } as const;

      const request = yield* HttpServerRequest;
      const allowed = yield* rateLimits.auth(`agent-key:${clientIp(request)}`);
      return allowed.success ? ({ _tag: "Rejected" } as const) : ({ _tag: "RateLimited", response: rateLimits.tooManyRequests } as const);
    });
});

/** The 401 message for a key that resolves to nobody; unknown and revoked read the same on purpose. */
export const unknownAgentKeyMessage = "Unknown or revoked agent key";

/**
 * Session-only authentication: resolves the Better Auth session per
 * request and provides `CurrentUser` for the rest of the request, or fails
 * 401. Key management and the profile sit behind this one.
 */
export const AuthenticatedLive = Layer.effect(
  Authenticated,
  Effect.gen(function* () {
    const resolveSession = yield* sessionUser;

    return (httpEffect) => Effect.flatMap(resolveSession, (user) => Effect.provideService(httpEffect, CurrentUser, user));
  }),
);

/**
 * Agent authentication: an `Authorization: Bearer <agent key>` header when
 * the request carries one, the browser session otherwise. Both provide the
 * same `CurrentUser`, so the domain cannot tell the doors apart. A
 * presented key never falls back to the session: a wrong key is a 401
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
            return yield* Effect.provideService(httpEffect, CurrentUser, user);
          }

          const resolved = yield* resolveAgentKey(key);
          switch (resolved._tag) {
            case "Owner":
              return yield* Effect.provideService(httpEffect, CurrentUser, resolved.user);
            case "RateLimited":
              return resolved.response;
            case "Rejected":
              return yield* new Unauthorized({ message: unknownAgentKeyMessage });
          }
        }),
    };
  }),
);
