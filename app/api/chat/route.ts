const MAX_BODY_SIZE = 160_000;

function error(message: string, status: number) {
  return Response.json({ error: { message } }, { status });
}

export async function POST(request: Request) {
  const apiKey = request.headers.get("x-api-key")?.trim();
  if (!apiKey) return error("缺少 API Key", 401);

  const raw = await request.text();
  if (raw.length > MAX_BODY_SIZE) return error("单次分析内容过长，请使用标准精读模式", 413);

  let body: Record<string, unknown>;
  try {
    body = JSON.parse(raw);
    if (!body || typeof body !== "object" || !Array.isArray(body.messages) || typeof body.model !== "string") {
      return error("请求格式无效", 400);
    }
  } catch { return error("请求格式无效", 400); }

  let endpoint: URL;
  try { endpoint = new URL(String(body.baseUrl || "https://api.openai.com/v1")); } catch { return error("API 地址无效", 400); }
  if (endpoint.username || endpoint.password || endpoint.search || endpoint.hash) return error("API 地址不能包含凭据、查询参数或片段", 400);
  const isLocal = ["localhost", "127.0.0.1", "[::1]"].includes(endpoint.hostname);
  if (endpoint.protocol !== "https:" && !(endpoint.protocol === "http:" && isLocal)) {
    return error("API 地址必须使用 HTTPS", 400);
  }
  endpoint.pathname = `${endpoint.pathname.replace(/\/+$/, "")}/chat/completions`;

  const upstreamBody = {
    model: body.model,
    messages: body.messages,
    temperature: body.temperature ?? 0.1,
    response_format: body.response_format,
  };

  try {
    const upstream = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(upstreamBody),
      redirect: "error",
      signal: request.signal,
    });
    const text = await upstream.text();
    return new Response(text, { status: upstream.status, headers: { "Content-Type": upstream.headers.get("content-type") || "application/json", "Cache-Control": "no-store" } });
  } catch (cause) {
    return error(cause instanceof Error ? `无法连接模型服务：${cause.message}` : "无法连接模型服务", 502);
  }
}
