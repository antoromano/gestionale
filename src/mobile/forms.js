// src/mobile/forms.js
// Bottom-sheet condivisi dalle viste Mobile: usano esclusivamente i servizi reali
// (store, finances, brain, ai, assistant-profile, calculations) senza stili inline.

import { store } from '../services/store.js';
import {
  EXPENSE_CATEGORIES,
  INCOME_CATEGORIES,
  FREQUENCY_LABELS,
  TRADING_PLATFORMS,
  TRADING_STATUS_LABELS,
  normalizeFrequency,
  normalizeTradingItem,
} from '../services/finances.js';
import { processAiPrompt, applyAiResultToStore, undoAiResult } from '../services/ai.js';
import { BRAIN_DOMAINS, proposeKnowledge, commitKnowledge, upsertFact, syncClientToBrain } from '../services/brain.js';
import { RAG_DOMAINS, LIVE_SOURCES } from '../services/rag-core.js';
import {
  getAssistantProfile,
  saveAssistantProfile,
  fetchAssistantProfileVersions,
  restoreAssistantProfileVersion,
  buildSystemPromptPreview,
} from '../services/assistant-profile.js';
import { cloud } from '../services/cloud.js';
import { getSupabase } from '../services/supabase.js';
import { fetchTraces, summarizeTraces } from '../services/ai-trace.js';
import { parseWorkoutNotation, calculateColumnRecoveryStatus } from '../utils/body-parser.js';
import { calculateQuoteTotals, calculatePaymentBalance } from '../utils/calculations.js';
import { showToast, showToastWithAction } from '../utils/toast.js';
import { resolveItemBaseServing } from '../services/collections-core.js';
import {
  listCollections,
  getCollectionSummary,
  listCollectionItems,
  logCollectionUsage,
  undoCollectionLogActions,
} from '../services/collections.js';
import { hapticLight, hapticSuccess, hapticWarning } from './haptics.js';
import { formSheet, openSheet, mi, esc, todayIso, dayOf, timeOf, relativeDay, clientName, eur, num } from './ui.js';

const PRIORITY_OPTIONS = [
  { value: 'bassa', label: 'Bassa' },
  { value: 'media', label: 'Media' },
  { value: 'alta', label: 'Alta' },
  { value: 'urgente', label: 'Urgente' },
];

const ACTIVITY_OPTIONS = [
  { value: 'general', label: 'Incontro' },
  { value: 'call', label: 'Chiamata' },
  { value: 'demo', label: 'Demo / revisione' },
  { value: 'deploy', label: 'Rilascio / Deploy' },
  { value: 'server_deadline', label: 'Scadenza server / dominio' },
  { value: 'shooting', label: 'Shooting' },
];

const clientOptions = () => [
  { value: '', label: 'Nessun cliente' },
  ...store.getAll('clients').map(c => ({ value: c.id, label: clientName(c) })),
];

const projectOptions = () => [
  { value: '', label: 'Nessun progetto' },
  ...store.getAll('projects').map(p => ({ value: p.id, label: p.name })),
];

/** Sposta nel cestino con toast "Annulla" da 5 secondi. */
export function trashWithUndo(collection, id, label, onChange) {
  if (!store.moveToTrash(collection, id)) return;
  hapticWarning();
  onChange?.();
  showToastWithAction(`${label} spostato nel cestino.`, 'Annulla', () => {
    store.restoreFromTrash(collection, id);
    hapticSuccess();
    onChange?.();
  }, { durationMs: 5000 });
}

// ---------------------------------------------------------------------------
// To-do
// ---------------------------------------------------------------------------

export function openTodoSheet(todo = null, { onChange, defaults = {} } = {}) {
  const isEdit = Boolean(todo?.id);
  const t = todo || defaults;
  const time = timeOf(t.due_date);

  return formSheet({
    title: isEdit ? 'Modifica To-do' : 'Nuovo To-do',
    fields: [
      { id: 'title', label: 'Attività', value: t.title || '', required: true, placeholder: 'es. Richiamare Marco per revisione' },
      { id: 'date', label: 'Scadenza', type: 'date', value: t.due_date ? dayOf(t.due_date) : (defaults.date || ''), half: true },
      { id: 'time', label: 'Ora (opz.)', type: 'time', value: time && time !== '00:00' ? time : '', half: true },
      { id: 'priority', label: 'Priorità', type: 'choice', value: t.priority || 'media', options: PRIORITY_OPTIONS },
      { id: 'client_id', label: 'Cliente', type: 'select', value: t.client_id || '', options: clientOptions() },
      { id: 'project_id', label: 'Progetto', type: 'select', value: t.project_id || defaults.project_id || '', options: projectOptions() },
      { id: 'notes', label: 'Note', type: 'textarea', rows: 3, value: t.notes || '' },
    ],
    submitLabel: isEdit ? 'Salva' : 'Aggiungi',
    danger: isEdit ? {
      label: 'Elimina',
      onClick: (close) => { close(); trashWithUndo('todos', todo.id, 'To-do', onChange); },
    } : null,
    onSubmit: (v) => {
      const payload = {
        title: v.title.trim(),
        due_date: v.date ? `${v.date}T${v.time || '00:00'}` : null,
        priority: v.priority || 'media',
        client_id: v.client_id || null,
        project_id: v.project_id || null,
        notes: v.notes.trim(),
      };
      if (isEdit) store.update('todos', todo.id, payload);
      else store.create('todos', { ...payload, is_completed: false, source: 'manual', compensation_mode: 'none', compensation_amount: 0 });
      showToast(isEdit ? 'To-do aggiornato.' : 'To-do aggiunto.', 'success', 2500);
      onChange?.();
    },
  });
}

/** Spunta o riapre un to-do con toast "Annulla" da 5s. */
export function toggleTodo(id, onChange) {
  const t = store.getById('todos', id);
  if (!t) return;
  const done = !t.is_completed;
  store.update('todos', id, {
    is_completed: done,
    completed_at: done ? new Date().toISOString() : null,
  });
  if (done) hapticSuccess();
  else hapticLight();
  onChange?.();
  if (done) {
    showToastWithAction(`Completato: ${t.title}`, 'Annulla', () => {
      store.update('todos', id, { is_completed: false, completed_at: null });
      hapticLight();
      onChange?.();
    }, { durationMs: 5000 });
  }
}

// ---------------------------------------------------------------------------
// Finanze & Compravendita
// ---------------------------------------------------------------------------

export function openTransactionSheet(tx = null, { onChange, type = 'expense', defaults = {} } = {}) {
  const isEdit = Boolean(tx?.id);
  const src = tx || defaults;
  const currentType = src?.type || type;
  const isRecInitial = Boolean(src?.is_recurring);
  const currentFreq = normalizeFrequency(src?.recurrence_frequency) || 'monthly';
  const cats = (ty) => (ty === 'income' ? INCOME_CATEGORIES : EXPENSE_CATEGORIES).map(c => ({ value: c, label: c }));
  const freqOptions = Object.entries(FREQUENCY_LABELS).map(([value, label]) => ({ value, label }));

  const sheet = formSheet({
    title: isEdit
      ? (isRecInitial ? 'Modifica abbonamento' : 'Modifica movimento')
      : (isRecInitial ? 'Nuovo abbonamento' : (currentType === 'income' ? 'Nuova entrata' : 'Nuova spesa')),
    fields: [
      { id: 'type', label: 'Tipo', type: 'choice', value: currentType, options: [{ value: 'expense', label: 'Uscita' }, { value: 'income', label: 'Entrata' }] },
      { id: 'amount', label: 'Importo (€)', type: 'number', value: src?.amount ?? '', required: true, placeholder: '0,00', step: '0.01', half: true },
      { id: 'date', label: 'Data / Prima scadenza', type: 'date', value: src?.date ? String(src.date).slice(0, 10) : todayIso(), half: true },
      { id: 'description', label: 'Descrizione', value: src?.description || '', required: true, placeholder: 'es. Benzina, Hosting Vercel, Figma' },
      { id: 'category', label: 'Categoria', type: 'select', value: src?.category || (isRecInitial ? 'Software & Abbonamenti' : 'Generale'), options: cats(currentType) },
      { id: 'is_recurring', label: 'Ricorrente (Abbonamento)', type: 'checkbox', value: isRecInitial, hint: 'Ripete automaticamente la scadenza in Abbonamenti e Agenda.' },
      { id: 'recurrence_frequency', label: 'Frequenza', type: 'select', value: currentFreq, options: freqOptions },
      { id: 'is_suspended', label: 'Sospeso', type: 'checkbox', value: Boolean(src?.is_suspended), hint: 'Metti in pausa senza perdere lo storico.' },
    ],
    submitLabel: isEdit ? 'Salva' : 'Aggiungi',
    danger: isEdit ? {
      label: 'Elimina',
      onClick: (close) => { close(); trashWithUndo('finance_transactions', tx.id, isRecInitial ? 'Abbonamento' : 'Movimento', onChange); },
    } : null,
    onSubmit: (v) => {
      const amount = Math.abs(parseFloat(String(v.amount).replace(',', '.')));
      if (!Number.isFinite(amount) || amount <= 0) throw new Error('Inserisci un importo maggiore di zero.');
      const isRecurring = Boolean(v.is_recurring);
      const freq = isRecurring ? (normalizeFrequency(v.recurrence_frequency) || 'monthly') : null;
      const dateIso = v.date || todayIso();
      const payload = {
        type: v.type === 'income' ? 'income' : 'expense',
        amount,
        date: dateIso,
        description: v.description.trim(),
        category: v.category || 'Generale',
        is_recurring: isRecurring,
        recurrence_frequency: freq,
        recurrence_start_date: isRecurring ? (tx?.recurrence_start_date || dateIso) : null,
        is_suspended: isRecurring ? Boolean(v.is_suspended) : false,
      };
      if (isEdit) store.update('finance_transactions', tx.id, payload);
      else store.create('finance_transactions', payload);
      showToast(
        isEdit
          ? (isRecurring ? 'Abbonamento aggiornato.' : 'Movimento aggiornato.')
          : (isRecurring ? 'Abbonamento salvato.' : `${payload.type === 'income' ? 'Entrata' : 'Spesa'} salvata.`),
        'success',
        2500,
      );
      onChange?.();
    },
  });

  const group = sheet.el.querySelector('[data-choice="type"]');
  group?.addEventListener('click', (e) => {
    const picked = e.target.closest('[data-value]');
    if (!picked) return;
    const ty = picked.dataset.value || 'expense';
    const list = cats(ty);
    const current = sheet.getFieldValue('category');
    const nextVal = list.some(o => o.value === current) ? current : 'Generale';
    sheet.setFieldOptions('category', list, nextVal);
  });

  const recCheckbox = sheet.el.querySelector('#msf-is_recurring');
  const freqField = sheet.el.querySelector('#msf-recurrence_frequency')?.closest('.m-field');
  const suspField = sheet.el.querySelector('#msf-is_suspended')?.closest('.m-field');
  const syncRecVisibility = () => {
    const show = Boolean(recCheckbox?.checked);
    if (freqField) freqField.hidden = !show;
    if (suspField) suspField.hidden = !show;
  };
  syncRecVisibility();
  recCheckbox?.addEventListener('change', syncRecVisibility);

  return sheet;
}

export function openTradingItemSheet(item = null, { onChange } = {}) {
  const isEdit = Boolean(item?.id);
  return formSheet({
    title: isEdit ? 'Modifica articolo' : 'Nuovo articolo compravendita',
    fields: [
      { id: 'title', label: 'Articolo', value: item?.title || '', required: true, placeholder: 'es. MacBook Air M1 usato' },
      { id: 'platform', label: 'Piattaforma', type: 'select', value: item?.platform || 'Vinted', options: TRADING_PLATFORMS.map(p => ({ value: p, label: p })), half: true },
      { id: 'status', label: 'Stato', type: 'select', value: item?.status || 'in_stock', options: Object.entries(TRADING_STATUS_LABELS).map(([value, label]) => ({ value, label })), half: true },
      { id: 'purchase_price', label: 'Acquisto (€)', type: 'number', value: item?.purchase_price ?? '', required: true, placeholder: '0,00', half: true },
      { id: 'sale_price', label: 'Vendita (€)', type: 'number', value: item?.sale_price ?? '', placeholder: 'se venduto', half: true },
      { id: 'purchase_date', label: 'Data acquisto', type: 'date', value: item?.purchase_date ? String(item.purchase_date).slice(0, 10) : todayIso(), half: true },
      { id: 'sale_date', label: 'Data vendita', type: 'date', value: item?.sale_date ? String(item.sale_date).slice(0, 10) : '', half: true },
      { id: 'extra_costs', label: 'Spese extra (€)', type: 'number', value: item?.extra_costs ?? 0, half: true },
      { id: 'platform_fees', label: 'Commissioni (€)', type: 'number', value: item?.platform_fees ?? 0, half: true },
    ],
    submitLabel: isEdit ? 'Salva' : 'Aggiungi',
    danger: isEdit ? {
      label: 'Elimina',
      onClick: (close) => { close(); trashWithUndo('trading_items', item.id, 'Articolo', onChange); },
    } : null,
    onSubmit: (v) => {
      const normalized = normalizeTradingItem({
        ...(item || {}),
        title: v.title,
        platform: v.platform,
        status: v.status,
        purchase_price: v.purchase_price,
        sale_price: v.sale_price,
        purchase_date: v.purchase_date || todayIso(),
        sale_date: v.sale_date || (v.status === 'sold' ? todayIso() : null),
        extra_costs: v.extra_costs,
        platform_fees: v.platform_fees,
      });
      if (!normalized.title) throw new Error('Inserisci il nome dell\'articolo.');
      if (isEdit) store.update('trading_items', item.id, normalized);
      else store.create('trading_items', normalized);
      showToast(isEdit ? 'Articolo aggiornato.' : 'Articolo registrato.', 'success', 2500);
      onChange?.();
    },
  });
}

// ---------------------------------------------------------------------------
// Catalogo Servizi (services_catalog)
// ---------------------------------------------------------------------------

export const SERVICE_CATEGORY_PRESETS = [
  'Sviluppo Web & SaaS',
  'API & Integrazioni Backend',
  'DevOps & Cloud',
  'Canone Manutenzione & SLA',
  'Code Audit & Ottimizzazione',
  'Consulenza Tecnica',
  'Generale',
];

export const SERVICE_UNIT_PRESETS = ['pz', 'ore', 'giorni', 'mese', 'a corpo'];

export function openServiceSheet(service = null, { onChange } = {}) {
  const isEdit = Boolean(service?.id);
  const existingCats = store.getAll('services_catalog').map(s => s.category).filter(Boolean);
  const allCats = [...new Set([...SERVICE_CATEGORY_PRESETS, ...existingCats, service?.category].filter(Boolean))];
  const allUnits = [...new Set([...SERVICE_UNIT_PRESETS, service?.unit].filter(Boolean))];

  return formSheet({
    title: isEdit ? 'Modifica servizio' : 'Nuovo servizio',
    fields: [
      { id: 'name', label: 'Nome servizio / prodotto', value: service?.name || '', required: true, placeholder: 'es. Sviluppo Web App SaaS' },
      { id: 'category', label: 'Categoria', type: 'select', value: service?.category || allCats[0], options: allCats.map(c => ({ value: c, label: c })), searchable: true },
      { id: 'price', label: 'Prezzo base (€)', type: 'number', value: service?.price ?? '', required: true, placeholder: '0,00', half: true },
      { id: 'unit', label: 'Unità', type: 'select', value: service?.unit || 'pz', options: allUnits.map(u => ({ value: u, label: u })), half: true },
      { id: 'description', label: 'Descrizione sintetica', value: service?.description || '', placeholder: 'Breve sintesi per il listino' },
      { id: 'details', label: 'Dettagli tecnici (PDF)', type: 'textarea', rows: 3, value: service?.details || '', placeholder: 'Specifiche da includere nei preventivi…' },
    ],
    submitLabel: isEdit ? 'Salva' : 'Aggiungi servizio',
    danger: isEdit ? {
      label: 'Elimina',
      onClick: (close) => { close(); trashWithUndo('services_catalog', service.id, 'Servizio', onChange); },
    } : null,
    onSubmit: (v) => {
      const price = Math.abs(parseFloat(String(v.price).replace(',', '.')));
      if (!Number.isFinite(price)) throw new Error('Inserisci un prezzo valido.');
      const payload = {
        name: v.name.trim(),
        category: v.category || 'Generale',
        price,
        unit: v.unit || 'pz',
        description: v.description.trim(),
        details: v.details.trim(),
      };
      if (isEdit) store.update('services_catalog', service.id, payload);
      else store.create('services_catalog', payload);
      showToast(isEdit ? 'Servizio aggiornato.' : 'Servizio aggiunto al catalogo.', 'success', 2500);
      onChange?.();
    },
  });
}

// ---------------------------------------------------------------------------
// Agenda
// ---------------------------------------------------------------------------

export function openAppointmentSheet(appt = null, { onChange, defaults = {} } = {}) {
  const isEdit = Boolean(appt?.id);
  const a = appt || defaults;
  return formSheet({
    title: isEdit ? 'Modifica evento' : 'Nuovo evento',
    fields: [
      { id: 'title', label: 'Titolo', value: a.title || '', required: true, placeholder: 'es. Call tecnica con cliente' },
      { id: 'date', label: 'Giorno', type: 'date', value: a.start_time ? dayOf(a.start_time) : (defaults.date || todayIso()), required: true },
      { id: 'start', label: 'Inizio', type: 'time', value: timeOf(a.start_time) || '09:30', half: true },
      { id: 'end', label: 'Fine', type: 'time', value: timeOf(a.end_time) || '', half: true },
      { id: 'activity_type', label: 'Tipo', type: 'select', value: a.is_shooting ? 'shooting' : (a.activity_type || 'general'), options: ACTIVITY_OPTIONS },
      { id: 'location', label: 'Luogo / Link', value: a.location || '', placeholder: 'es. Google Meet / Studio' },
      { id: 'client_id', label: 'Cliente', type: 'select', value: a.client_id || '', options: clientOptions() },
      { id: 'description', label: 'Note', type: 'textarea', rows: 3, value: a.description || '' },
    ],
    submitLabel: isEdit ? 'Salva' : 'Aggiungi',
    danger: isEdit ? {
      label: 'Elimina',
      onClick: (close) => { close(); trashWithUndo('appointments', appt.id, 'Evento', onChange); },
    } : null,
    onSubmit: (v) => {
      if (v.end && v.start && v.end < v.start) throw new Error('L\'orario di fine precede quello di inizio.');
      const payload = {
        title: v.title.trim(),
        start_time: `${v.date}T${v.start || '09:30'}`,
        end_time: v.end ? `${v.date}T${v.end}` : null,
        activity_type: v.activity_type,
        is_shooting: v.activity_type === 'shooting',
        shooting_type: v.activity_type === 'shooting' ? 'Shooting' : '',
        location: v.location.trim(),
        client_id: v.client_id || null,
        description: v.description.trim(),
      };
      if (isEdit) store.update('appointments', appt.id, payload);
      else store.create('appointments', { ...payload, compensation_amount: 0 });
      showToast(isEdit ? 'Evento aggiornato.' : 'Evento aggiunto in agenda.', 'success', 2500);
      onChange?.();
    },
  });
}

// ---------------------------------------------------------------------------
// Second Brain: Note, Fatti & Profilo Privacy Assistente
// ---------------------------------------------------------------------------

const DOMAIN_OPTIONS = Object.entries(BRAIN_DOMAINS).map(([value, m]) => ({ value, label: m.label }));

export function openNoteSheet({ onChange } = {}) {
  return formSheet({
    title: 'Nuova nota',
    fields: [
      { id: 'title', label: 'Titolo (facoltativo)', value: '', placeholder: 'es. Idea progetto, appunto chiamata…' },
      { id: 'text', label: 'Contenuto della nota', type: 'textarea', rows: 5, required: true, placeholder: 'Scrivi liberamente: salvata subito in cloud.' },
      { id: 'domain', label: 'Categoria', type: 'select', value: 'personal', options: DOMAIN_OPTIONS },
    ],
    submitLabel: 'Salva nota',
    onSubmit: async (v) => {
      const args = { text: v.text.trim(), title: v.title.trim(), domain: v.domain, sourceType: 'manual', tags: [] };
      await commitKnowledge(args, { engine: 'manual', summary: '', tags: [], facts: [], nodes: [], edges: [] });
      showToast('Nota salvata.', 'success', 2500);
      onChange?.();
    },
  });
}

function openFactsPreview(args, proposal, onChange) {
  const facts = proposal.facts || [];
  openSheet({
    title: 'Conferma fatti estratti',
    body: `
      ${proposal.summary ? `<p class="m-muted m-mb-3">${esc(proposal.summary)}</p>` : ''}
      ${facts.length === 0 ? '<p class="m-muted">Nessun fatto atomico individuato: il testo verrà salvato come nota.</p>' : `
        <div class="m-list">
          ${facts.map((f, i) => `
            <label class="m-row">
              <span class="m-row-main">
                <span class="m-row-title">${esc(f.fact_key)} = ${esc(f.fact_value)}</span>
                <span class="m-row-sub">${esc(f.subject)}</span>
              </span>
              <input type="checkbox" class="m-ios-switch" data-fact="${i}" checked />
            </label>`).join('')}
        </div>`}`,
    footer: `
      <button type="button" class="m-btn m-btn-auto" data-sheet-close>Annulla</button>
      <button type="button" class="m-btn m-btn-primary" data-save>Salva nel Brain</button>`,
    onMount(el, close) {
      el.querySelector('[data-save]').addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        btn.disabled = true;
        const keep = new Set([...el.querySelectorAll('[data-fact]:checked')].map(x => Number(x.dataset.fact)));
        try {
          const res = await commitKnowledge(args, { ...proposal, facts: facts.filter((_, i) => keep.has(i)) });
          close();
          showToast(`Nota salvata${res.facts.length ? ` con ${res.facts.length} ${res.facts.length === 1 ? 'fatto' : 'fatti'}` : ''}.`, 'success', 3000);
          onChange?.();
        } catch (err) {
          btn.disabled = false;
          showToast(`Salvataggio non riuscito: ${err.message}`, 'error', 5000);
        }
      });
    },
  });
}

export function openFactSheet({ onChange, fact = null } = {}) {
  return formSheet({
    title: fact ? 'Aggiorna fatto' : 'Nuovo fatto',
    intro: fact
      ? 'Il valore precedente verrà conservato automaticamente nello storico.'
      : 'Un dato stabile su di te o su un cliente usato nelle risposte future.',
    fields: [
      { id: 'subject', label: 'Soggetto', value: fact?.subject || 'Io', required: true },
      { id: 'fact_key', label: 'Chiave', value: fact?.fact_key || '', required: true, placeholder: 'es. tariffa_oraria, target_kcal' },
      { id: 'fact_value', label: 'Valore', value: fact?.fact_value || '', required: true, placeholder: 'es. 60 €/h' },
      {
        id: 'category',
        label: 'Categoria',
        type: 'select',
        value: fact?.category || 'status',
        options: [
          { value: 'rule', label: 'Regola permanente' },
          { value: 'preference', label: 'Preferenza' },
          { value: 'status', label: 'Stato attuale' },
          { value: 'metric', label: 'Misura / Target' },
          { value: 'client_info', label: 'Informazione cliente' },
        ],
      },
    ],
    onSubmit: (v) => {
      const res = upsertFact({
        subject: v.subject,
        fact_key: v.fact_key,
        fact_value: v.fact_value,
        category: v.category,
      });
      if (!res) throw new Error('Compila tutti i campi richiesti.');
      showToast(
        res.action === 'superseded'
          ? `Aggiornato (precedente: ${res.previousFact?.fact_value}).`
          : 'Fatto salvato.',
        'success',
        3000,
      );
      onChange?.();
    },
  });
}

const LIVE_HINTS = {
  body: 'Peso, sonno, kcal di oggi e allenamenti degli ultimi 7 giorni.',
  todos_calendar: 'To-do aperti e appuntamenti dei prossimi 14 giorni.',
  clients: 'Anagrafica clienti, canoni e preventivi.',
  finances: 'Entrate, uscite e compravendita (attivalo solo se necessario).',
};

/** Sheet iOS nativo per Istruzioni, Identità Aziendale, Versioning e Privacy dell'assistente RAG ("Chiedi a te stesso"). */
export function openMobileAssistantProfileSheet(onSaved = null) {
  const profile = getAssistantProfile();
  return openSheet({
    title: 'Istruzioni, identità e privacy IA',
    body: `
      <div class="m-field">
        <label for="map-identity">Chi sono / Contesto aziendale</label>
        <textarea id="map-identity" class="m-textarea" rows="3" placeholder="Es. Sviluppatore freelance Next.js/Supabase per PMI, tariffa target 60€/h.">${esc(profile.identity_context || '')}</textarea>
        <span class="m-hint">Inserito come sezione «Identità e Contesto Aziendale» prima delle regole di risposta.</span>
      </div>
      <div class="m-field">
        <label for="map-global">Come vuoi che ti risponda (vale sempre)</label>
        <textarea id="map-global" class="m-textarea" rows="3" placeholder="Es. Risposte dirette, sintetiche e con numeri concreti.">${esc(profile.global_instructions || '')}</textarea>
      </div>
      <div class="m-field">
        <span class="m-label">Dati vivi leggibili dalla chat</span>
        <div class="m-hint m-mb-2">Solo le sezioni attive possono essere inviate all'IA durante le domande.</div>
        <div class="m-list">
          ${Object.entries(LIVE_SOURCES).map(([key, meta]) => `
            <label class="m-row" for="map-live-${key}">
              <span class="m-row-main">
                <span class="m-row-title">${esc(meta.label)}</span>
                <span class="m-row-sub">${esc(LIVE_HINTS[key] || '')}</span>
              </span>
              <input type="checkbox" class="m-ios-switch" id="map-live-${key}" ${profile.live_data_permissions[key] ? 'checked' : ''} />
            </label>`).join('')}
        </div>
      </div>
      <div class="m-field">
        <span class="m-label">Regole specifiche per ambito</span>
        ${Object.entries(RAG_DOMAINS).map(([key, meta]) => `
          <div class="m-field m-mt-2">
            <label for="map-dom-${key}">${esc(meta.label)}</label>
            <textarea id="map-dom-${key}" class="m-textarea" rows="2" placeholder="Regole per ${esc(meta.label.toLowerCase())}…">${esc(profile.domain_rules[key] || '')}</textarea>
          </div>`).join('')}
      </div>
      <div class="m-field">
        <label for="map-note">Nota versione (opzionale)</label>
        <input type="text" id="map-note" class="m-input" maxlength="200" placeholder="Es. Aggiornate tariffe e regole clienti" />
      </div>
      <details class="m-collapse" id="map-preview-details">
        <summary>Vedi System Prompt completo</summary>
        <div class="m-collapse-body">
          <pre id="map-preview-box" class="m-code-box"></pre>
        </div>
      </details>
      <details class="m-collapse m-mt-2" id="map-versions-details">
        <summary>Storico versioni (<span id="map-versions-count">…</span>)</summary>
        <div class="m-collapse-body" id="map-versions-list">
          <div class="m-small">Caricamento versioni…</div>
        </div>
      </details>`,
    footer: `
      <button type="button" class="m-btn m-btn-auto" data-sheet-close>Annulla</button>
      <button type="button" class="m-btn m-btn-primary" data-map-save>Salva</button>`,
    onMount(el, close) {
      const readDraft = () => ({
        identity_context: el.querySelector('#map-identity').value,
        global_instructions: el.querySelector('#map-global').value,
        domain_rules: Object.fromEntries(
          Object.keys(RAG_DOMAINS).map(k => [k, el.querySelector(`#map-dom-${k}`).value.trim()]),
        ),
        live_data_permissions: Object.fromEntries(
          Object.keys(LIVE_SOURCES).map(k => [k, el.querySelector(`#map-live-${k}`).checked]),
        ),
      });

      const refreshPreview = () => {
        const box = el.querySelector('#map-preview-box');
        if (box) box.textContent = buildSystemPromptPreview(readDraft(), { domain: 'work' });
      };
      el.addEventListener('input', refreshPreview);
      refreshPreview();

      fetchAssistantProfileVersions().then(versions => {
        const countEl = el.querySelector('#map-versions-count');
        const listEl = el.querySelector('#map-versions-list');
        if (countEl) countEl.textContent = String(versions.length);
        if (!listEl) return;
        if (!versions.length) {
          listEl.innerHTML = '<div class="m-small">Nessuna versione precedente salvata.</div>';
          return;
        }
        listEl.innerHTML = `<div class="m-list">${versions.map(v => `
          <div class="m-row">
            <span class="m-row-main">
              <span class="m-row-title">#${Number(v.version_number) || 1} · ${esc(String(v.created_at || '').slice(0, 16).replace('T', ' '))}</span>
              <span class="m-row-sub">${esc(v.note || (v.snapshot?.identity_context || v.snapshot?.global_instructions || '').slice(0, 70))}</span>
            </span>
            <button type="button" class="m-pill" data-map-restore="${esc(String(v.id || v.version_number))}">Ripristina</button>
          </div>`).join('')}</div>`;
        listEl.querySelectorAll('[data-map-restore]').forEach(btn => {
          btn.addEventListener('click', async () => {
            btn.disabled = true;
            try {
              await restoreAssistantProfileVersion(btn.dataset.mapRestore);
              close();
              showToast('Versione ripristinata.', 'success', 2500);
              onSaved?.();
            } catch (err) {
              btn.disabled = false;
              showToast(`Errore ripristino: ${err.message}`, 'error', 3500);
            }
          });
        });
      });

      el.querySelector('[data-map-save]').addEventListener('click', () => {
        const note = el.querySelector('#map-note')?.value.trim() || '';
        saveAssistantProfile(readDraft(), { note });
        close();
        showToast('Istruzioni e privacy salvate.', 'success', 2500);
        onSaved?.();
      });
    },
  });
}

/** Sheet iOS nativo per "Log & Trace IA" su Mobile. */
export function openMobileTracesSheet() {
  return openSheet({
    title: 'Log & Trace IA',
    body: '<div id="m-traces-host"><p class="m-muted">Caricamento chiamate IA…</p></div>',
    footer: '<button type="button" class="m-btn m-btn-primary" data-sheet-close>Chiudi</button>',
    onMount(el) {
      const host = el.querySelector('#m-traces-host');
      fetchTraces({ days: 7, limit: 40 }, { client: getSupabase(), userId: cloud?.userId || null }).then(traces => {
        if (!host) return;
        const kpi = summarizeTraces(traces);
        const costStr = kpi.estimatedCostEur > 0
          ? `${kpi.estimatedCostEur.toLocaleString('it-IT', { minimumFractionDigits: 4, maximumFractionDigits: 4 })} €`
          : '0,0000 €';
        host.innerHTML = `
          <div class="m-card m-card-compact m-mb-3">
            <div class="m-small"><strong>Ultimi 7 giorni:</strong> ${kpi.totalCalls} chiamate · errori ${kpi.errorRatePercent}% · ${kpi.totalTokens.toLocaleString('it-IT')} token · stima ${esc(costStr)}</div>
          </div>
          ${traces.length === 0 ? '<p class="m-muted">Nessuna chiamata IA registrata negli ultimi 7 giorni.</p>' : `
            <div class="m-list">
              ${traces.map((t, idx) => `
                <button type="button" class="m-row" data-mtrace="${idx}">
                  <span class="m-dot ${t.status === 'error' ? 'red' : 'green'}" aria-hidden="true"></span>
                  <span class="m-row-main">
                    <span class="m-row-title">${esc(t.source)} · ${esc(t.router_tier || 'auto')} · ${esc(t.model || t.provider || '—')}</span>
                    <span class="m-row-sub">${esc(String(t.user_input || t.error_message || '').slice(0, 72))}</span>
                  </span>
                  <span class="m-row-end"><span class="m-small">${t.latency_ms != null ? `${t.latency_ms}ms` : ''}</span>${mi('chevron', 16)}</span>
                </button>`).join('')}
            </div>`}`;

        host.querySelectorAll('[data-mtrace]').forEach(btn => {
          btn.addEventListener('click', () => {
            const t = traces[Number(btn.dataset.mtrace)];
            if (!t) return;
            openSheet({
              title: `Trace ${t.source}`,
              body: `
                <div class="m-small m-mb-2"><strong>Modello:</strong> ${esc(t.provider || '—')} / ${esc(t.model || '—')} (${esc(t.router_tier || '—')})</div>
                ${t.router_reason ? `<div class="m-small m-mb-2"><strong>Router:</strong> ${esc(t.router_reason)}</div>` : ''}
                ${t.fallback_reason ? `<div class="m-error m-mb-2">Fallback: ${esc(t.fallback_reason)}</div>` : ''}
                ${t.status === 'error' ? `<div class="m-error m-mb-2">${esc(t.error_code || 'error')}: ${esc(t.error_message || '')}</div>` : ''}
                <div class="m-label m-mb-2">Input</div>
                <pre class="m-code-box m-mb-3">${esc(t.user_input || '')}</pre>
                <details class="m-collapse m-mb-2">
                  <summary>System Prompt (${esc(t.prompt_hash || '—')})</summary>
                  <div class="m-collapse-body"><pre class="m-code-box">${esc(t.system_prompt || '')}</pre></div>
                </details>
                <details class="m-collapse" open>
                  <summary>Output grezzo</summary>
                  <div class="m-collapse-body"><pre class="m-code-box">${esc(t.raw_output || '')}</pre></div>
                </details>`,
              footer: '<button type="button" class="m-btn m-btn-primary" data-sheet-close>Chiudi</button>',
            });
          });
        });
      });
    },
  });
}

// ---------------------------------------------------------------------------
// Corpo & Allenamento (Tap-to-log in Bottom Sheet)
// ---------------------------------------------------------------------------

export const BODY_METRICS = {
  sleep_hours: { label: 'Sonno', unit: 'h', step: '0.25', decimals: 1 },
  body_weight_kg: { label: 'Peso', unit: 'kg', step: '0.1', decimals: 1 },
  calories_kcal: { label: 'Kcal', unit: 'kcal', step: '1', decimals: 0, int: true },
  protein_g: { label: 'Proteine', unit: 'g', step: '1', decimals: 0, int: true },
  carbs_g: { label: 'Carbo', unit: 'g', step: '1', decimals: 0, int: true },
  fat_g: { label: 'Grassi', unit: 'g', step: '1', decimals: 0, int: true },
  steps: { label: 'Passi', unit: '', step: '100', decimals: 0, int: true },
};

const parseMetric = (key, raw) => {
  const s = String(raw ?? '').trim().replace(',', '.');
  if (!s) return null;
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0) throw new Error(`Valore non valido per ${BODY_METRICS[key].label}.`);
  return BODY_METRICS[key].int ? Math.round(n) : n;
};

export function openMetricSheet(key, { date = todayIso(), onChange } = {}) {
  const meta = BODY_METRICS[key];
  const log = store.getAll('body_daily_logs').find(l => l.date === date);
  return formSheet({
    title: `${meta.label} · ${date === todayIso() ? 'Oggi' : relativeDay(date)}`,
    fields: [
      {
        id: 'value',
        label: `${meta.label}${meta.unit ? ` (${meta.unit})` : ''}`,
        type: 'number',
        step: meta.step,
        value: log?.[key] ?? '',
        hint: 'Lascia vuoto per azzerare il valore.',
      },
    ],
    onSubmit: (v) => {
      store.upsertBodyDailyLog({ date, [key]: parseMetric(key, v.value) });
      showToast(`${meta.label} aggiornato.`, 'success', 2000);
      onChange?.();
    },
  });
}

export function openDailyLogSheet({ date = todayIso(), onChange } = {}) {
  const log = store.getAll('body_daily_logs').find(l => l.date === date) || {};
  return formSheet({
    title: date === todayIso() ? 'Biometria di oggi' : `Biometria · ${relativeDay(date)}`,
    fields: [
      ...Object.entries(BODY_METRICS).map(([key, m]) => ({
        id: key,
        label: `${m.label}${m.unit ? ` (${m.unit})` : ''}`,
        type: 'number',
        step: m.step,
        value: log[key] ?? '',
        half: true,
      })),
      { id: 'is_rest_day', label: 'Giorno di riposo', type: 'checkbox', value: Boolean(log.is_rest_day) },
      { id: 'general_notes', label: 'Note giornata', type: 'textarea', rows: 2, value: log.general_notes || '' },
    ],
    onSubmit: (v) => {
      const patch = { date, is_rest_day: Boolean(v.is_rest_day), general_notes: v.general_notes.trim() };
      for (const key of Object.keys(BODY_METRICS)) patch[key] = parseMetric(key, v[key]);
      store.upsertBodyDailyLog(patch);
      showToast('Biometria salvata.', 'success', 2500);
      onChange?.();
    },
  });
}

export function openWorkoutSheet(col, { date = todayIso(), onChange } = {}) {
  const entries = store.getAll('body_workout_entries').filter(e => e.column_id === col.id && e.raw_notation);
  const existing = entries.find(e => e.date === date) || null;
  const previous = entries.filter(e => e.date < date).sort((a, b) => String(b.date).localeCompare(String(a.date)))[0] || null;
  const variants = Array.isArray(col.available_variants) && col.available_variants.length ? col.available_variants : ['Standard'];

  return openSheet({
    title: `${col.name} · ${date === todayIso() ? 'Oggi' : relativeDay(date)}`,
    body: `
      <p class="m-muted m-mb-3">${previous ? `Ultima sessione (${esc(previous.date)}): <strong>${esc(previous.raw_notation)}</strong>` : 'Prima sessione registrata per questo esercizio.'}</p>
      <div class="m-field">
        <span class="m-label">Variante rapida</span>
        <div class="m-pills m-pills-wrap">
          ${variants.map(v => `<button type="button" class="m-pill" data-variant="${esc(v)}">${esc(v)}</button>`).join('')}
        </div>
      </div>
      <div class="m-field">
        <label for="mw-raw">Serie e carico (notazione rapida)</label>
        <input id="mw-raw" class="m-input" value="${esc(existing?.raw_notation || '')}" autocomplete="off" placeholder="${col.category === 'cardio' ? 'es. 30 min corsa' : 'es. 20(10,10,10) oppure (12,12,12)'}" />
        <div class="m-hint" data-preview></div>
      </div>
      <div class="m-row2">
        <div class="m-field">
          <label for="mw-rpe">RPE (1–10)</label>
          <input id="mw-rpe" class="m-input" type="text" inputmode="decimal" value="${esc(existing?.rpe ?? '')}" placeholder="es. 8" />
        </div>
        <div class="m-field">
          <label for="mw-feel">Sensazione</label>
          <select id="mw-feel" class="m-select">
            ${[['ottimo', 'Ottima / esplosiva'], ['buono', 'Buona'], ['normale', 'Normale'], ['faticoso', 'Faticosa'], ['dolore_fastidio', 'Fastidio / tensione']].map(([v, l]) => `<option value="${v}" ${(existing?.feeling || 'buono') === v ? 'selected' : ''}>${l}</option>`).join('')}
          </select>
        </div>
      </div>
      <div class="m-field">
        <label for="mw-notes">Note tecniche</label>
        <textarea id="mw-notes" class="m-textarea" rows="2">${esc(existing?.detailed_notes || '')}</textarea>
      </div>`,
    footer: `
      ${existing
        ? '<button type="button" class="m-btn m-btn-danger m-btn-auto" data-del>Elimina</button>'
        : '<button type="button" class="m-btn m-btn-auto" data-sheet-close>Annulla</button>'}
      <button type="button" class="m-btn m-btn-primary" data-save>Salva sessione</button>`,
    onMount(el, close) {
      const raw = el.querySelector('#mw-raw');
      const preview = el.querySelector('[data-preview]');
      const paint = () => {
        const p = parseWorkoutNotation(raw.value, col.category || 'pull');
        preview.textContent = raw.value.trim()
          ? `${p.total_sets} serie · ${p.total_reps} rip.${p.max_load_kg ? ` · carico max ${num(p.max_load_kg)} kg` : ''}`
          : 'Es. 20(10,10,10) = 20 kg × 3 serie da 10. Corpo libero: (12,12,12).';
      };
      paint();
      raw.addEventListener('input', paint);

      el.querySelectorAll('[data-variant]').forEach(b => b.addEventListener('click', () => {
        const v = b.dataset.variant;
        const cur = raw.value.trim();
        const block = v === 'Standard' ? '(10,10,10)' : `${v} (10,10,10)`;
        if (!cur) raw.value = block;
        else if (!cur.toLowerCase().includes(v.toLowerCase())) raw.value = `${cur} + ${block}`;
        raw.focus();
        paint();
      }));

      el.querySelector('[data-save]').addEventListener('click', () => {
        const rawNotation = raw.value.trim();
        if (!rawNotation) {
          raw.focus();
          preview.textContent = 'Inserisci almeno una serie o durata.';
          return;
        }
        store.upsertBodyWorkoutEntry({
          date,
          column_id: col.id,
          raw_notation: rawNotation,
          rpe: Math.min(10, parseFloat(el.querySelector('#mw-rpe').value.replace(',', '.'))) || null,
          feeling: el.querySelector('#mw-feel').value || 'buono',
          detailed_notes: el.querySelector('#mw-notes').value.trim(),
        });
        hapticSuccess();
        close();
        showToast(`${col.name}: sessione salvata.`, 'success', 2500);
        onChange?.();
      });

      el.querySelector('[data-del]')?.addEventListener('click', () => {
        const before = { ...existing };
        store.upsertBodyWorkoutEntry({ date, column_id: col.id, raw_notation: '' });
        hapticWarning();
        close();
        onChange?.();
        showToastWithAction(`${col.name}: sessione rimossa.`, 'Annulla', () => {
          store.upsertBodyWorkoutEntry({
            date,
            column_id: col.id,
            raw_notation: before.raw_notation,
            rpe: before.rpe,
            feeling: before.feeling,
            detailed_notes: before.detailed_notes,
          });
          hapticSuccess();
          onChange?.();
        }, { durationMs: 5000 });
      });
    },
  });
}

/** Selettore rapido da "+ Add": registra subito un esercizio di oggi o apri la biometria. */
export function openQuickBodyPickerSheet({ date = todayIso(), onChange } = {}) {
  const entries = store.getAll('body_workout_entries');
  const columns = store.getBodyColumns();
  const STATUS_ORDER = { optimal: 0, overdue: 1, recovery: 2 };
  const STATUS_TAG = {
    optimal: { cls: 'green', text: 'Pronto' },
    overdue: { cls: 'red', text: 'Da allenare' },
    recovery: { cls: 'blue', text: 'Recupero' },
  };
  const ranked = columns
    .map(col => ({
      col,
      rec: calculateColumnRecoveryStatus(col, entries, date),
      todayEntry: entries.find(e => e.column_id === col.id && e.date === date && e.raw_notation),
    }))
    .sort((a, b) => STATUS_ORDER[a.rec.status] - STATUS_ORDER[b.rec.status]);

  return openSheet({
    title: 'Allenamento & Corpo di oggi',
    body: `
      <button type="button" class="m-btn m-btn-primary m-btn-block m-mb-3" data-open-bio>
        ${mi('body', 19)} Aggiorna Peso, Sonno e Macro di oggi
      </button>
      <div class="m-label m-mb-2">Tocca un esercizio per registrare serie e carico</div>
      <div class="m-list">
        ${ranked.map(({ col, rec, todayEntry }) => {
          const tag = todayEntry ? { cls: 'green', text: 'Fatto' } : (STATUS_TAG[rec.status] || STATUS_TAG.overdue);
          return `
            <button type="button" class="m-row" data-pick-col="${esc(col.id)}">
              <span class="m-icon-badge ${todayEntry || rec.status === 'optimal' ? 'green' : rec.status === 'recovery' ? '' : 'amber'}">${mi('flame', 19)}</span>
              <span class="m-row-main">
                <span class="m-row-title">${esc(col.name)}</span>
                <span class="m-row-sub">${esc(todayEntry ? todayEntry.raw_notation : (rec.lastTrainedDate ? `Ultima: ${relativeDay(rec.lastTrainedDate)}` : 'Mai registrato'))}</span>
              </span>
              <span class="m-row-end"><span class="m-tag ${tag.cls}">${tag.text}</span></span>
            </button>`;
        }).join('')}
      </div>`,
    footer: '<button type="button" class="m-btn" data-sheet-close>Chiudi</button>',
    onMount(el, close) {
      el.querySelector('[data-open-bio]').addEventListener('click', () => {
        close();
        setTimeout(() => openDailyLogSheet({ date, onChange }), 0);
      });
      el.querySelectorAll('[data-pick-col]').forEach(b => b.addEventListener('click', () => {
        const col = columns.find(c => c.id === b.dataset.pickCol);
        close();
        if (col) setTimeout(() => openWorkoutSheet(col, { date, onChange }), 0);
      }));
    },
  });
}

// ---------------------------------------------------------------------------
// Clienti & Stato Pagamenti Preventivi (Nativo Mobile)
// ---------------------------------------------------------------------------

export function openClientQuickSheet(client = null, { onChange } = {}) {
  const isEdit = Boolean(client?.id);
  return formSheet({
    title: isEdit ? 'Modifica cliente' : 'Nuovo cliente',
    fields: [
      { id: 'type', label: 'Tipologia', type: 'choice', value: (client?.type === 'person' || client?.type === 'individual') ? 'person' : 'company', options: [{ value: 'company', label: 'Azienda' }, { value: 'person', label: 'Privato' }] },
      { id: 'company_name', label: 'Azienda / Nome Studio', value: client?.company_name || '', placeholder: 'es. TechCorp S.r.l.' },
      { id: 'first_name', label: 'Nome referente', value: client?.first_name || '', half: true },
      { id: 'last_name', label: 'Cognome', value: client?.last_name || '', half: true },
      { id: 'email', label: 'Email', type: 'email', value: client?.email || '', placeholder: 'info@azienda.it', half: true },
      { id: 'phone', label: 'Telefono', type: 'tel', value: client?.phone || '', placeholder: '+39 333…', half: true },
      { id: 'city', label: 'Città', value: client?.city || '' },
      { id: 'notes', label: 'Note operative', type: 'textarea', rows: 3, value: client?.notes || '' },
    ],
    submitLabel: isEdit ? 'Salva' : 'Crea cliente',
    onSubmit: (v) => {
      if (!v.company_name.trim() && !v.first_name.trim() && !v.last_name.trim()) {
        throw new Error('Inserisci il nome dell\'azienda o del referente.');
      }
      const normalizedType = (v.type === 'person' || v.type === 'individual') ? 'person' : 'company';
      const payload = {
        type: normalizedType,
        company_name: v.company_name.trim(),
        contact_person: `${v.first_name.trim()} ${v.last_name.trim()}`.trim(),
        first_name: v.first_name.trim(),
        last_name: v.last_name.trim(),
        email: v.email.trim(),
        phone: v.phone.trim(),
        city: v.city.trim(),
        notes: v.notes.trim(),
      };
      const saved = isEdit ? store.update('clients', client.id, payload) : store.create('clients', payload);
      if (saved) syncClientToBrain(saved);
      showToast(isEdit ? 'Cliente aggiornato.' : 'Cliente aggiunto.', 'success', 2500);
      onChange?.(saved);
    },
  });
}

export function openQuotePaymentSheet(quoteId, { onChange } = {}) {
  const details = store.getQuoteWithDetails(quoteId);
  if (!details?.quote) return;
  const { quote, items, extraServices, payments } = details;
  const totals = calculateQuoteTotals(quote, items, extraServices);
  const balance = calculatePaymentBalance(totals.finalEffectiveTotal, payments);

  openSheet({
    title: `Preventivo ${quote.quote_number || ''}`,
    body: `
      <p class="m-muted m-mb-3">${esc(quote.title || 'Preventivo')} · Generazione PDF completa e modifica righe disponibili su Vista Desktop.</p>
      <div class="m-stat-grid m-mb-3">
        <div class="m-stat"><span class="m-stat-label">Totale</span><span class="m-stat-value m-stat-value-sm">${eur(totals.finalEffectiveTotal)}</span></div>
        <div class="m-stat"><span class="m-stat-label">Incassato</span><span class="m-stat-value m-stat-value-sm m-tone-green">${eur(balance.collectedAmount)}</span></div>
        <div class="m-stat"><span class="m-stat-label">Residuo</span><span class="m-stat-value m-stat-value-sm ${balance.residualAmount > 0 ? 'm-tone-red' : 'm-tone-sec'}">${eur(balance.residualAmount)}</span></div>
      </div>
      <div class="m-row2">
        <div class="m-field">
          <label for="qp-quote-status">Stato preventivo</label>
          <select id="qp-quote-status" class="m-select">
            ${['bozza', 'inviato', 'accettato', 'rifiutato', 'scaduto'].map(s => `<option value="${s}" ${(quote.status || 'bozza') === s ? 'selected' : ''}>${s.charAt(0).toUpperCase() + s.slice(1)}</option>`).join('')}
          </select>
        </div>
        <div class="m-field">
          <label for="qp-work-status">Avanzamento</label>
          <select id="qp-work-status" class="m-select">
            ${['Da iniziare', 'In lavorazione', 'In revisione', 'Completato', 'Consegnato'].map(s => `<option value="${s}" ${(quote.work_status || 'Da iniziare') === s ? 'selected' : ''}>${s}</option>`).join('')}
          </select>
        </div>
      </div>
      <div class="m-section m-mt-2">
        <div class="m-section-head">
          <h2>Pagamenti registrati</h2>
          <button type="button" class="m-link" data-add-pay>+ Registra incasso</button>
        </div>
        <div class="m-list">
          ${payments.length ? payments.map(p => `
            <div class="m-row">
              <span class="m-row-main">
                <span class="m-row-title">${esc((p.type || 'acconto').toUpperCase())} · ${eur(p.amount, { decimals: 2 })}</span>
                <span class="m-row-sub">${esc(String(p.payment_date || p.due_date || '').slice(0, 10) || '—')} · ${esc(p.status || 'incassato')}</span>
              </span>
              <button type="button" class="m-icon-btn" data-del-pay="${esc(p.id)}" aria-label="Rimuovi pagamento">${mi('trash', 17)}</button>
            </div>`).join('') : '<div class="m-empty">Nessun pagamento registrato.</div>'}
        </div>
      </div>`,
    footer: `
      <button type="button" class="m-btn m-btn-auto" data-sheet-close>Chiudi</button>
      <button type="button" class="m-btn m-btn-primary" data-save-q>Salva stato</button>`,
    onMount(el, close) {
      el.querySelector('[data-save-q]').addEventListener('click', () => {
        store.update('quotes', quoteId, {
          status: el.querySelector('#qp-quote-status').value,
          work_status: el.querySelector('#qp-work-status').value,
        });
        hapticSuccess();
        close();
        showToast('Stato preventivo aggiornato.', 'success', 2200);
        onChange?.();
      });

      el.querySelectorAll('[data-del-pay]').forEach(b => b.addEventListener('click', () => {
        const pid = b.dataset.delPay;
        store.moveToTrash('payments', pid);
        hapticWarning();
        onChange?.();
        close();
        setTimeout(() => openQuotePaymentSheet(quoteId, { onChange }), 0);
      }));

      el.querySelector('[data-add-pay]').addEventListener('click', () => {
        close();
        setTimeout(() => {
          formSheet({
            title: `Incasso · ${quote.quote_number || ''}`,
            fields: [
              { id: 'type', label: 'Tipo', type: 'choice', value: balance.residualAmount > 0 && payments.length > 0 ? 'saldo' : 'acconto', options: [{ value: 'acconto', label: 'Acconto' }, { value: 'saldo', label: 'Saldo' }] },
              { id: 'amount', label: 'Importo (€)', type: 'number', value: balance.residualAmount > 0 ? balance.residualAmount : '', required: true, half: true },
              { id: 'date', label: 'Data', type: 'date', value: todayIso(), half: true },
              { id: 'status', label: 'Stato', type: 'select', value: 'incassato', options: [{ value: 'incassato', label: 'Incassato' }, { value: 'in_attesa', label: 'In attesa' }] },
              { id: 'method', label: 'Metodo', value: 'Bonifico' },
            ],
            submitLabel: 'Registra',
            onSubmit: (v) => {
              const amt = Math.abs(parseFloat(String(v.amount).replace(',', '.')));
              if (!Number.isFinite(amt) || amt <= 0) throw new Error('Inserisci un importo valido.');
              store.create('payments', {
                quote_id: quoteId,
                client_id: quote.client_id || null,
                type: v.type || 'acconto',
                amount: amt,
                status: v.status || 'incassato',
                due_date: v.date || todayIso(),
                payment_date: v.status === 'incassato' ? (v.date || todayIso()) : null,
                method: v.method.trim() || 'Bonifico',
              });
              showToast('Pagamento registrato.', 'success', 2500);
              onChange?.();
              setTimeout(() => openQuotePaymentSheet(quoteId, { onChange }), 210);
            },
          });
        }, 0);
      });
    },
  });
}

// ---------------------------------------------------------------------------
// Cattura rapida IA + Coda Appunti
// ---------------------------------------------------------------------------

export function describeApplied(a) {
  const bits = [];
  if (a.finance) bits.push(`${a.finance} ${a.finance === 1 ? 'movimento' : 'movimenti'}`);
  if (a.trading) bits.push(`${a.trading} ${a.trading === 1 ? 'articolo' : 'articoli'}`);
  if (a.todos) bits.push(`${a.todos} to-do`);
  if (a.appointments) bits.push(`${a.appointments} in agenda`);
  if (a.body) bits.push(a.workouts ? `corpo (${a.workouts} esercizi)` : 'diario corpo');
  return bits.join(' · ');
}

export async function runAiCapture(text, { onChange, imageBase64 = null, imageMimeType = null, audioBase64 = null, audioMimeType = null, activeModule = 'dashboard' } = {}) {
  const pending = showToast('Elaborazione IA in corso…', 'info', 60000);
  try {
    const result = await processAiPrompt({
      prompt: text,
      imageBase64,
      imageMimeType,
      audioBase64,
      audioMimeType,
      activeModule,
    });
    pending?.remove?.();
    const applied = applyAiResultToStore(result);
    const summary = describeApplied(applied);
    onChange?.();
    if (!summary) {
      showToast(
        `Nessuna azione automatica salvata.${applied.clientsPending ? ' Nuovo cliente rilevato: confermalo su Desktop.' : ''}`,
        'info',
        5000,
      );
      return true;
    }
    showToastWithAction(`Salvato: ${summary}`, 'Annulla', () => {
      undoAiResult(applied.undo);
      onChange?.();
      showToast('Operazione annullata.', 'info', 2500);
    }, { durationMs: 5000 });
    return true;
  } catch (err) {
    pending?.remove?.();
    if (text && !imageBase64 && !audioBase64) {
      showToastWithAction(`IA non raggiungibile: ${err.message}`, 'Metti in coda', () => {
        store.addQueuedNote(text, 'web');
        showToast('Nota aggiunta in coda.', 'success', 3000);
        onChange?.();
      }, { type: 'error', durationMs: 10000 });
    } else {
      showToast(`Errore IA: ${err.message}`, 'error', 6000);
    }
    return false;
  }
}

// ---------------------------------------------------------------------------
// Progetti
// ---------------------------------------------------------------------------

export function openProjectSheet(project = null, { onChange } = {}) {
  const isEdit = Boolean(project?.id);
  const p = project || {};
  return formSheet({
    title: isEdit ? 'Modifica Progetto' : 'Nuovo Progetto',
    fields: [
      { id: 'name', label: 'Nome progetto', value: p.name || '', required: true, placeholder: 'es. Niolab YouTube, Niobase...' },
      {
        id: 'status',
        label: 'Stato',
        type: 'select',
        value: p.status || 'active',
        options: [
          { value: 'idea', label: 'Idea' },
          { value: 'active', label: 'Attivo' },
          { value: 'paused', label: 'In pausa' },
          { value: 'completed', label: 'Completato' },
          { value: 'archived', label: 'Archiviato' },
        ],
      },
      { id: 'category', label: 'Categoria', value: p.category || 'personale', placeholder: 'es. prodotto, contenuti, studio' },
      { id: 'description', label: 'Obiettivo / Descrizione', value: p.description || '', placeholder: 'Cosa stai costruendo?' },
      { id: 'notes', label: 'Note', type: 'textarea', rows: 3, value: p.notes || '' },
    ],
    submitLabel: isEdit ? 'Salva' : 'Crea progetto',
    danger: isEdit ? {
      label: 'Elimina',
      onClick: (close) => { close(); trashWithUndo('projects', project.id, 'Progetto', onChange); },
    } : null,
    onSubmit: (v) => {
      const payload = {
        name: v.name.trim(),
        status: v.status || 'active',
        category: v.category?.trim() || 'personale',
        description: v.description?.trim() || '',
        notes: v.notes?.trim() || '',
      };
      if (isEdit) store.update('projects', project.id, payload);
      else store.create('projects', { ...payload, color: '#0066CC', links: [] });
      showToast(isEdit ? 'Progetto aggiornato.' : 'Progetto creato.', 'success', 2500);
      onChange?.();
    },
  });
}

// ---------------------------------------------------------------------------
// Pasti & Nutrizione (Raccolta Alimenti + Fallback rapido Calorie/Macro)
// ---------------------------------------------------------------------------

const parsePositiveOptional = (raw) => {
  const s = String(raw ?? '').trim().replace(',', '.');
  if (!s) return 0;
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n);
};

/** Log rapido calorie/macro (somma ai totali del giorno con Undo). Usato come fallback o scelta rapida. */
export function openQuickMacroMealSheet({ date = todayIso(), onChange } = {}) {
  const log = store.getAll('body_daily_logs').find(l => l.date === date) || {};
  return formSheet({
    title: `Pasto rapido · ${date === todayIso() ? 'Oggi' : relativeDay(date)}`,
    intro: 'Inserisci calorie e/o macro del pasto: verranno sommati ai totali del giorno.',
    fields: [
      { id: 'label', label: 'Descrizione (opz.)', value: '', placeholder: 'es. Pranzo, Yogurt greco…' },
      { id: 'calories_kcal', label: 'Calorie (kcal)', type: 'number', value: '', placeholder: 'es. 520', half: true },
      { id: 'protein_g', label: 'Proteine (g)', type: 'number', value: '', placeholder: 'es. 35', half: true },
      { id: 'carbs_g', label: 'Carboidrati (g)', type: 'number', value: '', placeholder: 'es. 60', half: true },
      { id: 'fat_g', label: 'Grassi (g)', type: 'number', value: '', placeholder: 'es. 14', half: true },
    ],
    submitLabel: 'Aggiungi pasto',
    onSubmit: (v) => {
      const addKcal = parsePositiveOptional(v.calories_kcal);
      const addPro = parsePositiveOptional(v.protein_g);
      const addCarbs = parsePositiveOptional(v.carbs_g);
      const addFat = parsePositiveOptional(v.fat_g);
      if (addKcal === null || addPro === null || addCarbs === null || addFat === null) {
        throw new Error('Inserisci solo valori numerici positivi.');
      }
      if (addKcal === 0 && addPro === 0 && addCarbs === 0 && addFat === 0) {
        throw new Error('Inserisci almeno un valore (kcal o macro).');
      }

      const prev = {
        calories_kcal: log.calories_kcal ?? null,
        protein_g: log.protein_g ?? null,
        carbs_g: log.carbs_g ?? null,
        fat_g: log.fat_g ?? null,
      };
      const next = { date };
      if (addKcal > 0) next.calories_kcal = (Number(log.calories_kcal) || 0) + addKcal;
      if (addPro > 0) next.protein_g = (Number(log.protein_g) || 0) + addPro;
      if (addCarbs > 0) next.carbs_g = (Number(log.carbs_g) || 0) + addCarbs;
      if (addFat > 0) next.fat_g = (Number(log.fat_g) || 0) + addFat;

      store.upsertBodyDailyLog(next);
      onChange?.();
      const title = v.label.trim() || `${addKcal || '—'} kcal`;
      showToastWithAction(`Pasto aggiunto: ${title}`, 'Annulla', () => {
        store.upsertBodyDailyLog({ date, ...prev });
        hapticLight();
        onChange?.();
      }, { durationMs: 6000 });
    },
  });
}

/**
 * Apre il selettore Pasto da raccolta Alimenti collegata a Corpo.
 * Se l'utente non ha ancora una raccolta alimenti, apre automaticamente il log rapido calorie/macro.
 * Accetta sia `(date, onChange)` sia `({ date, onChange })`.
 */
export async function openMobileMealSheet(dateOrOpts = {}, maybeOnChange = null) {
  const logDate = typeof dateOrOpts === 'string' ? dateOrOpts : (dateOrOpts?.date || todayIso());
  const onChange = typeof dateOrOpts === 'string' ? maybeOnChange : dateOrOpts?.onChange;

  try {
    const { openAddFoodSheet } = await import('./views/m-nutrition.js');
    return openAddFoodSheet({ date: logDate, onChange });
  } catch {
    return openQuickMacroMealSheet({ date: logDate, onChange });
  }
}

export async function openLegacyCollectionMealSheet(dateOrOpts = {}, maybeOnChange = null) {
  const logDate = typeof dateOrOpts === 'string' ? dateOrOpts : (dateOrOpts?.date || todayIso());
  const onChange = typeof dateOrOpts === 'string' ? maybeOnChange : dateOrOpts?.onChange;

  const col = listCollections().find(c => c.bridge_config?.type === 'scale_and_sum_to_body');
  if (!col) {
    return openQuickMacroMealSheet({ date: logDate, onChange });
  }

  let summary = { topUsed: [] };
  let items = [];
  try {
    summary = await getCollectionSummary(col.id, { topN: 6 });
    items = (await listCollectionItems(col.id, { search: '', page: 1, pageSize: 20 })).items || [];
  } catch {
    return openQuickMacroMealSheet({ date: logDate, onChange });
  }

  let picked = null;

  return openSheet({
    title: 'Aggiungi Pasto',
    body: `
      <div class="m-mb-2" style="display:flex;justify-content:flex-end;">
        <button type="button" class="m-link" id="mm-manual-btn">+ Inserimento rapido kcal/macro</button>
      </div>
      <input type="search" id="mm-search" class="m-input m-mb-2" placeholder="Cerca alimento (es. riso, pollo)…" autocomplete="off" />
      <div id="mm-pick-box"></div>
      <div id="mm-top" class="m-choice-row m-mb-2" style="flex-wrap:wrap;">
        ${(summary.topUsed || []).map(it => `<button type="button" class="m-pill" data-mm-id="${esc(it.id)}">+ ${esc(it.title)}</button>`).join('')}
      </div>
      <div class="m-list" id="mm-list"></div>`,
    footer: '<button type="button" class="m-btn" data-sheet-close>Chiudi</button>',
    onMount(el, close) {
      el.querySelector('#mm-manual-btn')?.addEventListener('click', () => {
        hapticLight();
        close();
        setTimeout(() => openQuickMacroMealSheet({ date: logDate, onChange }), 0);
      });

      const map = new Map();
      const paintList = () => {
        map.clear();
        [...(summary.topUsed || []), ...items].forEach(it => map.set(it.id, it));
        const host = el.querySelector('#mm-list');
        host.innerHTML = items.length ? items.map(it => {
          const srv = resolveItemBaseServing(it, col.bridge_config);
          const kcal = it.data?.kcal_per_100g ?? it.data?.kcal ?? it.data?.calories ?? '—';
          return `
            <button type="button" class="m-row" data-mm-id="${esc(it.id)}">
              <span class="m-row-main">
                <span class="m-row-title">${esc(it.title)}</span>
                <span class="m-row-sub">${esc(String(kcal))} kcal / ${srv.quantity}${esc(srv.unit)}</span>
              </span>
              <span class="m-row-end"><span class="m-tag green">Scegli</span></span>
            </button>`;
        }).join('') : '<div class="m-empty">Nessun alimento trovato. Usa "Inserimento rapido kcal/macro".</div>';
      };

      const paintPick = () => {
        const box = el.querySelector('#mm-pick-box');
        if (!picked) { box.innerHTML = ''; return; }
        const srv = resolveItemBaseServing(picked, col.bridge_config);
        box.innerHTML = `
          <div class="m-card m-card-compact m-mb-2">
            <div class="m-row-title m-mb-2">${esc(picked.title)}</div>
            <div style="display:flex;gap:8px;align-items:center;">
              <input type="text" inputmode="decimal" pattern="[0-9]*[.,]?[0-9]*" id="mm-qty" class="m-input" style="flex:1;" value="${esc(String(srv.quantity || 100))}" />
              <span class="m-small">${esc(srv.unit || 'g')}</span>
              <button type="button" class="m-btn m-btn-primary m-btn-auto" id="mm-save">Aggiungi</button>
            </div>
          </div>`;
        box.querySelector('#mm-save').addEventListener('click', async (ev) => {
          const qty = parseFloat(String(box.querySelector('#mm-qty').value || '').replace(',', '.')) || 0;
          if (qty <= 0) return;
          ev.currentTarget.disabled = true;
          try {
            const res = await logCollectionUsage({
              collectionId: col.id,
              item: picked,
              quantity: qty,
              unit: srv.unit || 'g',
              logDate,
            });
            hapticSuccess();
            close();
            onChange?.();
            showToastWithAction(`Aggiunto: ${picked.title} (${qty} ${srv.unit || 'g'})`, 'Annulla', async () => {
              await undoCollectionLogActions([res.undoToken]);
              hapticLight();
              onChange?.();
            }, { durationMs: 6000 });
          } catch (err) {
            ev.currentTarget.disabled = false;
            showToast(err.message, 'error', 4000);
          }
        });
      };

      paintList();

      let timer = null;
      el.querySelector('#mm-search').addEventListener('input', (e) => {
        const q = e.target.value;
        clearTimeout(timer);
        timer = setTimeout(async () => {
          items = (await listCollectionItems(col.id, { search: q, page: 1, pageSize: 20 })).items || [];
          paintList();
        }, 160);
      });

      el.addEventListener('click', (e) => {
        const b = e.target.closest('[data-mm-id]');
        if (!b) return;
        const found = map.get(b.dataset.mmId);
        if (found) {
          hapticLight();
          picked = found;
          paintPick();
        }
      });
    },
  });
}
