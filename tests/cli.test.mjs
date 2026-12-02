import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../dist/cli.mjs", import.meta.url));
const modelKey = "fixture-only-api-key";
const unsetModelEnv = { ...process.env };
for (const name of ["AUTOSUMZ_BASE_URL", "AUTOSUMZ_API_KEY", "AUTOSUMZ_MODEL", "OPENAI_BASE_URL", "OPENAI_API_KEY", "OPENAI_MODEL"]) {
  delete unsetModelEnv[name];
}

async function runCli(args, cwd, modelEnv = {}) {
  const child = spawn(process.execPath, [cli, ...args], {
    cwd,
    env: { ...unsetModelEnv, ...modelEnv },
    signal: AbortSignal.timeout(15_000),
    windowsHide: true,
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
  child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
  const [code] = await once(child, "close");
  return { code, stdout, stderr };
}

async function workspace(t) {
  const path = await mkdtemp(join(tmpdir(), "autosumz-cli-"));
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}

async function modelFixture(t, respond) {
  const requests = [];
  const server = createServer(async (request, response) => {
    try {
      let body = "";
      for await (const chunk of request) body += chunk;
      const { messages, model } = JSON.parse(body);
      requests.push({ url: request.url, header: request.headers.authorization, model });
      const reply = respond(messages[1].content);
      response.writeHead(reply.status ?? 200, { "Content-Type": "application/json" });
      response.end(JSON.stringify(reply.status
        ? { error: { message: reply.error } }
        : { choices: [{ message: { content: JSON.stringify(reply) } }] }));
    } catch (error) {
      response.writeHead(500, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ error: { message: error.message } }));
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return { baseUrl: `http://127.0.0.1:${server.address().port}/v1/`, requests };
}

function sourceId(prompt) {
  return prompt.match(/\[SOURCE_ID=([^｜]+)/)?.[1];
}

test("CLI analyzes several text files with model environment and separates JSON from progress", async (t) => {
  const cwd = await workspace(t);
  const first = "第一章 入城\n沈舟穿灰布长袍";
  const second = "第二章 出城\n沈舟披墨绿斗篷";
  await writeFile(join(cwd, "卷 一.txt"), first);
  await writeFile(join(cwd, "卷二.md"), second);
  const fixture = await modelFixture(t, (prompt) => {
    if (prompt.startsWith("目标人物：")) return { aliases: [] };
    if (prompt.startsWith("抽取「")) {
      const quote = prompt.includes("墨绿斗篷") ? "沈舟披墨绿斗篷" : "沈舟穿灰布长袍";
      return { facts: [{ category: "clothing", value: quote, quote, sourceId: sourceId(prompt), sensitivity: "safe" }] };
    }
    if (prompt.startsWith("为「")) return { summary: "此卷记录沈舟的换装", evidenceIds: [] };
    return { overview: "衣着随行程变化。", stages: [{ title: "出入城", evidenceIds: ["F0001", "F0002"] }] };
  });
  const result = await runCli(["--character", "沈舟", "--deep", "--json", "卷 一.txt", "卷二.md"], cwd, {
    AUTOSUMZ_BASE_URL: fixture.baseUrl,
    AUTOSUMZ_API_KEY: modelKey,
    AUTOSUMZ_MODEL: "fixture-model",
    OPENAI_BASE_URL: "http://127.0.0.1:1/wrong",
    OPENAI_API_KEY: "lower-priority-key",
    OPENAI_MODEL: "lower-priority-model",
  });
  assert.equal(result.code, 0, result.stderr);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.profile.name, "沈舟");
  assert.equal(payload.nsfwEnabled, false);
  assert.deepEqual(payload.sources.map((source) => source.name), ["卷 一.txt", "卷二.md"]);
  assert.deepEqual(payload.facts.map((fact) => fact.quote), ["沈舟穿灰布长袍", "沈舟披墨绿斗篷"]);
  assert.ok(payload.facts.every((fact) => fact.verified));
  assert.match(result.stderr, /\[\d+%\] 正在提取证据/);
  assert.match(result.stderr, /\[100%\] 完成/);
  assert.ok(fixture.requests.length >= 4);
  assert.ok(fixture.requests.every(({ url, header, model }) =>
    url === "/v1/chat/completions" && header === `Bearer ${modelKey}` && model === "fixture-model"));
  assert.ok(!result.stdout.includes(modelKey) && !result.stderr.includes(modelKey));
});

test("CLI writes a JSON output file and protects it from overwrite", async (t) => {
  const cwd = await workspace(t);
  const fixture = await modelFixture(t, (prompt) => ({
    facts: [{ category: "architecture", value: "灰瓦屋顶", quote: "屋顶覆灰瓦", sourceId: sourceId(prompt), sensitivity: "safe" }],
  }));
  await writeFile(join(cwd, "山居.txt"), "第一章 雪后\n屋顶覆灰瓦。");
  const args = ["--descriptions", "--nsfw", "--out", "报告.json", "山居.txt"];
  const env = { OPENAI_BASE_URL: fixture.baseUrl, OPENAI_API_KEY: modelKey, OPENAI_MODEL: "fallback-model" };
  const result = await runCli(args, cwd, env);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stdout, "");
  const path = join(cwd, "报告.json");
  const original = await readFile(path, "utf8");
  const payload = JSON.parse(original);
  assert.equal(payload.mode, "descriptions");
  assert.equal(payload.nsfwEnabled, true);
  assert.equal(payload.facts[0].category, "architecture");
  assert.equal(fixture.requests[0].model, "fallback-model");
  assert.equal(fixture.requests[0].header, `Bearer ${modelKey}`);
  const duplicate = await runCli(args, cwd, env);
  assert.equal(duplicate.code, 1);
  assert.match(duplicate.stderr, /输出文件已存在/);
  assert.equal(await readFile(path, "utf8"), original);
  assert.equal(fixture.requests.length, 1);
});

test("CLI help needs no model settings and model errors do not echo the key", async (t) => {
  const cwd = await workspace(t);
  const help = await runCli(["--help"], cwd);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /--character/);
  assert.equal(help.stderr, "");
  const fixture = await modelFixture(t, () => ({ status: 401, error: `认证失败 ${modelKey}` }));
  await writeFile(join(cwd, "sample.txt"), "沈舟穿灰布长袍。");
  const failed = await runCli(["-c", "沈舟", "sample.txt"], cwd, {
    AUTOSUMZ_BASE_URL: fixture.baseUrl,
    AUTOSUMZ_API_KEY: modelKey,
  });
  assert.equal(failed.code, 1);
  assert.equal(failed.stdout, "");
  assert.match(failed.stderr, /认证失败 \[密钥已隐藏\]/);
  assert.ok(!failed.stderr.includes(modelKey));
});
