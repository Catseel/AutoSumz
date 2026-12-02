import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

const { default: worker } = await import("../dist/server/index.js");
const schema = readFileSync(new URL("../drizzle/0000_lowly_meltdown.sql", import.meta.url), "utf8");
const ctx = { waitUntil() {}, passThroughOnException() {} };

function fixture(t) {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  sqlite.exec(schema);
  const blobs = new Map();
  const DB = {
    prepare(sql) {
      const statement = sqlite.prepare(sql);
      const bind = (...values) => ({
        bind,
        async all() { return { success: true, results: statement.all(...values) }; },
        async first() { return statement.get(...values) ?? null; },
        async run() { statement.run(...values); return { success: true }; },
      });
      return bind();
    },
    async batch(statements) { return Promise.all(statements.map((statement) => statement.run())); },
  };
  const UPLOADS = {
    failDelete: false,
    async put(key, data) { blobs.set(key, await new Response(data).arrayBuffer()); },
    async get(key) {
      const data = blobs.get(key);
      return data ? new Response(data) : null;
    },
    async delete(keys) {
      if (UPLOADS.failDelete) throw new Error("synthetic R2 outage");
      for (const key of [keys].flat()) blobs.delete(key);
    },
  };
  function request(path = "", { user, local, body, headers: requestHeaders, ...options } = {}) {
    const headers = new Headers(requestHeaders);
    if (user) {
      headers.set("oai-authenticated-user-id", user);
      headers.set("oai-authenticated-user-email", user + "@example.test");
    }
    if (body && !(body instanceof FormData)) {
      headers.set("Content-Type", "application/json");
      body = JSON.stringify(body);
    }
    return worker.fetch(new Request("http://localhost/api/history" + path, { ...options, body, headers }), {
      ASSETS: { fetch: async () => new Response(null, { status: 404 }) },
      DB, UPLOADS, ...(local ? { AUTOSUMZ_LOCAL_PREVIEW: "1" } : {}),
    }, ctx);
  }
  return { request, UPLOADS, blobs };
}

function upload() {
  const form = new FormData();
  form.set("metadata", JSON.stringify({
    targetName: "景色与建筑",
    sources: [{ name: "山门.txt", kind: "file", characterCount: 8, chapterCount: 1 },
      { name: "竹林", kind: "paste", characterCount: 5, chapterCount: 1 }],
  }));
  form.append("sources", new Blob(["青石垒起两座山门"]), "mountain.txt");
  form.append("sources", new Blob(["风吹过竹林"]), "bamboo.txt");
  return form;
}

test("history protects every route, keeps cancellation counters, and restores original uploads", async (t) => {
  const { request } = fixture(t);
  assert.equal((await request()).status, 401);
  assert.equal((await request("", { local: true })).status, 200);
  const registered = await request("", { user: "alice", method: "POST", body: upload() });
  assert.equal(registered.status, 201);
  const { id } = await registered.json();
  const path = "/" + id;
  const asAlice = (suffix = "", init = {}) => request(path + suffix, { user: "alice", ...init });
  const detail = await (await asAlice()).json();
  assert.deepEqual(detail.sources.map((source) => source.name), ["山门.txt", "竹林"]);
  const source = "/sources/" + detail.sources[0].id;
  for (const [method, suffix] of [["GET", ""], ["GET", source], ["PATCH", ""], ["DELETE", ""]]) {
    assert.equal((await request(path + suffix, { user: "bob", method })).status, 404);
  }
  assert.deepEqual((await (await request("", { user: "bob" })).json()).items, []);
  const file = await asAlice(source);
  assert.equal(await file.text(), "青石垒起两座山门");
  assert.match(file.headers.get("content-disposition"), /attachment; /);
  assert.match(file.headers.get("cache-control"), /no-store/);
  const stage = { status: "processing", progress: 37, processedItems: 2, totalItems: 5, extractedFacts: 4 };
  assert.equal((await asAlice("", { method: "PATCH", body: stage })).status, 200);
  assert.equal((await asAlice("", { method: "PATCH", body: { status: "cancelled", progress: 0 } })).status, 200);
  assert.equal((await asAlice("", { method: "PATCH", body: stage })).status, 409);
  const stopped = (await (await asAlice()).json()).job;
  assert.deepEqual([stopped.status, stopped.progress, stopped.processedItems, stopped.totalItems, stopped.extractedFacts], ["cancelled", 37, 2, 5, 4]);
});

test("completed results reopen and failed object deletion leaves a retryable history index", async (t) => {
  const { request, UPLOADS, blobs } = fixture(t);
  const user = "alice";
  const registered = await request("", { user, method: "POST", body: upload() });
  assert.equal(registered.status, 201);
  const { id } = await registered.json();
  const path = "/" + id;
  const result = { mode: "descriptions", profile: { name: "景色与建筑" }, facts: [] };
  assert.equal((await request(path, { user, method: "PATCH", body: { status: "completed", result } })).status, 200);
  assert.deepEqual((await (await request(path, { user })).json()).result, result);
  assert.equal(blobs.size, 3);
  UPLOADS.failDelete = true;
  assert.equal((await request(path, { user, method: "DELETE" })).status, 503);
  assert.equal((await (await request(path, { user })).json()).job.status, "deleting");
  assert.equal(blobs.size, 3);
  UPLOADS.failDelete = false;
  assert.equal((await request(path, { user, method: "DELETE" })).status, 200);
  assert.equal((await request(path, { user })).status, 404);
  assert.equal(blobs.size, 0);
});
