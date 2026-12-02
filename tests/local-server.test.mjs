import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, get } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { fileURLToPath } from "node:url";

async function launch(t) {
  const dataDir = await mkdtemp(join(tmpdir(), "autosumz-server-test-"));
  const child = spawn(process.execPath, [fileURLToPath(new URL("../dist/server.mjs", import.meta.url)), "--port", "0"], {
    env: { ...process.env, AUTOSUMZ_DATA_DIR: dataDir, AUTOSUMZ_LAUNCHED: "1" },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const exited = once(child, "exit");
  t.after(async () => {
    child.stdin.end();
    const force = setTimeout(() => child.kill(), 3000);
    try { await exited; } finally { clearTimeout(force); await rm(dataDir, { recursive: true, force: true }); }
  });
  let stderr = "";
  child.stderr.on("data", (data) => { stderr += data.toString(); });
  const output = createInterface({ input: child.stdout });
  const url = await Promise.race([
    (async () => {
      for await (const line of output) if (line.startsWith("AUTOSUMZ_URL=")) return line.slice(13);
      throw new Error(`服务没有输出地址: ${stderr}`);
    })(),
    exited.then(([code]) => { throw new Error(`服务退出 ${code}: ${stderr}`); }),
  ]);
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/);
  return { url, child, exited };
}

function statusWithHeaders(url, headers) {
  return new Promise((resolve, reject) => {
    get(url, { headers }, (response) => {
      response.resume();
      resolve(response.statusCode);
    }).on("error", reject);
  });
}

test("serves built UI, proxies model traffic, protects local history and exits with its launcher", { timeout: 20_000 }, async (t) => {
  const { url, child, exited } = await launch(t);
  const response = await fetch(url);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  const html = await response.text();
  assert.match(html, /墨鉴｜长篇小说人物侧写工坊/);
  assert.doesNotMatch(html, /signin-|\/app\/main\.tsx/);
  const assets = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((match) => match[1]);
  assert.equal(assets.length, 2);
  for (const path of assets) {
    const asset = await fetch(url + path);
    assert.equal(asset.status, 200);
    assert.match(asset.headers.get("content-type"), /javascript|css/);
    await asset.arrayBuffer();
  }
  const history = await fetch(url + "/api/history");
  assert.equal(history.status, 200);
  assert.deepEqual((await history.json()).items, []);
  assert.equal(await statusWithHeaders(url + "/api/history", { Origin: "https://example.test" }), 403);
  assert.equal(await statusWithHeaders(url + "/api/history", { Host: "example.test" }), 403);
  assert.equal(await statusWithHeaders(url + "/api/history", { "Sec-Fetch-Site": "cross-site" }), 403);
  assert.equal((await fetch(url + "/%2e%2e%2fserver.mjs")).status, 404);

  const upstream = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ authorization: request.headers.authorization, path: request.url, body: JSON.parse(Buffer.concat(chunks).toString()) }));
  });
  upstream.listen(0, "127.0.0.1");
  await once(upstream, "listening");
  t.after(() => new Promise((resolve) => upstream.close(resolve)));
  const modelResponse = await fetch(url + "/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Api-Key": "test-key", Origin: url },
    body: JSON.stringify({ model: "fixture", messages: [], baseUrl: `http://127.0.0.1:${upstream.address().port}/v1/` }),
  });
  assert.equal(modelResponse.status, 200);
  assert.deepEqual(await modelResponse.json(), { authorization: "Bearer test-key", path: "/v1/chat/completions", body: { model: "fixture", messages: [], temperature: 0.1 } });
  const badMethod = await fetch(url + "/api/chat");
  assert.equal(badMethod.status, 405);
  const badEndpoint = await fetch(url + "/api/chat", {
    method: "POST",
    headers: { "X-Api-Key": "test-key" },
    body: JSON.stringify({ model: "fixture", messages: [], baseUrl: "file://localhost/tmp/model" }),
  });
  assert.equal(badEndpoint.status, 400);
  child.stdin.end();
  assert.equal((await exited)[0], 0);
});
