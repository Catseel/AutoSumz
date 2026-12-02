CREATE TABLE `analysis_jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`target_name` text NOT NULL,
	`status` text DEFAULT 'queued' NOT NULL,
	`phase` text DEFAULT '等待开始' NOT NULL,
	`progress` integer DEFAULT 0 NOT NULL,
	`processed_items` integer DEFAULT 0 NOT NULL,
	`total_items` integer DEFAULT 0 NOT NULL,
	`extracted_facts` integer DEFAULT 0 NOT NULL,
	`document_count` integer DEFAULT 0 NOT NULL,
	`character_count` integer DEFAULT 0 NOT NULL,
	`deep_mode` integer DEFAULT false NOT NULL,
	`nsfw_enabled` integer DEFAULT false NOT NULL,
	`model` text,
	`result_key` text,
	`error` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`completed_at` integer
);
--> statement-breakpoint
CREATE INDEX `idx_analysis_jobs_owner_created` ON `analysis_jobs` (`owner_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `idx_analysis_jobs_owner_status` ON `analysis_jobs` (`owner_id`,`status`);--> statement-breakpoint
CREATE TABLE `source_documents` (
	`id` text PRIMARY KEY NOT NULL,
	`job_id` text NOT NULL,
	`owner_id` text NOT NULL,
	`name` text NOT NULL,
	`kind` text NOT NULL,
	`object_key` text NOT NULL,
	`character_count` integer DEFAULT 0 NOT NULL,
	`chapter_count` integer DEFAULT 0 NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_source_documents_job_order` ON `source_documents` (`job_id`,`sort_order`);--> statement-breakpoint
CREATE INDEX `idx_source_documents_owner` ON `source_documents` (`owner_id`);