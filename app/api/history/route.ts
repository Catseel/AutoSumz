import { authRequired, getApiUser, privateJson } from "../_lib/auth";
import { ensureHistorySchema, getBindings, serializeJob, type JobRow } from "../_lib/history-store";

const MAX_SOURCES = 12;
const MAX_SOURCE_BYTES = 20 * 1024 * 1024;
const MAX_TOTAL_BYTES = 60 * 1024 * 1024;

export async function GET(request: Request) {
  const user = getApiUser(request);
  if (!user) return authRequired();
  await ensureHistorySchema();
  const { DB } = getBindings();
  const result = await DB.prepare(
    "SELECT * FROM analysis_jobs WHERE owner_id = ? ORDER BY created_at DESC LIMIT 80",
  ).bind(user.userId).all<JobRow>();
  return privateJson({ user: { displayName: user.displayName }, items: result.results.map(serializeJob) });
}

export async function POST(request: Request) {
  const user = getApiUser(request);
  if (!user) return authRequired();
  await ensureHistorySchema();
  const { DB, UPLOADS } = getBindings();
  const declaredSize = Number(request.headers.get("content-length"));
  if (declaredSize > MAX_TOTAL_BYTES + 1024 * 1024) return privateJson({ error: "上传内容超过容量限制" }, 413);
  const form = await request.formData().catch(() => null);
  if (!form) return privateJson({ error: "无效的上传请求" }, 400);
  const metadataRaw = form.get("metadata");
  if (typeof metadataRaw !== "string") return privateJson({ error: "缺少任务信息" }, 400);

  let metadata: {
    targetName?: string;
    deepMode?: boolean;
    nsfwEnabled?: boolean;
    model?: string;
    sources?: { name?: string; kind?: string; characterCount?: number; chapterCount?: number }[];
  };
  try {
    metadata = JSON.parse(metadataRaw);
    if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) throw new Error();
    if (metadata.sources && (!Array.isArray(metadata.sources) || metadata.sources.some((source) => !source || typeof source !== "object"))) throw new Error();
  } catch {
    return privateJson({ error: "任务信息格式无效" }, 400);
  }
  const targetName = String(metadata.targetName || "").trim().slice(0, 80);
  const files = form.getAll("sources").filter((value): value is File => value instanceof File);
  if (!targetName) return privateJson({ error: "缺少任务名称" }, 400);
  if (!files.length || files.length > MAX_SOURCES || files.some((file) => !file.size)) return privateJson({ error: `请输入 1～${MAX_SOURCES} 份非空文本` }, 400);
  if (files.some((file) => file.size > MAX_SOURCE_BYTES) || files.reduce((sum, file) => sum + file.size, 0) > MAX_TOTAL_BYTES) {
    return privateJson({ error: "单份文本不得超过 20 MB，总计不得超过 60 MB" }, 413);
  }

  const id = crypto.randomUUID();
  const now = Date.now();
  const stored: { id: string; key: string; file: File; index: number }[] = [];
  try {
    for (let index = 0; index < files.length; index++) {
      const file = files[index];
      const sourceId = crypto.randomUUID();
      const key = `sources/${id}/${sourceId}.txt`;
      await UPLOADS.put(key, file.stream(), { httpMetadata: { contentType: "text/plain; charset=utf-8" } });
      stored.push({ id: sourceId, key, file, index });
    }
    const count = (value: unknown) => Math.max(0, Math.min(MAX_SOURCE_BYTES, Math.floor(Number(value) || 0)));
    const characterCount = stored.reduce((sum, item) => sum + count(metadata.sources?.[item.index]?.characterCount), 0);
    const statements = [
      DB.prepare(`INSERT INTO analysis_jobs (
        id, owner_id, target_name, status, phase, progress, document_count, character_count,
        deep_mode, nsfw_enabled, model, created_at, updated_at
      ) VALUES (?, ?, ?, 'queued', '文本已安全存储', 2, ?, ?, ?, ?, ?, ?, ?)`)
        .bind(id, user.userId, targetName, files.length, characterCount, metadata.deepMode === true ? 1 : 0, metadata.nsfwEnabled === true ? 1 : 0, String(metadata.model || "").slice(0, 120), now, now),
      ...stored.map(({ id: sourceId, key, file, index }) => {
        const sourceMeta = metadata.sources?.[index] || {};
        return DB.prepare(`INSERT INTO source_documents (
          id, job_id, owner_id, name, kind, object_key, character_count, chapter_count, sort_order, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .bind(sourceId, id, user.userId, String(sourceMeta.name || file.name).slice(0, 240), sourceMeta.kind === "paste" ? "paste" : "file", key, count(sourceMeta.characterCount), count(sourceMeta.chapterCount), index, now);
      }),
    ];
    await DB.batch(statements);
    return privateJson({ id, createdAt: now }, 201);
  } catch (cause) {
    await Promise.allSettled(stored.map((item) => UPLOADS.delete(item.key)));
    console.error("Unable to save history task", cause);
    return privateJson({ error: "无法保存任务，请重试" }, 500);
  }
}
