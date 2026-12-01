type Bindings = { DB: D1Database; UPLOADS: R2Bucket };

type JobRow = {
  id: string;
  owner_id: string;
  target_name: string;
  status: string;
  phase: string;
  progress: number;
  processed_items: number;
  total_items: number;
  extracted_facts: number;
  document_count: number;
  character_count: number;
  deep_mode: number;
  nsfw_enabled: number;
  model: string | null;
  result_key: string | null;
  error: string | null;
  created_at: number;
  updated_at: number;
  completed_at: number | null;
};

function bindings() {
  const runtime = (globalThis as typeof globalThis & { __AUTOSUMZ_ENV__?: Partial<Bindings> }).__AUTOSUMZ_ENV__;
  if (!runtime?.DB || !runtime.UPLOADS) throw new Error("历史存储尚未配置完成");
  return runtime as Bindings;
}

let schemaReady: Promise<void> | null = null;

export function ensureHistorySchema() {
  const runtime = (globalThis as typeof globalThis & {
    __AUTOSUMZ_ENV__?: { AUTOSUMZ_LOCAL_PREVIEW?: string };
  }).__AUTOSUMZ_ENV__;
  // Sites applies the checked-in migration before production starts.
  if (runtime?.AUTOSUMZ_LOCAL_PREVIEW !== "1") return;
  if (schemaReady) return schemaReady;
  const { DB } = bindings();
  schemaReady = (async () => {
    await DB.batch([
      DB.prepare(`CREATE TABLE IF NOT EXISTS analysis_jobs (
        id TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL,
        target_name TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'queued',
        phase TEXT NOT NULL DEFAULT '等待开始',
        progress INTEGER NOT NULL DEFAULT 0,
        processed_items INTEGER NOT NULL DEFAULT 0,
        total_items INTEGER NOT NULL DEFAULT 0,
        extracted_facts INTEGER NOT NULL DEFAULT 0,
        document_count INTEGER NOT NULL DEFAULT 0,
        character_count INTEGER NOT NULL DEFAULT 0,
        deep_mode INTEGER NOT NULL DEFAULT 0,
        nsfw_enabled INTEGER NOT NULL DEFAULT 0,
        model TEXT,
        result_key TEXT,
        error TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        completed_at INTEGER
      )`),
      DB.prepare(`CREATE TABLE IF NOT EXISTS source_documents (
        id TEXT PRIMARY KEY,
        job_id TEXT NOT NULL,
        owner_id TEXT NOT NULL,
        name TEXT NOT NULL,
        kind TEXT NOT NULL,
        object_key TEXT NOT NULL,
        character_count INTEGER NOT NULL DEFAULT 0,
        chapter_count INTEGER NOT NULL DEFAULT 0,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      )`),
      DB.prepare("CREATE INDEX IF NOT EXISTS idx_analysis_jobs_owner_created ON analysis_jobs(owner_id, created_at)"),
      DB.prepare("CREATE INDEX IF NOT EXISTS idx_analysis_jobs_owner_status ON analysis_jobs(owner_id, status)"),
      DB.prepare("CREATE INDEX IF NOT EXISTS idx_source_documents_job_order ON source_documents(job_id, sort_order)"),
      DB.prepare("CREATE INDEX IF NOT EXISTS idx_source_documents_owner ON source_documents(owner_id)"),
    ]);
    await DB.prepare("PRAGMA optimize").run();
  })().catch((error) => { schemaReady = null; throw error; });
  return schemaReady;
}

export function getBindings() { return bindings(); }

export function serializeJob(row: JobRow) {
  const interrupted = row.status === "processing" && Date.now() - row.updated_at > 30 * 60 * 1000;
  return {
    id: row.id,
    targetName: row.target_name,
    status: interrupted ? "interrupted" : row.status,
    phase: interrupted ? "页面已关闭，任务中断" : row.phase,
    progress: row.progress,
    processedItems: row.processed_items,
    totalItems: row.total_items,
    extractedFacts: row.extracted_facts,
    documentCount: row.document_count,
    characterCount: row.character_count,
    deepMode: Boolean(row.deep_mode),
    nsfwEnabled: Boolean(row.nsfw_enabled),
    model: row.model,
    error: row.error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    completedAt: row.completed_at,
  };
}

export type { JobRow };
