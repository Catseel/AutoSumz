import { chatGPTSignInPath, readChatGPTUser } from "../../chatgpt-auth";

type ApiUser = { userId: string; displayName: string };

export function getApiUser(request: Request): ApiUser | null {
  const env = (globalThis as typeof globalThis & {
    __AUTOSUMZ_ENV__?: { AUTOSUMZ_LOCAL_PREVIEW?: string };
  }).__AUTOSUMZ_ENV__;
  const host = new URL(request.url).hostname;
  if (env?.AUTOSUMZ_LOCAL_PREVIEW === "1" && ["127.0.0.1", "localhost", "[::1]"].includes(host)) {
    return { userId: "local-development-user", displayName: "本地模式" };
  }

  const user = readChatGPTUser(request.headers);
  return user && { userId: user.userId, displayName: user.displayName };
}

export function privateJson(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
}

export function authRequired() {
  return privateJson({ error: "请先登录以保存和查看个人历史。", signInUrl: chatGPTSignInPath("/") }, 401);
}
