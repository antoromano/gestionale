// COPIA GENERATA da src/services/ai-cache.js con scripts/sync-edge-shared.mjs: NON modificare qui.
// src/services/ai-cache.js
// Motore Cache Risposte IA L1 (esatta) + L2 (semantica >= 0.94) & Invalidazione automatica (FASE 3).
// Modulo PURO: nessun riferimento a `store`, `window` o `Deno`. Condiviso con le Edge Functions tramite
// `scripts/sync-edge-shared.mjs`.

import { hashPrompt } from './ai-trace.js';

export const DEFAULT_CACHE_TTL_DAYS = 7;
export const DEFAULT_SEMANTIC_CACHE_THRESHOLD = 0.94;
export const MAX_LOCAL_CACHE_ENTRIES = 200;

const localCacheStore = [];

/** Normalizza una domanda per il calcolo deterministico della chiave di cache (minuscolo, punteggiatura/spazi ripuliti). */
export function normalizeQuestionForCache(question = '') {
  return String(question || '')
    .toLowerCase()
    .replace(/[\u2018\u2019`´]/g, "'")
    .replace(/[\u201c\u201d«»"]/g, ' ')
    .replace(/[?!.,;:()[\]{}]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function cosineVec(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const den = Math.sqrt(na) * Math.sqrt(nb);
  return den === 0 ? 0 : dot / den;
}

/** Maschera compatta degli interruttori privacy attivi (`b1_t1_c0_f0`). */
export function computePermissionsMask(permissions = {}) {
  const p = permissions || {};
  return [
    `b${p.body === true ? 1 : 0}`,
    `t${p.todos_calendar === true ? 1 : 0}`,
    `c${p.clients === true ? 1 : 0}`,
    `f${p.finances === true ? 1 : 0}`,
  ].join('_');
}

/** Hash deterministico del profilo di istruzioni (`identity_context`, `global_instructions`, `domain_rules`, `live_data_permissions`). */
export function computeProfileHash(profile = {}) {
  const p = profile || {};
  const rules = p.domain_rules && typeof p.domain_rules === 'object'
    ? Object.keys(p.domain_rules).sort().map(k => `${k}:${String(p.domain_rules[k] || '').trim()}`).join('|')
    : '';
  const canonical = [
    `id:${String(p.identity_context || '').trim()}`,
    `gl:${String(p.global_instructions || '').trim()}`,
    `dr:${rules}`,
    `pm:${computePermissionsMask(p.live_data_permissions)}`,
  ].join('\n');
  return `pf_${hashPrompt(canonical) || 'default'}`;
}

/**
 * Calcola localmente `kb_version` (usata in modalità offline/browser e nei test) a partire da conteggi e
 * timestamp di modifica di documenti, memorie, fatti attivi e profilo.
 */
export function computeLocalKbVersion({ documents = [], memories = [], facts = [], profile = null } = {}) {
  const aliveDocs = (Array.isArray(documents) ? documents : []).filter(d => d && !d.is_deleted);
  const aliveMems = (Array.isArray(memories) ? memories : []).filter(m => m && !m.is_deleted);
  const aliveFacts = (Array.isArray(facts) ? facts : []).filter(f => f && !f.is_deleted && f.is_active !== false);

  const maxStamp = (rows, extraKeys = []) => {
    let best = '';
    let sumLen = 0;
    for (const r of rows) {
      const ts = String(r.updated_at || r.created_at || r.valid_from || '');
      if (ts > best) best = ts;
      for (const k of extraKeys) sumLen += String(r[k] || '').length;
    }
    return `${rows.length}:${best}:${sumLen}`;
  };

  const raw = [
    `d=${maxStamp(aliveDocs, ['title', 'chunk_count'])}`,
    `m=${maxStamp(aliveMems, ['title', 'content'])}`,
    `f=${maxStamp(aliveFacts, ['fact_key', 'fact_value'])}`,
    `p=${profile ? computeProfileHash(profile) : 'none'}`,
  ].join('|');

  return `kb_${hashPrompt(raw) || 'empty'}`;
}

/** Calcola la `cache_key` deterministica L1. */
export function buildCacheKey({
  question = '',
  domain = 'personal',
  profileHash = '',
  kbVersion = '',
  routerTier = 'auto',
  permissions = {},
} = {}) {
  const normQ = normalizeQuestionForCache(question);
  const payload = [
    normQ,
    `dom:${String(domain || 'personal')}`,
    `pf:${String(profileHash || '')}`,
    `kb:${String(kbVersion || '')}`,
    `tier:${String(routerTier || 'auto')}`,
    `perm:${computePermissionsMask(permissions)}`,
  ].join('||');
  return `ck_${hashPrompt(payload) || 'empty'}`;
}

// Parole chiave temporali assolute (dipendono dalla data odierna / orologio)
const TEMPORAL_WORDS_RE = /\b(oggi|ieri|domani|stasera|stamattina|stanotte|adesso|ora\b|quest[ao]\s+settimana|questo\s+mese|prossim[oi]\s+giorn[oi]|ultim[oi]\s+\d+\s+giorn[oi]|di\s+recente|finora|in\s+questo\s+momento)\b/i;

// Parole chiave che interrogano le sezioni di dati vivi del gestionale quando il relativo permesso è attivo
const LIVE_BODY_RE = /\b(quante?\s+(?:kcal|calori|protein|carbo|grass)|calorie\s+di|peso\s+(?:attuale|di\s+oggi)|ore\s+di\s+sonno|ho\s+dormito|diario\s+corpo|pront[oi]\s+da\s+allenar|recupero\s+muscolar|allenament[oi]\s+recent)\b/i;
const LIVE_TODOS_RE = /\b(in\s+agenda|appuntament[oi]|impegn[oi]|to-?do|cose\s+da\s+fare|attivit[aà]\s+apert[ae]|scadenz[ae]\s+prossim|calendario)\b/i;
const LIVE_CLIENTS_RE = /\b(preventiv[oi]\s+(?:in\s+corso|in\s+lavorazione|apert[oi]|attiv[oi])|preventiv[oi]\s+ho\s+in\s+lavorazione|lavori\s+in\s+corso|stato\s+dei\s+lavori)\b/i;
const LIVE_FINANCE_RE = /\b(saldo\s+(?:attuale|del\s+mese|mese)|entrate\s+del\s+mese|uscite\s+del\s+mese|cash\s*flow\s+(?:attuale|del\s+mese)|ultimi\s+movimenti|articoli\s+in\s+magazzino)\b/i;

// Riferimenti anaforici / pronominali tipici di follow-up multi-turno
const ANAPHORIC_FOLLOWUP_RE = /^(e\s+|ed\s+|ma\s+|allora\s+|quindi\s+|invece\s+|anche\s+|oppure\s+|per\s+quanto\s+riguarda\s+quell|su\s+quest[oa]|ne\s+|ci\s+|lo\s+|la\s+|li\s+|le\s+)/i;
const ANAPHORIC_PRONOUN_RE = /\b(questo|questa|quello|quella|quelli|quelle|stess[oa]\s+cosa|precedente|sopra|appena\s+detto|di\s+cui\s+sopra)\b/i;

/**
 * Decide se una richiesta può leggere e/o scrivere nella cache risposte.
 * Sicurezza sui dati vivi: vieta lettura e scrittura se la domanda è multi-turno dipendente dal contesto
 * o interroga dati temporali/vivi dell'utente con i rispettivi permessi attivi.
 * Con `bypassCache: true` ("Rigenera") salta la lettura ma consente di aggiornare la cache se la domanda è statica.
 */
export function evaluateCacheEligibility({
  question = '',
  history = [],
  permissions = {},
  bypassCache = false,
  cacheEnabled = true,
} = {}) {
  if (cacheEnabled === false) {
    return { readAllowed: false, writeAllowed: false, reason: 'cache_disabled' };
  }
  const q = String(question || '').trim();
  if (!q) {
    return { readAllowed: false, writeAllowed: false, reason: 'empty_question' };
  }

  const turns = Array.isArray(history) ? history.filter(h => h && h.content) : [];
  if (turns.length > 0 && (q.length < 40 || ANAPHORIC_FOLLOWUP_RE.test(q) || ANAPHORIC_PRONOUN_RE.test(q))) {
    return { readAllowed: false, writeAllowed: false, reason: 'multi_turn_context' };
  }

  const perms = permissions || {};
  const anyLiveEnabled = Boolean(perms.body || perms.todos_calendar || perms.clients || perms.finances);

  if (TEMPORAL_WORDS_RE.test(q) && anyLiveEnabled) {
    return { readAllowed: false, writeAllowed: false, reason: 'live_temporal_query' };
  }
  if (perms.body === true && LIVE_BODY_RE.test(q)) {
    return { readAllowed: false, writeAllowed: false, reason: 'live_body_query' };
  }
  if (perms.todos_calendar === true && LIVE_TODOS_RE.test(q)) {
    return { readAllowed: false, writeAllowed: false, reason: 'live_todos_calendar_query' };
  }
  if (perms.clients === true && LIVE_CLIENTS_RE.test(q)) {
    return { readAllowed: false, writeAllowed: false, reason: 'live_clients_query' };
  }
  if (perms.finances === true && LIVE_FINANCE_RE.test(q)) {
    return { readAllowed: false, writeAllowed: false, reason: 'live_finances_query' };
  }

  if (bypassCache === true) {
    return { readAllowed: false, writeAllowed: true, reason: 'manual_bypass' };
  }

  return { readAllowed: true, writeAllowed: true, reason: 'eligible' };
}

// ---------------------------------------------------------------------------
// Store Cache Locale (in-memory per modalità offline e test unitari)
// ---------------------------------------------------------------------------

export function clearLocalResponseCache() {
  localCacheStore.length = 0;
}

export function getLocalResponseCacheEntries() {
  return localCacheStore.map(e => ({ ...e }));
}

export function lookupLocalResponseCache({
  stage = 'both', // 'exact' | 'semantic' | 'both'
  cacheKey = '',
  embedding = null,
  embeddingSource = null,
  domain = '',
  profileHash = '',
  kbVersion = '',
  similarityThreshold = DEFAULT_SEMANTIC_CACHE_THRESHOLD,
  nowMs = Date.now(),
} = {}) {
  const valid = localCacheStore.filter(e => Date.parse(e.expires_at) > nowMs);

  if (stage === 'exact' || stage === 'both') {
    const exact = valid.find(e => e.cache_key === cacheKey);
    if (exact) {
      exact.hit_count = (exact.hit_count || 0) + 1;
      exact.last_hit_at = new Date(nowMs).toISOString();
      return { kind: 'exact', similarity: 1, entry: { ...exact } };
    }
    if (stage === 'exact') return null;
  }

  if ((stage === 'semantic' || stage === 'both') && Array.isArray(embedding) && embedding.length > 0) {
    let best = null;
    let bestSim = 0;
    for (const e of valid) {
      if (!Array.isArray(e.question_embedding)) continue;
      if (e.embedding_source !== embeddingSource) continue;
      if (e.domain !== domain) continue;
      if (e.profile_hash !== profileHash) continue;
      if (e.kb_version !== kbVersion) continue;
      const sim = cosineVec(embedding, e.question_embedding);
      if (sim >= similarityThreshold && sim > bestSim) {
        best = e;
        bestSim = sim;
      }
    }
    if (best) {
      best.hit_count = (best.hit_count || 0) + 1;
      best.last_hit_at = new Date(nowMs).toISOString();
      return { kind: 'semantic', similarity: bestSim, entry: { ...best } };
    }
  }

  return null;
}

export function writeLocalResponseCache(record = {}, { ttlDays = DEFAULT_CACHE_TTL_DAYS, nowMs = Date.now() } = {}) {
  if (!record?.cache_key || !record?.answer) return null;
  const expiresAt = record.expires_at || new Date(nowMs + Math.max(1, Number(ttlDays) || DEFAULT_CACHE_TTL_DAYS) * 86400000).toISOString();
  const entry = {
    id: record.id || `lcache_${nowMs}_${Math.random().toString(36).slice(2, 8)}`,
    cache_key: record.cache_key,
    normalized_question: record.normalized_question || normalizeQuestionForCache(record.question || ''),
    question_embedding: Array.isArray(record.question_embedding) ? record.question_embedding : null,
    embedding_source: record.embedding_source || null,
    domain: record.domain || 'personal',
    profile_hash: record.profile_hash || '',
    kb_version: record.kb_version || '',
    router_tier: record.router_tier || null,
    answer: String(record.answer),
    sources: Array.isArray(record.sources) ? record.sources : [],
    suggested_rule: record.suggested_rule || null,
    hit_count: Number(record.hit_count) || 0,
    expires_at: expiresAt,
    last_hit_at: record.last_hit_at || null,
    created_at: record.created_at || new Date(nowMs).toISOString(),
  };

  const idx = localCacheStore.findIndex(e => e.cache_key === entry.cache_key);
  if (idx >= 0) localCacheStore[idx] = entry;
  else {
    localCacheStore.unshift(entry);
    if (localCacheStore.length > MAX_LOCAL_CACHE_ENTRIES) localCacheStore.length = MAX_LOCAL_CACHE_ENTRIES;
  }
  return entry;
}

// ---------------------------------------------------------------------------
// Adapter Supabase (`public.ai_response_cache`) — non bloccante su errori DB
// ---------------------------------------------------------------------------

export async function getServerKbVersion(client, userId = null) {
  if (!client) return 'kb_local';
  try {
    const res = await client.rpc('get_brain_kb_version', { filter_user: userId || null });
    if (!res?.error && typeof res?.data === 'string' && res.data) {
      return res.data;
    }
  } catch {
    /* fallback sotto */
  }
  return 'kb_fallback';
}

export async function lookupServerResponseCache(client, {
  userId = null,
  stage = 'both',
  cacheKey = '',
  embedding = null,
  embeddingSource = null,
  domain = '',
  profileHash = '',
  kbVersion = '',
  similarityThreshold = DEFAULT_SEMANTIC_CACHE_THRESHOLD,
  warnFn = console.warn,
} = {}) {
  if (!client) return null;
  const nowIso = new Date().toISOString();

  try {
    if (stage === 'exact' || stage === 'both') {
      let q = client
        .from('ai_response_cache')
        .select('*')
        .eq('cache_key', cacheKey)
        .gt('expires_at', nowIso)
        .limit(1);
      if (userId) q = q.eq('user_id', userId);
      const { data, error } = await q;
      if (!error && Array.isArray(data) && data[0]) {
        const hit = data[0];
        const nextHits = (Number(hit.hit_count) || 0) + 1;
        await client
          .from('ai_response_cache')
          .update({ hit_count: nextHits, last_hit_at: nowIso })
          .eq('id', hit.id);
        return {
          kind: 'exact',
          similarity: 1,
          entry: { ...hit, hit_count: nextHits, last_hit_at: nowIso },
        };
      }
      if (stage === 'exact') return null;
    }

    if ((stage === 'semantic' || stage === 'both') && Array.isArray(embedding) && embedding.length > 0 && embeddingSource) {
      const { data, error } = await client.rpc('match_ai_response_cache', {
        query_embedding: JSON.stringify(embedding),
        filter_source: embeddingSource,
        filter_domain: domain,
        filter_profile_hash: profileHash,
        filter_kb_version: kbVersion,
        similarity_threshold: similarityThreshold,
        filter_user: userId || null,
      });
      if (!error && Array.isArray(data) && data[0]) {
        const hit = data[0];
        const nextHits = (Number(hit.hit_count) || 0) + 1;
        await client
          .from('ai_response_cache')
          .update({ hit_count: nextHits, last_hit_at: nowIso })
          .eq('id', hit.id);
        return {
          kind: 'semantic',
          similarity: Number(hit.similarity) || similarityThreshold,
          entry: { ...hit, hit_count: nextHits, last_hit_at: nowIso },
        };
      }
    }
  } catch (err) {
    warnFn?.('[ai-cache] Errore non bloccante lettura ai_response_cache:', err?.message || err);
  }
  return null;
}

export async function writeServerResponseCache(client, record = {}, {
  userId = null,
  ttlDays = DEFAULT_CACHE_TTL_DAYS,
  warnFn = console.warn,
} = {}) {
  if (!client || !record?.cache_key || !record?.answer) return false;
  const expiresAt = record.expires_at || new Date(Date.now() + Math.max(1, Number(ttlDays) || DEFAULT_CACHE_TTL_DAYS) * 86400000).toISOString();
  const row = {
    ...(userId ? { user_id: userId } : {}),
    cache_key: record.cache_key,
    normalized_question: record.normalized_question || normalizeQuestionForCache(record.question || ''),
    question_embedding: Array.isArray(record.question_embedding) ? JSON.stringify(record.question_embedding) : null,
    embedding_source: record.embedding_source || null,
    domain: record.domain || 'personal',
    profile_hash: record.profile_hash || '',
    kb_version: record.kb_version || '',
    router_tier: record.router_tier || null,
    answer: String(record.answer),
    sources: Array.isArray(record.sources) ? record.sources : [],
    suggested_rule: record.suggested_rule || null,
    hit_count: 0,
    expires_at: expiresAt,
    last_hit_at: null,
  };

  try {
    const res = await client.from('ai_response_cache').upsert(row, { onConflict: 'user_id,cache_key' });
    if (res?.error) {
      warnFn?.('[ai-cache] Impossibile salvare ai_response_cache:', res.error.message || res.error);
      return false;
    }
    return true;
  } catch (err) {
    warnFn?.('[ai-cache] Errore salvataggio ai_response_cache:', err?.message || err);
    return false;
  }
}

export async function clearResponseCache({ client = null, userId = null } = {}) {
  clearLocalResponseCache();
  if (!client) return { clearedLocal: true, clearedCloud: false };
  let q = client.from('ai_response_cache').delete();
  if (userId) q = q.eq('user_id', userId);
  else q = q.neq('cache_key', ''); // RLS limita già le righe all'utente autenticato
  const { error } = await q;
  if (error) throw new Error(`Impossibile svuotare la cache risposte: ${error.message}`);
  return { clearedLocal: true, clearedCloud: true };
}
