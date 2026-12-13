// src/services/cloud.js
// Sincronizzazione cloud-first multi-utente: Supabase è l'UNICA fonte di verità, lo store del browser è una cache IndexedDB isolata per user_id.
//
//  • hydrate(): all'avvio scarica tutte le tabelle (finestra 90gg per body_daily_logs / body_workout_entries) e le fonde con la cache
//  • loadAllBodyHistory(): carica on-demand lo storico completo Body senza perdere dati fuori finestra
//  • push:      ogni store.save() confronta lo stato con l'ultimo sincronizzato (hash compatto canonico) e invia SOLO le differenze
//  • pull:      realtime (se disponibile) + aggiornamento incrementale periodico e al ritorno sulla scheda
//  • errori:    mai silenziosi. Lo stato (ok / sincronizzando / offline / errore) è sempre consultabile e mostrato in UI
//
// Ogni campo dell'app senza colonna dedicata viaggia in `extra jsonb`: nessun dato si perde per differenze di schema.

import { store, normalizeUserProfile } from './store.js';
import { CLOUD_SCHEMA, SYNCED_TABLES } from './cloud-schema.js';
import { localCache, LOCAL_ONLY_SETTINGS } from './local-cache.js';

export { LOCAL_ONLY_SETTINGS };

const PAGE_SIZE = 1000;
const PUSH_DEBOUNCE_MS = 400;
const RETRY_MS = 15000;
const POLL_MS = 60000;
const PULL_MARGIN_MS = 3000;

export const BODY_HYDRATE_WINDOW_DAYS = 90;
const BODY_WINDOWED_TABLES = new Set(['body_daily_logs', 'body_workout_entries']);

// Archivio personale: i "pezzi" dei documenti importati (brain_memories con document_id) e il testo originale dei
// documenti (brain_documents.raw_content) vivono SOLO nel cloud. Sono migliaia di righe con un vettore ciascuna:
// nel browser non entrerebbero e rallenterebbero ogni avvio. Si leggono e si scrivono
// direttamente (src/services/brain-docs.js) e si cercano sul server.
const CLOUD_ONLY_COLUMNS = { brain_documents: ['raw_content'] };
export const isCloudOnlyRow = (table, item) => table === 'brain_memories' && Boolean(item?.document_id);

// Colonne timestamptz che l'app usa come "ora a muro" senza fuso (datetime-local): si restituiscono senza suffisso
const WALL_CLOCK = { todos: ['due_date'], appointments: ['start_time', 'end_time'] };

// Campi calcolati lato client che non vanno duplicati
const SKIP_KEYS = { quote_items: ['images'] };

const nowIso = () => new Date().toISOString();

export function getBodyWindowCutoffIso(days = BODY_HYDRATE_WINDOW_DAYS, referenceDate = new Date()) {
  const d = new Date(referenceDate.getTime());
  d.setUTCDate(d.getUTCDate() - Math.max(1, Number(days) || BODY_HYDRATE_WINDOW_DAYS));
  return d.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------
// Serializzazione canonica (chiavi ordinate) + hash compatto deterministico 64-bit
// ---------------------------------------------------------------------------

function canonicalize(value) {
  if (value === undefined || value === null) return null;
  if (Array.isArray(value)) return value.map(canonicalize);
  if (typeof value === 'object') {
    const out = {};
    const keys = Object.keys(value).sort();
    for (const k of keys) {
      const v = value[k];
      if (typeof v === 'function') continue;
      out[k] = canonicalize(v);
    }
    return out;
  }
  return value;
}

export function canonicalStringify(value) {
  return JSON.stringify(canonicalize(value));
}

/**
 * Hash compatto deterministico a 64 bit (due lane 32-bit indipendenti stile FNV-1a + finalizzazione Murmur3).
 * Prefisso `v2:` per distinguere i nuovi hash compatti dai vecchi snapshot JSON completi.
 */
function compactHash64(str) {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193 ^ 0xdeadbeef;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + ((i & 0xff) << 8);
    h2 = Math.imul(h2, 0x85ebca6b);
    h2 = (h2 << 13) | (h2 >>> 19);
  }
  h1 ^= h1 >>> 16;
  h1 = Math.imul(h1, 0x85ebca6b);
  h1 ^= h1 >>> 13;
  h1 = Math.imul(h1, 0xc2b2ae35);
  h1 ^= h1 >>> 16;

  h2 ^= h2 >>> 16;
  h2 = Math.imul(h2, 0xc2b2ae35);
  h2 ^= h2 >>> 13;
  h2 = Math.imul(h2, 0x85ebca6b);
  h2 ^= h2 >>> 16;

  return `v2:${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

export function hashOf(item) {
  if (!item || typeof item !== 'object') return compactHash64(String(item ?? ''));
  const { updated_at: _u, ...rest } = item;
  return compactHash64(canonicalStringify(rest));
}

/** Migra in modo pulito vecchi snapshot v1 (JSON completo) nel formato compatto v2. */
function migrateSnapshot(rawSnapshot) {
  if (!rawSnapshot || typeof rawSnapshot !== 'object') return {};
  const migrated = {};
  for (const [table, entries] of Object.entries(rawSnapshot)) {
    if (!entries || typeof entries !== 'object') continue;
    const clean = {};
    for (const [id, val] of Object.entries(entries)) {
      if (typeof val !== 'string') continue;
      if (val.startsWith('v2:')) {
        clean[id] = val;
      } else if (val.startsWith('{')) {
        try {
          clean[id] = hashOf(JSON.parse(val));
        } catch {
          /* entry corrotta: verrà riallineata al prossimo hydrate */
        }
      }
    }
    if (Object.keys(clean).length > 0) migrated[table] = clean;
  }
  return migrated;
}

// ---------------------------------------------------------------------------
// Mapping oggetto app <-> riga database
// ---------------------------------------------------------------------------

function sanitizeValue(spec, value) {
  if (value === undefined) return undefined;
  if (value === '' && spec.t !== 'text') return null;
  if (value === null) return spec.n || spec.d === false ? null : undefined; // NOT NULL con default: il database applica il default
  if (spec.t === 'numeric' || spec.t.startsWith('int') || spec.t === 'float8') {
    const n = Number(value);
    if (!Number.isFinite(n)) return null;
    return spec.t.startsWith('int') ? Math.round(n) : n;
  }
  if (spec.t === 'bool') return Boolean(value);
  if (spec.t === 'date' && typeof value === 'string') return value.slice(0, 10);
  return value;
}

const VALID_ENUMS = {
  clients: {
    type: { allowed: ['person', 'company'], aliases: { individual: 'person', privato: 'person', persona: 'person', azienda: 'company' }, fallback: 'company' },
  },
  projects: {
    status: { allowed: ['idea', 'active', 'paused', 'completed', 'archived'], aliases: { attivo: 'active', pausa: 'paused', completato: 'completed', archiviato: 'archived' }, fallback: 'active' },
  },
  todos: {
    compensation_mode: { allowed: ['autonomous', 'included_in_quote', 'extra', 'none'], aliases: {}, fallback: 'none' },
    priority: { allowed: ['bassa', 'media', 'alta', 'urgente'], aliases: { low: 'bassa', medium: 'media', high: 'alta', urgent: 'urgente' }, fallback: 'media' },
  },
  finance_transactions: {
    type: { allowed: ['income', 'expense'], aliases: { entrata: 'income', uscita: 'expense' }, fallback: 'expense' },
  },
  trading_items: {
    status: { allowed: ['in_stock', 'sold', 'reserved', 'returned'], aliases: {}, fallback: 'in_stock' },
  },
  payments: {
    type: { allowed: ['acconto', 'saldo', 'extra', 'rimborso', 'altro'], aliases: {}, fallback: 'altro' },
    status: { allowed: ['previsto', 'incassato', 'annullato'], aliases: {}, fallback: 'previsto' },
  },
  quotes: {
    status: { allowed: ['bozza', 'inviato', 'accettato', 'rifiutato', 'scaduto'], aliases: {}, fallback: 'bozza' },
  },
};

function normalizeRowEnums(table, row) {
  const rules = VALID_ENUMS[table];
  if (!rules) return;
  for (const [col, rule] of Object.entries(rules)) {
    if (!(col in row) || row[col] == null) continue;
    const raw = String(row[col]).trim().toLowerCase();
    if (rule.allowed.includes(raw)) {
      row[col] = raw;
    } else if (rule.aliases[raw]) {
      row[col] = rule.aliases[raw];
    }
    // Lascia invariati valori davvero sconosciuti/invalidi così il DB li rifiuta con errore visibile
  }
}

/** Oggetto dell'app → riga del database (campi sconosciuti in `extra`, colonne generate escluse). */
export function toRow(table, item, userId) {
  const cols = CLOUD_SCHEMA[table];
  const skip = SKIP_KEYS[table] || [];
  const row = {};
  const extra = {};

  for (const [key, value] of Object.entries(item)) {
    if (key === 'extra' || skip.includes(key) || value === undefined || typeof value === 'function') continue;
    const spec = cols[key];
    if (!spec) {
      extra[key] = value;
      continue;
    }
    if (spec.g) continue;
    const clean = sanitizeValue(spec, value);
    if (clean !== undefined) row[key] = clean;
  }

  normalizeRowEnums(table, row);
  if ('user_id' in cols && userId) row.user_id = userId;
  if ('extra' in cols) row.extra = extra;
  if ((table === 'brain_memories' || table === 'brain_facts') && Array.isArray(row.embedding)) row.embedding = JSON.stringify(row.embedding);
  return row;
}

/** Riga del database → oggetto dell'app (`extra` rientra a livello radice). */
export function fromRow(table, row) {
  const item = { ...row };
  const extra = item.extra && typeof item.extra === 'object' ? item.extra : {};
  delete item.extra;
  for (const [k, v] of Object.entries(extra)) {
    if (!(k in item)) item[k] = v;
  }
  if (typeof item.embedding === 'string') {
    try {
      item.embedding = JSON.parse(item.embedding);
    } catch {
      item.embedding = null;
    }
  }
  for (const col of WALL_CLOCK[table] || []) {
    if (typeof item[col] === 'string') item[col] = item[col].replace(/(?:Z|[+-]00(?::?00)?)$/, '');
  }
  for (const col of CLOUD_ONLY_COLUMNS[table] || []) delete item[col];
  if (table === 'brain_memories') delete item.fts; // colonna calcolata dal database: non serve nel browser
  if (item.is_deleted === undefined && 'is_deleted' in CLOUD_SCHEMA[table]) item.is_deleted = false;
  return item;
}

function settingsToRow(settings, userId) {
  const cols = CLOUD_SCHEMA.settings;
  const row = { user_id: userId, extra: {} };
  for (const [key, value] of Object.entries(settings)) {
    if (LOCAL_ONLY_SETTINGS.includes(key) || value === undefined) continue;
    if (key === 'id' || key === 'user_id' || key === 'extra' || key === 'created_at' || key === 'updated_at') continue;
    const spec = cols[key];
    if (spec && !spec.g) {
      const clean = sanitizeValue(spec, value);
      if (clean !== undefined) row[key] = clean;
    } else if (!spec) {
      row.extra[key] = value;
    }
  }
  return row;
}

function settingsFromRow(row) {
  const out = { ...row };
  const extra = out.extra && typeof out.extra === 'object' ? out.extra : {};
  for (const k of ['extra', 'id', 'user_id', 'created_at']) delete out[k];
  return { ...extra, ...out };
}

function profileToRow(profile, userId) {
  const norm = normalizeUserProfile(profile);
  return {
    user_id: userId,
    display_name: norm.display_name,
    nutrition_targets: norm.nutrition_targets,
    extra: norm.extra && typeof norm.extra === 'object' ? norm.extra : {},
  };
}

function profileFromRow(row) {
  const rawExtra = row?.extra && typeof row.extra === 'object' && !Array.isArray(row.extra) ? row.extra : {};
  return normalizeUserProfile({
    display_name: row?.display_name ?? '',
    is_admin: Boolean(row?.is_admin),
    nutrition_targets: row?.nutrition_targets,
    extra: rawExtra,
    updated_at: row?.updated_at,
  });
}

function isNetworkError(error) {
  return /failed to fetch|fetch failed|network|load failed|timeout/i.test(error?.message || '');
}

// ---------------------------------------------------------------------------
// Motore di sincronizzazione
// ---------------------------------------------------------------------------

class CloudSync {
  constructor() {
    this.client = null;
    this.userId = null;
    this.snapshot = {}; // tabella -> { id -> hash v2 } = ultimo stato noto del cloud
    this.lastPull = {};
    this.state = 'stopped'; // stopped | syncing | idle | offline | error
    this.lastError = null;
    this.lastSyncAt = null;
    this.failed = {}; // tabella -> { id -> messaggio } righe rifiutate dal database
    this.listeners = new Set();
    this.applyingRemote = false;
    this.pushTimer = null;
    this.pushing = false;
    this.pushAgain = false;
    this.pollTimer = null;
    this.retryTimer = null;
    this.channel = null;
    this.started = false;
    this._unhook = null;
    this.fullBodyHistoryLoaded = false;
    this._bodyHistoryPromise = null;
    this.bodyWindowDays = BODY_HYDRATE_WINDOW_DAYS;
  }

  // --- stato osservabile ---------------------------------------------------
  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  getStatus() {
    return {
      state: this.state,
      pending: this.countPending(),
      failedRows: Object.values(this.failed).reduce((n, t) => n + Object.keys(t).length, 0),
      lastError: this.lastError,
      lastSyncAt: this.lastSyncAt,
      fullBodyHistoryLoaded: this.fullBodyHistoryLoaded,
    };
  }

  _setState(state, error = null) {
    this.state = state;
    if (state === 'error') this.lastError = error;
    if (state === 'idle') {
      this.lastError = null;
      this.lastSyncAt = nowIso();
    }
    for (const fn of this.listeners) {
      try {
        fn(this.getStatus());
      } catch (err) {
        console.warn('Listener di stato sync:', err);
      }
    }
  }

  // --- differenze locali vs cloud -------------------------------------------
  _collect(table) {
    if (table === 'settings') return [{ id: '__settings__', item: store.data.settings }];
    if (table === 'user_profiles') return [{ id: '__profile__', item: store.getUserProfile() }];
    return (store.data[table] || []).filter(it => it && it.id && !isCloudOnlyRow(table, it)).map(it => ({ id: it.id, item: it }));
  }

  _hashFor(table, item) {
    if (table === 'settings') return hashOf(settingsToRow(item, this.userId));
    if (table === 'user_profiles') return hashOf(profileToRow(item, this.userId));
    return hashOf(item);
  }

  _diff() {
    const changes = [];
    for (const table of SYNCED_TABLES) {
      const snap = this.snapshot[table] || {};
      const failed = this.failed[table] || {};
      const upserts = [];
      const seen = new Set();
      for (const { id, item } of this._collect(table)) {
        seen.add(id);
        const h = this._hashFor(table, item);
        if (snap[id] !== h && failed[id] !== h) upserts.push({ id, item, hash: h });
      }
      const isSingleton = table === 'settings' || table === 'user_profiles';
      const deletes = isSingleton ? [] : Object.keys(snap).filter(id => !seen.has(id));
      if (upserts.length || deletes.length) changes.push({ table, upserts, deletes });
    }
    return changes;
  }

  countPending() {
    if (!this.userId) return 0;
    return this._diff().reduce((n, c) => n + c.upserts.length + c.deletes.length, 0);
  }

  // --- avvio / arresto -------------------------------------------------------
  /**
   * Avvia la sincronizzazione cloud per `userId`.
   * Supabase è l'unica fonte di verità: la cache locale IndexedDB di `userId` viene fusa silenziosamente (nessun popup confirmUploadLocal).
   * @param {object} client client Supabase autenticato
   * @param {string} userId id dell'utente
   * @param {{bodyWindowDays?: number}} options
   */
  async start(client, userId, options = {}) {
    this.stop();
    this.client = client;
    this.userId = userId;
    this.failed = {};
    this.fullBodyHistoryLoaded = false;
    this._bodyHistoryPromise = null;
    this.bodyWindowDays = options.bodyWindowDays || BODY_HYDRATE_WINDOW_DAYS;

    // Isola lo store in memoria se si passa da un utente a un altro
    if (store.currentUserId && store.currentUserId !== userId) {
      await store.loadForUser(userId);
    } else if (!store.currentUserId) {
      store.currentUserId = userId;
      localCache.setActiveUserId(userId);
    }

    const meta = await localCache.readMeta(userId);
    this.snapshot = migrateSnapshot(meta.snapshot);
    this.lastPull = meta.lastPull && typeof meta.lastPull === 'object' ? { ...meta.lastPull } : {};
    this.started = true;

    this._unhook = store.onSave(() => {
      if (!this.applyingRemote) this.schedulePush();
    });

    try {
      await this.hydrate();
    } catch {
      // lo stato (offline/errore) è già stato impostato e mostrato: l'app parte con la cache e riprova da sola
    }
    this._startRealtime();
    this.pollTimer = setInterval(() => this.pull().catch(() => {}), POLL_MS);
    if (typeof document !== 'undefined') {
      this._onVisible = () => {
        if (document.visibilityState === 'visible') this.pull().catch(() => {});
      };
      document.addEventListener('visibilitychange', this._onVisible);
    }
    if (typeof window !== 'undefined') {
      this._onOnline = () => this.flush().catch(() => {});
      window.addEventListener('online', this._onOnline);
    }
  }

  stop() {
    if (this._unhook) this._unhook();
    this._unhook = null;
    clearTimeout(this.pushTimer);
    clearTimeout(this.retryTimer);
    clearInterval(this.pollTimer);
    if (this.channel && this.client) {
      try {
        this.client.removeChannel(this.channel);
      } catch {
        /* canale già chiuso */
      }
    }
    this.channel = null;
    if (typeof document !== 'undefined' && this._onVisible) document.removeEventListener('visibilitychange', this._onVisible);
    if (typeof window !== 'undefined' && this._onOnline) window.removeEventListener('online', this._onOnline);
    this.started = false;
    this.fullBodyHistoryLoaded = false;
    this._bodyHistoryPromise = null;
    this.state = 'stopped';
  }

  /** Persistenza asincrona coalesced dei metadati (`snapshot_<uid>`, `lastPull_<uid>`) su IndexedDB. */
  _persistMeta() {
    if (!this.userId) return;
    localCache.writeMeta(this.userId, {
      snapshot: this.snapshot,
      lastPull: this.lastPull,
    });
  }

  // --- download ---------------------------------------------------------------
  async _fetchTable(table, since = null, { dateGte = null } = {}) {
    const rows = [];
    for (let from = 0; ; from += PAGE_SIZE) {
      const hidden = CLOUD_ONLY_COLUMNS[table] || [];
      const columns = hidden.length ? Object.keys(CLOUD_SCHEMA[table]).filter(c => !hidden.includes(c)).join(',') : '*';
      let q = this.client.from(table).select(columns);
      if (table === 'brain_memories') q = q.is('document_id', null);
      if (dateGte) q = q.gte('date', dateGte);
      if (since) q = q.gt('updated_at', since);
      const { data, error } = await q.order('created_at', { ascending: true }).range(from, from + PAGE_SIZE - 1);
      if (error) throw Object.assign(new Error(error.message), { table, code: error.code });
      rows.push(...(data || []));
      if (!data || data.length < PAGE_SIZE) break;
    }
    return rows;
  }

  /**
   * Fonde le righe remote con lo store locale. Regola: se l'elemento locale ha modifiche non ancora inviate vince il locale
   * (verrà inviato al prossimo push); altrimenti vince il cloud.
   * @param {boolean} full true = elenco completo (o finestra completa se `windowCutoff` è valorizzato)
   * @param {{windowCutoff?: string|null}} opts se `windowCutoff` (YYYY-MM-DD) è presente, le righe locali con `date < windowCutoff` non vengono mai rimosse né marcate come eliminate.
   */
  _mergeRemote(table, remoteRows, full, { windowCutoff = null } = {}) {
    if (table === 'settings') {
      const row = remoteRows[0];
      if (!row) return;
      const localHash = hashOf(settingsToRow(store.data.settings, this.userId));
      const snapHash = (this.snapshot.settings || {}).__settings__;
      if (snapHash && localHash !== snapHash) return; // impostazioni locali modificate e non inviate
      const merged = { ...store.data.settings, ...settingsFromRow(row) };
      store.data.settings = merged;
      this.snapshot.settings = { __settings__: hashOf(settingsToRow(merged, this.userId)) };
      return;
    }

    if (table === 'user_profiles') {
      const row = remoteRows[0];
      if (!row) return;
      const localHash = hashOf(profileToRow(store.getUserProfile(), this.userId));
      const snapHash = (this.snapshot.user_profiles || {}).__profile__;
      if (snapHash && localHash !== snapHash) return;
      const merged = profileFromRow(row);
      store.data.user_profile = merged;
      this.snapshot.user_profiles = { __profile__: hashOf(profileToRow(merged, this.userId)) };
      return;
    }

    const snap = (this.snapshot[table] = this.snapshot[table] || {});
    const list = store.data[table] || (store.data[table] = []);
    const index = new Map(list.map((it, i) => [it.id, i]));
    const remoteIds = new Set();

    for (const row of remoteRows) {
      remoteIds.add(row.id);
      const item = fromRow(table, row);
      const pos = index.get(row.id);
      if (pos !== undefined) {
        const localDirty = snap[row.id] !== undefined && hashOf(list[pos]) !== snap[row.id];
        if (localDirty) continue;
        list[pos] = item;
      } else {
        list.unshift(item);
        // Aggiorna gli indici nella mappa solo ricostruendo o usando unshift? Con unshift gli indici spostano: aggiorniamo l'indice in modo sicuro.
        index.clear();
        list.forEach((it, idx) => index.set(it.id, idx));
      }
      snap[row.id] = hashOf(item);
    }

    if (full) {
      // eliminato altrove: presente nello snapshot, assente dal cloud, non modificato in locale
      for (const id of Object.keys(snap)) {
        if (remoteIds.has(id)) continue;
        const pos = list.findIndex(it => it.id === id);

        if (windowCutoff) {
          if (pos !== -1) {
            const rowDate = String(list[pos]?.date || '').slice(0, 10);
            // Riga fuori finestra temporale (più vecchia di 90gg): MAI rimuoverla dalla cache né dallo snapshot!
            if (rowDate && rowDate < windowCutoff) continue;
          } else {
            // Assente dalla memoria e fuori risultato finestra: rimuovi dallo snapshot così `_diff()` NON genera DELETE verso il cloud
            delete snap[id];
            continue;
          }
        }

        const localDirty = pos !== -1 && hashOf(list[pos]) !== snap[id];
        if (!localDirty) {
          if (pos !== -1) list.splice(pos, 1);
          delete snap[id];
        }
      }
    }
  }

  _applyRemote(fn) {
    this.applyingRemote = true;
    try {
      fn();
    } finally {
      this.applyingRemote = false;
    }
  }

  async hydrate() {
    this._setState('syncing');
    try {
      const bodyCutoff = this.fullBodyHistoryLoaded ? null : getBodyWindowCutoffIso(this.bodyWindowDays);
      const fetched = {};
      for (const table of SYNCED_TABLES) {
        const dateGte = BODY_WINDOWED_TABLES.has(table) ? bodyCutoff : null;
        fetched[table] = await this._fetchTable(table, null, { dateGte });
      }
      this._applyRemote(() => {
        for (const table of SYNCED_TABLES) {
          const windowCutoff = BODY_WINDOWED_TABLES.has(table) ? bodyCutoff : null;
          this._mergeRemote(table, fetched[table], true, { windowCutoff });
          this.lastPull[table] = new Date(Date.now() - PULL_MARGIN_MS).toISOString();
        }
        store.save();
      });
      this._persistMeta();
      await this.flush();
    } catch (err) {
      this._handleError(err, 'hydrate');
      throw err;
    }
  }

  /**
   * Scarica on-demand tutto lo storico completo di `body_daily_logs` e `body_workout_entries`
   * (oltre la finestra iniziale di 90 giorni). Idempotente e deduplicato.
   */
  async loadAllBodyHistory({ force = false } = {}) {
    if (!this.started || !this.client || !this.userId) return false;
    if (this.fullBodyHistoryLoaded && !force) return true;
    if (this._bodyHistoryPromise && !force) return this._bodyHistoryPromise;

    this._bodyHistoryPromise = (async () => {
      try {
        const [logs, entries] = await Promise.all([
          this._fetchTable('body_daily_logs'),
          this._fetchTable('body_workout_entries'),
        ]);
        const stamp = new Date(Date.now() - PULL_MARGIN_MS).toISOString();
        this._applyRemote(() => {
          this._mergeRemote('body_daily_logs', logs, true, { windowCutoff: null });
          this._mergeRemote('body_workout_entries', entries, true, { windowCutoff: null });
          this.lastPull.body_daily_logs = stamp;
          this.lastPull.body_workout_entries = stamp;
          this.fullBodyHistoryLoaded = true;
          store.save();
        });
        this._persistMeta();
        return true;
      } catch (err) {
        this._handleError(err, 'loadAllBodyHistory');
        return false;
      } finally {
        this._bodyHistoryPromise = null;
      }
    })();

    return this._bodyHistoryPromise;
  }

  /** Aggiornamento incrementale: solo le righe cambiate dall'ultima lettura. */
  async pull() {
    if (!this.started || !this.client || this.pushing) return;
    try {
      const started = new Date(Date.now() - PULL_MARGIN_MS).toISOString();
      const fetched = {};
      for (const table of SYNCED_TABLES) {
        fetched[table] = await this._fetchTable(table, this.lastPull[table] || null);
      }
      let changed = false;
      this._applyRemote(() => {
        for (const table of SYNCED_TABLES) {
          if (fetched[table].length > 0) {
            this._mergeRemote(table, fetched[table], false);
            changed = true;
          }
          this.lastPull[table] = started;
        }
        if (changed) store.save();
      });
      this._persistMeta();
      if (this.state !== 'syncing') this._setState('idle');
      return changed;
    } catch (err) {
      this._handleError(err, 'pull');
      return false;
    }
  }

  _startRealtime() {
    try {
      if (!this.client.channel) return;
      const channel = this.client.channel(`gestionale-sync-${this.userId}`);
      for (const table of SYNCED_TABLES) {
        channel.on('postgres_changes', { event: '*', schema: 'public', table }, payload => this._onRealtime(table, payload));
      }
      channel.subscribe();
      this.channel = channel;
    } catch (err) {
      console.warn('Realtime non disponibile, resta attivo l\'aggiornamento periodico:', err.message);
    }
  }

  _onRealtime(table, payload) {
    this._applyRemote(() => {
      if (payload.eventType === 'DELETE') {
        const id = payload.old?.id;
        const list = store.data[table] || [];
        const pos = list.findIndex(it => it.id === id);
        const snap = this.snapshot[table] || {};
        if (pos !== -1 && hashOf(list[pos]) === snap[id]) {
          list.splice(pos, 1);
          delete snap[id];
          store.save();
        }
        return;
      }
      if (payload.new && !isCloudOnlyRow(table, payload.new)) {
        this._mergeRemote(table, [payload.new], false);
        store.save();
      }
    });
    this._persistMeta();
  }

  // --- upload -----------------------------------------------------------------
  schedulePush() {
    clearTimeout(this.pushTimer);
    this.pushTimer = setTimeout(() => this.flush().catch(() => {}), PUSH_DEBOUNCE_MS);
    for (const fn of this.listeners) fn(this.getStatus());
  }

  _bulkDeleteBlocked(table, deletes) {
    const snapSize = Object.keys(this.snapshot[table] || {}).length;
    const allowed = store.bulkDeleteAllowedUntil && Date.now() < store.bulkDeleteAllowedUntil;
    return !allowed && deletes.length > 10 && deletes.length > snapSize * 0.5;
  }

  async flush() {
    if (!this.started || !this.client || !this.userId) return;
    if (this.pushing) {
      this.pushAgain = true;
      return;
    }
    this.pushing = true;
    try {
      do {
        this.pushAgain = false;
        const changes = this._diff();
        if (changes.length === 0) break;
        this._setState('syncing');
        for (const change of changes) await this._pushTable(change);
      } while (this.pushAgain);

      this._persistMeta();
      const failedRows = Object.values(this.failed).reduce((n, t) => n + Object.keys(t).length, 0);
      if (failedRows > 0) {
        this._setState('error', this.lastError || 'Alcune righe sono state rifiutate dal database.');
      } else {
        this._setState('idle');
      }
    } catch (err) {
      this._handleError(err, 'push');
    } finally {
      this.pushing = false;
    }
  }

  async _pushTable({ table, upserts, deletes }) {
    const snap = (this.snapshot[table] = this.snapshot[table] || {});
    const rowOf = u => {
      if (table === 'settings') return settingsToRow(u.item, this.userId);
      if (table === 'user_profiles') return profileToRow(u.item, this.userId);
      return toRow(table, u.item, this.userId);
    };
    const onConflict = (table === 'settings' || table === 'user_profiles') ? 'user_id' : 'id';

    // Lo stato "sincronizzato" si registra PRIMA della richiesta: l'eco realtime della nostra stessa scrittura può
    // arrivare durante l'upsert e deve poter aggiornare lo snapshot; se la richiesta fallisce si ripristina.
    const send = async batch => {
      const previous = batch.map(u => snap[u.id]);
      batch.forEach(u => { snap[u.id] = u.hash; });
      const { error } = await this.client.from(table).upsert(batch.map(rowOf), { onConflict });
      if (error) batch.forEach((u, i) => { if (previous[i] === undefined) delete snap[u.id]; else snap[u.id] = previous[i]; });
      return error;
    };

    if (upserts.length) {
      const error = await send(upserts);
      if (error) {
        if (isNetworkError(error)) throw Object.assign(new Error(error.message), { table });
        if (upserts.length === 1) {
          this._rejectRows(table, upserts, error);
        } else {
          // Isola le righe rifiutate: una riga sbagliata non deve bloccare le altre
          for (const u of upserts) {
            const err = await send([u]);
            if (err) {
              if (isNetworkError(err)) throw Object.assign(new Error(err.message), { table });
              this._rejectRows(table, [u], err);
            }
          }
        }
      }
    }

    if (deletes.length) {
      if (this._bulkDeleteBlocked(table, deletes)) {
        const msg = `Eliminazione di ${deletes.length} righe da "${table}" bloccata per sicurezza. Se è voluta, ripeti l'operazione dalle Impostazioni.`;
        this.lastError = msg;
        throw Object.assign(new Error(msg), { table, blocked: true });
      }
      const { error } = await this.client.from(table).delete().in('id', deletes);
      if (error) throw Object.assign(new Error(error.message), { table, code: error.code });
      for (const id of deletes) delete snap[id];
    }
  }

  _rejectRows(table, upserts, error) {
    const failed = (this.failed[table] = this.failed[table] || {});
    for (const u of upserts) failed[u.id] = u.hash;
    this.lastError = `${table}: ${error.message}`;
    console.error(`Il database ha rifiutato una riga di "${table}":`, error.message, upserts.map(u => u.id));
  }

  _handleError(err, phase) {
    const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
    const networkLike = /fetch|network|failed to fetch|load failed/i.test(err.message || '');
    if (offline || networkLike) {
      this._setState('offline', 'Nessuna connessione: le modifiche verranno inviate appena torna la rete.');
      clearTimeout(this.retryTimer);
      this.retryTimer = setTimeout(() => this.flush().catch(() => {}), RETRY_MS);
    } else {
      this._setState('error', `${phase}: ${err.message}`);
      if (!err.blocked) {
        clearTimeout(this.retryTimer);
        this.retryTimer = setTimeout(() => this.flush().catch(() => {}), RETRY_MS * 2);
      }
    }
  }

  /** Riprova subito, azzerando l'elenco delle righe rifiutate (utile dopo aver corretto un dato). */
  async retryNow() {
    this.failed = {};
    await this.flush();
    await this.pull();
  }
}

export const cloud = new CloudSync();
