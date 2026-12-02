export type Chapter = {
  id: string;
  index: number;
  title: string;
  text: string;
  sourceId: string;
  sourceName: string;
};

export type InputSource = {
  id: string;
  name: string;
  kind: "file" | "paste";
  text: string;
  size: number;
  chapters: Chapter[];
};

export type EvidenceType = "旁白" | "人物自述" | "他人评价" | "传闻" | "推断";
export type AnalysisMode = "character" | "descriptions";

export type Fact = {
  id: string;
  category: string;
  value: string;
  sourceId: string;
  documentId?: string;
  sourceName: string;
  chapterTitle: string;
  quote: string;
  speaker?: string;
  speakerEvidence?: string;
  evidenceType: EvidenceType;
  confidence: number;
  stageHint?: string;
  keywords?: string[];
  verified: boolean;
};

export type ProfileStage = {
  title: string;
  range: string;
  summary: string;
  appearance: string[];
  physique?: string[];
  clothing: string[];
  speech?: string[];
  personality: string[];
  abilities: string[];
  equipment: string[];
  relationships: string[];
  events: string[];
  evidenceIds: string[];
};

export type Profile = {
  name: string;
  aliases: string[];
  overview: string;
  stableTraits: { category: string; description: string; confidence: number; evidenceIds: string[] }[];
  stages: ProfileStage[];
  contradictions: { description: string; evidenceIds: string[] }[];
  gaps: string[];
};

export type AnalysisResult = {
  mode?: AnalysisMode;
  synthesisIncomplete?: boolean;
  profile: Profile;
  facts: Fact[];
  aliases: string[];
  createdAt: string;
  nsfwEnabled: boolean;
  sources: { id: string; name: string; kind: string; characters: number; chapters: number }[];
  stats: { chapters: number; contexts: number; calls: number; characters: number; documents: number };
};

export type LlmConfig = { baseUrl: string; apiKey: string; model: string; direct: boolean };

export type Progress = {
  value: number;
  title: string;
  detail: string;
  processedItems: number;
  totalItems: number;
  extractedFacts: number;
  currentSource: string;
  currentSourceId?: string;
  recentFacts: string[];
};

export type HistoryItem = {
  id: string;
  targetName: string;
  status: string;
  phase: string;
  progress: number;
  processedItems: number;
  totalItems: number;
  extractedFacts: number;
  documentCount: number;
  characterCount: number;
  deepMode: boolean;
  nsfwEnabled: boolean;
  model: string | null;
  error: string | null;
  createdAt: number;
  updatedAt: number;
  completedAt: number | null;
};

export const PORTRAIT_SECTIONS = [
  { category: "appearance", label: "外貌" },
  { category: "physique", label: "身高体态" },
  { category: "clothing", label: "衣着" },
  { category: "speech", label: "说话习惯" },
  { category: "dialogue", label: "代表性台词" },
] as const;

export const CATEGORY_LABELS: Record<string, string> = {
  identity: "身份",
  ...Object.fromEntries(PORTRAIT_SECTIONS.map(({ category, label }) => [category, label])),
  personality: "性格",
  ability: "能力",
  equipment: "装备",
  relationship: "关系",
  experience: "经历",
  status: "状态",
  nsfw: "成人内容",
  scenery: "景色",
  architecture: "建筑",
  other: "其他",
};
