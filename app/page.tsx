"use client";

import { ChangeEvent, DragEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { decodeNovel, runNovelAnalysis, splitChapters, testModel, toMarkdown } from "./lib/novel-analysis";
import {
  CATEGORY_LABELS,
  PORTRAIT_SECTIONS,
  type AnalysisResult,
  type Fact,
  type HistoryItem,
  type InputSource,
  type LlmConfig,
  type ProfileStage,
  type Progress,
} from "./lib/types";

const MAX_SOURCES = 12;
const MAX_SOURCE_BYTES = 20 * 1024 * 1024;
const MAX_TOTAL_BYTES = 60 * 1024 * 1024;
const DESCRIPTION_TITLE = "景色与建筑";

type AnalysisMode = "character" | "descriptions";
type HistorySource = {
  id: string;
  name: string;
  kind: "file" | "paste";
  character_count: number;
  chapter_count: number;
};
type HistoryDetail = { job: HistoryItem; sources: HistorySource[]; result: AnalysisResult | null };
type ApiError = Error & { status?: number; signInUrl?: string };
type ResultTab = "portrait" | "profile" | "evidence";

const SAMPLE_TEXT = `第一章 雪夜入城
沈舟约一米八，肩背挺直，左颊有一道浅疤。他穿着青布夹袍，窄袖口用深蓝麻线绣边，腰间系着磨旧的皮带。雪落在松枝上，城门的灰瓦结了一层薄冰。
沈舟说：“先点灯，再开门。”他语速慢，每次下令只说两三句。
巡夜人答道：“我去叫人。”

第二章 春水
三月后，沈舟换了一件褐色粗布短褂，戴着旧斗笠，肩头比冬天宽了些。他先唤人一声“师傅”，再把事情分两句说清楚。
沈舟说：“劳烦师傅，先把缆绳收好。”渡船旁是一座两层木楼，檐角悬着旧铜铃。`;

const EMPTY_PROGRESS: Progress = {
  value: 0,
  title: "正在准备",
  detail: "",
  processedItems: 0,
  totalItems: 0,
  extractedFacts: 0,
  currentSource: "",
  recentFacts: [],
};

function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function formatDate(timestamp: number) {
  return new Intl.DateTimeFormat("zh-CN", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(timestamp);
}

function download(name: string, content: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function parseResponse(response: Response) {
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(payload.error || `请求失败（${response.status}）`) as ApiError;
    error.status = response.status;
    error.signInUrl = payload.signInUrl;
    throw error;
  }
  return payload;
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
    settings: <><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.88l-2.83 2.83a1.7 1.7 0 0 0-1.88-.34A1.7 1.7 0 0 0 14 20.93V21h-4v-.08A1.7 1.7 0 0 0 9 19.37a1.7 1.7 0 0 0-1.88.34l-2.83-2.83A1.7 1.7 0 0 0 4.63 15 1.7 1.7 0 0 0 3.08 14H3v-4h.08A1.7 1.7 0 0 0 4.63 9a1.7 1.7 0 0 0-.34-1.88l2.83-2.83A1.7 1.7 0 0 0 9 4.63 1.7 1.7 0 0 0 10 3.08V3h4v.08A1.7 1.7 0 0 0 15 4.63a1.7 1.7 0 0 0 1.88-.34l2.83 2.83A1.7 1.7 0 0 0 19.37 9 1.7 1.7 0 0 0 20.92 10H21v4h-.08A1.7 1.7 0 0 0 19.4 15Z"/></>,
    close: <><path d="m6 6 12 12"/><path d="M18 6 6 18"/></>,
    history: <><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l3 2"/></>,
    plus: <><path d="M12 5v14"/><path d="M5 12h14"/></>,
    trash: <><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="m19 6-1 15H6L5 6"/></>,
    shield: <><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"/><path d="m9 12 2 2 4-4"/></>,
  };
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">{paths[name]}</svg>;
}

function sourceUrl(jobId: string, sourceId: string) {
  return `/api/history/${encodeURIComponent(jobId)}/sources/${encodeURIComponent(sourceId)}`;
}

function progressFields(item: Progress) {
  return {
    progress: item.value,
    processedItems: item.processedItems,
    totalItems: item.totalItems,
    extractedFacts: item.extractedFacts,
  };
}

export default function Home() {
  const [view, setView] = useState<"create" | "history">("create");
  const [sources, setSources] = useState<InputSource[]>([]);
  const [target, setTarget] = useState("");
  const [mode, setMode] = useState<AnalysisMode>("character");
  const [deep, setDeep] = useState(false);
  const [nsfwEnabled, setNsfwEnabled] = useState(false);
  const [pasteName, setPasteName] = useState("");
  const [pasteText, setPasteText] = useState("");
  const [showPaste, setShowPaste] = useState(false);
  const [config, setConfig] = useState<LlmConfig>({ baseUrl: "https://api.openai.com/v1", apiKey: "", model: "gpt-4.1-mini", direct: false });
  const [showConfig, setShowConfig] = useState(false);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [result, setResult] = useState<AnalysisResult | null>(null);
  const [resultTab, setResultTab] = useState<ResultTab>("portrait");
  const [category, setCategory] = useState("all");
  const [error, setError] = useState("");
  const [connection, setConnection] = useState<"" | "testing" | "ok" | "fail">("");
  const [dragging, setDragging] = useState(false);
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [historyError, setHistoryError] = useState("");
  const [historyDetail, setHistoryDetail] = useState<HistoryDetail | null>(null);
  const [detailBusy, setDetailBusy] = useState(false);
  const [displayName, setDisplayName] = useState("");
  const [signInUrl, setSignInUrl] = useState("");
  const [resultSaved, setResultSaved] = useState(true);
  const [stopping, setStopping] = useState(false);
  const uploadingRef = useRef(false);
  const [readingFiles, setReadingFiles] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const totalCharacters = useMemo(() => sources.reduce((sum, source) => sum + source.text.length, 0), [sources]);
  const totalBytes = useMemo(() => sources.reduce((sum, source) => sum + source.size, 0), [sources]);
  const visibleFacts = useMemo(() => result?.facts.filter((fact) => category === "all" || fact.category === category) ?? [], [result, category]);

  const refreshHistory = useCallback(async () => {
    setHistoryLoading(true);
    setHistoryError("");
    try {
      const payload = await parseResponse(await fetch("/api/history", { cache: "no-store" }));
      setHistory(payload.items || []);
      setDisplayName(payload.user?.displayName || "");
      setSignInUrl("");
    } catch (cause) {
      const apiError = cause as ApiError;
      setHistoryError(apiError.message || "无法读取历史记录");
      if (apiError.status === 401) {
        setHistory([]);
        setHistoryDetail(null);
        setDisplayName("");
        setSignInUrl(apiError.signInUrl || "/signin-with-chatgpt?return_to=%2F");
      }
    } finally { setHistoryLoading(false); }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => { void refreshHistory(); }, 0);
    return () => window.clearTimeout(timer);
  }, [refreshHistory]);

  const makeSource = (name: string, text: string, kind: "file" | "paste", size: number): InputSource => {
    const id = crypto.randomUUID();
    const clean = text.trim();
    return { id, name, kind, text: clean, size, chapters: splitChapters(clean, id, name) };
  };

  const addFiles = async (files: File[]) => {
    if (!files.length || uploadingRef.current) return;
    setError("");
    const accepted = files.filter((file) => /\.(txt|md)$/i.test(file.name) || file.type === "text/plain");
    if (!accepted.length) { setError("请选择 TXT 或 Markdown 纯文本文件。"); return; }
    if (sources.length + accepted.length > MAX_SOURCES) { setError(`每次最多输入 ${MAX_SOURCES} 份文本。`); return; }
    if (accepted.some((file) => file.size > MAX_SOURCE_BYTES) || totalBytes + accepted.reduce((sum, file) => sum + file.size, 0) > MAX_TOTAL_BYTES) {
      setError("单份文本最多 20 MB，全部输入总计最多 60 MB。"); return;
    }
    uploadingRef.current = true;
    setReadingFiles(true);
    try {
      const parsed = await Promise.all(accepted.map(async (file) => {
        const text = decodeNovel(await file.arrayBuffer()).trim();
        return makeSource(file.name, text, "file", new Blob([text]).size);
      }));
      const nonempty = parsed.filter((source) => source.text);
      if (!nonempty.length) { setError("所选文件没有可分析的文本。"); return; }
      if (nonempty.some((source) => source.size > MAX_SOURCE_BYTES) || totalBytes + nonempty.reduce((sum, source) => sum + source.size, 0) > MAX_TOTAL_BYTES) {
        setError("转换为 UTF-8 后超过上传限制，单份最多 20 MB，合计最多 60 MB。");
        return;
      }
      setSources((current) => [...current, ...nonempty]);
    } catch { setError("有文件无法读取，请确认它是 UTF-8 或 GB18030 纯文本。"); }
    finally {
      uploadingRef.current = false;
      setReadingFiles(false);
    }
  };

  const addPastedText = () => {
    if (uploadingRef.current) return;
    const text = pasteText.trim();
    if (!text) { setError("请先粘贴一段长文本。"); return; }
    if (sources.length >= MAX_SOURCES) { setError(`每次最多输入 ${MAX_SOURCES} 份文本。`); return; }
    const size = new Blob([text]).size;
    if (size > MAX_SOURCE_BYTES || totalBytes + size > MAX_TOTAL_BYTES) { setError("这段文本超过当前容量限制。"); return; }
    const name = pasteName.trim() || `文本片段 ${sources.filter((source) => source.kind === "paste").length + 1}`;
    setSources((current) => [...current, makeSource(name, text, "paste", size)]);
    setPasteText(""); setPasteName(""); setShowPaste(false); setError("");
  };

  const createHistoryJob = async () => {
    const form = new FormData();
    form.append("metadata", JSON.stringify({
      targetName: mode === "character" ? target.trim() : DESCRIPTION_TITLE,
      deepMode: mode === "descriptions" || deep, nsfwEnabled, model: config.model,
      sources: sources.map((source) => ({ name: source.name, kind: source.kind, characterCount: source.text.length, chapterCount: source.chapters.length })),
    }));
    sources.forEach((source) => form.append("sources", new Blob([source.text], { type: "text/plain;charset=utf-8" }), source.name));
    const payload = await parseResponse(await fetch("/api/history", { method: "POST", body: form }));
    return String(payload.id);
  };

  const patchJob = async (jobId: string, body: Record<string, unknown>) => {
    await parseResponse(await fetch(`/api/history/${jobId}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }));
  };

  const startAnalysis = async () => {
    if (abortRef.current || uploadingRef.current) return;
    if (!sources.length || (mode === "character" && !target.trim())) {
      setError(mode === "character" ? "请至少输入一份文本并填写目标人物。" : "请至少输入一份文本。");
      return;
    }
    if (!config.apiKey.trim() || !config.model.trim()) { setShowConfig(true); setError("请先填写模型名称和 API Key。"); return; }
    setError(""); setResult(null); setView("create"); setStopping(false);
    let latestProgress = { ...EMPTY_PROGRESS, value: 1, title: "正在保存输入", detail: `准备 ${sources.length} 份文本` };
    setProgress(latestProgress);
    const controller = new AbortController();
    abortRef.current = controller;
    let jobId: string | null = null;
    let analysis: AnalysisResult | null = null;
    let lastPersisted = 0;
    try {
      jobId = await createHistoryJob();
      controller.signal.throwIfAborted();
      latestProgress = { ...latestProgress, value: 3, title: "已保存输入，准备分析" };
      setProgress(latestProgress);
      await patchJob(jobId, { status: "processing", phase: latestProgress.title, ...progressFields(latestProgress) });
      controller.signal.throwIfAborted();
      analysis = await runNovelAnalysis({
        mode, sources, target: target.trim(), deep, nsfwEnabled, config, signal: controller.signal,
        onProgress: (item) => {
          latestProgress = item;
          setProgress(item);
        },
        onPersist: async (item) => {
          const now = Date.now();
          if (!jobId || now - lastPersisted < 1200) return;
          await patchJob(jobId, { status: "processing", phase: item.title, ...progressFields(item) }).catch(() => undefined);
          lastPersisted = now;
        },
      });
      controller.signal.throwIfAborted();
      const phase = analysis.synthesisIncomplete ? "已保存证据，阶段综合未完成" : "提取已完成";
      await patchJob(jobId, { status: "completed", progress: 100, phase, processedItems: analysis.stats.contexts, totalItems: analysis.stats.contexts, extractedFacts: analysis.facts.length, result: analysis });
      showResult(analysis);
    } catch (cause) {
      const aborted = controller.signal.aborted;
      const message = cause instanceof Error ? cause.message : "分析没有完成，请重试。";
      if (jobId) {
        await patchJob(jobId, {
          status: aborted ? "cancelled" : "failed",
          ...progressFields(latestProgress),
          phase: aborted ? "用户停止分析" : analysis ? "结果保存失败" : "分析失败",
          error: aborted ? null : message,
        }).catch(() => undefined);
      }
      if (!aborted) {
        if (analysis) showResult(analysis, false);
        setError(message);
      }
    } finally {
      setProgress(null);
      setStopping(false);
      abortRef.current = null;
      void refreshHistory();
    }
  };

  const stopAnalysis = () => {
    setStopping(true);
    abortRef.current?.abort();
  };

  const showResult = (analysis: AnalysisResult, saved = true) => {
    setResult(analysis);
    setResultSaved(saved);
    setResultTab(analysis.mode === "descriptions" ? "evidence" : "portrait");
    setCategory("all");
    setView("create");
  };

  const openHistory = async (item: HistoryItem) => {
    setHistoryError("");
    setDetailBusy(true);
    try {
      const detail: HistoryDetail = await parseResponse(await fetch(`/api/history/${item.id}`, { cache: "no-store" }));
      setHistoryDetail(detail);
    } catch (cause) {
      setHistoryError(cause instanceof Error ? cause.message : "无法读取上传明细");
    } finally {
      setDetailBusy(false);
    }
  };

  const reloadHistorySources = async (detail: HistoryDetail) => {
    setHistoryError("");
    setDetailBusy(true);
    try {
      const recovered = await Promise.all(detail.sources.map(async (source) => {
        const response = await fetch(sourceUrl(detail.job.id, source.id), { cache: "no-store" });
        if (!response.ok) await parseResponse(response);
        const text = await response.text();
        return makeSource(source.name, text, source.kind, new Blob([text]).size);
      }));
      const descriptionRun = detail.result?.mode === "descriptions" || detail.job.targetName === DESCRIPTION_TITLE;
      setSources(recovered);
      setMode(descriptionRun ? "descriptions" : "character");
      setTarget(descriptionRun ? "" : detail.job.targetName);
      setDeep(detail.job.deepMode);
      setNsfwEnabled(detail.job.nsfwEnabled);
      setResult(null);
      setError("");
      setView("create");
    } catch (cause) {
      setHistoryError(cause instanceof Error ? cause.message : "无法恢复已上传的书稿");
    } finally {
      setDetailBusy(false);
    }
  };

  const deleteHistory = async (item: HistoryItem) => {
    if (!window.confirm(`删除「${item.targetName}」的这条历史及其已存书稿？此操作不可撤销。`)) return;
    setHistoryError("");
    setDetailBusy(true);
    try {
      await parseResponse(await fetch(`/api/history/${item.id}`, { method: "DELETE" }));
      if (item.id === historyDetail?.job.id) setHistoryDetail(null);
      await refreshHistory();
    } catch (cause) {
      setHistoryError(cause instanceof Error ? cause.message : "删除失败");
    } finally {
      setDetailBusy(false);
    }
  };

  const testConnection = async () => {
    setConnection("testing"); setError("");
    try { await testModel(config); setConnection("ok"); }
    catch (cause) { setConnection("fail"); setError(cause instanceof Error ? cause.message : "连接失败"); }
  };

  const onDrop = (event: DragEvent) => {
    event.preventDefault(); setDragging(false); void addFiles(Array.from(event.dataTransfer.files));
  };

  const startNew = () => {
    if (abortRef.current || uploadingRef.current) return;
    setResult(null); setSources([]); setTarget(""); setError(""); setView("create"); setProgress(null);
    setMode("character");
    setNsfwEnabled(false);
  };

  return (
    <main>
      <header className="topbar">
        <button className="brand brand-button" onClick={startNew} disabled={!!progress} aria-label="墨鉴首页"><span className="brand-mark">墨</span><span>墨鉴 <small>人物侧写工坊</small></span></button>
        <nav className="main-nav" aria-label="主导航">
          <button className={view === "create" ? "active" : ""} onClick={() => setView("create")}><Icon name="spark" size={15} />精读工坊</button>
          <button className={view === "history" ? "active" : ""} disabled={!!progress || readingFiles} onClick={() => { setView("history"); void refreshHistory(); }}><Icon name="history" size={15} />我的历史{history.length > 0 && <span>{history.length}</span>}</button>
        </nav>
        <div className="header-actions">
          {signInUrl ? <a className="signin-link" href={signInUrl} target="_top">登录以保存历史</a> : displayName && <span className="local-badge"><i />{displayName}</span>}
          <button className="icon-button" onClick={() => setShowConfig(true)} aria-label="模型设置"><Icon name="settings" /></button>
        </div>
      </header>

      {view === "history" && <HistoryView
        items={history} loading={historyLoading} busy={detailBusy} error={historyError} signInUrl={signInUrl}
        detail={historyDetail} onNew={startNew}
        onOpen={(item) => void openHistory(item)} onDelete={(item) => void deleteHistory(item)}
        onClose={() => setHistoryDetail(null)} onResult={showResult} onReuse={(detail) => void reloadHistorySources(detail)}
      />}

      {view === "create" && !result && !progress && <>
        <section className="hero compact-hero" id="top">
          <div className="hero-copy">
            <p className="eyebrow"><span /><Icon name="spark" size={14} /> 多文本人物精读</p>
            <h1>把书里散落的细节，<br />汇成一份<span>人物描写</span>。</h1>
            <p className="hero-lead">从长篇小说提取人物的相貌、身材、穿搭和说话方式，也可以独立提取景色与建筑。</p>
          </div>
          <div className="hero-metrics"><div><b>{sources.length || "—"}</b><span>输入文本</span></div><div><b>{totalCharacters ? totalCharacters.toLocaleString() : "—"}</b><span>待分析字符</span></div><div><b>{history.length || "—"}</b><span>历史任务</span></div></div>
        </section>

        <section className="workspace-card multi-workspace">
          <div className="section-heading"><div><p>新建精读任务</p><h2>输入书稿与分析选项</h2></div></div>
          <div className="multi-input-grid">
            <div className="sources-panel">
              <div className="panel-label-row"><div className="field-label">书稿与长文本 <span>{sources.length}/{MAX_SOURCES}</span></div><button onClick={() => setShowPaste((value) => !value)}><Icon name="plus" size={14} />粘贴长文本</button></div>
              <div className={`dropzone multi-dropzone ${dragging ? "dragging" : ""}`} onDragOver={(event) => { event.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={onDrop} onClick={() => fileRef.current?.click()} role="button" tabIndex={0} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); fileRef.current?.click(); } }}>
                <span className="upload-icon"><Icon name="upload" size={21} /></span><div><strong>拖入多本小说</strong><p>或点击批量选择 TXT / MD</p></div><small>单份 20 MB · 总计 60 MB</small>
                <input ref={fileRef} hidden multiple type="file" accept=".txt,.md,text/plain" onClick={(event) => event.stopPropagation()} onChange={(event: ChangeEvent<HTMLInputElement>) => { const files = Array.from(event.target.files || []); event.target.value = ""; void addFiles(files); }} />
              </div>
              {showPaste && <div className="paste-editor"><input value={pasteName} onChange={(event) => setPasteName(event.target.value)} placeholder="片段名称（可选）" maxLength={80} /><textarea value={pasteText} onChange={(event) => setPasteText(event.target.value)} placeholder="在这里粘贴一章、一个番外或任意长文本……" rows={6} /><div><span>{pasteText.length.toLocaleString()} 字符</span><button onClick={addPastedText}>加入输入队列</button></div></div>}
              <div className="source-list">
                {sources.map((source, index) => <article key={source.id}><span className="source-order">{String(index + 1).padStart(2, "0")}</span><span className="source-icon"><Icon name="book" size={16} /></span><div><strong>{source.name}</strong><p>{source.kind === "file" ? "上传文件" : "粘贴文本"} · {source.chapters.length} 章/段 · {source.text.length.toLocaleString()} 字符 · {formatSize(source.size)}</p></div><button onClick={() => setSources((current) => current.filter((item) => item.id !== source.id))} aria-label={`移除 ${source.name}`}><Icon name="close" size={15} /></button></article>)}
                {!sources.length && <button className="sample-link empty-sample" disabled={readingFiles} onClick={() => { const sample = makeSource("示例小说片段.txt", SAMPLE_TEXT, "paste", new Blob([SAMPLE_TEXT]).size); setSources([sample]); setTarget("沈舟"); }}>使用示例片段</button>}
              </div>
            </div>

            <aside className="analysis-options">
              <div className="field-label">提取内容</div>
              <div className="mode-switch" role="group" aria-label="提取内容">
                <button className={mode === "character" ? "active" : ""} aria-pressed={mode === "character"} onClick={() => setMode("character")}><strong>人物侧写</strong><small>相貌、身材、穿搭、说话方式与台词</small></button>
                <button className={mode === "descriptions" ? "active" : ""} aria-pressed={mode === "descriptions"} onClick={() => setMode("descriptions")}><strong>景色与建筑</strong><small>关键词与原文片段</small></button>
              </div>
              {mode === "character" ? <>
                <label className="field-label mode-title" htmlFor="target">目标人物</label>
                <div className="name-input"><span>人</span><input id="target" value={target} onChange={(event) => setTarget(event.target.value)} placeholder="例如：萧炎" maxLength={30} /></div>
                <p className="field-help">填写常用名字，AI 会继续查找化名与称号。</p>
                <div className="field-label mode-title">阅读模式</div>
                <div className="mode-switch" role="group" aria-label="阅读模式"><button className={!deep ? "active" : ""} aria-pressed={!deep} onClick={() => setDeep(false)}><strong>标准精读</strong><small>聚焦出现姓名或别名的片段</small></button><button className={deep ? "active" : ""} aria-pressed={deep} onClick={() => setDeep(true)}><strong>深度通读</strong><small>适合第一人称小说或完整侧写</small></button></div>
              </> : <p className="field-help">逐段扫描全部文本，无需指定人物。</p>}

              <div className="safety-setting">
                <div><span className="safety-icon"><Icon name="shield" size={17} /></span><p><strong>NSFW 内容提取</strong><small>{nsfwEnabled ? "允许中性整理成年人的敏感事实" : "过滤露骨内容，不写入侧写与证据"}</small></p></div>
                <button className={`toggle ${nsfwEnabled ? "on" : ""}`} role="switch" aria-label="NSFW 内容提取" aria-checked={nsfwEnabled} onClick={() => setNsfwEnabled((value) => !value)}><i /></button>
                {nsfwEnabled && <em>仅提取原文事实，不续写或美化；涉及未成年人时只做非露骨风险标记。</em>}
              </div>

              <div className="storage-note"><Icon name="history" size={16} /><p><strong>自动保存到历史</strong><span>历史中可回看上传明细、进度和生成结果。</span></p></div>
            </aside>
          </div>
          {error && <div className="error-banner" role="alert">{error}</div>}
          <div className="start-row"><button className="config-summary" onClick={() => setShowConfig(true)}><Icon name="key" /><span>{config.apiKey ? `${config.model} · 已配置` : "配置模型与 API Key"}</span><b>设置</b></button><div className="queue-summary"><span>{sources.length} 份文本</span><span>{totalCharacters.toLocaleString()} 字符</span><button className="primary-button" disabled={readingFiles || !sources.length || (mode === "character" && !target.trim()) || !!signInUrl} onClick={() => void startAnalysis()}><Icon name="spark" />{readingFiles ? "正在读取文本…" : "保存并开始精读"}</button>{signInUrl && <a href={signInUrl} target="_top" className="signin-link">登录后开始</a>}</div></div>
        </section>
      </>}

      {view === "create" && progress && <ProgressView progress={progress} sources={sources} stopping={stopping} onStop={stopAnalysis} />}

      {view === "create" && result && <ResultView result={result} saved={resultSaved} saveError={error} tab={resultTab} setTab={setResultTab} category={category} setCategory={setCategory} visibleFacts={visibleFacts} onNew={startNew} />}

      {showConfig && <div className="modal-backdrop"><section className="config-modal" role="dialog" aria-modal="true" aria-labelledby="config-title"><button className="modal-close" onClick={() => setShowConfig(false)} aria-label="关闭"><Icon name="close" /></button><p className="eyebrow"><Icon name="key" size={14} /> 模型连接</p><h2 id="config-title">连接 OpenAI 兼容模型</h2><p className="modal-lead">Key 不会写入浏览器存储或项目文件；分析片段会发送至你配置的模型服务。</p>
        <label>API 地址<input value={config.baseUrl} onChange={(event) => setConfig({ ...config, baseUrl: event.target.value })} placeholder="https://api.openai.com/v1" /></label>
        <label>模型名称<input value={config.model} onChange={(event) => setConfig({ ...config, model: event.target.value })} placeholder="gpt-4.1-mini" /></label>
        <label>API Key<input type="password" autoComplete="off" value={config.apiKey} onChange={(event) => setConfig({ ...config, apiKey: event.target.value })} placeholder="sk-…" /></label>
        <label className="checkbox"><span className="sr-only">浏览器直连</span><input type="checkbox" checked={config.direct} onChange={(event) => setConfig({ ...config, direct: event.target.checked })} /><span><b>浏览器直连模型地址</b><small>仅用于已允许跨域访问的 Ollama 等本地服务</small></span></label>
        {error && connection === "fail" && <div className="error-banner compact">{error}</div>}
        <div className="modal-actions"><button className="secondary-button" disabled={!config.apiKey || !config.model || connection === "testing"} onClick={() => void testConnection()}>{connection === "testing" ? "正在测试…" : connection === "ok" ? "连接成功 ✓" : "测试连接"}</button><button className="primary-button" onClick={() => { setShowConfig(false); setError(""); }}>保存设置</button></div>
      </section></div>}

      <footer className="site-footer"><span>墨鉴 · Novel Character Profiler</span><p>AI 可能出错，重要设定请结合原文证据复核。</p></footer>
    </main>
  );
}

function ProgressView({ progress, sources, stopping, onStop }: { progress: Progress; sources: InputSource[]; stopping: boolean; onStop: () => void }) {
  return <section className="progress-workspace">
    <div className="progress-copy"><p className="eyebrow"><Icon name="spark" size={14} /> AI 正在精读</p><h1>{progress.title}</h1><p>{progress.detail}</p></div>
    <div className="progress-dashboard">
      <div className="progress-overview"><div className="progress-ring" style={{ "--progress": `${progress.value * 3.6}deg` } as React.CSSProperties}><span><b>{progress.value}%</b><small>总体进度</small></span></div><div className="progress-numbers"><div><b>{progress.processedItems}</b><span>已处理片段</span></div><div><b>{progress.totalItems || "—"}</b><span>片段总数</span></div><div><b>{progress.extractedFacts}</b><span>已提取事实</span></div></div></div>
      <div className="live-extract"><div className="live-title"><span><i />实时提取</span><b>{progress.currentSource || "正在准备文本"}</b></div><div className="live-feed">{progress.recentFacts.length ? progress.recentFacts.map((fact, index) => <p key={`${fact}-${index}`}><span>{String(Math.max(1, progress.extractedFacts - progress.recentFacts.length + index + 1)).padStart(3, "0")}</span>{fact}</p>) : <p className="feed-placeholder">模型返回的关键事实会实时显示在这里……</p>}</div></div>
    </div>
    <div className="progress-bar-large" role="progressbar" aria-label="分析进度" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress.value}><i style={{ width: `${progress.value}%` }} /></div>
    <div className="document-progress-list">{sources.map((source) => <span key={source.id} className={progress.currentSourceId === source.id ? "active" : ""}><Icon name="book" size={13} />{source.name}</span>)}</div>
    <button className="text-button" disabled={stopping || progress.value >= 97} onClick={onStop}>{stopping ? "正在停止…" : progress.value >= 97 ? "正在保存结果…" : "停止分析并保留当前进度"}</button>
  </section>;
}

function HistoryView({ items, loading, busy, error, signInUrl, detail, onNew, onOpen, onDelete, onClose, onResult, onReuse }: {
  items: HistoryItem[]; loading: boolean; busy: boolean; error: string; signInUrl: string; detail: HistoryDetail | null;
  onNew: () => void; onOpen: (item: HistoryItem) => void; onDelete: (item: HistoryItem) => void;
  onClose: () => void; onResult: (result: AnalysisResult) => void; onReuse: (detail: HistoryDetail) => void;
}) {
  const statusLabels: Record<string, string> = { queued: "等待开始", processing: "提取中", completed: "处理结束", failed: "失败", cancelled: "已停止", interrupted: "已中断", deleting: "待清理" };
  const detailRef = useRef<HTMLElement>(null);
  const detailId = detail?.job.id;
  useEffect(() => {
    if (detailId) detailRef.current?.scrollIntoView({ block: "nearest" });
  }, [detailId]);
  return <section className="history-page">
    <div className="history-header"><div><p className="eyebrow"><Icon name="history" size={14} /> PERSONAL ARCHIVE</p><h1>我的精读历史</h1><p>回看上传书稿、任务进度和已经生成的人物档案。</p></div><button className="primary-button small" onClick={onNew}>新建精读</button></div>
    {error && <p className="error-banner" role="alert">{error} {signInUrl && <a href={signInUrl} target="_top">使用 ChatGPT 登录</a>}</p>}
    {loading ? <div className="history-loading">正在读取历史档案……</div>
      : !items.length && error ? null
      : !items.length ? <div className="history-empty"><span>卷</span><h2>还没有精读记录</h2><p>创建第一个任务后，上传与生成进度会显示在这里。</p></div>
      : <div className="history-grid">{items.map((item) => <article key={item.id} className={`history-card status-${item.status}`}>
          <div className="history-card-top"><span className="history-seal">{item.targetName.slice(0, 1)}</span><div><small>{formatDate(item.createdAt)}</small><h2>{item.targetName}</h2></div><b>{statusLabels[item.status] || item.status}</b></div>
          <p>{item.phase}</p>
          <div className="history-progress"><i style={{ width: `${item.progress}%` }} /></div>
          <div className="history-meta"><span>{item.documentCount} 份文本</span><span>{item.characterCount.toLocaleString()} 字符</span><span>{item.extractedFacts} 条事实</span>{item.nsfwEnabled && <span className="nsfw-tag">NSFW</span>}</div>
          {item.error && <em>{item.error}</em>}
          <footer><button disabled={busy} onClick={() => onOpen(item)}>查看上传明细</button><button disabled={busy} onClick={() => onDelete(item)} aria-label={`删除 ${item.targetName} 的历史`}><Icon name="trash" size={14} /></button></footer>
        </article>)}</div>}
    {detail && <section ref={detailRef} className="history-detail" aria-label="上传明细">
      <header><div><h2>{detail.job.targetName} · 上传明细</h2><p>{statusLabels[detail.job.status] || detail.job.status} · {detail.job.progress}% · {detail.job.processedItems}/{detail.job.totalItems} 片段 · {detail.job.extractedFacts} 条证据</p></div><button className="icon-button" onClick={onClose} disabled={busy} aria-label="关闭上传明细"><Icon name="close" /></button></header>
      <ul>{detail.sources.map((source) => <li key={source.id}><div><strong>{source.name}</strong><span>{source.kind === "paste" ? "粘贴文本" : "上传文件"} · {source.chapter_count} 章/段 · {source.character_count.toLocaleString()} 字符</span></div><a href={sourceUrl(detail.job.id, source.id)} download={source.name}>下载文本</a></li>)}</ul>
      <footer>
        {detail.result && <button className="primary-button small" disabled={busy} onClick={() => detail.result && onResult(detail.result)}>打开结果</button>}
        {detail.sources.length > 0 && <button className="secondary-button" disabled={busy} onClick={() => onReuse(detail)}>{busy ? "请稍候…" : "重新使用这些文本"}</button>}
      </footer>
    </section>}
  </section>;
}

function ResultView({ result, saved, saveError, tab, setTab, category, setCategory, visibleFacts, onNew }: {
  result: AnalysisResult; saved: boolean; saveError: string; tab: ResultTab; setTab: (tab: ResultTab) => void;
  category: string; setCategory: (category: string) => void; visibleFacts: AnalysisResult["facts"]; onNew: () => void;
}) {
  const descriptions = result.mode === "descriptions";
  const reportTitle = descriptions ? "描述提取" : "人物侧写";
  const presentCategories = new Set(result.facts.map((fact) => fact.category));
  const categories = Object.entries(CATEGORY_LABELS).filter(([key]) => presentCategories.has(key));
  return <section className="results-shell">
    <div className="result-header"><div><p className="eyebrow"><Icon name="check" size={14} /> {saved ? "已保存历史" : "结果可导出"}</p><h1>{result.profile.name}<span>{reportTitle}</span></h1><p>{result.sources.map((source) => source.name).join(" · ")}</p></div><div className="result-actions"><button onClick={() => download(`${result.profile.name}-${reportTitle}.json`, JSON.stringify(result, null, 2), "application/json")}><Icon name="download" /> JSON</button><button className="primary-button small" onClick={() => download(`${result.profile.name}-${reportTitle}.md`, toMarkdown(result), "text/markdown;charset=utf-8")}><Icon name="download" /> 导出 Markdown</button></div></div>
    {!saved && <p className="error-banner" role="alert">结果保存失败。{saveError}</p>}
    {result.synthesisIncomplete && <p className="error-banner" role="status">阶段综合未完成。已提取的原文证据仍可查看和导出。</p>}
    {descriptions && <p className="description-overview">{result.profile.overview}</p>}
    <div className="stat-strip"><span><b>{result.stats.documents}</b> 份文本</span><span><b>{result.stats.chapters}</b> 章节已扫描</span><span><b>{result.stats.contexts}</b> 个已处理片段</span><span><b>{result.facts.length}</b> 条证据</span>{result.nsfwEnabled && <span><b>ON</b> NSFW 提取</span>}</div>
    <div className="result-tabs" role="group" aria-label="结果视图">
      {!descriptions && <>
        <button className={tab === "portrait" ? "active" : ""} aria-pressed={tab === "portrait"} onClick={() => setTab("portrait")}>人物描写</button>
        <button className={tab === "profile" ? "active" : ""} aria-pressed={tab === "profile"} onClick={() => setTab("profile")}>阶段侧写</button>
      </>}
      <button className={tab === "evidence" ? "active" : ""} aria-pressed={tab === "evidence"} onClick={() => setTab("evidence")}>{descriptions ? "关键词与描述" : "原文证据"} <span>{result.facts.length}</span></button>
      <button onClick={onNew}>新建精读</button>
    </div>
    {!descriptions && tab === "portrait" && <PortraitView facts={result.facts} />}
    {!descriptions && tab === "profile" && <div className="profile-layout"><aside className="profile-aside"><div className="portrait-letter">{result.profile.name.slice(0, 1)}</div><h2>{result.profile.name}</h2><p>{result.profile.aliases.join(" · ")}</p><div className="aside-rule" /><span>总体侧写</span><blockquote>{result.profile.overview}</blockquote></aside><div className="profile-main">
      {result.profile.stableTraits.length > 0 && <section className="traits-section"><div className="content-title"><span>壹</span><div><p>STABLE PROFILE</p><h2>跨阶段稳定特征</h2></div></div><div className="trait-grid">{result.profile.stableTraits.map((trait, index) => <article key={index}><span>{trait.category}</span><p>{trait.description}</p><small>{Math.round(trait.confidence * 100)}% 置信度 · {trait.evidenceIds.join(" / ")}</small></article>)}</div></section>}
      <section className="timeline-section"><div className="content-title"><span>贰</span><div><p>CHARACTER TIMELINE</p><h2>人物阶段时间线</h2></div></div>{result.profile.stages.length ? <div className="timeline">{result.profile.stages.map((stage, index) => <article className="stage-card" key={`${stage.title}-${index}`}><div className="timeline-node"><b>{String(index + 1).padStart(2, "0")}</b></div><div className="stage-content"><div className="stage-title"><div><small>{stage.range}</small><h3>{stage.title}</h3></div><span>{stage.evidenceIds.length} 条关联证据</span></div><p className="stage-summary">{stage.summary}</p><StageFields stage={stage} /></div></article>)}</div> : <div className="empty-result">阶段综合暂未生成，请在原文证据中查看事实。</div>}</section>
      {(result.profile.contradictions.length > 0 || result.profile.gaps.length > 0) && <section className="notes-section"><div className="content-title"><span>参</span><div><p>EDITOR&apos;S NOTES</p><h2>矛盾与证据缺口</h2></div></div>{result.profile.contradictions.map((item, index) => <p key={`c${index}`}><b>待核对</b>{item.description} <small>{item.evidenceIds.join(" / ")}</small></p>)}{result.profile.gaps.map((item, index) => <p key={`g${index}`}><b>缺口</b>{item}</p>)}</section>}
    </div></div>}
    {tab === "evidence" && <div className="evidence-view"><div className="evidence-toolbar"><div><h2>{descriptions ? "景色与建筑描述" : "原文证据库"}</h2><p>每条证据附有书稿和章节，灰色标记的引文需要复核。</p></div><select value={category} onChange={(event) => setCategory(event.target.value)} aria-label="按类别筛选"><option value="all">全部类别</option>{categories.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></div>{!visibleFacts.length && <p className="empty-result">当前类别没有可查看的描述。</p>}<div className="evidence-list">{visibleFacts.map((fact) => <article key={fact.id}><div className="evidence-top"><span className="fact-id">{fact.id}</span><span className="category-tag">{CATEGORY_LABELS[fact.category] || fact.category}</span><span>{fact.sourceName} / {fact.chapterTitle}</span><b className={fact.verified ? "verified" : "unverified"}>{fact.verified ? "引文已校验" : "需人工复核"}</b></div><h3>{fact.value}</h3>{!!fact.keywords?.length && <ul className="fact-keywords" aria-label="关键词">{fact.keywords.map((word) => <li key={word}>{word}</li>)}</ul>}<blockquote><Icon name="quote" size={14} />{fact.quote || "模型未提供有效原文引文"}</blockquote><footer><span>{fact.evidenceType}</span><span>置信度 {Math.round(fact.confidence * 100)}%</span>{fact.stageHint && <span>{fact.stageHint}</span>}</footer></article>)}</div></div>}
  </section>;
}

function StageFields({ stage }: { stage: ProfileStage }) {
  const fields: [string, string[]][] = [
    ["相貌外表", stage.appearance],
    ["身高体型", stage.physique ?? []],
    ["衣着打扮", stage.clothing],
    ["说话方式", stage.speech ?? []],
    ["能力", stage.abilities],
    ["装备", stage.equipment],
    ["人物关系", stage.relationships],
    ["关键经历", stage.events],
    ["性格简述", stage.personality.slice(0, 1)],
  ];
  return <div className="stage-fields">{fields.filter(([, values]) => values.length).map(([label, values]) => <div key={label}><h4>{label}</h4><ul>{values.map((value, index) => <li key={index}>{value}</li>)}</ul></div>)}</div>;
}

function PortraitView({ facts }: { facts: Fact[] }) {
  const groups = useMemo(() => {
    const byCategory = new Map<string, Fact[]>(PORTRAIT_SECTIONS.map(({ category }) => [category, []]));
    for (const fact of facts) {
      if (fact.category === "dialogue" && (!fact.verified || !fact.quote)) continue;
      byCategory.get(fact.category)?.push(fact);
    }
    return PORTRAIT_SECTIONS.map(({ category, label }) => ({
      category,
      label,
      facts: byCategory.get(category) ?? [],
    }));
  }, [facts]);

  return <div className="portrait-grid">
    {groups.map(({ category, label, facts: entries }) => (
      <PortraitSection key={category} category={category} label={label} entries={entries} />
    ))}
  </div>;
}

function PortraitSection({ category, label, entries }: { category: string; label: string; entries: Fact[] }) {
  const [limit, setLimit] = useState(3);
  const dialogue = category === "dialogue";
  return <section className={`portrait-section${dialogue ? " portrait-dialogue" : ""}`} aria-labelledby={`portrait-${category}`}>
    <header className="portrait-section-title">
      <h2 id={`portrait-${category}`}>{label}</h2>
      <span>{entries.length} 条</span>
    </header>
    {entries.length > 0 ? <ul className="portrait-facts">
      {entries.slice(0, limit).map((fact) => <li key={fact.id} className="portrait-fact">
        {dialogue ? <>
          <blockquote>{fact.quote}</blockquote>
          <p className="portrait-context">{fact.speaker && <strong>{fact.speaker} · </strong>}{fact.value}</p>
          {fact.speakerEvidence && <details className="portrait-attribution">
            <summary>查看说话人原文</summary>
            <p>{fact.speakerEvidence}</p>
          </details>}
        </> : <>
          <p>{fact.value}</p>
          {!!fact.keywords?.length && <ul className="fact-keywords" aria-label="关键词">{fact.keywords.map((word) => <li key={word}>{word}</li>)}</ul>}
          {fact.verified && fact.quote && <blockquote>{fact.quote}</blockquote>}
        </>}
        <footer>
          <span>{fact.sourceName} · {fact.chapterTitle}</span>
          {fact.stageHint && <span>{fact.stageHint}</span>}
          <span>{fact.id} · {fact.evidenceType}{fact.verified ? " · 原文已校验" : " · 引文待复核"}</span>
        </footer>
      </li>)}
    </ul> : <p className="portrait-empty">{dialogue ? "这次分析未找到归属明确的原文台词。" : "这次分析未找到该类描述。"}</p>}
    {entries.length > limit && <button className="portrait-more" onClick={() => setLimit((count) => count + 8)}>查看更多{label}（剩余 {entries.length - limit} 条）</button>}
  </section>;
}
