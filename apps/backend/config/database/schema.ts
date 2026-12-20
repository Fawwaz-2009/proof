import { sql } from "drizzle-orm";
import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

/** The demo resource: a per-user note with an optional image in R2. */
export const Note = sqliteTable(
  "notes",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull().default(""),
    imageKey: text("image_key"),
    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(unixepoch())`),
  },
  (table) => [index("notes_user_id_idx").on(table.userId)],
);

/**
 * Agent keys: bearer credentials an agent (MCP client, CLI, script) uses to
 * act as the user who created them. Only the SHA-256 of a key is stored;
 * the key itself is shown once, when it is created. `prefix` is its first
 * characters, kept so people can tell their keys apart. Revoking stamps
 * `revoked_at` and keeps the row: a revoked key answers 401 like an unknown
 * one, and the list still shows it. `expires_at`, when set at creation,
 * is the moment the key stops working the same way; null means never.
 */
export const AgentKey = sqliteTable(
  "agent_keys",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    name: text("name").notNull(),
    prefix: text("prefix").notNull(),
    keyHash: text("key_hash").notNull(),
    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(unixepoch())`),
    lastUsedAt: integer("last_used_at", { mode: "timestamp" }),
    revokedAt: integer("revoked_at", { mode: "timestamp" }),
    expiresAt: integer("expires_at", { mode: "timestamp" }),
  },
  (table) => [uniqueIndex("agent_keys_key_hash_idx").on(table.keyHash), index("agent_keys_user_id_idx").on(table.userId)],
);
