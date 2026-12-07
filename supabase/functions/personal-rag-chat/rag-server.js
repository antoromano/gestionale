// COPIA GENERATA da src/services/rag-server.js con scripts/sync-edge-shared.mjs: NON modificare qui.
// src/services/rag-server.js
// "Chiedi a te stesso" lato server: legge profilo, configurazione routing e cache, fatti (anche via ricerca ibrida),
// pezzi + chunk adiacenti, Knowledge Graph e dati vivi dal database, chiama l'IA (o serve da `ai_response_cache`)
// e registra il trace su `public.ai_traces` in modo non bloccante.

import { askRag, todayIn, isCollectionDomainPermitted } from './rag-core.js';
import { generateStructured, openaiEmbed } from './ai-providers.js';
import { embed as geminiEmbed } from './gemini-core.js';
import { normalizeRoutingConfig } from './ai-router.js';
import { recordTrace } from './ai-trace.js';
import {
  getServerKbVersion,
  lookupServerResponseCache,
  writeServerResponseCache,
  DEFAULT_CACHE_TTL_DAYS,
} from './ai-cache.js';

const flat = (row) => ({ ...(row?.extra && typeof row.extra === 'object' ? row.extra : {}), ...row });

function rows(res, what) {
  if (res.error) throw new Error(`${what}: ${res.error.message}`);
  return (res.data || []).map(flat);
}

/** Legge `ai_routing` e `ai_cache_enabled` / `ai_cache_ttl_days` salvati dall'utente in `settings`. */
export async function loadUserAiSettings(client, userId = null) {
  if (!client) {
    return { routingConfig: normalizeRoutingConfig(null), cacheEnabled: true, cacheTtlDays: DEFAULT_CACHE_TTL_DAYS };
  }
  try {
    let q = client.from('settings').select('*');
    if (userId) q = q.eq('user_id', userId);
    const res = await q.order('updated_at', { ascending: false }).limit(1);
    if (res?.error || !res?.data?.[0]) {
      return { routingConfig: normalizeRoutingConfig(null), cacheEnabled: true, cacheTtlDays: DEFAULT_CACHE_TTL_DAYS };
    }
    const row = flat(res.data[0]);
    return {
      routingConfig: normalizeRoutingConfig(row.ai_routing || null),
      cacheEnabled: row.ai_cache_enabled !== false,
      cacheTtlDays: Number(row.ai_cache_ttl_days) > 0 ? Number(row.ai_cache_ttl_days) : DEFAULT_CACHE_TTL_DAYS,
    };
  } catch {
    return { routingConfig: normalizeRoutingConfig(null), cacheEnabled: true, cacheTtlDays: DEFAULT_CACHE_TTL_DAYS };
  }
}

export async function loadUserRoutingConfig(client, userId = null) {
  return (await loadUserAiSettings(client, userId)).routingConfig;
}

/** IA: vettori (OpenAI; Gemini solo se la chiave OpenAI non c'è) e risposta (fornitori in fila con tier e preferenze). */
export function createAiDeps({ env = {}, fetchFn = fetch }) {
  const openaiKey = env.OPENAI_API_KEY || '';
  const geminiKey = env.GEMINI_API_KEY || '';
  const anthropicKey = env.ANTHROPIC_API_KEY || '';
  return {
    async embed(text) {
      if (openaiKey) {
        const { vectors } = await openaiEmbed({ apiKey: openaiKey, env, fetchFn, texts: [text] });
        return { values: vectors[0], source: 'openai' };
      }
      if (geminiKey) {
        const { values } = await geminiEmbed({ apiKey: geminiKey, env, fetchFn, text });
        return { values, source: 'gemini' };
      }
      return null;
    },
    generate({
      system,
      parts,
      json = true,
      temperature = 0.3,
      maxTokens = 3000,
      budgetMs = 45000,
      tier = 'balanced',
      providerOrder = null,
      modelOverrides = null,
    }) {
      return generateStructured({
        openaiKey,
        geminiKey,
        anthropicKey,
        env,
        fetchFn,
        system,
        parts,
        json,
        temperature,
        maxTokens,
        budgetMs,
        tier,
        providerOrder,
        modelOverrides,
      });
    },
  };
}

/**
 * Dati: tutto letto dal database. `userId` va passato quando il client salta le regole RLS (chiave di servizio);
 * con il client dell'utente collegato può restare null (le regole RLS filtrano già).
 */
export function createDataDeps({ client, userId = null, today = todayIn(), cacheTtlDays = DEFAULT_CACHE_TTL_DAYS }) {
  const own = (q) => (userId ? q.eq('user_id', userId) : q);
  return {
    async getProfile() {
      const res = await own(client.from('brain_assistant_profiles').select('*')).order('updated_at', { ascending: false }).limit(1);
      return rows(res, 'Lettura del profilo')[0] || null;
    },

    async getKbVersion() {
      return getServerKbVersion(client, userId);
    },

    async lookupCache(args) {
      return lookupServerResponseCache(client, { ...args, userId });
    },

    async writeCache(record) {
      return writeServerResponseCache(client, record, { userId, ttlDays: cacheTtlDays });
    },

    async searchChunks({ embedding, source, text, domain = null, limit }) {
      const res = await client.rpc('match_brain_memories_hybrid', {
        query_embedding: embedding ? JSON.stringify(embedding) : null,
        query_text: text,
        match_threshold: 0.35,
        match_count: limit,
        filter_domain: domain || null,
        filter_source: source || 'openai',
        filter_user: userId,
      });
      if (res.error) throw new Error(`Ricerca: ${res.error.message}`);
      return res.data || [];
    },

    async getNeighborChunks(requests = []) {
      const results = [];
      for (const req of requests) {
        if (!req?.document_id || !Array.isArray(req.indices) || req.indices.length === 0) continue;
        const res = await own(
          client
            .from('brain_memories')
            .select('id, document_id, chunk_index, title, content, is_deleted')
            .eq('document_id', req.document_id)
            .in('chunk_index', req.indices),
        );
        if (!res?.error && Array.isArray(res?.data)) {
          results.push(...res.data.filter(r => !r.is_deleted));
        }
      }
      return results;
    },

    async getFacts() {
      const res = await own(client.from('brain_facts').select('*')).eq('is_active', true).limit(400);
      return rows(res, 'Lettura dei fatti');
    },

    async searchFacts({ embedding, source, text, limit = 20 }) {
      try {
        const res = await client.rpc('match_brain_facts_hybrid', {
          query_embedding: embedding ? JSON.stringify(embedding) : null,
          query_text: text,
          match_threshold: 0.35,
          match_count: limit,
          filter_source: source || 'openai',
          filter_user: userId,
        });
        if (res?.error) return []; // retrocompatibile se la migrazione 013 non è ancora applicata
        return (res.data || []).map(flat);
      } catch {
        return [];
      }
    },

    async getGraph() {
      const [nodesRes, edgesRes] = await Promise.all([
        own(client.from('brain_nodes').select('id, label, node_type, properties')).limit(500),
        own(client.from('brain_edges').select('id, source_node_id, target_node_id, relation_type, weight, evidence')).limit(1000),
      ]);
      return {
        nodes: rows(nodesRes, 'Lettura nodi Knowledge Graph'),
        edges: rows(edgesRes, 'Lettura archi Knowledge Graph'),
      };
    },

    async searchCollections({ embedding = null, source = 'openai', text = '', domain = null, permissions = {}, limit = 6 } = {}) {
      try {
        const colRes = await own(
          client.from('brain_collections')
            .select('id, name, icon, domain, schema_fields, lookup_enabled, is_deleted'),
        ).eq('is_deleted', false).eq('lookup_enabled', true).limit(40);
        if (colRes?.error || !Array.isArray(colRes?.data) || colRes.data.length === 0) return [];

        const permittedCols = colRes.data.filter(c => isCollectionDomainPermitted(c.domain, permissions));
        if (permittedCols.length === 0) return [];

        const colMap = new Map(permittedCols.map(c => [c.id, c]));
        // Priorità alle raccolte del dominio rilevato (e cucina/body quando affini), fino a 6 raccolte
        const ordered = [...permittedCols].sort((a, b) => {
          const aMatch = a.domain === domain ? 2 : ((domain === 'cucina' && a.domain === 'body') || (domain === 'body' && a.domain === 'cucina') ? 1 : 0);
          const bMatch = b.domain === domain ? 2 : ((domain === 'cucina' && b.domain === 'body') || (domain === 'body' && b.domain === 'cucina') ? 1 : 0);
          return bMatch - aMatch;
        }).slice(0, 6);

        const allHits = [];
        for (const col of ordered) {
          const rpcRes = await client.rpc('search_collection_items_hybrid', {
            filter_collection_id: col.id,
            query_text: text,
            query_embedding: embedding ? JSON.stringify(embedding) : null,
            filter_source: source || 'openai',
            match_count: Math.min(limit, 5),
            filter_user: userId,
          });
          if (rpcRes?.error || !Array.isArray(rpcRes?.data)) continue;
          for (const hit of rpcRes.data) {
            const cMeta = colMap.get(hit.collection_id) || col;
            allHits.push({
              ...hit,
              collection_name: cMeta.name,
              collection_icon: cMeta.icon || '🗂️',
              collection_domain: cMeta.domain || 'personal',
              schema_fields: cMeta.schema_fields || [],
            });
          }
        }
        return allHits
          .sort((a, b) => (Number(b.score) || 0) - (Number(a.score) || 0) || (Number(b.usage_count) || 0) - (Number(a.usage_count) || 0))
          .slice(0, limit);
      } catch {
        return []; // retrocompatibile se la migrazione 014 non è ancora applicata
      }
    },

    /** Si leggono SOLO le tabelle il cui interruttore è acceso: i dati spenti non lasciano mai il database. */
    async getLiveData(permissions = {}) {
      const raw = {};
      const weekAgo = new Date(Date.parse(`${today}T00:00:00Z`) - 7 * 86400000).toISOString().slice(0, 10);
      if (permissions.body === true) {
        raw.dailyLogs = rows(await own(client.from('body_daily_logs').select('*')).gte('date', weekAgo), 'Diario corpo');
        raw.workouts = rows(await own(client.from('body_workout_entries').select('*')).gte('date', weekAgo), 'Allenamenti');
        raw.columns = rows(await own(client.from('body_exercise_columns').select('*')), 'Esercizi');
      }
      if (permissions.todos_calendar === true) {
        raw.todos = rows(await own(client.from('todos').select('*')).eq('is_completed', false).limit(100), 'Cose da fare');
        raw.appointments = rows(await own(client.from('appointments').select('*')).gte('start_time', today).limit(100), 'Agenda');
      }
      if (permissions.clients === true) {
        raw.clients = rows(await own(client.from('clients').select('*')).limit(100), 'Clienti');
        raw.quotes = rows(await own(client.from('quotes').select('*')).limit(100), 'Preventivi');
      }
      if (permissions.finances === true) {
        const monthStart = `${today.slice(0, 7)}-01`;
        const prevMonth = new Date(Date.parse(`${monthStart}T00:00:00Z`) - 31 * 86400000).toISOString().slice(0, 10);
        raw.transactions = rows(await own(client.from('finance_transactions').select('*')).gte('date', prevMonth).limit(500), 'Movimenti');
        raw.tradingItems = rows(await own(client.from('trading_items').select('*')).limit(300), 'Compravendita');
      }
      return raw;
    },
  };
}

/**
 * Una domanda, una risposta con le fonti + supporto cache L1/L2 + registrazione non bloccante in `public.ai_traces`.
 */
export async function askPersonalRagServer({
  client,
  userId = null,
  env = {},
  fetchFn = fetch,
  question,
  history = [],
  domain = null,
  tierOverride = null,
  routingConfig = null,
  bypassCache = false,
  cacheEnabled = undefined,
  traceSource = 'rag_chat',
  today = todayIn(env.TIMEZONE || 'Europe/Rome'),
}) {
  const startedAt = Date.now();
  const userAi = await loadUserAiSettings(client, userId);
  const effectiveRouting = routingConfig || userAi.routingConfig;
  const effectiveCacheEnabled = cacheEnabled !== undefined ? Boolean(cacheEnabled) : userAi.cacheEnabled;
  const deps = {
    ...createDataDeps({ client, userId, today, cacheTtlDays: userAi.cacheTtlDays }),
    ...createAiDeps({ env, fetchFn }),
  };

  try {
    const res = await askRag({
      question,
      history,
      domain,
      deps,
      today,
      tierOverride,
      routingConfig: effectiveRouting,
      task: 'rag_chat',
      bypassCache: Boolean(bypassCache),
      cacheEnabled: effectiveCacheEnabled,
    });

    const { traceId } = await recordTrace({
      source: traceSource,
      domain: res.domain,
      router_tier: res.routerTier,
      router_reason: res.routerReason,
      provider: res.provider,
      model: res.model,
      fallback_reason: res.fallbackReason,
      cache_hit: Boolean(res.cacheHit),
      user_input: question,
      system_prompt: res.systemPrompt,
      prompt_hash: res.promptHash,
      retrieved_context: res.retrievedContext,
      raw_output: res.rawOutput,
      usage: res.usage,
      estimated_cost_eur: res.cacheHit ? 0 : res.estimatedCostEur,
      latency_ms: res.latencyMs,
      breakdown_ms: res.breakdownMs,
      status: 'ok',
    }, { client, userId });

    const { systemPrompt: _sp, rawOutput: _ro, retrievedContext: _rc, ...publicResult } = res;
    return {
      ...publicResult,
      traceId,
    };
  } catch (err) {
    const meta = err?.traceMeta || {};
    await recordTrace({
      source: traceSource,
      domain: meta.domain || domain || null,
      router_tier: meta.routerTier || null,
      router_reason: meta.routerReason || null,
      provider: meta.provider || null,
      model: meta.model || null,
      fallback_reason: meta.fallbackReason || null,
      cache_hit: false,
      user_input: question,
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
    }, { client, userId });
    throw err;
  }
}
