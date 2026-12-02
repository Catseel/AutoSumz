import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { homedir } from "node:os";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { POST as chat } from "../app/api/chat/route";
import { createHistoryHandler } from "./history";

const host = "127.0.0.1";
const clientDir = fileURLToPath(new URL("./client/", import.meta.url));
const maxBodyBytes = 62 * 1024 * 1024;
const contentTypes: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png",
  ".jpg": "image/jpeg", ".ico": "image/x-icon", ".woff2": "font/woff2",
};

function dataDirectory() {
  if (process.env.AUTOSUMZ_DATA_DIR) return resolve(process.env.AUTOSUMZ_DATA_DIR);
  if (process.platform === "win32") {
    return join(process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local"), "AutoSumz");
  }
  if (process.platform === "darwin") return join(homedir(), "Library", "Application Support", "AutoSumz");
  return join(process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "autosumz");
}

function portArgument() {
  const args = process.argv.slice(2);
  if (!args.length) return 3000;
  const port = Number(args[1]);
  if (args.length !== 2 || args[0] !== "--port" || !/^\d{1,5}$/.test(args[1]) || port > 65535) {
    throw new Error("用法：npm start -- --port <0–65535>");
  }
  return port;
}

function fail(outgoing: ServerResponse, status: number, message: string) {
  outgoing.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  outgoing.end(JSON.stringify({ error: message }));
}

function requestBody(incoming: IncomingMessage, limit: number, onLimit: () => void) {
  let size = 0;
  // Node exposes the same Web Stream at runtime, but its declarations differ from the DOM library.
  const stream = Readable.toWeb(incoming) as unknown as ReadableStream<Uint8Array>;
  return stream.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      size += chunk.byteLength;
      if (size > limit) {
        onLimit();
        controller.error(new Error("请求体过大"));
        return;
      }
      controller.enqueue(chunk);
    },
  }));
}

async function sendWebResponse(outgoing: ServerResponse, response: Response) {
  outgoing.writeHead(response.status, Object.fromEntries(response.headers));
  if (!response.body) { outgoing.end(); return; }
  await pipeline(Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]), outgoing);
}

const history = createHistoryHandler(dataDirectory());
const server = createServer(async (incoming, outgoing) => {
  outgoing.setHeader("X-Content-Type-Options", "nosniff");
  outgoing.setHeader("X-Frame-Options", "DENY");
  outgoing.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  outgoing.setHeader("Referrer-Policy", "no-referrer");
  const address = server.address();
  if (!address || typeof address === "string") { fail(outgoing, 503, "服务未就绪"); return; }
  const authority = address.port === 80 ? host : `${host}:${address.port}`;
  const origin = `http://${authority}`;
  if (incoming.headers.host !== authority || (incoming.headers.origin && incoming.headers.origin !== origin)
    || incoming.headers["sec-fetch-site"] === "cross-site") {
    fail(outgoing, 403, "仅允许从 AutoSumz 本机界面访问"); return;
  }

  let oversize = false;
  try {
    const rawPath = incoming.url || "/";
    if (!rawPath.startsWith("/") || rawPath.startsWith("//")) { fail(outgoing, 400, "无效请求地址"); return; }
    const url = new URL(rawPath, origin);
    if (url.origin !== origin) { fail(outgoing, 400, "无效请求地址"); return; }
    const method = incoming.method || "GET";

    if (url.pathname.startsWith("/api/")) {
      const headers = new Headers();
      for (const [key, value] of Object.entries(incoming.headers)) {
        if (typeof value === "string") headers.set(key, value);
        else if (value) for (const item of value) headers.append(key, item);
      }
      const limit = url.pathname === "/api/chat" ? 640_000 : maxBodyBytes;
      if (Number(headers.get("content-length")) > limit) { fail(outgoing, 413, "请求体过大"); return; }
      const abort = new AbortController();
      outgoing.once("close", () => { if (!outgoing.writableFinished) abort.abort(); });
      const init: RequestInit & { duplex?: "half" } = { method, headers, signal: abort.signal };
      if (method !== "GET" && method !== "HEAD") {
        init.body = requestBody(incoming, limit, () => { oversize = true; });
        init.duplex = "half";
      }
      const request = new Request(url, init);
      const response = url.pathname === "/api/chat"
        ? method === "POST" ? await chat(request) : new Response(null, { status: 405, headers: { Allow: "POST" } })
        : await history(request);
      if (oversize) { fail(outgoing, 413, "请求体过大"); return; }
      if (response) await sendWebResponse(outgoing, response);
      else fail(outgoing, 404, "接口不存在");
      return;
    }

    if (method !== "GET" && method !== "HEAD") { fail(outgoing, 405, "不支持此请求方法"); return; }
    let pathname: string;
    try { pathname = decodeURIComponent(url.pathname); }
    catch { fail(outgoing, 400, "无效请求地址"); return; }
    const file = resolve(clientDir, pathname === "/" ? "index.html" : `.${pathname}`);
    const rel = relative(clientDir, file);
    if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) { fail(outgoing, 404, "页面不存在"); return; }
    const info = await stat(file).catch(() => null);
    if (!info?.isFile()) { fail(outgoing, 404, "页面不存在"); return; }
    outgoing.writeHead(200, {
      "Content-Type": contentTypes[extname(file)] || "application/octet-stream",
      "Content-Length": info.size,
      "Cache-Control": rel.startsWith(`assets${sep}`) ? "public, max-age=31536000, immutable" : "no-cache",
    });
    if (method === "HEAD") outgoing.end();
    else await pipeline(createReadStream(file), outgoing);
  } catch (error) {
    if (outgoing.destroyed) return;
    if (outgoing.headersSent) { outgoing.destroy(); return; }
    if (oversize) { fail(outgoing, 413, "请求体过大"); return; }
    console.error("AutoSumz 本机请求失败:", error instanceof Error ? error.name : "Error");
    fail(outgoing, 500, "本机请求处理失败，请检查数据目录是否可写");
  }
});

function stop() {
  server.close(() => history.close());
  server.closeIdleConnections();
}

try {
  const port = portArgument();
  server.on("error", (error) => {
    console.error(`AutoSumz 启动失败：${error.message}。可用 --port 另选端口。`);
    process.stdin.pause();
    process.exitCode = 1;
  });
  server.listen(port, host, () => {
    const address = server.address();
    if (address && typeof address !== "string") console.log(`AUTOSUMZ_URL=http://${host}${address.port === 80 ? "" : `:${address.port}`}`);
  });
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  if (process.env.AUTOSUMZ_LAUNCHED === "1") {
    process.stdin.resume();
    process.stdin.once("end", stop);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
