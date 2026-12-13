// src/utils/indexed-db.js
// Wrapper retrocompatibile per bozze preventivi, allegati e audio temporanei.
// Isola automaticamente ogni record per `user_id` tramite `src/services/local-cache.js` (IndexedDB + fallback Vitest).

import { localCache } from '../services/local-cache.js';

export async function saveQuoteDraft(draftId, quoteData, userId = null) {
  try {
    await localCache.putScopedRecord('quote_drafts', draftId || 'new_quote_draft', quoteData, userId);
    return true;
  } catch (err) {
    console.error('Errore nel salvataggio della bozza su IndexedDB:', err);
    return false;
  }
}

export async function getQuoteDraft(draftId = 'new_quote_draft', userId = null) {
  try {
    const record = await localCache.getScopedRecord('quote_drafts', draftId, userId);
    return record ? record.data : null;
  } catch (err) {
    console.error('Errore nel recupero della bozza da IndexedDB:', err);
    return null;
  }
}

export async function deleteQuoteDraft(draftId = 'new_quote_draft', userId = null) {
  try {
    await localCache.deleteScopedRecord('quote_drafts', draftId, userId);
    return true;
  } catch (err) {
    console.error('Errore nella rimozione della bozza da IndexedDB:', err);
    return false;
  }
}

export async function listQuoteDrafts(userId = null) {
  try {
    return await localCache.listScopedRecords('quote_drafts', userId);
  } catch (err) {
    console.error('Errore nella lettura delle bozze:', err);
    return [];
  }
}

export async function saveCachedAttachment(id, data, userId = null) {
  try {
    await localCache.putScopedRecord('cached_attachments', id, data, userId);
    return true;
  } catch (err) {
    console.error('Errore salvataggio allegato su IndexedDB:', err);
    return false;
  }
}

export async function getCachedAttachment(id, userId = null) {
  try {
    const record = await localCache.getScopedRecord('cached_attachments', id, userId);
    return record ? record.data : null;
  } catch {
    return null;
  }
}

export async function deleteCachedAttachment(id, userId = null) {
  try {
    await localCache.deleteScopedRecord('cached_attachments', id, userId);
    return true;
  } catch {
    return false;
  }
}

export async function saveTempAudio(id, data, userId = null) {
  try {
    await localCache.putScopedRecord('temp_audio', id, data, userId);
    return true;
  } catch (err) {
    console.error('Errore salvataggio audio temporaneo su IndexedDB:', err);
    return false;
  }
}

export async function getTempAudio(id, userId = null) {
  try {
    const record = await localCache.getScopedRecord('temp_audio', id, userId);
    return record ? record.data : null;
  } catch {
    return null;
  }
}

export async function deleteTempAudio(id, userId = null) {
  try {
    await localCache.deleteScopedRecord('temp_audio', id, userId);
    return true;
  } catch {
    return false;
  }
}
