import type * as Alchemy from "alchemy";
import * as Context from "effect/Context";
import * as Schema from "effect/Schema";
import { HttpApiMiddleware, HttpApiSecurity, OpenApi } from "effect/http-api";

export class SessionUser extends Schema.Class<SessionUser>("SessionUser")({
  id: Schema.String,
  email: Schema.String,
  name: Schema.String,
}) {}

export class CurrentUser extends Context.Service<CurrentUser, SessionUser>()("AppApi/CurrentUser") {}

export class Unauthorized extends Schema.TaggedError<Unauthorized>()("Unauthorized", { message: Schema.String }, { httpApiStatus: 401 }) {}

/**
 * Browser session only. Key management, the profile, and anything like
 * billing stay behind this one: an agent key can never mint, list or
 * revoke keys.
 */
export class Authenticated extends HttpApiMiddleware.Service<Authenticated, { provides: CurrentUser; requires: Alchemy.RuntimeContext }>()("AppApi/Authenticated", {
  error: Unauthorized,
}) {}

/**
 * An agent key (`Authorization: Bearer <key>`) or, when the request carries
 * none, the browser session. Both resolve to the same `CurrentUser`, so a
 * resource behind this middleware behaves identically for a person and for
 * the agents they authorize. Attach it only to resources agents operate.
 * The bearer scheme is declared so the API docs show it and let you try
 * requests with a key.
 */
export class AgentAuthenticated extends HttpApiMiddleware.Service<AgentAuthenticated, { provides: CurrentUser; requires: Alchemy.RuntimeContext }>()(
  "AppApi/AgentAuthenticated",
  {
    error: Unauthorized,
    security: {
      agentKey: HttpApiSecurity.bearer.pipe(
        HttpApiSecurity.annotate(OpenApi.Description, "An agent key, created on the Agent keys page. Requests without one fall back to the browser session."),
      ),
    },
  },
) {}
