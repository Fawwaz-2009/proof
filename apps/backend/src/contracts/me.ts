import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api";
import { AgentAuthenticated, SessionUser } from "./auth.ts";

/**
 * Who the caller is. Read-only identity, so it sits behind the agent
 * middleware: a CLI or an agent can confirm which account its key acts as.
 * Changing the profile is a different resource and stays session-only.
 */
export const Whoami = HttpApiEndpoint.get("whoami", "/me", { success: SessionUser }).annotateMerge(
  OpenApi.annotations({ summary: "Who am I", description: "Returns the user the request acts as, whether it came with an agent key or a browser session." }),
);

export class MeApi extends HttpApiGroup.make("me").add(Whoami).middleware(AgentAuthenticated) {}
