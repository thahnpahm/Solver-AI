import type { ExcelGuide, ProblemSpec, SolutionResult, TableInput, VariableResult } from '../types.ts';
import { buildConstraintChecks, solveMILP } from './milpSolver.ts';
import type { MILPConstraint, MILPVariable, VarType } from './milpSolver.ts';

export type LLMProviderId = 'gemini' | 'groq' | 'openrouter' | 'openai' | 'ollama';
export type LLMRoutingMode = 'auto' | 'always' | 'local_only';

export interface ApiKeyEntry {
  id: string;
  label: string;
  key: string;
  enabled: boolean;
  cooldownUntil?: number;
  lastError?: string;
}

export interface LLMConfig {
  provider: LLMProviderId;
  apiKey: string; // synced with active key for backwards compatibility
  apiKeys: ApiKeyEntry[]; // ordered key pool for the active provider
  providerKeyPools?: Partial<Record<LLMProviderId, ApiKeyEntry[]>>;
  activeKeyIndex: number;
  autoRotateOnLimit: boolean;
  model: string;
  baseUrl: string;
  routingMode: LLMRoutingMode;
}

export interface LLMProviderPreset {
  id: LLMProviderId;
  name: string;
  labelVi: string;
  labelEn: string;
  defaultModel: string;
  suggestedModels: string[];
  baseUrl: string;
  requiresKey: boolean;
  supportsVision: boolean;
  keyUrl?: string;
}

export const LLM_PROVIDER_PRESETS: Record<LLMProviderId, LLMProviderPreset> = {
  gemini: {
    id: 'gemini',
    name: 'Google Gemini',
    labelVi: 'Google Gemini (Miễn phí · Đọc ảnh trực tiếp)',
    labelEn: 'Google Gemini (Free tier · Direct Vision)',
    defaultModel: 'gemini-2.5-flash',
    suggestedModels: ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.0-flash'],
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    requiresKey: true,
    supportsVision: true,
    keyUrl: 'https://aistudio.google.com/apikey',
  },
  groq: {
    id: 'groq',
    name: 'Groq',
    labelVi: 'Groq (Miễn phí · Tốc độ cao)',
    labelEn: 'Groq (Free tier · Ultra-fast)',
    defaultModel: 'llama-3.3-70b-versatile',
    suggestedModels: ['llama-3.3-70b-versatile', 'qwen/qwen3-32b', 'openai/gpt-oss-120b'],
    baseUrl: 'https://api.groq.com/openai/v1',
    requiresKey: true,
    supportsVision: false,
    keyUrl: 'https://console.groq.com/keys',
  },
  openrouter: {
    id: 'openrouter',
    name: 'OpenRouter',
    labelVi: 'OpenRouter (Đa mô hình · Miễn phí/Trả phí)',
    labelEn: 'OpenRouter (Multi-model · Free/Paid)',
    defaultModel: 'google/gemini-2.5-flash',
    suggestedModels: [
      'google/gemini-2.5-flash',
      'meta-llama/llama-3.3-70b-instruct:free',
      'openai/gpt-4o-mini',
    ],
    baseUrl: 'https://openrouter.ai/api/v1',
    requiresKey: true,
    supportsVision: true,
    keyUrl: 'https://openrouter.ai/keys',
  },
  openai: {
    id: 'openai',
    name: 'OpenAI',
    labelVi: 'OpenAI (GPT-4o mini / GPT-4.1)',
    labelEn: 'OpenAI (GPT-4o mini / GPT-4.1)',
    defaultModel: 'gpt-4o-mini',
    suggestedModels: ['gpt-4o-mini', 'gpt-4.1-mini', 'gpt-4o'],
    baseUrl: 'https://api.openai.com/v1',
    requiresKey: true,
    supportsVision: true,
    keyUrl: 'https://platform.openai.com/api-keys',
  },
  ollama: {
    id: 'ollama',
    name: 'Ollama',
    labelVi: 'Ollama (Cục bộ 100% · Không cần Key)',
    labelEn: 'Ollama (100% Local · No API Key)',
    defaultModel: 'qwen2.5:7b',
    suggestedModels: ['qwen2.5:7b', 'llama3.1:8b', 'deepseek-r1:8b'],
    baseUrl: 'http://localhost:11434/v1',
    requiresKey: false,
    supportsVision: false,
  },
};

const STORAGE_KEY = 'solver_ai_llm_config';

function makeKeyId(idx: number): string {
  return `key_${idx + 1}_${Math.random().toString(36).slice(2, 7)}`;
}

function sanitizeKeyEntries(
  rawList: unknown,
  legacySingleKey?: string
): ApiKeyEntry[] {
  const hasExplicitArray = Array.isArray(rawList);
  const entries: ApiKeyEntry[] = [];
  if (hasExplicitArray) {
    rawList.forEach((raw, idx) => {
      if (!raw || typeof raw !== 'object') return;
      const item = raw as Partial<ApiKeyEntry>;
      const key = typeof item.key === 'string' ? item.key.trim() : '';
      const label =
        typeof item.label === 'string' && item.label.trim()
          ? item.label.trim()
          : `Key #${idx + 1}`;
      const id =
        typeof item.id === 'string' && item.id.trim()
          ? item.id.trim()
          : makeKeyId(idx);
      const enabled = typeof item.enabled === 'boolean' ? item.enabled : true;
      const cooldownUntil =
        typeof item.cooldownUntil === 'number' && Number.isFinite(item.cooldownUntil)
          ? item.cooldownUntil
          : undefined;
      const lastError =
        typeof item.lastError === 'string' && item.lastError.trim()
          ? item.lastError.trim()
          : undefined;
      entries.push({ id, label, key, enabled, cooldownUntil, lastError });
    });
  }

  if (entries.length === 0) {
    entries.push({
      id: 'key_1',
      label: 'Key #1',
      key: !hasExplicitArray && typeof legacySingleKey === 'string' ? legacySingleKey.trim() : '',
      enabled: true,
    });
  }

  return entries;
}

export function normalizeLLMConfig(raw: Partial<LLMConfig>): LLMConfig {
  const provider: LLMProviderId =
    raw.provider && raw.provider in LLM_PROVIDER_PRESETS
      ? raw.provider
      : 'gemini';
  const preset = LLM_PROVIDER_PRESETS[provider];
  const routingMode: LLMRoutingMode =
    raw.routingMode === 'always' ||
    raw.routingMode === 'local_only' ||
    raw.routingMode === 'auto'
      ? raw.routingMode
      : 'auto';

  const legacyKey = typeof raw.apiKey === 'string' ? raw.apiKey.trim() : '';
  const apiKeys = sanitizeKeyEntries(raw.apiKeys, legacyKey);

  const pools: Partial<Record<LLMProviderId, ApiKeyEntry[]>> = {};
  if (raw.providerKeyPools && typeof raw.providerKeyPools === 'object') {
    for (const pid of Object.keys(LLM_PROVIDER_PRESETS) as LLMProviderId[]) {
      const poolList = raw.providerKeyPools[pid];
      if (Array.isArray(poolList) && poolList.length > 0) {
        pools[pid] = sanitizeKeyEntries(poolList);
      }
    }
  }
  pools[provider] = apiKeys.map((k) => ({ ...k }));

  let activeKeyIndex =
    typeof raw.activeKeyIndex === 'number' && Number.isInteger(raw.activeKeyIndex)
      ? raw.activeKeyIndex
      : 0;
  if (activeKeyIndex < 0 || activeKeyIndex >= apiKeys.length) {
    activeKeyIndex = 0;
  }

  // Prefer keeping apiKey synced with the active enabled key, or first enabled non-empty key
  const activeCandidate = apiKeys[activeKeyIndex];
  const firstEnabled = apiKeys.find((e) => e.enabled && e.key.trim().length > 0);
  const firstNonEmpty = apiKeys.find((e) => e.key.trim().length > 0);
  const syncedApiKey =
    activeCandidate && activeCandidate.enabled && activeCandidate.key.trim()
      ? activeCandidate.key.trim()
      : firstEnabled?.key.trim() ??
        firstNonEmpty?.key.trim() ??
        (!Array.isArray(raw.apiKeys) ? legacyKey : '');

  return {
    provider,
    apiKey: syncedApiKey,
    apiKeys,
    providerKeyPools: pools,
    activeKeyIndex,
    autoRotateOnLimit:
      typeof raw.autoRotateOnLimit === 'boolean' ? raw.autoRotateOnLimit : true,
    model:
      typeof raw.model === 'string' && raw.model.trim()
        ? raw.model.trim()
        : preset.defaultModel,
    baseUrl:
      typeof raw.baseUrl === 'string' && raw.baseUrl.trim()
        ? raw.baseUrl.trim().replace(/\/+$/, '')
        : preset.baseUrl,
    routingMode,
  };
}

export function getDefaultLLMConfig(provider: LLMProviderId = 'gemini'): LLMConfig {
  const preset = LLM_PROVIDER_PRESETS[provider];
  const initialKey: ApiKeyEntry = {
    id: 'key_1',
    label: 'Key #1',
    key: '',
    enabled: true,
  };
  return {
    provider,
    apiKey: '',
    apiKeys: [initialKey],
    providerKeyPools: { [provider]: [{ ...initialKey }] },
    activeKeyIndex: 0,
    autoRotateOnLimit: true,
    model: preset.defaultModel,
    baseUrl: preset.baseUrl,
    routingMode: 'auto',
  };
}

export function loadLLMConfig(): LLMConfig {
  const fallback = getDefaultLLMConfig('gemini');
  try {
    if (typeof window === 'undefined' || !window.localStorage) return fallback;
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<LLMConfig>;
    return normalizeLLMConfig(parsed);
  } catch {
    return fallback;
  }
}

export function saveLLMConfig(cfg: LLMConfig): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    const normalized = normalizeLLMConfig(cfg);
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(normalized));
  } catch {
    // Ignore storage restriction in sandboxed iframes
  }
}

export function getEnabledKeys(
  cfg: Pick<LLMConfig, 'apiKeys' | 'apiKey'>
): Array<{ entry: ApiKeyEntry; index: number }> {
  const hasPool = Array.isArray(cfg.apiKeys);
  const list = hasPool ? cfg.apiKeys : [];
  const enabled: Array<{ entry: ApiKeyEntry; index: number }> = [];
  list.forEach((entry, index) => {
    if (entry.enabled && entry.key.trim().length > 0) {
      enabled.push({ entry: { ...entry, key: entry.key.trim() }, index });
    }
  });
  if (!hasPool && typeof cfg.apiKey === 'string' && cfg.apiKey.trim()) {
    enabled.push({
      entry: {
        id: 'key_1',
        label: 'Key #1',
        key: cfg.apiKey.trim(),
        enabled: true,
      },
      index: 0,
    });
  }
  return enabled;
}

export function getOrderedKeyCandidates(
  cfg: LLMConfig,
  now: number = Date.now()
): Array<{ entry: ApiKeyEntry; index: number }> {
  const enabled = getEnabledKeys(cfg);
  if (enabled.length <= 1) return enabled;

  const startPos = Math.max(0, cfg.activeKeyIndex);
  // Rotate starting at activeKeyIndex wrapping around all indices
  const rotated = [
    ...enabled.filter((item) => item.index >= startPos),
    ...enabled.filter((item) => item.index < startPos),
  ];

  const ready = rotated.filter(
    (item) => !item.entry.cooldownUntil || item.entry.cooldownUntil <= now
  );
  const coolingDown = rotated.filter(
    (item) => item.entry.cooldownUntil && item.entry.cooldownUntil > now
  );
  // Prefer active non-cooldown keys first, keep cooled-down keys as fallback in case all are in cooldown
  return [...ready, ...coolingDown];
}

export function parseBulkApiKeys(rawText: string, existingCount = 0): ApiKeyEntry[] {
  const tokens = rawText
    .split(/[\r\n,;]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  const seen = new Set<string>();
  const out: ApiKeyEntry[] = [];
  for (const token of tokens) {
    if (seen.has(token)) continue;
    seen.add(token);
    const num = existingCount + out.length + 1;
    out.push({
      id: `key_${num}_${Math.random().toString(36).slice(2, 7)}`,
      label: `Key #${num}`,
      key: token,
      enabled: true,
    });
  }
  return out;
}

export function maskApiKey(key: string): string {
  const trimmed = key.trim();
  if (!trimmed) return '';
  if (trimmed.length <= 8) return `${trimmed.slice(0, 2)}***`;
  return `${trimmed.slice(0, 4)}...${trimmed.slice(-4)}`;
}

export function isLLMConfigured(cfg: LLMConfig): boolean {
  if (cfg.routingMode === 'local_only') return false;
  if (cfg.provider === 'ollama') return cfg.baseUrl.trim().length > 0;
  return getEnabledKeys(cfg).length > 0;
}

export interface LLMFormulatedVar {
  name: string;
  label?: string;
  coef: number;
  type: VarType;
  lb?: number;
  ub?: number | null;
}

export interface LLMFormulatedConstraint {
  name: string;
  coefs: Record<string, number>;
  sense: '<=' | '>=' | '=';
  rhs: number;
}

export interface LLMFormulatedModel {
  title: string;
  summaryVi: string;
  sense: 'min' | 'max';
  objectiveLabel: string;
  objectiveUnit?: string;
  variables: LLMFormulatedVar[];
  constraints: LLMFormulatedConstraint[];
  explanationVi: string[];
  excelFormulas?: string[];
}

export interface LLMFormulateResult {
  kind: 'optimization' | 'chat' | 'batch_chapter';
  formulated?: LLMFormulatedModel;
  solution?: SolutionResult;
  problemSpec?: ProblemSpec;
  batchChapters?: number[];
  batchPreferTemplate?: boolean;
  usedKeyLabel?: string;
  rotatedFrom?: string[];
  messageVi: string;
}

function toFiniteNumber(val: unknown, fallback = 0): number {
  if (typeof val === 'number') return Number.isFinite(val) ? val : fallback;
  if (typeof val === 'string') {
    const cleaned = val.replace(/[$,\s]/g, '').trim();
    if (!cleaned) return fallback;
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : fallback;
  }
  return fallback;
}

function extractJsonObjectText(rawText: string): string {
  const trimmed = rawText.trim();
  const fencedMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fencedMatch ? fencedMatch[1].trim() : trimmed;
  const firstBrace = candidate.indexOf('{');
  const lastBrace = candidate.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    return candidate.slice(firstBrace, lastBrace + 1);
  }
  return candidate;
}

function formatObjectiveDisplay(val: number, unit?: string): string {
  const numStr = val.toLocaleString('en-US', {
    minimumFractionDigits: Number.isInteger(val) ? 0 : 2,
    maximumFractionDigits: 4,
  });
  const u = (unit ?? '').trim();
  if (!u) return numStr;
  if (u === '$' || u === 'USD') return `$${numStr}`;
  if (u === '%') return `${numStr}%`;
  return `${numStr} ${u}`;
}

function colLetter(colIdx0: number): string {
  let n = colIdx0 + 1;
  let str = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    str = String.fromCharCode(65 + rem) + str;
    n = Math.floor((n - 1) / 26);
  }
  return str;
}

/**
 * Pure, testable JSON parser + validator + exact MILP solver.
 * Guarantees mathematical optimality by running `solveMILP` locally on the LLM-formulated model.
 */
export function parseAndSolveLLMJson(
  rawText: string,
  lang: 'vi' | 'en' = 'vi'
): LLMFormulateResult {
  const jsonStr = extractJsonObjectText(rawText);
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(jsonStr) as Record<string, unknown>;
  } catch (err) {
    throw new Error(
      lang === 'vi'
        ? `AI trả về JSON chưa hợp lệ: ${err instanceof Error ? err.message : String(err)}`
        : `Invalid JSON returned by AI: ${err instanceof Error ? err.message : String(err)}`
    );
  }

  if (parsed.kind === 'batch_chapter') {
    const rawChapters = Array.isArray(parsed.chapters) ? parsed.chapters : [];
    const validChapters = Array.from(
      new Set(
        rawChapters
          .map((c) => Number(c))
          .filter((c) => c === 68 || c === 69 || c === 70 || c === 71)
      )
    ).sort((a, b) => a - b);
    const batchChapters = validChapters.length > 0 ? validChapters : [68, 69, 70, 71];
    const replyText =
      typeof parsed.replyVi === 'string' && parsed.replyVi.trim()
        ? parsed.replyVi.trim()
        : lang === 'vi'
        ? `Đang tổng hợp và giải toàn bộ bài trong Chương ${batchChapters.join(', ')}...`
        : `Solving all models in Chapters ${batchChapters.join(', ')}...`;
    return {
      kind: 'batch_chapter',
      batchChapters,
      batchPreferTemplate: Boolean(parsed.templateOnly),
      messageVi: replyText,
    };
  }

  if (
    parsed.kind === 'chat' ||
    (parsed.kind !== 'optimization' &&
      typeof parsed.replyVi === 'string' &&
      !Array.isArray(parsed.variables))
  ) {
    const replyText =
      typeof parsed.replyVi === 'string' && parsed.replyVi.trim()
        ? parsed.replyVi.trim()
        : lang === 'vi'
        ? 'Xin chào! Hãy nhập đề bài toán tối ưu (kèm số liệu, file Excel hoặc ảnh) để tôi mô hình hóa và giải giúp bạn.'
        : 'Hello! Enter an optimization problem (with numbers, an Excel file, or an image) to formulate and solve it.';
    return {
      kind: 'chat',
      messageVi: replyText,
    };
  }

  if (!Array.isArray(parsed.variables) || parsed.variables.length === 0) {
    throw new Error(
      lang === 'vi'
        ? 'Mô hình AI tạo ra chưa có biến quyết định (variables) nào.'
        : 'AI model output contains no decision variables.'
    );
  }

  const sense: 'min' | 'max' =
    typeof parsed.sense === 'string' && parsed.sense.toLowerCase().trim() === 'min'
      ? 'min'
      : 'max';

  const usedNames = new Set<string>();
  const cleanVars: LLMFormulatedVar[] = [];
  const rawNameToClean = new Map<string, string>();

  parsed.variables.forEach((rawVar, idx) => {
    const obj = (rawVar ?? {}) as Record<string, unknown>;
    const rawName = String(obj.name ?? `x${idx + 1}`)
      .trim()
      .replace(/\s+/g, '_');
    let name = rawName || `x${idx + 1}`;
    while (usedNames.has(name)) {
      name = `${name}_${idx + 1}`;
    }
    usedNames.add(name);
    if (rawName) rawNameToClean.set(rawName, name);

    const rawType = String(obj.type ?? 'continuous').toLowerCase().trim();
    const type: VarType =
      rawType === 'binary' || rawType === 'bin'
        ? 'binary'
        : rawType === 'integer' || rawType === 'int'
        ? 'integer'
        : 'continuous';

    const coef = toFiniteNumber(obj.coef, 0);
    const lb = type === 'binary' ? 0 : toFiniteNumber(obj.lb, 0);
    let ub: number | null = null;
    if (type === 'binary') {
      ub = 1;
    } else if (obj.ub !== null && obj.ub !== undefined && obj.ub !== '') {
      const parsedUb = toFiniteNumber(obj.ub, Number.NaN);
      if (Number.isFinite(parsedUb)) ub = parsedUb;
    }

    const label =
      typeof obj.label === 'string' && obj.label.trim() ? obj.label.trim() : undefined;

    cleanVars.push({ name, label, coef, type, lb, ub });
  });

  const cleanConstraints: LLMFormulatedConstraint[] = [];
  const rawConstraints = Array.isArray(parsed.constraints) ? parsed.constraints : [];

  rawConstraints.forEach((rawCons, idx) => {
    const obj = (rawCons ?? {}) as Record<string, unknown>;
    const cName =
      typeof obj.name === 'string' && obj.name.trim()
        ? obj.name.trim()
        : `Constraint ${idx + 1}`;
    const rawSense = String(obj.sense ?? '<=').trim();
    const cSense: '<=' | '>=' | '=' =
      rawSense === '>=' ? '>=' : rawSense === '=' || rawSense === '==' ? '=' : '<=';
    const rhs = toFiniteNumber(obj.rhs, 0);

    const coefMap: Record<string, number> = {};
    if (obj.coefs && typeof obj.coefs === 'object' && !Array.isArray(obj.coefs)) {
      for (const [k, v] of Object.entries(obj.coefs as Record<string, unknown>)) {
        const trimmedKey = k.trim().replace(/\s+/g, '_');
        const resolvedName =
          rawNameToClean.get(k.trim()) ??
          rawNameToClean.get(trimmedKey) ??
          (usedNames.has(trimmedKey) ? trimmedKey : undefined);
        const numVal = toFiniteNumber(v, 0);
        if (resolvedName && numVal !== 0) {
          coefMap[resolvedName] = numVal;
        }
      }
    } else if (Array.isArray(obj.coefs)) {
      (obj.coefs as unknown[]).forEach((v, vIdx) => {
        const mv = cleanVars[vIdx];
        const numVal = toFiniteNumber(v, 0);
        if (mv && numVal !== 0) coefMap[mv.name] = numVal;
      });
    }

    if (Object.keys(coefMap).length > 0) {
      cleanConstraints.push({ name: cName, coefs: coefMap, sense: cSense, rhs });
    }
  });

  const title =
    typeof parsed.title === 'string' && parsed.title.trim()
      ? parsed.title.trim()
      : lang === 'vi'
      ? 'Mô hình Tối ưu hóa (AI LLM)'
      : 'AI-Formulated Optimization Model';
  const summaryVi =
    typeof parsed.summaryVi === 'string' && parsed.summaryVi.trim()
      ? parsed.summaryVi.trim()
      : title;
  const objectiveLabel =
    typeof parsed.objectiveLabel === 'string' && parsed.objectiveLabel.trim()
      ? parsed.objectiveLabel.trim()
      : sense === 'max'
      ? lang === 'vi'
        ? 'Giá trị mục tiêu tối đa (Max Z)'
        : 'Max Objective (Z*)'
      : lang === 'vi'
      ? 'Giá trị mục tiêu tối thiểu (Min Z)'
      : 'Min Objective (Z*)';
  const objectiveUnit =
    typeof parsed.objectiveUnit === 'string' ? parsed.objectiveUnit.trim() : undefined;

  const explanationVi = Array.isArray(parsed.explanationVi)
    ? parsed.explanationVi.map((s) => String(s)).filter((s) => s.trim().length > 0)
    : [];

  const excelFormulas = Array.isArray(parsed.excelFormulas)
    ? parsed.excelFormulas.map((s) => String(s)).filter((s) => s.trim().length > 0)
    : undefined;

  const formulated: LLMFormulatedModel = {
    title,
    summaryVi,
    sense,
    objectiveLabel,
    objectiveUnit,
    variables: cleanVars,
    constraints: cleanConstraints,
    explanationVi,
    excelFormulas,
  };

  // Solve exactly using our local MILP engine
  const milpVars: MILPVariable[] = cleanVars.map((v) => ({
    name: v.name,
    coef: v.coef,
    type: v.type,
    lb: v.lb ?? 0,
    ub: v.ub !== null && v.ub !== undefined ? v.ub : undefined,
  }));

  const milpConstraints: MILPConstraint[] = cleanConstraints.map((c) => ({
    name: c.name,
    coefs: c.coefs,
    sense: c.sense,
    rhs: c.rhs,
  }));

  const milpRes = solveMILP({ sense, variables: milpVars, constraints: milpConstraints });
  const checks =
    milpRes.status === 'optimal'
      ? buildConstraintChecks(milpConstraints, milpRes.values)
      : [];

  const varResults: VariableResult[] = cleanVars.map((v) => {
    const val = milpRes.values[v.name] ?? 0;
    const displayName = v.label && v.label !== v.name ? `${v.name} — ${v.label}` : v.name;
    return {
      name: displayName,
      value: val,
      formatted: Number.isInteger(val)
        ? val.toLocaleString('en-US')
        : val.toLocaleString('en-US', { maximumFractionDigits: 4 }),
      group: v.type,
    };
  });

  const formattedObjective =
    milpRes.status === 'optimal'
      ? formatObjectiveDisplay(milpRes.objective, objectiveUnit)
      : milpRes.status.toUpperCase();

  const solution: SolutionResult = {
    status: milpRes.status === 'optimal' ? 'optimal' : 'infeasible',
    objectiveValue: milpRes.status === 'optimal' ? milpRes.objective : null,
    objectiveLabel,
    formattedObjective,
    variables: varResults,
    constraintChecks: checks,
    explanationVi: [
      ...explanationVi,
      milpRes.status === 'optimal'
        ? `Bộ giải Local MILP xác nhận nghiệm tối ưu toàn cục: ${formattedObjective} (${checks.filter((c) => c.satisfied).length}/${checks.length} ràng buộc đạt).`
        : `Mô hình hiện tại ở trạng thái ${milpRes.status.toUpperCase()} — hãy kiểm tra lại hệ số hoặc nới lỏng ràng buộc trong Bảng LP/MILP thủ công.`,
    ],
    explanationEn: [
      ...explanationVi,
      milpRes.status === 'optimal'
        ? `Local MILP Solver confirmed exact global optimum: ${formattedObjective}.`
        : `Model status: ${milpRes.status.toUpperCase()}.`,
    ],
  };

  // Build ProblemSpec with coefficient table so Practice Template (.xlsx) and Solution (.xlsx) work cleanly
  const lastCol = colLetter(cleanVars.length);
  const coefMatrix: number[][] = [
    cleanVars.map((v) => v.coef),
    ...cleanConstraints.map((c) => cleanVars.map((v) => c.coefs[v.name] ?? 0)),
  ];
  const coefTable: TableInput = {
    key: 'model_coefficients',
    label: lang === 'vi' ? 'Ma trận Hệ số Mô hình' : 'Model Coefficient Matrix',
    rowLabels: [
      `${sense === 'max' ? 'Max' : 'Min'} Objective`,
      ...cleanConstraints.map((c) => `${c.name} (${c.sense} ${c.rhs})`),
    ],
    colLabels: cleanVars.map((v) => v.name),
    values: coefMatrix,
    editable: true,
  };

  const guide: ExcelGuide = {
    targetCell: 'B5',
    objective: sense === 'max' ? 'Max' : 'Min',
    changingCells: `B8:${lastCol}8`,
    constraints: [
      ...cleanConstraints.map((c, i) => `Row ${14 + i}: LHS (${c.name}) ${c.sense} ${c.rhs}`),
      ...cleanVars
        .filter((v) => v.type !== 'continuous')
        .map((v) => `${v.name}: ${v.type === 'binary' ? 'bin' : 'int'}`),
    ],
    keyFormulas:
      excelFormulas && excelFormulas.length > 0
        ? excelFormulas
        : [
            `Objective = SUMPRODUCT(Coefficients, ChangingCells)`,
            `Constraint LHS = SUMPRODUCT(RowCoefficients, $ChangingCells)`,
          ],
    solverMethod: 'Simplex LP',
  };

  const problemSpec: ProblemSpec = {
    id:
      title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_|_$/g, '')
        .slice(0, 28) || 'ai_llm_model',
    chapter: 70,
    code: 'AI LLM',
    titleVi: title,
    titleEn: title,
    category: 'capital_budgeting',
    summaryVi,
    summaryEn: summaryVi,
    tables: [coefTable],
    scalars: [],
    excelGuide: guide,
    solve: () => solution,
  };

  const summaryLines = [
    `🤖 **${title}** *(AI LLM mô hình hóa → Local MILP giải chính xác)*`,
    summaryVi,
  ];
  if (explanationVi.length > 0) {
    summaryLines.push('', ...explanationVi.map((line) => `• ${line}`));
  }

  return {
    kind: 'optimization',
    formulated,
    solution,
    problemSpec,
    messageVi: summaryLines.join('\n'),
  };
}

function serializeSheetsForPrompt(
  sheets?: Record<string, Array<Array<string | number | null>>>
): string {
  if (!sheets) return '';
  const names = Object.keys(sheets);
  if (names.length === 0) return '';
  const chunks: string[] = [];
  for (const name of names.slice(0, 2)) {
    const rows = (sheets[name] ?? []).slice(0, 60);
    if (rows.length === 0) continue;
    chunks.push(`Sheet "${name}":`);
    for (const r of rows) {
      chunks.push(r.map((c) => (c === null || c === undefined ? '' : String(c))).join('\t'));
    }
  }
  return chunks.join('\n');
}

function fileToBase64(file: File): Promise<{ mimeType: string; base64: string; dataUrl: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result ?? '');
      const commaIdx = dataUrl.indexOf(',');
      const base64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : '';
      const mimeType = file.type || 'image/png';
      resolve({ mimeType, base64, dataUrl });
    };
    reader.onerror = () => reject(new Error('Failed to read image file'));
    reader.readAsDataURL(file);
  });
}

const SYSTEM_PROMPT = `You are an expert Operations Research & Excel Solver assistant (SolverAI).
First, classify the user's intent accurately. Return ONLY a single valid JSON object (no markdown fences, no commentary outside JSON) in ONE of these three schemas:

CASE 1 — NOT an optimization problem (casual chat, greetings, weather, jokes, conceptual questions like "Simplex LP là gì?", or ambiguous messages with no concrete numbers/constraints):
Do NOT invent fake variables or fake LP models! Return:
{
  "kind": "chat",
  "replyVi": "Concise, helpful conversational reply in the user's language (Vietnamese if user wrote Vietnamese)."
}

CASE 2 — Batch request to solve all or multiple textbook problems from Wayne Winston Chapters 68, 69, 70, or 71 (e.g. "giải tất cả bài chapter 70 và kết hợp vào 1 file"):
{
  "kind": "batch_chapter",
  "chapters": [70],
  "templateOnly": false,
  "replyVi": "Short Vietnamese confirmation"
}

CASE 3 — Concrete optimization problem (word problem, attached spreadsheet, or problem image):
Formulate it as an exact Linear Programming (LP) or Mixed-Integer Linear Programming (MILP) model in strict JSON:
{
  "kind": "optimization",
  "title": "Short descriptive problem title",
  "summaryVi": "Concise 1-2 sentence Vietnamese summary of the decision problem",
  "sense": "max" | "min",
  "objectiveLabel": "Vietnamese label for the objective (e.g. 'Tổng lợi nhuận tối đa')",
  "objectiveUnit": "Optional unit string such as '$', 'USD', 'nhân viên', 'triệu USD', '%', or ''",
  "variables": [
    {
      "name": "short_identifier_no_spaces",
      "label": "Clear Vietnamese description",
      "coef": number,
      "type": "continuous" | "integer" | "binary",
      "lb": 0,
      "ub": number | null
    }
  ],
  "constraints": [
    {
      "name": "Clear Vietnamese constraint name",
      "coefs": { "exact_var_name": number },
      "sense": "<=" | ">=" | "=",
      "rhs": number
    }
  ],
  "explanationVi": [
    "Step 1: concise Vietnamese explanation of decision variables",
    "Step 2: objective function",
    "Step 3: key constraints"
  ],
  "excelFormulas": [
    "=SUMPRODUCT(...)"
  ]
}
RULES FOR CASE 3:
- Variable names must be valid identifiers without spaces (e.g. "Desk", "Chair", "x1", "P1"). Every key inside constraint.coefs MUST match a variable.name exactly.
- Put upper bounds like "demand <= 80" or "at most 400 hours" either in variable.ub OR as a constraint (avoid redundant conflicting signs). Default lb is 0 unless negative values are explicitly allowed.
- Make sure all numbers are plain JSON numbers (never expressions like "40*60" — compute 2400).
- For integer/binary word problems (people, shifts, shoes, desks, chairs, coins, yes/no projects), set "type": "integer" or "binary" accurately.`;

class LLMRequestError extends Error {
  status: number;
  bodyText: string;
  rotatable: boolean;
  shortReason: string;
  cooldownMs: number;

  constructor(params: {
    message: string;
    status: number;
    bodyText: string;
    rotatable: boolean;
    shortReason: string;
    cooldownMs: number;
  }) {
    super(params.message);
    this.name = 'LLMRequestError';
    this.status = params.status;
    this.bodyText = params.bodyText;
    this.rotatable = params.rotatable;
    this.shortReason = params.shortReason;
    this.cooldownMs = params.cooldownMs;
  }
}

function classifyHttpFailure(
  status: number,
  bodyText: string
): { rotatable: boolean; shortReason: string; cooldownMs: number } {
  const limitPattern =
    /resource_exhausted|quota|rate.?limit|insufficient_quota|tokens?.?per|limit.?exceeded|billing|credit|api_key_invalid|expired|overloaded/i;

  if (status === 429) {
    return { rotatable: true, shortReason: '429 Hết lượt / Quota', cooldownMs: 60_000 };
  }
  if (status === 402) {
    return { rotatable: true, shortReason: '402 Hết token / Credit', cooldownMs: 300_000 };
  }
  if (status === 401 || status === 403) {
    return {
      rotatable: true,
      shortReason: `${status} Key lỗi / Hết quyền`,
      cooldownMs: 300_000,
    };
  }
  if (status === 503) {
    return { rotatable: true, shortReason: '503 Quá tải', cooldownMs: 60_000 };
  }
  if (limitPattern.test(bodyText)) {
    const isBillingOrKey = /billing|credit|api_key_invalid|expired/i.test(bodyText);
    return {
      rotatable: true,
      shortReason: isBillingOrKey ? `${status} Key/Billing hết hạn` : `${status} Hết quota/token`,
      cooldownMs: isBillingOrKey ? 300_000 : 60_000,
    };
  }
  return { rotatable: false, shortReason: `HTTP ${status}`, cooldownMs: 0 };
}

function buildFriendlyHttpError(status: number, bodyText: string, provider: LLMProviderId, lang: 'vi' | 'en'): string {
  if (status === 401 || status === 403) {
    return lang === 'vi'
      ? `API Key của ${LLM_PROVIDER_PRESETS[provider].name} không hợp lệ hoặc đã hết quyền (${status}). Hãy kiểm tra lại trong mục AI LLM.`
      : `${LLM_PROVIDER_PRESETS[provider].name} API key is invalid or unauthorized (${status}).`;
  }
  if (status === 402) {
    return lang === 'vi'
      ? `API Key của ${LLM_PROVIDER_PRESETS[provider].name} đã hết credit / token (402).`
      : `${LLM_PROVIDER_PRESETS[provider].name} key out of credits / tokens (402).`;
  }
  if (status === 429) {
    return lang === 'vi'
      ? `${LLM_PROVIDER_PRESETS[provider].name} đang bị giới hạn tốc độ / hết quota miễn phí (429). Hãy đợi vài giây hoặc đổi key/model khác.`
      : `${LLM_PROVIDER_PRESETS[provider].name} rate limit reached (429).`;
  }
  return lang === 'vi'
    ? `Lỗi gọi ${LLM_PROVIDER_PRESETS[provider].name} (${status}): ${bodyText.slice(0, 220)}`
    : `${LLM_PROVIDER_PRESETS[provider].name} request failed (${status}): ${bodyText.slice(0, 220)}`;
}

async function callGemini(
  config: LLMConfig,
  apiKey: string,
  userPrompt: string,
  imageFile?: File | null,
  lang: 'vi' | 'en' = 'vi'
): Promise<string> {
  const url = `${config.baseUrl.replace(/\/+$/, '')}/models/${encodeURIComponent(config.model)}:generateContent?key=${encodeURIComponent(apiKey.trim())}`;
  const parts: Array<Record<string, unknown>> = [{ text: userPrompt }];
  if (imageFile) {
    const img = await fileToBase64(imageFile);
    parts.push({
      inlineData: {
        mimeType: img.mimeType,
        data: img.base64,
      },
    });
  }

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
      contents: [{ role: 'user', parts }],
      generationConfig: {
        temperature: 0.1,
        responseMimeType: 'application/json',
      },
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    const classified = classifyHttpFailure(res.status, errText);
    throw new LLMRequestError({
      message: buildFriendlyHttpError(res.status, errText, config.provider, lang),
      status: res.status,
      bodyText: errText,
      ...classified,
    });
  }

  const data = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const text = data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
  if (!text.trim()) {
    throw new Error(
      lang === 'vi' ? 'Gemini không trả về nội dung mô hình.' : 'Gemini returned an empty response.'
    );
  }
  return text;
}

async function callOpenAICompatible(
  config: LLMConfig,
  apiKey: string,
  userPrompt: string,
  imageFile?: File | null,
  lang: 'vi' | 'en' = 'vi'
): Promise<string> {
  const endpoint = `${config.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (apiKey.trim()) {
    headers.Authorization = `Bearer ${apiKey.trim()}`;
  }

  const supportsVision = LLM_PROVIDER_PRESETS[config.provider].supportsVision;
  let userContent: unknown = userPrompt;
  if (imageFile && supportsVision) {
    const img = await fileToBase64(imageFile);
    userContent = [
      { type: 'text', text: userPrompt },
      { type: 'image_url', image_url: { url: img.dataUrl } },
    ];
  }

  const sendReq = async (useResponseFormat: boolean) => {
    const body: Record<string, unknown> = {
      model: config.model,
      temperature: 0.1,
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: userContent },
      ],
    };
    if (useResponseFormat) {
      body.response_format = { type: 'json_object' };
    }
    return fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
  };

  let res = await sendReq(true);
  if (res.status === 400) {
    // Some local Ollama / OpenRouter models reject response_format
    res = await sendReq(false);
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    const classified = classifyHttpFailure(res.status, errText);
    throw new LLMRequestError({
      message: buildFriendlyHttpError(res.status, errText, config.provider, lang),
      status: res.status,
      bodyText: errText,
      ...classified,
    });
  }

  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const text = data.choices?.[0]?.message?.content ?? '';
  if (!text.trim()) {
    throw new Error(
      lang === 'vi' ? 'Mô hình AI không trả về nội dung.' : 'AI model returned an empty response.'
    );
  }
  return text;
}

export async function formulateAndSolveWithLLM(params: {
  config: LLMConfig;
  query: string;
  lang: 'vi' | 'en';
  uploadedSheets?: Record<string, Array<Array<string | number | null>>>;
  imageFile?: File | null;
  onConfigChange?: (updated: LLMConfig) => void;
}): Promise<LLMFormulateResult> {
  const { config, query, lang, uploadedSheets, imageFile, onConfigChange } = params;
  if (!isLLMConfigured(config)) {
    throw new Error(
      lang === 'vi'
        ? 'Chưa cấu hình AI LLM (API Key hoặc Ollama).'
        : 'AI LLM is not configured.'
    );
  }

  const sheetText = serializeSheetsForPrompt(uploadedSheets);
  const promptParts = [
    query.trim()
      ? `Problem description:\n${query.trim()}`
      : 'Formulate and solve the optimization problem from the attached table/image.',
  ];
  if (sheetText) {
    promptParts.push(`\nAttached spreadsheet/table data:\n${sheetText}`);
  }
  const userPrompt = promptParts.join('\n');

  if (config.provider === 'ollama') {
    const rawJsonText = await callOpenAICompatible(config, '', userPrompt, imageFile, lang);
    return parseAndSolveLLMJson(rawJsonText, lang);
  }

  const normalized = normalizeLLMConfig(config);
  const candidates = getOrderedKeyCandidates(normalized);
  if (candidates.length === 0) {
    throw new Error(
      lang === 'vi'
        ? 'Chưa có API Key nào đang bật. Hãy thêm hoặc bật ít nhất 1 API Key trong AI LLM.'
        : 'No enabled API keys found. Please add or enable at least 1 API key.'
    );
  }

  const maxAttempts = normalized.autoRotateOnLimit ? candidates.length : 1;
  const workingKeys: ApiKeyEntry[] = normalized.apiKeys.map((k) => ({ ...k }));
  const rotatedFrom: string[] = [];

  for (let i = 0; i < maxAttempts; i++) {
    const cand = candidates[i];
    try {
      const rawJsonText =
        normalized.provider === 'gemini'
          ? await callGemini(normalized, cand.entry.key, userPrompt, imageFile, lang)
          : await callOpenAICompatible(normalized, cand.entry.key, userPrompt, imageFile, lang);

      // Clear cooldown/error on winning key
      if (workingKeys[cand.index]) {
        workingKeys[cand.index] = {
          ...workingKeys[cand.index],
          cooldownUntil: undefined,
          lastError: undefined,
        };
      }

      const updatedConfig = normalizeLLMConfig({
        ...normalized,
        apiKeys: workingKeys,
        activeKeyIndex: cand.index,
        apiKey: cand.entry.key,
      });
      saveLLMConfig(updatedConfig);
      onConfigChange?.(updatedConfig);

      const solved = parseAndSolveLLMJson(rawJsonText, lang);
      return {
        ...solved,
        usedKeyLabel: cand.entry.label,
        rotatedFrom: rotatedFrom.length > 0 ? rotatedFrom : undefined,
      };
    } catch (err) {
      if (err instanceof LLMRequestError) {
        if (workingKeys[cand.index]) {
          workingKeys[cand.index] = {
            ...workingKeys[cand.index],
            cooldownUntil: err.cooldownMs > 0 ? Date.now() + err.cooldownMs : undefined,
            lastError: err.shortReason,
          };
        }
        rotatedFrom.push(`${cand.entry.label} (${err.shortReason})`);

        if (err.rotatable && normalized.autoRotateOnLimit && i < maxAttempts - 1) {
          continue;
        }

        const updatedConfig = normalizeLLMConfig({
          ...normalized,
          apiKeys: workingKeys,
        });
        saveLLMConfig(updatedConfig);
        onConfigChange?.(updatedConfig);

        if (rotatedFrom.length > 1) {
          throw new Error(
            lang === 'vi'
              ? `Tất cả ${rotatedFrom.length} API Key đều gặp giới hạn/lỗi: ${rotatedFrom.join(' -> ')}. Hãy thêm key mới hoặc đợi hết giới hạn.`
              : `All ${rotatedFrom.length} API keys hit limits/errors: ${rotatedFrom.join(' -> ')}.`
          );
        }
        throw err;
      }
      throw err;
    }
  }

  throw new Error(
    lang === 'vi' ? 'Không thể hoàn tất yêu cầu AI LLM.' : 'Failed to complete AI LLM request.'
  );
}

export async function testSingleApiKey(
  config: LLMConfig,
  keyValue: string,
  lang: 'vi' | 'en' = 'vi'
): Promise<{ ok: boolean; message: string }> {
  try {
    const trimmedKey = keyValue.trim();
    if (config.provider !== 'ollama' && !trimmedKey) {
      return {
        ok: false,
        message: lang === 'vi' ? 'Chưa nhập API Key.' : 'API Key is empty.',
      };
    }

    if (config.provider === 'gemini') {
      const url = `${config.baseUrl.replace(/\/+$/, '')}/models/${encodeURIComponent(config.model)}:generateContent?key=${encodeURIComponent(trimmedKey)}`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: 'Reply with JSON: {"ok":true}' }] }],
          generationConfig: { temperature: 0, maxOutputTokens: 32 },
        }),
      });
      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        return { ok: false, message: buildFriendlyHttpError(res.status, errText, config.provider, lang) };
      }
      return {
        ok: true,
        message:
          lang === 'vi'
            ? `Hoạt động tốt (${config.model})`
            : `Connected (${config.model})`,
      };
    }

    const endpoint = `${config.baseUrl.replace(/\/+$/, '')}/chat/completions`;
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (trimmedKey) headers.Authorization = `Bearer ${trimmedKey}`;
    const res = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: config.model,
        temperature: 0,
        max_tokens: 24,
        messages: [{ role: 'user', content: 'Reply with {"ok":true}' }],
      }),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      return { ok: false, message: buildFriendlyHttpError(res.status, errText, config.provider, lang) };
    }
    return {
      ok: true,
      message:
        lang === 'vi'
          ? `Hoạt động tốt (${config.model})`
          : `Connected (${config.model})`,
    };
  } catch (err) {
    return {
      ok: false,
      message:
        lang === 'vi'
          ? `Không thể kết nối tới ${LLM_PROVIDER_PRESETS[config.provider].name}: ${err instanceof Error ? err.message : String(err)}`
          : `Connection failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export async function testAllLLMKeys(
  config: LLMConfig,
  lang: 'vi' | 'en' = 'vi'
): Promise<{
  ok: boolean;
  message: string;
  results: Array<{ id: string; label: string; ok: boolean; message: string }>;
}> {
  if (config.provider === 'ollama') {
    const single = await testSingleApiKey(config, '', lang);
    return {
      ok: single.ok,
      message: single.message,
      results: [{ id: 'ollama', label: 'Ollama', ok: single.ok, message: single.message }],
    };
  }

  const enabled = getEnabledKeys(config);
  if (enabled.length === 0) {
    return {
      ok: false,
      message: lang === 'vi' ? 'Vui lòng nhập ít nhất 1 API Key.' : 'Please enter at least 1 API Key.',
      results: [],
    };
  }

  const results: Array<{ id: string; label: string; ok: boolean; message: string }> = [];
  for (const item of enabled) {
    const res = await testSingleApiKey(config, item.entry.key, lang);
    results.push({
      id: item.entry.id,
      label: item.entry.label,
      ok: res.ok,
      message: res.message,
    });
  }

  const passCount = results.filter((r) => r.ok).length;
  const anyOk = passCount > 0;
  const summary =
    results.length === 1
      ? `${results[0].label}: ${results[0].message}`
      : lang === 'vi'
      ? `${passCount}/${results.length} API Key hoạt động tốt (${config.model}).`
      : `${passCount}/${results.length} API Keys working (${config.model}).`;

  return { ok: anyOk, message: summary, results };
}

export async function testLLMConnection(
  config: LLMConfig,
  lang: 'vi' | 'en' = 'vi'
): Promise<{ ok: boolean; message: string }> {
  const res = await testAllLLMKeys(config, lang);
  return { ok: res.ok, message: res.message };
}
