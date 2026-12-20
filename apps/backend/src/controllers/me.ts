import * as Effect from "effect/Effect";
import { HttpApiBuilder } from "effect/http-api";
import { AppApi, CurrentUser } from "../contracts/index.ts";

/** Echoes the user the middleware resolved, from an agent key or the session. No domain: there is no rule to apply. */
export const meHandlers = HttpApiBuilder.group(AppApi, "me", (handlers) =>
  Effect.succeed(
    handlers.handleAll({
      whoami: () => CurrentUser,
    }),
  ),
);
