// src/services/collections.js
// Servizio applicativo "Raccolte Tipizzate ad Albero":
//  • Cartelle (brain_collection_folders, max 3 livelli) & Raccolte (brain_collections) → via store/cloud sync
//  • Elementi (brain_collection_items) & Log (brain_collection_logs):
//      - in modalità cloud: letture/scritture paginate e on-demand su Supabase (mai scaricati tutti in localStorage)
//      - in modalità locale/test: gestiti nello store in memoria
//  • Import Mapper CSV/TSV/JSON (1 chiamata AI sulle 20 righe campione, batch deterministico a 0 chiamate AI/riga)
//  • Router Lookup-First + 3 Ponti Sicuri con rollback/ricalcolo immediato

import { store } from './store.js';
import { cloud } from './cloud.js';
import { aiGenerate, isAiConfigured, GeminiError } from './ai-client.js';
import { routeAiRequest } from './ai-router.js';
import { generateId } from '../utils/id.js';
import { localTodayIso } from './finances.js';
import {
  MAX_FOLDER_DEPTH,
  BRIDGE_TYPES,
  slugify,
  canPlaceFolderUnder,
  buildCollectionTree,
  normalizeSchemaFields,
  validateBridgeConfig,
  coerceFieldValue,
  buildItemSearchText,
  parseTabularPreview,
  buildHeuristicSchemaProposal,
  buildSchemaProposalPrompt,
  mapRawRowToCollectionItem,
  parseCollectionInputEntries,
  matchCollectionItemLocal,
  computeScaleAndSumValues,
  computeFinanceBridgeRecord,
  computeAgendaBridgeRecord,
  computeCollectionSummary,
} from './collections-core.js';

export {
  MAX_FOLDER_DEPTH,
  BRIDGE_TYPES,
  parseTabularPreview,
  buildCollectionTree,
  computeCollectionSummary,
  canPlaceFolderUnder,
  normalizeSchemaFields,
  validateBridgeConfig,
  parseCollectionInputEntries,
};

export function isCloudCollectionsMode() {
  return Boolean(cloud.started && cloud.client && cloud.userId);
}

const fail = (error, what) => {
  throw new Error(`${what}: ${error?.message || error}`);
};

// ---------------------------------------------------------------------------
// 1. CARTELLE GERARCHICHE (MAX 3 LIVELLI)
// ---------------------------------------------------------------------------

export function listFolders() {
  return store.getAll('brain_collection_folders')
    .slice()
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0) || String(a.name || '').localeCompare(String(b.name || '')));
}

export function createFolder({ name, parent_id = null, icon = '📁' } = {}) {
  const cleanName = String(name || '').trim();
  if (!cleanName) throw new Error('Inserisci un nome per la cartella.');
  const folders = listFolders();
  const check = canPlaceFolderUnder(null, parent_id || null, folders);
  if (!check.ok) throw new Error(check.reason);

  const siblings = folders.filter(f => (f.parent_id || null) === (parent_id || null));
  return store.create('brain_collection_folders', {
    name: cleanName.slice(0, 80),
    parent_id: parent_id || null,
    icon: String(icon || '📁').trim() || '📁',
    position: siblings.length,
  });
}

export function updateFolder(folderId, patch = {}) {
  const existing = store.getById('brain_collection_folders', folderId);
  if (!existing) return null;
  const folders = listFolders();

  const next = {};
  if (patch.name !== undefined) {
    const cleanName = String(patch.name || '').trim();
    if (!cleanName) throw new Error('Il nome della cartella non può essere vuoto.');
    next.name = cleanName.slice(0, 80);
  }
  if (patch.icon !== undefined) next.icon = String(patch.icon || '📁').trim() || '📁';
  if (patch.position !== undefined) next.position = Number(patch.position) || 0;
  if (patch.parent_id !== undefined) {
    const targetParent = patch.parent_id || null;
    const check = canPlaceFolderUnder(folderId, targetParent, folders);
    if (!check.ok) throw new Error(check.reason);
    next.parent_id = targetParent;
  }

  return store.update('brain_collection_folders', folderId, next);
}

export function moveFolderOrder(folderId, direction) {
  const folder = store.getById('brain_collection_folders', folderId);
  if (!folder) return false;
  const siblings = listFolders().filter(f => (f.parent_id || null) === (folder.parent_id || null));
  const idx = siblings.findIndex(f => f.id === folderId);
  const target = idx + (direction < 0 ? -1 : 1);
  if (idx === -1 || target < 0 || target >= siblings.length) return false;
  const reordered = [...siblings];
  [reordered[idx], reordered[target]] = [reordered[target], reordered[idx]];
  store.runBatch(() => {
    reordered.forEach((f, i) => {
      if (f.position !== i) store.update('brain_collection_folders', f.id, { position: i });
    });
  });
  return true;
}

export function deleteFolder(folderId) {
  const folder = store.getById('brain_collection_folders', folderId);
  if (!folder) return false;
  const parentOfDeleted = folder.parent_id || null;
  const childFolders = listFolders().filter(f => f.parent_id === folderId);
  const childCols = listCollections().filter(c => c.folder_id === folderId);

  store.runBatch(() => {
    for (const cf of childFolders) {
      store.update('brain_collection_folders', cf.id, { parent_id: parentOfDeleted });
    }
    for (const col of childCols) {
      store.update('brain_collections', col.id, { folder_id: parentOfDeleted });
    }
    store.update('brain_collection_folders', folderId, { is_deleted: true });
  });
  return true;
}

// ---------------------------------------------------------------------------
// 2. RACCOLTE TIPIZZATE (CRUD)
// ---------------------------------------------------------------------------

export function listCollections() {
  return store.getAll('brain_collections')
    .slice()
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0) || String(a.name || '').localeCompare(String(b.name || '')));
}

export function getCollection(collectionId) {
  const col = store.getById('brain_collections', collectionId);
  return col && !col.is_deleted ? col : null;
}

export function getCollectionTree() {
  return buildCollectionTree(listFolders(), listCollections());
}

export function createCollection({
  name,
  description = '',
  icon = '🗂️',
  domain = 'personal',
  folder_id = null,
  schema_fields = [],
  bridge_config = null,
  lookup_enabled = true,
  slug = null,
} = {}) {
  const cleanName = String(name || '').trim();
  if (!cleanName) throw new Error('Inserisci un nome per la raccolta.');

  const normalizedFields = normalizeSchemaFields(schema_fields);
  const cleanBridge = validateBridgeConfig(bridge_config, normalizedFields);
  const existing = listCollections();

  let cleanSlug = slugify(slug || cleanName, 'raccolta');
  const usedSlugs = new Set(existing.map(c => c.slug));
  let suffix = 2;
  while (usedSlugs.has(cleanSlug)) {
    cleanSlug = `${slugify(slug || cleanName, 'raccolta')}_${suffix++}`;
  }

  return store.create('brain_collections', {
    folder_id: folder_id || null,
    slug: cleanSlug,
    name: cleanName.slice(0, 100),
    description: String(description || '').trim(),
    icon: String(icon || '🗂️').trim() || '🗂️',
    domain: String(domain || 'personal').trim() || 'personal',
    schema_fields: normalizedFields,
    bridge_config: cleanBridge,
    lookup_enabled: lookup_enabled !== false,
    position: existing.filter(c => (c.folder_id || null) === (folder_id || null)).length,
  });
}

export function updateCollection(collectionId, patch = {}) {
  const existing = getCollection(collectionId);
  if (!existing) return null;

  const nextFields = patch.schema_fields !== undefined
    ? normalizeSchemaFields(patch.schema_fields)
    : (existing.schema_fields || []);

  const next = {};
  if (patch.name !== undefined) {
    const cleanName = String(patch.name || '').trim();
    if (!cleanName) throw new Error('Il nome della raccolta non può essere vuoto.');
    next.name = cleanName.slice(0, 100);
  }
  if (patch.description !== undefined) next.description = String(patch.description || '').trim();
  if (patch.icon !== undefined) next.icon = String(patch.icon || '🗂️').trim() || '🗂️';
  if (patch.domain !== undefined) next.domain = String(patch.domain || 'personal').trim() || 'personal';
  if (patch.folder_id !== undefined) next.folder_id = patch.folder_id || null;
  if (patch.lookup_enabled !== undefined) next.lookup_enabled = Boolean(patch.lookup_enabled);
  if (patch.position !== undefined) next.position = Number(patch.position) || 0;
  if (patch.schema_fields !== undefined) next.schema_fields = nextFields;
  if (patch.bridge_config !== undefined) {
    next.bridge_config = patch.bridge_config ? validateBridgeConfig(patch.bridge_config, nextFields) : null;
  }

  return store.update('brain_collections', collectionId, next);
}

export function moveCollectionToFolder(collectionId, folderId) {
  if (folderId && !store.getById('brain_collection_folders', folderId)) {
    throw new Error('Cartella di destinazione non trovata.');
  }
  return updateCollection(collectionId, { folder_id: folderId || null });
}

export async function deleteCollection(collectionId) {
  const existing = getCollection(collectionId);
  if (!existing) return false;

  if (isCloudCollectionsMode()) {
    const { error } = await cloud.client.from('brain_collections').delete().eq('id', collectionId);
    if (error) fail(error, 'Eliminazione raccolta non riuscita');
    store.permanentDelete('brain_collections', collectionId);
    return true;
  }

  store.allowBulkDelete();
  store.runBatch(() => {
    for (const it of store.getAll('brain_collection_items', true).filter(i => i.collection_id === collectionId)) {
      store.permanentDelete('brain_collection_items', it.id);
    }
    store.permanentDelete('brain_collections', collectionId);
  });
  return true;
}

// ---------------------------------------------------------------------------
// 3. ELEMENTI RACCOLTA (PAGINATI ON-DEMAND IN CLOUD, STORE IN LOCALE/TEST)
// ---------------------------------------------------------------------------

/**
 * Legge gli elementi di una raccolta con paginazione, ricerca e ordinamento.
 * In cloud interroga Supabase on-demand (zero download in localStorage).
 */
export async function listCollectionItems(
  collectionId,
  { search = '', tag = '', sortBy = 'usage_count', sortDir = 'desc', page = 1, pageSize = 50 } = {},
) {
  const safePage = Math.max(1, Number(page) || 1);
  const safeSize = Math.min(200, Math.max(1, Number(pageSize) || 50));
  const from = (safePage - 1) * safeSize;
  const to = from + safeSize - 1;
  const cleanSearch = String(search || '').trim();
  const cleanTag = String(tag || '').trim();

  if (isCloudCollectionsMode()) {
    const dbSortCol = ['title', 'usage_count', 'created_at', 'updated_at', 'last_used_at'].includes(sortBy)
      ? sortBy
      : 'usage_count';
    let q = cloud.client
      .from('brain_collection_items')
      .select('id,collection_id,title,data,search_text,tags,usage_count,last_used_at,created_at,updated_at', { count: 'exact' })
      .eq('collection_id', collectionId)
      .eq('is_deleted', false);
    if (cleanSearch) {
      q = q.ilike('search_text', `%${cleanSearch}%`);
    }
    if (cleanTag) {
      q = q.contains('tags', [cleanTag]);
    }
    const { data, count, error } = await q
      .order(dbSortCol, { ascending: sortDir === 'asc' })
      .range(from, to);
    if (error) fail(error, 'Lettura elementi raccolta non riuscita');
    const items = data || [];
    return {
      items,
      total: typeof count === 'number' ? count : items.length,
      page: safePage,
      pageSize: safeSize,
    };
  }

  let list = store.getAll('brain_collection_items').filter(it => it.collection_id === collectionId);
  if (cleanSearch) {
    const low = cleanSearch.toLowerCase();
    list = list.filter(it =>
      String(it.title || '').toLowerCase().includes(low)
      || String(it.search_text || '').toLowerCase().includes(low),
    );
  }
  if (cleanTag) {
    list = list.filter(it => Array.isArray(it.tags) && it.tags.includes(cleanTag));
  }

  const dir = sortDir === 'asc' ? 1 : -1;
  list = list.slice().sort((a, b) => {
    if (sortBy === 'title') return String(a.title || '').localeCompare(String(b.title || '')) * dir;
    if (sortBy === 'usage_count') {
      return (((Number(a.usage_count) || 0) - (Number(b.usage_count) || 0)) * dir)
        || String(a.title || '').localeCompare(String(b.title || ''));
    }
    if (sortBy === 'created_at' || sortBy === 'updated_at' || sortBy === 'last_used_at') {
      return String(a[sortBy] || '').localeCompare(String(b[sortBy] || '')) * dir;
    }
    // Ordinamento per campo in `data`
    const va = a.data?.[sortBy];
    const vb = b.data?.[sortBy];
    if (typeof va === 'number' && typeof vb === 'number') return (va - vb) * dir;
    return String(va ?? '').localeCompare(String(vb ?? '')) * dir;
  });

  return {
    items: list.slice(from, from + safeSize),
    total: list.length,
    page: safePage,
    pageSize: safeSize,
  };
}

export async function getCollectionItemById(collectionId, itemId) {
  if (!itemId) return null;
  if (isCloudCollectionsMode()) {
    const { data, error } = await cloud.client
      .from('brain_collection_items')
      .select('id,collection_id,title,data,search_text,tags,usage_count,last_used_at,created_at,updated_at')
      .eq('id', itemId)
      .eq('is_deleted', false)
      .maybeSingle();
    if (error) return null;
    return data || null;
  }
  const found = store.getById('brain_collection_items', itemId);
  return found && !found.is_deleted && (!collectionId || found.collection_id === collectionId) ? found : null;
}

export async function getCollectionSummary(collectionId, { topN = 8 } = {}) {
  const collection = getCollection(collectionId);
  if (!collection) return null;

  if (isCloudCollectionsMode()) {
    const { data, count, error } = await cloud.client
      .from('brain_collection_items')
      .select('id,collection_id,title,data,tags,usage_count,last_used_at,created_at,updated_at', { count: 'exact' })
      .eq('collection_id', collectionId)
      .eq('is_deleted', false)
      .order('usage_count', { ascending: false })
      .limit(500);
    if (error) fail(error, 'Calcolo riepilogo raccolta non riuscito');
    return computeCollectionSummary(collection, data || [], {
      topN,
      totalCountOverride: typeof count === 'number' ? count : (data || []).length,
    });
  }

  const items = store.getAll('brain_collection_items').filter(i => i.collection_id === collectionId);
  return computeCollectionSummary(collection, items, { topN });
}

export async function createCollectionItem(collectionId, { title, data = {}, tags = [], usage_count = 0 } = {}) {
  const collection = getCollection(collectionId);
  if (!collection) throw new Error('Raccolta non trovata.');
  const cleanTitle = String(title || '').trim();
  if (!cleanTitle) throw new Error('Inserisci il titolo dell\'elemento.');

  const schemaFields = collection.schema_fields || [];
  const coercedData = {};
  for (const field of schemaFields) {
    if (data[field.key] !== undefined) {
      const v = coerceFieldValue(data[field.key], field);
      if (v !== null && v !== '') coercedData[field.key] = v;
    }
  }
  // Mantieni eventuali chiavi extra esplicite passate da import/AI se lo schema è vuoto
  if (schemaFields.length === 0) {
    Object.assign(coercedData, data);
  }

  const cleanTags = Array.isArray(tags)
    ? [...new Set(tags.map(t => String(t || '').trim()).filter(Boolean))]
    : String(tags || '').split(',').map(t => t.trim()).filter(Boolean);

  const row = {
    id: generateId(),
    collection_id: collectionId,
    title: cleanTitle.slice(0, 240),
    data: coercedData,
    search_text: buildItemSearchText(cleanTitle, coercedData, schemaFields, cleanTags),
    tags: cleanTags,
    usage_count: Number(usage_count) || 0,
    last_used_at: null,
    is_deleted: false,
  };

  if (isCloudCollectionsMode()) {
    const { data: inserted, error } = await cloud.client
      .from('brain_collection_items')
      .insert({ ...row, user_id: cloud.userId })
      .select()
      .single();
    if (error) fail(error, 'Creazione elemento non riuscita');
    return inserted || row;
  }

  return store.create('brain_collection_items', row);
}

export async function updateCollectionItem(collectionId, itemId, patch = {}) {
  const collection = getCollection(collectionId);
  const existing = await getCollectionItemById(collectionId, itemId);
  if (!existing) return null;

  const schemaFields = collection?.schema_fields || [];
  const nextTitle = patch.title !== undefined ? String(patch.title || '').trim() || existing.title : existing.title;
  let nextData = existing.data || {};
  if (patch.data !== undefined && typeof patch.data === 'object') {
    nextData = { ...nextData };
    for (const [k, rawVal] of Object.entries(patch.data)) {
      const field = schemaFields.find(f => f.key === k);
      const coerced = field ? coerceFieldValue(rawVal, field) : rawVal;
      if (coerced === null || coerced === '') delete nextData[k];
      else nextData[k] = coerced;
    }
  }
  const nextTags = patch.tags !== undefined
    ? (Array.isArray(patch.tags) ? patch.tags : String(patch.tags || '').split(',').map(s => s.trim()).filter(Boolean))
    : (existing.tags || []);

  const updatedFields = {
    title: nextTitle,
    data: nextData,
    tags: nextTags,
    search_text: buildItemSearchText(nextTitle, nextData, schemaFields, nextTags),
  };
  if (patch.usage_count !== undefined) updatedFields.usage_count = Number(patch.usage_count) || 0;
  if (patch.last_used_at !== undefined) updatedFields.last_used_at = patch.last_used_at;

  if (isCloudCollectionsMode()) {
    const { data: rows, error } = await cloud.client
      .from('brain_collection_items')
      .update(updatedFields)
      .eq('id', itemId)
      .select()
      .single();
    if (error) fail(error, 'Aggiornamento elemento non riuscito');
    return rows || { ...existing, ...updatedFields };
  }

  return store.update('brain_collection_items', itemId, updatedFields);
}

export async function deleteCollectionItem(collectionId, itemId) {
  if (isCloudCollectionsMode()) {
    const { error } = await cloud.client
      .from('brain_collection_items')
      .update({ is_deleted: true })
      .eq('id', itemId);
    if (error) fail(error, 'Eliminazione elemento non riuscita');
    return true;
  }
  return Boolean(store.update('brain_collection_items', itemId, { is_deleted: true }));
}

export async function searchCollectionItems(collectionId, queryText, { limit = 10, embedding = null, source = 'openai' } = {}) {
  const q = String(queryText || '').trim();
  if (!q) return [];

  if (isCloudCollectionsMode()) {
    const { data, error } = await cloud.client.rpc('search_collection_items_hybrid', {
      filter_collection_id: collectionId || null,
      query_text: q,
      query_embedding: embedding ? JSON.stringify(embedding) : null,
      filter_source: source || 'openai',
      match_count: limit,
      filter_user: null,
    });
    if (!error && Array.isArray(data)) return data;
    // Fallback ilike su Supabase se RPC non ancora presente
    const fallback = await listCollectionItems(collectionId, { search: q, page: 1, pageSize: limit });
    return fallback.items;
  }

  const items = store.getAll('brain_collection_items').filter(i => !collectionId || i.collection_id === collectionId);
  const res = matchCollectionItemLocal(q, items, { limit });
  return res.candidates.map(c => ({
    ...c.item,
    exact_match: c.exact,
    score: c.score,
  }));
}

// ---------------------------------------------------------------------------
// 4. IMPORT MAPPER CSV / TSV / JSON (1 CHIAMATA AI SUL CAMPIONE, BATCH 0€)
// ---------------------------------------------------------------------------

/**
 * Analizza le prime 15-20 righe campione con UNA sola chiamata AI (tier `fast`/`balanced`)
 * per proporre nome, dominio, schema_fields (max 12), mapping colonne e bridge_config.
 */
export async function proposeCollectionSchemaFromSample(
  preview,
  { fileName = '', aiGenerateFn = null, tier = 'fast', fallbackToHeuristicOnOffline = false } = {},
) {
  if (!preview || !Array.isArray(preview.headers) || preview.headers.length === 0) {
    throw new Error('Nessuna colonna valida trovata nel file.');
  }

  const heuristic = buildHeuristicSchemaProposal(preview, { fileName });
  const callAi = aiGenerateFn || aiGenerate;

  if (!aiGenerateFn && !isAiConfigured()) {
    if (fallbackToHeuristicOnOffline) {
      return { ...heuristic, aiCalls: 0, source: 'heuristic' };
    }
    throw new GeminiError('not_configured', 'L\'IA non è configurata: apri Impostazioni → Verifica IA oppure imposta lo schema manualmente.');
  }

  const { system, userText } = buildSchemaProposalPrompt(preview, { fileName });
  const routingConfig = store.getSettings()?.ai_routing || null;
  const route = routeAiRequest({
    task: 'extract',
    question: `Schema CSV ${fileName}`,
    manualTier: tier,
    routingConfig,
  });

  const res = await callAi({
    system,
    parts: [{ text: userText }],
    temperature: 0.05,
    json: true,
    tier: route.tier,
    providerOrder: route.providerOrder,
    modelOverrides: route.modelOverrides,
    skipEdgeTrace: true,
  });

  const raw = res?.data && typeof res.data === 'object' ? res.data : {};
  const schemaFields = normalizeSchemaFields(
    Array.isArray(raw.schema_fields) && raw.schema_fields.length > 0 ? raw.schema_fields : heuristic.schema_fields,
  );
  const columnMapping = raw.column_mapping && typeof raw.column_mapping === 'object' && Object.keys(raw.column_mapping).length > 0
    ? raw.column_mapping
    : heuristic.column_mapping;
  const bridgeConfig = validateBridgeConfig(
    raw.bridge_config !== undefined ? raw.bridge_config : heuristic.bridge_config,
    schemaFields,
  );

  return {
    name: String(raw.name || heuristic.name || 'Nuova Raccolta').trim().slice(0, 100),
    description: String(raw.description || heuristic.description || '').trim(),
    icon: String(raw.icon || heuristic.icon || '🗂️').trim() || '🗂️',
    domain: String(raw.domain || heuristic.domain || 'personal').trim() || 'personal',
    title_column: preview.headers.includes(raw.title_column) ? raw.title_column : heuristic.title_column,
    secondary_title_column: raw.secondary_title_column && preview.headers.includes(raw.secondary_title_column)
      ? raw.secondary_title_column
      : heuristic.secondary_title_column,
    tags_column: raw.tags_column && preview.headers.includes(raw.tags_column)
      ? raw.tags_column
      : heuristic.tags_column,
    schema_fields: schemaFields,
    column_mapping: columnMapping,
    bridge_config: bridgeConfig,
    aiCalls: 1,
    source: 'ai',
    model: res?.model || null,
    provider: res?.provider || null,
  };
}

/**
 * Importa migliaia di righe (es. 12.956+ alimenti MyFitnessPal) in batch deterministici
 * (250-500 righe per batch, 0 chiamate AI per riga, nessun embedding automatico di massa).
 */
export async function importCollectionRowsBatch({
  collectionId,
  rows = [],
  schemaFields = null,
  columnMapping = {},
  titleColumn = '',
  secondaryTitleColumn = null,
  tagsColumn = null,
  batchSize = 300,
  onProgress = null,
} = {}) {
  const collection = getCollection(collectionId);
  if (!collection) throw new Error('Raccolta di destinazione non trovata.');
  const fields = Array.isArray(schemaFields) && schemaFields.length > 0 ? schemaFields : (collection.schema_fields || []);
  const safeBatchSize = Math.min(500, Math.max(50, Number(batchSize) || 300));
  const total = Array.isArray(rows) ? rows.length : 0;

  let imported = 0;
  let skipped = 0;
  let batches = 0;
  const nowIso = new Date().toISOString();

  for (let offset = 0; offset < total; offset += safeBatchSize) {
    const slice = rows.slice(offset, offset + safeBatchSize);
    const prepared = [];

    for (const rawRow of slice) {
      const mapped = mapRawRowToCollectionItem(rawRow, {
        schemaFields: fields,
        columnMapping,
        titleColumn,
        secondaryTitleColumn,
        tagsColumn,
      });
      if (!mapped) {
        skipped++;
        continue;
      }
      prepared.push({
        id: generateId(),
        collection_id: collectionId,
        title: mapped.title,
        data: mapped.data,
        search_text: mapped.search_text,
        tags: mapped.tags,
        usage_count: 0,
        last_used_at: null,
        is_deleted: false,
        created_at: nowIso,
        updated_at: nowIso,
      });
    }

    if (prepared.length > 0) {
      if (isCloudCollectionsMode()) {
        const cloudRows = prepared.map(r => ({ ...r, user_id: cloud.userId }));
        const { error } = await cloud.client.from('brain_collection_items').insert(cloudRows);
        if (error) fail(error, `Import batch ${batches + 1} non riuscito`);
      } else {
        if (!Array.isArray(store.data.brain_collection_items)) store.data.brain_collection_items = [];
        store.runBatch(() => {
          for (const r of prepared) {
            store.data.brain_collection_items.push(r);
          }
          store._dirty = true;
        });
      }
      imported += prepared.length;
    }

    batches++;
    onProgress?.({
      processed: Math.min(offset + slice.length, total),
      imported,
      skipped,
      total,
      batches,
      percent: total > 0 ? Math.round((Math.min(offset + slice.length, total) / total) * 100) : 100,
    });
  }

  return {
    collectionId,
    total,
    imported,
    skipped,
    batches,
    aiCalls: 0,
  };
}

// ---------------------------------------------------------------------------
// 5. ESECUZIONE DEI 3 PONTI SICURI, LOG E ANNULLAMENTO/RICALCOLO
// ---------------------------------------------------------------------------

async function incrementItemUsage(collectionId, item) {
  if (!item?.id) return;
  const nextCount = (Number(item.usage_count) || 0) + 1;
  const nowIso = new Date().toISOString();
  if (isCloudCollectionsMode()) {
    await cloud.client
      .from('brain_collection_items')
      .update({ usage_count: nextCount, last_used_at: nowIso })
      .eq('id', item.id);
    return;
  }
  if (store.getById('brain_collection_items', item.id)) {
    store.update('brain_collection_items', item.id, { usage_count: nextCount, last_used_at: nowIso });
  }
}

async function saveCollectionLogRow(logRow) {
  if (isCloudCollectionsMode()) {
    const { data, error } = await cloud.client
      .from('brain_collection_logs')
      .insert({ ...logRow, user_id: cloud.userId })
      .select()
      .single();
    if (error) fail(error, 'Salvataggio log raccolta non riuscito');
    return data || logRow;
  }
  return store.create('brain_collection_logs', logRow);
}

function applyBodyDelta(logDate, delta = {}) {
  const existing = store.getAll('body_daily_logs').find(l => l.date === logDate) || null;
  const before = existing ? { ...existing } : null;
  const next = {
    date: logDate,
    calories_kcal: Math.max(0, Math.round((Number(existing?.calories_kcal) || 0) + (Number(delta.calories_kcal) || 0))),
    protein_g: Math.max(0, Math.round((Number(existing?.protein_g) || 0) + (Number(delta.protein_g) || 0))),
    carbs_g: Math.max(0, Math.round((Number(existing?.carbs_g) || 0) + (Number(delta.carbs_g) || 0))),
    fat_g: Math.max(0, Math.round((Number(existing?.fat_g) || 0) + (Number(delta.fat_g) || 0))),
  };
  const saved = store.upsertBodyDailyLog(next);
  return { before, after: saved };
}

/**
 * Registra l'utilizzo di un elemento di raccolta ed esegue il Ponte Sicuro configurato (se attivo).
 * Restituisce anche i dati per `undoCollectionLogAction` (tasto "Annulla").
 */
export async function logCollectionUsage({
  collectionId,
  itemId = null,
  item = null,
  quantity = 1,
  unit = '',
  logDate = localTodayIso(),
  rawInput = '',
  overrideData = {},
} = {}) {
  const collection = getCollection(collectionId);
  if (!collection) throw new Error('Raccolta non trovata.');
  const resolvedItem = item || (itemId ? await getCollectionItemById(collectionId, itemId) : null);
  if (!resolvedItem) throw new Error('Elemento della raccolta non trovato.');

  const dateStr = String(logDate || localTodayIso()).slice(0, 10);
  const bridge = collection.bridge_config;
  const qty = Number(quantity) > 0 ? Number(quantity) : 1;

  let targetTable = null;
  let targetRecordId = null;
  let targetRecord = null;
  let computedValues = {};
  let undoBodyBefore = null;

  if (bridge?.type === 'scale_and_sum_to_body') {
    const scaled = computeScaleAndSumValues(resolvedItem, qty, unit, bridge);
    computedValues = {
      title: resolvedItem.title,
      calories_kcal: scaled.calories_kcal,
      protein_g: scaled.protein_g,
      carbs_g: scaled.carbs_g,
      fat_g: scaled.fat_g,
      ratio: scaled.ratio,
      base_quantity: scaled.base_quantity,
      base_unit: scaled.base_unit,
    };
    const { before, after } = applyBodyDelta(dateStr, computedValues);
    undoBodyBefore = before;
    targetTable = 'body_daily_logs';
    targetRecordId = after?.id || null;
    targetRecord = after;
  } else if (bridge?.type === 'create_finance_transaction') {
    const txPayload = computeFinanceBridgeRecord(resolvedItem, overrideData, bridge, dateStr);
    const createdTx = store.create('finance_transactions', txPayload);
    computedValues = {
      title: resolvedItem.title,
      type: createdTx.type,
      amount: createdTx.amount,
      description: createdTx.description,
      category: createdTx.category,
    };
    targetTable = 'finance_transactions';
    targetRecordId = createdTx.id;
    targetRecord = createdTx;
  } else if (bridge?.type === 'create_todo_or_appointment') {
    const agenda = computeAgendaBridgeRecord(resolvedItem, overrideData, bridge, dateStr);
    const createdRec = store.create(agenda.target_table, agenda.record);
    computedValues = {
      title: resolvedItem.title,
      target_title: createdRec.title,
      due_date: createdRec.due_date || createdRec.start_time || null,
    };
    targetTable = agenda.target_table;
    targetRecordId = createdRec.id;
    targetRecord = createdRec;
  } else {
    computedValues = { title: resolvedItem.title, ...(resolvedItem.data || {}) };
  }

  const savedLog = await saveCollectionLogRow({
    id: generateId(),
    collection_id: collectionId,
    item_id: resolvedItem.id || null,
    log_date: dateStr,
    quantity: qty,
    unit: String(unit || '').trim(),
    computed_values: computedValues,
    target_table: targetTable,
    target_record_id: targetRecordId,
    raw_input: String(rawInput || resolvedItem.title || '').trim(),
    is_deleted: false,
  });

  await incrementItemUsage(collectionId, resolvedItem);

  return {
    log: savedLog,
    item: resolvedItem,
    computedValues,
    targetTable,
    targetRecord,
    undoToken: {
      logId: savedLog.id,
      logDate: dateStr,
      targetTable,
      targetRecordId,
      computedValues,
      undoBodyBefore,
    },
  };
}

export async function listCollectionLogsByDate(logDate, { targetTable = null, collectionId = null } = {}) {
  const dateStr = String(logDate || localTodayIso()).slice(0, 10);
  if (isCloudCollectionsMode()) {
    let q = cloud.client
      .from('brain_collection_logs')
      .select('*')
      .eq('log_date', dateStr)
      .eq('is_deleted', false);
    if (targetTable) q = q.eq('target_table', targetTable);
    if (collectionId) q = q.eq('collection_id', collectionId);
    const { data, error } = await q.order('created_at', { ascending: true });
    if (error) return [];
    return data || [];
  }
  return store.getAll('brain_collection_logs')
    .filter(l =>
      String(l.log_date || '').slice(0, 10) === dateStr
      && (!targetTable || l.target_table === targetTable)
      && (!collectionId || l.collection_id === collectionId),
    )
    .sort((a, b) => String(a.created_at || '').localeCompare(String(b.created_at || '')));
}

async function getCollectionLogById(logId) {
  if (!logId) return null;
  if (isCloudCollectionsMode()) {
    const { data, error } = await cloud.client
      .from('brain_collection_logs')
      .select('*')
      .eq('id', logId)
      .eq('is_deleted', false)
      .maybeSingle();
    if (error) return null;
    return data || null;
  }
  const found = store.getById('brain_collection_logs', logId);
  return found && !found.is_deleted ? found : null;
}

/**
 * Modifica quantità/unità di un log esistente e ricalcola immediatamente i totali su `body_daily_logs`.
 */
export async function updateCollectionLog(logId, { quantity, unit } = {}) {
  const log = await getCollectionLogById(logId);
  if (!log) return null;
  const qty = Number(quantity) > 0 ? Number(quantity) : Number(log.quantity) || 1;
  const nextUnit = unit !== undefined ? String(unit || '').trim() : (log.unit || '');

  const collection = log.collection_id ? getCollection(log.collection_id) : null;
  const item = log.item_id ? await getCollectionItemById(log.collection_id, log.item_id) : null;
  const oldCv = log.computed_values || {};
  let newCv = { ...oldCv };

  if (log.target_table === 'body_daily_logs') {
    if (item && collection?.bridge_config?.type === 'scale_and_sum_to_body') {
      const scaled = computeScaleAndSumValues(item, qty, nextUnit, collection.bridge_config);
      newCv = {
        ...oldCv,
        calories_kcal: scaled.calories_kcal,
        protein_g: scaled.protein_g,
        carbs_g: scaled.carbs_g,
        fat_g: scaled.fat_g,
        ratio: scaled.ratio,
      };
    } else if (Number(log.quantity) > 0) {
      // Scala proporzionalmente se l'elemento originale non esiste più
      const factor = qty / Number(log.quantity);
      newCv = {
        ...oldCv,
        calories_kcal: Math.round((Number(oldCv.calories_kcal) || 0) * factor),
        protein_g: Math.round((Number(oldCv.protein_g) || 0) * factor),
        carbs_g: Math.round((Number(oldCv.carbs_g) || 0) * factor),
        fat_g: Math.round((Number(oldCv.fat_g) || 0) * factor),
      };
    }

    applyBodyDelta(String(log.log_date).slice(0, 10), {
      calories_kcal: (newCv.calories_kcal || 0) - (Number(oldCv.calories_kcal) || 0),
      protein_g: (newCv.protein_g || 0) - (Number(oldCv.protein_g) || 0),
      carbs_g: (newCv.carbs_g || 0) - (Number(oldCv.carbs_g) || 0),
      fat_g: (newCv.fat_g || 0) - (Number(oldCv.fat_g) || 0),
    });
  }

  const patch = { quantity: qty, unit: nextUnit, computed_values: newCv };
  if (isCloudCollectionsMode()) {
    const { data, error } = await cloud.client
      .from('brain_collection_logs')
      .update(patch)
      .eq('id', logId)
      .select()
      .single();
    if (error) fail(error, 'Aggiornamento log non riuscito');
    return data || { ...log, ...patch };
  }
  return store.update('brain_collection_logs', logId, patch);
}

/**
 * Elimina una singola voce loggata e ricalcola/annulla immediatamente il record di destinazione.
 */
export async function deleteCollectionLog(logId) {
  const log = await getCollectionLogById(logId);
  if (!log) return false;

  if (log.target_table === 'body_daily_logs') {
    const oldCv = log.computed_values || {};
    applyBodyDelta(String(log.log_date).slice(0, 10), {
      calories_kcal: -(Number(oldCv.calories_kcal) || 0),
      protein_g: -(Number(oldCv.protein_g) || 0),
      carbs_g: -(Number(oldCv.carbs_g) || 0),
      fat_g: -(Number(oldCv.fat_g) || 0),
    });
  } else if (log.target_table && log.target_record_id) {
    store.permanentDelete(log.target_table, log.target_record_id);
  }

  if (isCloudCollectionsMode()) {
    const { error } = await cloud.client
      .from('brain_collection_logs')
      .update({ is_deleted: true })
      .eq('id', logId);
    if (error) fail(error, 'Eliminazione log non riuscita');
    return true;
  }
  return Boolean(store.update('brain_collection_logs', logId, { is_deleted: true }));
}

/** Annulla una o più azioni appena loggate (tasto "Annulla" nel toast). */
export async function undoCollectionLogActions(undoTokens = []) {
  const list = Array.isArray(undoTokens) ? undoTokens : [undoTokens];
  let undone = 0;
  for (const token of [...list].reverse()) {
    if (!token?.logId) continue;
    if (token.targetTable === 'body_daily_logs') {
      await deleteCollectionLog(token.logId);
      // Se prima del primo log del giorno non esisteva alcun daily log e ora tutto è a 0, ripulisci
      if (token.undoBodyBefore === null) {
        const cur = store.getAll('body_daily_logs').find(l => l.date === token.logDate);
        if (cur && !cur.calories_kcal && !cur.protein_g && !cur.carbs_g && !cur.fat_g && !cur.body_weight_kg && !cur.sleep_hours) {
          store.deleteBodyDailyLog(token.logDate);
        }
      }
      undone++;
    } else {
      await deleteCollectionLog(token.logId);
      undone++;
    }
  }
  return undone;
}

// ---------------------------------------------------------------------------
// 6. ROUTER LOOKUP-FIRST (0€ SE TUTTO MATCHATO, AI SOLO SUGLI SCONOSCIUTI)
// ---------------------------------------------------------------------------

function formatLogTotalsSummary(entries = [], bridgeType = null) {
  if (bridgeType === 'scale_and_sum_to_body') {
    const tot = entries.reduce((acc, e) => ({
      kcal: acc.kcal + (Number(e.computedValues?.calories_kcal) || 0),
      p: acc.p + (Number(e.computedValues?.protein_g) || 0),
      c: acc.c + (Number(e.computedValues?.carbs_g) || 0),
      f: acc.f + (Number(e.computedValues?.fat_g) || 0),
    }), { kcal: 0, p: 0, c: 0, f: 0 });
    return `${entries.length} ${entries.length === 1 ? 'voce' : 'voci'} · ${tot.kcal} kcal (P:${tot.p}g C:${tot.c}g G:${tot.f}g)`;
  }
  return entries.map(e => e.item?.title || e.title).filter(Boolean).join(', ');
}

/**
 * Router Lookup-First:
 *  1) Estrae voci, quantità e unità in codice puro.
 *  2) Cerca ciascuna voce nella raccolta (esatto normalizzato → FTS/fuzzy → usage_count DESC).
 *  3) Se TUTTE le voci hanno match ad alta confidenza → 0 chiamate AI, 0€, salva subito (se autoSaveWhenAllMatched=true).
 *  4) Se ci sono voci sconosciute/ambigue → chiama l'AI (`fast`) SOLO per stimare quelle voci e ritorna una bozza
 *     da confermare (`Conferma`, `Modifica`, o `Sposta in Waiting`), proponendo di salvare i nuovi item nella raccolta.
 */
export async function resolveCollectionInput({
  collectionId,
  rawText,
  logDate = localTodayIso(),
  aiGenerateFn = null,
  autoSaveWhenAllMatched = true,
} = {}) {
  const collection = getCollection(collectionId);
  if (!collection) throw new Error('Raccolta non trovata.');

  const entries = parseCollectionInputEntries(rawText);
  if (entries.length === 0) {
    throw new Error('Scrivi almeno un elemento (es. "250g riso basmati, 200ml latte").');
  }

  const dateStr = String(logDate || localTodayIso()).slice(0, 10);
  const matched = [];
  const unknown = [];

  for (const entry of entries) {
    const candidates = await searchCollectionItems(collectionId, entry.name, { limit: 8 });
    const evalMatch = matchCollectionItemLocal(entry.name, candidates, { limit: 5 });

    if (evalMatch.confidence === 'high' && evalMatch.best?.item) {
      matched.push({
        entry,
        item: evalMatch.best.item,
        score: evalMatch.best.score,
        exact: evalMatch.best.exact,
      });
    } else {
      unknown.push({
        entry,
        candidates: evalMatch.candidates.map(c => c.item),
      });
    }
  }

  // CASO A: 100% DETERMINISTICO — ZERO CHIAMATE AI
  if (unknown.length === 0) {
    const logs = [];
    const undoTokens = [];
    if (autoSaveWhenAllMatched) {
      for (const m of matched) {
        const res = await logCollectionUsage({
          collectionId,
          item: m.item,
          quantity: m.entry.quantity,
          unit: m.entry.unit,
          logDate: dateStr,
          rawInput: m.entry.raw,
        });
        logs.push(res);
        undoTokens.push(res.undoToken);
      }
    }
    const summary = formatLogTotalsSummary(logs, collection.bridge_config?.type);
    return {
      status: autoSaveWhenAllMatched ? 'saved' : 'matched_ready',
      aiCalls: 0,
      estimatedCostEur: 0,
      collectionId,
      collectionName: collection.name,
      logDate: dateStr,
      rawText,
      matched,
      estimated: [],
      proposedNewItems: [],
      logs,
      undoTokens,
      summary,
    };
  }

  // CASO B: VOCI SCONOSCIUTE/AMBIGUE → AI (`fast`) SOLO SU QUELLE VOCI
  const callAi = aiGenerateFn || aiGenerate;
  if (!aiGenerateFn && !isAiConfigured()) {
    throw new GeminiError(
      'not_configured',
      `Voci non trovate in "${collection.name}": ${unknown.map(u => u.entry.name).join(', ')}. Configura l'IA o aggiungile manualmente.`,
    );
  }

  const schemaDesc = (collection.schema_fields || []).map(f => ({
    key: f.key,
    label: f.label,
    type: f.type,
    unit: f.unit || '',
  }));
  const baseQty = collection.bridge_config?.base_quantity || 100;
  const baseUnit = collection.bridge_config?.base_unit || 'g';

  const system = [
    `Sei un assistente preciso per la raccolta tipizzata "${collection.name}" (dominio: ${collection.domain}).`,
    `Stima SOLO le voci mancanti richieste dall'utente, compilando i campi dello schema per quantità base di ${baseQty} ${baseUnit} (se è una raccolta alimentare) oppure per singola unità.`,
    'Restituisci SOLO JSON valido:',
    '{ "estimated_items": [{ "query_name": "nome richiesto", "title": "Nome pulito normalizzato", "data": { ...campi dello schema... }, "tags": ["..."], "note": "eventuale nota di stima" }] }',
  ].join('\n');

  const userText = JSON.stringify({
    collection: collection.name,
    bridge_type: collection.bridge_config?.type || null,
    base_quantity: baseQty,
    base_unit: baseUnit,
    schema_fields: schemaDesc,
    missing_entries: unknown.map(u => ({
      raw: u.entry.raw,
      query_name: u.entry.name,
      quantity: u.entry.quantity,
      unit: u.entry.unit,
    })),
  });

  const routingConfig = store.getSettings()?.ai_routing || null;
  const route = routeAiRequest({
    task: 'extract',
    question: rawText,
    manualTier: 'fast',
    routingConfig,
  });

  const aiRes = await callAi({
    system,
    parts: [{ text: userText }],
    temperature: 0.1,
    json: true,
    tier: route.tier,
    providerOrder: route.providerOrder,
    modelOverrides: route.modelOverrides,
    skipEdgeTrace: true,
  });

  const rawEstimated = Array.isArray(aiRes?.data?.estimated_items) ? aiRes.data.estimated_items : [];
  const estimated = unknown.map((u, idx) => {
    const found = rawEstimated.find(
      e => String(e?.query_name || '').trim().toLowerCase() === u.entry.name.toLowerCase(),
    ) || rawEstimated[idx] || {};
    const title = String(found.title || u.entry.name).trim();
    const data = found.data && typeof found.data === 'object' ? found.data : {};
    const tags = Array.isArray(found.tags) ? found.tags.map(String) : [];
    const previewItem = {
      id: null,
      title,
      data,
      tags,
    };
    const previewComputed = collection.bridge_config?.type === 'scale_and_sum_to_body'
      ? computeScaleAndSumValues(previewItem, u.entry.quantity, u.entry.unit, collection.bridge_config)
      : null;

    return {
      entry: u.entry,
      proposedItem: previewItem,
      note: String(found.note || 'Stimato da IA'),
      computedValues: previewComputed,
      saveToCollection: true,
      candidates: u.candidates,
    };
  });

  const matchedPreview = matched.map(m => ({
    ...m,
    computedValues: collection.bridge_config?.type === 'scale_and_sum_to_body'
      ? computeScaleAndSumValues(m.item, m.entry.quantity, m.entry.unit, collection.bridge_config)
      : null,
  }));

  return {
    status: 'needs_confirmation',
    aiCalls: 1,
    provider: aiRes?.provider || null,
    model: aiRes?.model || null,
    collectionId,
    collectionName: collection.name,
    logDate: dateStr,
    rawText,
    matched: matchedPreview,
    estimated,
    proposedNewItems: estimated.map(e => e.proposedItem),
    logs: [],
    undoTokens: [],
    summary: `${matched.length} trovati in archivio · ${estimated.length} stimati da IA (richiede conferma)`,
  };
}

/**
 * Applica una bozza `needs_confirmation` (dopo conferma nel pop-up o approvazione in Waiting).
 * Se `saveNewItems = true`, salva gli item stimati nella raccolta così dalla volta dopo diventano deterministici (0€).
 */
export async function commitResolvedCollectionDraft(draft, { saveNewItems = true } = {}) {
  if (!draft?.collectionId) throw new Error('Bozza raccolta non valida.');
  const collection = getCollection(draft.collectionId);
  if (!collection) throw new Error('Raccolta non trovata.');

  const logs = [];
  const undoTokens = [];
  const createdItems = [];

  for (const m of draft.matched || []) {
    if (!m?.item) continue;
    const res = await logCollectionUsage({
      collectionId: draft.collectionId,
      item: m.item,
      quantity: m.entry?.quantity ?? 1,
      unit: m.entry?.unit || '',
      logDate: draft.logDate,
      rawInput: m.entry?.raw || m.item.title,
    });
    logs.push(res);
    undoTokens.push(res.undoToken);
  }

  for (const est of draft.estimated || []) {
    if (!est?.proposedItem) continue;
    const shouldSave = saveNewItems && est.saveToCollection !== false;
    let itemToUse = est.proposedItem;
    if (shouldSave) {
      itemToUse = await createCollectionItem(draft.collectionId, {
        title: est.proposedItem.title,
        data: est.proposedItem.data || {},
        tags: est.proposedItem.tags || [],
      });
      createdItems.push(itemToUse);
    }
    const res = await logCollectionUsage({
      collectionId: draft.collectionId,
      item: itemToUse,
      quantity: est.entry?.quantity ?? 1,
      unit: est.entry?.unit || '',
      logDate: draft.logDate,
      rawInput: est.entry?.raw || itemToUse.title,
    });
    logs.push(res);
    undoTokens.push(res.undoToken);
  }

  return {
    status: 'saved',
    collectionId: draft.collectionId,
    logDate: draft.logDate,
    logs,
    undoTokens,
    createdItems,
    summary: formatLogTotalsSummary(logs, collection.bridge_config?.type),
  };
}
