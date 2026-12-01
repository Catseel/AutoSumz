import { authRequired, getApiUser, privateJson } from "../../_lib/auth";
import { ensureHistorySchema, getBindings, serializeJob, type JobRow } from "../../_lib/history-store";

type RouteContext = { params: Promise<{ id: string }> };
const writableStatuses = ["queued", "processing", "completed", "failed", "cancelled"];
const terminalStatuses = ["completed", "failed", "cancelled"];
const MAX_RESULT_BYTES = 24 * 1024 * 1024;

async function ownedJob(id: string, ownerId: string) {
  const { DB } = getBindings();
  return DB.prepare("SELECT * FROM analysis_jobs WHERE id = ? AND owner_id = ?")
    .bind(id, ownerId).first<JobRow>();
}

export async function GET(request: Request, context: RouteContext) {
  const user = getApiUser(request);
  if (!user) return authRequired();
  await ensureHistorySchema();
  const { id } = await context.params;
  const { DB, UPLOADS } = getBindings();
  const job = await ownedJob(id, user.userId);
  if (!job) return privateJson({ error: "历史记录不存在" }, 404);
  const sources = await DB.prepare(
    "SELECT id, name, kind, character_count, chapter_count, sort_order FROM source_documents WHERE job_id = ? AND owner_id = ? ORDER BY sort_order",
  ).bind(id, user.userId).all<Record<string, string | number>>();
  const object = job.status !== "deleting" && job.result_key ? await UPLOADS.get(job.result_key) : null;
  return privateJson({ job: serializeJob(job), sources: sources.results, result: object ? await object.json() : null });
}

function optionalCount(value: unknown, maximum = Number.MAX_SAFE_INTEGER) {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(0, Math.min(maximum, Math.floor(value)))
    : null;
}

export async function PATCH(request: Request, context: RouteContext) {
  const user = getApiUser(request);
  if (!user) return authRequired();
  await ensureHistorySchema();
  const { id } = await context.params;
  const { DB, UPLOADS } = getBindings();
  const job = await ownedJob(id, user.userId);
  if (!job) return privateJson({ error: "历史记录不存在" }, 404);

  if (Number(request.headers.get("content-length")) > MAX_RESULT_BYTES) return privateJson({ error: "结果超过保存容量限制" }, 413);
  const text = await request.text();
  if (new TextEncoder().encode(text).length > MAX_RESULT_BYTES) return privateJson({ error: "结果超过保存容量限制" }, 413);
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(text);
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error();
  } catch {
    return privateJson({ error: "任务更新格式无效" }, 400);
  }

  const status = body.status === undefined ? job.status : String(body.status);
  if (!writableStatuses.includes(status)) return privateJson({ error: "任务状态无效" }, 400);
  if (terminalStatuses.includes(job.status) && status === job.status) return privateJson({ ok: true });
  if (!["queued", "processing"].includes(job.status) || (job.status === "processing" && status === "queued")) {
    return privateJson({ error: "任务已经结束或正在删除" }, 409);
  }
  if (status === "completed" && (!body.result || typeof body.result !== "object" || Array.isArray(body.result))) {
    return privateJson({ error: "缺少可保存的提取结果" }, 400);
  }

  const now = Date.now();
  const progress = status === "completed" ? 100 : optionalCount(body.progress, 99);
  const resultKey = status === "completed" ? `results/${id}/${crypto.randomUUID()}.json` : null;
  try {
    if (resultKey) await UPLOADS.put(resultKey, JSON.stringify(body.result), { httpMetadata: { contentType: "application/json; charset=utf-8" } });
    const updated = await DB.prepare(`UPDATE analysis_jobs SET
        status = ?, phase = COALESCE(?, phase), progress = MAX(progress, COALESCE(?, progress)),
        processed_items = MAX(processed_items, COALESCE(?, processed_items)),
        total_items = MAX(total_items, COALESCE(?, total_items)),
        extracted_facts = MAX(extracted_facts, COALESCE(?, extracted_facts)),
        result_key = COALESCE(?, result_key), error = ?, updated_at = ?, completed_at = ?
      WHERE id = ? AND owner_id = ?
        AND (status = 'queued' OR (status = 'processing' AND ? <> 'queued'))
        AND (? <> 'processing' OR ? IS NULL OR progress <= ?)
      RETURNING id`)
      .bind(
        status,
        typeof body.phase === "string" ? body.phase.slice(0, 200) : null,
        progress,
        optionalCount(body.processedItems), optionalCount(body.totalItems), optionalCount(body.extractedFacts),
        resultKey,
        typeof body.error === "string" ? body.error.slice(0, 1000) : null,
        now, terminalStatuses.includes(status) ? now : null,
        id, user.userId, status, status, progress, progress,
      ).first<{ id: string }>();

    if (updated) return privateJson({ ok: true, updatedAt: now });
  } catch (cause) {
    if (resultKey) {
      const current = await ownedJob(id, user.userId).catch(() => undefined);
      if (current?.result_key === resultKey) return privateJson({ ok: true, updatedAt: now });
      if (current !== undefined) await UPLOADS.delete(resultKey).catch(console.error);
    }
    console.error("Unable to persist history progress", cause);
    return privateJson({ error: "无法保存任务更新，请重试" }, 503);
  }

  if (resultKey) await UPLOADS.delete(resultKey).catch(console.error);
  const current = await ownedJob(id, user.userId);
  if (current?.status === status) return privateJson({ ok: true });
  return privateJson({ error: "任务状态已变化，请刷新历史" }, 409);
}

export async function DELETE(request: Request, context: RouteContext) {
  const user = getApiUser(request);
  if (!user) return authRequired();
  await ensureHistorySchema();
  const { id } = await context.params;
  const { DB, UPLOADS } = getBindings();
  const job = await DB.prepare(
    "UPDATE analysis_jobs SET status = 'deleting', phase = '正在清理存储' WHERE id = ? AND owner_id = ? RETURNING result_key",
  ).bind(id, user.userId).first<{ result_key: string | null }>();
  if (!job) return privateJson({ error: "历史记录不存在" }, 404);
  try {
    const { results } = await DB.prepare("SELECT object_key FROM source_documents WHERE job_id = ? AND owner_id = ?")
      .bind(id, user.userId).all<{ object_key: string }>();
    const keys = results.map((item) => item.object_key);
    if (job.result_key) keys.push(job.result_key);
    if (keys.length) await UPLOADS.delete(keys);
    await DB.batch([
      DB.prepare("DELETE FROM source_documents WHERE job_id = ? AND owner_id = ?").bind(id, user.userId),
      DB.prepare("DELETE FROM analysis_jobs WHERE id = ? AND owner_id = ?").bind(id, user.userId),
    ]);
    return privateJson({ ok: true });
  } catch (cause) {
    console.error("Unable to delete history objects", cause);
    return privateJson({ error: "未能清理所有文件，历史索引已保留。请重试删除。" }, 503);
  }
}
