// src/services/brain-entity-indexer.js
// Indicizzazione semantica idempotente dei record del gestionale in `brain_memories`:
// - Schede clienti (`source_type = 'client'`, `source_id = client.id`)
// - Preventivi e lavori (`source_type = 'quote'`, `source_id = quote.id`)
// - Appuntamenti rilevanti (`source_type = 'appointment'`, `source_id = appointment.id`)
// - Sessioni Body compattate per giorno (`source_type = 'body_log'`, `source_id = body_day_<YYYY-MM-DD>`)
//
// Regole:
// 1. Upsert deterministico per `(source_type, source_id)` senza creare duplicati; salta l'embedding se il testo non cambia.
// 2. Cancellazione / `is_deleted: true` rimuove subito la rispettiva memoria da `brain_memories`.
// 3. Debounce automatico sugli eventi live di digitazione (`store.onEntityChange`), azzerato su `store.clearAll()`.
// 4. Privacy finanziaria: `finance_transactions` e `trading_items` NON vengono mai auto-indicizzati in `brain_memories`.

import { store } from './store.js';
import { cloud } from './cloud.js';
import { getSupabase } from './supabase.js';
import { recordTrace } from './ai-trace.js';
import { generateEmbeddingDetailed, syncClientToBrain, syncBodyDailyLogToBrain, syncBodyWorkoutEntryToBrain } from './brain.js';

export const ENTITY_SOURCE_TYPES = new Set(['client', 'quote', 'appointment', 'body_log']);

let debounceMs = 300;
let generation = 0;
const pendingTimers = new Map();
const inFlightTasks = new Set();

export function setEntityIndexDebounceMs(ms = 300) {
  debounceMs = Math.max(0, Number(ms) || 0);
}

export function clearPendingEntityIndexQueue() {
  generation++;
  for (const timer of pendingTimers.values()) clearTimeout(timer.handle);
  pendingTimers.clear();
}

export async function flushEntityIndexQueue() {
  const queued = [...pendingTimers.entries()];
  pendingTimers.clear();
  for (const [, entry] of queued) {
    clearTimeout(entry.handle);
    const p = Promise.resolve().then(() => entry.run()).finally(() => inFlightTasks.delete(p));
    inFlightTasks.add(p);
  }
  while (inFlightTasks.size > 0) {
    await Promise.allSettled([...inFlightTasks]);
  }
}

// ---------------------------------------------------------------------------
// Formattatori puri (record -> descrittore memoria)
// ---------------------------------------------------------------------------

const toIsoDate = (raw, fallbackIso = null) => {
  if (!raw) return fallbackIso || new Date().toISOString();
  const s = String(raw).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return `${s}T12:00:00.000Z`;
  const ms = Date.parse(s);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : (fallbackIso || new Date().toISOString());
};

const eur = (v) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return `${n.toLocaleString('it-IT', { maximumFractionDigits: 2 })} €`;
};

const clientDisplayName = (client) => {
  if (!client) return '';
  return String(client.company_name || `${client.first_name || ''} ${client.last_name || ''}`.trim() || '').trim();
};

export function formatClientMemory(client) {
  if (!client || client.is_deleted || !client.id) return null;
  const name = clientDisplayName(client);
  if (!name) return null;

  const lines = [`Cliente: ${name} (${(client.type === 'person' || client.type === 'individual') ? 'Privato / Professionista' : 'Azienda'})`];
  const fullName = `${client.first_name || ''} ${client.last_name || ''}`.trim();
  if (client.company_name && fullName) lines.push(`Referente: ${fullName}`);
  if (client.contact_person) lines.push(`Contatto operativo: ${client.contact_person}`);

  const contacts = [
    client.email ? `email ${client.email}` : '',
    client.phone ? `tel ${client.phone}` : '',
    client.city ? `città ${client.city}` : '',
    client.vat_number ? `P.IVA ${client.vat_number}` : '',
    client.pec ? `PEC ${client.pec}` : '',
  ].filter(Boolean);
  if (contacts.length > 0) lines.push(` Riferimenti: ${contacts.join(' · ')}`.trim());

  if (client.stack) lines.push(`Stack tecnologico: ${client.stack}`);
  const urls = [
    client.production_url ? `produzione ${client.production_url}` : '',
    client.staging_url ? `staging ${client.staging_url}` : '',
    client.github_repo ? `repo ${client.github_repo}` : '',
  ].filter(Boolean);
  if (urls.length > 0) lines.push(`Ambienti: ${urls.join(' · ')}`);

  const contracts = Array.isArray(client.maintenance_contracts) ? client.maintenance_contracts : [];
  if (contracts.length > 0) {
    const contractLines = contracts.map(c => {
      const freq = c.frequency === 'annual' ? 'annuale' : c.frequency === 'quarterly' ? 'trimestrale' : 'mensile';
      const status = c.status === 'paused' ? 'in pausa' : 'attivo';
      return `${c.title || 'Canone'}: ${eur(c.amount) || '0 €'} (${freq}, ${status})${c.notes ? ` — ${c.notes}` : ''}`;
    });
    lines.push(`Contratti e canoni: ${contractLines.join('; ')}`);
  }

  if (Array.isArray(client.tags) && client.tags.length > 0) {
    lines.push(`Tag: ${client.tags.join(', ')}`);
  }
  if (client.notes && String(client.notes).trim()) {
    lines.push(`Note: ${String(client.notes).trim()}`);
  }

  const content = lines.join('\n');
  return {
    sourceType: 'client',
    sourceId: String(client.id),
    domain: 'client',
    sourceDate: toIsoDate(client.updated_at || client.created_at),
    title: `Scheda cliente: ${name}`,
    summary: lines.slice(0, 2).join(' — ').slice(0, 160),
    content,
    tags: Array.from(new Set(['cliente', ...(Array.isArray(client.tags) ? client.tags.map(String) : [])].filter(Boolean))),
  };
}

export function formatQuoteMemory(quote, details = null) {
  if (!quote || quote.is_deleted || !quote.id) return null;
  const titleText = String(quote.title || '').trim() || String(quote.quote_number || '').trim();
  if (!titleText) return null;

  const client = details?.client || (quote.client_id ? store.getById('clients', quote.client_id) : null);
  const manualName = quote.recipient_manual?.company_name || quote.recipient_manual?.name || '';
  const clientName = clientDisplayName(client) || String(manualName).trim() || 'Cliente non specificato';

  const items = Array.isArray(details?.items)
    ? details.items
    : (store.data.quote_items || []).filter(it => it.quote_id === quote.id).sort((a, b) => (a.position || 0) - (b.position || 0));
  const extraServices = Array.isArray(details?.extraServices)
    ? details.extraServices
    : (store.data.quote_extra_services || []).filter(es => es.quote_id === quote.id);

  const computedItemsSum = items.reduce((sum, it) => {
    if (it.is_freebie) return sum;
    const qty = Number(it.quantity) || 1;
    const price = Number(it.unit_price) || 0;
    const disc = Number(it.discount_percent) || 0;
    return sum + qty * price * (1 - disc / 100);
  }, 0);
  const effectiveTotal = quote.agreed_total != null && Number(quote.agreed_total) > 0
    ? Number(quote.agreed_total)
    : computedItemsSum;

  const lines = [
    `Preventivo ${quote.quote_number ? `${quote.quote_number} — ` : ''}${quote.title || 'Senza titolo'}`,
    `Cliente: ${clientName}`,
    `Stato offerta: ${quote.status || 'bozza'}${quote.work_status ? ` · Stato lavoro: ${quote.work_status}` : ''}`,
  ];
  if (effectiveTotal > 0) lines.push(`Importo concordato: ${eur(effectiveTotal)}`);
  const dates = [
    quote.issue_date ? `emissione ${String(quote.issue_date).slice(0, 10)}` : '',
    quote.expected_delivery ? `consegna prevista ${String(quote.expected_delivery).slice(0, 10)}` : '',
    quote.valid_until ? `valido fino al ${String(quote.valid_until).slice(0, 10)}` : '',
  ].filter(Boolean);
  if (dates.length > 0) lines.push(`Date: ${dates.join(' · ')}`);

  if (items.length > 0) {
    const mainItems = items.slice(0, 12).map(it => {
      const pricePart = it.is_freebie ? 'omaggio' : (eur((Number(it.quantity) || 1) * (Number(it.unit_price) || 0)) || '');
      return `- ${it.description}${pricePart ? ` (${pricePart})` : ''}${it.visible_details ? `: ${String(it.visible_details).slice(0, 120)}` : ''}`;
    });
    lines.push(`Voci principali:\n${mainItems.join('\n')}`);
  }
  if (extraServices.length > 0) {
    lines.push(`Servizi extra: ${extraServices.map(es => `${es.description} (${eur(es.amount) || '0 €'})`).join('; ')}`);
  }
  if (quote.conditions && String(quote.conditions).trim()) {
    lines.push(`Condizioni: ${String(quote.conditions).trim()}`);
  }
  if (quote.internal_notes && String(quote.internal_notes).trim()) {
    lines.push(`Note interne: ${String(quote.internal_notes).trim()}`);
  }

  return {
    sourceType: 'quote',
    sourceId: String(quote.id),
    domain: 'work',
    sourceDate: toIsoDate(quote.issue_date || quote.created_at),
    title: `Preventivo ${quote.quote_number ? `${quote.quote_number}: ` : ''}${quote.title || 'Lavoro'}`,
    summary: `${clientName} — ${quote.status || 'bozza'}${effectiveTotal > 0 ? ` (${eur(effectiveTotal)})` : ''}`.slice(0, 160),
    content: lines.join('\n'),
    tags: ['preventivo', quote.status || 'bozza'].filter(Boolean),
  };
}

export function formatAppointmentMemory(appt, client = null) {
  if (!appt || appt.is_deleted || !appt.id) return null;
  const titleText = String(appt.title || '').trim();
  if (!titleText) return null;

  const resolvedClient = client || (appt.client_id ? store.getById('clients', appt.client_id) : null);
  const clientName = clientDisplayName(resolvedClient);
  const startStr = appt.start_time ? String(appt.start_time).slice(0, 16).replace('T', ' ') : '';
  const endStr = appt.end_time ? String(appt.end_time).slice(0, 16).replace('T', ' ') : '';

  const lines = [`Appuntamento: ${titleText}`];
  if (appt.activity_type && appt.activity_type !== 'general') lines.push(`Tipo: ${appt.activity_type}`);
  if (clientName) lines.push(`Cliente: ${clientName}`);
  if (startStr) lines.push(`Data e ora: ${startStr}${endStr ? ` → ${endStr}` : ''}${appt.is_all_day ? ' (tutto il giorno)' : ''}`);
  if (appt.location && String(appt.location).trim()) lines.push(`Luogo: ${String(appt.location).trim()}`);
  if (Number(appt.compensation_amount) > 0) lines.push(`Compenso: ${eur(appt.compensation_amount)}`);
  const noteText = String(appt.description || appt.notes || '').trim();
  if (noteText) lines.push(`Note: ${noteText}`);

  return {
    sourceType: 'appointment',
    sourceId: String(appt.id),
    domain: 'work',
    sourceDate: toIsoDate(appt.start_time || appt.created_at),
    title: `Appuntamento: ${titleText}${startStr ? ` (${startStr.slice(0, 10)})` : ''}`,
    summary: `${titleText}${clientName ? ` — ${clientName}` : ''}${startStr ? ` (${startStr})` : ''}`.slice(0, 160),
    content: lines.join('\n'),
    tags: ['appuntamento', appt.activity_type || 'agenda'].filter(Boolean),
  };
}

export function formatBodyDayMemory(dateStr, dailyLog = null, workouts = [], columns = []) {
  const date = String(dateStr || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;

  const log = dailyLog && !dailyLog.is_deleted ? dailyLog : null;
  const activeWorkouts = (Array.isArray(workouts) ? workouts : [])
    .filter(w => w && !w.is_deleted && String(w.raw_notation || '').trim());

  const bioBits = [];
  if (log) {
    if (log.body_weight_kg != null && log.body_weight_kg !== '') bioBits.push(`peso ${log.body_weight_kg} kg`);
    if (log.sleep_hours != null && log.sleep_hours !== '') bioBits.push(`sonno ${log.sleep_hours} h`);
    if (log.sleep_quality != null && log.sleep_quality !== '') bioBits.push(`qualità sonno ${log.sleep_quality}/10`);
    if (log.calories_kcal != null && log.calories_kcal !== '') bioBits.push(`${log.calories_kcal} kcal`);
    const macros = [
      log.protein_g != null && log.protein_g !== '' ? `P ${log.protein_g}g` : '',
      log.carbs_g != null && log.carbs_g !== '' ? `C ${log.carbs_g}g` : '',
      log.fat_g != null && log.fat_g !== '' ? `G ${log.fat_g}g` : '',
    ].filter(Boolean);
    if (macros.length > 0) bioBits.push(`macro (${macros.join(', ')})`);
    if (log.energy_level != null && log.energy_level !== '') bioBits.push(`energia ${log.energy_level}/10`);
    if (log.is_rest_day) bioBits.push('giorno di riposo');
  }
  const generalNotes = log?.general_notes ? String(log.general_notes).trim() : '';

  if (bioBits.length === 0 && !generalNotes && activeWorkouts.length === 0) {
    return null;
  }

  const colMap = new Map((Array.isArray(columns) ? columns : []).map(c => [c.id, c.name]));
  const lines = [`Diario Body del ${date}`];
  if (bioBits.length > 0) lines.push(`Biometria e nutrizione: ${bioBits.join(' · ')}`);
  if (activeWorkouts.length > 0) {
    const wLines = activeWorkouts.map(w => {
      const colName = colMap.get(w.column_id) || w.column_name || 'Esercizio';
      const extra = [
        w.rpe != null ? `RPE ${w.rpe}` : '',
        w.feeling && w.feeling !== 'buono' ? w.feeling : '',
        w.detailed_notes ? String(w.detailed_notes).trim() : '',
      ].filter(Boolean);
      return `- ${colName}: ${w.raw_notation}${extra.length ? ` (${extra.join(', ')})` : ''}`;
    });
    lines.push(`Allenamento svolto:\n${wLines.join('\n')}`);
  }
  if (generalNotes) lines.push(`Note giornata: ${generalNotes}`);

  return {
    sourceType: 'body_log',
    sourceId: `body_day_${date}`,
    domain: 'body',
    sourceDate: `${date}T12:00:00.000Z`,
    title: `Sessione Body ${date}`,
    summary: [bioBits.join(', '), activeWorkouts.length ? `${activeWorkouts.length} esercizi` : ''].filter(Boolean).join(' · ').slice(0, 160),
    content: lines.join('\n'),
    tags: ['body', ...(activeWorkouts.length ? ['allenamento'] : []), ...(bioBits.length ? ['biometria'] : [])],
  };
}

// ---------------------------------------------------------------------------
// Upsert e rimozione idempotenti su `brain_memories`
// ---------------------------------------------------------------------------

export function removeEntityMemory(sourceType, sourceId) {
  if (!sourceType || !sourceId) return { removed: 0 };
  const sid = String(sourceId);
  const key = `${sourceType}:${sid}`;
  const pending = pendingTimers.get(key);
  if (pending) {
    clearTimeout(pending.handle);
    pendingTimers.delete(key);
  }
  const matches = store.getAll('brain_memories', true).filter(
    m => m.source_type === sourceType && String(m.source_id || '') === sid
  );
  for (const m of matches) {
    store.permanentDelete('brain_memories', m.id);
  }
  return { removed: matches.length };
}

export async function upsertEntityMemory(descriptor, { force = false } = {}) {
  if (!descriptor || !descriptor.sourceType || !descriptor.sourceId) return null;
  const { sourceType, sourceId, domain, sourceDate, title, summary, content, tags } = descriptor;
  const startGen = generation;

  const existingAll = store.getAll('brain_memories', true).filter(
    m => !m.is_deleted && m.source_type === sourceType && String(m.source_id || '') === sourceId
  );
  const existing = existingAll[0] || null;
  // Pulisce eventuali duplicati pregressi lasciando al massimo una sola riga per (source_type, source_id)
  for (let i = 1; i < existingAll.length; i++) {
    store.permanentDelete('brain_memories', existingAll[i].id);
  }

  const hasValidEmbedding = existing && Array.isArray(existing.embedding) && existing.embedding.length === 768;
  if (
    !force &&
    existing &&
    hasValidEmbedding &&
    existing.title === title &&
    existing.content === content &&
    existing.domain === domain &&
    existing.source_date === sourceDate
  ) {
    return { memory: existing, action: 'unchanged', source: existing.embedding_source || 'local' };
  }

  const emb = await generateEmbeddingDetailed(`${title}\n${content}`);
  if (startGen !== generation) {
    return { memory: null, action: 'cancelled', source: emb.source };
  }

  // Ricontrolla lo stato attuale dopo l'await (l'entità potrebbe essere stata eliminata o già aggiornata)
  const currentMatches = store.getAll('brain_memories', true).filter(
    m => !m.is_deleted && m.source_type === sourceType && String(m.source_id || '') === sourceId
  );
  const target = currentMatches[0] || null;
  for (let i = 1; i < currentMatches.length; i++) {
    store.permanentDelete('brain_memories', currentMatches[i].id);
  }

  const payload = {
    title,
    content,
    summary,
    domain,
    source_type: sourceType,
    source_id: sourceId,
    source_date: sourceDate,
    tags,
    embedding: emb.values,
    embedding_source: emb.source,
    is_deleted: false,
    deleted_at: null,
  };

  if (target) {
    const memory = store.update('brain_memories', target.id, payload);
    return { memory, action: 'updated', source: emb.source };
  }

  const memory = store.create('brain_memories', payload);
  return { memory, action: 'created', source: emb.source };
}

// ---------------------------------------------------------------------------
// Indicizzatori puntuali per singola entità
// ---------------------------------------------------------------------------

export async function indexClientMemory(clientOrId, options = {}) {
  const id = typeof clientOrId === 'string' ? clientOrId : clientOrId?.id;
  if (!id) return null;
  const client = store.getById('clients', id);
  if (!client || client.is_deleted) {
    removeEntityMemory('client', id);
    return { memory: null, action: 'removed' };
  }
  const desc = formatClientMemory(client);
  if (!desc) {
    removeEntityMemory('client', id);
    return { memory: null, action: 'removed' };
  }
  return upsertEntityMemory(desc, options);
}

export async function indexQuoteMemory(quoteOrId, options = {}) {
  const id = typeof quoteOrId === 'string' ? quoteOrId : quoteOrId?.id;
  if (!id) return null;
  const details = store.getQuoteWithDetails(id);
  if (!details?.quote || details.quote.is_deleted) {
    removeEntityMemory('quote', id);
    return { memory: null, action: 'removed' };
  }
  const desc = formatQuoteMemory(details.quote, details);
  if (!desc) {
    removeEntityMemory('quote', id);
    return { memory: null, action: 'removed' };
  }
  return upsertEntityMemory(desc, options);
}

export async function indexAppointmentMemory(apptOrId, options = {}) {
  const id = typeof apptOrId === 'string' ? apptOrId : apptOrId?.id;
  if (!id) return null;
  const appt = store.getById('appointments', id);
  if (!appt || appt.is_deleted) {
    removeEntityMemory('appointment', id);
    return { memory: null, action: 'removed' };
  }
  const desc = formatAppointmentMemory(appt);
  if (!desc) {
    removeEntityMemory('appointment', id);
    return { memory: null, action: 'removed' };
  }
  return upsertEntityMemory(desc, options);
}

export async function indexBodyDayMemory(dateStr, options = {}) {
  const date = String(dateStr || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const dailyLog = store.getAll('body_daily_logs').find(l => String(l.date).slice(0, 10) === date) || null;
  const workouts = store.getAll('body_workout_entries').filter(w => String(w.date).slice(0, 10) === date);
  const columns = store.getBodyColumns();
  const desc = formatBodyDayMemory(date, dailyLog, workouts, columns);
  if (!desc) {
    removeEntityMemory('body_log', `body_day_${date}`);
    return { memory: null, action: 'removed' };
  }
  return upsertEntityMemory(desc, options);
}

// ---------------------------------------------------------------------------
// Gestore eventi live con debounce e pulizia immediata su cancellazione
// ---------------------------------------------------------------------------

function scheduleEntityTask(key, run) {
  const prev = pendingTimers.get(key);
  if (prev) clearTimeout(prev.handle);
  const handle = setTimeout(() => {
    pendingTimers.delete(key);
    const p = Promise.resolve()
      .then(() => run())
      .catch(err => console.warn(`Indicizzazione Second Brain (${key}) non riuscita:`, err?.message || err))
      .finally(() => inFlightTasks.delete(p));
    inFlightTasks.add(p);
  }, debounceMs);
  pendingTimers.set(key, { handle, run });
}

export function handleEntityChangeForIndexing(collection, action, item) {
  if (collection === '*' && action === 'clear') {
    clearPendingEntityIndexQueue();
    return;
  }
  // Privacy finanziaria: finance_transactions e trading_items non vengono mai auto-indicizzati in brain_memories
  if (collection === 'finance_transactions' || collection === 'trading_items') {
    return;
  }

  if (collection === 'clients') {
    if (!item?.id) return;
    if (action === 'delete' || item.is_deleted) {
      removeEntityMemory('client', item.id);
      return;
    }
    scheduleEntityTask(`client:${item.id}`, () => indexClientMemory(item.id));
    return;
  }

  if (collection === 'quotes') {
    if (!item?.id) return;
    if (action === 'delete' || item.is_deleted) {
      removeEntityMemory('quote', item.id);
      return;
    }
    scheduleEntityTask(`quote:${item.id}`, () => indexQuoteMemory(item.id));
    return;
  }

  if (collection === 'appointments') {
    if (!item?.id) return;
    if (action === 'delete' || item.is_deleted) {
      removeEntityMemory('appointment', item.id);
      return;
    }
    scheduleEntityTask(`appointment:${item.id}`, () => indexAppointmentMemory(item.id));
    return;
  }

  if (collection === 'body_daily_logs' || collection === 'body_workout_entries') {
    const date = String(item?.date || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
    if (action === 'delete' || item?.is_deleted) {
      // Se era l'ultimo dato di quella giornata rimuove subito; altrimenti aggiorna il riepilogo del giorno
      const hasLog = store.getAll('body_daily_logs').some(l => String(l.date).slice(0, 10) === date);
      const hasWorkouts = store.getAll('body_workout_entries').some(
        w => String(w.date).slice(0, 10) === date && String(w.raw_notation || '').trim()
      );
      if (!hasLog && !hasWorkouts) {
        removeEntityMemory('body_log', `body_day_${date}`);
        return;
      }
    }
    scheduleEntityTask(`body_log:body_day_${date}`, () => indexBodyDayMemory(date));
  }
}

// ---------------------------------------------------------------------------
// Re-indicizzazione massiva ("Indicizza dati gestionale nel Second Brain")
// ---------------------------------------------------------------------------

export async function reindexAllGestionaleEntities({ onProgress = null, force = false } = {}) {
  if (cloud.started && !cloud.fullBodyHistoryLoaded) {
    await cloud.loadAllBodyHistory();
  }
  const clients = store.getAll('clients');
  const quotes = store.getAll('quotes');
  const appointments = store.getAll('appointments');
  const bodyDates = Array.from(
    new Set([
      ...store.getAll('body_daily_logs').map(l => String(l.date || '').slice(0, 10)),
      ...store.getAll('body_workout_entries').map(w => String(w.date || '').slice(0, 10)),
    ].filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d)))
  ).sort();

  // Sincronizza anche fatti e nodi del Knowledge Graph per clienti e Body
  for (const c of clients) syncClientToBrain(c);
  for (const l of store.getAll('body_daily_logs')) syncBodyDailyLogToBrain(l);
  for (const w of store.getAll('body_workout_entries')) syncBodyWorkoutEntryToBrain(w);

  // Rimuove eventuali memorie di entità non più attive o cestinate
  const validSourceKeys = new Set([
    ...clients.map(c => `client:${c.id}`),
    ...quotes.map(q => `quote:${q.id}`),
    ...appointments.map(a => `appointment:${a.id}`),
    ...bodyDates.map(d => `body_log:body_day_${d}`),
  ]);
  let removedOrphans = 0;
  for (const m of store.getAll('brain_memories', true)) {
    if (ENTITY_SOURCE_TYPES.has(m.source_type) && !validSourceKeys.has(`${m.source_type}:${m.source_id}`)) {
      store.permanentDelete('brain_memories', m.id);
      removedOrphans++;
    }
  }

  const jobs = [
    ...clients.map(c => ({ label: `Cliente: ${clientDisplayName(c) || c.id}`, run: () => indexClientMemory(c.id, { force }) })),
    ...quotes.map(q => ({ label: `Preventivo: ${q.quote_number || q.title || q.id}`, run: () => indexQuoteMemory(q.id, { force }) })),
    ...appointments.map(a => ({ label: `Appuntamento: ${a.title || a.id}`, run: () => indexAppointmentMemory(a.id, { force }) })),
    ...bodyDates.map(d => ({ label: `Sessione Body: ${d}`, run: () => indexBodyDayMemory(d, { force }) })),
  ];

  const stats = {
    total: jobs.length,
    created: 0,
    updated: 0,
    unchanged: 0,
    removedOrphans,
    source: null,
    errors: [],
    counts: {
      clients: clients.length,
      quotes: quotes.length,
      appointments: appointments.length,
      bodyDays: bodyDates.length,
    },
  };

  for (let i = 0; i < jobs.length; i++) {
    const job = jobs[i];
    onProgress?.({ done: i, total: jobs.length, label: job.label });
    try {
      const res = await job.run();
      if (res?.source) stats.source = res.source;
      if (res?.action === 'created') stats.created++;
      else if (res?.action === 'updated') stats.updated++;
      else if (res?.action === 'unchanged') stats.unchanged++;
    } catch (err) {
      stats.errors.push(`${job.label}: ${err?.message || String(err)}`);
    }
  }
  onProgress?.({ done: jobs.length, total: jobs.length, label: '' });
  await recordTrace({
    source: 'reindex',
    provider: stats.source || null,
    user_input: `Indicizzazione entità gestionale (force=${Boolean(force)})`,
    retrieved_context: { counts: stats.counts, created: stats.created, updated: stats.updated, unchanged: stats.unchanged, removedOrphans: stats.removedOrphans },
    raw_output: stats,
    status: stats.errors.length > 0 ? 'error' : 'ok',
    error_message: stats.errors.length > 0 ? stats.errors.slice(0, 3).join(' | ') : null,
  }, { client: getSupabase(), userId: cloud?.userId || null });
  return stats;
}
