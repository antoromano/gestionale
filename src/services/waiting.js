// src/services/waiting.js
// Coda Persistente "Waiting" (`brain_waiting_items`):
// Gestisce approvazioni asincrone/batch (coda appunti, log raccolte con voci stimate,
// importazioni, raccolte emergenti, suggerimenti regole, azioni MCP).
// Nessuna raccolta o regola viene mai creata in silenzio senza approvazione esplicita dell'utente.

import { store } from './store.js';
import { applyAiResultToStore } from './ai.js';
import { upsertFact } from './brain.js';
import { getAssistantProfile, saveAssistantProfile } from './assistant-profile.js';
import {
  listFolders,
  createFolder,
  createCollection,
  createCollectionItem,
  importCollectionRowsBatch,
  commitResolvedCollectionDraft,
} from './collections.js';
import {
  dismissEmergentTheme,
  extractStructuredItemFromMemory,
} from './collection-discovery.js';

export const WAITING_KINDS = {
  batch_extraction: { label: 'Coda Appunti Batch', icon: '⚡', badge: 'badge-purple' },
  collection_import: { label: 'Importazione Raccolta', icon: '📥', badge: 'badge-blue' },
  collection_log: { label: 'Log Raccolta (Stima IA)', icon: '🗂️', badge: 'badge-green' },
  emergent_collection: { label: 'Nuova Raccolta Suggerita', icon: '✨', badge: 'badge-yellow' },
  rule_suggestion: { label: 'Regola Suggerita', icon: '📌', badge: 'badge-blue' },
  mcp_action: { label: 'Azione Esterna / MCP', icon: '🔌', badge: 'badge-gray' },
};

export const VALID_WAITING_KINDS = Object.keys(WAITING_KINDS);

export function listWaitingItems({ status = 'pending', kind = null } = {}) {
  return store.getAll('brain_waiting_items')
    .filter(item => {
      if (status && status !== 'all' && item.status !== status) return false;
      if (kind && item.kind !== kind) return false;
      return true;
    })
    .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
}

export function getPendingWaitingCount() {
  return store.getAll('brain_waiting_items').filter(i => i.status === 'pending').length;
}

export function createWaitingItem({ kind, title, summary = '', source = 'app', payload = {} } = {}) {
  if (!VALID_WAITING_KINDS.includes(kind)) {
    throw new Error(`Tipo Waiting non valido: "${kind}".`);
  }
  const cleanTitle = String(title || '').trim();
  if (!cleanTitle) throw new Error('Inserisci un titolo per la voce Waiting.');

  return store.create('brain_waiting_items', {
    kind,
    title: cleanTitle.slice(0, 160),
    summary: String(summary || '').trim(),
    source: String(source || 'app').trim() || 'app',
    payload: payload && typeof payload === 'object' ? payload : {},
    status: 'pending',
  });
}

/** Aggiorna parzialmente payload/summary prima dell'approvazione. */
export function updateWaitingItem(id, patch = {}) {
  const existing = store.getById('brain_waiting_items', id);
  if (!existing) return null;
  const next = {};
  if (patch.title !== undefined) next.title = String(patch.title || existing.title).trim();
  if (patch.summary !== undefined) next.summary = String(patch.summary || '').trim();
  if (patch.payload !== undefined && typeof patch.payload === 'object') {
    next.payload = { ...(existing.payload || {}), ...patch.payload };
  }
  return store.update('brain_waiting_items', id, next);
}

export function rejectWaitingItem(id) {
  const existing = store.getById('brain_waiting_items', id);
  if (!existing) return null;
  if (existing.kind === 'emergent_collection') {
    const p = existing.payload || {};
    dismissEmergentTheme([
      p.clusterSignature,
      p.themeKey,
      p.collectionConfig?.name,
    ].filter(Boolean));
  }
  return store.update('brain_waiting_items', id, { status: 'rejected' });
}

export function deleteWaitingItem(id) {
  return Boolean(store.update('brain_waiting_items', id, { is_deleted: true }));
}

/**
 * Salva l'esito strutturato di `processNoteQueueBatch` nella coda persistente `Waiting`
 * invece di perderlo in una modale volatile.
 */
export function enqueueBatchResultToWaiting(batchResult, { notes = [], source = 'app', markNotes = true } = {}) {
  if (!batchResult) throw new Error('Nessun risultato batch da accodare.');
  const noteIds = Array.isArray(batchResult.noteIds) && batchResult.noteIds.length > 0
    ? batchResult.noteIds
    : notes.map(n => n.id).filter(Boolean);
  const count = batchResult.notesCount || noteIds.length || notes.length || 1;

  const extraction = {
    summary: batchResult.summary || '',
    clients_to_create: batchResult.clients_to_create || [],
    todos: batchResult.todos || [],
    appointments: batchResult.appointments || [],
    body_log: batchResult.body_log || null,
    finance_transactions: batchResult.finance_transactions || [],
    trading_items: batchResult.trading_items || [],
  };

  const parts = [];
  if (extraction.body_log) parts.push('Diario Corpo');
  if (extraction.finance_transactions.length) parts.push(`${extraction.finance_transactions.length} movimenti`);
  if (extraction.trading_items.length) parts.push(`${extraction.trading_items.length} compravendita`);
  if (extraction.todos.length) parts.push(`${extraction.todos.length} to-do`);
  if (extraction.appointments.length) parts.push(`${extraction.appointments.length} eventi`);
  if (extraction.clients_to_create.length) parts.push(`${extraction.clients_to_create.length} clienti`);

  const item = createWaitingItem({
    kind: 'batch_extraction',
    title: `Elaborazione Coda (${count} ${count === 1 ? 'nota' : 'note'})`,
    summary: batchResult.summary || parts.join(' · ') || 'Estrazione batch pronta per la conferma',
    source,
    payload: {
      noteIds,
      notesCount: count,
      extraction,
    },
  });

  if (markNotes && noteIds.length > 0) {
    store.markNotesProcessed(noteIds);
  }

  return item;
}

/**
 * Sposta una bozza Lookup-First con voci stimate in `Waiting` per approvarla in seguito.
 */
export function enqueueCollectionDraftToWaiting(draft, { source = 'app' } = {}) {
  if (!draft?.collectionId) throw new Error('Bozza raccolta non valida.');
  return createWaitingItem({
    kind: 'collection_log',
    title: `${draft.collectionName || 'Raccolta'}: ${String(draft.rawText || '').slice(0, 60)}`,
    summary: draft.summary || `${(draft.matched || []).length} trovati · ${(draft.estimated || []).length} stimati da confermare`,
    source,
    payload: {
      draft,
    },
  });
}

/**
 * Approva una voce `Waiting` e applica transazionalmente l'azione verso la destinazione prevista.
 */
export async function approveWaitingItem(id, { overridePayload = null, saveNewItems = true } = {}) {
  const item = store.getById('brain_waiting_items', id);
  if (!item || item.is_deleted) throw new Error('Voce Waiting non trovata.');
  if (item.status !== 'pending') {
    throw new Error(`Questa voce è già in stato "${item.status}".`);
  }

  const payload = overridePayload ? { ...(item.payload || {}), ...overridePayload } : (item.payload || {});
  let appliedResult = null;

  if (item.kind === 'batch_extraction') {
    const extraction = payload.extraction || payload;
    appliedResult = applyAiResultToStore(extraction);
    if (Array.isArray(extraction.clients_to_create) && extraction.clients_to_create.length > 0 && payload.includeClients !== false) {
      let createdClients = 0;
      for (const c of extraction.clients_to_create) {
        store.create('clients', {
          type: 'company',
          company_name: c.company_name || 'Nuovo Cliente',
          contact_person: `${c.first_name || ''} ${c.last_name || ''}`.trim(),
          email: c.email || '',
          phone: c.phone || '',
          stack: c.stack || '',
          notes: c.notes || '',
        });
        createdClients++;
      }
      appliedResult.clientsCreated = createdClients;
    }
    if (Array.isArray(payload.noteIds) && payload.noteIds.length > 0) {
      store.markNotesProcessed(payload.noteIds);
    }
  } else if (item.kind === 'collection_log') {
    const draft = payload.draft || payload;
    appliedResult = await commitResolvedCollectionDraft(draft, { saveNewItems });
  } else if (item.kind === 'collection_import') {
    const col = payload.collectionId
      ? { id: payload.collectionId }
      : createCollection(payload.collectionConfig || {});
    const importRes = await importCollectionRowsBatch({
      collectionId: col.id,
      rows: payload.rows || [],
      schemaFields: payload.collectionConfig?.schema_fields,
      columnMapping: payload.columnMapping || {},
      titleColumn: payload.titleColumn || '',
      secondaryTitleColumn: payload.secondaryTitleColumn || null,
      tagsColumn: payload.tagsColumn || null,
    });
    appliedResult = { collection: col, importResult: importRes };
  } else if (item.kind === 'emergent_collection') {
    const cfg = { ...(payload.collectionConfig || payload) };
    // Se l'utente ha scelto una cartella (o ha accettato suggestedFolder), collega la raccolta all'albero
    if (!cfg.folder_id && payload.createSuggestedFolder && payload.suggestedFolder) {
      const existingFolder = listFolders().find(
        f => String(f.name || '').trim().toLowerCase() === String(payload.suggestedFolder).trim().toLowerCase(),
      );
      const folder = existingFolder || createFolder({ name: payload.suggestedFolder });
      cfg.folder_id = folder.id;
    }
    const col = createCollection(cfg);
    const memoryIds = Array.isArray(payload.memoryIds) ? payload.memoryIds : [];
    const migratedItems = [];
    for (const memId of memoryIds) {
      const mem = store.getById('brain_memories', memId);
      if (!mem || mem.is_deleted) continue;
      const structured = extractStructuredItemFromMemory(mem, col.schema_fields || []);
      const createdItem = await createCollectionItem(col.id, {
        title: structured.title,
        data: structured.data,
        tags: structured.tags,
      });
      migratedItems.push(createdItem);
      store.update('brain_memories', memId, { collection_migrated_id: col.id });
    }
    appliedResult = { collection: col, migratedCount: migratedItems.length, migratedItems };
  } else if (item.kind === 'rule_suggestion') {
    const rule = payload.rule || payload;
    if (rule.target === 'identity' && rule.fact_value) {
      const profile = getAssistantProfile();
      const cur = String(profile.identity_context || '').trim();
      const nextIdentity = cur ? `${cur}\n${rule.fact_value}` : rule.fact_value;
      saveAssistantProfile(
        { ...profile, identity_context: nextIdentity },
        { note: 'Aggiornamento identità approvato da Waiting' },
      );
      appliedResult = { kind: 'identity', identity_context: nextIdentity };
    } else {
      appliedResult = upsertFact({
        subject: rule.subject || 'Io',
        fact_key: rule.fact_key,
        fact_value: rule.fact_value,
        category: rule.category || 'rule',
      });
    }
  } else if (item.kind === 'mcp_action') {
    appliedResult = { approvedPayload: payload };
  }

  const updated = store.update('brain_waiting_items', id, {
    status: 'approved',
    payload,
  });

  return { item: updated, applied: appliedResult };
}
