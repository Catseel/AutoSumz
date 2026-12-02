import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createHistoryHandler } from "../server/history.ts";

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "autosumz-history-"));
  let handler = createHistoryHandler(dir);
  t.after(() => {
    handler.close();
    rmSync(dir, { recursive: true, force: true });
  });

  function request(path = "", { body, headers: requestHeaders, host = "127.0.0.1:3000", ...options } = {}) {
    const headers = new Headers(requestHeaders);
    if (body && !(body instanceof FormData)) {
      headers.set("Content-Type", "application/json");
      body = JSON.stringify(body);
    }
    return handler(new Request(`http://${host}/api/history${path}`, { ...options, body, headers }));
  }

  return {
    request,
    reopen() {
      handler.close();
      handler = createHistoryHandler(dir);
    },
  };
}

function upload() {
  const form = new FormData();
  form.set("metadata", JSON.stringify({
    targetName: "景色与建筑",
    sources: [
      { name: "山门.txt", kind: "file", characterCount: 8, chapterCount: 1 },
      { name: "竹林", kind: "paste", characterCount: 5, chapterCount: 1 },
    ],
  }));
  form.append("sources", new Blob(["青石垒起两座山门"]), "mountain.txt");
  form.append("sources", new Blob(["风吹过竹林"]), "bamboo.txt");
  return form;
}

async function register(request) {
  const response = await request("", { method: "POST", body: upload() });
  assert.equal(response.status, 201);
  const { id } = await response.json();
  return "/" + id;
}

test("local history works without login and rejects external origins", async (t) => {
  const { request } = fixture(t);
  const history = await request();
  assert.equal(history.status, 200);
  assert.match(history.headers.get("cache-control"), /private, no-store/);
  assert.deepEqual(await history.json(), { user: { displayName: "本地模式" }, items: [] });
  assert.equal((await request("", { host: "public.invalid" })).status, 403);
  assert.equal((await request("", {
    method: "POST", body: upload(), headers: { origin: "http://public.invalid" },
  })).status, 403);
  assert.equal((await request("", { headers: { "sec-fetch-site": "cross-site" } })).status, 403);
});

test("history preserves cancellation counters and ordered original uploads", async (t) => {
  const { request } = fixture(t);
  const path = await register(request);
  const detail = await (await request(path)).json();
  assert.deepEqual(detail.sources.map(({ name, kind }) => [name, kind]), [["山门.txt", "file"], ["竹林", "paste"]]);
  const source = `${path}/sources/${detail.sources[0].id}`;
  const file = await request(source);
  assert.equal(await file.text(), "青石垒起两座山门");
  assert.match(file.headers.get("content-disposition"), /attachment; /);
  assert.match(file.headers.get("cache-control"), /no-store/);
  assert.equal((await request(source.replace(path, "/00000000-0000-4000-8000-000000000000"))).status, 404);

  const stage = { status: "processing", progress: 37, processedItems: 2, totalItems: 5, extractedFacts: 4 };
  assert.equal((await request(path, { method: "PATCH", body: stage })).status, 200);
  assert.equal((await request(path, { method: "PATCH", body: { status: "cancelled", progress: 0 } })).status, 200);
  assert.equal((await request(path, { method: "PATCH", body: stage })).status, 409);
  const stopped = (await (await request(path)).json()).job;
  assert.deepEqual([stopped.status, stopped.progress, stopped.processedItems, stopped.totalItems, stopped.extractedFacts], ["cancelled", 37, 2, 5, 4]);
});

test("finished results and sources persist across reopen and delete together", async (t) => {
  const { request, reopen } = fixture(t);
  const path = await register(request);
  const result = { mode: "descriptions", profile: { name: "景色与建筑" }, facts: [] };
  assert.equal((await request(path, { method: "PATCH", body: { status: "completed", result } })).status, 200);
  reopen();

  const detail = await (await request(path)).json();
  assert.equal(detail.job.progress, 100);
  assert.deepEqual(detail.result, result);
  const source = `${path}/sources/${detail.sources[0].id}`;
  assert.equal(await (await request(source)).text(), "青石垒起两座山门");
  assert.equal((await request(path, { method: "DELETE" })).status, 200);
  reopen();
  assert.equal((await request(path)).status, 404);
  assert.equal((await request(source)).status, 404);
  assert.deepEqual((await (await request()).json()).items, []);
});

test("malformed uploads and completion updates leave history consistent", async (t) => {
  const { request } = fixture(t);
  const invalidUpload = new FormData();
  invalidUpload.set("metadata", "null");
  assert.equal((await request("", { method: "POST", body: invalidUpload })).status, 400);
  assert.equal((await request("", {
    method: "POST", body: upload(), headers: { "content-length": String(62 * 1024 * 1024) },
  })).status, 413);
  assert.deepEqual((await (await request()).json()).items, []);

  const path = await register(request);
  assert.equal((await request(path, { method: "PATCH", body: { status: "completed" } })).status, 400);
  assert.equal((await (await request(path)).json()).job.status, "queued");
});
