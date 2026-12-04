CREATE TABLE `api_keys` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text,
	`prefix` text NOT NULL,
	`key_hash` text NOT NULL,
	`label` text,
	`last_used_at` integer,
	`revoked_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `api_keys_key_hash_unique` ON `api_keys` (`key_hash`);--> statement-breakpoint
CREATE TABLE `budget_events` (
	`id` text PRIMARY KEY NOT NULL,
	`budget_id` text NOT NULL,
	`request_id` text,
	`kind` text NOT NULL,
	`threshold` integer,
	`period_start` integer,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `budget_events_once` ON `budget_events` (`budget_id`,`kind`,`threshold`,`period_start`);--> statement-breakpoint
CREATE TABLE `budget_reservations` (
	`id` text PRIMARY KEY NOT NULL,
	`budget_id` text NOT NULL,
	`request_id` text NOT NULL,
	`reserved_micros` integer NOT NULL,
	`status` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `budget_reservations_status` ON `budget_reservations` (`budget_id`,`status`);--> statement-breakpoint
CREATE TABLE `budgets` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text,
	`scope` text NOT NULL,
	`scope_ref` text,
	`period` text NOT NULL,
	`limit_micros` integer NOT NULL,
	`currency` text NOT NULL,
	`action` text NOT NULL,
	`alert_thresholds` text NOT NULL,
	`enabled` integer DEFAULT true NOT NULL
);
--> statement-breakpoint
CREATE TABLE `failover_checkpoints` (
	`id` text PRIMARY KEY NOT NULL,
	`request_id` text NOT NULL,
	`from_provider` text NOT NULL,
	`to_provider` text NOT NULL,
	`normalized_state` text NOT NULL,
	`partial_output` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `failover_checkpoints_created` ON `failover_checkpoints` (`created_at`);--> statement-breakpoint
CREATE TABLE `fx_rates` (
	`currency` text PRIMARY KEY NOT NULL,
	`rate_to_usd` real NOT NULL,
	`fetched_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `license_activations` (
	`id` text PRIMARY KEY NOT NULL,
	`license_id` text NOT NULL,
	`device_fingerprint` text NOT NULL,
	`activated_at` integer NOT NULL,
	`last_seen_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `license_activations_device` ON `license_activations` (`license_id`,`device_fingerprint`);--> statement-breakpoint
CREATE TABLE `licenses` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text,
	`license_key_hash` text NOT NULL,
	`plan` text NOT NULL,
	`source` text NOT NULL,
	`max_activations` integer DEFAULT 3 NOT NULL,
	`issued_at` integer NOT NULL,
	`revoked_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `licenses_license_key_hash_unique` ON `licenses` (`license_key_hash`);--> statement-breakpoint
CREATE TABLE `media_jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`request_id` text,
	`provider` text NOT NULL,
	`external_id` text NOT NULL,
	`kind` text NOT NULL,
	`status` text NOT NULL,
	`params` text,
	`result_url` text,
	`cost_micros` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `media_jobs_status` ON `media_jobs` (`status`);--> statement-breakpoint
CREATE TABLE `price_table` (
	`id` text PRIMARY KEY NOT NULL,
	`provider` text NOT NULL,
	`model` text NOT NULL,
	`unit` text NOT NULL,
	`price_micros` integer NOT NULL,
	`effective_from` text NOT NULL,
	`source_url` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `price_table_entry` ON `price_table` (`provider`,`model`,`unit`,`effective_from`);--> statement-breakpoint
CREATE TABLE `provider_credentials` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text,
	`provider` text NOT NULL,
	`label` text,
	`tier` text NOT NULL,
	`base_url` text,
	`secret_ciphertext` text,
	`secret_ref` text,
	`enabled` integer DEFAULT true NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `quota_state` (
	`credential_id` text NOT NULL,
	`window` text NOT NULL,
	`limit_requests` integer,
	`remaining_requests` integer,
	`limit_tokens` integer,
	`remaining_tokens` integer,
	`reset_at` integer,
	`circuit_state` text,
	`circuit_opened_at` integer,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`credential_id`, `window`)
);
--> statement-breakpoint
CREATE TABLE `request_attempts` (
	`id` text PRIMARY KEY NOT NULL,
	`request_id` text NOT NULL,
	`seq` integer NOT NULL,
	`provider` text NOT NULL,
	`model` text NOT NULL,
	`outcome` text NOT NULL,
	`http_status` integer,
	`failure_kind` text,
	`latency_ms` integer NOT NULL,
	`tokens_in` integer DEFAULT 0 NOT NULL,
	`tokens_out` integer DEFAULT 0 NOT NULL,
	`cost_micros` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE INDEX `request_attempts_request` ON `request_attempts` (`request_id`);--> statement-breakpoint
CREATE TABLE `requests` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text,
	`created_at` integer NOT NULL,
	`client` text NOT NULL,
	`virtual_model_id` text NOT NULL,
	`effort` text NOT NULL,
	`intent` text NOT NULL,
	`final_provider` text,
	`final_model` text,
	`status` text NOT NULL,
	`tokens_in` integer DEFAULT 0 NOT NULL,
	`tokens_out` integer DEFAULT 0 NOT NULL,
	`latency_ms` integer NOT NULL,
	`attempts_count` integer NOT NULL,
	`cost_micros` integer DEFAULT 0 NOT NULL,
	`saved_micros` integer DEFAULT 0 NOT NULL,
	`budget_action` text
);
--> statement-breakpoint
CREATE INDEX `requests_user_created` ON `requests` (`user_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `requests_created` ON `requests` (`created_at`);--> statement-breakpoint
CREATE TABLE `routing_candidates` (
	`id` text PRIMARY KEY NOT NULL,
	`profile_id` text NOT NULL,
	`priority` integer NOT NULL,
	`credential_id` text NOT NULL,
	`real_model` text NOT NULL,
	`intents` text,
	`efforts` text,
	`enabled` integer DEFAULT true NOT NULL
);
--> statement-breakpoint
CREATE TABLE `routing_profiles` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text,
	`virtual_model_id` text NOT NULL,
	`name` text NOT NULL,
	`default_effort` text NOT NULL,
	`mode` text NOT NULL,
	`locked_model` text,
	`is_default` integer DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE `settings` (
	`user_id` text DEFAULT '' NOT NULL,
	`key` text NOT NULL,
	`value` text NOT NULL,
	PRIMARY KEY(`user_id`, `key`)
);
--> statement-breakpoint
CREATE TABLE `users` (
	`id` text PRIMARY KEY NOT NULL,
	`email` text NOT NULL,
	`locale` text DEFAULT 'en' NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `users_email_unique` ON `users` (`email`);