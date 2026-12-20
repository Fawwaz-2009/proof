CREATE TABLE `agent_keys` (
	`id` text PRIMARY KEY,
	`user_id` text NOT NULL,
	`name` text NOT NULL,
	`prefix` text NOT NULL,
	`key_hash` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	`last_used_at` integer,
	`revoked_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `agent_keys_key_hash_idx` ON `agent_keys` (`key_hash`);--> statement-breakpoint
CREATE INDEX `agent_keys_user_id_idx` ON `agent_keys` (`user_id`);