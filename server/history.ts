import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const HISTORY_PATH = "/api/history";
const MAX_SOURCES = 12;
const MAX_SOURCE_BYTES = 20 * 1024 * 1024;
const MAX_TOTAL_BYTES = 60 * 1024 * 1024;
const MAX_UPLOAD_BYTES = MAX_TOTAL_BYTES + 1024 * 1024;
const MAX_RESULT_BYTES = 24 * 1024 * 1024;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);
const ACTIVE_STATUSES = new Set(["queued", "processing"]);
const TERMINAL_STATUSES = new Set(["completed", "failed", "cancelled"]);

type JobRow = {
  id: string;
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
  error: string | null;
  created_at: number;
  updated_at: number;
  completed_at: number | null;
};

const JOB_COLUMNS = `id, target_name, status, phase, progress, processed_items, total_items,
  extracted_facts, document_count, character_count, deep_mode, nsfw_enabled,
  model, error, created_at, updated_at, completed_at`;

class RequestError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function json(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
}

function serializeJob(row: JobRow) {
  const interrupted = ACTIVE_STATUSES.has(row.status) && Date.now() - row.updated_at > 30 * 60 * 1000;
  return {
    id: row.id,
    targetName: row.target_name,
    status: interrupted ? "interrupted" : row.status,
    phase: interrupted ? "任务已中断" : row.phase,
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

function openDatabase(dataDir: string) {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dataDir, "history.sqlite"));
  try {
    db.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA foreign_keys = ON;
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS analysis_jobs (
        id TEXT PRIMARY KEY NOT NULL,
        target_name TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'queued',
        phase TEXT NOT NULL DEFAULT '文本已保存',
        progress INTEGER NOT NULL DEFAULT 2,
        processed_items INTEGER NOT NULL DEFAULT 0,
        total_items INTEGER NOT NULL DEFAULT 0,
        extracted_facts INTEGER NOT NULL DEFAULT 0,
        document_count INTEGER NOT NULL,
        character_count INTEGER NOT NULL,
        deep_mode INTEGER NOT NULL,
        nsfw_enabled INTEGER NOT NULL,
        model TEXT,
        error TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        completed_at INTEGER,
        result_json TEXT
      );
      CREATE INDEX IF NOT EXISTS analysis_jobs_created ON analysis_jobs(created_at DESC, id);
      CREATE TABLE IF NOT EXISTS source_documents (
        id TEXT PRIMARY KEY NOT NULL,
        job_id TEXT NOT NULL REFERENCES analysis_jobs(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        kind TEXT NOT NULL,
        character_count INTEGER NOT NULL,
        chapter_count INTEGER NOT NULL,
        sort_order INTEGER NOT NULL,
        content BLOB NOT NULL
      );
      CREATE INDEX IF NOT EXISTS source_documents_order ON source_documents(job_id, sort_order);
    `);
    return db;
  } catch (cause) {
    db.close();
    throw cause;
  }
}

function transaction<T>(db: DatabaseSync, operation: () => T) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = operation();
    db.exec("COMMIT");
    return result;
  } catch (cause) {
    db.exec("ROLLBACK");
    throw cause;
  }
}

function boundedBody(request: Request, limit: number, message: string) {
  if (Number(request.headers.get("content-length")) > limit) throw new RequestError(413, message);
  let bytes = 0;
  const stream = request.body?.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      bytes += chunk.byteLength;
      if (bytes > limit) controller.error(new RequestError(413, message));
      else controller.enqueue(chunk);
    },
  }));
  return new Response(stream, { headers: request.headers });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function count(value: unknown, maximum = Number.MAX_SAFE_INTEGER) {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(0, Math.min(maximum, Math.floor(value)))
    : null;
}

async function readUploads(request: Request) {
  let form: FormData;
  try {
    form = await boundedBody(request, MAX_UPLOAD_BYTES, "上传内容超过容量限制").formData();
  } catch (cause) {
    if (cause instanceof RequestError) throw cause;
    throw new RequestError(400, "无效的上传请求");
  }
  const raw = form.get("metadata");
  if (typeof raw !== "string") throw new RequestError(400, "缺少任务信息");

  let metadata: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) throw new Error();
    metadata = parsed;
  } catch {
    throw new RequestError(400, "任务信息格式无效");
  }
  const sourceMetadata = metadata.sources ?? [];
  if (!Array.isArray(sourceMetadata) || !sourceMetadata.every(isRecord)) throw new RequestError(400, "书稿信息格式无效");
  const targetName = typeof metadata.targetName === "string" ? metadata.targetName.trim().slice(0, 80) : "";
  if (!targetName) throw new RequestError(400, "缺少任务名称");
  const files = form.getAll("sources");
  if (!files.length || files.length > MAX_SOURCES || !files.every((file): file is File => file instanceof File && file.size > 0)) {
    throw new RequestError(400, `请输入 1～${MAX_SOURCES} 份非空文本`);
  }
  if (files.some((file) => file.size > MAX_SOURCE_BYTES) || files.reduce((sum, file) => sum + file.size, 0) > MAX_TOTAL_BYTES) {
    throw new RequestError(413, "单份文本不得超过 20 MB，总计不得超过 60 MB");
  }

  const sources = await Promise.all(files.map(async (file, index) => {
    const source = sourceMetadata[index];
    return {
      name: (typeof source?.name === "string" && source.name.trim() ? source.name.trim() : file.name).slice(0, 240),
      kind: source?.kind === "paste" ? "paste" : "file",
      characterCount: count(source?.characterCount, MAX_SOURCE_BYTES) ?? 0,
      chapterCount: count(source?.chapterCount, MAX_SOURCE_BYTES) ?? 0,
      content: new Uint8Array(await file.arrayBuffer()),
    };
  }));
  return { metadata, targetName, sources };
}

function saveUploads(db: DatabaseSync, { metadata, targetName, sources }: Awaited<ReturnType<typeof readUploads>>) {
  const id = randomUUID();
  const now = Date.now();
  transaction(db, () => {
    db.prepare(`INSERT INTO analysis_jobs (
      id, target_name, document_count, character_count, deep_mode, nsfw_enabled, model, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      id, targetName, sources.length, sources.reduce((total, source) => total + source.characterCount, 0),
      Number(metadata.deepMode === true), Number(metadata.nsfwEnabled === true),
      typeof metadata.model === "string" ? metadata.model.slice(0, 120) : null, now, now,
    );
    const insertSource = db.prepare(`INSERT INTO source_documents (
      id, job_id, name, kind, character_count, chapter_count, sort_order, content
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
    sources.forEach((source, index) => insertSource.run(
      randomUUID(), id, source.name, source.kind, source.characterCount, source.chapterCount, index, source.content,
    ));
  });
  return json({ id, createdAt: now }, 201);
}

function getDetail(db: DatabaseSync, id: string) {
  const row = db.prepare(`SELECT ${JOB_COLUMNS}, result_json FROM analysis_jobs WHERE id = ?`).get(id) as (JobRow & { result_json: string | null }) | undefined;
  if (!row) throw new RequestError(404, "历史记录不存在");
  const sources = db.prepare(`SELECT id, name, kind, character_count, chapter_count, sort_order
    FROM source_documents WHERE job_id = ? ORDER BY sort_order`).all(id);
  return json({ job: serializeJob(row), sources, result: row.result_json ? JSON.parse(row.result_json) : null });
}

function getSource(db: DatabaseSync, id: string, sourceId: string) {
  const row = db.prepare("SELECT name, content FROM source_documents WHERE job_id = ? AND id = ?")
    .get(id, sourceId) as { name: string; content: Uint8Array } | undefined;
  if (!row) throw new RequestError(404, "上传文本不存在");
  const filename = encodeURIComponent(row.name.toWellFormed()).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16)}`);
  return new Response(new Uint8Array(row.content), {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Content-Disposition": `attachment; filename="source.txt"; filename*=UTF-8''${filename}`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

async function readUpdate(request: Request) {
  try {
    const body: unknown = await boundedBody(request, MAX_RESULT_BYTES, "结果超过保存容量限制").json();
    if (!isRecord(body)) throw new Error();
    return body;
  } catch (cause) {
    if (cause instanceof RequestError) throw cause;
    throw new RequestError(400, "任务更新格式无效");
  }
}

function updateJob(db: DatabaseSync, id: string, body: Record<string, unknown>) {
  return transaction(db, () => {
    const job = db.prepare(`SELECT ${JOB_COLUMNS} FROM analysis_jobs WHERE id = ?`).get(id) as JobRow | undefined;
    if (!job) throw new RequestError(404, "历史记录不存在");
    const status = body.status ?? job.status;
    if (typeof status !== "string" || (!ACTIVE_STATUSES.has(status) && !TERMINAL_STATUSES.has(status))) {
      throw new RequestError(400, "任务状态无效");
    }
    if (TERMINAL_STATUSES.has(job.status) && status === job.status) return json({ ok: true, updatedAt: job.updated_at });
    if (!ACTIVE_STATUSES.has(job.status) || (job.status === "processing" && status === "queued")) {
      throw new RequestError(409, "任务已经结束或状态已变化");
    }
    const proposedProgress = count(body.progress, 99);
    if (status === "processing" && proposedProgress !== null && proposedProgress < job.progress) {
      return json({ ok: true, updatedAt: job.updated_at });
    }
    const completed = status === "completed";
    if (completed && !isRecord(body.result)) throw new RequestError(400, "缺少可保存的提取结果");

    const now = Date.now();
    const nextCount = (value: unknown, current: number) => {
      const incoming = count(value);
      return incoming === null ? current : completed ? incoming : Math.max(current, incoming);
    };
    db.prepare(`UPDATE analysis_jobs SET status = ?, phase = ?, progress = ?, processed_items = ?, total_items = ?,
      extracted_facts = ?, result_json = ?, error = ?, updated_at = ?, completed_at = ? WHERE id = ?`).run(
      status, typeof body.phase === "string" ? body.phase.slice(0, 200) : job.phase,
      completed ? 100 : Math.max(job.progress, proposedProgress ?? job.progress),
      nextCount(body.processedItems, job.processed_items), nextCount(body.totalItems, job.total_items),
      nextCount(body.extractedFacts, job.extracted_facts), completed ? JSON.stringify(body.result) : null,
      typeof body.error === "string" ? body.error.slice(0, 1000) : body.error === null ? null : job.error,
      now, TERMINAL_STATUSES.has(status) ? now : null, id,
    );
    return json({ ok: true, updatedAt: now });
  });
}

export function createHistoryHandler(dataDir: string) {
  let db: DatabaseSync | undefined;
  const database = () => db ??= openDatabase(dataDir);

  async function handle(request: Request): Promise<Response | null> {
    const url = new URL(request.url);
    if (url.pathname !== HISTORY_PATH && !url.pathname.startsWith(`${HISTORY_PATH}/`)) return null;
    const origin = request.headers.get("origin");
    if (!LOOPBACK_HOSTS.has(url.hostname) || (origin !== null && origin !== url.origin)
      || request.headers.get("sec-fetch-site") === "cross-site") {
      return json({ error: "历史记录仅可从本地应用访问" }, 403);
    }

    const route = /^\/api\/history(?:\/([\da-f-]{36})(?:\/sources\/([\da-f-]{36}))?)?\/?$/i.exec(url.pathname);
    if (!route) return json({ error: "历史记录不存在" }, 404);
    const [, id, sourceId] = route;
    try {
      if (!id && request.method === "GET") {
        const rows = database().prepare(`SELECT ${JOB_COLUMNS} FROM analysis_jobs ORDER BY created_at DESC, id LIMIT 80`).all() as JobRow[];
        return json({ user: { displayName: "本地模式" }, items: rows.map(serializeJob) });
      }
      if (!id && request.method === "POST") {
        const upload = await readUploads(request);
        return saveUploads(database(), upload);
      }
      if (id && request.method === "GET") return sourceId ? getSource(database(), id, sourceId) : getDetail(database(), id);
      if (id && !sourceId && request.method === "PATCH") {
        const body = await readUpdate(request);
        return updateJob(database(), id, body);
      }
      if (id && !sourceId && request.method === "DELETE") {
        const result = database().prepare("DELETE FROM analysis_jobs WHERE id = ?").run(id);
        if (!result.changes) throw new RequestError(404, "历史记录不存在");
        return json({ ok: true });
      }
      const allow = !id ? "GET, POST" : sourceId ? "GET" : "GET, PATCH, DELETE";
      return Response.json({ error: "不支持此操作" }, { status: 405, headers: { Allow: allow, "Cache-Control": "private, no-store" } });
    } catch (cause) {
      if (cause instanceof RequestError) return json({ error: cause.message }, cause.status);
      console.error("Unable to access local history", cause);
      return json({ error: "无法访问本地历史，请检查数据目录后重试。" }, 503);
    }
  }

  return Object.assign(handle, {
    close() {
      db?.close();
      db = undefined;
    },
  });
}
