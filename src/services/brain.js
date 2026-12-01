// src/services/brain.js
// Motore Cognitivo Tri-Layer Ibrido (Livello 1: Semantic Memory pgvector | Livello 2: Mem0 Atomic Facts | Livello 3: Relational Knowledge Graph)
// Persistenza: sincronizzazione cloud generica (cloud.js). IA: ai-client.js (modelli scoperti da Google, errori espliciti).
// L'estrattore euristico locale resta disponibile ma è SEMPRE dichiarato come tale (engine: 'local').

import { aiGenerate, aiEmbed, aiEmbedBatch, isAiConfigured, GeminiError } from './ai-client.js';
import { store } from './store.js';
import { cloud } from './cloud.js';
import { getSupabase } from './supabase.js';
import { getAssistantProfile } from './assistant-profile.js';
import { searchChunks } from './brain-docs.js';
import {
  CANONICAL_DOMAINS,
  BRAIN_DOMAINS,
  cosine,
  tokenize,
  searchMemoriesLocal,
  selectRelevantFacts,
  traverseKnowledgeGraph,
  filterMemoriesByPrivacy,
  filterFactsByPrivacy,
  normalizeProfile,
  rerankChunks,
  detectDomain,
  todayIn,
} from './rag-core.js';
import {
  parseWorkoutNotation,
  calculateBodyTrends,
  calculateColumnRecoveryStatus,
} from '../utils/body-parser.js';

export { CANONICAL_DOMAINS, BRAIN_DOMAINS };

export const NODE_TYPE_META = {
  person: { label: 'Persona', icon: '👤', color: '#2563eb', bg: '#dbeafe' },
  client: { label: 'Cliente', icon: '🏢', color: '#16a34a', bg: '#dcfce7' },
  technology: { label: 'Tecnologia', icon: '⚡', color: '#7c3aed', bg: '#ede9fe' },
  project: { label: 'Progetto', icon: '🚀', color: '#0284c7', bg: '#e0f2fe' },
  exercise: { label: 'Esercizio', icon: '🏋️', color: '#d97706', bg: '#fef3c7' },
  biometric: { label: 'Biometria / Salute', icon: '❤️', color: '#dc2626', bg: '#fee2e2' },
  concept: { label: 'Concetto', icon: '🧠', color: '#475569', bg: '#f1f5f9' },
  issue: { label: 'Problema / Sintomo', icon: '⚠️', color: '#ea580c', bg: '#ffedd5' },
  recipe: { label: 'Ricetta', icon: '🍳', color: '#d97706', bg: '#fef3c7' },
  asset: { label: 'Asset / Finanza', icon: '📈', color: '#059669', bg: '#d1fae5' },
  vehicle: { label: 'Veicolo', icon: '🚗', color: '#4f46e5', bg: '#e0e7ff' },
};

const KNOWN_TECHNOLOGIES = [
  'Next.js', 'React', 'Vue', 'Nuxt', 'Svelte', 'Angular', 'Node.js', 'TypeScript', 'JavaScript',
  'Python', 'FastAPI', 'Django', 'Laravel', 'PHP', 'Go', 'Rust', 'Supabase', 'PostgreSQL', 'pgvector',
  'Redis', 'MongoDB', 'Tailwind', 'Docker', 'Kubernetes', 'AWS', 'Vercel', 'Hetzner', 'Cloudflare',
  'Stripe', 'Shopify', 'WordPress', 'WooCommerce', 'GraphQL', 'Prisma', 'Git', 'GitHub', 'Vite', 'Vitest'
];

const KNOWN_EXERCISES = [
  'Pull-up', 'Trazioni', 'Squat', 'Panca Piana', 'Panca', 'Dip', 'Stacco da terra', 'Stacco',
  'Military Press', 'Push-up', 'Piegamenti', 'rematore', 'Corsa', 'Plank', 'Stretching', 'Mobilità', 'Calisthenics'
];

const KNOWN_BIOMETRICS = [
  'Peso corporeo', 'Peso', 'Kcal', 'Calorie', 'Proteine', 'Sonno', 'HRV', 'Frequenza cardiaca',
  'Massa magra', 'Body fat', 'Recupero', 'Energia', 'Lombi', 'Spalla', 'Gomito', 'Schiena'
];

let isSyncingEntity = false;
let factEmbedChain = Promise.resolve();

const ITALIAN_CONCEPT_CLUSTERS = [
  ['tariffa', 'compenso', 'parcella', 'onorario', 'prezzo', 'quotazione', 'preventivo', 'oraria', 'orario'],
  ['cliente', 'committente', 'azienda', 'societa', 'partner', 'contratto', 'canone', 'mrr', 'manutenzione'],
  ['auto', 'macchina', 'vettura', 'veicolo', 'tagliando', 'revisione', 'officina', 'chilometraggio', 'pneumatici', 'gomme'],
  ['allenamento', 'workout', 'palestra', 'esercizi', 'scheda', 'serie', 'ripetizioni', 'recupero', 'massimale', 'trazioni', 'panca'],
  ['sonno', 'dormire', 'dormito', 'riposo', 'insonnia', 'risveglio'],
  ['dieta', 'alimentazione', 'calorie', 'kcal', 'proteine', 'nutrizione', 'fabbisogno', 'macro'],
  ['cucina', 'ricetta', 'piatto', 'cottura', 'ingredienti', 'preparazione', 'pollo', 'pollame', 'riso', 'cena', 'pranzo'],
  ['finanza', 'entrate', 'uscite', 'spese', 'fatturato', 'ricavi', 'incassi', 'risparmio', 'budget', 'investimenti', 'saldo'],
  ['codice', 'architettura', 'stack', 'framework', 'backend', 'frontend', 'database', 'deploy', 'server', 'repository', 'repo'],
  ['allergia', 'intolleranza', 'evitare', 'vietato', 'sensibilita', 'lattosio', 'glutine'],
];

function hashFeatureInto(vec, feature, weight = 1.0) {
  const dim = vec.length;
  let h1 = 2166136261;
  let h2 = 16777619;
  for (let c = 0; c < feature.length; c++) {
    const code = feature.charCodeAt(c);
    h1 ^= code;
    h1 = Math.imul(h1, 16777619);
    h2 ^= code;
    h2 = Math.imul(h2, 1099511627);
  }
  const pos = Math.abs(h1) % dim;
  const sign = (h2 & 1) === 0 ? 1 : -1;
  vec[pos] += sign * weight;
}

export function formatFactForEmbedding(f = {}) {
  return `${String(f.subject || '').trim()} — ${String(f.fact_key || '').trim()}: ${String(f.fact_value || '').trim()}`.trim();
}

let factEmbedGen = 0;
const pendingFactEmbedIds = new Set();
let scheduledFactFlush = null;

function scheduleFactEmbedding(factId) {
  if (!factId || !isAiConfigured()) return;
  pendingFactEmbedIds.add(factId);
  if (scheduledFactFlush) return;
  const gen = factEmbedGen;
  scheduledFactFlush = Promise.resolve().then(async () => {
    scheduledFactFlush = null;
    if (gen !== factEmbedGen || pendingFactEmbedIds.size === 0 || !isAiConfigured()) {
      pendingFactEmbedIds.clear();
      return;
    }
    const ids = [...pendingFactEmbedIds];
    pendingFactEmbedIds.clear();
    const rows = ids.map(id => store.getById('brain_facts', id)).filter(f => f && !f.is_deleted && f.is_active !== false);
    if (rows.length === 0) return;
    try {
      const res = await aiEmbedBatch(rows.map(formatFactForEmbedding));
      if (gen !== factEmbedGen) return;
      store.runBatch(() => {
        rows.forEach((f, idx) => {
          const current = store.getById('brain_facts', f.id);
          if (current && !current.is_deleted && Array.isArray(res.vectors?.[idx])) {
            store.update('brain_facts', f.id, { embedding: res.vectors[idx], embedding_source: res.source });
          }
        });
      });
    } catch {
      /* resta il vettore locale calcolato in modo sincrono */
    }
  });
  factEmbedChain = factEmbedChain.then(() => scheduledFactFlush).catch(() => {});
}

export async function flushFactEmbeddingQueue() {
  if (scheduledFactFlush) await scheduledFactFlush;
  await factEmbedChain;
}

const LOCAL_STOPWORDS = new Set([
  'il', 'lo', 'la', 'i', 'gli', 'le', 'un', 'uno', 'una', 'di', 'a', 'da', 'in', 'con', 'su', 'per', 'tra', 'fra',
  'che', 'qual', 'quale', 'quali', 'chi', 'come', 'quando', 'dove', 'quanto', 'quanta', 'quanti', 'quante',
  'è', 'sono', 'ho', 'hai', 'ha', 'mio', 'mia', 'miei', 'mie', 'tuo', 'tua', 'suo', 'sua',
  'o', 'e', 'ed', 'del', 'dello', 'della', 'dei', 'degli', 'delle', 'nel', 'nella', 'sul', 'sulla', 'al', 'allo', 'alla', 'ai', 'alle',
]);

/**
 * Genera un embedding deterministico a 768 dimensioni (normalizzato L2) per uso locale/offline
 * basato su n-grammi, sotto-token snake_case e cluster concettuali italiani, garantendo compatibilità con vector(768).
 */
export function computeLocalEmbedding(text = '') {
  const dim = 768;
  const vec = new Array(dim).fill(0);
  // Separa anche underscore/trattini così `tariffa_oraria` espone i token semantici `tariffa` e `oraria`
  const clean = (text || '').toLowerCase().replace(/[_\-/]+/g, ' ').replace(/[^\p{L}\p{N}\s]/gu, ' ');
  const rawTokens = clean.split(/\s+/).filter(Boolean);
  if (rawTokens.length === 0) return vec;
  const contentTokens = rawTokens.filter(t => !LOCAL_STOPWORDS.has(t));
  const tokens = contentTokens.length > 0 ? contentTokens : rawTokens;

  const matchedClusters = new Set();
  for (let tIdx = 0; tIdx < tokens.length; tIdx++) {
    const token = tokens[tIdx];
    const grams = [token];
    for (let i = 0; i <= token.length - 3; i++) {
      grams.push(token.slice(i, i + 3));
    }
    for (const g of grams) {
      hashFeatureInto(vec, g, g === token ? 1.5 : 0.5);
    }

    if (token.length >= 3) {
      const stem = token.length >= 6 ? token.slice(0, token.length - 1) : token;
      for (let cIdx = 0; cIdx < ITALIAN_CONCEPT_CLUSTERS.length; cIdx++) {
        const cluster = ITALIAN_CONCEPT_CLUSTERS[cIdx];
        if (cluster.some(term => term === token || (stem.length >= 4 && (term.startsWith(stem) || token.startsWith(term.slice(0, Math.max(4, term.length - 1))))))) {
          matchedClusters.add(cIdx);
        }
      }
    }
  }

  for (const cIdx of matchedClusters) {
    hashFeatureInto(vec, `__concept_cluster_${cIdx}_a`, 3.0);
    hashFeatureInto(vec, `__concept_cluster_${cIdx}_b`, 3.0);
    hashFeatureInto(vec, `__concept_cluster_${cIdx}_c`, 2.6);
  }

  // Normalizzazione L2
  let norm = 0;
  for (let i = 0; i < dim; i++) norm += vec[i] * vec[i];
  norm = Math.sqrt(norm) || 1;
  for (let i = 0; i < dim; i++) {
    vec[i] = Number((vec[i] / norm).toFixed(6));
  }
  return vec;
}

/**
 * Calcola la similarità del coseno tra due vettori della stessa dimensione (riusa rag-core.js)
 */
export const cosineSimilarity = cosine;

/**
 * Embedding a 768 dimensioni. `source` dichiara chi l'ha calcolato ('openai' | 'gemini' | 'local'): vettori di sorgenti diverse
 * NON sono confrontabili, quindi la ricerca usa solo quelli della stessa sorgente.
 */
export async function generateEmbeddingDetailed(text) {
  if (isAiConfigured()) {
    try {
      const { values, model, source } = await aiEmbed(text);
      return { values, source: source || 'openai', model };
    } catch (err) {
      return { values: computeLocalEmbedding(text), source: 'local', error: { code: err.code, message: err.message } };
    }
  }
  return { values: computeLocalEmbedding(text), source: 'local' };
}

export async function generateEmbedding(text) {
  return (await generateEmbeddingDetailed(text)).values;
}

/**
 * Inferisce il tipo di nodo a partire dall'etichetta
 */
export function inferNodeType(label = '', hintType = null) {
  const validTypes = ['person', 'client', 'technology', 'project', 'exercise', 'biometric', 'concept', 'issue'];
  if (hintType && validTypes.includes(hintType)) return hintType;

  const clean = (label || '').trim();
  const lower = clean.toLowerCase();

  if (lower === 'antonio' || lower === 'io' || lower.startsWith('dott.') || lower.startsWith('ing.')) {
    return 'person';
  }

  const allClients = store.getAll('clients');
  if (allClients.some(c => (c.company_name || '').toLowerCase() === lower || `${c.first_name || ''} ${c.last_name || ''}`.trim().toLowerCase() === lower)) {
    return 'client';
  }

  if (KNOWN_TECHNOLOGIES.some(t => t.toLowerCase() === lower)) {
    return 'technology';
  }

  if (KNOWN_EXERCISES.some(e => e.toLowerCase() === lower) || /allenamento|workout|serie|ripetizioni/i.test(lower)) {
    return 'exercise';
  }

  if (KNOWN_BIOMETRICS.some(b => b.toLowerCase() === lower) || /kcal|battiti|sonno|peso|dolore/i.test(lower)) {
    if (/dolore|infiammazione|fastidio|affaticamento|bug|errore|latenza|timeout|crash/i.test(lower)) {
      return 'issue';
    }
    return 'biometric';
  }

  if (/bug|errore|latenza|timeout|crash|problema|collo di bottiglia|infiammazione|affaticamento/i.test(lower)) {
    return 'issue';
  }

  if (/srl|spa|snc|corp|studio|agency|tech|group|labs/i.test(lower)) {
    return 'client';
  }

  if (/app|portale|gestionale|sito|piattaforma|ecommerce|mvp/i.test(lower)) {
    return 'project';
  }

  return 'concept';
}

/**
 * LIVELLO 2 — Upsert Fatto Atomico con evoluzione temporale dello stato (Pattern Mem0)
 * Quando un fatto con stesso (subject, fact_key) cambia valore:
 * - il vecchio record viene marcato con is_active = false, valid_to = now() e superseded_by = newFact.id
 * - viene creato il nuovo record attivo con is_active = true, valid_from = now()
 */
export function upsertFact({
  subject,
  fact_key,
  fact_value,
  category = 'status',
  confidence = 1.0,
  source_memory_id = null,
  source_document_id = null,
}, { valid_from = null } = {}) {
  if (!subject || !fact_key || fact_value === undefined || fact_value === null) {
    return null;
  }

  const cleanSubject = String(subject).trim();
  const cleanKey = normalizeFactKey(fact_key);
  const cleanValue = String(fact_value).trim();
  if (!cleanSubject || !cleanKey || !cleanValue) return null;

  const resolvedCategory = category && String(category).trim().length > 0 ? String(category).trim() : 'status';
  const nowIso = new Date().toISOString();
  // Data a cui il fatto si riferisce: per una chat importata è la data VERA della chat, non quella dell'import
  const parsedFrom = valid_from ? Date.parse(valid_from) : NaN;
  const dated = Number.isFinite(parsedFrom);
  const whenIso = dated ? new Date(parsedFrom).toISOString() : nowIso;
  const origin = source_document_id ? { source_document_id } : {};

  const sameKey = store.getAll('brain_facts', true).filter(
    f =>
      !f.is_deleted &&
      (f.subject || '').trim().toLowerCase() === cleanSubject.toLowerCase() &&
      (f.fact_key || '').trim().toLowerCase() === cleanKey.toLowerCase()
  );
  const existingActive = sameKey.find(f => f.is_active !== false);
  const startOf = f => Date.parse(f.valid_from || f.created_at || 0) || 0;

  // INTEGRITÀ TEMPORALE: un'informazione vecchia (es. chat del 2023 importata oggi) non scavalca mai una più recente.
  // Se esiste già un record successivo per la stessa chiave, quello vecchio entra direttamente nello storico.
  if (dated) {
    const newer = sameKey.filter(f => startOf(f) > parsedFrom).sort((a, b) => startOf(a) - startOf(b));
    if (newer.length > 0) {
      const sameValue = f => String(f.fact_value).trim().toLowerCase() === cleanValue.toLowerCase();
      const already = sameKey.find(f => f.is_active === false && sameValue(f) && startOf(f) === parsedFrom);
      if (already) return { ...already, action: 'unchanged', previousFact: null };
      const next = newer[0];
      const historical = store.create('brain_facts', {
        subject: cleanSubject,
        fact_key: cleanKey,
        fact_value: cleanValue,
        category: resolvedCategory,
        confidence: Number(confidence) || 1.0,
        is_active: false,
        superseded_by: next.id,
        valid_from: whenIso,
        valid_to: next.valid_from || next.created_at || nowIso,
        source_memory_id: source_memory_id || null,
        ...origin,
      });
      return { ...historical, action: 'archived_historical', previousFact: null, newerFact: existingActive || next };
    }
  }

  // Caso 1: Esiste già un fatto attivo con lo stesso identico valore -> aggiorna solo updated_at
  if (existingActive && String(existingActive.fact_value).trim().toLowerCase() === cleanValue.toLowerCase()) {
    const updated = store.update('brain_facts', existingActive.id, {
      updated_at: nowIso,
      confidence: Math.max(Number(existingActive.confidence) || 1.0, Number(confidence) || 1.0),
      source_memory_id: source_memory_id || existingActive.source_memory_id || null,
    });
    return { ...updated, action: 'unchanged', previousFact: null };
  }

  // Crea il nuovo fatto attivo (con vettore locale immediato + ricalcolo asincrono non bloccante se l'IA è attiva)
  const localVec = computeLocalEmbedding(formatFactForEmbedding({ subject: cleanSubject, fact_key: cleanKey, fact_value: cleanValue }));
  const newFact = store.create('brain_facts', {
    subject: cleanSubject,
    fact_key: cleanKey,
    fact_value: cleanValue,
    category: resolvedCategory,
    confidence: Number(confidence) || 1.0,
    is_active: true,
    superseded_by: null,
    valid_from: whenIso,
    valid_to: null,
    source_memory_id: source_memory_id || null,
    embedding: localVec,
    embedding_source: 'local',
    ...origin,
  });

  scheduleFactEmbedding(newFact.id);

  let supersededOld = null;
  // Caso 2: Esisteva un fatto attivo con valore diverso -> storicizza il vecchio fatto
  if (existingActive) {
    supersededOld = store.update('brain_facts', existingActive.id, {
      is_active: false,
      valid_to: whenIso,
      superseded_by: newFact.id,
    });
  }

  return {
    ...newFact,
    action: existingActive ? 'superseded' : 'created',
    previousFact: supersededOld,
  };
}

export function normalizeFactKey(fact_key) {
  return String(fact_key || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '_')
    .replace(/[^a-z0-9_àèéìòù]/gi, '');
}

/** Corregge un fatto sul posto (es. un errore di battitura) senza creare una nuova versione nello storico. */
export function updateFact(factId, { subject, fact_key, fact_value, category } = {}) {
  const existing = store.getById('brain_facts', factId);
  if (!existing) return null;
  const patch = {};
  if (subject !== undefined && String(subject).trim()) patch.subject = String(subject).trim();
  if (fact_key !== undefined && normalizeFactKey(fact_key)) patch.fact_key = normalizeFactKey(fact_key);
  if (fact_value !== undefined && String(fact_value).trim()) patch.fact_value = String(fact_value).trim();
  if (category !== undefined && String(category).trim()) patch.category = String(category).trim();
  const textChanged = patch.subject !== undefined || patch.fact_key !== undefined || patch.fact_value !== undefined;
  if (textChanged) {
    patch.embedding = computeLocalEmbedding(formatFactForEmbedding({ ...existing, ...patch }));
    patch.embedding_source = 'local';
  }
  const updated = store.update('brain_facts', factId, patch);
  if (textChanged && updated) scheduleFactEmbedding(factId);
  return updated;
}

/**
 * Elimina un fatto. Se era quello attivo e aveva sostituito una versione precedente, quella torna attiva
 * (così eliminare un'informazione sbagliata non lascia il vuoto al posto di quella giusta di prima).
 */
export function deleteFact(factId) {
  const existing = store.getById('brain_facts', factId);
  if (!existing) return null;
  const all = store.getAll('brain_facts', true);
  const previous = all
    .filter(f => f.superseded_by === factId && !f.is_deleted)
    .sort((a, b) => String(b.valid_from || '').localeCompare(String(a.valid_from || '')));
  let restored = null;
  store.runBatch(() => {
    if (existing.is_active !== false && previous[0]) {
      restored = store.update('brain_facts', previous[0].id, { is_active: true, valid_to: null, superseded_by: null });
    }
    for (const p of previous) {
      if (p.id !== previous[0]?.id || !restored) store.update('brain_facts', p.id, { superseded_by: restored ? restored.id : null });
    }
    store.permanentDelete('brain_facts', factId);
  });
  return { deleted: existing, restored };
}

/**
 * Invalida (disattiva) un fatto attivo senza sostituirlo
 */
export function invalidateFact(factId) {
  const existing = store.getById('brain_facts', factId);
  if (!existing) return null;
  const nowIso = new Date().toISOString();
  const updated = store.update('brain_facts', factId, {
    is_active: false,
    valid_to: nowIso,
  });
  return updated;
}

/**
 * LIVELLO 3 — Crea o recupera un Nodo nel Knowledge Graph
 * Rispetta il vincolo unique logico su (lower(label), node_type)
 */
export function upsertNode({ label, node_type = null, properties = {} }) {
  if (!label || !String(label).trim()) return null;
  const cleanLabel = String(label).trim();
  const resolvedType = inferNodeType(cleanLabel, node_type);

  const allNodes = store.getAll('brain_nodes');
  const existing = allNodes.find(
    n =>
      (n.label || '').trim().toLowerCase() === cleanLabel.toLowerCase() &&
      (n.node_type === resolvedType || !node_type)
  );

  if (existing) {
    const mergedProps = { ...(existing.properties || {}), ...(properties || {}) };
    const updated = store.update('brain_nodes', existing.id, {
      properties: mergedProps,
    });
    return updated;
  }

  const created = store.create('brain_nodes', {
    label: cleanLabel,
    node_type: resolvedType,
    properties: properties || {},
  });
  return created;
}

/**
 * LIVELLO 3 — Crea o aggiorna una Relazione nel Knowledge Graph (brain_edges)
 * Incrementa weight se la relazione si ripete.
 */
export function upsertGraphRelationship({
  source,
  target,
  source_label,
  target_label,
  source_type = null,
  target_type = null,
  relation_type = 'CORRELATO_A',
  evidence = '',
}) {
  const srcInput = source || source_label;
  const tgtInput = target || target_label;
  if (!srcInput || !tgtInput) return null;

  const srcObj = typeof srcInput === 'object'
    ? srcInput
    : { label: String(srcInput).trim(), node_type: source_type };
  const tgtObj = typeof tgtInput === 'object'
    ? tgtInput
    : { label: String(tgtInput).trim(), node_type: target_type };

  if (!srcObj.label || !tgtObj.label) return null;
  if (srcObj.label.toLowerCase() === tgtObj.label.toLowerCase()) return null;

  const sourceNode = upsertNode(srcObj);
  const targetNode = upsertNode(tgtObj);
  if (!sourceNode || !targetNode) return null;

  const cleanRel = String(relation_type || 'CORRELATO_A')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '_')
    .replace(/[^A-Z0-9_]/g, '') || 'CORRELATO_A';

  const allEdges = store.getAll('brain_edges');
  const existingEdge = allEdges.find(
    e =>
      e.source_node_id === sourceNode.id &&
      e.target_node_id === targetNode.id &&
      (e.relation_type || '').toUpperCase() === cleanRel
  );

  if (existingEdge) {
    const newWeight = Number((Number(existingEdge.weight || 1) + 1).toFixed(2));
    const updatedEdge = store.update('brain_edges', existingEdge.id, {
      weight: newWeight,
      evidence: evidence || existingEdge.evidence || '',
    });
    return {
      edge: updatedEdge,
      sourceNode,
      targetNode,
      isNew: false,
    };
  }

  const newEdge = store.create('brain_edges', {
    source_node_id: sourceNode.id,
    target_node_id: targetNode.id,
    relation_type: cleanRel,
    weight: 1.0,
    evidence: evidence || '',
  });

  return {
    edge: newEdge,
    sourceNode,
    targetNode,
    isNew: true,
  };
}

/** Modifica una memoria. Se cambiano titolo o testo il vettore di ricerca viene ricalcolato. */
export async function updateMemory(memoryId, { title, content, domain, tags } = {}) {
  const existing = store.getById('brain_memories', memoryId);
  if (!existing) return null;
  const patch = {};
  if (title !== undefined) patch.title = String(title).trim();
  if (content !== undefined && String(content).trim()) patch.content = String(content).trim();
  if (domain !== undefined && String(domain).trim()) patch.domain = String(domain).trim();
  if (tags !== undefined) {
    patch.tags = (Array.isArray(tags) ? tags : String(tags).split(',')).map(t => String(t).trim()).filter(Boolean);
  }
  const textChanged = (patch.title !== undefined && patch.title !== existing.title) || (patch.content !== undefined && patch.content !== existing.content);
  if (textChanged) {
    const emb = await generateEmbeddingDetailed(`${patch.title ?? existing.title ?? ''}\n${patch.content ?? existing.content ?? ''}`);
    patch.embedding = emb.values;
    patch.embedding_source = emb.source;
  }
  return store.update('brain_memories', memoryId, patch);
}

/** Rinomina un nodo del grafo o ne cambia il tipo. */
export function updateNode(nodeId, { label, node_type } = {}) {
  const patch = {};
  if (label !== undefined && String(label).trim()) patch.label = String(label).trim();
  if (node_type !== undefined && String(node_type).trim()) patch.node_type = String(node_type).trim();
  return store.update('brain_nodes', nodeId, patch);
}

/** Elimina un nodo e tutti i collegamenti che lo toccano (niente archi orfani). */
export function deleteNode(nodeId) {
  if (!store.getById('brain_nodes', nodeId)) return null;
  const edges = store.getAll('brain_edges', true).filter(e => e.source_node_id === nodeId || e.target_node_id === nodeId);
  store.runBatch(() => {
    for (const e of edges) store.permanentDelete('brain_edges', e.id);
    store.permanentDelete('brain_nodes', nodeId);
  });
  return { deletedEdges: edges.length };
}

export function updateEdge(edgeId, { relation_type, evidence, weight } = {}) {
  const patch = {};
  if (relation_type !== undefined) {
    const clean = String(relation_type).trim().toUpperCase().replace(/\s+/g, '_').replace(/[^A-Z0-9_]/g, '');
    if (clean) patch.relation_type = clean;
  }
  if (evidence !== undefined) patch.evidence = String(evidence).trim();
  if (weight !== undefined && Number.isFinite(Number(weight))) patch.weight = Number(weight);
  return store.update('brain_edges', edgeId, patch);
}

export function deleteEdge(edgeId) {
  return store.permanentDelete('brain_edges', edgeId);
}

/**
 * Ricalcola i vettori di ricerca di tutte le memorie (serve dopo il cambio di fornitore: i vettori calcolati
 * da fornitori diversi non sono confrontabili). Richiede l'IA: se non risponde lancia l'errore e non tocca nulla.
 * @returns {Promise<{total:number, updated:number, source:string|null}>}
 */
export async function recalculateAllEmbeddings({ onProgress = null, batchSize = 32 } = {}) {
  if (!isAiConfigured()) throw new GeminiError('not_configured', 'L\'IA non è configurata: apri Impostazioni → Verifica IA.');
  const memories = store.getAll('brain_memories', true).filter(m => m && (m.content || m.title));
  const activeFacts = store.getAll('brain_facts', true).filter(f => f && !f.is_deleted && f.is_active !== false && (f.subject || f.fact_key || f.fact_value));
  let updated = 0;
  let factsUpdated = 0;
  let source = null;
  const totalItems = memories.length + activeFacts.length;
  for (let i = 0; i < memories.length; i += batchSize) {
    const batch = memories.slice(i, i + batchSize);
    const res = await aiEmbedBatch(batch.map(m => `${m.title || ''}\n${m.content || ''}`));
    source = res.source;
    store.runBatch(() => {
      batch.forEach((m, k) => {
        store.update('brain_memories', m.id, { embedding: res.vectors[k], embedding_source: res.source });
        updated++;
      });
    });
    onProgress?.({ done: Math.min(i + batchSize, memories.length), total: totalItems });
  }
  for (let i = 0; i < activeFacts.length; i += batchSize) {
    const batch = activeFacts.slice(i, i + batchSize);
    const res = await aiEmbedBatch(batch.map(formatFactForEmbedding));
    source = res.source || source;
    store.runBatch(() => {
      batch.forEach((f, k) => {
        store.update('brain_facts', f.id, { embedding: res.vectors[k], embedding_source: res.source });
        factsUpdated++;
      });
    });
    onProgress?.({ done: memories.length + Math.min(i + batchSize, activeFacts.length), total: totalItems });
  }
  return { total: memories.length, updated, factsTotal: activeFacts.length, factsUpdated, source };
}

/**
 * Estrazione strutturata con l'IA. Lancia GeminiError se l'IA non è disponibile (il chiamante lo mostra all'utente).
 */
async function extractKnowledgeWithAi(text, domain, title) {
  const prompt = `
Sei il motore cognitivo di un Second Brain Tri-Layer (Semantic Memory, Mem0 Atomic Facts, Knowledge Graph).
Analizza il seguente contenuto (Dominio: ${domain}, Titolo: "${title || ''}"):
"""
${text}
"""

Estrai un oggetto JSON valido con questa esatta struttura:
{
  "summary": "Riassunto conciso di 1 frase",
  "tags": ["tag1", "tag2"],
  "facts": [
    {
      "subject": "Nome entità o soggetto (es. 'Antonio', 'TechCorp', 'Allenamento')",
      "fact_key": "chiave_snake_case (es. 'stack_principale', 'canone_mrr', 'massimale_pull_up', 'target_kcal')",
      "fact_value": "valore puntuale aggiornato",
      "category": "preference" | "status" | "metric" | "rule" | "client_info"
    }
  ],
  "nodes": [
    {
      "label": "Nome nodo",
      "node_type": "person" | "client" | "technology" | "project" | "exercise" | "biometric" | "concept" | "issue",
      "properties": {}
    }
  ],
  "edges": [
    {
      "source_label": "Nodo A",
      "target_label": "Nodo B",
      "relation_type": "USA_TECNOLOGIA" | "LAVORA_CON" | "CAUSA" | "MIGLIORA" | "RIDUCE" | "DIPENDE_DA" | "CORRELATO_A",
      "evidence": "Breve citazione"
    }
  ]
}
`;
  const { data, model } = await aiGenerate({ parts: [{ text: prompt }], temperature: 0.1, json: true });
  return { ...data, model };
}

export async function proposeKnowledge({ text, content, title = '', domain = 'work' }) {
  const rawText = (text || content || '').trim();
  if (!rawText) throw new Error('Il contenuto da memorizzare nel Second Brain non può essere vuoto.');
  const resolvedDomain = domain && String(domain).trim().length > 0 ? String(domain).trim() : 'work';

  // Solo IA: se non è disponibile l'errore (con il motivo) arriva all'utente e non si salva nulla
  if (!isAiConfigured()) {
    throw new GeminiError('not_configured', 'L\'IA non è configurata: apri Impostazioni → Verifica IA.');
  }
  const ai = await extractKnowledgeWithAi(rawText, resolvedDomain, title);
  return {
    engine: 'ai',
    model: ai.model,
    summary: ai.summary || rawText.slice(0, 120),
    tags: Array.from(new Set((ai.tags || []).map(t => String(t).trim()).filter(Boolean))),
    facts: Array.isArray(ai.facts) ? ai.facts : [],
    nodes: Array.isArray(ai.nodes) ? ai.nodes : [],
    edges: Array.isArray(ai.edges) ? ai.edges : [],
  };
}

export async function commitKnowledge({ text, content, title = '', domain = 'work', sourceType = 'manual', sourceId = null, tags = [] }, proposal) {
  const rawText = (text || content || '').trim();
  if (!rawText) throw new Error('Il contenuto da memorizzare nel Second Brain non può essere vuoto.');
  const resolvedDomain = domain && String(domain).trim().length > 0 ? String(domain).trim() : 'work';
  const validSources = ['manual', 'ai_chat', 'client_event', 'client', 'quote', 'appointment', 'todo', 'body_log', 'telegram', 'document'];
  const resolvedSource = validSources.includes(sourceType) ? sourceType : 'manual';

  const mergedTags = Array.from(new Set([...(Array.isArray(tags) ? tags : []), ...(proposal.tags || [])].map(t => String(t).trim()).filter(Boolean)));
  const summary = proposal.summary || rawText.slice(0, 120);
  const autoTitle = title.trim() || summary.slice(0, 65);

  const emb = await generateEmbeddingDetailed(`${autoTitle}\n${rawText}`);

  const memory = store.create('brain_memories', {
    title: autoTitle,
    content: rawText,
    summary,
    domain: resolvedDomain,
    source_type: resolvedSource,
    source_id: sourceId ? String(sourceId) : null,
    tags: mergedTags,
    embedding: emb.values,
    embedding_source: emb.source,
    extraction_engine: proposal.engine || 'local',
  });

  const seenFactKeys = new Set();
  const upsertedFacts = [];
  for (const f of proposal.facts || []) {
    if (!f || !f.subject || !f.fact_key || f.fact_value === undefined) continue;
    const dedupId = `${String(f.subject).toLowerCase()}::${String(f.fact_key).toLowerCase()}`;
    if (seenFactKeys.has(dedupId)) continue;
    seenFactKeys.add(dedupId);
    const res = upsertFact({ subject: f.subject, fact_key: f.fact_key, fact_value: f.fact_value, category: f.category || 'status', source_memory_id: memory.id });
    if (res) upsertedFacts.push(res);
  }

  const upsertedNodesMap = new Map();
  for (const n of proposal.nodes || []) {
    if (!n || !n.label) continue;
    const node = upsertNode({ label: n.label, node_type: n.node_type, properties: n.properties || {} });
    if (node) upsertedNodesMap.set(node.id, node);
  }

  const upsertedEdges = [];
  const seenEdges = new Set();
  for (const e of proposal.edges || []) {
    const srcLabel = e.source_label || e.source;
    const tgtLabel = e.target_label || e.target;
    if (!srcLabel || !tgtLabel) continue;
    const edgeKey = `${String(srcLabel).toLowerCase()}->${String(e.relation_type || 'CORRELATO_A').toUpperCase()}->${String(tgtLabel).toLowerCase()}`;
    if (seenEdges.has(edgeKey)) continue;
    seenEdges.add(edgeKey);
    const relRes = upsertGraphRelationship({ source: srcLabel, target: tgtLabel, source_type: e.source_type, target_type: e.target_type, relation_type: e.relation_type || 'CORRELATO_A', evidence: e.evidence || summary });
    if (relRes) {
      upsertedEdges.push(relRes.edge);
      upsertedNodesMap.set(relRes.sourceNode.id, relRes.sourceNode);
      upsertedNodesMap.set(relRes.targetNode.id, relRes.targetNode);
    }
  }

  return {
    memory,
    facts: upsertedFacts,
    nodes: Array.from(upsertedNodesMap.values()),
    edges: upsertedEdges,
    engine: proposal.engine || 'local',
    aiError: proposal.error || null,
  };
}

/**
 * Ingestione in un solo passo (uso programmatico: flussi automatici e test). L'interfaccia usa propose + commit
 * per mostrare l'anteprima. `engine` e `aiError` dichiarano sempre quale motore ha lavorato.
 */
export async function ingestKnowledge(args) {
  const proposal = await proposeKnowledge(args);
  return commitKnowledge(args, proposal);
}

/**
 * INTERROGAZIONE IBRIDA UNIFICATA (Hybrid GraphRAG Retrieval — Livello 1 + Livello 2 + Livello 3 a 2 Hop)
 * Riusa i contratti puri di `rag-core.js`, rispetta `brain_assistant_profiles` (`live_data_permissions`)
 * e in modalità cloud interroga anche i chunk indicizzati su Supabase (`searchChunks` / `match_brain_memories_hybrid`).
 */
export async function querySecondBrain(queryText = '', options = {}) {
  const { domain = null, limit = 8, profile: explicitProfile = null } = options;
  const cleanQuery = String(queryText || '').trim();
  const profile = explicitProfile ? normalizeProfile(explicitProfile) : getAssistantProfile();
  const perms = profile.live_data_permissions;

  // --- LIVELLO 3: Knowledge Graph Traversal fino a 2 Hop (funzione pura da rag-core.js) ---
  const graphResult = traverseKnowledgeGraph(store.getBrainGraph(), cleanQuery, { maxHops: 2, limit: 15 });
  const graphConnections = graphResult.connections;
  const expandedEntityLabels = graphResult.reachedLabels;

  // --- Embedding della domanda (condiviso tra Livello 2 Fatti Ibridi e Livello 1 Memorie/Chunk) ---
  const queryEmb = cleanQuery ? await generateEmbeddingDetailed(cleanQuery) : null;
  const queryEmbedding = queryEmb ? queryEmb.values : null;

  // --- LIVELLO 2: Fatti Atomici Attivi (Mem0) filtrati per pertinenza lessicale + semantica e privacy ---
  const permittedFacts = filterFactsByPrivacy(store.getActiveFacts(), perms);
  let activeFacts = cleanQuery
    ? selectRelevantFacts(permittedFacts, cleanQuery, {
        extraTerms: expandedEntityLabels,
        queryEmbedding,
        embeddingSource: queryEmb?.source || 'local',
      })
    : permittedFacts.slice(0, limit);

  if (activeFacts.length === 0 && permittedFacts.length > 0 && tokenize(cleanQuery).length === 0) {
    activeFacts = permittedFacts.slice(0, limit);
  }

  // --- LIVELLO 1: Ricerca Ibrida Memorie Locali + Chunk Cloud (PDF, chat importate, record indicizzati) ---
  const searchQueryWithGraph = [cleanQuery, ...expandedEntityLabels].filter(Boolean).join(' ');

  const localCandidates = filterMemoriesByPrivacy(store.getMemoriesByDomain(domain), perms);
  let localHits;
  if (!cleanQuery) {
    localHits = localCandidates.slice(0, limit).map(m => ({ ...m, similarity: 1, vectorScore: 0, lexicalScore: 1, score: 1 }));
  } else {
    localHits = searchMemoriesLocal(localCandidates, {
      embedding: queryEmbedding,
      source: queryEmb?.source || 'local',
      text: searchQueryWithGraph || cleanQuery,
      limit: limit * 2,
      threshold: 0.12,
      documents: store.getAll('brain_documents'),
    }).map(h => ({
      ...h,
      vectorScore: Number((h.similarity || 0).toFixed(4)),
      lexicalScore: Number((h.lexical_rank || 0).toFixed(4)),
    }));
  }

  // In modalità cloud interroga anche Supabase per includere chunk di PDF e vecchie chat (che non risiedono nello store locale)
  let cloudHits = [];
  if (cleanQuery && cloud.started && cloud.client && cloud.userId) {
    const rawCloudHits = await searchChunks({
      embedding: queryEmbedding,
      source: queryEmb?.source || 'openai',
      text: cleanQuery,
      domain: domain && domain !== 'all' ? domain : null,
      limit: limit * 2,
      threshold: 0.2,
    });
    cloudHits = filterMemoriesByPrivacy(rawCloudHits, perms).map(h => ({
      ...h,
      vectorScore: Number((h.similarity || 0).toFixed(4)),
      lexicalScore: Number((h.lexical_rank || 0).toFixed(4)),
    }));
  }

  const byId = new Map();
  for (const hit of [...cloudHits, ...localHits]) {
    if (!hit?.id) continue;
    const prev = byId.get(hit.id);
    if (!prev || (hit.score ?? hit.similarity ?? 0) > (prev.score ?? prev.similarity ?? 0)) {
      byId.set(hit.id, hit);
    }
  }

  const effectiveDomain = domain && domain !== 'all' ? domain : detectDomain(cleanQuery);
  const settings = store.getSettings();
  const reranked = cleanQuery
    ? rerankChunks(Array.from(byId.values()), {
        domain: effectiveDomain,
        graphTerms: expandedEntityLabels,
        today: todayIn(settings?.timezone || 'Europe/Rome'),
      })
    : Array.from(byId.values()).sort((a, b) => (b.score ?? b.similarity ?? 0) - (a.score ?? a.similarity ?? 0));

  const relevantMemories = reranked.slice(0, limit);

  // --- SINTESI COGNITIVA (Hybrid GraphRAG Context) ---
  const contextLines = [];
  if (activeFacts.length > 0) {
    contextLines.push(
      `📌 FATTI ATTIVI (Mem0 State):\n` +
        activeFacts.map(f => `- [${f.subject}] ${f.fact_key} = ${f.fact_value} (${f.category})`).join('\n')
    );
  }
  if (graphConnections.length > 0) {
    contextLines.push(
      `🕸️ CONNESSIONI KNOWLEDGE GRAPH (fino a 2 Hop):\n` +
        graphConnections
          .map(e => `- [${e.source_label}] ──(${e.relation_type})──> [${e.target_label}] (Hop ${e.hop}, peso ${e.weight})`)
          .join('\n')
    );
  }
  if (relevantMemories.length > 0) {
    contextLines.push(
      `📚 MEMORIE E FONTI SEMANTICHE RILEVANTI:\n` +
        relevantMemories
          .map(m => {
            const label = m.document_id
              ? `[Fonte documento: ${m.document_title || m.title || 'Documento'} • pezzo #${(m.chunk_index || 0) + 1}]`
              : `(${m.domain || 'general'}) ${m.title || 'Memoria'}`;
            return `- ${label}: ${m.content}`;
          })
          .join('\n')
    );
  }

  const synthesizedContext = contextLines.length > 0
    ? contextLines.join('\n\n')
    : 'Nessuna informazione specifica trovata nel Second Brain per questa query.';

  return {
    query: cleanQuery,
    relevantMemories,
    activeFacts,
    graphConnections,
    synthesizedContext,
    profile,
  };
}

/**
 * AUTO-SYNC CON IL GESTIONALE: Sincronizza un Cliente (stack, repo, URL, canone MRR) nel Second Brain
 */
export function syncClientToBrain(client) {
  if (!client || client.is_deleted || isSyncingEntity) return;
  isSyncingEntity = true;
  try {
    const clientName = client.company_name || `${client.first_name || ''} ${client.last_name || ''}`.trim();
    if (!clientName) return;

    // Nodo Cliente e relazione con Antonio
    upsertNode({
      label: clientName,
      node_type: 'client',
      properties: { client_id: client.id, email: client.email || '' },
    });

    upsertGraphRelationship({
      source: 'Antonio',
      source_type: 'person',
      target: clientName,
      target_type: 'client',
      relation_type: 'LAVORA_CON',
      evidence: 'Anagrafica Clienti Gestionale',
    });

    // Stack tecnologico -> Fatto Mem0 + Nodi Tecnologici nel Grafo
    if (client.stack && String(client.stack).trim()) {
      upsertFact({
        subject: clientName,
        fact_key: 'stack_principale',
        fact_value: String(client.stack).trim(),
        category: 'client_info',
      });

      const techs = String(client.stack)
        .split(',')
        .map(s => s.trim())
        .filter(Boolean);
      for (const tech of techs) {
        upsertGraphRelationship({
          source: clientName,
          source_type: 'client',
          target: tech,
          target_type: 'technology',
          relation_type: 'USA_TECNOLOGIA',
          evidence: `Stack dichiarato su scheda cliente ${clientName}`,
        });
      }
    }

    // Repository GitHub
    if (client.github_repo && String(client.github_repo).trim()) {
      upsertFact({
        subject: clientName,
        fact_key: 'github_repo',
        fact_value: String(client.github_repo).trim(),
        category: 'client_info',
      });
    }

    // URL Produzione e Staging
    if (client.production_url && String(client.production_url).trim()) {
      upsertFact({
        subject: clientName,
        fact_key: 'production_url',
        fact_value: String(client.production_url).trim(),
        category: 'client_info',
      });
    }
    if (client.staging_url && String(client.staging_url).trim()) {
      upsertFact({
        subject: clientName,
        fact_key: 'staging_url',
        fact_value: String(client.staging_url).trim(),
        category: 'client_info',
      });
    }

    // Calcolo MRR attivo dai contratti di manutenzione
    const contracts = Array.isArray(client.maintenance_contracts) ? client.maintenance_contracts : [];
    const activeContracts = contracts.filter(c => c.status === 'active');
    if (activeContracts.length > 0) {
      const mrr = activeContracts.reduce((sum, c) => {
        const val = Number(c.amount) || 0;
        if (c.frequency === 'annual') return sum + val / 12;
        if (c.frequency === 'quarterly') return sum + val / 3;
        return sum + val;
      }, 0);
      upsertFact({
        subject: clientName,
        fact_key: 'canone_mrr',
        fact_value: `${mrr.toFixed(2).replace(/\.00$/, '')}€/mese`,
        category: 'client_info',
      });
    }
  } finally {
    isSyncingEntity = false;
  }
}

/**
 * AUTO-SYNC CON IL GESTIONALE: Sincronizza un To-do completato o importante nel Second Brain
 */
export function syncTodoToBrain(todo) {
  if (!todo || todo.is_deleted || isSyncingEntity) return;
  if (!todo.is_completed && todo.priority !== 'urgente' && todo.priority !== 'alta') return;

  isSyncingEntity = true;
  try {
    const client = todo.client_id ? store.getById('clients', todo.client_id) : null;
    const subject = client
      ? client.company_name || `${client.first_name || ''} ${client.last_name || ''}`.trim()
      : 'Antonio';

    if (todo.is_completed) {
      upsertFact({
        subject,
        fact_key: 'ultimo_task_completato',
        fact_value: todo.title,
        category: 'status',
      });
    }
  } finally {
    isSyncingEntity = false;
  }
}

/**
 * AUTO-SYNC CON IL MODULO BODY: Sincronizza la riga giornaliera (Peso, Sonno, Kcal, Macro) nel Second Brain
 */
export function syncBodyDailyLogToBrain(dailyLog) {
  if (!dailyLog || dailyLog.is_deleted || isSyncingEntity) return;
  isSyncingEntity = true;
  try {
    if (Number(dailyLog.body_weight_kg) > 0) {
      upsertFact({
        subject: 'Antonio',
        fact_key: 'peso_corporeo',
        fact_value: `${Number(dailyLog.body_weight_kg).toFixed(1)} kg`,
        category: 'metric',
      });
      upsertNode({
        label: 'Peso Corporeo',
        node_type: 'biometric',
        properties: { latest_kg: Number(dailyLog.body_weight_kg), date: dailyLog.date },
      });
    }

    if (Number(dailyLog.sleep_hours) > 0) {
      upsertFact({
        subject: 'Antonio',
        fact_key: 'sonno_ore',
        fact_value: `${Number(dailyLog.sleep_hours)} h`,
        category: 'metric',
      });
      upsertNode({
        label: 'Sonno',
        node_type: 'biometric',
        properties: { latest_hours: Number(dailyLog.sleep_hours), date: dailyLog.date },
      });
    }

    if (Number(dailyLog.calories_kcal) > 0) {
      upsertFact({
        subject: 'Antonio',
        fact_key: 'apporto_calorico',
        fact_value: `${Number(dailyLog.calories_kcal)} kcal`,
        category: 'metric',
      });
    }

    if (Number(dailyLog.protein_g) > 0 || Number(dailyLog.carbs_g) > 0 || Number(dailyLog.fat_g) > 0) {
      const p = Number(dailyLog.protein_g) || 0;
      const c = Number(dailyLog.carbs_g) || 0;
      const f = Number(dailyLog.fat_g) || 0;
      upsertFact({
        subject: 'Antonio',
        fact_key: 'macronutrienti_giornalieri',
        fact_value: `Proteine ${p}g • Carboidrati ${c}g • Grassi ${f}g`,
        category: 'metric',
      });
    }
  } finally {
    isSyncingEntity = false;
  }
}

/**
 * AUTO-SYNC CON IL MODULO BODY: Sincronizza una cella d'allenamento (Esercizio, Carico, Serie, Varianti, Singolo Arto) nel Second Brain
 */
export function syncBodyWorkoutEntryToBrain(entry) {
  if (!entry || entry.is_deleted || !entry.raw_notation || isSyncingEntity) return;
  isSyncingEntity = true;
  try {
    const columns = store.getBodyColumns();
    const col = columns.find(c => c.id === entry.column_id);
    const colName = col ? col.name : 'Esercizio';
    const colSlug = (col?.slug || colName).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');

    const parsed = Array.isArray(entry.parsed_blocks) && entry.parsed_blocks.length > 0
      ? {
          blocks: entry.parsed_blocks,
          summary_label: entry.parsed_blocks.map(b => b.display_label).join(' + '),
        }
      : parseWorkoutNotation(entry.raw_notation, col?.category || 'pull');

    // Nodo esercizio e legame con Antonio
    upsertGraphRelationship({
      source: 'Antonio',
      source_type: 'person',
      target: colName,
      target_type: 'exercise',
      relation_type: 'PRATICA',
      evidence: `Sessione del ${entry.date}: ${entry.raw_notation}`,
    });

    // Fatto complessivo per la colonna esercizio
    upsertFact({
      subject: 'Allenamento',
      fact_key: colSlug,
      fact_value: parsed.summary_label || entry.raw_notation,
      category: 'metric',
    });

    // Fatti atomici per ciascun blocco/variante (es. Pull Up Standard, Stacchi Singolo Arto)
    for (const block of parsed.blocks || []) {
      const varSlug = (block.variant_name || 'standard').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
      const uniSlug = block.unilateral ? '_singolo_arto' : '';
      const key = `${colSlug}_${varSlug}${uniSlug}`;

      let valStr = '';
      if (block.type === 'cardio') {
        valStr = block.display_label || block.activity_name;
      } else {
        const loadPart = block.load_kg > 0 ? `${block.load_kg}kg ` : 'Corpo libero ';
        const setsPart = `(${(block.sets || []).join(', ')})`;
        const modePart = block.unilateral ? ' • Singolo Arto' : '';
        valStr = `${loadPart}${setsPart}${modePart}`;
      }

      upsertFact({
        subject: 'Allenamento',
        fact_key: key,
        fact_value: valStr.trim(),
        category: 'metric',
      });

      if (block.variant_name && block.variant_name !== 'Standard') {
        upsertGraphRelationship({
          source: colName,
          source_type: 'exercise',
          target: block.variant_name,
          target_type: 'exercise',
          relation_type: 'VARIANTE',
          evidence: `${colName}: ${valStr}`,
        });
      }
    }

    // Se sono presenti note tecniche o fastidi, crea relazione nel Knowledge Graph
    if (entry.feeling === 'dolore_fastidio' || (entry.detailed_notes && /dolore|fastidio|tensione|affaticamento/i.test(entry.detailed_notes))) {
      const issueLabel = entry.detailed_notes ? entry.detailed_notes.slice(0, 60) : `Fastidio in ${colName}`;
      upsertGraphRelationship({
        source: colName,
        source_type: 'exercise',
        target: issueLabel,
        target_type: 'issue',
        relation_type: 'CAUSA',
        evidence: `Rilevato il ${entry.date}`,
      });
    }
  } finally {
    isSyncingEntity = false;
  }
}

/**
 * Analisi Cognitiva Incrociata (Body + Second Brain):
 * Incrocia Sonno, Kcal/Macro, Peso e Progressioni negli esercizi per generare insight operativi
 */
export function analyzeBodyWithSecondBrain() {
  const columns = store.getBodyColumns();
  const dailyLogs = store.getAll('body_daily_logs');
  const workoutEntries = store.getAll('body_workout_entries');
  const trends = calculateBodyTrends(dailyLogs, workoutEntries, columns);

  const recoveryStatuses = columns.map(col => ({
    column: col,
    recovery: calculateColumnRecoveryStatus(col.id, workoutEntries, col.target_frequency_days || 3),
  }));

  const recommendedToday = recoveryStatuses
    .filter(r => r.recovery.isRecommendedToday)
    .map(r => `${r.column.name} (${r.recovery.shortBadge})`);

  const insights = [];

  if (trends.avgWeight7d !== null) {
    const deltaStr = trends.weightDelta7d > 0
      ? `+${trends.weightDelta7d} kg`
      : `${trends.weightDelta7d} kg`;
    insights.push(
      `⚖️ **Trend Peso Corporeo (Media Mobile 7gg):** **${trends.avgWeight7d} kg** (${deltaStr} rispetto alla settimana precedente).`
    );
  }

  if (trends.avgSleep7d !== null) {
    const sleepMsg = trends.avgSleep7d < 7
      ? `⚠️ Media sonno sotto le 7 ore (${trends.avgSleep7d} h): considera di gestire il buffer (RPE ≤ 8) sui fondamentali pesanti.`
      : `✅ Ottimo recupero neurale: media sonno di **${trends.avgSleep7d} h** negli ultimi 7 giorni.`;
    insights.push(`😴 **Sonno & Recupero:** ${sleepMsg}`);
  }

  if (trends.avgCalories7d !== null) {
    insights.push(
      `🍽️ **Bilancio Nutrizionale & Macro (Media 7gg):** **${trends.avgCalories7d} kcal/giorno** — Proteine: **${trends.avgProtein7d || 0}g**, Carboidrati: **${trends.avgCarbs7d || 0}g**, Grassi: **${trends.avgFat7d || 0}g**.`
    );
  }

  if (recommendedToday.length > 0) {
    insights.push(
      `🎯 **Focus Consigliato Oggi (Finestra 2-3+ giorni):** ${recommendedToday.join(' • ')}.`
    );
  }

  // Top PR / Progressioni recenti
  const prHighlights = [];
  for (const col of columns) {
    const prog = trends.exerciseProgressions[col.id];
    if (prog && prog.sessions_count > 0 && prog.latest_session) {
      prHighlights.push(
        `**${col.name}**: ultima sessione \`${prog.latest_session.raw_notation}\` (Picco carico: ${prog.max_load_kg} kg • Max rep: ${prog.max_total_reps} tot)`
      );
    }
  }
  if (prHighlights.length > 0) {
    insights.push(`📈 **Stato Progressioni Attive:** ${prHighlights.join(' | ')}.`);
  }

  return {
    trends,
    recoveryStatuses,
    recommendedToday,
    insights,
    summaryText: insights.join('\n'),
  };
}

import {
  handleEntityChangeForIndexing,
  reindexAllGestionaleEntities,
  flushEntityIndexQueue as rawFlushEntityIndexQueue,
  indexClientMemory,
  indexQuoteMemory,
  indexAppointmentMemory,
  indexBodyDayMemory,
  removeEntityMemory,
} from './brain-entity-indexer.js';

export async function flushEntityIndexQueue() {
  await rawFlushEntityIndexQueue();
  await flushFactEmbeddingQueue();
}

export {
  reindexAllGestionaleEntities,
  indexClientMemory,
  indexQuoteMemory,
  indexAppointmentMemory,
  indexBodyDayMemory,
  removeEntityMemory,
};

// Registra l'hook automatico sullo store per mantenere sincronizzati Clienti, Preventivi, Appuntamenti, To-do e Modulo Body col Second Brain
store.onEntityChange((collection, action, item) => {
  if (collection === '*') {
    factEmbedGen++;
    pendingFactEmbedIds.clear();
  }
  if (action !== 'delete' && collection !== '*') {
    if (collection === 'clients') {
      syncClientToBrain(item);
    } else if (collection === 'todos') {
      syncTodoToBrain(item);
    } else if (collection === 'body_daily_logs') {
      syncBodyDailyLogToBrain(item);
    } else if (collection === 'body_workout_entries') {
      syncBodyWorkoutEntryToBrain(item);
    }
  }
  handleEntityChangeForIndexing(collection, action, item);
});
