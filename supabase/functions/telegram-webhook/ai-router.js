// COPIA GENERATA da src/services/ai-router.js con scripts/sync-edge-shared.mjs: NON modificare qui.
// src/services/ai-router.js
// Router modelli IA a 3 fasce (`fast`, `balanced`, `strong`) — modulo PURO (zero store, DOM, Deno o rete).
// Condiviso tra browser, Edge Functions (`gemini-assistant`, `personal-rag-chat`, `telegram-webhook`) e test.

export const AI_TIERS = {
  fast: {
    id: 'fast',
    label: 'Economico & Veloce',
    shortLabel: 'Economico',
    badge: '⚡ Fast',
    description: 'Domande brevi/fattuali, estrazione note, classificazione e ingestion batch.',
  },
  balanced: {
    id: 'balanced',
    label: 'Bilanciato',
    shortLabel: 'Bilanciato',
    badge: '⚖️ Balanced',
    description: 'Chat RAG multi-fonte standard sul tuo archivio.',
  },
  strong: {
    id: 'strong',
    label: 'Potente & Analitico',
    shortLabel: 'Potente',
    badge: '🧠 Strong',
    description: 'Avvocato del Diavolo, analisi preventivi/margini/finanze e sintesi multi-documento.',
  },
};

export const VALID_PROVIDERS = ['openai', 'gemini', 'anthropic'];
export const DEFAULT_PROVIDER_ORDER = ['openai', 'gemini', 'anthropic'];

export const DEFAULT_AI_ROUTING = {
  providerOrder: [...DEFAULT_PROVIDER_ORDER],
  tiers: {
    fast: { preferredProvider: 'auto', model: '', models: {} },
    balanced: { preferredProvider: 'auto', model: '', models: {} },
    strong: { preferredProvider: 'auto', model: '', models: {} },
  },
};

/** Normalizza un alias manuale di tier ('economico' -> 'fast', 'potente' -> 'strong', 'auto' -> null). */
export function normalizeTierName(value) {
  if (!value || typeof value !== 'string') return null;
  const clean = value.trim().toLowerCase();
  if (!clean || clean === 'auto') return null;
  if (clean === 'fast' || clean === 'economico' || clean === 'veloce') return 'fast';
  if (clean === 'balanced' || clean === 'bilanciato' || clean === 'standard') return 'balanced';
  if (clean === 'strong' || clean === 'potente' || clean === 'pro') return 'strong';
  return null;
}

/** Deduplica e completa l'ordine di preferenza dei provider mantenendo sempre tutti e 3 per il fallback. */
export function normalizeProviderOrder(order) {
  const out = [];
  if (Array.isArray(order)) {
    for (const item of order) {
      const p = String(item || '').trim().toLowerCase();
      if (VALID_PROVIDERS.includes(p) && !out.includes(p)) out.push(p);
    }
  }
  for (const p of DEFAULT_PROVIDER_ORDER) {
    if (!out.includes(p)) out.push(p);
  }
  return out;
}

/** Deduce il provider dal nome modello quando `preferredProvider` è lasciato su `auto`. */
export function inferProviderFromModel(model = '') {
  const m = String(model || '').trim().toLowerCase();
  if (!m) return null;
  if (m.startsWith('gpt-') || /^o[134](?:-|$)/.test(m) || m.includes('chatgpt')) return 'openai';
  if (m.startsWith('gemini-') || m.startsWith('models/gemini-')) return 'gemini';
  if (m.startsWith('claude-')) return 'anthropic';
  return null;
}

function normalizeTierEntry(raw = {}) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const prefRaw = String(r.preferredProvider || 'auto').trim().toLowerCase();
  const preferredProvider = VALID_PROVIDERS.includes(prefRaw) ? prefRaw : 'auto';
  const model = typeof r.model === 'string' ? r.model.trim() : '';
  const rawModels = r.models && typeof r.models === 'object' ? r.models : {};
  const models = {};
  for (const p of VALID_PROVIDERS) {
    const v = typeof rawModels[p] === 'string' ? rawModels[p].trim() : '';
    if (v) models[p] = v;
  }
  return { preferredProvider, model, models };
}

/** Normalizza l'oggetto `ai_routing` salvato in `settings` / Supabase (senza mai includere segreti). */
export function normalizeRoutingConfig(raw = null) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const tiers = r.tiers && typeof r.tiers === 'object' ? r.tiers : {};
  return {
    providerOrder: normalizeProviderOrder(r.providerOrder),
    tiers: {
      fast: normalizeTierEntry(tiers.fast),
      balanced: normalizeTierEntry(tiers.balanced),
      strong: normalizeTierEntry(tiers.strong),
    },
  };
}

const STRONG_ANALYSIS_RE = /\b(preventiv[oi]|marginalit[aà]|margin[ei]|cash\s*flow|cashflow|roi\b|strategi[ae]|confronta|analizza|analisi\s+approfondit|valuta\s+(?:se|il|la|i|le)|convenienz[ae]|sostenibilit[aà]|simulazion[ei]|piano\s+(?:di|strategico|finanziario)|architettur[ae]|ristruttur|negozia|offerta\s+commercial|rischi[o]?|avvocato\s+del\s+diavolo|pro\s+e\s+contro|trade-?off)\b/i;

const FAST_FACTUAL_RE = /^(quanto|quanti|quante|quando|qual\s+[eè]|quali\s+sono|chi\s+[eè]|dove\s+si\s+trova|che\s+ora|a\s+che\s+ora|dammi\s+il|ricordami|riassumi\s+in\s+breve)\b/i;

const FAST_TASKS = new Set([
  'extract',
  'extract_facts',
  'import_facts',
  'telegram_extract',
  'ingestion_batch',
  'classify',
  'quick_summary',
]);

/**
 * Determina la fascia (`fast` | `balanced` | `strong`), il motivo leggibile, l'ordine di fallback dei provider
 * e gli eventuali override di modello per provider.
 *
 * @param {object} [params]
 * @param {string} [params.task='rag_chat'] es. `'rag_chat'`, `'inspector'`, `'telegram_extract'`, `'import_facts'`, `'ingestion_batch'`
 * @param {string} [params.question=''] testo domanda o prompt utente
 * @param {string|null} [params.profile=null] id profilo `AI_PROFILES` (es. `'devils_advocate'`, `'ingestion_batch'`, `'finance_coach'`)
 * @param {string|null} [params.domain=null] dominio canonico (`'finance'`, `'work'`, `'cucina'`, ecc.)
 * @param {number} [params.chunkCount=0] numero di chunk recuperati
 * @param {number} [params.factCount=0] numero di fatti attivi recuperati
 * @param {boolean} [params.devilsAdvocate=false] modalità Avvocato del Diavolo attiva
 * @param {string|null} [params.manualTier=null] override scelto dall'utente (`'fast'` | `'balanced'` | `'strong'` | `'auto'`)
 * @param {object|null} [params.routingConfig=null] configurazione `ai_routing` dell'utente
 * @returns {{ tier: 'fast'|'balanced'|'strong', reason: string, providerOrder: Array<'openai'|'gemini'|'anthropic'>, modelOverrides: { openai?: string, gemini?: string, anthropic?: string } }}
 */
export function routeAiRequest({
  task = 'rag_chat',
  question = '',
  profile = null,
  domain = null,
  chunkCount = 0,
  factCount = 0,
  devilsAdvocate = false,
  manualTier = null,
  routingConfig = null,
} = {}) {
  const cfg = normalizeRoutingConfig(routingConfig);
  const q = String(question || '').trim();
  const qLen = q.length;
  const chunks = Number(chunkCount) || 0;
  const facts = Number(factCount) || 0;
  const explicitTier = normalizeTierName(manualTier);

  let tier = 'balanced';
  let reason = 'Chat RAG multi-fonte standard';

  if (explicitTier) {
    tier = explicitTier;
    reason = `Selezione manuale utente (${AI_TIERS[explicitTier]?.shortLabel || explicitTier})`;
  } else if (devilsAdvocate === true || profile === 'devils_advocate' || task === 'devils_advocate') {
    tier = 'strong';
    reason = 'Modalità Avvocato del Diavolo (analisi critica di rischi e margini)';
  } else if (profile === 'ingestion_batch' || FAST_TASKS.has(String(task || '').toLowerCase())) {
    tier = 'fast';
    reason = profile === 'ingestion_batch' || task === 'ingestion_batch'
      ? 'Ingestion batch compatta da coda appunti'
      : 'Estrazione strutturata / classificazione rapida';
  } else if (profile === 'finance_coach') {
    tier = 'strong';
    reason = 'Profilo Finance Coach (analisi marginalità, ROI e cash flow)';
  } else if (STRONG_ANALYSIS_RE.test(q)) {
    tier = 'strong';
    reason = 'Domanda analitica/strategica (preventivi, margini, rischi o confronto)';
  } else if (domain === 'finance' && qLen > 45) {
    tier = 'strong';
    reason = 'Analisi su dominio Finanza & Investimenti';
  } else if (chunks >= 6 || (chunks >= 5 && facts >= 10) || qLen >= 420) {
    tier = 'strong';
    reason = chunks >= 6
      ? `Sintesi su molteplici fonti (${chunks} chunk recuperati)`
      : 'Richiesta articolata ad alto contesto';
  } else if (task === 'inspector') {
    tier = qLen > 240 ? 'balanced' : 'fast';
    reason = tier === 'fast'
      ? 'Estrazione operativa rapida dal prompt'
      : 'Estrazione operativa con contesto esteso';
  } else if (
    (qLen > 0 && qLen <= 55 && chunks <= 2)
    || (FAST_FACTUAL_RE.test(q) && qLen <= 95 && chunks <= 3)
  ) {
    tier = 'fast';
    reason = 'Domanda breve/fattuale a risposta rapida';
  } else {
    tier = 'balanced';
    reason = 'Chat RAG multi-fonte bilanciata';
  }

  const tierCfg = cfg.tiers[tier] || cfg.tiers.balanced;
  let providerOrder = [...cfg.providerOrder];
  if (tierCfg.preferredProvider && VALID_PROVIDERS.includes(tierCfg.preferredProvider)) {
    providerOrder = [
      tierCfg.preferredProvider,
      ...providerOrder.filter(p => p !== tierCfg.preferredProvider),
    ];
  }

  const modelOverrides = { ...tierCfg.models };
  if (tierCfg.model) {
    const targetProvider = VALID_PROVIDERS.includes(tierCfg.preferredProvider)
      ? tierCfg.preferredProvider
      : (inferProviderFromModel(tierCfg.model) || providerOrder[0]);
    if (targetProvider) {
      modelOverrides[targetProvider] = tierCfg.model;
      if (tierCfg.preferredProvider === 'auto' && providerOrder[0] !== targetProvider) {
        providerOrder = [targetProvider, ...providerOrder.filter(p => p !== targetProvider)];
      }
    }
  }

  return {
    tier,
    reason,
    providerOrder,
    modelOverrides,
  };
}
