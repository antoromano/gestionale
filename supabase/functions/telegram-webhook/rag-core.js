// COPIA GENERATA da src/services/rag-core.js con scripts/sync-edge-shared.mjs: NON modificare qui.
// src/services/rag-core.js
// Motore di "Chiedi a te stesso" (Personal RAG). Codice PURO: nessun accesso a store, DOM, Deno o rete.
// Lo stesso file gira nel browser, nelle Edge Function (app e Telegram) e nei test: chi lo usa gli passa le
// "dipendenze" (come cercare, come leggere i fatti, come leggere/scrivere la cache, come chiamare l'IA).
//
// FASE 3:
//  • Cache risposte L1 (esatta su `cache_key`) + L2 (semantica >= 0.94) con bypass rigoroso su dati vivi / multi-turno
//  • Ricerca ibrida (vettoriale + lessicale) anche su `brain_facts`
//  • Query multi-turno pulita (`retrievalQuery`), Reranking con boost di dominio / Knowledge Graph / recency
//  • Espansione chunk adiacenti (`chunk_index ± 1`) per non spezzare formule, ricette o clausole

import { routeAiRequest, normalizeTierName } from './ai-router.js';
import { createTraceTimer, hashPrompt, estimateCostEur } from './ai-trace.js';
import {
  normalizeQuestionForCache,
  computeProfileHash,
  buildCacheKey,
  evaluateCacheEligibility,
  DEFAULT_SEMANTIC_CACHE_THRESHOLD,
} from './ai-cache.js';

export const CANONICAL_DOMAINS = {
  work: { label: 'Lavoro & Progetti', icon: '💼', badge: 'badge-blue' },
  client: { label: 'Clienti & Relazioni', icon: '🤝', badge: 'badge-green' },
  tech: { label: 'Codice & Architettura', icon: '💻', badge: 'badge-purple' },
  body: { label: 'Body, Salute & Allenamento', icon: '🏋️', badge: 'badge-yellow' },
  cucina: { label: 'Cucina & Ricette', icon: '🍝', badge: 'badge-green' },
  finance: { label: 'Finanza & Investimenti', icon: '📈', badge: 'badge-yellow' },
  personal: { label: 'Personale & Obiettivi', icon: '🧠', badge: 'badge-gray' },
  idea: { label: 'Idee & Ricerca', icon: '💡', badge: 'badge-blue' },
  auto: { label: 'Auto & Manutenzione', icon: '🚗', badge: 'badge-gray' },
  hobby: { label: 'Hobby & Tempo Libero', icon: '🎯', badge: 'badge-purple' },
};

export const RAG_DOMAINS = CANONICAL_DOMAINS;
export const BRAIN_DOMAINS = CANONICAL_DOMAINS;

export const DEFAULT_LIVE_PERMISSIONS = { body: true, todos_calendar: true, clients: false, finances: false };

export const LIVE_SOURCES = {
  body: { label: 'Corpo: diario e allenamenti', icon: '🏋️' },
  todos_calendar: { label: 'Cose da fare e agenda', icon: '✅' },
  clients: { label: 'Clienti e lavori', icon: '🏢' },
  finances: { label: 'Entrate e uscite', icon: '💶' },
};

export const DEFAULT_GLOBAL_INSTRUCTIONS =
  'Rispondi in italiano, in modo diretto e pratico, senza preamboli né convenevoli. ' +
  'Usa numeri concreti quando si parla di soldi, calorie o tempi. ' +
  'Se nelle fonti non c\'è la risposta, dillo chiaramente invece di inventare.';

export const DEFAULT_DOMAIN_RULES = {
  work: 'Valuta sempre il rapporto tra guadagno e ore di lavoro e il rischio di dipendere da un solo cliente.',
  client: 'Tieni conto di accordi attivi, referenti, stack tecnologico e storico dei lavori svolti per il cliente.',
  tech: 'Vai dritto alla soluzione, con esempi brevi. Niente teoria non richiesta.',
  body: 'Rispetta i miei schemi di allenamento e i tempi di recupero che trovi nelle fonti.',
  cucina: 'Porzioni per 1 persona, ingredienti reperibili nei supermercati italiani, tempi indicati in minuti.',
  finance: 'Ragiona su marginalità netta, cash flow, costi ricorrenti e ROI reale; non inventare cifre assenti dalle fonti.',
  personal: '',
  idea: 'Valuta fattibilità pratica, tempi di realizzazione e coerenza con i progetti già in corso.',
  auto: 'Tieni traccia di scadenze, tagliandi, consumi e interventi di manutenzione documentati.',
  hobby: '',
};

/** La data di oggi (AAAA-MM-GG) nel fuso dell'utente. */
export function todayIn(timeZone = 'Europe/Rome', now = new Date()) {
  try {
    return new Intl.DateTimeFormat('sv-SE', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

/** Profilo completo: i valori mancanti prendono quelli di partenza. Le finanze sono accese SOLO se esplicitamente true. */
export function normalizeProfile(profile = null) {
  const p = profile || {};
  const perms = p.live_data_permissions && typeof p.live_data_permissions === 'object' ? p.live_data_permissions : {};
  const rules = p.domain_rules && typeof p.domain_rules === 'object' ? p.domain_rules : {};
  const domainRules = Object.fromEntries(Object.keys(CANONICAL_DOMAINS).map(d => [
    d, typeof rules[d] === 'string' ? rules[d].trim() : (DEFAULT_DOMAIN_RULES[d] ?? ''),
  ]));
  for (const [k, v] of Object.entries(rules)) {
    if (!(k in domainRules) && typeof v === 'string') domainRules[k] = v.trim();
  }
  const rawIdentity = typeof p.identity_context === 'string'
    ? p.identity_context
    : (typeof p.extra?.identity_context === 'string' ? p.extra.identity_context : '');
  return {
    identity_context: rawIdentity.trim(),
    global_instructions: typeof p.global_instructions === 'string' && p.global_instructions.trim()
      ? p.global_instructions.trim()
      : DEFAULT_GLOBAL_INSTRUCTIONS,
    domain_rules: domainRules,
    live_data_permissions: {
      body: perms.body === undefined ? DEFAULT_LIVE_PERMISSIONS.body : perms.body === true,
      todos_calendar: perms.todos_calendar === undefined ? DEFAULT_LIVE_PERMISSIONS.todos_calendar : perms.todos_calendar === true,
      clients: perms.clients === true,
      finances: perms.finances === true,
    },
  };
}

// ---------------------------------------------------------------------------
// Testo: parole, radici, punteggio ibrido
// ---------------------------------------------------------------------------

const STOPWORDS = new Set([
  'il', 'lo', 'la', 'i', 'gli', 'le', 'un', 'uno', 'una', 'di', 'a', 'da', 'in', 'con', 'su', 'per', 'tra', 'fra',
  'che', 'chi', 'cosa', 'come', 'quando', 'dove', 'perché', 'perche', 'qual', 'quale', 'quali', 'quanto', 'quanti',
  'sono', 'è', 'e', 'ed', 'o', 'ha', 'ho', 'hai', 'hanno', 'suo', 'sua', 'mio', 'mia', 'miei', 'mie', 'del', 'della',
  'dei', 'delle', 'dello', 'degli', 'nel', 'nella', 'nei', 'nelle', 'al', 'allo', 'alla', 'ai', 'agli', 'alle', 'dal',
  'dalla', 'sul', 'sulla', 'ma', 'se', 'non', 'mi', 'ti', 'si', 'ci', 'vi', 'me', 'te', 'questo', 'questa', 'questi',
  'queste', 'quello', 'quella', 'posso', 'puoi', 'può', 'devo', 'voglio', 'vorrei', 'fare', 'fatto', 'avevo', 'avevamo',
  'essere', 'avere', 'più', 'piu', 'anche', 'già', 'gia', 'oggi', 'ieri', 'poi', 'così', 'cosi', 'molto', 'poco',
]);

/** Radice "alla buona" per l'italiano: toglie la vocale finale (ricetta/ricette, cliente/clienti). */
export function stem(word) {
  return word.length > 3 ? word.replace(/[aeiouàèéìòù]+$/u, '') : word;
}

export function tokenize(text = '') {
  return String(text || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s._-]/gu, ' ')
    .split(/[\s._-]+/)
    .filter(t => t.length >= 2 && !STOPWORDS.has(t))
    .map(stem);
}

export function cosine(a, b) {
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

/** Quota di parole della domanda che compaiono (come parole intere) nel testo: 0..1. */
export function lexicalScore(queryText, text) {
  const q = [...new Set(tokenize(queryText))];
  if (q.length === 0) return 0;
  const words = new Set(tokenize(text));
  let hit = 0;
  for (const t of q) if (words.has(t)) hit++;
  return hit / q.length;
}

/**
 * Punteggio unico: 70% significato (vettori della stessa sorgente) + 30% parole esatte.
 * Stessa formula della funzione SQL match_brain_memories_hybrid (migration 010).
 */
export function hybridScore({ queryEmbedding = null, queryText = '', embedding = null, text = '' }) {
  const similarity = queryEmbedding && embedding ? cosine(queryEmbedding, embedding) : 0;
  const lexical = lexicalScore(queryText, text);
  return { similarity, lexical, score: similarity * 0.7 + lexical * 0.3 };
}

/**
 * Ricerca ibrida su un elenco di memorie in memoria (uso locale e test). Sul cloud la fa il database.
 */
export function searchMemoriesLocal(memories, { embedding = null, source = null, text = '', limit = 8, threshold = 0.35, documents = [] } = {}) {
  const docs = new Map(documents.map(d => [d.id, d]));
  const out = [];
  for (const m of memories) {
    if (!m || m.is_deleted) continue;
    const doc = m.document_id ? docs.get(m.document_id) : null;
    if (m.document_id && doc?.is_deleted) continue;
    const sameSource = embedding && Array.isArray(m.embedding) && (m.embedding_source || 'local') === (source || 'local');
    const s = hybridScore({
      queryEmbedding: sameSource ? embedding : null,
      queryText: text,
      embedding: sameSource ? m.embedding : null,
      text: `${m.title || ''} ${m.content || ''}`,
    });
    if (!(s.similarity > threshold || s.lexical > 0)) continue;
    out.push({
      id: m.id,
      document_id: m.document_id || null,
      chunk_index: m.chunk_index || 0,
      title: m.title || '',
      content: m.content || '',
      domain: m.domain,
      source_type: m.source_type,
      source_date: m.source_date || doc?.original_date || null,
      created_at: m.created_at,
      document_title: doc?.title || null,
      document_provider: doc?.source_provider || null,
      similarity: s.similarity,
      lexical_rank: s.lexical,
      score: s.score,
    });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, limit);
}

// ---------------------------------------------------------------------------
// Reranking esplicito (dominio + Knowledge Graph + Recency Boost) & Chunk Adiacenti
// ---------------------------------------------------------------------------

/**
 * Riordina i chunk combinando punteggio base (`similarity` + `lexical_rank`), affinità di dominio,
 * presenza di entità espanse dal Knowledge Graph e un moderato **recency boost** esponenziale.
 */
export function rerankChunks(chunks = [], { domain = null, graphTerms = [], today = todayIn() } = {}) {
  if (!Array.isArray(chunks) || chunks.length === 0) return [];
  const todayMs = Date.parse(`${String(today).slice(0, 10)}T23:59:59Z`) || Date.now();
  const cleanGraphTerms = (Array.isArray(graphTerms) ? graphTerms : [])
    .map(t => String(t || '').trim().toLowerCase())
    .filter(t => t.length >= 3);

  return chunks
    .map(c => {
      const base = typeof c.score === 'number' && Number.isFinite(c.score)
        ? c.score
        : (Number(c.similarity || 0) * 0.7 + Number(c.lexical_rank || 0) * 0.3);

      const domainBoost = domain && c.domain === domain ? 0.06 : 0;

      let graphBoost = 0;
      if (cleanGraphTerms.length > 0) {
        const hay = `${c.title || ''} ${c.document_title || ''} ${c.content || ''}`.toLowerCase();
        let hits = 0;
        for (const term of cleanGraphTerms) {
          if (hay.includes(term)) hits++;
        }
        if (hits > 0) graphBoost = Math.min(0.08, 0.04 + (hits - 1) * 0.02);
      }

      let recencyBoost = 0;
      const rawDate = c.source_date || c.created_at || null;
      const parsedMs = rawDate ? Date.parse(rawDate) : NaN;
      if (Number.isFinite(parsedMs)) {
        const ageDays = Math.max(0, (todayMs - parsedMs) / 86400000);
        // Decadimento morbido su scala annuale: tra due fonti ugualmente pertinenti vince sempre la più recente
        recencyBoost = 0.08 * Math.exp(-ageDays / 365);
      }

      const rerankScore = Number((base + domainBoost + graphBoost + recencyBoost).toFixed(4));
      return {
        ...c,
        base_score: Number(base.toFixed(4)),
        domain_boost: Number(domainBoost.toFixed(4)),
        graph_boost: Number(graphBoost.toFixed(4)),
        recency_boost: Number(recencyBoost.toFixed(4)),
        rerank_score: rerankScore,
        score: rerankScore,
      };
    })
    .sort((a, b) => b.rerank_score - a.rerank_score);
}

/**
 * Espande i top chunk provenienti da un documento (`document_id`) recuperando i chunk contigui (`chunk_index ± 1`)
 * e fondendoli in ordine entro un budget caratteri sicuro, evitando formule o clausole troncate a metà.
 *
 * @param {Array} chunks top chunk già riordinati
 * @param {object} [opts]
 * @param {(requests: Array<{document_id:string, indices:number[]}>) => Promise<Array>} [opts.fetchNeighbors]
 * @param {number} [opts.maxExpansions=3]
 * @param {number} [opts.maxCombinedChars=3400]
 */
export async function expandNeighborChunks(
  chunks = [],
  { fetchNeighbors = null, maxExpansions = 3, maxCombinedChars = 3400 } = {},
) {
  if (!Array.isArray(chunks) || chunks.length === 0 || typeof fetchNeighbors !== 'function') {
    return chunks.map(c => ({ ...c, neighbor_expanded: false, expanded_neighbors: [] }));
  }

  // Mappa i chunk già presenti per evitare doppioni
  const presentKeys = new Set(
    chunks.filter(c => c?.document_id).map(c => `${c.document_id}:${Number(c.chunk_index) || 0}`),
  );

  const targets = [];
  const byDocWanted = new Map();

  for (const c of chunks) {
    if (!c?.document_id || targets.length >= maxExpansions) continue;
    const idx = Number(c.chunk_index) || 0;
    const wanted = [idx - 1, idx + 1].filter(n => n >= 0 && !presentKeys.has(`${c.document_id}:${n}`));
    if (wanted.length === 0) continue;
    targets.push(c.id);
    const set = byDocWanted.get(c.document_id) || new Set();
    for (const w of wanted) set.add(w);
    byDocWanted.set(c.document_id, set);
  }

  if (byDocWanted.size === 0) {
    return chunks.map(c => ({ ...c, neighbor_expanded: false, expanded_neighbors: [] }));
  }

  let fetched = [];
  try {
    const requests = [...byDocWanted.entries()].map(([document_id, set]) => ({
      document_id,
      indices: [...set].sort((a, b) => a - b),
    }));
    fetched = (await fetchNeighbors(requests)) || [];
  } catch {
    return chunks.map(c => ({ ...c, neighbor_expanded: false, expanded_neighbors: [] }));
  }

  const neighborMap = new Map();
  for (const n of fetched) {
    if (!n || n.is_deleted || !n.document_id || !n.content) continue;
    neighborMap.set(`${n.document_id}:${Number(n.chunk_index) || 0}`, n);
  }

  const targetIds = new Set(targets);
  const consumedKeys = new Set();

  return chunks.map(c => {
    if (!c?.document_id || !targetIds.has(c.id)) {
      return { ...c, neighbor_expanded: false, expanded_neighbors: [] };
    }
    const idx = Number(c.chunk_index) || 0;
    const prevKey = `${c.document_id}:${idx - 1}`;
    const nextKey = `${c.document_id}:${idx + 1}`;
    const prev = idx > 0 && !consumedKeys.has(prevKey) ? neighborMap.get(prevKey) : null;
    const next = !consumedKeys.has(nextKey) ? neighborMap.get(nextKey) : null;

    const pieces = [{ index: idx, content: String(c.content || '').trim() }];
    const expandedIndices = [];
    let currentLen = pieces[0].content.length;

    if (prev?.content) {
      const prevText = String(prev.content).trim();
      if (prevText && currentLen + prevText.length + 2 <= maxCombinedChars) {
        pieces.unshift({ index: idx - 1, content: prevText });
        currentLen += prevText.length + 2;
        expandedIndices.push(idx - 1);
        consumedKeys.add(prevKey);
      }
    }
    if (next?.content) {
      const nextText = String(next.content).trim();
      if (nextText && currentLen + nextText.length + 2 <= maxCombinedChars) {
        pieces.push({ index: idx + 1, content: nextText });
        currentLen += nextText.length + 2;
        expandedIndices.push(idx + 1);
        consumedKeys.add(nextKey);
      }
    }

    if (expandedIndices.length === 0) {
      return { ...c, neighbor_expanded: false, expanded_neighbors: [] };
    }

    pieces.sort((a, b) => a.index - b.index);
    return {
      ...c,
      content: pieces.map(p => p.content).join('\n\n'),
      neighbor_expanded: true,
      expanded_neighbors: expandedIndices.sort((a, b) => a - b),
      chunk_range: [pieces[0].index, pieces[pieces.length - 1].index],
    };
  });
}

// ---------------------------------------------------------------------------
// Ambito della domanda (per scegliere il "cappello" di regole)
// ---------------------------------------------------------------------------

const DOMAIN_HINTS = {
  cucina: ['cucin', 'ricett', 'mangi', 'cena', 'pranz', 'colazion', 'ingredient', 'forno', 'padell', 'piatt', 'spesa al', 'supermercat', 'cuocer', 'cott', 'impast', 'focacci', 'salmon', 'pasto', 'pasti', 'zucchin', 'pollo', 'riso'],
  body: ['allen', 'palestr', 'kcal', 'calori', 'protein', 'macro', 'peso corpore', 'sonno', 'recuper', 'ripetizion', 'trazion', 'pull up', 'pull-up', 'dips', 'squat', 'stacch', 'panca', 'massa muscol', 'dimagr', 'corsa', 'scheda', 'workout'],
  work: ['client', 'preventiv', 'fattur', 'trattativ', 'negozi', 'tariff', 'canone', 'carrier', 'lavoro', 'contratt', 'freelanc', 'collabor', 'offerta', 'colloqui', 'stipendi', 'progetto', 'compenso', 'parcell', 'onorari', 'listin', 'svilupp', 'applicativ', 'fornitor', 'scadenz', 'consegn', 'accont', 'saldo'],
  client: ['referent', 'anagrafic', 'ragione sociale', 'partita iva', 'p.iva', 'codice sdi', ' pec ', 'contatto cliente'],
  tech: ['codice', 'sorgent', 'bug', 'deploy', 'server', 'backend', 'frontend', 'database', 'api ', 'javascript', 'typescript', 'python', 'react', 'next.js', 'nextjs', 'supabase', 'postgres', 'architettur', 'script', 'docker', 'framework', 'libreria', 'query', 'funzione', 'github', 'repo'],
  finance: ['tass', 'f24', 'iva ', 'impost', 'investiment', 'cash flow', 'cashflow', 'marginalit', 'compravendit', 'vinted', 'subito', 'ebay', 'roi ', 'utile netto', 'spesa ricorrent', 'spese ricorrent', 'abbonament', 'bonific', 'entrate', 'uscite'],
  idea: ['idea ', 'idee ', 'brainstorm', 'side project', 'side-project', 'prototip', 'validazion', 'mvp '],
  auto: ['auto ', 'macchin', 'vettur', 'veicol', 'tagliand', 'revisione auto', 'pneumatic', 'gomme', 'assicurazion', 'bollo', 'carburant', 'benzin', 'diesel', 'officin'],
  hobby: ['hobby', 'tempo libero', 'film', 'libro', 'libri', 'musica', 'chitarr', 'vacanz', 'viaggio', 'fotografi'],
};

/**
 * Ambito della domanda dalle parole chiave + eventuali entità note (clienti, raccolte, esercizi)
 * e ambito suggerito dal classificatore Livello 2. Nessuna parola/entità riconosciuta → 'personal'.
 */
export function detectDomain(question = '', context = null) {
  const q = ` ${String(question).toLowerCase()} `;
  const scores = {};

  for (const [domain, hints] of Object.entries(DOMAIN_HINTS)) {
    const score = hints.reduce((n, h) => n + (q.includes(h) ? 1 : 0), 0);
    if (score > 0) scores[domain] = score;
  }

  // Livello 3: boost da entità reali del gestionale (clienti, raccolte tipizzate, colonne esercizi)
  if (context && typeof context === 'object') {
    const clients = Array.isArray(context.clients) ? context.clients : [];
    for (const c of clients) {
      const name = String(typeof c === 'string' ? c : (c?.company_name || `${c?.first_name || ''} ${c?.last_name || ''}`)).trim().toLowerCase();
      if (name.length >= 3 && q.includes(name)) {
        scores.work = (scores.work || 0) + 2;
        break;
      }
    }
    const collections = Array.isArray(context.collections) ? context.collections : [];
    for (const col of collections) {
      const name = String(col?.name || '').trim().toLowerCase();
      const dom = String(col?.domain || '').trim().toLowerCase();
      if (name.length >= 3 && dom && CANONICAL_DOMAINS[dom] && q.includes(name)) {
        scores[dom] = (scores[dom] || 0) + 2;
      }
    }
    const exercises = Array.isArray(context.exercises) ? context.exercises : [];
    for (const ex of exercises) {
      const name = String(typeof ex === 'string' ? ex : ex?.name).trim().toLowerCase();
      if (name.length >= 3 && q.includes(name)) {
        scores.body = (scores.body || 0) + 2;
        break;
      }
    }
    const llmDom = String(context.llmDomain || '').trim().toLowerCase();
    if (llmDom && CANONICAL_DOMAINS[llmDom] && llmDom !== 'personal') {
      scores[llmDom] = (scores[llmDom] || 0) + 1.5;
    }
  }

  let best = 'personal';
  let bestScore = 0;
  for (const [domain, score] of Object.entries(scores)) {
    if (score > bestScore) {
      best = domain;
      bestScore = score;
    }
  }
  return best;
}

// ---------------------------------------------------------------------------
// Filtri privacy per memorie e fatti indicizzati dal gestionale
// ---------------------------------------------------------------------------

export function filterMemoriesByPrivacy(memories = [], permissions = DEFAULT_LIVE_PERMISSIONS) {
  const perms = normalizeProfile({ live_data_permissions: permissions }).live_data_permissions;
  return (Array.isArray(memories) ? memories : []).filter(m => {
    if (!m || m.is_deleted) return false;
    const st = String(m.source_type || '').toLowerCase();
    const dom = String(m.domain || '').toLowerCase();
    if (!perms.finances && (dom === 'finance' || st === 'finance' || st === 'trading')) return false;
    if (!perms.clients && (st === 'client' || st === 'quote')) return false;
    if (!perms.body && st === 'body_log') return false;
    if (!perms.todos_calendar && (st === 'appointment' || st === 'todo')) return false;
    return true;
  });
}

export function filterFactsByPrivacy(facts = [], permissions = DEFAULT_LIVE_PERMISSIONS) {
  const perms = normalizeProfile({ live_data_permissions: permissions }).live_data_permissions;
  return (Array.isArray(facts) ? facts : []).filter(f => {
    if (!f || f.is_deleted || f.extra?.is_deleted || f.is_active === false) return false;
    const cat = String(f.category || '').toLowerCase();
    const subj = String(f.subject || '').toLowerCase();
    const key = String(f.fact_key || '').toLowerCase();
    if (!perms.finances && (cat === 'finance' || cat === 'trading' || /\b(conto_corrente|saldo_banca|f24|compravendit)\b/.test(`${subj} ${key}`))) return false;
    return true;
  });
}

/** Verifica se il dominio di una raccolta è autorizzato dai permessi privacy dell'utente. */
export function isCollectionDomainPermitted(domain = 'personal', permissions = DEFAULT_LIVE_PERMISSIONS) {
  const perms = normalizeProfile({ live_data_permissions: permissions }).live_data_permissions;
  const dom = String(domain || 'personal').toLowerCase();
  if (dom === 'finance' && !perms.finances) return false;
  if (dom === 'client' && !perms.clients) return false;
  if (dom === 'body' && !perms.body) return false;
  return true;
}

export function filterCollectionItemsByPrivacy(items = [], permissions = DEFAULT_LIVE_PERMISSIONS) {
  return (Array.isArray(items) ? items : []).filter(it => {
    if (!it || it.is_deleted) return false;
    const dom = it.collection_domain || it.domain || 'personal';
    return isCollectionDomainPermitted(dom, permissions);
  });
}

/** Formatta i campi strutturati di un elemento di raccolta per il prompt RAG. */
export function formatCollectionItemText(item = {}) {
  const data = item.data && typeof item.data === 'object' ? item.data : {};
  const schema = Array.isArray(item.schema_fields) ? item.schema_fields : [];
  const parts = [];
  if (schema.length > 0) {
    for (const f of schema) {
      const val = data[f.key];
      if (val === null || val === undefined || val === '') continue;
      const formatted = Array.isArray(val) ? val.join(', ') : String(val);
      parts.push(`${f.label || f.key}: ${formatted}${f.unit ? ` ${f.unit}` : ''}`);
    }
  } else {
    for (const [k, val] of Object.entries(data)) {
      if (val === null || val === undefined || val === '') continue;
      parts.push(`${k}: ${Array.isArray(val) ? val.join(', ') : String(val)}`);
    }
  }
  const tags = Array.isArray(item.tags) && item.tags.length > 0 ? ` [tag: ${item.tags.join(', ')}]` : '';
  return `${item.title || 'Voce'}${parts.length ? ` — ${parts.join(' | ')}` : ''}${tags}`;
}

/** Ricerca locale sulle raccolte tipizzate (usata in modalità locale/test; sul cloud gira la RPC). */
export function searchCollectionItemsLocal(
  collections = [],
  items = [],
  { text = '', embedding = null, source = null, permissions = DEFAULT_LIVE_PERMISSIONS, limit = 6 } = {},
) {
  const activeCols = new Map();
  for (const c of Array.isArray(collections) ? collections : []) {
    if (!c || c.is_deleted || c.lookup_enabled === false) continue;
    if (!isCollectionDomainPermitted(c.domain, permissions)) continue;
    activeCols.set(c.id, c);
  }
  if (activeCols.size === 0) return [];

  const qLower = String(text || '').trim().toLowerCase();
  const out = [];
  for (const it of Array.isArray(items) ? items : []) {
    if (!it || it.is_deleted) continue;
    const col = activeCols.get(it.collection_id);
    if (!col) continue;
    const sameSource = embedding && Array.isArray(it.embedding) && (it.embedding_source || 'local') === (source || 'local');
    const hay = `${it.title || ''} ${it.search_text || ''} ${col.name || ''}`;
    const s = hybridScore({
      queryEmbedding: sameSource ? embedding : null,
      queryText: text,
      embedding: sameSource ? it.embedding : null,
      text: hay,
    });
    const titleLow = String(it.title || '').toLowerCase();
    const directBoost = qLower && titleLow && (qLower.includes(titleLow) || titleLow.includes(qLower)) ? 0.35 : 0;
    if (!(s.similarity > 0.35 || s.lexical > 0 || directBoost > 0)) continue;
    const usageBoost = Math.log(1 + Math.max(0, Number(it.usage_count) || 0)) * 0.04;
    out.push({
      id: it.id,
      collection_id: col.id,
      collection_name: col.name,
      collection_icon: col.icon || '🗂️',
      collection_domain: col.domain || 'personal',
      schema_fields: col.schema_fields || [],
      title: it.title || '',
      data: it.data || {},
      tags: it.tags || [],
      usage_count: Number(it.usage_count) || 0,
      similarity: s.similarity,
      lexical_rank: s.lexical,
      score: Number((s.score + directBoost + usageBoost).toFixed(4)),
    });
  }
  return out.sort((a, b) => b.score - a.score || b.usage_count - a.usage_count).slice(0, limit);
}

// ---------------------------------------------------------------------------
// Knowledge Graph: attraversamento puro 1-2 hop sulle entità della domanda
// ---------------------------------------------------------------------------

export function traverseKnowledgeGraph(graph, queryText = '', { maxHops = 2, limit = 15 } = {}) {
  const rawNodes = Array.isArray(graph?.nodes) ? graph.nodes.filter(n => n && !n.is_deleted && n.id && n.label) : [];
  const rawEdges = Array.isArray(graph?.edges) ? graph.edges.filter(e => e && !e.is_deleted) : [];
  if (rawNodes.length === 0 || rawEdges.length === 0) {
    return { seedNodes: [], connections: [], reachedLabels: [] };
  }

  const nodeMap = new Map(rawNodes.map(n => [n.id, n]));
  const edges = [];
  for (const e of rawEdges) {
    const src = nodeMap.get(e.source_node_id);
    const tgt = nodeMap.get(e.target_node_id);
    const source_label = src?.label || e.source_label || '';
    const target_label = tgt?.label || e.target_label || '';
    if (!source_label || !target_label) continue;
    edges.push({
      ...e,
      source_label,
      source_type: src?.node_type || e.source_type || 'concept',
      target_label,
      target_type: tgt?.node_type || e.target_type || 'concept',
    });
  }
  if (edges.length === 0) return { seedNodes: [], connections: [], reachedLabels: [] };

  const qLower = String(queryText || '').trim().toLowerCase();
  if (!qLower) return { seedNodes: [], connections: [], reachedLabels: [] };

  const qTokens = new Set(tokenize(queryText));
  const rawWords = qLower.replace(/[^\p{L}\p{N}\s._-]/gu, ' ').split(/\s+/).filter(w => w.length >= 3 && !STOPWORDS.has(w));

  const seedNodes = rawNodes.filter(n => {
    const labelLower = String(n.label || '').trim().toLowerCase();
    if (!labelLower) return false;
    if (labelLower.length >= 3 && qLower.includes(labelLower)) return true;
    const nodeTokens = tokenize(labelLower);
    if (nodeTokens.length > 0 && nodeTokens.some(t => t.length >= 3 && qTokens.has(t))) return true;
    return rawWords.some(w => w.length >= 4 && labelLower.includes(w));
  });

  if (seedNodes.length === 0) return { seedNodes: [], connections: [], reachedLabels: [] };

  const seedIds = new Set(seedNodes.map(n => n.id));
  const seenEdges = new Set();
  const connections = [];
  const reachedNodeIds = new Set(seedIds);
  const hop1NeighborIds = new Set();

  const edgeKey = (e) => e.id || `${e.source_node_id}->${e.relation_type}->${e.target_node_id}`;

  for (const e of edges) {
    if (seedIds.has(e.source_node_id) || seedIds.has(e.target_node_id)) {
      seenEdges.add(edgeKey(e));
      connections.push({ ...e, hop: 1 });
      if (e.source_node_id && !seedIds.has(e.source_node_id)) {
        hop1NeighborIds.add(e.source_node_id);
        reachedNodeIds.add(e.source_node_id);
      }
      if (e.target_node_id && !seedIds.has(e.target_node_id)) {
        hop1NeighborIds.add(e.target_node_id);
        reachedNodeIds.add(e.target_node_id);
      }
    }
  }

  if (maxHops >= 2 && hop1NeighborIds.size > 0) {
    for (const e of edges) {
      const k = edgeKey(e);
      if (seenEdges.has(k)) continue;
      if (hop1NeighborIds.has(e.source_node_id) || hop1NeighborIds.has(e.target_node_id)) {
        seenEdges.add(k);
        connections.push({ ...e, hop: 2 });
        if (e.source_node_id) reachedNodeIds.add(e.source_node_id);
        if (e.target_node_id) reachedNodeIds.add(e.target_node_id);
      }
    }
  }

  connections.sort((a, b) => (a.hop - b.hop) || ((Number(b.weight) || 1) - (Number(a.weight) || 1)));
  const limited = connections.slice(0, limit);
  const reachedLabels = [...reachedNodeIds].map(id => nodeMap.get(id)?.label).filter(Boolean);

  return { seedNodes, connections: limited, reachedLabels };
}

// ---------------------------------------------------------------------------
// Fonte 2: fatti attivi pertinenti (Ricerca Ibrida: Lessicale + Vettoriale)
// ---------------------------------------------------------------------------

/**
 * Regole e preferenze (`rule`, `preference`) valgono sempre; gli altri fatti entrano combinando
 * match lessicale (domanda + entità del grafo) e similarità semantica vettoriale (`queryEmbedding` o `hybridMatchedFacts`).
 */
export function selectRelevantFacts(
  facts = [],
  question = '',
  {
    maxAlways = 25,
    maxMatched = 15,
    extraTerms = [],
    queryEmbedding = null,
    embeddingSource = null,
    semanticThreshold = 0.35,
    hybridMatchedFacts = [],
  } = {},
) {
  const active = facts.filter(f => f && !f.is_deleted && !f.extra?.is_deleted && f.is_active !== false);
  const combinedQuery = [
    String(question || ''),
    ...(Array.isArray(extraTerms) ? extraTerms : []),
  ].filter(Boolean).join(' ');
  const qTokens = new Set(tokenize(combinedQuery));

  const serverHitsById = new Map();
  for (const hf of Array.isArray(hybridMatchedFacts) ? hybridMatchedFacts : []) {
    if (hf?.id && hf.is_active !== false && !hf.extra?.is_deleted) {
      serverHitsById.set(hf.id, hf);
    }
  }

  // Unisci eventuali fatti restituiti dalla RPC ibrida non ancora presenti in `active`
  const byId = new Map(active.map(f => [f.id || `${f.subject}::${f.fact_key}`, f]));
  for (const [id, hf] of serverHitsById.entries()) {
    if (!byId.has(id)) byId.set(id, hf);
  }

  const always = [];
  const matched = [];

  for (const f of byId.values()) {
    const cat = String(f.category || '').toLowerCase();
    if (cat === 'rule' || cat === 'preference') {
      always.push(f);
      continue;
    }

    const factText = `${f.subject || ''} ${String(f.fact_key || '').replace(/_/g, ' ')} ${f.fact_value || ''}`;
    const tokens = tokenize(factText);
    const hasLexHit = tokens.some(t => qTokens.has(t));
    const lexVal = hasLexHit ? Math.max(0.25, lexicalScore(combinedQuery, factText)) : 0;

    let simVal = 0;
    const serverHit = f.id ? serverHitsById.get(f.id) : null;
    if (serverHit && typeof serverHit.similarity === 'number') {
      simVal = serverHit.similarity;
    } else if (queryEmbedding && Array.isArray(f.embedding)) {
      const sameSource = (f.embedding_source || 'local') === (embeddingSource || 'local');
      if (sameSource) simVal = cosine(queryEmbedding, f.embedding);
    }

    const serverScore = serverHit && typeof serverHit.score === 'number' ? serverHit.score : 0;
    if (hasLexHit || simVal > semanticThreshold || serverScore > 0) {
      const score = Math.max(serverScore, simVal * 0.7 + lexVal * 0.3);
      matched.push({ ...f, _matchScore: score });
    }
  }

  const byRecent = (a, b) => String(b.valid_from || b.created_at || '').localeCompare(String(a.valid_from || a.created_at || ''));
  const byScoreThenRecent = (a, b) => ((b._matchScore || 0) - (a._matchScore || 0)) || byRecent(a, b);

  return [
    ...always.sort(byRecent).slice(0, maxAlways),
    ...matched.sort(byScoreThenRecent).slice(0, maxMatched).map(({ _matchScore, ...clean }) => clean),
  ];
}

// ---------------------------------------------------------------------------
// Fonte 3: dati vivi del gestionale (solo quelli consentiti)
// ---------------------------------------------------------------------------

const day = (v) => String(v || '').slice(0, 10);
const num = (v) => (v === null || v === undefined || v === '' ? null : Number(v));
const eur = (v) => `${(Number(v) || 0).toLocaleString('it-IT', { maximumFractionDigits: 2 })} €`;

export function buildLiveSections(raw = {}, permissions = DEFAULT_LIVE_PERMISSIONS, { today = todayIn() } = {}) {
  const perms = normalizeProfile({ live_data_permissions: permissions }).live_data_permissions;
  const sections = [];
  const alive = (list) => (Array.isArray(list) ? list.filter(x => x && !x.is_deleted) : []);

  if (perms.body) {
    const lines = [];
    const log = alive(raw.dailyLogs).find(l => day(l.date) === today);
    if (log) {
      const bits = [];
      if (num(log.calories_kcal) !== null) bits.push(`${log.calories_kcal} kcal`);
      if (num(log.protein_g) !== null) bits.push(`${log.protein_g} g proteine`);
      if (num(log.carbs_g) !== null) bits.push(`${log.carbs_g} g carboidrati`);
      if (num(log.fat_g) !== null) bits.push(`${log.fat_g} g grassi`);
      if (num(log.body_weight_kg) !== null) bits.push(`peso ${log.body_weight_kg} kg`);
      if (num(log.sleep_hours) !== null) bits.push(`sonno ${log.sleep_hours} h`);
      if (log.is_rest_day) bits.push('giorno di riposo');
      lines.push(`Oggi (${today}), registrato finora: ${bits.join(', ') || 'nessun valore'}.${log.general_notes ? ` Note: ${log.general_notes}` : ''}`);
    } else {
      lines.push(`Oggi (${today}) non è ancora stato registrato nulla nel diario (calorie, peso, sonno).`);
    }
    const cols = new Map(alive(raw.columns).map(c => [c.id, c.name]));
    const weekAgo = new Date(Date.parse(`${today}T00:00:00Z`) - 7 * 86400000).toISOString().slice(0, 10);
    const recent = alive(raw.workouts).filter(w => day(w.date) >= weekAgo && day(w.date) <= today).sort((a, b) => day(b.date).localeCompare(day(a.date))).slice(0, 20);
    if (recent.length) {
      lines.push('Allenamenti degli ultimi 7 giorni:');
      for (const w of recent) lines.push(`- ${day(w.date)} ${cols.get(w.column_id) || 'Esercizio'}: ${w.raw_notation || ''}${w.rpe ? ` (RPE ${w.rpe})` : ''}`);
    } else {
      lines.push('Nessun allenamento registrato negli ultimi 7 giorni.');
    }
    sections.push({ kind: 'body', label: `${LIVE_SOURCES.body.icon} Diario corpo di oggi e ultimi allenamenti`, text: lines.join('\n') });
  }

  if (perms.todos_calendar) {
    const lines = [];
    const open = alive(raw.todos).filter(t => !t.is_completed).sort((a, b) => String(a.due_date || '9999').localeCompare(String(b.due_date || '9999'))).slice(0, 15);
    lines.push(open.length ? 'Cose da fare aperte:' : 'Nessuna cosa da fare aperta.');
    for (const t of open) lines.push(`- ${t.title}${t.due_date ? ` (scadenza ${String(t.due_date).slice(0, 16).replace('T', ' ')})` : ''}${t.priority && t.priority !== 'media' ? ` [${t.priority}]` : ''}`);
    const horizon = new Date(Date.parse(`${today}T00:00:00Z`) + 14 * 86400000).toISOString().slice(0, 10);
    const appts = alive(raw.appointments).filter(a => day(a.start_time) >= today && day(a.start_time) <= horizon).sort((a, b) => String(a.start_time).localeCompare(String(b.start_time))).slice(0, 10);
    lines.push(appts.length ? 'Impegni dei prossimi 14 giorni:' : 'Nessun impegno in agenda nei prossimi 14 giorni.');
    for (const a of appts) lines.push(`- ${String(a.start_time).slice(0, 16).replace('T', ' ')} ${a.title}${a.location ? ` (${a.location})` : ''}`);
    sections.push({ kind: 'todos_calendar', label: `${LIVE_SOURCES.todos_calendar.icon} Cose da fare e agenda`, text: lines.join('\n') });
  }

  if (perms.clients) {
    const lines = [];
    const clients = alive(raw.clients).slice(0, 40);
    lines.push(clients.length ? 'Clienti:' : 'Nessun cliente registrato.');
    for (const c of clients) {
      const name = c.company_name || `${c.first_name || ''} ${c.last_name || ''}`.trim() || 'Cliente';
      const contracts = Array.isArray(c.maintenance_contracts) ? c.maintenance_contracts.filter(k => k.status === 'active') : [];
      const mrr = contracts.reduce((s, k) => s + (Number(k.amount) || 0) / (k.frequency === 'annual' ? 12 : k.frequency === 'quarterly' ? 3 : 1), 0);
      lines.push(`- ${name}${c.stack ? ` — stack: ${c.stack}` : ''}${mrr > 0 ? ` — canone ricorrente ${eur(mrr)}/mese` : ''}${c.notes ? ` — note: ${String(c.notes).slice(0, 160)}` : ''}`);
    }
    const names = new Map(clients.map(c => [c.id, c.company_name || `${c.first_name || ''} ${c.last_name || ''}`.trim()]));
    const quotes = alive(raw.quotes).filter(q => q.status !== 'rifiutato').slice(0, 20);
    if (quotes.length) {
      lines.push('Preventivi e lavori:');
      for (const q of quotes) lines.push(`- ${q.title} (${names.get(q.client_id) || 'cliente non indicato'}): ${eur(q.agreed_total)} — ${q.status}${q.work_status ? `, lavoro: ${q.work_status}` : ''}`);
    }
    sections.push({ kind: 'clients', label: `${LIVE_SOURCES.clients.icon} Clienti e lavori`, text: lines.join('\n') });
  }

  if (perms.finances) {
    const lines = [];
    const month = today.slice(0, 7);
    const tx = alive(raw.transactions);
    const inMonth = tx.filter(t => day(t.date).startsWith(month));
    const income = inMonth.filter(t => t.type === 'income').reduce((s, t) => s + (Number(t.amount) || 0), 0);
    const expense = inMonth.filter(t => t.type === 'expense').reduce((s, t) => s + (Number(t.amount) || 0), 0);
    lines.push(`Mese in corso (${month}): entrate ${eur(income)}, uscite ${eur(expense)}, saldo ${eur(income - expense)}.`);
    const last = [...tx].sort((a, b) => day(b.date).localeCompare(day(a.date))).slice(0, 15);
    if (last.length) {
      lines.push('Ultimi movimenti:');
      for (const t of last) lines.push(`- ${day(t.date)} ${t.type === 'income' ? '+' : '-'}${eur(t.amount)} ${t.description || ''}${t.category ? ` [${t.category}]` : ''}`);
    }
    const stock = alive(raw.tradingItems).filter(i => i.status === 'in_stock');
    if (stock.length) lines.push(`Compravendita: ${stock.length} articoli in magazzino, costo totale ${eur(stock.reduce((s, i) => s + (Number(i.purchase_price) || 0), 0))}.`);
    sections.push({ kind: 'finances', label: `${LIVE_SOURCES.finances.icon} Entrate e uscite`, text: lines.join('\n') });
  }

  return sections;
}

// ---------------------------------------------------------------------------
// Etichette delle fonti (quelle che l'utente vede sotto la risposta)
// ---------------------------------------------------------------------------

const monthOf = (v) => (v ? String(v).slice(0, 7) : '');

export function chunkLabel(c) {
  const date = monthOf(c.source_date || c.created_at);
  if (c.document_id) {
    const pieceLabel = Array.isArray(c.chunk_range) && c.chunk_range[0] !== c.chunk_range[1]
      ? `pezzi #${c.chunk_range[0] + 1}–${c.chunk_range[1] + 1}`
      : `pezzo #${(c.chunk_index || 0) + 1}`;
    return `📄 ${c.document_title || c.title || 'Documento'}${date ? ` (${date})` : ''} • ${pieceLabel}`;
  }
  const st = String(c.source_type || '').toLowerCase();
  if (st === 'client') return `🤝 ${c.title || 'Scheda cliente'}${date ? ` (${date})` : ''}`;
  if (st === 'quote') return `💼 ${c.title || 'Preventivo'}${date ? ` (${date})` : ''}`;
  if (st === 'appointment') return `📅 ${c.title || 'Appuntamento'}${date ? ` (${date})` : ''}`;
  if (st === 'body_log') return `🏋️ ${c.title || 'Sessione Body'}${date ? ` (${date})` : ''}`;
  return `🗒️ Nota: ${c.title || String(c.content || '').slice(0, 40)}${date ? ` (${date})` : ''}`;
}

export function factLabel(f) {
  return `📌 Fatto: ${f.fact_key} = ${f.fact_value}`;
}

export function graphLabel(g) {
  return `🕸️ Grafo (${g.hop || 1}° hop): ${g.source_label} —[${g.relation_type}]→ ${g.target_label}`;
}

export function collectionItemLabel(item) {
  return `${item.collection_icon || '🗂️'} ${item.collection_name || 'Raccolta'}: ${item.title || 'Voce'}`;
}

// ---------------------------------------------------------------------------
// Prompt a strati
// ---------------------------------------------------------------------------

const clip = (text, max) => {
  const s = String(text || '');
  return s.length > max ? `${s.slice(0, max)}…` : s;
};

export function buildRagPrompt({ profile, domain, chunks = [], facts = [], graph = [], live = [], collectionItems = [], today = todayIn() }) {
  const p = normalizeProfile(profile);
  const index = {};
  const parts = [];

  parts.push(
    'Sei l\'assistente personale di chi ti scrive. Conosci la sua vita SOLO attraverso le FONTI elencate sotto ' +
    '(suoi documenti e vecchie conversazioni, fatti che ha salvato, relazioni del Knowledge Graph, dati di oggi del suo gestionale) e ciò che dice in questa conversazione.\n' +
    'Regole fisse:\n' +
    '- Rispondi usando le fonti. Se le fonti non bastano, dillo e spiega cosa manca: non inventare dati personali.\n' +
    '- Puoi usare la tua cultura generale per ragionare (es. valori nutrizionali, buone pratiche), ma distingui ciò che viene dalle sue fonti.\n' +
    '- Nei pezzi di vecchie chat, le frasi dell\'assistente sono consigli ricevuti, non fatti su di lui.\n' +
    '- Se due fonti si contraddicono, vale la più recente e lo segnali.\n' +
    `- Oggi è ${today}.`,
  );

  if (p.identity_context) {
    parts.push(`## Identità e Contesto Aziendale\n${p.identity_context}`);
  }

  parts.push(`## Come rispondere (regole generali)\n${p.global_instructions}`);

  const rule = p.domain_rules[domain];
  if (rule) parts.push(`## Regole per l'ambito «${CANONICAL_DOMAINS[domain]?.label || domain}»\n${rule}`);

  const src = ['## FONTI'];
  if (chunks.length) {
    src.push('### Documenti, vecchie chat e note');
    chunks.forEach((c, i) => {
      const id = `S${i + 1}`;
      index[id] = {
        id,
        type: 'chunk',
        label: chunkLabel(c),
        memory_id: c.id,
        document_id: c.document_id || null,
        chunk_index: c.chunk_index || 0,
        neighbor_expanded: Boolean(c.neighbor_expanded),
        expanded_neighbors: c.expanded_neighbors || [],
        title: c.document_title || c.title || '',
        source_type: c.source_type || 'manual',
        date: c.source_date || c.created_at || null,
        text: c.content || '',
      };
      src.push(`[${id}] ${chunkLabel(c)}\n${clip(c.content, c.neighbor_expanded ? 3400 : 2400)}`);
    });
  }
  if (facts.length) {
    src.push('### Fatti e regole salvati');
    facts.forEach((f, i) => {
      const id = `F${i + 1}`;
      index[id] = {
        id,
        type: 'fact',
        label: factLabel(f),
        fact_id: f.id,
        subject: f.subject,
        fact_key: f.fact_key,
        text: `${f.subject} — ${f.fact_key}: ${f.fact_value}`,
        date: f.valid_from || f.created_at || null,
      };
      src.push(`[${id}] ${f.subject} — ${String(f.fact_key).replace(/_/g, ' ')}: ${f.fact_value}${f.valid_from ? ` (dal ${day(f.valid_from)})` : ''}`);
    });
  }
  if (graph.length) {
    src.push('### Relazioni dal Knowledge Graph (1-2 hop)');
    graph.forEach((g, i) => {
      const id = `G${i + 1}`;
      const weightNote = Number(g.weight) > 1 ? ` (ricorrenze: ${g.weight})` : '';
      const evidenceNote = g.evidence ? ` — evidenza: ${g.evidence}` : '';
      const text = `[${g.source_label}] —(${g.relation_type})→ [${g.target_label}]${weightNote}${evidenceNote}`;
      index[id] = {
        id,
        type: 'graph',
        label: graphLabel(g),
        edge_id: g.id || null,
        hop: g.hop || 1,
        source_label: g.source_label,
        target_label: g.target_label,
        relation_type: g.relation_type,
        text,
      };
      src.push(`[${id}] (Hop ${g.hop || 1}) ${text}`);
    });
  }
  if (collectionItems.length) {
    src.push('### Raccolte Tipizzate (archivio strutturato)');
    collectionItems.forEach((item, i) => {
      const id = `C${i + 1}`;
      const text = formatCollectionItemText(item);
      index[id] = {
        id,
        type: 'collection_item',
        label: collectionItemLabel(item),
        collection_id: item.collection_id || null,
        collection_name: item.collection_name || '',
        item_id: item.id || null,
        text,
      };
      src.push(`[${id}] ${collectionItemLabel(item)}\n${clip(text, 800)}`);
    });
  }
  if (live.length) {
    src.push('### Dati di oggi dal gestionale');
    live.forEach((l, i) => {
      const id = `L${i + 1}`;
      index[id] = { id, type: 'live', kind: l.kind, label: l.label, text: l.text };
      src.push(`[${id}] ${l.label}\n${clip(l.text, 3000)}`);
    });
  }
  if (src.length === 1) src.push('(nessuna fonte trovata per questa domanda)');
  parts.push(src.join('\n\n'));

  parts.push(
    '## Formato della risposta\n' +
    'Restituisci SOLO un oggetto JSON:\n' +
    '{"answer": "la risposta in testo semplice, senza sigle delle fonti dentro", ' +
    '"used_sources": ["S1", "F2", "G1", "L1"], ' +
    '"suggested_rule": null}\n' +
    '- "used_sources": le sigle delle fonti che hai DAVVERO usato (lista vuota se nessuna).\n' +
    '- "suggested_rule": se in questo scambio l\'utente ha preso una nuova decisione o regola stabile su di sé ' +
    '(es. "da questa settimana niente latticini a pranzo"), proponila come ' +
    '{"subject": "...", "fact_key": "chiave_snake_case", "fact_value": "...", "category": "rule"}; altrimenti null.',
  );

  return { system: parts.join('\n\n'), index };
}

/** La conversazione fin qui + la nuova domanda, come un unico testo per il modello. */
export function buildUserTurn(question, history = []) {
  const recent = (Array.isArray(history) ? history : []).filter(h => h && h.content).slice(-8);
  if (recent.length === 0) return String(question);
  const lines = recent.map(h => `${h.role === 'assistant' ? 'Assistente' : 'Io'}: ${clip(h.content, 1500)}`);
  return `Conversazione finora:\n${lines.join('\n')}\n\nNuova domanda: ${question}`;
}

const FOLLOWUP_CONNECTOR_RE = /^(e\s+|ed\s+|ma\s+|allora\s+|quindi\s+|invece\s+|anche\s+|oppure\s+|per\s+quanto\s+riguarda\s+quell|su\s+quest[oa]|ne\s+|ci\s+)/i;
const FOLLOWUP_PRONOUN_RE = /\b(questo|questa|quello|quella|quelli|quelle|stess[oa]|precedente|sopra|l[iì]\b)\b/i;

/**
 * Testo usato per il retrieval: per domande corte o follow-up anaforici porta con sé gli ultimi turni
 * dell'UTENTE (senza sporcare la query con le risposte lunghe dell'assistente), entro un limite pulito.
 */
export function retrievalQuery(question, history = []) {
  const q = String(question || '').replace(/\s+/g, ' ').trim();
  if (!q) return '';
  const isFollowUp = q.length < 45 || (q.length < 120 && (FOLLOWUP_CONNECTOR_RE.test(q) || FOLLOWUP_PRONOUN_RE.test(q)));
  if (!isFollowUp) return q.slice(0, 500);

  const userTurns = (Array.isArray(history) ? history : [])
    .filter(h => h && h.role === 'user' && String(h.content || '').trim())
    .slice(-2)
    .map(h => String(h.content).replace(/\s+/g, ' ').trim().slice(0, 220));

  if (userTurns.length === 0) return q.slice(0, 500);
  return [...userTurns, q].join(' ').replace(/\s+/g, ' ').trim().slice(0, 500);
}

// ---------------------------------------------------------------------------
// Il motore completo (Cache L1/L2 → Retrieval Ibrido → Reranking → Chunk Adiacenti → LLM)
// ---------------------------------------------------------------------------

export async function askRag({
  question,
  history = [],
  domain = null,
  deps,
  today = todayIn(),
  tierOverride = null,
  routingConfig = null,
  task = 'rag_chat',
  bypassCache = false,
  cacheEnabled = true,
  semanticCacheThreshold = DEFAULT_SEMANTIC_CACHE_THRESHOLD,
}) {
  const q = String(question || '').trim();
  if (!q) throw new Error('Scrivi una domanda.');

  const timer = createTraceTimer();
  const profile = normalizeProfile(await deps.getProfile());
  const perms = profile.live_data_permissions;
  const searchText = retrievalQuery(q, history);
  const dom = domain && CANONICAL_DOMAINS[domain]
    ? domain
    : detectDomain(searchText || q);

  const profileHash = computeProfileHash(profile);
  const tierKey = normalizeTierName(tierOverride) || 'auto';
  const cacheEligibility = evaluateCacheEligibility({
    question: q,
    history,
    permissions: perms,
    bypassCache,
    cacheEnabled,
  });

  let kbVersion = null;
  let cacheKey = null;

  if ((cacheEligibility.readAllowed || cacheEligibility.writeAllowed) && (deps.lookupCache || deps.writeCache)) {
    kbVersion = typeof deps.getKbVersion === 'function' ? await deps.getKbVersion() : 'kb_default';
    cacheKey = buildCacheKey({
      question: q,
      domain: dom,
      profileHash,
      kbVersion,
      routerTier: tierKey,
      permissions: perms,
    });
  }

  const formatCacheHitResponse = (hitResult, embSource = null) => {
    const snap = timer.snapshot();
    const entry = hitResult.entry || {};
    const kind = hitResult.kind === 'semantic' ? 'semantic' : 'exact';
    const reason = kind === 'semantic' ? 'cache_semantic' : 'cache_exact';
    const sources = Array.isArray(entry.sources) ? entry.sources : [];
    const retrievedContext = {
      cacheHit: true,
      cacheKind: kind,
      cacheKey: entry.cache_key || cacheKey,
      similarity: hitResult.similarity ?? 1,
      kbVersion,
      profileHash,
      chunks: [],
      factIds: [],
      graphEdges: [],
      liveSections: [],
      embeddingSource: embSource,
    };
    return {
      answer: String(entry.answer || ''),
      sources,
      domain: dom,
      suggestedRule: entry.suggested_rule || null,
      model: kind === 'semantic' ? 'cache-l2' : 'cache-l1',
      provider: 'cache',
      fallbackReason: null,
      cacheHit: true,
      cacheKind: kind,
      usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
      estimatedCostEur: 0,
      latencyMs: snap.latencyMs,
      breakdownMs: snap.breakdownMs,
      routerTier: entry.router_tier || (tierKey !== 'auto' ? tierKey : 'fast'),
      routerReason: reason,
      systemPrompt: null,
      promptHash: null,
      retrievedContext,
      rawOutput: { answer: entry.answer, used_sources: sources.map(s => s.id).filter(Boolean), cached: kind },
      context: {
        chunks: 0,
        facts: 0,
        graph: 0,
        live: [],
        embeddingSource: embSource,
        embeddingError: null,
        cacheHit: true,
        cacheKind: kind,
      },
    };
  };

  // 1) Lookup Cache L1 (esatta su cache_key: zero chiamate di embedding e zero token LLM)
  if (cacheEligibility.readAllowed && typeof deps.lookupCache === 'function' && cacheKey) {
    const exactHit = await deps.lookupCache({
      stage: 'exact',
      cacheKey,
      domain: dom,
      profileHash,
      kbVersion,
    });
    if (exactHit?.entry?.answer) {
      return formatCacheHitResponse(exactHit, null);
    }
  }

  // 2) Calcolo embedding della query (riusato sia per L2 cache sia per il retrieval ibrido)
  let emb = null;
  let embeddingError = null;
  let queryEmb = null;
  await timer.measure('embed', async () => {
    try {
      emb = await deps.embed(searchText);
      // Per il match semantico L2 sulla cache risposte, se la domanda era autonoma coincide con `emb`;
      // se `searchText` differiva da `q`, usiamo `emb` solo quando `searchText === q`
      queryEmb = searchText === q ? emb : null;
    } catch (err) {
      embeddingError = err?.message || String(err); // si prosegue con le sole parole esatte
    }
  });

  // 3) Lookup Cache L2 (semantica >= 0.94 sullo stesso dominio, profilo e kb_version)
  if (cacheEligibility.readAllowed && typeof deps.lookupCache === 'function' && queryEmb?.values && cacheKey) {
    const semHit = await deps.lookupCache({
      stage: 'semantic',
      cacheKey,
      embedding: queryEmb.values,
      embeddingSource: queryEmb.source || null,
      domain: dom,
      profileHash,
      kbVersion,
      similarityThreshold: semanticCacheThreshold,
    });
    if (semHit?.entry?.answer) {
      return formatCacheHitResponse(semHit, queryEmb.source || null);
    }
  }

  // 4) Retrieval ibrido su memorie/chunk, fatti attivi (anche semantici), Knowledge Graph, Raccolte e sezioni live
  const [rawChunks, rawFacts, rawHybridFacts, rawGraph, rawCollectionItems, rawLive] = await timer.measure('retrieval', () => Promise.all([
    deps.searchChunks({ embedding: emb?.values || null, source: emb?.source || null, text: searchText, limit: 14 }),
    deps.getFacts(),
    typeof deps.searchFacts === 'function'
      ? deps.searchFacts({ embedding: emb?.values || null, source: emb?.source || null, text: searchText, limit: 20 })
      : Promise.resolve([]),
    typeof deps.getGraph === 'function' ? deps.getGraph() : Promise.resolve({ nodes: [], edges: [] }),
    typeof deps.searchCollections === 'function'
      ? deps.searchCollections({ embedding: emb?.values || null, source: emb?.source || null, text: searchText, domain: dom, permissions: perms, limit: 6 })
      : Promise.resolve([]),
    deps.getLiveData(perms),
  ]));

  const collectionItems = filterCollectionItemsByPrivacy(rawCollectionItems, perms).slice(0, 6);

  const graphTraversal = traverseKnowledgeGraph(rawGraph, searchText, { maxHops: 2, limit: 15 });
  const graph = graphTraversal.connections;

  // Reranking con boost di dominio, entità Knowledge Graph e recency + espansione chunk adiacenti (±1)
  const permittedChunks = filterMemoriesByPrivacy(rawChunks, perms);
  const reranked = rerankChunks(permittedChunks, {
    domain: dom,
    graphTerms: graphTraversal.reachedLabels,
    today,
  }).slice(0, 8);

  const chunks = await expandNeighborChunks(reranked, {
    fetchNeighbors: typeof deps.getNeighborChunks === 'function' ? deps.getNeighborChunks : null,
    maxExpansions: 3,
    maxCombinedChars: 3400,
  });

  const facts = selectRelevantFacts(
    filterFactsByPrivacy(rawFacts, perms),
    searchText,
    {
      extraTerms: graphTraversal.reachedLabels,
      queryEmbedding: emb?.values || null,
      embeddingSource: emb?.source || null,
      hybridMatchedFacts: filterFactsByPrivacy(rawHybridFacts, perms),
    },
  );
  const live = buildLiveSections(rawLive, perms, { today });

  const route = routeAiRequest({
    task,
    question: q,
    domain: dom,
    chunkCount: chunks.length,
    factCount: facts.length,
    manualTier: tierOverride,
    routingConfig,
  });

  const retrievedContext = {
    cacheHit: false,
    cachePolicyReason: cacheEligibility.reason,
    kbVersion,
    profileHash,
    chunks: chunks.map(c => ({
      id: c.id,
      document_id: c.document_id || null,
      chunk_index: c.chunk_index ?? 0,
      title: c.document_title || c.title || '',
      source_type: c.source_type || 'manual',
      score: c.rerank_score ?? c.score ?? null,
      base_score: c.base_score ?? null,
      recency_boost: c.recency_boost ?? 0,
      similarity: c.similarity ?? null,
      lexical_rank: c.lexical_rank ?? null,
      neighbor_expanded: Boolean(c.neighbor_expanded),
      expanded_neighbors: c.expanded_neighbors || [],
    })),
    factIds: facts.map(f => f.id).filter(Boolean),
    facts: facts.map(f => ({ id: f.id, subject: f.subject, fact_key: f.fact_key, fact_value: f.fact_value })),
    graphEdges: graph.map(g => ({
      id: g.id || null,
      hop: g.hop || 1,
      source: g.source_label,
      relation: g.relation_type,
      target: g.target_label,
    })),
    collectionItems: collectionItems.map(ci => ({
      id: ci.id,
      collection_id: ci.collection_id || null,
      collection_name: ci.collection_name || '',
      title: ci.title || '',
      score: ci.score ?? null,
    })),
    liveSections: live.map(l => l.kind),
    embeddingSource: emb?.source || null,
    embeddingError,
  };

  const { system, index } = buildRagPrompt({ profile, domain: dom, chunks, facts, graph, live, collectionItems, today });
  const promptHash = hashPrompt(system);

  let res;
  try {
    res = await timer.measure('llm', () => deps.generate({
      system,
      parts: [{ text: buildUserTurn(q, history) }],
      json: true,
      temperature: 0.3,
      maxTokens: 3000,
      budgetMs: 45000,
      tier: route.tier,
      providerOrder: route.providerOrder,
      modelOverrides: route.modelOverrides,
    }));
  } catch (err) {
    const snap = timer.snapshot();
    err.traceMeta = {
      domain: dom,
      routerTier: route.tier,
      routerReason: route.reason,
      systemPrompt: system,
      promptHash,
      retrievedContext,
      latencyMs: snap.latencyMs,
      breakdownMs: snap.breakdownMs,
    };
    throw err;
  }

  const data = res?.data && typeof res.data === 'object' ? res.data : { answer: String(res?.data || '') };
  const answer = String(data.answer || '').trim();
  if (!answer) {
    const emptyErr = new Error('L\'IA ha risposto senza testo. Riprova.');
    const snap = timer.snapshot();
    emptyErr.traceMeta = {
      domain: dom,
      routerTier: route.tier,
      routerReason: route.reason,
      provider: res?.provider || null,
      model: res?.model || null,
      fallbackReason: res?.fallbackReason || null,
      usage: res?.usage ?? null,
      systemPrompt: system,
      promptHash,
      retrievedContext,
      rawOutput: data,
      latencyMs: snap.latencyMs,
      breakdownMs: snap.breakdownMs,
    };
    throw emptyErr;
  }

  const used = Array.isArray(data.used_sources) ? data.used_sources.map(s => String(s).replace(/[[\]\s]/g, '')) : [];
  const sources = [...new Set(used)].map(id => index[id]).filter(Boolean);

  const sr = data.suggested_rule;
  const suggestedRule = sr && typeof sr === 'object' && sr.fact_key && sr.fact_value
    ? { subject: String(sr.subject || 'Io'), fact_key: String(sr.fact_key), fact_value: String(sr.fact_value), category: String(sr.category || 'rule') }
    : null;

  // 5) Scrittura best-effort nella cache risposte (solo se consentito dalla policy anti-dati-vivi)
  if (cacheEligibility.writeAllowed && typeof deps.writeCache === 'function' && cacheKey) {
    try {
      await deps.writeCache({
        cache_key: cacheKey,
        normalized_question: normalizeQuestionForCache(q),
        question_embedding: queryEmb?.values || null,
        embedding_source: queryEmb?.source || null,
        domain: dom,
        profile_hash: profileHash,
        kb_version: kbVersion,
        router_tier: route.tier,
        answer,
        sources,
        suggested_rule: suggestedRule,
      });
    } catch {
      /* scrittura cache non bloccante */
    }
  }

  const snap = timer.snapshot();
  const usage = res?.usage ?? null;
  const estimatedCostEur = estimateCostEur({
    provider: res?.provider || null,
    model: res?.model || null,
    inputTokens: usage?.inputTokens ?? null,
    outputTokens: usage?.outputTokens ?? null,
  });

  return {
    answer,
    sources,
    domain: dom,
    suggestedRule,
    model: res?.model || null,
    provider: res?.provider || null,
    fallbackReason: res?.fallbackReason || null,
    cacheHit: false,
    cacheKind: null,
    usage,
    estimatedCostEur,
    latencyMs: snap.latencyMs,
    breakdownMs: snap.breakdownMs,
    routerTier: route.tier,
    routerReason: route.reason,
    systemPrompt: system,
    promptHash,
    retrievedContext,
    rawOutput: data,
    context: {
      chunks: chunks.length,
      facts: facts.length,
      graph: graph.length,
      collectionItems: collectionItems.length,
      live: live.map(l => l.kind),
      embeddingSource: emb?.source || null,
      embeddingError,
      cacheHit: false,
      cacheKind: null,
    },
  };
}

/** Risposta in testo semplice con le fonti in fondo (Telegram). */
export function formatAnswerText(result) {
  const lines = [result.answer];
  if (result.sources?.length) {
    lines.push('', 'Fonti usate:');
    for (const s of result.sources) lines.push(`• ${s.label}`);
  } else {
    lines.push('', 'Fonti usate: nessuna (risposta senza dati dal tuo archivio).');
  }
  return lines.join('\n');
}
