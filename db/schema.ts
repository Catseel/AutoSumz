import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const analysisJobs = sqliteTable(
  "analysis_jobs",
  {
    id: text("id").primaryKey(),
    ownerId: text("owner_id").notNull(),
    targetName: text("target_name").notNull(),
    status: text("status").notNull().default("queued"),
    phase: text("phase").notNull().default("等待开始"),
    progress: integer("progress").notNull().default(0),
    processedItems: integer("processed_items").notNull().default(0),
    totalItems: integer("total_items").notNull().default(0),
    extractedFacts: integer("extracted_facts").notNull().default(0),
    documentCount: integer("document_count").notNull().default(0),
    characterCount: integer("character_count").notNull().default(0),
    deepMode: integer("deep_mode", { mode: "boolean" }).notNull().default(false),
    nsfwEnabled: integer("nsfw_enabled", { mode: "boolean" }).notNull().default(false),
    model: text("model"),
    resultKey: text("result_key"),
    error: text("error"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    completedAt: integer("completed_at"),
  },
  (table) => [
    index("idx_analysis_jobs_owner_created").on(table.ownerId, table.createdAt),
    index("idx_analysis_jobs_owner_status").on(table.ownerId, table.status),
  ],
);

export const sourceDocuments = sqliteTable(
  "source_documents",
  {
    id: text("id").primaryKey(),
    jobId: text("job_id").notNull(),
    ownerId: text("owner_id").notNull(),
    name: text("name").notNull(),
    kind: text("kind").notNull(),
    objectKey: text("object_key").notNull(),
    characterCount: integer("character_count").notNull().default(0),
    chapterCount: integer("chapter_count").notNull().default(0),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    index("idx_source_documents_job_order").on(table.jobId, table.sortOrder),
    index("idx_source_documents_owner").on(table.ownerId),
  ],
);
