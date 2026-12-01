import assert from "node:assert/strict";
import test from "node:test";

async function render() {
  const workerUrl = new URL("../dist/server/index.js", import.meta.url);
  workerUrl.searchParams.set("test", `${process.pid}-${Date.now()}`);
  const { default: worker } = await import(workerUrl.href);
  return worker.fetch(new Request("http://localhost/", { headers: { accept: "text/html" } }), { ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) } }, { waitUntil() {}, passThroughOnException() {} });
}

test("renders the novel profiler shell", async () => {
  const response = await render();
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /墨鉴/);
  assert.match(html, /人物侧写工坊/);
  assert.match(html, /长篇小说/);
  assert.match(html, /multi-workspace/);
  assert.match(html, /main-nav/);
  assert.match(html, /safety-setting/);
  assert.match(html, /景色与建筑/);
  assert.match(html, /我的历史/);
  assert.doesNotMatch(html, /signin-|登录以保存历史/);
  assert.doesNotMatch(html, /codex-preview/);
  assert.doesNotMatch(html, /react-loading-skeleton/);
});
