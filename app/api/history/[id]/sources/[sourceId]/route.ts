import { authRequired, getApiUser, privateJson } from "../../../../_lib/auth";
import { ensureHistorySchema, getBindings } from "../../../../_lib/history-store";

type RouteContext = { params: Promise<{ id: string; sourceId: string }> };

export async function GET(request: Request, context: RouteContext) {
  const user = getApiUser(request);
  if (!user) return authRequired();
  await ensureHistorySchema();
  const { id, sourceId } = await context.params;
  const { DB, UPLOADS } = getBindings();
  const source = await DB.prepare(`SELECT source_documents.name, source_documents.object_key
    FROM source_documents JOIN analysis_jobs ON analysis_jobs.id = source_documents.job_id
    WHERE source_documents.id = ? AND source_documents.job_id = ? AND source_documents.owner_id = ?
      AND analysis_jobs.owner_id = ? AND analysis_jobs.status <> 'deleting'`)
    .bind(sourceId, id, user.userId, user.userId).first<{ name: string; object_key: string }>();
  if (!source) return privateJson({ error: "上传文本不存在" }, 404);
  const object = await UPLOADS.get(source.object_key);
  if (!object) return privateJson({ error: "上传文本已不存在" }, 404);
  const name = encodeURIComponent(source.name.toWellFormed()).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16)}`);
  return new Response(object.body, {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Content-Disposition": `attachment; filename="source.txt"; filename*=UTF-8''${name}`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
