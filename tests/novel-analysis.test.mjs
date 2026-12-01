import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

function asModule(code) {
  return "data:text/javascript;base64," + Buffer.from(code).toString("base64");
}

function compile(path) {
  const code = readFileSync(new URL(path, import.meta.url), "utf8");
  return ts.transpileModule(code, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText;
}

const { runNovelAnalysis, splitChapters } = await import(asModule(
  compile("../app/lib/novel-analysis.ts").replace('"./types"', JSON.stringify(asModule(compile("../app/lib/types.ts")))),
));
const config = { baseUrl: "https://example.test", model: "synthetic", apiKey: "unused", direct: true };

function source(id, text, name = "同名书稿.txt") {
  return { id, name, text, kind: "file", size: Buffer.byteLength(text), chapters: splitChapters(text, id, name) };
}

function stubModel(t, answer) {
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    const prompt = JSON.parse(init.body).messages[1].content;
    return Response.json({ choices: [{ message: { content: JSON.stringify(answer(prompt)) } }] });
  });
}

function factFrom(prompt, category, value, quote, extra = {}) {
  const sourceId = prompt.match(/\[SOURCE_ID=([^｜]+)/)?.[1];
  assert.ok(sourceId);
  return { sourceId, category, value, quote, evidenceType: "旁白", sensitivity: "safe", ...extra };
}

test("all source evidence reaches bounded synthesis, including the late volume and same-name uploads", async (t) => {
  const summaries = [];
  const progress = [];
  stubModel(t, (prompt) => {
    if (prompt.startsWith("目标人物：")) return { aliases: [] };
    if (prompt.startsWith("抽取「")) {
      const late = prompt.includes("第二卷标志");
      const fact = (value) => factFrom(prompt, "clothing", value, "沈舟穿着青色长袍");
      return { facts: [fact("沈舟穿青袍"), ...(late ? [fact("第二卷标志")] : Array.from({ length: 470 }, (_, i) => fact("早期细目 " + i + " 安静观察眼前情形")))] };
    }
    if (prompt.startsWith("为「")) {
      summaries.push(prompt);
      assert.ok(prompt.length < 15500);
      return { summary: prompt.includes("第二卷标志") ? "第二卷标志" : "早期摘要", evidenceIds: [] };
    }
    assert.match(prompt, /第二卷标志/);
    return { overview: "跨卷总览", stages: [{ title: "早期", evidenceIds: ["F0001"] }] };
  });
  const result = await runNovelAnalysis({
    sources: [source("first", "第一章 青衣\n沈舟穿着青色长袍。"), source("second", "第一章 青衣\n沈舟穿着青色长袍。第二卷标志。")],
    target: "沈舟", deep: true, nsfwEnabled: false, config, onProgress: (report) => progress.push(report),
  });
  assert.equal(result.facts.length, 473);
  assert.equal(result.facts.filter((fact) => fact.value === "沈舟穿青袍").length, 2);
  assert.ok(summaries.some((prompt) => prompt.includes("早期细目 469")));
  assert.ok(result.profile.stages.some((stage) => stage.evidenceIds.includes("F0473")));
  assert.equal(result.synthesisIncomplete, true);
  assert.ok(progress.every(({ value }, i) => !i || value >= progress[i - 1].value));
  assert.equal(progress.at(-1).processedItems, result.stats.contexts);
  assert.equal(progress.at(-1).totalItems, result.stats.contexts);
});

test("location extraction works without a target and preserves keywords and citations", async (t) => {
  stubModel(t, (prompt) => ({
    facts: [factFrom(prompt, "scenery", "雪落松枝", "雪落在松枝上", { keywords: ["新雪", "松枝"] }),
      factFrom(prompt, "architecture", "灰瓦石桥", "桥身覆灰瓦", { keywords: ["灰瓦", "石桥"] })],
  }));
  const result = await runNovelAnalysis({
    mode: "descriptions", sources: [source("scenery", "第一章 雪中石桥\n雪落在松枝上。桥身覆灰瓦。")],
    deep: false, nsfwEnabled: false, config, onProgress() {},
  });
  assert.deepEqual(result.facts.map((fact) => fact.category), ["scenery", "architecture"]);
  assert.deepEqual(result.facts[1].keywords, ["灰瓦", "石桥"]);
  assert.ok(result.facts.every((fact) => fact.verified && fact.chapterTitle === "第一章 雪中石桥"));
});

test("content filter keeps benign plot language and guards both synthesis and sensitive quotes", async (t) => {
  stubModel(t, (prompt) => {
    if (prompt.startsWith("目标人物：")) return { aliases: [{ name: "色情", confidence: 1 }] };
    if (prompt.startsWith("抽取「")) return { facts: [
      factFrom(prompt, "experience", "剧情高潮时沈舟离开", "沈舟在剧情高潮时离开"),
      factFrom(prompt, "nsfw", "成年人私密关系变化", "敏感原文不应作为引文", { sensitivity: "adult" }),
      factFrom(prompt, "nsfw", "未成年人风险案例", "待屏蔽引文", { sensitivity: "minor" }),
    ] };
    return { overview: "色情", stages: [{ title: "结局", events: ["剧情高潮", "裸体"], evidenceIds: ["F0001", "F9999"] }] };
  });
  const options = { target: "沈舟", sources: [source("story", "沈舟在剧情高潮时离开。")], deep: true, config, onProgress() {} };
  const filtered = await runNovelAnalysis({ ...options, nsfwEnabled: false });
  assert.deepEqual(filtered.aliases, ["沈舟"]);
  assert.deepEqual(filtered.facts.map((fact) => fact.value), ["剧情高潮时沈舟离开"]);
  assert.deepEqual(filtered.profile.stages[0].events, ["剧情高潮"]);
  assert.deepEqual(filtered.profile.stages[0].evidenceIds, ["F0001"]);
  assert.doesNotMatch(filtered.profile.overview, /色情/);
  const allowed = await runNovelAnalysis({ ...options, nsfwEnabled: true });
  assert.equal(allowed.facts[1].value, "成年人私密关系变化");
  assert.match(allowed.facts[2].value, /细节已省略/);
  assert.ok(allowed.facts.slice(1).every((fact) => !fact.quote));
});
