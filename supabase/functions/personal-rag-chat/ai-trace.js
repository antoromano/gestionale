// COPIA GENERATA da src/services/ai-trace.js con scripts/sync-edge-shared.mjs: NON modificare qui.
// src/services/ai-trace.js
// Osservabilità IA (FASE 1): trace_id, tempi parziali (`embed`, `retrieval`, `llm`), hash del system prompt,
// stima costi in EUR su tabella prezzi aggiornabile, buffer locale in memoria (ultimi 50 trace) e scrittura
// best-effort NON bloccante su `public.ai_traces`.
//
// Modulo PURO: nessun riferimento a `store`, `window` o `Deno`. Condiviso con le Edge Functions tramite
// `scripts/sync-edge-shared.mjs`.

export const MAX_LOCAL_TRACES = 50;

/**
 * Tabella prezzi indicativa in EUR per 1 milione di token (`input` / `output`).
 * Aggiornabile a runtime con `setModelPricingTable` o `registerModelPricing`.
 * Se un modello non corrisponde a nessuna regola nota, `estimateCostEur` restituisce `null` (mai cifre inventate).
 */
export const DEFAULT_MODEL_PRICING_EUR_PER_1M = [
  // OpenAI — serie mini / nano
  { match: /^gpt-5(?:\.\d+)?-nano/i, provider: 'openai', input: 0.10, output: 0.40 },
  { match: /^gpt-5(?:\.\d+)?-mini/i, provider: 'openai', input: 0.25, output: 2.00 },
  { match: /^gpt-4\.1-nano/i, provider: 'openai', input: 0.10, output: 0.40 },
  { match: /^gpt-4\.1-mini/i, provider: 'openai', input: 0.38, output: 1.50 },
  { match: /^gpt-4o-mini/i, provider: 'openai', input: 0.14, output: 0.56 },
  // OpenAI — serie standard / flagship / reasoning
  { match: /^gpt-5(?:\.\d+)?(?:$|-\d)/i, provider: 'openai', input: 1.20, output: 9.50 },
  { match: /^gpt-4\.1(?:$|-\d)/i, provider: 'openai', input: 1.90, output: 7.50 },
  { match: /^gpt-4o(?:$|-\d)/i, provider: 'openai', input: 2.35, output: 9.40 },
  { match: /^o[34]-mini/i, provider: 'openai', input: 1.05, output: 4.20 },
  { match: /^o[13](?:$|-\d)/i, provider: 'openai', input: 1.90, output: 7.60 },

  // Google Gemini — flash-lite / flash / pro
  { match: /^gemini-.*flash-lite/i, provider: 'gemini', input: 0.09, output: 0.38 },
  { match: /^gemini-.*flash/i, provider: 'gemini', input: 0.28, output: 2.35 },
  { match: /^gemini-.*pro/i, provider: 'gemini', input: 1.18, output: 9.40 },

  // Anthropic Claude — haiku / sonnet / opus
  { match: /^claude-.*haiku/i, provider: 'anthropic', input: 0.75, output: 3.75 },
  { match: /^claude-.*sonnet/i, provider: 'anthropic', input: 2.80, output: 14.00 },
  { match: /^claude-.*opus/i, provider: 'anthropic', input: 14.00, output: 70.00 },
];

let activePricingTable = [...DEFAULT_MODEL_PRICING_EUR_PER_1M];
const localTraceBuffer = [];

export function getModelPricingTable() {
  return activePricingTable.map(entry => ({ ...entry }));
}

export function setModelPricingTable(entries = DEFAULT_MODEL_PRICING_EUR_PER_1M) {
  activePricingTable = Array.isArray(entries) ? [...entries] : [...DEFAULT_MODEL_PRICING_EUR_PER_1M];
}

export function registerModelPricing({ match, provider = null, input, output }) {
  if (!match || !Number.isFinite(Number(input)) || !Number.isFinite(Number(output))) {
    throw new Error('Regola tariffaria non valida: servono match, input e output numerici.');
  }
  const normalizedMatch = typeof match === 'string'
    ? new RegExp(`^${match.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i')
    : match;
  activePricingTable = [
    { match: normalizedMatch, provider, input: Number(input), output: Number(output) },
    ...activePricingTable,
  ];
}

/** Genera un identificativo univoco leggibile per il trace. */
export function createTraceId(prefix = 'trc') {
  const ts = Date.now().toString(36);
  const rand = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID().replace(/-/g, '').slice(0, 10)
    : Math.random().toString(36).slice(2, 12);
  return `${prefix}_${ts}_${rand}`;
}

/** Hash deterministico leggero a 64 bit (FNV-1a doppia corsia -> 16 char esadecimali) per confrontare `system_prompt`. */
export function hashPrompt(text = '') {
  const s = String(text || '');
  if (!s) return null;
  let h1 = 0x811c9dc5;
  let h2 = 0xcbf29ce4;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= (c ^ (i & 0xff));
    h2 = Math.imul(h2, 0x01000193);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

/**
 * Calcola il costo stimato in EUR a partire da `(provider, model, inputTokens, outputTokens)`.
 * Restituisce `null` se il modello non è in tabella o se i token non sono disponibili (nessuna stima inventata).
 */
export function estimateCostEur({
  provider = null,
  model = null,
  inputTokens = null,
  outputTokens = null,
  pricingTable = activePricingTable,
} = {}) {
  const cleanModel = String(model || '').replace(/^models\//i, '').trim();
  if (!cleanModel) return null;
  const hasIn = typeof inputTokens === 'number' && Number.isFinite(inputTokens) && inputTokens >= 0;
  const hasOut = typeof outputTokens === 'number' && Number.isFinite(outputTokens) && outputTokens >= 0;
  if (!hasIn && !hasOut) return null;

  const cleanProvider = provider ? String(provider).trim().toLowerCase() : null;
  const table = Array.isArray(pricingTable) ? pricingTable : activePricingTable;
  const entry = table.find(rule => {
    if (!rule?.match) return false;
    if (rule.provider && cleanProvider && rule.provider !== cleanProvider) return false;
    return rule.match instanceof RegExp
      ? rule.match.test(cleanModel)
      : String(cleanModel).toLowerCase() === String(rule.match).toLowerCase();
  });

  if (!entry) return null;
  const inTok = hasIn ? inputTokens : 0;
  const outTok = hasOut ? outputTokens : 0;
  const eur = (inTok * Number(entry.input) + outTok * Number(entry.output)) / 1_000_000;
  return Math.round(eur * 1_000_000) / 1_000_000;
}

/** Cronometro per tracciare latenza totale e tempi parziali (`embed`, `retrieval`, `llm`). */
export function createTraceTimer(nowFn = () => Date.now()) {
  const startedAt = nowFn();
  const breakdown = {};
  const activeStarts = {};

  return {
    start(stage) {
      activeStarts[stage] = nowFn();
    },
    end(stage) {
      if (activeStarts[stage] !== undefined) {
        const delta = Math.max(0, Math.round(nowFn() - activeStarts[stage]));
        breakdown[stage] = (breakdown[stage] || 0) + delta;
        delete activeStarts[stage];
      }
      return breakdown[stage] ?? 0;
    },
    async measure(stage, fn) {
      this.start(stage);
      try {
        return await fn();
      } finally {
        this.end(stage);
      }
    },
    set(stage, ms) {
      if (Number.isFinite(Number(ms)) && Number(ms) >= 0) {
        breakdown[stage] = Math.round(Number(ms));
      }
    },
    snapshot() {
      return {
        latencyMs: Math.max(0, Math.round(nowFn() - startedAt)),
        breakdownMs: { ...breakdown },
      };
    },
  };
}

const VALID_TIERS = new Set(['fast', 'balanced', 'strong']);

/** Normalizza i campi di un record `ai_traces`. */
export function buildTraceRecord(input = {}) {
  const traceId = String(input.trace_id || input.traceId || createTraceId()).trim();
  const usage = input.usage && typeof input.usage === 'object' ? input.usage : null;
  const rawIn = input.input_tokens ?? input.inputTokens ?? usage?.inputTokens ?? null;
  const rawOut = input.output_tokens ?? input.outputTokens ?? usage?.outputTokens ?? null;
  const input_tokens = typeof rawIn === 'number' && Number.isFinite(rawIn) ? Math.round(rawIn) : null;
  const output_tokens = typeof rawOut === 'number' && Number.isFinite(rawOut) ? Math.round(rawOut) : null;
  const provider = input.provider ? String(input.provider) : null;
  const model = input.model ? String(input.model) : null;

  const explicitCost = input.estimated_cost_eur ?? input.estimatedCostEur;
  const estimated_cost_eur = typeof explicitCost === 'number' && Number.isFinite(explicitCost)
    ? Math.round(explicitCost * 1_000_000) / 1_000_000
    : estimateCostEur({ provider, model, inputTokens: input_tokens, outputTokens: output_tokens });

  const system_prompt = input.system_prompt ?? input.systemPrompt ?? null;
  const prompt_hash = input.prompt_hash ?? input.promptHash ?? (system_prompt ? hashPrompt(system_prompt) : null);
  const tierCandidate = input.router_tier ?? input.routerTier ?? null;
  const router_tier = tierCandidate && VALID_TIERS.has(String(tierCandidate)) ? String(tierCandidate) : null;
  const status = input.status === 'error' ? 'error' : 'ok';
  const feedbackRaw = input.user_feedback ?? input.userFeedback ?? null;
  const user_feedback = feedbackRaw === 1 || feedbackRaw === -1 ? feedbackRaw : null;

  return {
    trace_id: traceId,
    ...(input.user_id || input.userId ? { user_id: input.user_id || input.userId } : {}),
    source: String(input.source || 'unknown').trim() || 'unknown',
    domain: input.domain ? String(input.domain) : null,
    router_tier,
    router_reason: input.router_reason ?? input.routerReason ?? null,
    provider,
    model,
    fallback_reason: input.fallback_reason ?? input.fallbackReason ?? null,
    cache_hit: Boolean(input.cache_hit ?? input.cacheHit ?? false),
    user_input: input.user_input ?? input.userInput ?? null,
    system_prompt,
    prompt_hash,
    retrieved_context: input.retrieved_context && typeof input.retrieved_context === 'object'
      ? input.retrieved_context
      : (input.retrievedContext && typeof input.retrievedContext === 'object' ? input.retrievedContext : {}),
    raw_output: input.raw_output !== undefined
      ? (typeof input.raw_output === 'string' ? input.raw_output : JSON.stringify(input.raw_output))
      : (input.rawOutput !== undefined
        ? (typeof input.rawOutput === 'string' ? input.rawOutput : JSON.stringify(input.rawOutput))
        : null),
    input_tokens,
    output_tokens,
    estimated_cost_eur,
    latency_ms: Number.isFinite(Number(input.latency_ms ?? input.latencyMs))
      ? Math.max(0, Math.round(Number(input.latency_ms ?? input.latencyMs)))
      : null,
    breakdown_ms: input.breakdown_ms && typeof input.breakdown_ms === 'object'
      ? input.breakdown_ms
      : (input.breakdownMs && typeof input.breakdownMs === 'object' ? input.breakdownMs : {}),
    status,
    error_code: input.error_code ?? input.errorCode ?? null,
    error_message: input.error_message ?? input.errorMessage ?? null,
    user_feedback,
    created_at: input.created_at || new Date().toISOString(),
  };
}

/** Inserisce/aggiorna un trace nel ring buffer locale in memoria (max 50 elementi). */
export function upsertLocalTrace(record) {
  if (!record?.trace_id) return null;
  const idx = localTraceBuffer.findIndex(t => t.trace_id === record.trace_id);
  if (idx >= 0) {
    localTraceBuffer[idx] = { ...localTraceBuffer[idx], ...record };
    return localTraceBuffer[idx];
  }
  localTraceBuffer.unshift(record);
  if (localTraceBuffer.length > MAX_LOCAL_TRACES) {
    localTraceBuffer.length = MAX_LOCAL_TRACES;
  }
  return record;
}

export function getLocalTraces() {
  return localTraceBuffer.map(t => ({ ...t }));
}

export function clearLocalTraces() {
  localTraceBuffer.length = 0;
}

/**
 * Registra un trace in memoria e, se presente `client`, su `public.ai_traces` in modalità NON bloccante.
 * Qualsiasi errore del DB produce solo un `warnFn` e NON interrompe mai il flusso chiamante.
 */
export async function recordTrace(input = {}, { client = null, userId = null, skipDb = false, warnFn = console.warn } = {}) {
  const record = buildTraceRecord({ ...input, ...(userId ? { user_id: userId } : {}) });
  upsertLocalTrace(record);

  if (!client || skipDb) {
    return { traceId: record.trace_id, record, persisted: false };
  }

  try {
    const res = await client.from('ai_traces').insert(record);
    if (res?.error) {
      warnFn?.('[ai-trace] Impossibile salvare ai_traces:', res.error.message || res.error);
      return { traceId: record.trace_id, record, persisted: false };
    }
    return { traceId: record.trace_id, record, persisted: true };
  } catch (err) {
    warnFn?.('[ai-trace] Errore non bloccante salvataggio ai_traces:', err?.message || err);
    return { traceId: record.trace_id, record, persisted: false };
  }
}

/**
 * Salva il feedback rapido 👍 (`1`) o 👎 (`-1`) su un `trace_id`.
 */
export async function submitTraceFeedback(traceId, feedback, { client = null, userId = null, warnFn = console.warn } = {}) {
  const id = String(traceId || '').trim();
  if (!id) throw new Error('trace_id mancante per il salvataggio del feedback.');
  if (feedback !== 1 && feedback !== -1 && feedback !== null) {
    throw new Error('Il feedback deve essere 1 (👍), -1 (👎) oppure null.');
  }

  const existing = localTraceBuffer.find(t => t.trace_id === id);
  if (existing) existing.user_feedback = feedback;
  else upsertLocalTrace({ trace_id: id, source: 'feedback_only', status: 'ok', user_feedback: feedback, created_at: new Date().toISOString() });

  if (!client) {
    return { ok: true, traceId: id, user_feedback: feedback, persisted: false };
  }

  try {
    let query = client.from('ai_traces').update({ user_feedback: feedback }).eq('trace_id', id);
    if (userId) query = query.eq('user_id', userId);
    const res = await query;
    if (res?.error) {
      warnFn?.('[ai-trace] Impossibile aggiornare user_feedback:', res.error.message || res.error);
      return { ok: false, traceId: id, user_feedback: feedback, persisted: false, error: res.error.message };
    }
    return { ok: true, traceId: id, user_feedback: feedback, persisted: true };
  } catch (err) {
    warnFn?.('[ai-trace] Errore aggiornamento user_feedback:', err?.message || err);
    return { ok: false, traceId: id, user_feedback: feedback, persisted: false, error: err?.message || String(err) };
  }
}

function applyTraceFilters(rows = [], { status = 'all', source = 'all', days = null, limit = 100 } = {}) {
  const cutoffIso = days && Number(days) > 0
    ? new Date(Date.now() - Number(days) * 86400000).toISOString()
    : null;

  return rows
    .filter(r => {
      if (!r || r.source === 'feedback_only') return false;
      if (status === 'error' && r.status !== 'error') return false;
      if (status === 'negative' && Number(r.user_feedback) !== -1) return false;
      if (status === 'positive' && Number(r.user_feedback) !== 1) return false;
      if (source && source !== 'all' && r.source !== source) return false;
      if (cutoffIso && String(r.created_at || '') < cutoffIso) return false;
      return true;
    })
    .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))
    .slice(0, limit);
}

/**
 * Legge i trace on-demand da Supabase (se collegato) unendoli con eventuali trace locali recenti,
 * oppure dal buffer in memoria in modalità locale/test.
 */
export async function fetchTraces(filters = {}, { client = null, userId = null, warnFn = console.warn } = {}) {
  const { status = 'all', source = 'all', days = null, limit = 100 } = filters;
  if (!client) {
    return applyTraceFilters(getLocalTraces(), { status, source, days, limit });
  }

  try {
    let query = client.from('ai_traces').select('*').order('created_at', { ascending: false }).limit(limit);
    if (userId) query = query.eq('user_id', userId);
    if (status === 'error') query = query.eq('status', 'error');
    if (status === 'negative') query = query.eq('user_feedback', -1);
    if (status === 'positive') query = query.eq('user_feedback', 1);
    if (source && source !== 'all') query = query.eq('source', source);
    if (days && Number(days) > 0) {
      const cutoffIso = new Date(Date.now() - Number(days) * 86400000).toISOString();
      query = query.gte('created_at', cutoffIso);
    }
    const { data, error } = await query;
    if (error) {
      warnFn?.('[ai-trace] Lettura ai_traces da Supabase non riuscita, uso buffer locale:', error.message);
      return applyTraceFilters(getLocalTraces(), { status, source, days, limit });
    }
    const remote = Array.isArray(data) ? data : [];
    const seen = new Set(remote.map(r => r.trace_id));
    const merged = [...remote];
    for (const loc of getLocalTraces()) {
      if (loc.trace_id && !seen.has(loc.trace_id)) merged.push(loc);
    }
    return applyTraceFilters(merged, { status, source, days, limit });
  } catch (err) {
    warnFn?.('[ai-trace] Errore lettura ai_traces:', err?.message || err);
    return applyTraceFilters(getLocalTraces(), { status, source, days, limit });
  }
}

/** Calcola KPI sintetici su un elenco di trace filtrati. */
export function summarizeTraces(traces = []) {
  const list = Array.isArray(traces) ? traces : [];
  const totalCalls = list.length;
  let errorCalls = 0;
  let negativeFeedbackCalls = 0;
  let positiveFeedbackCalls = 0;
  let cacheHits = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let estimatedCostEur = 0;
  let pricedCalls = 0;
  let latencySum = 0;
  let latencyCount = 0;

  for (const t of list) {
    if (t?.status === 'error') errorCalls++;
    if (Number(t?.user_feedback) === -1) negativeFeedbackCalls++;
    if (Number(t?.user_feedback) === 1) positiveFeedbackCalls++;
    if (t?.cache_hit) cacheHits++;
    if (typeof t?.input_tokens === 'number' && Number.isFinite(t.input_tokens)) inputTokens += t.input_tokens;
    if (typeof t?.output_tokens === 'number' && Number.isFinite(t.output_tokens)) outputTokens += t.output_tokens;
    if (typeof t?.estimated_cost_eur === 'number' && Number.isFinite(t.estimated_cost_eur)) {
      estimatedCostEur += t.estimated_cost_eur;
      pricedCalls++;
    } else if (typeof t?.estimated_cost_eur === 'string' && t.estimated_cost_eur !== '' && Number.isFinite(Number(t.estimated_cost_eur))) {
      estimatedCostEur += Number(t.estimated_cost_eur);
      pricedCalls++;
    }
    if (typeof t?.latency_ms === 'number' && Number.isFinite(t.latency_ms)) {
      latencySum += t.latency_ms;
      latencyCount++;
    }
  }

  return {
    totalCalls,
    okCalls: totalCalls - errorCalls,
    errorCalls,
    errorRatePercent: totalCalls > 0 ? Math.round((errorCalls / totalCalls) * 1000) / 10 : 0,
    negativeFeedbackCalls,
    positiveFeedbackCalls,
    cacheHits,
    inputTokens,
    outputTokens,
    totalTokens: inputTokens + outputTokens,
    estimatedCostEur: Math.round(estimatedCostEur * 1_000_000) / 1_000_000,
    pricedCalls,
    avgLatencyMs: latencyCount > 0 ? Math.round(latencySum / latencyCount) : 0,
  };
}
