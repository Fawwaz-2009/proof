import { AgentKeyView } from "../contracts/agent-keys.ts";
import type { AgentKey } from "../../config/database/schema.ts";

/**
 * Projects an agent-key row into its wire view. The hash never leaves the
 * domain: the view carries the visible prefix and the timestamps only.
 * Only rows the domain has authorized reach this builder.
 */
export const buildAgentKeyView = (row: typeof AgentKey.$inferSelect) =>
  new AgentKeyView({
    id: row.id,
    name: row.name,
    prefix: row.prefix,
    createdAt: row.createdAt.toISOString(),
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    revokedAt: row.revokedAt?.toISOString() ?? null,
    expiresAt: row.expiresAt?.toISOString() ?? null,
  });
