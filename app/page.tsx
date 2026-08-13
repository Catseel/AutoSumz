"use client";

import { ChangeEvent, DragEvent, useMemo, useRef, useState } from "react";

type Chapter = { id: string; index: number; title: string; text: string };
type SourceContext = { id: string; chapterId: string; chapterTitle: string; text: string };
type EvidenceType = "旁白" | "人物自述" | "他人评价" | "传闻" | "推断";
type Fact = {
  id: string;
  category: string;
  value: string;
  sourceId: string;
  chapterTitle: string;
  quote: string;
  evidenceType: EvidenceType;
  confidence: number;
  stageHint?: string;
  verified: boolean;
};
type ProfileStage = {
  title: string;
  range: string;
  summary: string;
  appearance: string[];
  clothing: string[];
  personality: string[];
  abilities: string[];
  equipment: string[];
  relationships: string[];
  events: string[];
  evidenceIds: string[];
};
type Profile = {
  name: string;
  aliases: string[];
  overview: string;
  stableTraits: { category: string; description: string; confidence: number; evidenceIds: string[] }[];
  stages: ProfileStage[];
  contradictions: { description: string; evidenceIds: string[] }[];
  gaps: string[];
};
type AnalysisResult = {
  profile: Profile;
  facts: Fact[];
  aliases: string[];
  createdAt: string;
  stats: { chapters: number; contexts: number; calls: number; characters: number };
};
type LlmConfig = { baseUrl: string; apiKey: string; model: string; direct: boolean };
type Progress = { value: number; title: string; detail: string };

const CATEGORY_LABELS: Record<string, string> = {
  identity: "身份", appearance: "外貌", clothing: "衣着", personality: "性格",
  ability: "能力", equipment: "装备", relationship: "关系", experience: "经历",
  status: "状态", other: "其他",
};

const SAMPLE_TEXT = `第一章 陨落的天才
乌坦城，萧家。
萧炎安静地站在测验魔石碑前。少年身着黑色衣衫，清秀的脸庞尚带着几分稚气，漆黑的眸子却显得格外平静。三年前，他还是家族中最耀眼的天才；如今斗气倒退，只剩三段。
面对四周的讥讽，萧炎缓缓收紧手掌。他没有争辩，只把那份不甘藏在心底。

第二章 戒中老人
夜色里，萧炎独自躺在后山草地。苍老的声音忽然从黑色戒指中响起。药老告诉他，三年来消失的斗气与这枚戒指有关。
萧炎愤怒之后很快冷静下来，与药老定下约定。从这一天起，他开始修炼焚诀，并以药老弟子的身份重新踏上修行之路。

第三章 三年之约
大厅中，面对纳兰嫣然的退婚要求，黑衣少年挺直脊背。他写下休书，定下三年之约。旁人说他狂妄，萧薰儿却知道，萧炎哥哥从未真正认输。

第四章 历练
数月后，魔兽山脉中的萧炎已比从前结实许多。他背负玄重尺，黑袍上沾满尘土，施展八极崩击退魔兽。长期历练令他的目光更加锐利，行事也更谨慎。`;

function decodeNovel(buffer: ArrayBuffer) {
  const utf8 = new TextDecoder("utf-8").decode(buffer);
  const bad = (utf8.match(/�/g) ?? []).length;
  if (bad > Math.max(2, utf8.length * 0.001)) {
    try { return new TextDecoder("gb18030").decode(buffer); } catch { return utf8; }
  }
  return utf8;
}

function splitChapters(raw: string): Chapter[] {
  const text = raw.replace(/\r\n?/g, "\n").split(String.fromCharCode(0)).join("").trim();
  const lines = text.split("\n");
  const heading = /^\s*((?:正文\s*)?(?:第[零〇一二两三四五六七八九十百千万亿\d]{1,14}[章节回卷部篇]|卷[零〇一二两三四五六七八九十百千万\d]+)[^\n]{0,60})\s*$/;
  const groups: { title: string; body: string[] }[] = [];
  let current = { title: "序章 / 书前内容", body: [] as string[] };
  for (const line of lines) {
    const match = line.match(heading);
    if (match) {
      if (current.body.join("").trim()) groups.push(current);
      current = { title: match[1].trim(), body: [] };
    } else current.body.push(line);
  }
  if (current.body.join("").trim()) groups.push(current);
  if (groups.length >= 2) {
    return groups.map((group, index) => ({
      id: `C${String(index + 1).padStart(4, "0")}`,
      index: index + 1,
      title: group.title,
      text: group.body.join("\n").trim(),
    }));
  }
  const size = 10000;
  const fallback: Chapter[] = [];
  for (let start = 0; start < text.length; start += size) {
    const index = fallback.length + 1;
    fallback.push({ id: `C${String(index).padStart(4, "0")}`, index, title: `文本分段 ${index}`, text: text.slice(start, start + size) });
  }
  return fallback;
}

function aroundMentions(chapters: Chapter[], terms: string[], deep: boolean): SourceContext[] {
  const contexts: SourceContext[] = [];
  for (const chapter of chapters) {
    if (deep) {
      for (let start = 0; start < chapter.text.length; start += 4200) {
        contexts.push({ id: `${chapter.id}-S${contexts.length + 1}`, chapterId: chapter.id, chapterTitle: chapter.title, text: chapter.text.slice(start, start + 4600) });
      }
      continue;
    }
    const positions: number[] = [];
    for (const term of terms.filter(Boolean)) {
      let at = 0;
      while ((at = chapter.text.indexOf(term, at)) >= 0) { positions.push(at); at += Math.max(1, term.length); }
    }
    if (!positions.length) continue;
    const ranges = positions.sort((a, b) => a - b).map((pos) => [Math.max(0, pos - 1100), Math.min(chapter.text.length, pos + 1500)] as [number, number]);
    const merged: [number, number][] = [];
    for (const range of ranges) {
      const last = merged.at(-1);
      if (last && range[0] <= last[1] + 300 && range[1] - last[0] <= 5200) last[1] = Math.max(last[1], range[1]);
      else merged.push(range);
    }
    merged.forEach(([start, end], i) => contexts.push({ id: `${chapter.id}-S${i + 1}`, chapterId: chapter.id, chapterTitle: chapter.title, text: chapter.text.slice(start, end) }));
  }
  return contexts;
}

function sampleEvenly<T>(items: T[], max: number) {
  if (items.length <= max) return items;
  return Array.from({ length: max }, (_, i) => items[Math.floor(i * (items.length - 1) / (max - 1))]);
}

function packContexts(contexts: SourceContext[], maxChars = 15000) {
  const batches: SourceContext[][] = [];
  let batch: SourceContext[] = [];
  let length = 0;
  for (const context of contexts) {
    if (batch.length && length + context.text.length > maxChars) { batches.push(batch); batch = []; length = 0; }
    batch.push(context); length += context.text.length;
  }
  if (batch.length) batches.push(batch);
  return batches;
}

function cleanJson(value: string) {
  const stripped = value.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  try { return JSON.parse(stripped); } catch {
    const start = Math.min(...[stripped.indexOf("{"), stripped.indexOf("[")].filter((n) => n >= 0));
    const end = Math.max(stripped.lastIndexOf("}"), stripped.lastIndexOf("]"));
    if (Number.isFinite(start) && end > start) return JSON.parse(stripped.slice(start, end + 1));
    throw new Error("模型没有返回有效 JSON");
  }
}

function normalizeText(value: string) { return value.replace(/\s+/g, "").replace(/[“”‘’]/g, '"'); }
function clampConfidence(value: unknown) { const number = Number(value); return Number.isFinite(number) ? Math.min(1, Math.max(0, number)) : 0.6; }

async function callModel(config: LlmConfig, messages: { role: string; content: string }[], signal?: AbortSignal) {
  const url = config.direct ? `${config.baseUrl.replace(/\/$/, "")}/chat/completions` : "/api/chat";
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(config.direct ? { Authorization: `Bearer ${config.apiKey}` } : { "x-api-key": config.apiKey }),
    },
    body: JSON.stringify({ ...(!config.direct && { baseUrl: config.baseUrl }), model: config.model, messages, temperature: 0.1, response_format: { type: "json_object" } }),
    signal,
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload?.error?.message || payload?.error || `模型请求失败（${response.status}）`);
  const content = payload?.choices?.[0]?.message?.content;
  if (typeof content !== "string") throw new Error("模型响应中没有可读取的内容");
  return content;
}

function profileFallback(name: string, aliases: string[], facts: Fact[]): Profile {
  return {
    name, aliases, overview: `已为 ${name} 提取 ${facts.length} 条可追溯事实，但综合侧写生成失败。你仍可在证据库中查看并导出全部结果。`,
    stableTraits: [], stages: [], contradictions: [], gaps: ["请检查模型设置后重新运行，以生成阶段性综合侧写。"],
  };
}

function normalizeProfile(input: Partial<Profile>, name: string, aliases: string[]): Profile {
  const array = (value: unknown) => Array.isArray(value) ? value.map(String).filter(Boolean) : [];
  return {
    name: String(input.name || name), aliases: array(input.aliases).length ? array(input.aliases) : aliases,
    overview: String(input.overview || "尚无总体概述。"),
    stableTraits: Array.isArray(input.stableTraits) ? input.stableTraits.map((item) => ({ category: String(item?.category || "特征"), description: String(item?.description || ""), confidence: clampConfidence(item?.confidence), evidenceIds: array(item?.evidenceIds) })) : [],
    stages: Array.isArray(input.stages) ? input.stages.map((stage) => ({
      title: String(stage?.title || "未命名阶段"), range: String(stage?.range || "章节范围待确认"), summary: String(stage?.summary || ""),
      appearance: array(stage?.appearance), clothing: array(stage?.clothing), personality: array(stage?.personality), abilities: array(stage?.abilities), equipment: array(stage?.equipment), relationships: array(stage?.relationships), events: array(stage?.events), evidenceIds: array(stage?.evidenceIds),
    })) : [],
    contradictions: Array.isArray(input.contradictions) ? input.contradictions.map((item) => ({ description: String(item?.description || ""), evidenceIds: array(item?.evidenceIds) })) : [],
    gaps: array(input.gaps),
  };
}

function download(name: string, content: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const anchor = document.createElement("a"); anchor.href = url; anchor.download = name; anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function toMarkdown(result: AnalysisResult) {
  const { profile, facts } = result;
  const lines = [`# ${profile.name}｜人物完整侧写`, "", `> 生成时间：${new Date(result.createdAt).toLocaleString("zh-CN")} · 别名：${profile.aliases.join("、") || "无"}`, "", profile.overview, ""];
  if (profile.stableTraits.length) {
    lines.push("## 稳定特征", "");
    profile.stableTraits.forEach((item) => lines.push(`- **${item.category}**：${item.description}（证据：${item.evidenceIds.join("、") || "待确认"}）`));
    lines.push("");
  }
  profile.stages.forEach((stage) => {
    lines.push(`## ${stage.title}`, "", `**范围：** ${stage.range}`, "", stage.summary, "");
    const fields: [string, string[]][] = [["外貌", stage.appearance], ["衣着", stage.clothing], ["性格", stage.personality], ["能力", stage.abilities], ["装备", stage.equipment], ["关系", stage.relationships], ["关键经历", stage.events]];
    fields.filter(([, values]) => values.length).forEach(([label, values]) => { lines.push(`### ${label}`, "", ...values.map((value) => `- ${value}`), ""); });
    if (stage.evidenceIds.length) lines.push(`证据索引：${stage.evidenceIds.join("、")}`, "");
  });
  lines.push("## 原文证据", "");
  facts.forEach((fact) => lines.push(`### ${fact.id} · ${fact.chapterTitle}`, "", `- 类别：${CATEGORY_LABELS[fact.category] || fact.category} / ${fact.evidenceType} / 置信度 ${Math.round(fact.confidence * 100)}%`, `- 结论：${fact.value}`, `- 原文：> ${fact.quote || "未返回有效引文"}`, ""));
  return lines.join("\n");
}

function Icon({ name, size = 18 }: { name: string; size?: number }) {
  const paths: Record<string, React.ReactNode> = {
    upload: <><path d="M12 16V4"/><path d="m7 9 5-5 5 5"/><path d="M5 20h14"/></>,
    spark: <><path d="m12 3-1.4 3.6L7 8l3.6 1.4L12 13l1.4-3.6L17 8l-3.6-1.4Z"/><path d="m5 14-.8 2.2L2 17l2.2.8L5 20l.8-2.2L8 17l-2.2-.8Z"/></>,
    book: <><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2Z"/></>,
    key: <><circle cx="8" cy="15" r="4"/><path d="m11 12 8-8"/><path d="m15 8 2 2"/><path d="m17 6 2 2"/></>,
    check: <path d="m5 12 4 4L19 6"/>,
    download: <><path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/></>,
    quote: <><path d="M3 21c3 0 7-1 7-8V5H4v8h4c0 4-2 5-5 5Z"/><path d="M14 21c3 0 7-1 7-8V5h-6v8h4c0 4-2 5-5 5Z"/></>,
    settings: <><path d="M12 15.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Z"/><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.88l.06.06-2.83 2.83-.06-.06a1.7 1.7 0 0 0-1.88-.34 1.7 1.7 0 0 0-1.03 1.56V21h-4v-.08A1.7 1.7 0 0 0 9 19.37a1.7 1.7 0 0 0-1.88.34l-.06.06-2.83-2.83.06-.06A1.7 1.7 0 0 0 4.63 15 1.7 1.7 0 0 0 3.08 14H3v-4h.08A1.7 1.7 0 0 0 4.63 9a1.7 1.7 0 0 0-.34-1.88l-.06-.06 2.83-2.83.06.06A1.7 1.7 0 0 0 9 4.63h.02A1.7 1.7 0 0 0 10 3.08V3h4v.08A1.7 1.7 0 0 0 15 4.63a1.7 1.7 0 0 0 1.88-.34l.06-.06 2.83 2.83-.06.06A1.7 1.7 0 0 0 19.37 9v.02A1.7 1.7 0 0 0 20.92 10H21v4h-.08A1.7 1.7 0 0 0 19.4 15Z"/></>,
    close: <><path d="m6 6 12 12"/><path d="M18 6 6 18"/></>,
  };
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">{paths[name]}</svg>;
}

export default function Home() {
  const [fileName, setFileName] = useState("");
  const [novelText, setNovelText] = useState("");
  const [chapters, setChapters] = useState<Chapter[]>([]);
  const [target, setTarget] = useState("");
  const [deep, setDeep] = useState(false);
  const [config, setConfig] = useState<LlmConfig>({ baseUrl: "https://api.openai.com/v1", apiKey: "", model: "gpt-4.1-mini", direct: false });
  const [showConfig, setShowConfig] = useState(false);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [result, setResult] = useState<AnalysisResult | null>(null);
  const [tab, setTab] = useState<"profile" | "evidence">("profile");
  const [category, setCategory] = useState("all");
  const [error, setError] = useState("");
  const [connection, setConnection] = useState<"" | "testing" | "ok" | "fail">("");
  const [dragging, setDragging] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const loadText = (name: string, text: string) => {
    const parsed = splitChapters(text);
    setFileName(name); setNovelText(text); setChapters(parsed); setResult(null); setError("");
  };
  const handleFile = async (file?: File) => {
    if (!file) return;
    if (file.size > 20 * 1024 * 1024) { setError("第一版最多读取 20 MB 的文本文件。"); return; }
    try { loadText(file.name, decodeNovel(await file.arrayBuffer())); } catch { setError("无法读取这个文件，请确认它是 TXT 或纯文本格式。"); }
  };
  const onDrop = (event: DragEvent) => { event.preventDefault(); setDragging(false); void handleFile(event.dataTransfer.files[0]); };
  const testConnection = async () => {
    setConnection("testing"); setError("");
    try {
      await callModel(config, [{ role: "system", content: "只返回 JSON。" }, { role: "user", content: '返回 {"ok":true}' }]);
      setConnection("ok");
    } catch (cause) { setConnection("fail"); setError(cause instanceof Error ? cause.message : "连接失败"); }
  };

  const runAnalysis = async () => {
    if (!novelText || !target.trim()) { setError("请先上传小说并填写人物名。"); return; }
    if (!config.apiKey.trim() || !config.model.trim()) { setShowConfig(true); setError("请先填写模型名称和 API Key。"); return; }
    setError(""); setResult(null); setProgress({ value: 3, title: "正在建立人物索引", detail: `扫描 ${chapters.length} 个章节中的「${target.trim()}」` });
    const controller = new AbortController(); abortRef.current = controller;
    let calls = 0;
    try {
      const canonical = target.trim();
      const seedContexts = sampleEvenly(aroundMentions(chapters, [canonical], false), 32);
      if (!seedContexts.length) throw new Error(`没有在文本中找到「${canonical}」，请检查人物姓名或小说内容。`);
      setProgress({ value: 10, title: "正在辨认别名与称号", detail: `从 ${seedContexts.length} 处人物出场片段中交叉确认` });
      const aliasPack = seedContexts.map((item) => `[${item.id}｜${item.chapterTitle}]\n${item.text}`).join("\n\n").slice(0, 24000);
      calls++;
      const aliasRaw = await callModel(config, [
        { role: "system", content: "你是严谨的中文小说实体消歧专家。只根据给定原文判断，不补充外部知识。只输出合法 JSON。" },
        { role: "user", content: `目标人物：${canonical}\n请找出原文中能够确定与目标人物为同一人的别名、化名、称号和稳定称呼。不要收录普通代词、关系称谓或无法确定的人名。输出 {"aliases":[{"name":"称呼","reason":"依据","confidence":0.0}]}。\n\n原文：\n${aliasPack}` },
      ], controller.signal);
      const aliasData = cleanJson(aliasRaw);
      const discovered = Array.isArray(aliasData?.aliases) ? aliasData.aliases.filter((item: { confidence?: number; name?: string }) => Number(item?.confidence) >= 0.72 && typeof item?.name === "string" && item.name.trim().length <= 16).map((item: { name: string }) => item.name.trim()) : [];
      const aliases = Array.from(new Set([canonical, ...discovered]));
      const contexts = aroundMentions(chapters, aliases, deep);
      const batches = packContexts(contexts);
      if (!batches.length) throw new Error("没有形成可分析的人物片段。");
      const sourceMap = new Map(contexts.map((item) => [item.id, item]));
      const rawFacts: Omit<Fact, "id">[] = [];
      for (let i = 0; i < batches.length; i++) {
        const batch = batches[i];
        setProgress({ value: 15 + Math.round((i / batches.length) * 58), title: `正在抽取事实 ${i + 1} / ${batches.length}`, detail: `${batch[0].chapterTitle} · 已发现 ${rawFacts.length} 条候选证据` });
        const sourceText = batch.map((item) => `[SOURCE_ID=${item.id}｜CHAPTER=${item.chapterTitle}]\n${item.text}`).join("\n\n");
        calls++;
        const raw = await callModel(config, [
          { role: "system", content: "你是中文小说事实抽取器。禁止使用作品常识或推测补全；每条事实必须有当前原文中的短引文。区分永久特征与临时状态。只输出合法 JSON。" },
          { role: "user", content: `目标人物：${canonical}\n同一人物的已确认称呼：${aliases.join("、")}\n从下列原文抽取与此人物直接相关的事实。类别只能是 identity/appearance/clothing/personality/ability/equipment/relationship/experience/status/other。quote 必须逐字摘自对应 SOURCE_ID，15～100 字；不要把事件概述伪装成引文。evidenceType 只能是 旁白/人物自述/他人评价/传闻/推断。重复事实可以不提取。输出：{"facts":[{"category":"appearance","value":"简洁的事实陈述，注明临时状态","sourceId":"C0001-S1","quote":"原文短引文","evidenceType":"旁白","confidence":0.0,"stageHint":"可选的剧情阶段提示"}]}。\n\n${sourceText}` },
        ], controller.signal);
        const parsed = cleanJson(raw);
        const items = Array.isArray(parsed?.facts) ? parsed.facts : [];
        for (const item of items) {
          const source = sourceMap.get(String(item?.sourceId || ""));
          if (!source || !item?.value) continue;
          const quote = String(item.quote || "").trim().slice(0, 220);
          const verified = quote.length >= 4 && normalizeText(source.text).includes(normalizeText(quote));
          rawFacts.push({ category: CATEGORY_LABELS[item.category] ? item.category : "other", value: String(item.value).trim(), sourceId: source.id, chapterTitle: source.chapterTitle, quote, evidenceType: (["旁白", "人物自述", "他人评价", "传闻", "推断"].includes(item.evidenceType) ? item.evidenceType : "推断") as EvidenceType, confidence: verified ? clampConfidence(item.confidence) : Math.min(0.45, clampConfidence(item.confidence)), stageHint: item.stageHint ? String(item.stageHint) : undefined, verified });
        }
      }
      const seen = new Set<string>();
      const facts = rawFacts.filter((fact) => { const key = `${fact.category}|${fact.chapterTitle}|${normalizeText(fact.value)}`; if (seen.has(key)) return false; seen.add(key); return true; }).map((fact, index) => ({ ...fact, id: `F${String(index + 1).padStart(4, "0")}` }));
      if (!facts.length) throw new Error("模型没有提取到有效事实。可以换一个能力更强的模型或开启深度通读。");
      setProgress({ value: 79, title: "正在建立阶段时间线", detail: `合并 ${facts.length} 条事实并检查前后变化` });
      const synthesisFacts = facts.slice(0, 420).map(({ id, category, value, chapterTitle, quote, evidenceType, confidence, stageHint }) => ({ id, category, value, chapterTitle, quote, evidenceType, confidence, stageHint }));
      calls++;
      let profile: Profile;
      try {
        const profileRaw = await callModel(config, [
          { role: "system", content: "你是严谨的小说人物档案编辑。只综合给定事实；不得使用作品常识。结论必须引用事实 ID。若证据不足就明确留白。只输出合法 JSON。" },
          { role: "user", content: `为人物「${canonical}」生成中文分阶段完整侧写。别名：${aliases.join("、")}。按章节顺序和角色状态变化划分 2～8 个阶段，不要机械平均分段。稳定特征仅收录跨场景成立的属性；临时衣着、伤势和能力状态应放入对应阶段。冲突信息单列。\n输出结构：{"name":"","aliases":[],"overview":"","stableTraits":[{"category":"","description":"","confidence":0.0,"evidenceIds":[]}],"stages":[{"title":"","range":"章节范围","summary":"","appearance":[],"clothing":[],"personality":[],"abilities":[],"equipment":[],"relationships":[],"events":[],"evidenceIds":[]}],"contradictions":[{"description":"","evidenceIds":[]}],"gaps":[]}。每条描述尽量带事实 ID，例如“性格隐忍 [F0003]”。\n\n事实库：\n${JSON.stringify(synthesisFacts)}` },
        ], controller.signal);
        profile = normalizeProfile(cleanJson(profileRaw), canonical, aliases);
      } catch (profileError) {
        if (controller.signal.aborted) throw profileError;
        profile = profileFallback(canonical, aliases, facts);
      }
      setProgress({ value: 96, title: "正在校验证据索引", detail: "核对引文、置信度与章节来源" });
      const final: AnalysisResult = { profile, facts, aliases, createdAt: new Date().toISOString(), stats: { chapters: chapters.length, contexts: contexts.length, calls, characters: novelText.length } };
      setResult(final); setTab("profile"); setProgress(null);
    } catch (cause) {
      setProgress(null);
      if ((cause as Error)?.name !== "AbortError") setError(cause instanceof Error ? cause.message : "分析没有完成，请重试。");
    } finally { abortRef.current = null; }
  };

  const visibleFacts = useMemo(() => result?.facts.filter((fact) => category === "all" || fact.category === category) ?? [], [result, category]);

  return (
    <main>
      <header className="topbar">
        <a className="brand" href="#top" aria-label="墨鉴首页"><span className="brand-mark">墨</span><span>墨鉴 <small>人物侧写工坊</small></span></a>
        <div className="header-actions">
          <span className="local-badge"><i /> 不落盘 · 片段发送至所选模型</span>
          <button className="icon-button" onClick={() => setShowConfig(true)} aria-label="模型设置"><Icon name="settings" /></button>
        </div>
      </header>

      {!result && !progress && <section className="hero" id="top">
        <div className="hero-copy">
          <p className="eyebrow"><span /><Icon name="spark" size={14} /> 长篇小说智能精读</p>
          <h1>从百万字长篇中，<br />还原一个<span>有来处</span>的人物。</h1>
          <p className="hero-lead">自动辨认化名与称号，沿章节追踪外貌、衣着、能力与经历的变化。每个结论，都能回到原文。</p>
          <div className="feature-row"><span>人物消歧</span><b>·</b><span>阶段时间线</span><b>·</b><span>原文证据链</span></div>
        </div>
        <div className="hero-aside" aria-label="处理流程">
          <div className="ink-orbit"><span className="orbit-center">鉴</span><i className="dot one" /><i className="dot two" /><i className="dot three" /></div>
          <div className="flow-list"><span><b>01</b> 寻找人物出场</span><span><b>02</b> 抽取可证事实</span><span><b>03</b> 合并阶段侧写</span></div>
        </div>
      </section>}

      {!result && !progress && <section className="workspace-card">
        <div className="section-heading"><div><p>开始一次精读</p><h2>导入小说，指定你想了解的人</h2></div><span className="step-count">01 / 03</span></div>
        <div className="input-grid">
          <div className="upload-column">
            <div className="field-label">小说原文</div>
            {!novelText ? <div className={`dropzone ${dragging ? "dragging" : ""}`} onDragOver={(e) => { e.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={onDrop} onClick={() => fileRef.current?.click()} role="button" tabIndex={0} onKeyDown={(e) => e.key === "Enter" && fileRef.current?.click()}>
              <span className="upload-icon"><Icon name="upload" size={23} /></span><strong>拖入一本小说</strong><p>或点击选择 TXT / MD 文件</p><small>支持 UTF-8、GB18030 · 最大 20 MB</small>
              <input ref={fileRef} hidden type="file" accept=".txt,.md,text/plain" onChange={(e: ChangeEvent<HTMLInputElement>) => void handleFile(e.target.files?.[0])} />
            </div> : <div className="file-card"><span className="file-icon"><Icon name="book" /></span><div><strong>{fileName}</strong><p>{chapters.length} 个章节 · {novelText.length.toLocaleString()} 字符</p></div><button onClick={() => { setNovelText(""); setChapters([]); setFileName(""); }}>更换</button></div>}
            {!novelText && <button className="sample-link" onClick={() => { loadText("示例小说片段.txt", SAMPLE_TEXT); setTarget("萧炎"); }}>没有文件？使用示例片段体验 →</button>}
          </div>
          <div className="target-column">
            <label className="field-label" htmlFor="target">目标人物</label>
            <div className="name-input"><span>人</span><input id="target" value={target} onChange={(e) => setTarget(e.target.value)} placeholder="例如：萧炎" maxLength={30} /></div>
            <p className="field-help">先填最常用的名字，AI 会继续寻找化名、称号和稳定称呼。</p>
            <div className="field-label mode-title">阅读模式</div>
            <div className="mode-switch">
              <button className={!deep ? "active" : ""} onClick={() => setDeep(false)}><strong>标准精读</strong><small>聚焦人物出场上下文 · 推荐</small></button>
              <button className={deep ? "active" : ""} onClick={() => setDeep(true)}><strong>深度通读</strong><small>逐段阅读全文 · 调用量较大</small></button>
            </div>
          </div>
        </div>
        {error && <div className="error-banner" role="alert">{error}</div>}
        <div className="start-row"><button className="config-summary" onClick={() => setShowConfig(true)}><Icon name="key" /><span>{config.apiKey ? `${config.model} · 已配置` : "配置模型与 API Key"}</span><b>设置</b></button><button className="primary-button" disabled={!novelText || !target.trim()} onClick={() => void runAnalysis()}><Icon name="spark" /> 开始人物精读</button></div>
      </section>}

      {progress && <section className="progress-view">
        <div className="seal-loader"><span>鉴</span><i /></div><p className="eyebrow centered"><Icon name="spark" size={14} /> AI 正在精读</p><h1>{progress.title}</h1><p>{progress.detail}</p>
        <div className="progress-track"><i style={{ width: `${progress.value}%` }} /></div><div className="progress-meta"><span>{progress.value}%</span><span>请保持页面开启</span></div>
        <button className="text-button" onClick={() => abortRef.current?.abort()}>停止分析</button>
      </section>}

      {result && <section className="results-shell">
        <div className="result-header">
          <div><p className="eyebrow"><Icon name="check" size={14} /> 精读完成</p><h1>{result.profile.name}<span>人物完整侧写</span></h1><p>{result.aliases.length > 1 ? `已合并称呼：${result.aliases.join("、")}` : "未发现需要合并的其他称呼"}</p></div>
          <div className="result-actions"><button onClick={() => download(`${result.profile.name}-侧写.json`, JSON.stringify(result, null, 2), "application/json")}><Icon name="download" /> JSON</button><button className="primary-button small" onClick={() => download(`${result.profile.name}-人物侧写.md`, toMarkdown(result), "text/markdown;charset=utf-8")}><Icon name="download" /> 导出 Markdown</button></div>
        </div>
        <div className="stat-strip"><span><b>{result.stats.chapters}</b> 章节已扫描</span><span><b>{result.stats.contexts}</b> 处人物上下文</span><span><b>{result.facts.length}</b> 条事实证据</span><span><b>{result.facts.filter((fact) => fact.verified).length}</b> 条引文已校验</span></div>
        <div className="result-tabs"><button className={tab === "profile" ? "active" : ""} onClick={() => setTab("profile")}>阶段侧写</button><button className={tab === "evidence" ? "active" : ""} onClick={() => setTab("evidence")}>原文证据 <span>{result.facts.length}</span></button><button onClick={() => { setResult(null); setError(""); }}>重新分析</button></div>

        {tab === "profile" && <div className="profile-layout">
          <aside className="profile-aside"><div className="portrait-letter">{result.profile.name.slice(0, 1)}</div><h2>{result.profile.name}</h2><p>{result.profile.aliases.join(" · ")}</p><div className="aside-rule" /><span>总体侧写</span><blockquote>{result.profile.overview}</blockquote></aside>
          <div className="profile-main">
            {result.profile.stableTraits.length > 0 && <section className="traits-section"><div className="content-title"><span>壹</span><div><p>STABLE PROFILE</p><h2>跨阶段稳定特征</h2></div></div><div className="trait-grid">{result.profile.stableTraits.map((trait, i) => <article key={i}><span>{trait.category}</span><p>{trait.description}</p><small>{Math.round(trait.confidence * 100)}% 置信度 · {trait.evidenceIds.join(" / ")}</small></article>)}</div></section>}
            <section className="timeline-section"><div className="content-title"><span>贰</span><div><p>CHARACTER TIMELINE</p><h2>人物阶段时间线</h2></div></div>
              {result.profile.stages.length ? <div className="timeline">{result.profile.stages.map((stage, index) => <article className="stage-card" key={`${stage.title}-${index}`}><div className="timeline-node"><b>{String(index + 1).padStart(2, "0")}</b></div><div className="stage-content"><div className="stage-title"><div><small>{stage.range}</small><h3>{stage.title}</h3></div><span>{stage.evidenceIds.length} 条关联证据</span></div><p className="stage-summary">{stage.summary}</p><StageFields stage={stage} /></div></article>)}</div> : <div className="empty-result">阶段综合暂未生成，请在“原文证据”中查看已抽取事实。</div>}
            </section>
            {(result.profile.contradictions.length > 0 || result.profile.gaps.length > 0) && <section className="notes-section"><div className="content-title"><span>参</span><div><p>EDITOR&apos;S NOTES</p><h2>矛盾与证据缺口</h2></div></div>{result.profile.contradictions.map((item, i) => <p key={`c${i}`}><b>待核对</b>{item.description} <small>{item.evidenceIds.join(" / ")}</small></p>)}{result.profile.gaps.map((item, i) => <p key={`g${i}`}><b>缺口</b>{item}</p>)}</section>}
          </div>
        </div>}

        {tab === "evidence" && <div className="evidence-view">
          <div className="evidence-toolbar"><div><h2>原文证据库</h2><p>AI 结论与原始章节逐条对应；灰色标记表示引文未通过逐字校验。</p></div><select value={category} onChange={(e) => setCategory(e.target.value)} aria-label="按类别筛选"><option value="all">全部类别</option>{Object.entries(CATEGORY_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></div>
          <div className="evidence-list">{visibleFacts.map((fact) => <article key={fact.id} id={fact.id}><div className="evidence-top"><span className="fact-id">{fact.id}</span><span className="category-tag">{CATEGORY_LABELS[fact.category] || fact.category}</span><span>{fact.chapterTitle}</span><b className={fact.verified ? "verified" : "unverified"}>{fact.verified ? "引文已校验" : "需人工复核"}</b></div><h3>{fact.value}</h3><blockquote><Icon name="quote" size={14} />{fact.quote || "模型未提供有效原文引文"}</blockquote><footer><span>{fact.evidenceType}</span><span>置信度 {Math.round(fact.confidence * 100)}%</span>{fact.stageHint && <span>{fact.stageHint}</span>}</footer></article>)}</div>
        </div>}
      </section>}

      {!result && !progress && <section className="principles"><div><p className="eyebrow"><Icon name="quote" size={13} /> 设计原则</p><h2>不是让 AI “记得”小说，<br />而是让每个判断<span>有据可查</span>。</h2></div><div className="principle-grid"><article><b>01</b><h3>事实与推断分开</h3><p>旁白、自述、他评和传闻分别标记，不把猜测写成设定。</p></article><article><b>02</b><h3>属性带时间范围</h3><p>境界、衣着和关系随剧情变化，侧写沿阶段展开而非静态堆砌。</p></article><article><b>03</b><h3>短引文逐字校验</h3><p>模型返回的证据会与原文再次匹配，未匹配项目主动降权。</p></article></div></section>}

      {showConfig && <div className="modal-backdrop"><section className="config-modal" role="dialog" aria-modal="true" aria-labelledby="config-title"><button className="modal-close" onClick={() => setShowConfig(false)} aria-label="关闭"><Icon name="close" /></button><p className="eyebrow"><Icon name="key" size={14} /> 模型连接</p><h2 id="config-title">连接 OpenAI 兼容模型</h2><p className="modal-lead">Key 不会写入浏览器存储或项目文件；分析片段会发送至你配置的模型服务。</p>
        <label>API 地址<input value={config.baseUrl} onChange={(e) => setConfig({ ...config, baseUrl: e.target.value })} placeholder="https://api.openai.com/v1" /></label>
        <label>模型名称<input value={config.model} onChange={(e) => setConfig({ ...config, model: e.target.value })} placeholder="gpt-4.1-mini" /></label>
        <label>API Key<input type="password" autoComplete="off" value={config.apiKey} onChange={(e) => setConfig({ ...config, apiKey: e.target.value })} placeholder="sk-…" /></label>
        <label className="checkbox"><span className="sr-only">浏览器直连</span><input type="checkbox" checked={config.direct} onChange={(e) => setConfig({ ...config, direct: e.target.checked })} /><span><b>浏览器直连模型地址</b><small>仅用于已允许跨域访问的 Ollama 等本地服务</small></span></label>
        {error && connection === "fail" && <div className="error-banner compact">{error}</div>}
        <div className="modal-actions"><button className="secondary-button" disabled={!config.apiKey || !config.model || connection === "testing"} onClick={() => void testConnection()}>{connection === "testing" ? "正在测试…" : connection === "ok" ? "连接成功 ✓" : "测试连接"}</button><button className="primary-button" onClick={() => { setShowConfig(false); setError(""); }}>保存设置</button></div>
      </section></div>}

      <footer className="site-footer"><span>墨鉴 · Novel Character Profiler</span><p>AI 可能出错，重要设定请结合原文证据复核。</p></footer>
    </main>
  );
}

function StageFields({ stage }: { stage: ProfileStage }) {
  const fields: [string, string[]][] = [["外貌", stage.appearance], ["衣着", stage.clothing], ["性格", stage.personality], ["能力", stage.abilities], ["装备", stage.equipment], ["人物关系", stage.relationships], ["关键经历", stage.events]];
  return <div className="stage-fields">{fields.filter(([, values]) => values.length).map(([label, values]) => <div key={label}><h4>{label}</h4><ul>{values.map((value, index) => <li key={index}>{value}</li>)}</ul></div>)}</div>;
}
