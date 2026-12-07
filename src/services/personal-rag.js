// src/services/personal-rag.js
// "Chiedi a te stesso" visto dall'app. Con il cloud collegato la domanda va alla funzione sul server
// (personal-rag-chat), che cerca nel database, chiama l'IA con le chiavi del server e scrive il trace in `ai_traces`.
// Senza cloud (uso locale e test) lo stesso motore (`rag-core.js`) gira nel browser sui dati dello store e registra
// il trace nel buffer locale (ultimi 50 trace).

import { store } from './store.js';
import { cloud } from './cloud.js';
import { getSupabase } from './supabase.js';
import { aiGenerate, GeminiError } from './ai-client.js';
import { generateEmbeddingDetailed, upsertFact } from './brain.js';
import { searchChunks } from './brain-docs.js';
import { getAssistantProfileRow } from './assistant-profile.js';
import { askRag, todayIn, searchCollectionItemsLocal } from './rag-core.js';
import { recordTrace, submitTraceFeedback, upsertLocalTrace } from './ai-trace.js';
import {
  computeLocalKbVersion,
  lookupLocalResponseCache,
  writeLocalResponseCache,
  clearResponseCache,
  DEFAULT_CACHE_TTL_DAYS,
} from './ai-cache.js';

const EDGE_TIMEOUT_MS = 110000;

/** Dati vivi letti dallo store: solo le sezioni con l'interruttore acceso. */
function localLiveData(permissions = {}) {
  const raw = {};
  if (permissions.body === true) {
    raw.dailyLogs = store.getAll('body_daily_logs');
    raw.workouts = store.getAll('body_workout_entries');
    raw.columns = store.getAll('body_exercise_columns');
  }
  if (permissions.todos_calendar === true) {
    raw.todos = store.getAll('todos');
    raw.appointments = store.getAll('appointments');
  }
  if (permissions.clients === true) {
    raw.clients = store.getAll('clients');
    raw.quotes = store.getAll('quotes');
  }
  if (permissions.finances === true) {
    raw.transactions = store.getAll('finance_transactions');
    raw.tradingItems = store.getAll('trading_items');
  }
  return raw;
}

function localDeps(settings = {}) {
  const ttlDays = Number(settings.ai_cache_ttl_days) > 0 ? Number(settings.ai_cache_ttl_days) : DEFAULT_CACHE_TTL_DAYS;
  return {
    getProfile: async () => getAssistantProfileRow(),
    getKbVersion: async () => computeLocalKbVersion({
      documents: store.getAll('brain_documents'),
      memories: store.getAll('brain_memories'),
      facts: store.getActiveFacts(),
      profile: getAssistantProfileRow(),
    }),
    lookupCache: async (args) => lookupLocalResponseCache(args),
    writeCache: async (record) => writeLocalResponseCache(record, { ttlDays }),
    embed: async (text) => generateEmbeddingDetailed(text),
    searchChunks: (q) => searchChunks(q),
    getNeighborChunks: async (requests = []) => {
      const all = store.getAll('brain_memories');
      const results = [];
      for (const req of requests) {
        if (!req?.document_id || !Array.isArray(req.indices)) continue;
        const set = new Set(req.indices);
        for (const m of all) {
          if (m && !m.is_deleted && m.document_id === req.document_id && set.has(Number(m.chunk_index) || 0)) {
            results.push(m);
          }
        }
      }
      return results;
    },
    getFacts: async () => store.getActiveFacts(),
    getGraph: async () => store.getBrainGraph(),
    searchCollections: async ({ embedding, source, text, permissions, limit }) => searchCollectionItemsLocal(
      store.getAll('brain_collections'),
      store.getAll('brain_collection_items'),
      { embedding, source, text, permissions, limit },
    ),
    getLiveData: async (permissions) => localLiveData(permissions),
    generate: (p) => aiGenerate({ ...p, skipEdgeTrace: true }),
  };
}

async function askViaEdge(client, body) {
  // le modifiche appena fatte (istruzioni, `ai_routing`, nuovi fatti) devono essere nel database prima che il server le legga
  if (cloud.started) await cloud.flush().catch(() => {});
  const { data, error } = await Promise.race([
    client.functions.invoke('personal-rag-chat', { body }),
    new Promise((_, rej) => setTimeout(() => rej(new GeminiError('timeout', `La chat personale non ha risposto entro ${EDGE_TIMEOUT_MS / 1000} secondi.`)), EDGE_TIMEOUT_MS)),
  ]);
  if (error) {
    let detail = error.message || 'errore sconosciuto';
    try {
      const j = await error.context?.json?.();
      if (j?.error?.message) detail = j.error.message;
    } catch {
      /* corpo non leggibile */
    }
    throw new GeminiError('unavailable', `La chat personale sul cloud non risponde (${detail}).`);
  }
  if (data?.ok) return data;
  const err = data?.error || {};
  throw new GeminiError(err.code || 'unavailable', err.message || 'Errore sconosciuto.');
}

/**
 * Fa una domanda al proprio archivio.
 * @param {object} args
 * @param {string} args.question
 * @param {Array<{role:'user'|'assistant', content:string}>} [args.history] scambi precedenti della stessa conversazione
 * @param {string|null} [args.domain] ambito scelto a mano; null = dedotto dalla domanda
 * @param {'fast'|'balanced'|'strong'|'auto'|null} [args.tierOverride] fascia scelta prima dell'invio
 * @returns {Promise<{answer:string, sources:Array, domain:string, suggestedRule:object|null, model:string|null, provider:string|null, traceId:string|null, usage:object|null, estimatedCostEur:number|null, latencyMs:number|null, routerTier:string|null, routerReason:string|null, context:object, via:'edge'|'local'}>}
 */
export async function askPersonalRag({ question, history = [], domain = null, tierOverride = null, bypassCache = false }) {
  const q = String(question || '').trim();
  if (!q) throw new Error('Scrivi una domanda.');
  const client = getSupabase();
  if (client) {
    const res = await askViaEdge(client, { question: q, history, domain, tierOverride, bypassCache: Boolean(bypassCache) });
    if (res.traceId) {
      upsertLocalTrace({
        trace_id: res.traceId,
        source: 'rag_chat',
        domain: res.domain || domain || null,
        router_tier: res.routerTier || null,
        router_reason: res.routerReason || null,
        provider: res.provider || null,
        model: res.model || null,
        fallback_reason: res.fallbackReason || null,
        cache_hit: Boolean(res.cacheHit),
        user_input: q,
        input_tokens: res.usage?.inputTokens ?? null,
        output_tokens: res.usage?.outputTokens ?? null,
        estimated_cost_eur: res.cacheHit ? 0 : (res.estimatedCostEur ?? null),
        latency_ms: res.latencyMs ?? null,
        breakdown_ms: res.breakdownMs || {},
        status: 'ok',
        created_at: new Date().toISOString(),
      });
    }
    return {
      ...res,
      cacheHit: Boolean(res.cacheHit),
      cacheKind: res.cacheKind || null,
      traceId: res.traceId || null,
      usage: res.usage ?? null,
      estimatedCostEur: res.cacheHit ? 0 : (res.estimatedCostEur ?? null),
      latencyMs: res.latencyMs ?? null,
      routerTier: res.routerTier ?? null,
      routerReason: res.routerReason ?? null,
      via: 'edge',
    };
  }

  const startedAt = Date.now();
  const settings = store.getSettings();
  try {
    const res = await askRag({
      question: q,
      history,
      domain,
      deps: localDeps(settings),
      today: todayIn(settings.timezone || 'Europe/Rome'),
      tierOverride,
      routingConfig: settings.ai_routing || null,
      task: 'rag_chat',
      bypassCache: Boolean(bypassCache),
      cacheEnabled: settings.ai_cache_enabled !== false,
    });

    const { traceId } = await recordTrace({
      source: 'rag_chat',
      domain: res.domain,
      router_tier: res.routerTier,
      router_reason: res.routerReason,
      provider: res.provider,
      model: res.model,
      fallback_reason: res.fallbackReason,
      cache_hit: Boolean(res.cacheHit),
      user_input: q,
      system_prompt: res.systemPrompt,
      prompt_hash: res.promptHash,
      retrieved_context: res.retrievedContext,
      raw_output: res.rawOutput,
      usage: res.usage,
      estimated_cost_eur: res.cacheHit ? 0 : res.estimatedCostEur,
      latency_ms: res.latencyMs,
      breakdown_ms: res.breakdownMs,
      status: 'ok',
    });

    const { systemPrompt: _sp, rawOutput: _ro, retrievedContext: _rc, ...publicResult } = res;
    return { ...publicResult, traceId, via: 'local' };
  } catch (err) {
    const meta = err?.traceMeta || {};
    await recordTrace({
      source: 'rag_chat',
      domain: meta.domain || domain || null,
      router_tier: meta.routerTier || null,
      router_reason: meta.routerReason || null,
      provider: meta.provider || null,
      model: meta.model || null,
      fallback_reason: meta.fallbackReason || null,
      cache_hit: false,
      user_input: q,
      system_prompt: meta.systemPrompt || null,
      prompt_hash: meta.promptHash || null,
      retrieved_context: meta.retrievedContext || {},
      raw_output: meta.rawOutput ?? null,
      usage: meta.usage ?? null,
      latency_ms: meta.latencyMs ?? (Date.now() - startedAt),
      breakdown_ms: meta.breakdownMs || {},
      status: 'error',
      error_code: err?.code || 'error',
      error_message: err?.message || String(err),
    });
    throw err;
  }
}

/**
 * Svuota la cache delle risposte sia in locale sia sul database cloud (`ai_response_cache`).
 */
export async function clearPersonalRagCache() {
  return clearResponseCache({
    client: getSupabase(),
    userId: cloud?.userId || null,
  });
}

/**
 * Invia feedback 👍 (`1`) o 👎 (`-1`) su una risposta IA identificata da `traceId`.
 */
export async function sendAiResponseFeedback(traceId, feedback) {
  return submitTraceFeedback(traceId, feedback, {
    client: getSupabase(),
    userId: cloud?.userId || null,
  });
}

/**
 * "Salva regola in memoria": una decisione presa in chat diventa un fatto stabile, usato in tutte le risposte future.
 * Se esisteva già un valore per la stessa chiave, quello vecchio passa nello storico.
 */
export function saveRuleFromChat({ subject = 'Io', fact_key, fact_value, category = 'rule' }) {
  const res = upsertFact({ subject: String(subject || 'Io').trim() || 'Io', fact_key, fact_value, category });
  if (!res) throw new Error('Per salvare la regola servono una chiave e un valore.');
  return res;
}
