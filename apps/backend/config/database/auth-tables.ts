import { sqliteTable, text } from "drizzle-orm/sqlite-core";

/**
 * Better Auth's `user` table, for reads only (the agent-key lookup joins
 * it). Better Auth creates and migrates its own tables inside the deploy
 * (BetterAuthMigrate), so this declaration lives outside schema.ts on
 * purpose: drizzle-kit diffs schema.ts only, and would otherwise generate
 * a CREATE TABLE for a table it does not own. Declare just the columns a
 * query needs; never write through it.
 */
export const AuthUser = sqliteTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull(),
});
