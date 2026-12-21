import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api";
import { AgentAuthenticated, Caller } from "./auth.ts";

/**
 * Who the caller is. Read-only identity, so it sits behind the agent
 * middleware: a CLI or an agent can confirm which account its key acts as.
 * Changing the profile is a different resource and stays session-only.
 */
export const Whoami = HttpApiEndpoint.get("whoami", "/me", { success: Caller }).annotateMerge(
  OpenApi.annotations({
    summary: "Who am I",
    description: "Returns the user the request acts as, and how it authenticated: the browser session, or the agent key it carried (id, name and prefix, never the key).",
  }),
);

export class MeApi extends HttpApiGroup.make("me").add(Whoami).middleware(AgentAuthenticated) {}
