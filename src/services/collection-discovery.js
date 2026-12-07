// src/services/collection-discovery.js
// Rilevatore di Raccolte Emergenti (es. "20 Ricette"):
//  • Ispeziona le memorie libere in `brain_memories` non ancora assegnate a una raccolta
//  • Raggruppa per similarità semantica dei vettori + coesione tag/dominio (soglia configurabile, default >= 10)
//  • Esclude temi già coperti da `brain_collections` o ignorati dall'utente (`dismissed_emergent_themes`)
//  • Chiama l'AI (tier `fast`) UNA sola volta su un campione di 5-8 estratti per proporre schema (max 10 campi)
//  • Crea una proposta in `Waiting` (`kind: 'emergent_collection'`) — MAI creazione silenziosa!

import { store } from './store.js';
import { aiGenerate, isAiConfigured } from './ai-client.js';
import { routeAiRequest } from './ai-router.js';
import { computeLocalEmbedding } from './brain.js';
import { cosine, tokenize } from './rag-core.js';
import {
  slugify,
  normalizeText,
  normalizeSchemaFields,
  validateBridgeConfig,
  parseNumericValue,
} from './collections-core.js';

export const DEFAULT_MIN_CLUSTER_SIZE = 10;
export const DEFAULT_MIN_SIMILARITY = 0.55;
export const MAX_EMERGENT_FIELDS = 10;

// ---------------------------------------------------------------------------
// Persistenza temi ignorati (dismissed) per non riproporre proposte rifiutate
// ---------------------------------------------------------------------------

export function getDismissedEmergentThemes() {
  const raw = store.getSettings()?.dismissed_emergent_themes;
  return Array.isArray(raw) ? raw.map(s => String(s || '').trim().toLowerCase()).filter(Boolean) : [];
}

export function dismissEmergentTheme(signatures = []) {
  const incoming = (Array.isArray(signatures) ? signatures : [signatures])
    .map(s => String(s || '').trim().toLowerCase())
    .filter(Boolean);
  if (incoming.length === 0) return getDismissedEmergentThemes();
  const merged = [...new Set([...getDismissedEmergentThemes(), ...incoming])];
  store.updateSettings({ dismissed_emergent_themes: merged });
  return merged;
}

export function clearDismissedEmergentThemes() {
  store.updateSettings({ dismissed_emergent_themes: [] });
}

// ---------------------------------------------------------------------------
// Clustering semantico sulle memorie libere
// ---------------------------------------------------------------------------

function getMemoryVector(mem) {
  if (Array.isArray(mem.embedding) && mem.embedding.length === 768) {
    return mem.embedding;
  }
  const text = `${mem.title || ''}\n${mem.content || ''}\n${(mem.tags || []).join(' ')}`;
  return computeLocalEmbedding(text);
}

function pairSimilarity(a, b) {
  const vecSim = cosine(a.vec, b.vec);
  let tagBonus = 0;
  if (a.tags.size > 0 && b.tags.size > 0) {
    let shared = 0;
    for (const t of a.tags) if (b.tags.has(t)) shared++;
    if (shared > 0) tagBonus = Math.min(0.18, 0.1 + (shared - 1) * 0.04);
  }
  const domBonus = a.domain && b.domain && a.domain === b.domain && a.domain !== 'personal' ? 0.06 : 0;
  return Math.min(1, vecSim + tagBonus + domBonus);
}

function buildClusterSignature(members) {
  const domainCounts = new Map();
  const tagCounts = new Map();
  const wordCounts = new Map();

  for (const m of members) {
    const dom = String(m.mem.domain || 'personal').toLowerCase();
    domainCounts.set(dom, (domainCounts.get(dom) || 0) + 1);
    for (const t of m.tags) {
      if (t.length >= 3 && t !== 'manual' && t !== 'telegram' && t !== 'web') {
        tagCounts.set(t, (tagCounts.get(t) || 0) + 1);
      }
    }
    for (const w of new Set(tokenize(`${m.mem.title || ''} ${m.mem.content || ''}`))) {
      if (w.length >= 4) wordCounts.set(w, (wordCounts.get(w) || 0) + 1);
    }
  }

  const dominantDomain = [...domainCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || 'personal';
  const topTags = [...tagCounts.entries()]
    .filter(([, count]) => count >= Math.max(2, Math.floor(members.length * 0.4)))
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([t]) => t);

  const topWords = [...wordCounts.entries()]
    .filter(([, count]) => count >= Math.max(3, Math.floor(members.length * 0.5)))
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([w]) => w);

  const themeKey = slugify(topTags[0] || topWords[0] || dominantDomain, dominantDomain);
  const signature = `${dominantDomain}::${themeKey}`;
  return { signature, dominantDomain, topTags, topWords, themeKey };
}

function isClusterCoveredByExisting(meta, existingCollections = []) {
  const sigTokens = new Set([meta.themeKey, ...meta.topTags, ...meta.topWords].map(normalizeText).filter(Boolean));
  for (const col of existingCollections) {
    if (!col || col.is_deleted) continue;
    const colName = normalizeText(col.name || '');
    const colSlug = normalizeText((col.slug || '').replace(/_/g, ' '));
    for (const tok of sigTokens) {
      if (tok.length >= 4 && (colName.includes(tok) || colSlug.includes(tok) || tok.includes(colName))) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Trova cluster maturi di memorie libere (`brain_memories` senza `document_id` e non già migrate).
 */
export function findEmergentClusters(
  memories = store.getAll('brain_memories'),
  {
    minClusterSize = DEFAULT_MIN_CLUSTER_SIZE,
    minSimilarity = DEFAULT_MIN_SIMILARITY,
    existingCollections = store.getAll('brain_collections'),
    dismissedThemes = getDismissedEmergentThemes(),
    pendingWaitingItems = store.getAll('brain_waiting_items').filter(w => w.status === 'pending' && w.kind === 'emergent_collection'),
  } = {},
) {
  const free = (Array.isArray(memories) ? memories : []).filter(m =>
    m
    && !m.is_deleted
    && !m.document_id
    && !m.collection_migrated_id
    && !m.extra?.collection_migrated_id
    && String(m.content || m.title || '').trim().length >= 8,
  );

  if (free.length < minClusterSize) return [];

  const nodes = free.map(mem => ({
    mem,
    vec: getMemoryVector(mem),
    domain: String(mem.domain || 'personal').toLowerCase(),
    tags: new Set((Array.isArray(mem.tags) ? mem.tags : []).map(t => normalizeText(t)).filter(Boolean)),
  }));

  // Calcola vicinato per ogni nodo
  const neighbors = nodes.map(() => []);
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      const sim = pairSimilarity(nodes[i], nodes[j]);
      if (sim >= minSimilarity) {
        neighbors[i].push({ idx: j, sim });
        neighbors[j].push({ idx: i, sim });
      }
    }
  }

  const assigned = new Set();
  const rawClusters = [];

  // Ordina i nodi per grado decrescente (centroidi più densi prima)
  const order = nodes
    .map((_, idx) => ({ idx, deg: neighbors[idx].length }))
    .sort((a, b) => b.deg - a.deg);

  for (const { idx } of order) {
    if (assigned.has(idx)) continue;
    const candidates = [idx, ...neighbors[idx].map(n => n.idx).filter(j => !assigned.has(j))];
    if (candidates.length < minClusterSize) continue;

    // Verifica coesione interna media del cluster
    let pairSum = 0;
    let pairCount = 0;
    for (let a = 0; a < candidates.length; a++) {
      for (let b = a + 1; b < candidates.length; b++) {
        pairSum += pairSimilarity(nodes[candidates[a]], nodes[candidates[b]]);
        pairCount++;
      }
    }
    const avgSim = pairCount > 0 ? pairSum / pairCount : 0;
    if (avgSim < minSimilarity * 0.9) continue;

    for (const cIdx of candidates) assigned.add(cIdx);
    const members = candidates.map(cIdx => nodes[cIdx]);
    const meta = buildClusterSignature(members);
    rawClusters.push({
      ...meta,
      cohesionScore: Number(avgSim.toFixed(3)),
      members: members.map(m => m.mem),
    });
  }

  const dismissedSet = new Set(dismissedThemes.map(s => String(s || '').toLowerCase()));
  const pendingSigs = new Set(
    pendingWaitingItems
      .map(w => String(w.payload?.clusterSignature || '').toLowerCase())
      .filter(Boolean),
  );

  return rawClusters.filter(cluster => {
    if (dismissedSet.has(cluster.signature.toLowerCase())) return false;
    if (dismissedSet.has(cluster.themeKey.toLowerCase())) return false;
    if (pendingSigs.has(cluster.signature.toLowerCase())) return false;
    if (isClusterCoveredByExisting(cluster, existingCollections)) return false;
    return true;
  });
}

// ---------------------------------------------------------------------------
// Proposta schema AI (1 chiamata su 5-8 estratti) + fallback euristico
// ---------------------------------------------------------------------------

export function buildHeuristicEmergentProposal(cluster) {
  const dom = cluster.dominantDomain || 'personal';
  const tags = cluster.topTags || [];
  const words = cluster.topWords || [];
  const joined = `${dom} ${tags.join(' ')} ${words.join(' ')}`.toLowerCase();

  if (dom === 'cucina' || /ricett|cottur|ingredient|piatt/.test(joined)) {
    return {
      name: 'Ricette',
      description: `Raccolta emersa da ${cluster.members.length} ricette salvate in Archivio.`,
      icon: '🍝',
      domain: 'cucina',
      suggestedFolder: 'Casa & Cucina',
      schema_fields: normalizeSchemaFields([
        { key: 'tempo_min', label: 'Tempo', type: 'number', unit: 'min', summaryMetric: true },
        { key: 'porzioni', label: 'Porzioni', type: 'number', unit: 'pz', summaryMetric: false },
        { key: 'calories_kcal', label: 'Calorie', type: 'number', unit: 'kcal', summaryMetric: true },
        { key: 'ingredienti', label: 'Ingredienti', type: 'list', searchable: true },
        { key: 'preparazione', label: 'Preparazione', type: 'text', searchable: true },
      ]).slice(0, MAX_EMERGENT_FIELDS),
      bridge_config: null,
    };
  }

  if (dom === 'auto' || /tagliand|officin|auto|vettur/.test(joined)) {
    return {
      name: 'Manutenzione Auto',
      description: `Raccolta emersa da ${cluster.members.length} note di manutenzione.`,
      icon: '🚗',
      domain: 'auto',
      suggestedFolder: 'Casa & Auto',
      schema_fields: normalizeSchemaFields([
        { key: 'data_intervento', label: 'Data', type: 'date' },
        { key: 'costo', label: 'Costo', type: 'number', unit: '€', summaryMetric: true },
        { key: 'km', label: 'Chilometri', type: 'number', unit: 'km' },
        { key: 'officina', label: 'Officina', type: 'text' },
        { key: 'note', label: 'Dettagli', type: 'text' },
      ]).slice(0, MAX_EMERGENT_FIELDS),
      bridge_config: null,
    };
  }

  const rawName = (tags[0] || words[0] || dom || 'Raccolta').replace(/^./, c => c.toUpperCase());
  return {
    name: rawName,
    description: `Raccolta tipizzata emersa da ${cluster.members.length} appunti simili in Archivio.`,
    icon: '🗂️',
    domain: dom,
    suggestedFolder: '',
    schema_fields: normalizeSchemaFields([
      { key: 'categoria', label: 'Categoria', type: 'text', searchable: true },
      { key: 'valore', label: 'Valore', type: 'number', summaryMetric: true },
      { key: 'dettagli', label: 'Dettagli', type: 'text', searchable: true },
    ]).slice(0, MAX_EMERGENT_FIELDS),
    bridge_config: null,
  };
}

export async function proposeEmergentCollectionSchema(
  cluster,
  { aiGenerateFn = null, fallbackToHeuristic = true } = {},
) {
  const heuristic = buildHeuristicEmergentProposal(cluster);
  const callAi = aiGenerateFn || aiGenerate;
  if (!aiGenerateFn && !isAiConfigured()) {
    return { ...heuristic, aiCalls: 0, source: 'heuristic' };
  }

  const samples = cluster.members.slice(0, 8).map(m => ({
    title: m.title || '',
    content: String(m.content || '').slice(0, 280),
    tags: m.tags || [],
    domain: m.domain || 'personal',
  }));

  const system = [
    'Sei un data architect per un gestionale personale.',
    'Hai rilevato un gruppo ricorrente di appunti simili nell\'Archivio dell\'utente (es. molte ricette, libri, interventi auto).',
    'Proponi UNA raccolta tipizzata chiara con al massimo 10 campi (tipi: text, number, date, boolean, select, tags, list).',
    'Restituisci SOLO JSON valido:',
    '{ "name": "Nome breve raccolta", "description": "Descrizione chiara", "icon": "emoji", "domain": "cucina|body|work|client|tech|finance|personal|auto|hobby|idea", "suggestedFolder": "Nome cartella suggerita (opz.)", "schema_fields": [{ "key": "snake_case", "label": "Etichetta", "type": "text|number|date|boolean|select|tags|list", "unit": "", "summaryMetric": false }], "bridge_config": null }',
  ].join('\n');

  const routingConfig = store.getSettings()?.ai_routing || null;
  const route = routeAiRequest({
    task: 'extract',
    question: `Schema raccolta emergente ${cluster.signature}`,
    manualTier: 'fast',
    routingConfig,
  });

  try {
    const res = await callAi({
      system,
      parts: [{ text: JSON.stringify({ count: cluster.members.length, samples }) }],
      temperature: 0.1,
      json: true,
      tier: route.tier,
      providerOrder: route.providerOrder,
      modelOverrides: route.modelOverrides,
      skipEdgeTrace: true,
    });
    const raw = res?.data && typeof res.data === 'object' ? res.data : {};
    const rawFields = Array.isArray(raw.schema_fields) && raw.schema_fields.length > 0
      ? raw.schema_fields
      : (Array.isArray(raw.fields) && raw.fields.length > 0 ? raw.fields : heuristic.schema_fields);
    const fields = normalizeSchemaFields(rawFields).slice(0, MAX_EMERGENT_FIELDS);
    return {
      name: String(raw.name || heuristic.name).trim().slice(0, 80),
      description: String(raw.description || heuristic.description).trim(),
      icon: String(raw.icon || heuristic.icon || '🗂️').trim() || '🗂️',
      domain: String(raw.domain || heuristic.domain || 'personal').trim() || 'personal',
      suggestedFolder: String(raw.suggestedFolder || heuristic.suggestedFolder || '').trim(),
      schema_fields: fields,
      bridge_config: validateBridgeConfig(raw.bridge_config, fields),
      aiCalls: 1,
      source: 'ai',
    };
  } catch (err) {
    if (fallbackToHeuristic) {
      return { ...heuristic, aiCalls: 0, source: 'heuristic' };
    }
    throw err;
  }
}

/**
 * Estrae deterministicamente i campi tipizzati di una memoria libera per la migrazione in `brain_collection_items`.
 */
export function extractStructuredItemFromMemory(memory, schemaFields = []) {
  const title = String(memory?.title || '').trim()
    || String(memory?.content || '').split(/[\n.!?:]/)[0].trim().slice(0, 80)
    || 'Elemento';
  const content = String(memory?.content || '').trim();
  const data = {};

  for (const field of schemaFields) {
    const k = field.key.toLowerCase();
    const u = String(field.unit || '').toLowerCase();
    if (field.type === 'number') {
      if (k.includes('tempo') || u === 'min') {
        const m = content.match(/(\d+(?:[.,]\d+)?)\s*(?:min|minuti)\b/i);
        if (m) data[field.key] = parseNumericValue(m[1]);
      } else if (k.includes('kcal') || k.includes('calor') || u === 'kcal') {
        const m = content.match(/(\d+(?:[.,]\d+)?)\s*kcal\b/i);
        if (m) data[field.key] = parseNumericValue(m[1]);
      } else if (k.includes('porzion')) {
        const m = content.match(/(\d+)\s*(?:porzion[ei]|persone)\b/i);
        if (m) data[field.key] = parseNumericValue(m[1]);
      } else if (k.includes('cost') || k.includes('prezz') || u === '€') {
        const m = content.match(/(\d+(?:[.,]\d+)?)\s*(?:€|euro)\b/i);
        if (m) data[field.key] = parseNumericValue(m[1]);
      } else if (k.includes('km') || u === 'km') {
        const m = content.match(/(\d+(?:[.,]\d+)?)\s*km\b/i);
        if (m) data[field.key] = parseNumericValue(m[1]);
      }
    } else if (field.type === 'list' && k.includes('ingredient')) {
      const m = content.match(/ingredienti\s*[:\-]\s*([^\n.]+)/i);
      if (m) {
        data[field.key] = m[1].split(/[,;]/).map(s => s.trim()).filter(Boolean);
      }
    } else if (field.type === 'date') {
      const m = content.match(/\b(\d{4}-\d{2}-\d{2})\b/);
      if (m) data[field.key] = m[1];
    } else if (field.type === 'text' && (k.includes('preparazion') || k.includes('dettagl') || k.includes('note'))) {
      data[field.key] = content.slice(0, 600);
    }
  }

  const tags = Array.isArray(memory?.tags) ? [...new Set(memory.tags.filter(Boolean))] : [];
  return {
    title,
    data,
    tags,
    search_text: `${title} ${content} ${tags.join(' ')}`.replace(/\s+/g, ' ').trim(),
  };
}

/**
 * Esegue la scansione completa delle memorie libere e crea proposte `emergent_collection` dentro `Waiting`.
 * Non crea MAI raccolte in silenzio!
 */
export async function discoverEmergentCollections({
  minClusterSize = DEFAULT_MIN_CLUSTER_SIZE,
  minSimilarity = DEFAULT_MIN_SIMILARITY,
  aiGenerateFn = null,
  fallbackToHeuristic = true,
  source = 'app',
} = {}) {
  const clusters = findEmergentClusters(store.getAll('brain_memories'), {
    minClusterSize,
    minSimilarity,
  });

  if (clusters.length === 0) {
    return { clustersFound: 0, proposalsCreated: 0, waitingItems: [], aiCalls: 0 };
  }

  const waitingItems = [];
  let totalAiCalls = 0;

  for (const cluster of clusters) {
    const proposal = await proposeEmergentCollectionSchema(cluster, {
      aiGenerateFn,
      fallbackToHeuristic,
    });
    totalAiCalls += proposal.aiCalls || 0;

    // Ricontrolla se il nome proposto dall'IA è già stato ignorato o esiste già
    const dismissed = new Set(getDismissedEmergentThemes());
    const nameSlug = slugify(proposal.name);
    if (dismissed.has(nameSlug) || dismissed.has(proposal.name.toLowerCase())) continue;

    const existingCols = store.getAll('brain_collections');
    if (existingCols.some(c => slugify(c.name) === nameSlug || c.slug === nameSlug)) continue;

    const item = store.create('brain_waiting_items', {
      kind: 'emergent_collection',
      title: `Nuova raccolta proposta: ${proposal.icon} ${proposal.name} (${cluster.members.length} appunti)`,
      summary: `Ho trovato ${cluster.members.length} appunti simili nell'Archivio. Vuoi trasformarli nella raccolta tipizzata "${proposal.name}"?`,
      source,
      status: 'pending',
      payload: {
        clusterSignature: cluster.signature,
        themeKey: cluster.themeKey,
        cohesionScore: cluster.cohesionScore,
        memoryIds: cluster.members.map(m => m.id),
        sampleTitles: cluster.members.slice(0, 6).map(m => m.title || String(m.content || '').slice(0, 50)),
        suggestedFolder: proposal.suggestedFolder || '',
        collectionConfig: {
          name: proposal.name,
          description: proposal.description,
          icon: proposal.icon,
          domain: proposal.domain,
          folder_id: null,
          schema_fields: proposal.schema_fields,
          bridge_config: proposal.bridge_config,
          lookup_enabled: true,
        },
      },
    });
    waitingItems.push(item);
  }

  return {
    clustersFound: clusters.length,
    proposalsCreated: waitingItems.length,
    waitingItems,
    aiCalls: totalAiCalls,
  };
}
