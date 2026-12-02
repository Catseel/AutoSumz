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

const { runNovelAnalysis, splitChapters, toMarkdown } = await import(asModule(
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

test("portrait keeps visual traits and speaking habits separate and only publishes attributed dialogue", async (t) => {
  const appearance = "沈舟眉骨略高，左颊有一道浅疤。";
  const physique = "沈舟约一米八，肩背挺直。";
  const clothing = "沈舟穿青布长袍，袖口以深蓝麻线绣边。";
  const speech = "沈舟遇事先劝人别急，说话平缓，句子也短。";
  const line = "请先把窗关上，慢慢把经过说一遍。";
  const spokenByTarget = `沈舟说：“${line}”`;
  const otherLine = "不要再等了，必须赶在天亮前出发。";
  const spokenByOther = `柳平说：“${otherLine}”`;
  const addressLine = "先回去，天亮了再来。";
  const addressedToTarget = `柳平对沈舟说：“${addressLine}”`;
  const retoldLine = "今晚把木箱留在原地。";
  const nestedRetelling = `柳平说：“沈舟说：『${retoldLine}』”`;
  const fabricated = "所有窗户都应该立刻锁死。";
  const primaryTrait = "沈舟先听完对方的话才答应帮忙。";
  const secondaryTrait = "沈舟把自己的口粮留给了过路人。";

  stubModel(t, (prompt) => {
    if (prompt.startsWith("目标人物：")) return { aliases: [] };
    if (prompt.startsWith("抽取「")) return { facts: [
      factFrom(prompt, "appearance", "眉骨略高，左颊有浅疤", appearance, { keywords: ["高眉骨", "左颊浅疤"] }),
      factFrom(prompt, "physique", "约一米八，肩背挺直", physique, { keywords: ["约一米八", "肩背挺直"] }),
      factFrom(prompt, "clothing", "青布长袍配深蓝麻线绣边", clothing, { keywords: ["青布长袍", "深蓝绣边"] }),
      factFrom(prompt, "speech", "声调平缓，习惯用短句安抚别人", speech),
      factFrom(prompt, "dialogue", "用两句简短的话安抚来客", line, { speaker: "沈舟", speakerEvidence: spokenByTarget, evidenceType: "人物自述" }),
      factFrom(prompt, "dialogue", "催促大家出发", otherLine, { speaker: "沈舟", speakerEvidence: spokenByOther }),
      factFrom(prompt, "dialogue", "指示锁窗", fabricated, { speaker: "沈舟", speakerEvidence: `沈舟说：“${fabricated}”` }),
      factFrom(prompt, "dialogue", "把旁人的话拼到沈舟身上", otherLine, { speaker: "沈舟", speakerEvidence: spokenByTarget }),
      factFrom(prompt, "dialogue", "把对沈舟说的话归给沈舟", addressLine, { speaker: "沈舟", speakerEvidence: `沈舟说：“${addressLine}”` }),
      factFrom(prompt, "dialogue", "把转述当作直接台词", retoldLine, { speaker: "沈舟", speakerEvidence: `沈舟说：『${retoldLine}』` }),
      factFrom(prompt, "personality", "肯耐心听人说完", primaryTrait, { confidence: 0.9 }),
      factFrom(prompt, "personality", "乐于把口粮分给过路人", secondaryTrait, { confidence: 0.8 }),
    ] };
    assert.match(prompt, /为人物「沈舟」/);
    return {
      overview: "守窗时神态平和。",
      stages: [{
        title: "雪夜守窗", range: "第一章", evidenceIds: ["F0001", "F0002", "F0003", "F0004", "F0005"],
        appearance: ["左颊有浅疤"], physique: ["接近一米八，肩背挺直"], clothing: ["青布长袍"], speech: ["平缓的短句"],
        personality: ["富有耐心。", "热情助人。", "十分善良。"],
      }],
    };
  });

  const result = await runNovelAnalysis({
    target: "沈舟", deep: true, nsfwEnabled: false, config, onProgress() {},
    sources: [source("portrait", [
      "第一章 雪夜守窗", appearance, physique, clothing, speech, spokenByTarget, spokenByOther,
      addressedToTarget, nestedRetelling, primaryTrait, secondaryTrait,
    ].join("\n"), "雪夜.txt")],
  });

  const factsByCategory = new Map(result.facts.map((fact) => [fact.category, fact]));
  for (const category of ["appearance", "physique", "clothing", "speech"]) assert.ok(factsByCategory.get(category)?.verified, category);
  assert.deepEqual(factsByCategory.get("physique").keywords, ["约一米八", "肩背挺直"]);
  const dialogues = result.facts.filter(({ category }) => category === "dialogue");
  assert.equal(dialogues.length, 1);
  assert.equal(dialogues[0].quote, line);
  assert.equal(dialogues[0].speaker, "沈舟");
  assert.equal(dialogues[0].speakerEvidence, spokenByTarget);
  assert.equal(dialogues[0].verified, true);
  assert.equal(dialogues[0].chapterTitle, "第一章 雪夜守窗");
  assert.ok(result.facts.filter(({ category }) => category === "personality").length <= 1);
  assert.deepEqual(result.profile.stages[0].physique, ["接近一米八，肩背挺直"]);
  assert.deepEqual(result.profile.stages[0].speech, ["平缓的短句"]);
  assert.deepEqual(result.profile.stages[0].personality, []);

  const markdown = toMarkdown(result);
  for (const section of ["外貌", "身高体态", "衣着", "说话习惯", "代表性台词"]) assert.ok(markdown.includes(`### ${section}\n`), section);
  assert.ok(markdown.includes(line));
  assert.ok(markdown.includes("雪夜.txt / 第一章 雪夜守窗"));
  for (const rejected of [otherLine, addressLine, retoldLine, fabricated]) assert.ok(!markdown.includes(rejected), rejected);
});

test("Markdown still exports a saved portrait that predates the new fields", () => {
  const markdown = toMarkdown({
    mode: "character", createdAt: "2026-01-01T00:00:00Z", sources: [{ name: "旧档.txt" }], facts: [],
    profile: {
      name: "沈舟", overview: "旧档总览", stableTraits: [],
      stages: [{
        title: "初登场", range: "第一章", summary: "旧档阶段摘要。", appearance: ["左颊有浅疤"],
        clothing: [], personality: ["富有耐心"], abilities: [], equipment: [], relationships: [], events: [], evidenceIds: [],
      }],
    },
  });
  assert.ok(markdown.includes("旧档阶段摘要。"));
  assert.ok(markdown.includes("左颊有浅疤"));
});
