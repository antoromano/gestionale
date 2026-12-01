// COPIA GENERATA da src/services/rag-server.js con scripts/sync-edge-shared.mjs: NON modificare qui.
// src/services/rag-server.js
// "Chiedi a te stesso" lato server: legge profilo, configurazione routing, fatti, pezzi, Knowledge Graph e dati vivi
// direttamente dal database, chiama l'IA e registra il trace su `public.ai_traces` in modo non bloccante.
// Usato dall'Edge Function dell'app (`personal-rag-chat`, con i permessi RLS dell'utente collegato) e dal bot Telegram
// (comando `/ask`, con la chiave di servizio filtrando esplicitamente per `userId`).

import { askRag, todayIn } from './rag-core.js';
import { generateStructured, openaiEmbed } from './ai-providers.js';
import { embed as geminiEmbed } from './gemini-core.js';
import { normalizeRoutingConfig } from './ai-router.js';
import { recordTrace } from './ai-trace.js';

const flat = (row) => ({ ...(row?.extra && typeof row.extra === 'object' ? row.extra : {}), ...row });

function rows(res, what) {
  if (res.error) throw new Error(`${what}: ${res.error.message}`);
  return (res.data || []).map(flat);
}

/** Legge `ai_routing` salvato dall'utente nella tabella `settings` (senza mai fidarsi di chiavi segrete dal client). */
export async function loadUserRoutingConfig(client, userId = null) {
  if (!client) return normalizeRoutingConfig(null);
  try {
    let q = client.from('settings').select('*');
    if (userId) q = q.eq('user_id', userId);
    const res = await q.order('updated_at', { ascending: false }).limit(1);
    if (res?.error || !res?.data?.[0]) return normalizeRoutingConfig(null);
    const row = flat(res.data[0]);
    return normalizeRoutingConfig(row.ai_routing || null);
  } catch {
    return normalizeRoutingConfig(null);
  }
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
      return null; // nessuna chiave: si cerca solo per parole esatte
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
export function createDataDeps({ client, userId = null, today = todayIn() }) {
  const own = (q) => (userId ? q.eq('user_id', userId) : q);
  return {
    async getProfile() {
      const res = await own(client.from('brain_assistant_profiles').select('*')).order('updated_at', { ascending: false }).limit(1);
      return rows(res, 'Lettura del profilo')[0] || null;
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

    async getFacts() {
      const res = await own(client.from('brain_facts').select('*')).eq('is_active', true).limit(400);
      return rows(res, 'Lettura dei fatti');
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
 * Una domanda, una risposta con le fonti + registrazione non bloccante del trace in `public.ai_traces`.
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
  traceSource = 'rag_chat',
  today = todayIn(env.TIMEZONE || 'Europe/Rome'),
}) {
  const startedAt = Date.now();
  const effectiveRouting = routingConfig || await loadUserRoutingConfig(client, userId);
  const deps = { ...createDataDeps({ client, userId, today }), ...createAiDeps({ env, fetchFn }) };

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
    });

    const { traceId } = await recordTrace({
      source: traceSource,
      domain: res.domain,
      router_tier: res.routerTier,
      router_reason: res.routerReason,
      provider: res.provider,
      model: res.model,
      fallback_reason: res.fallbackReason,
      cache_hit: false,
      user_input: question,
      system_prompt: res.systemPrompt,
      prompt_hash: res.promptHash,
      retrieved_context: res.retrievedContext,
      raw_output: res.rawOutput,
      usage: res.usage,
      estimated_cost_eur: res.estimatedCostEur,
      latency_ms: res.latencyMs,
      breakdown_ms: res.breakdownMs,
      status: 'ok',
    }, { client, userId });

    // Non rimandiamo l'intero system_prompt/rawOutput nella risposta HTTP leggera verso la chat, ma teniamo tutti i metadati richiesti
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
