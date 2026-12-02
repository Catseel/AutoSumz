import { randomUUID } from "node:crypto";
import { lstat, readFile, stat, writeFile } from "node:fs/promises";
import { basename, dirname, extname } from "node:path";
import { parseArgs } from "node:util";
import { decodeNovel, runNovelAnalysis, splitChapters, toMarkdown } from "../app/lib/novel-analysis";
import type { InputSource, LlmConfig } from "../app/lib/types";

const MAX_SOURCES = 12;
const MAX_SOURCE_BYTES = 20 * 1024 * 1024;
const MAX_TOTAL_BYTES = 60 * 1024 * 1024;
const DEFAULT_BASE_URL = "https://api.openai.com/v1";
const DEFAULT_MODEL = "gpt-4.1-mini";

const usage = `墨鉴 · 本地文本分析

用法：
  npm run analyze -- --character "人物名" [选项] 小说.txt [续集.txt ...]
  npm run analyze -- --descriptions [选项] 小说.txt [续集.txt ...]

选项：
  -c, --character 人物名   生成人物侧写
      --descriptions      提取景色和建筑
      --deep              深度通读
      --nsfw              以中性措辞整理成年人敏感内容（默认关闭）
  -j, --json              输出 JSON（默认 Markdown）
  -o, --out 文件          写入新文件（.json 后缀自动选用 JSON）
  -h, --help              显示帮助

模型配置：AUTOSUMZ_API_KEY、AUTOSUMZ_BASE_URL、AUTOSUMZ_MODEL。
未设置时分别读取 OPENAI_API_KEY、OPENAI_BASE_URL、OPENAI_MODEL。
默认地址 https://api.openai.com/v1，默认模型 gpt-4.1-mini。
支持 UTF-8 和 GB18030 的 TXT / Markdown。进度写入 stderr。
`;

function modelConfig(): LlmConfig {
  const env = process.env;
  const model = env.AUTOSUMZ_MODEL?.trim() || env.OPENAI_MODEL?.trim() || DEFAULT_MODEL;
  const endpoint = env.AUTOSUMZ_BASE_URL?.trim() || env.OPENAI_BASE_URL?.trim() || DEFAULT_BASE_URL;
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw new Error("模型 API 地址无效，请设置 AUTOSUMZ_BASE_URL。");
  }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error("模型 API 地址须为无凭据、查询参数或片段的 HTTP(S) 基础地址。");
  }
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  const apiKey = env.AUTOSUMZ_API_KEY?.trim() || env.OPENAI_API_KEY?.trim() || (loopback ? "local" : "");
  if (!apiKey) throw new Error("请通过 AUTOSUMZ_API_KEY 或 OPENAI_API_KEY 配置模型密钥。");
  return { apiKey, baseUrl: url.href.replace(/\/+$/, ""), model, direct: true };
}

async function readSources(paths: string[]): Promise<InputSource[]> {
  if (paths.length > MAX_SOURCES) throw new Error(`一次最多分析 ${MAX_SOURCES} 份文本。`);
  const sources: InputSource[] = [];
  let total = 0;
  for (const path of paths) {
    const name = basename(path);
    if (![".txt", ".md", ".markdown"].includes(extname(name).toLowerCase())) {
      throw new Error(`仅支持 TXT / Markdown 文件：${name}`);
    }
    const details = await stat(path);
    if (!details.isFile()) throw new Error(`文本路径不是普通文件：${name}`);
    if (details.size > MAX_SOURCE_BYTES || total + details.size > MAX_TOTAL_BYTES) {
      throw new Error("单份文本不得超过 20 MB，总计不得超过 60 MB。");
    }
    const bytes = await readFile(path);
    if (bytes.length > MAX_SOURCE_BYTES || total + bytes.length > MAX_TOTAL_BYTES) {
      throw new Error("读取时文本超过大小限制，请检查文件是否正在变动。");
    }
    total += bytes.length;
    const text = decodeNovel(new Uint8Array(bytes).buffer).trim();
    const id = randomUUID();
    const chapters = splitChapters(text, id, name);
    if (!chapters.length) throw new Error(`文件没有可分析的内容：${name}`);
    sources.push({ id, name, kind: "file", text, size: bytes.length, chapters });
  }
  return sources;
}

function errorCode(error: unknown): string | undefined {
  return error instanceof Error && "code" in error ? String(error.code) : undefined;
}

async function checkOutput(path: string) {
  try {
    await lstat(path);
  } catch (error) {
    if (errorCode(error) !== "ENOENT") throw error;
    const parent = await stat(dirname(path));
    if (!parent.isDirectory()) throw new Error("输出文件的上级路径不是目录。");
    return;
  }
  throw new Error(`输出文件已存在：${path}`);
}

function hideCredentials(message: string) {
  for (const key of [process.env.AUTOSUMZ_API_KEY?.trim(), process.env.OPENAI_API_KEY?.trim()]) {
    if (key) message = message.replaceAll(key, "[密钥已隐藏]");
  }
  return message;
}

async function main() {
  const controller = new AbortController();
  const interrupt = () => controller.abort();
  process.once("SIGINT", interrupt);
  try {
    const { values, positionals } = parseArgs({
      allowPositionals: true,
      options: {
        character: { type: "string", short: "c" },
        descriptions: { type: "boolean" },
        deep: { type: "boolean" },
        nsfw: { type: "boolean" },
        json: { type: "boolean", short: "j" },
        out: { type: "string", short: "o" },
        help: { type: "boolean", short: "h" },
      },
    });
    if (values.help) {
      process.stdout.write(usage);
      return;
    }
    const target = values.character?.trim() ?? "";
    if (values.descriptions && values.character !== undefined) {
      throw new Error("--character 与 --descriptions 请选择其一。");
    }
    if (!target && !values.descriptions) throw new Error("请使用 --character 指定人物，或使用 --descriptions。");
    if (!positionals.length) throw new Error("请提供至少一份 TXT / Markdown 路径。");
    if (values.out !== undefined && !values.out.trim()) throw new Error("--out 需要一个输出文件路径。");
    if (values.out) await checkOutput(values.out);
    const config = modelConfig();
    const sources = await readSources(positionals);
    let lastReport = "";
    const result = await runNovelAnalysis({
      mode: values.descriptions ? "descriptions" : "character",
      target,
      deep: values.deep ?? false,
      nsfwEnabled: values.nsfw ?? false,
      config,
      sources,
      signal: controller.signal,
      onProgress(report) {
        const detail = hideCredentials(`[${report.value}%] ${report.title} · ${report.detail}`);
        if (detail === lastReport) return;
        process.stderr.write(detail + "\n");
        lastReport = detail;
      },
    });
    const json = values.json || (values.out && extname(values.out).toLowerCase() === ".json");
    const output = json ? JSON.stringify(result, null, 2) + "\n" : toMarkdown(result);
    if (values.out) {
      await writeFile(values.out, output, { encoding: "utf8", flag: "wx", mode: 0o600 });
      process.stderr.write(hideCredentials(`[100%] 已保存至 ${values.out}\n`));
    } else {
      process.stdout.write(output);
      process.stderr.write("[100%] 完成\n");
    }
    if (result.synthesisIncomplete) process.stderr.write("部分阶段综合未完成，已输出可用证据。\n");
  } catch (error) {
    const aborted = controller.signal.aborted;
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(aborted ? "分析已取消。\n" : `错误：${hideCredentials(message)}\n`);
    process.exitCode = aborted ? 130 : 1;
  } finally {
    process.removeListener("SIGINT", interrupt);
  }
}

await main();
