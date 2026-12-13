// src/services/local-cache.js
// Cache locale basata su IndexedDB (`idb`), strettamente isolata per `user_id`,
// con scrittura write-behind coalesced e fallback trasparente in-memory per ambienti senza IndexedDB (Vitest/Node).
//
// Chiavi KV per utente:
//   - cache_<userId>    : snapshot dei dati dello store (escluse le chiavi API locali per-dispositivo)
//   - snapshot_<userId> : mappa tabella -> { id -> hash compatto v2 } dell'ultimo stato sincronizzato
//   - lastPull_<userId> : mappa tabella -> timestamp ISO dell'ultimo pull incrementale
//
// Store dedicati (tutti isolati per `userId` tramite chiave composita `<userId>::<id>` e indice `by_user`):
//   - quote_drafts
//   - cached_attachments
//   - temp_audio

import { openDB } from 'idb';

const DB_NAME = 'gestionale_local_v2';
const DB_VERSION = 1;

export const LEGACY_LOCAL_STORAGE_KEYS = [
  'gestionale_store_v1',
  'gestionale_settings_v1',
  'gestionale_cloud_snapshot_v1',
  'gestionale_cloud_lastpull_v1',
];

// Impostazioni che NON devono mai finire nel cloud (restano solo su questo dispositivo)
export const LOCAL_ONLY_SETTINGS = [
  'gemini_api_key',
  'openai_api_key',
  'anthropic_api_key',
  'vision_api_key',
  'vision_provider',
  'telegram_bot_token',
  'github_token',
  'supabase_url',
  'supabase_anon_key',
];

export const DEVICE_SECRETS_KEY = 'gestionale_local_secrets_v1';

const SCOPED_STORES = ['quote_drafts', 'cached_attachments', 'temp_audio'];

function hasIndexedDb() {
  return typeof indexedDB !== 'undefined' && indexedDB !== null;
}

function safeClone(val) {
  if (val === undefined || val === null) return val;
  try {
    return structuredClone(val);
  } catch {
    return JSON.parse(JSON.stringify(val));
  }
}

class LocalCache {
  constructor() {
    this._dbPromise = null;
    this._activeUserId = null;

    // Fallback in-memory per Vitest / ambienti senza IndexedDB
    this._memKv = new Map();
    this._memScoped = {
      quote_drafts: new Map(),
      cached_attachments: new Map(),
      temp_audio: new Map(),
    };

    // Coda write-behind coalesced: key -> { userId, value }
    this._pendingKv = new Map();
    this._flushScheduled = false;
    this._flushChain = Promise.resolve();
    this._legacyPurged = false;
  }

  setActiveUserId(userId) {
    this._activeUserId = userId || null;
  }

  getActiveUserId() {
    return this._activeUserId;
  }

  async _getDb() {
    if (!hasIndexedDb()) return null;
    if (!this._dbPromise) {
      this._dbPromise = openDB(DB_NAME, DB_VERSION, {
        upgrade(db) {
          if (!db.objectStoreNames.contains('kv')) {
            db.createObjectStore('kv');
          }
          for (const storeName of SCOPED_STORES) {
            if (!db.objectStoreNames.contains(storeName)) {
              const os = db.createObjectStore(storeName, { keyPath: 'key' });
              os.createIndex('by_user', 'userId');
            }
          }
        },
      }).catch((err) => {
        console.warn('IndexedDB non disponibile, uso cache in memoria:', err?.message || err);
        this._dbPromise = null;
        return null;
      });
    }
    return this._dbPromise;
  }

  // -------------------------------------------------------------------------
  // Chiavi segrete per-dispositivo (tiny localStorage, mai dati utente cloud)
  // -------------------------------------------------------------------------

  readDeviceSecrets() {
    const out = {};
    try {
      if (typeof localStorage === 'undefined') return out;
      const raw = localStorage.getItem(DEVICE_SECRETS_KEY);
      if (!raw) return out;
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        for (const k of LOCAL_ONLY_SETTINGS) {
          if (typeof parsed[k] === 'string' && parsed[k] !== '') {
            out[k] = parsed[k];
          }
        }
      }
    } catch {
      /* localStorage non disponibile */
    }
    return out;
  }

  writeDeviceSecrets(settings = {}) {
    try {
      if (typeof localStorage === 'undefined') return;
      const payload = {};
      for (const k of LOCAL_ONLY_SETTINGS) {
        if (typeof settings[k] === 'string' && settings[k] !== '') {
          payload[k] = settings[k];
        }
      }
      if (Object.keys(payload).length === 0) {
        localStorage.removeItem(DEVICE_SECRETS_KEY);
      } else {
        localStorage.setItem(DEVICE_SECRETS_KEY, JSON.stringify(payload));
      }
    } catch {
      /* quota/storage non disponibile */
    }
  }

  /**
   * Pulizia una tantum delle vecchie chiavi `localStorage` (fino a 5 MB) dopo aver
   * preservato eventuali chiavi API locali (`LOCAL_ONLY_SETTINGS`) in `DEVICE_SECRETS_KEY`.
   */
  purgeLegacyLocalStorage({ force = false } = {}) {
    if (this._legacyPurged && !force) return false;
    if (typeof localStorage === 'undefined') return false;
    this._legacyPurged = true;

    try {
      // Prima di rimuovere `gestionale_settings_v1`, salva eventuali chiavi API locali
      const legacySettingsRaw = localStorage.getItem('gestionale_settings_v1');
      if (legacySettingsRaw) {
        try {
          const legacySettings = JSON.parse(legacySettingsRaw);
          if (legacySettings && typeof legacySettings === 'object') {
            const existing = this.readDeviceSecrets();
            const merged = { ...existing };
            let changed = false;
            for (const k of LOCAL_ONLY_SETTINGS) {
              if (!merged[k] && typeof legacySettings[k] === 'string' && legacySettings[k] !== '') {
                merged[k] = legacySettings[k];
                changed = true;
              }
            }
            if (changed) this.writeDeviceSecrets(merged);
          }
        } catch {
          /* JSON legacy corrotto: procedi comunque alla pulizia */
        }
      }

      let removedAny = false;
      for (const key of LEGACY_LOCAL_STORAGE_KEYS) {
        if (localStorage.getItem(key) !== null) {
          localStorage.removeItem(key);
          removedAny = true;
        }
      }
      return removedAny;
    } catch {
      return false;
    }
  }

  // -------------------------------------------------------------------------
  // KV Store per utente (`cache_<uid>`, `snapshot_<uid>`, `lastPull_<uid>`)
  // -------------------------------------------------------------------------

  async _readKv(key) {
    if (this._pendingKv.has(key)) {
      return safeClone(this._pendingKv.get(key).value);
    }
    const db = await this._getDb();
    if (!db) {
      return this._memKv.has(key) ? safeClone(this._memKv.get(key)) : null;
    }
    try {
      const val = await db.get('kv', key);
      return val === undefined ? null : val;
    } catch (err) {
      console.warn(`Errore lettura IndexedDB (${key}):`, err?.message || err);
      return this._memKv.has(key) ? safeClone(this._memKv.get(key)) : null;
    }
  }

  _scheduleKvWrite(key, value, userId) {
    const cloned = safeClone(value);
    this._pendingKv.set(key, { userId: userId || null, value: cloned });

    if (!this._flushScheduled) {
      this._flushScheduled = true;
      queueMicrotask(() => {
        this._flushScheduled = false;
        this.flush().catch((err) => {
          console.warn('Errore flush asincrono IndexedDB:', err?.message || err);
        });
      });
    }
  }

  /**
   * Scarica tutte le scritture KV accodate verso IndexedDB (o memoria in test).
   * Ritorna quando le transazioni sono effettivamente committate.
   */
  flush(userId = null) {
    this._flushChain = this._flushChain.then(async () => {
      const batch = [];
      for (const [key, entry] of this._pendingKv.entries()) {
        if (userId && entry.userId !== userId) continue;
        batch.push([key, entry.value]);
        this._pendingKv.delete(key);
      }
      if (batch.length === 0) return;

      const db = await this._getDb();
      if (!db) {
        for (const [key, val] of batch) {
          if (val === undefined) this._memKv.delete(key);
          else this._memKv.set(key, val);
        }
        return;
      }

      try {
        const tx = db.transaction('kv', 'readwrite');
        for (const [key, val] of batch) {
          if (val === undefined) tx.store.delete(key);
          else tx.store.put(val, key);
        }
        await tx.done;
      } catch (err) {
        console.warn('Errore scrittura transazionale IndexedDB:', err?.message || err);
        // Fallback in memoria per non perdere stato durante la sessione
        for (const [key, val] of batch) {
          if (val === undefined) this._memKv.delete(key);
          else this._memKv.set(key, val);
        }
      }
    });
    return this._flushChain;
  }

  /** Scarta eventuali scritture pendenti in coda per l'utente uscito (senza toccare i dati già committati). */
  cancelPending(userId = null) {
    for (const [key, entry] of this._pendingKv.entries()) {
      if (!userId || entry.userId === userId) {
        this._pendingKv.delete(key);
      }
    }
  }

  async readUserData(userId) {
    if (!userId) return null;
    return this._readKv(`cache_${userId}`);
  }

  writeUserData(userId, data) {
    if (!userId) return;
    this._scheduleKvWrite(`cache_${userId}`, data, userId);
  }

  async readMeta(userId) {
    if (!userId) return { snapshot: {}, lastPull: {} };
    const [snapshot, lastPull] = await Promise.all([
      this._readKv(`snapshot_${userId}`),
      this._readKv(`lastPull_${userId}`),
    ]);
    return {
      snapshot: snapshot && typeof snapshot === 'object' ? snapshot : {},
      lastPull: lastPull && typeof lastPull === 'object' ? lastPull : {},
    };
  }

  writeMeta(userId, { snapshot, lastPull }) {
    if (!userId) return;
    if (snapshot !== undefined) this._scheduleKvWrite(`snapshot_${userId}`, snapshot, userId);
    if (lastPull !== undefined) this._scheduleKvWrite(`lastPull_${userId}`, lastPull, userId);
  }

  /** Cancella completamente ogni traccia locale (cache, snapshot, lastPull, bozze, allegati, audio) di un utente. */
  async clearUser(userId) {
    if (!userId) return;
    this.cancelPending(userId);
    await this._flushChain.catch(() => {});

    const kvKeys = [`cache_${userId}`, `snapshot_${userId}`, `lastPull_${userId}`];
    for (const k of kvKeys) this._memKv.delete(k);

    for (const storeName of SCOPED_STORES) {
      const map = this._memScoped[storeName];
      for (const [k, rec] of map.entries()) {
        if (rec?.userId === userId) map.delete(k);
      }
    }

    const db = await this._getDb();
    if (!db) return;

    try {
      const txKv = db.transaction('kv', 'readwrite');
      for (const k of kvKeys) txKv.store.delete(k);
      await txKv.done;

      for (const storeName of SCOPED_STORES) {
        const tx = db.transaction(storeName, 'readwrite');
        const idx = tx.store.index('by_user');
        let cursor = await idx.openCursor(userId);
        while (cursor) {
          await cursor.delete();
          cursor = await cursor.continue();
        }
        await tx.done;
      }
    } catch (err) {
      console.warn(`Errore pulizia cache utente ${userId}:`, err?.message || err);
    }
  }

  // -------------------------------------------------------------------------
  // Store dedicati isolati per `userId` (`quote_drafts`, `cached_attachments`, `temp_audio`)
  // -------------------------------------------------------------------------

  _resolveUser(userId) {
    return userId || this._activeUserId || 'anonymous';
  }

  _scopedKey(userId, id) {
    return `${this._resolveUser(userId)}::${id}`;
  }

  async putScopedRecord(storeName, id, data, userId = null) {
    if (!SCOPED_STORES.includes(storeName)) throw new Error(`Store sconosciuto: ${storeName}`);
    const uid = this._resolveUser(userId);
    const key = this._scopedKey(uid, id);
    const payload = {
      key,
      id,
      userId: uid,
      updatedAt: new Date().toISOString(),
      data: safeClone(data),
    };
    const db = await this._getDb();
    if (!db) {
      this._memScoped[storeName].set(key, payload);
      return true;
    }
    await db.put(storeName, payload);
    return true;
  }

  async getScopedRecord(storeName, id, userId = null) {
    if (!SCOPED_STORES.includes(storeName)) return null;
    const uid = this._resolveUser(userId);
    const key = this._scopedKey(uid, id);
    const db = await this._getDb();
    if (!db) {
      const rec = this._memScoped[storeName].get(key);
      return rec ? safeClone(rec) : null;
    }
    const rec = await db.get(storeName, key);
    return rec || null;
  }

  async deleteScopedRecord(storeName, id, userId = null) {
    if (!SCOPED_STORES.includes(storeName)) return false;
    const uid = this._resolveUser(userId);
    const key = this._scopedKey(uid, id);
    const db = await this._getDb();
    if (!db) {
      this._memScoped[storeName].delete(key);
      return true;
    }
    await db.delete(storeName, key);
    return true;
  }

  async listScopedRecords(storeName, userId = null) {
    if (!SCOPED_STORES.includes(storeName)) return [];
    const uid = this._resolveUser(userId);
    const db = await this._getDb();
    if (!db) {
      return [...this._memScoped[storeName].values()]
        .filter(r => r.userId === uid)
        .map(r => safeClone(r));
    }
    return db.getAllFromIndex(storeName, 'by_user', uid);
  }

  /** Solo per test: azzera completamente lo stato in-memory. */
  _resetMemoryForTests() {
    this._pendingKv.clear();
    this._memKv.clear();
    for (const storeName of SCOPED_STORES) {
      this._memScoped[storeName].clear();
    }
    this._activeUserId = null;
    this._legacyPurged = false;
  }
}

export const localCache = new LocalCache();
