// src/services/store.js
// Central Data Access and Storage Layer for Gestionale
// Supports Local Database (IndexedDB / LocalStorage) and Supabase Cloud Sync with RLS

import { generateId } from '../utils/id.js';
import { DEFAULT_BODY_COLUMNS, parseWorkoutNotation } from '../utils/body-parser.js';
import { DEFAULT_AI_ROUTING } from './ai-router.js';
import { localCache, LOCAL_ONLY_SETTINGS } from './local-cache.js';
import {
  getRecurrenceDates,
  getRecurrenceStart,
  isRecurringParent,
  legacyExpenseToTransaction,
  localTodayIso,
  normalizeFrequency,
  normalizeTradingItem,
  normalizeTransaction,
  summarizeFinancials,
  summarizeTrading,
} from './finances.js';

export const DEFAULT_NUTRITION_TARGETS = {
  enabled: true,
  calories: 2200,
  protein: 150,
  carbs: 220,
  fat: 70,
};

export const DEFAULT_HOME_QUICK_ADDS = ['meal', 'todo', 'expense', 'workout'];

export function normalizeUiPreferences(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const list = Array.isArray(src.homeQuickAdds)
    ? [...new Set(src.homeQuickAdds.map(x => String(x || '').trim()).filter(Boolean))].slice(0, 4)
    : [];
  return {
    ...src,
    homeQuickAdds: list.length > 0 ? list : [...DEFAULT_HOME_QUICK_ADDS],
  };
}

export const defaultUserProfile = {
  display_name: '',
  is_admin: false,
  nutrition_targets: { ...DEFAULT_NUTRITION_TARGETS },
  extra: {
    ui_preferences: {
      homeQuickAdds: [...DEFAULT_HOME_QUICK_ADDS],
    },
  },
};

export function normalizeUserProfile(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const rawTargets = src.nutrition_targets && typeof src.nutrition_targets === 'object' ? src.nutrition_targets : {};
  const rawExtra = src.extra && typeof src.extra === 'object' && !Array.isArray(src.extra) ? src.extra : {};
  const num = (v, fallback) => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? Math.round(n) : fallback;
  };
  return {
    display_name: typeof src.display_name === 'string' ? src.display_name : '',
    is_admin: Boolean(src.is_admin),
    nutrition_targets: {
      enabled: rawTargets.enabled !== false,
      calories: num(rawTargets.calories, DEFAULT_NUTRITION_TARGETS.calories),
      protein: num(rawTargets.protein, DEFAULT_NUTRITION_TARGETS.protein),
      carbs: num(rawTargets.carbs, DEFAULT_NUTRITION_TARGETS.carbs),
      fat: num(rawTargets.fat, DEFAULT_NUTRITION_TARGETS.fat),
    },
    extra: {
      ...rawExtra,
      ui_preferences: normalizeUiPreferences(rawExtra.ui_preferences),
    },
    ...(src.updated_at ? { updated_at: src.updated_at } : {}),
  };
}

function stripDeviceSecrets(settings = {}) {
  const clean = { ...settings };
  for (const key of LOCAL_ONLY_SETTINGS) {
    delete clean[key];
  }
  return clean;
}

export const defaultSettings = {
  app_name: 'Gestionale',
  logo_url: '',
  app_icon_url: '',
  primary_color: '#1e293b',
  accent_color: '#2563eb',
  business_name: '',
  owner_name: '',
  address: '',
  city: '',
  postal_code: '',
  vat_number: '',
  fiscal_code: '',
  email: '',
  phone: '',
  pec: '',
  sdi_code: '',
  currency: 'EUR',
  currency_symbol: '€',
  language: 'it',
  timezone: 'Europe/Rome',
  date_format: 'DD/MM/YYYY',
  quote_default_validity_days: 30,
  quote_default_conditions: 'Pagamento: 30% acconto all\'accettazione, saldo alla consegna dei lavori.',
  fiscal_levy_name: 'Cassa Previdenziale',
  fiscal_levy_percent: 4.0,
  fiscal_levy_enabled: false,
  vat_percent: 22.0,
  vat_enabled: false,
  google_calendar_connected: false,
  google_calendar_id: '',
  google_sync_last_at: null,
  notion_connected: false,
  notion_database_id: '',
  notion_sync_last_at: null,
  gemini_api_key: '',
  openai_api_key: '',      // chiave personale facoltativa: resta solo su questo dispositivo (di norma la chiave sta sul server)
  anthropic_api_key: '',   // chiave personale Claude facoltativa: resta solo su questo dispositivo
  vision_provider: 'gemini', // provider Foto IA Vision BYOK ('gemini' | 'openai' | 'claude') — resta solo su questo dispositivo
  vision_api_key: '',        // chiave personale Foto IA Vision BYOK — resta solo su questo dispositivo
  openai_chat_model: '',   // vuoto = scelta automatica del modello "mini" più recente
  ai_cache_enabled: true,  // cache L1/L2 delle risposte ripetute (attiva di default)
  ai_cache_ttl_days: 7,    // durata cache risposte in giorni
  ai_routing: {
    providerOrder: [...DEFAULT_AI_ROUTING.providerOrder],
    tiers: {
      fast: { ...DEFAULT_AI_ROUTING.tiers.fast },
      balanced: { ...DEFAULT_AI_ROUTING.tiers.balanced },
      strong: { ...DEFAULT_AI_ROUTING.tiers.strong },
    },
  },
  dev_hourly_rate: 50,
  business_type: 'software_dev',
  github_token: '',
  supabase_url: '',
  supabase_anon_key: '',
  telegram_bot_token: '',
  telegram_allowed_user_id: '',
  telegram_connected: false,
};

// Collezioni "alias" retrocompatibili: la vecchia collezione `expenses` è ora una vista su
// `finance_transactions` filtrata per type = 'expense' (lettura e scrittura passano dal nuovo ledger).
const COLLECTION_ALIASES = {
  expenses: {
    target: 'finance_transactions',
    filter: item => item.type === 'expense',
    defaults: { type: 'expense' },
  },
};

// Collezioni con elementi cestinabili (Soft Delete) mostrate nella sezione Cestino
// Collezioni che notificano gli hook di sincronizzazione (Second Brain, coda appunti -> Supabase)
const ENTITY_HOOK_COLLECTIONS = new Set([
  'clients', 'projects', 'quotes', 'todos', 'appointments', 'body_daily_logs', 'body_workout_entries', 'ai_note_queue',
]);

const TRASHABLE_COLLECTIONS = [
  'clients', 'projects', 'quotes', 'todos', 'appointments', 'finance_transactions', 'trading_items',
  'services_catalog', 'payments', 'brain_memories', 'food_diary_entries',
];

function createEmptyData() {
  return {
    settings: { ...defaultSettings },
    user_profile: normalizeUserProfile(defaultUserProfile),
    clients: [],
    projects: [],
    quotes: [],
    quote_items: [],
    quote_item_images: [],
    quote_extra_services: [],
    payments: [],
    todos: [],
    appointments: [],
    finance_transactions: [],
    trading_items: [],
    ai_note_queue: [],
    services_catalog: [],
    trash: [],
    brain_memories: [],
    brain_facts: [],
    brain_nodes: [],
    brain_edges: [],
    body_exercise_columns: [],
    body_daily_logs: [],
    body_workout_entries: [],
    food_diary_entries: [],
    food_catalog: [],
    telegram_pending_actions: [],
    telegram_bot_subscribers: [],
    brain_documents: [],
    brain_assistant_profiles: [],
    brain_collection_folders: [],
    brain_collections: [],
    brain_collection_items: [],
    brain_collection_logs: [],
    brain_waiting_items: [],
  };
}

class Store {
  constructor() {
    this.data = createEmptyData();
    this.currentUserId = null;
    this.listeners = new Set();
    this.entityHooks = new Set();
    this._batchDepth = 0;
    this._dirty = false;
    this.saveHooks = new Set();
    this.bulkDeleteAllowedUntil = 0;
    this.init();
  }

  init() {
    try {
      // Pulizia una tantum delle vecchie chiavi localStorage (5 MB): preserva prima le chiavi API locali
      localCache.purgeLegacyLocalStorage();
      const secrets = localCache.readDeviceSecrets();
      if (Object.keys(secrets).length > 0) {
        this.data.settings = { ...this.data.settings, ...secrets };
      }
    } catch (err) {
      console.warn('Errore inizializzazione store locale:', err);
    }
  }

  /**
   * Carica la cache IndexedDB isolata per `userId` prima dell'avvio di `cloud.start()`.
   * Non invoca `save()` né i `saveHooks` (nessun push cloud spurio).
   */
  async loadForUser(userId) {
    this.currentUserId = userId || null;
    localCache.setActiveUserId(this.currentUserId);

    const secrets = localCache.readDeviceSecrets();
    const fresh = createEmptyData();

    if (userId) {
      const cached = await localCache.readUserData(userId);
      if (cached && typeof cached === 'object') {
        Object.assign(fresh, cached);
        fresh.settings = {
          ...defaultSettings,
          ...(cached.settings && typeof cached.settings === 'object' ? cached.settings : {}),
          ...secrets,
        };
        fresh.user_profile = normalizeUserProfile(cached.user_profile);
      } else {
        fresh.settings = { ...defaultSettings, ...secrets };
      }
    } else {
      fresh.settings = { ...defaultSettings, ...secrets };
    }

    this.data = fresh;
    this.migrateLegacyExpenses();
    this.notify();
    return this.data;
  }

  /**
   * Svuota lo store in memoria al logout SENZA invocare `save()` né `allowBulkDelete()`.
   * Preserva solo le chiavi segrete per-dispositivo (`LOCAL_ONLY_SETTINGS`) necessarie per il client Supabase.
   */
  resetInMemory() {
    this.currentUserId = null;
    localCache.setActiveUserId(null);
    const secrets = localCache.readDeviceSecrets();
    const empty = createEmptyData();
    empty.settings = { ...defaultSettings, ...secrets };
    this.data = empty;
    this._dirty = false;
    this._batchDepth = 0;
    this.emitEntityChange('*', 'clear', null);
    this.notify();
  }

  /**
   * Sposta le eventuali vecchie spese (data.expenses, es. da localStorage precedente o da un backup)
   * nel ledger unificato finance_transactions con type = 'expense'. Idempotente: salta gli id già presenti.
   * @returns {number} numero di spese migrate
   */
  migrateLegacyExpenses() {
    const legacy = this.data.expenses;
    if (!Array.isArray(legacy)) return 0;
    if (!Array.isArray(this.data.finance_transactions)) this.data.finance_transactions = [];

    const known = new Set(this.data.finance_transactions.map(t => t.id));
    const nowIso = new Date().toISOString();
    let moved = 0;
    for (const exp of legacy) {
      if (!exp) continue;
      const id = exp.id || generateId();
      if (known.has(id)) continue;
      this.data.finance_transactions.push({
        ...legacyExpenseToTransaction(exp),
        id,
        is_deleted: Boolean(exp.is_deleted),
        created_at: exp.created_at || nowIso,
        updated_at: exp.updated_at || nowIso,
      });
      known.add(id);
      moved++;
    }
    delete this.data.expenses;
    return moved;
  }

  // Raggruppa più scritture in un unico salvataggio/notifica (import massivi, generazione ricorrenze)
  runBatch(fn) {
    this._batchDepth++;
    try {
      return fn();
    } finally {
      this._batchDepth--;
      if (this._batchDepth === 0 && this._dirty) {
        this._dirty = false;
        this.save();
      }
    }
  }

  // Inserisce N record della stessa collezione con un solo salvataggio
  createBatch(collection, items = []) {
    const created = [];
    this.runBatch(() => {
      for (const item of items) {
        created.push(this.create(collection, item));
      }
    });
    return created;
  }

  save() {
    if (this._batchDepth > 0) {
      this._dirty = true;
      return;
    }
    try {
      // Chiavi API/segrete locali: restano solo su questo dispositivo (separazione netta dal cloud)
      localCache.writeDeviceSecrets(this.data.settings);
      // Cache dati utente: scrittura asincrona coalesced su IndexedDB isolato per `user_id`
      if (this.currentUserId) {
        localCache.writeUserData(this.currentUserId, {
          ...this.data,
          settings: stripDeviceSecrets(this.data.settings),
        });
      }
      this.notify();
    } catch (err) {
      console.error('Errore nel salvataggio del database locale:', err);
    }
    // Hook di sincronizzazione (cloud): indipendente dalla disponibilità di localStorage/IndexedDB
    for (const hook of this.saveHooks) {
      try {
        hook();
      } catch (err) {
        console.warn('Errore nel hook di salvataggio:', err);
      }
    }
  }

  /** Registra una funzione chiamata dopo ogni salvataggio (usata dalla sincronizzazione cloud). */
  onSave(hook) {
    this.saveHooks.add(hook);
    return () => this.saveHooks.delete(hook);
  }

  /** Autorizza per qualche secondo le eliminazioni di massa (reset, svuota cestino, ripristino backup). */
  allowBulkDelete(ms = 15000) {
    this.bulkDeleteAllowedUntil = Date.now() + ms;
  }

  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  onEntityChange(hook) {
    this.entityHooks.add(hook);
    return () => this.entityHooks.delete(hook);
  }

  emitEntityChange(collection, action, item) {
    for (const hook of this.entityHooks) {
      try {
        hook(collection, action, item);
      } catch (err) {
        console.warn('Errore nel hook di sincronizzazione entità:', err);
      }
    }
  }

  notify() {
    for (const listener of this.listeners) {
      try {
        listener(this.data);
      } catch (err) {
        console.error('Errore nel listener dello store:', err);
      }
    }
  }

  // --- SETTINGS ---
  getSettings() {
    return { ...this.data.settings };
  }

  updateSettings(partial) {
    this.data.settings = { ...this.data.settings, ...partial, updated_at: new Date().toISOString() };
    this.save();
    return this.data.settings;
  }

  // --- USER PROFILE & NUTRITION TARGETS ---
  getUserProfile() {
    const p = normalizeUserProfile(this.data.user_profile);
    return {
      ...p,
      nutrition_targets: { ...p.nutrition_targets },
      extra: {
        ...p.extra,
        ui_preferences: {
          ...p.extra.ui_preferences,
          homeQuickAdds: [...p.extra.ui_preferences.homeQuickAdds],
        },
      },
    };
  }

  updateUserProfile(partial = {}) {
    const current = normalizeUserProfile(this.data.user_profile);
    const nextTargets = partial.nutrition_targets && typeof partial.nutrition_targets === 'object'
      ? { ...current.nutrition_targets, ...partial.nutrition_targets }
      : current.nutrition_targets;
    const partialExtra = partial.extra && typeof partial.extra === 'object' && !Array.isArray(partial.extra)
      ? partial.extra
      : null;
    const nextExtra = partialExtra
      ? {
          ...current.extra,
          ...partialExtra,
          ui_preferences: partialExtra.ui_preferences && typeof partialExtra.ui_preferences === 'object'
            ? { ...current.extra.ui_preferences, ...partialExtra.ui_preferences }
            : current.extra.ui_preferences,
        }
      : current.extra;
    this.data.user_profile = {
      ...normalizeUserProfile({
        ...current,
        ...partial,
        nutrition_targets: nextTargets,
        extra: nextExtra,
      }),
      updated_at: new Date().toISOString(),
    };
    this.save();
    return this.getUserProfile();
  }

  // --- GENERIC CRUD CON SOFT-DELETE (CESTINO) ---
  // Risolve un nome di collezione (anche alias legacy come `expenses`) nella collezione reale
  _resolveCollection(collection) {
    const alias = COLLECTION_ALIASES[collection];
    return alias
      ? { name: alias.target, filter: alias.filter, defaults: alias.defaults }
      : { name: collection, filter: null, defaults: null };
  }

  // Campi derivati / normalizzazioni per le collezioni finanziarie (mirror delle colonne SQL)
  _applyDerivedFields(collection, item) {
    if (collection === 'finance_transactions') return normalizeTransaction(item);
    if (collection === 'trading_items') return normalizeTradingItem(item);
    return item;
  }

  getAll(collection, includeDeleted = false) {
    const { name, filter } = this._resolveCollection(collection);
    let list = this.data[name] || [];
    if (filter) list = list.filter(filter);
    if (includeDeleted) return list;
    return list.filter(item => !item.is_deleted);
  }

  getById(collection, id) {
    const { name, filter } = this._resolveCollection(collection);
    const list = this.data[name] || [];
    return list.find(item => item.id === id && (!filter || filter(item))) || null;
  }

  create(collection, item) {
    const { name, defaults } = this._resolveCollection(collection);
    collection = name;
    if (!this.data[collection]) {
      this.data[collection] = [];
    }
    const newItem = {
      id: item.id || generateId(),
      ...this._applyDerivedFields(collection, { ...item, ...(defaults || {}) }),
      is_deleted: false,
      created_at: item.created_at || new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    this.data[collection].unshift(newItem);
    this.save();
    if (ENTITY_HOOK_COLLECTIONS.has(collection)) {
      this.emitEntityChange(collection, 'create', newItem);
    }
    return newItem;
  }

  update(collection, id, partial) {
    const { name, filter } = this._resolveCollection(collection);
    collection = name;
    const list = this.data[collection] || [];
    const index = list.findIndex(item => item.id === id && (!filter || filter(item)));
    if (index === -1) return null;

    list[index] = {
      ...this._applyDerivedFields(collection, { ...list[index], ...partial }),
      updated_at: new Date().toISOString(),
    };
    this.save();
    if (ENTITY_HOOK_COLLECTIONS.has(collection)) {
      this.emitEntityChange(collection, 'update', list[index]);
    }
    return list[index];
  }

  // Sposta nel cestino (Soft Delete)
  moveToTrash(collection, id) {
    const item = this.getById(collection, id);
    if (!item) return false;

    this.update(collection, id, {
      is_deleted: true,
      deleted_at: new Date().toISOString(),
      original_collection: collection,
    });
    return true;
  }

  // Ripristina dal cestino
  restoreFromTrash(collection, id) {
    const item = this.getById(collection, id);
    if (!item) return false;

    this.update(collection, id, {
      is_deleted: false,
      deleted_at: null,
    });
    return true;
  }

  // Eliminazione definitiva
  permanentDelete(collection, id) {
    const { name, filter } = this._resolveCollection(collection);
    if (!this.data[name]) return false;
    const removed = this.data[name].filter(item => item.id === id && (!filter || filter(item)));
    this.data[name] = this.data[name].filter(item => !(item.id === id && (!filter || filter(item))));
    this.save();
    if (removed.length > 0 && ENTITY_HOOK_COLLECTIONS.has(name)) {
      for (const item of removed) this.emitEntityChange(name, 'delete', item);
    }
    return true;
  }

  // Raccoglie tutti gli elementi attualmente nel cestino
  getAllTrash() {
    const results = [];
    for (const col of TRASHABLE_COLLECTIONS) {
      const items = (this.data[col] || []).filter(item => item.is_deleted);
      for (const it of items) {
        results.push({ ...it, collection: col });
      }
    }
    return results.sort((a, b) => new Date(b.deleted_at || 0) - new Date(a.deleted_at || 0));
  }

  emptyTrash() {
    this.allowBulkDelete();
    const purged = [];
    for (const col of TRASHABLE_COLLECTIONS) {
      if (this.data[col]) {
        if (ENTITY_HOOK_COLLECTIONS.has(col)) {
          for (const item of this.data[col]) {
            if (item.is_deleted) purged.push({ col, item });
          }
        }
        this.data[col] = this.data[col].filter(item => !item.is_deleted);
      }
    }
    this.save();
    for (const { col, item } of purged) this.emitEntityChange(col, 'delete', item);
    return true;
  }

  // --- HELPER SECOND BRAIN (TRI-LAYER) ---
  getActiveFacts(subject = null) {
    const facts = (this.data.brain_facts || []).filter(f => !f.is_deleted && f.is_active !== false);
    if (!subject) return facts;
    const normSubj = subject.trim().toLowerCase();
    return facts.filter(f => (f.subject || '').trim().toLowerCase() === normSubj);
  }

  getFactHistory(subject, fact_key) {
    const normSubj = (subject || '').trim().toLowerCase();
    const normKey = (fact_key || '').trim().toLowerCase();
    return (this.data.brain_facts || [])
      .filter(f => !f.is_deleted && (f.subject || '').trim().toLowerCase() === normSubj && (f.fact_key || '').trim().toLowerCase() === normKey)
      .sort((a, b) => new Date(b.valid_from || b.created_at || 0) - new Date(a.valid_from || a.created_at || 0));
  }

  getBrainGraph() {
    const nodes = (this.data.brain_nodes || []).filter(n => !n.is_deleted);
    const nodeMap = new Map(nodes.map(n => [n.id, n]));
    const edges = (this.data.brain_edges || [])
      .filter(e => !e.is_deleted && nodeMap.has(e.source_node_id) && nodeMap.has(e.target_node_id))
      .map(e => {
        const src = nodeMap.get(e.source_node_id);
        const tgt = nodeMap.get(e.target_node_id);
        return {
          ...e,
          source_label: src.label,
          source_type: src.node_type,
          target_label: tgt.label,
          target_type: tgt.node_type,
        };
      });
    return { nodes, edges };
  }

  getMemoriesByDomain(domain = null, tag = null) {
    return this.getAll('brain_memories').filter(m => {
      if (domain && domain !== 'all' && m.domain !== domain) return false;
      if (tag && (!Array.isArray(m.tags) || !m.tags.some(t => t.toLowerCase() === tag.toLowerCase()))) return false;
      return true;
    });
  }

  // --- HELPER MODULO BODY (MATRICE DIARIO, BIOMETRIA, NUTRIZIONE & ALLENAMENTO) ---
  getBodyColumns() {
    if (!Array.isArray(this.data.body_exercise_columns) || this.data.body_exercise_columns.length === 0) {
      const nowIso = new Date().toISOString();
      this.data.body_exercise_columns = DEFAULT_BODY_COLUMNS.map(col => ({
        ...col,
        id: generateId(), // UUID unico per utente: nessuna collisione multi-utente sulla PK
        is_deleted: false,
        created_at: nowIso,
        updated_at: nowIso,
      }));
      this.save();
    }
    return this.data.body_exercise_columns
      .filter(c => !c.is_deleted && c.is_active !== false)
      .sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
  }

  upsertBodyDailyLog(logData = {}) {
    const dateStr = String(logData.date || new Date().toISOString().split('T')[0]).split('T')[0];
    if (!this.data.body_daily_logs) this.data.body_daily_logs = [];

    const existing = this.data.body_daily_logs.find(l => !l.is_deleted && l.date === dateStr);
    if (existing) {
      return this.update('body_daily_logs', existing.id, {
        ...logData,
        date: dateStr,
      });
    }
    return this.create('body_daily_logs', {
      sleep_hours: null,
      sleep_quality: null,
      body_weight_kg: null,
      calories_kcal: null,
      protein_g: null,
      carbs_g: null,
      fat_g: null,
      energy_level: null,
      is_rest_day: false,
      general_notes: '',
      ...logData,
      date: dateStr,
    });
  }

  /**
   * Elimina i dati biometrici/nutrizionali di una data (es. inserita per errore).
   * Se quel giorno ha allenamenti registrati, la riga resta (serve agli allenamenti) ma viene svuotata.
   * @returns {'deleted'|'cleared'|null}
   */
  deleteBodyDailyLog(dateStr) {
    const date = String(dateStr || '').split('T')[0];
    const log = (this.data.body_daily_logs || []).find(l => !l.is_deleted && l.date === date);
    if (!log) return null;
    const hasWorkouts = (this.data.body_workout_entries || []).some(e => !e.is_deleted && e.date === date);
    if (hasWorkouts) {
      this.update('body_daily_logs', log.id, {
        sleep_hours: null, sleep_quality: null, body_weight_kg: null, calories_kcal: null,
        protein_g: null, carbs_g: null, fat_g: null, energy_level: null, is_rest_day: false, general_notes: '',
      });
      return 'cleared';
    }
    this.permanentDelete('body_daily_logs', log.id);
    return 'deleted';
  }

  /** Modifica nome, frequenza obiettivo (giorni) e varianti di una colonna esercizio. */
  updateBodyColumn(columnId, { name, target_frequency_days, available_variants } = {}) {
    const patch = {};
    if (name !== undefined && String(name).trim()) patch.name = String(name).trim();
    if (target_frequency_days !== undefined) patch.target_frequency_days = Math.max(1, parseInt(target_frequency_days, 10) || 3);
    if (available_variants !== undefined) {
      const list = (Array.isArray(available_variants) ? available_variants : String(available_variants).split(','))
        .map(v => String(v).trim()).filter(Boolean);
      if (!list.includes('Standard')) list.unshift('Standard');
      patch.available_variants = [...new Set(list)];
    }
    return this.update('body_exercise_columns', columnId, patch);
  }

  /** Sposta una colonna esercizio su (-1) o giù (+1) nell'ordine della matrice. */
  moveBodyColumn(columnId, direction) {
    const cols = this.getBodyColumns();
    const idx = cols.findIndex(c => c.id === columnId);
    const target = idx + (direction < 0 ? -1 : 1);
    if (idx === -1 || target < 0 || target >= cols.length) return false;
    const reordered = [...cols];
    [reordered[idx], reordered[target]] = [reordered[target], reordered[idx]];
    this.runBatch(() => {
      reordered.forEach((c, i) => {
        if (c.position !== i) this.update('body_exercise_columns', c.id, { position: i });
      });
    });
    return true;
  }

  /** Archivia una colonna esercizio: sparisce dalla matrice ma gli allenamenti già registrati restano. */
  archiveBodyColumn(columnId) {
    return this.update('body_exercise_columns', columnId, { is_active: false });
  }

  upsertBodyWorkoutEntry(entryData = {}) {
    const dateStr = String(entryData.date || new Date().toISOString().split('T')[0]).split('T')[0];
    const requestedColId = entryData.column_id;
    if (!requestedColId) return null;

    if (!this.data.body_workout_entries) this.data.body_workout_entries = [];
    const columns = this.getBodyColumns();
    let colObj = columns.find(c => c.id === requestedColId);
    // Retrocompatibilità: risolve ID legacy (es. 'col-pull-up') o slug verso l'ID UUID della colonna dell'utente
    if (!colObj) {
      const legacyDef = DEFAULT_BODY_COLUMNS.find(c => c.id === requestedColId || c.slug === requestedColId);
      if (legacyDef) {
        colObj = columns.find(c => c.slug === legacyDef.slug) || null;
      }
    }
    const columnId = colObj ? colObj.id : requestedColId;

    // Assicura che esista il daily log corrispondente per quella data
    let dailyLog = (this.data.body_daily_logs || []).find(l => !l.is_deleted && l.date === dateStr);
    if (!dailyLog) {
      dailyLog = this.upsertBodyDailyLog({ date: dateStr });
    }

    const rawNotation = String(entryData.raw_notation || '').trim();
    const existing = this.data.body_workout_entries.find(
      e => !e.is_deleted && e.date === dateStr && e.column_id === columnId
    );

    if (!rawNotation) {
      if (existing) {
        this.permanentDelete('body_workout_entries', existing.id);
      }
      return null;
    }

    const parsed = Array.isArray(entryData.parsed_blocks) && entryData.parsed_blocks.length > 0
      ? { blocks: entryData.parsed_blocks }
      : parseWorkoutNotation(rawNotation, colObj?.category || 'pull');

    const payload = {
      daily_log_id: dailyLog.id,
      date: dateStr,
      column_id: columnId,
      raw_notation: rawNotation,
      parsed_blocks: parsed.blocks,
      rpe: entryData.rpe ?? existing?.rpe ?? null,
      rest_seconds: entryData.rest_seconds ?? existing?.rest_seconds ?? null,
      feeling: entryData.feeling || existing?.feeling || 'buono',
      detailed_notes: entryData.detailed_notes !== undefined ? entryData.detailed_notes : (existing?.detailed_notes || ''),
    };

    if (existing) {
      return this.update('body_workout_entries', existing.id, payload);
    }
    return this.create('body_workout_entries', payload);
  }

  // --- QUERY SPECIFICHE PER PREVENTIVI ---
  getQuoteWithDetails(quoteId) {
    const quote = this.getById('quotes', quoteId);
    if (!quote) return null;

    const items = (this.data.quote_items || [])
      .filter(it => it.quote_id === quoteId)
      .sort((a, b) => (a.position || 0) - (b.position || 0));

    const images = this.data.quote_item_images || [];
    const itemsWithImages = items.map(it => ({
      ...it,
      images: images.filter(img => img.quote_item_id === it.id).sort((a, b) => (a.position || 0) - (b.position || 0)),
    }));

    const extraServices = (this.data.quote_extra_services || [])
      .filter(es => es.quote_id === quoteId);

    const payments = (this.data.payments || [])
      .filter(p => p.quote_id === quoteId && !p.is_deleted);

    const client = quote.client_id ? this.getById('clients', quote.client_id) : null;

    return {
      quote,
      items: itemsWithImages,
      extraServices,
      payments,
      client,
    };
  }

  saveFullQuote({ quote, items = [], extraServices = [] }) {
    let savedQuote;
    if (quote.id && this.getById('quotes', quote.id)) {
      savedQuote = this.update('quotes', quote.id, quote);
    } else {
      savedQuote = this.create('quotes', quote);
    }

    const quoteId = savedQuote.id;

    // Rimuove voci e immagini precedenti per riscriverle coerentemente
    this.data.quote_items = (this.data.quote_items || []).filter(it => it.quote_id !== quoteId);
    const existingItemIds = new Set(items.map(it => it.id));
    this.data.quote_item_images = (this.data.quote_item_images || []).filter(img => existingItemIds.has(img.quote_item_id));

    // Salva voci
    items.forEach((item, index) => {
      const itemId = item.id || generateId();
      const newItem = {
        ...item,
        id: itemId,
        quote_id: quoteId,
        position: index,
        created_at: item.created_at || new Date().toISOString(),
      };
      this.data.quote_items.push(newItem);

      // Salva immagini collegate
      if (Array.isArray(item.images)) {
        item.images.forEach((img, imgIndex) => {
          this.data.quote_item_images.push({
            ...img,
            id: img.id || generateId(),
            quote_item_id: itemId,
            position: imgIndex,
            created_at: img.created_at || new Date().toISOString(),
          });
        });
      }
    });

    // Salva o aggiorna extra services
    if (Array.isArray(extraServices)) {
      this.data.quote_extra_services = (this.data.quote_extra_services || []).filter(es => es.quote_id !== quoteId);
      extraServices.forEach(es => {
        this.data.quote_extra_services.push({
          ...es,
          id: es.id || generateId(),
          quote_id: quoteId,
          created_at: es.created_at || new Date().toISOString(),
        });
      });
    }

    this.save();
    this.emitEntityChange('quotes', 'update', savedQuote);
    return this.getQuoteWithDetails(quoteId);
  }

  /** Prossimo numero libero per un preventivo (PREV-ANNO-NNN), evitando doppioni. */
  nextQuoteNumber() {
    const year = new Date().getFullYear();
    const used = new Set(this.getAll('quotes', true).map(q => q.quote_number));
    let n = this.getAll('quotes').length + 1;
    let candidate = `PREV-${year}-${String(n).padStart(3, '0')}`;
    while (used.has(candidate)) {
      n++;
      candidate = `PREV-${year}-${String(n).padStart(3, '0')}`;
    }
    return candidate;
  }

  /**
   * Duplica un preventivo con voci, immagini e servizi extra: nuova bozza con nuovo numero.
   * Pagamenti e stato di lavoro NON vengono copiati (è un preventivo nuovo).
   * @returns {{quote, items, extraServices, payments, client}|null}
   */
  duplicateQuote(quoteId) {
    const details = this.getQuoteWithDetails(quoteId);
    if (!details) return null;
    const { id: _id, created_at: _c, updated_at: _u, deleted_at: _d, ...rest } = details.quote;
    const today = new Date().toISOString().split('T')[0];
    const quote = {
      ...rest,
      quote_number: this.nextQuoteNumber(),
      title: `${details.quote.title || 'Preventivo'} (copia)`,
      status: 'bozza',
      work_status: 'Da iniziare',
      issue_date: today,
    };
    const items = details.items.map(({ id: _i, quote_id: _q, created_at: _ic, images = [], ...it }) => ({
      ...it,
      images: images.map(({ id: _ii, quote_item_id: _qi, created_at: _imc, ...img }) => ({ ...img })),
    }));
    const extraServices = details.extraServices.map(({ id: _e, quote_id: _eq, created_at: _ec, ...es }) => ({ ...es }));
    return this.saveFullQuote({ quote, items, extraServices });
  }

  /** Duplica una voce del listino servizi. */
  duplicateCatalogItem(itemId) {
    const item = this.getById('services_catalog', itemId);
    if (!item) return null;
    const { id: _id, created_at: _c, updated_at: _u, deleted_at: _d, ...rest } = item;
    return this.create('services_catalog', { ...rest, name: `${item.name || 'Servizio'} (copia)` });
  }

  /**
   * Crea (index = null) o modifica (index = posizione) un canone di manutenzione del cliente.
   * I canoni vivono nel campo `maintenance_contracts` del cliente.
   */
  saveClientContract(clientId, contract, index = null) {
    const client = this.getById('clients', clientId);
    if (!client) return null;
    const list = Array.isArray(client.maintenance_contracts) ? [...client.maintenance_contracts] : [];
    const clean = {
      title: String(contract.title || '').trim() || 'Canone Manutenzione',
      amount: Number(contract.amount) || 0,
      frequency: ['monthly', 'quarterly', 'annual'].includes(contract.frequency) ? contract.frequency : 'monthly',
      billing_day: contract.billing_day ? Math.min(31, Math.max(1, parseInt(contract.billing_day, 10) || 1)) : null,
      status: contract.status === 'paused' ? 'paused' : 'active',
      notes: String(contract.notes || '').trim(),
    };
    if (index === null || index === undefined || !list[index]) {
      list.push({ ...clean, created_at: new Date().toISOString() });
    } else {
      list[index] = { ...list[index], ...clean, updated_at: new Date().toISOString() };
    }
    return this.update('clients', clientId, { maintenance_contracts: list });
  }

  /** Sospende o riattiva un canone (Attivo ↔ In pausa). */
  toggleClientContract(clientId, index) {
    const client = this.getById('clients', clientId);
    const list = Array.isArray(client?.maintenance_contracts) ? [...client.maintenance_contracts] : [];
    if (!list[index]) return null;
    list[index] = { ...list[index], status: list[index].status === 'active' ? 'paused' : 'active', updated_at: new Date().toISOString() };
    return this.update('clients', clientId, { maintenance_contracts: list });
  }

  // --- QUERY SPECIFICHE PER SCHEDA CLIENTE ---
  getClientFullProfile(clientId) {
    const client = this.getById('clients', clientId);
    if (!client) return null;

    const todos = this.getAll('todos').filter(t => t.client_id === clientId);
    const appointments = this.getAll('appointments').filter(a => a.client_id === clientId);
    const quotes = this.getAll('quotes').filter(q => q.client_id === clientId);
    const payments = this.getAll('payments').filter(p => p.client_id === clientId);
    const expenses = this.getAll('expenses').filter(e => e.client_id === clientId);

    const maintenance_contracts = Array.isArray(client.maintenance_contracts) ? client.maintenance_contracts : [];
    const activeMRR = maintenance_contracts
      .filter(c => c.status === 'active')
      .reduce((sum, c) => {
        const val = Number(c.amount) || 0;
        if (c.frequency === 'annual') return sum + (val / 12);
        if (c.frequency === 'quarterly') return sum + (val / 3);
        return sum + val;
      }, 0);

    return {
      client,
      todos,
      appointments,
      quotes,
      payments,
      expenses,
      maintenance_contracts,
      activeMRR,
    };
  }

  // --- GENERATORE TRANSAZIONI RICORRENTI (IDEMPOTENTE, Entrate e Uscite) ---
  // Per ogni "padre" ricorrente attivo genera le occorrenze successive alla data di inizio fino a oggi
  // (o alla data di fine). Una coppia (padre, data) già presente — anche se cestinata — non viene mai rigenerata.
  generateRecurringTransactions(todayIso = localTodayIso()) {
    const all = this.data.finance_transactions || [];
    const parents = all.filter(t => isRecurringParent(t) && !t.is_suspended);
    if (parents.length === 0) return 0;

    const existing = new Set(
      all.filter(t => t.recurrence_parent_id).map(t => `${t.recurrence_parent_id}|${String(t.date).slice(0, 10)}`),
    );
    let generatedCount = 0;

    this.runBatch(() => {
      for (const parent of parents) {
        const start = getRecurrenceStart(parent);
        const dates = getRecurrenceDates(
          { start, frequency: parent.recurrence_frequency, end: parent.recurrence_end_date },
          start,
          todayIso,
        ).filter(d => d > start);

        for (const dateIso of dates) {
          const key = `${parent.id}|${dateIso}`;
          if (existing.has(key)) continue;
          this.create('finance_transactions', {
            type: parent.type,
            description: `${parent.description} (Ricorrente)`,
            amount: parent.amount,
            category: parent.category,
            payment_method: parent.payment_method,
            date: dateIso,
            notes: parent.notes || '',
            client_id: parent.client_id,
            quote_id: parent.quote_id,
            is_recurring: true,
            recurrence_frequency: normalizeFrequency(parent.recurrence_frequency),
            recurrence_parent_id: parent.id,
          });
          existing.add(key);
          generatedCount++;
        }
      }
    });
    return generatedCount;
  }

  // Alias retrocompatibile del vecchio modulo Spese
  generateRecurringExpenses(todayIso) {
    return this.generateRecurringTransactions(todayIso);
  }

  // --- HELPER FINANZE & COMPRAVENDITA ---
  /**
   * Cash Flow del mese: Entrate Totali, Uscite Totali, Cashflow Netto e Previsione Uscite Ricorrenti.
   * @param {number} month 1-12 (default: mese corrente)
   * @param {number} year (default: anno corrente)
   */
  getFinancialSummary(month, year) {
    return summarizeFinancials(this.getAll('finance_transactions', true), month, year);
  }

  /** Capitale in giacenza (in_stock), Utile Totale Realizzato (sold) e ROI medio % della Compravendita. */
  getTradingStats() {
    return summarizeTrading(this.getAll('trading_items'));
  }

  // --- CODA APPUNTI RAPIDI (INGESTION BATCHING) ---
  /** Note ancora da elaborare, dalla più vecchia alla più recente (ordine di inserimento). */
  getQueuedNotes() {
    const queued = this.getAll('ai_note_queue').filter(n => n.status !== 'processed');
    // create() fa unshift: invertendo si ottiene l'ordine di inserimento; sort stabile per created_at
    return queued
      .slice()
      .reverse()
      .sort((a, b) => String(a.created_at || '').localeCompare(String(b.created_at || '')));
  }

  addQueuedNote(text, source = 'web') {
    const content = String(text || '').trim();
    if (!content) return null;
    return this.create('ai_note_queue', {
      content,
      source: source === 'telegram' ? 'telegram' : 'web',
      status: 'queued',
    });
  }

  /** Segna come elaborate le note indicate (id singolo o array). @returns {number} note aggiornate */
  markNotesProcessed(ids) {
    const list = Array.isArray(ids) ? ids : [ids];
    const nowIso = new Date().toISOString();
    let count = 0;
    this.runBatch(() => {
      for (const id of list) {
        if (!id) continue;
        const note = this.getById('ai_note_queue', id);
        if (note && note.status !== 'processed') {
          this.update('ai_note_queue', id, { status: 'processed', processed_at: nowIso });
          count++;
        }
      }
    });
    return count;
  }

  // --- RESET TOTALE DATI ---
  clearAll() {
    this.allowBulkDelete();
    this.data = createEmptyData();
    this.emitEntityChange('*', 'clear', null);
    this.save();
  }
}

export const store = new Store();
