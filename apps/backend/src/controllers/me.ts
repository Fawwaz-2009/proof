import * as Effect from "effect/Effect";
import { HttpApiBuilder } from "effect/http-api";
import { AppApi, Caller, CurrentCredential, CurrentUser } from "../contracts/index.ts";

/** Echoes the caller the middleware resolved: the user, and the key or session it came with. No domain: there is no rule to apply. */
export const meHandlers = HttpApiBuilder.group(AppApi, "me", (handlers) =>
  Effect.succeed(
    handlers.handleAll({
      whoami: () =>
        Effect.gen(function* () {
          const user = yield* CurrentUser;
          return new Caller({ ...user, credential: yield* CurrentCredential });
        }),
    }),
  ),
);
