import * as Effect from "effect/Effect";
import { HttpApiBuilder } from "effect/http-api";
import { AppApi } from "../contracts/index.ts";
import { AgentKeys } from "../domain/agent-keys.ts";

/** Key management, session-only (the group's `Authenticated` middleware): plain pass-through to the domain. */
export const agentKeysHandlers = HttpApiBuilder.group(AppApi, "agentKeys", (handlers) =>
  Effect.gen(function* () {
    const agentKeys = yield* AgentKeys;

    return handlers.handleAll({
      listAgentKeys: () => agentKeys.listAgentKeys(),
      createAgentKey: ({ payload }) => agentKeys.createAgentKey({ name: payload.name, expiresInDays: payload.expiresInDays }),
      revokeAgentKey: ({ params }) => agentKeys.revokeAgentKey(params.id),
    });
  }),
);
