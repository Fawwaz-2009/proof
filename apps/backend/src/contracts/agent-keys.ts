import * as Schema from "effect/Schema";
import { HttpApiEndpoint, HttpApiError, HttpApiGroup, OpenApi } from "effect/http-api";
import { Authenticated } from "./auth.ts";
import { SchemaErrorHandler } from "./validation.ts";

/**
 * Agent keys: the credentials agents (MCP clients, the CLI, scripts) use to
 * act as the person who created them. Session-only by design: a key can
 * operate agent resources (notes) but can never create, list or revoke
 * keys, so a leaked key cannot entrench itself.
 */

/** The wire view of an agent key. Never carries the key or its hash. */
export class AgentKeyView extends Schema.Class<AgentKeyView>("AgentKeyView")({
  id: Schema.String,
  name: Schema.String,
  prefix: Schema.String.annotate({ description: "The key's first characters, enough to tell keys apart and never enough to use one." }),
  createdAt: Schema.String.annotate({ description: "ISO-8601 timestamp." }),
  lastUsedAt: Schema.NullOr(Schema.String).annotate({ description: "ISO-8601 timestamp of the last request the key authenticated (to the minute), or null." }),
  revokedAt: Schema.NullOr(Schema.String).annotate({ description: "ISO-8601 timestamp of the revocation, or null if it was never revoked." }),
  expiresAt: Schema.NullOr(Schema.String).annotate({
    description: "ISO-8601 timestamp from which the key stops working, or null for a key that never expires.",
  }),
}) {}

/** The one response that carries the key itself. It is stored hashed, so nothing can show it again. */
export class CreatedAgentKey extends Schema.Class<CreatedAgentKey>("CreatedAgentKey")({
  agentKey: AgentKeyView,
  key: Schema.String.annotate({ description: "The key. Shown once: store it now, it cannot be retrieved again." }),
}) {}

export const ListAgentKeysResponse = Schema.Struct({
  agentKeys: Schema.Array(AgentKeyView),
});
export type ListAgentKeysResponse = typeof ListAgentKeysResponse.Type;

/** The longest a key can live, in days; a key that should outlive it simply never expires. */
export const MaxAgentKeyDays = 365;

export const CreateAgentKeyInput = Schema.Struct({
  name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(100)).annotate({
    description: "What the key is for, 1 to 100 characters, e.g. the agent or machine that holds it.",
  }),
  expiresInDays: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: MaxAgentKeyDays })).annotate({
      description: `Days until the key stops working, 1 to ${MaxAgentKeyDays}. Leave it out for a key that never expires.`,
    }),
  ),
});
export type CreateAgentKeyInput = typeof CreateAgentKeyInput.Type;

export const ListAgentKeys = HttpApiEndpoint.get("listAgentKeys", "/agent-keys", { success: ListAgentKeysResponse }).annotateMerge(
  OpenApi.annotations({ summary: "List agent keys", description: "Lists the caller's agent keys, newest first, revoked and expired ones included." }),
);

export const CreateAgentKey = HttpApiEndpoint.post("createAgentKey", "/agent-keys", { payload: CreateAgentKeyInput, success: CreatedAgentKey }).annotateMerge(
  OpenApi.annotations({
    summary: "Create an agent key",
    description: "Creates an agent key, optionally expiring after a number of days, and returns it once. Only its hash is stored.",
  }),
);

export const RevokeAgentKey = HttpApiEndpoint.delete("revokeAgentKey", "/agent-keys/:id", {
  params: { id: Schema.String },
  success: AgentKeyView,
  error: [HttpApiError.NotFound],
}).annotateMerge(
  OpenApi.annotations({
    summary: "Revoke an agent key",
    description: "Revokes one of the caller's agent keys: from now on it answers 401. Revoking a revoked key returns it unchanged.",
  }),
);

export class AgentKeysApi extends HttpApiGroup.make("agentKeys")
  .add(ListAgentKeys, CreateAgentKey, RevokeAgentKey)
  .middleware(Authenticated)
  .middleware(SchemaErrorHandler)
  .annotateMerge(OpenApi.annotations({ description: "Agent keys. Browser session only: an agent key cannot manage keys." })) {}
