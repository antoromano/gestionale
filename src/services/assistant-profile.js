// src/services/assistant-profile.js
// Profilo dell'assistente personale (FASE 2):
//  1) `identity_context` — Chi sei / Contesto aziendale, servizi offerti, clienti tipo, vincoli operativi e obiettivi
//  2) `global_instructions` — Tono, stile, lingua, formato e regole anti-allucinazione
//  3) `domain_rules` — Regole per ciascun ambito canonico
//  4) `live_data_permissions` — Interruttori privacy sui dati vivi del gestionale
//
// Ogni salvataggio crea automaticamente uno snapshot numerato della versione precedente (sia nella riga locale/extra
// per funzionamento immediato e offline, sia best-effort nella tabella `brain_assistant_profile_versions` su Supabase).

import { store } from './store.js';
import { cloud } from './cloud.js';
import { generateId } from '../utils/id.js';
import { normalizeProfile, buildRagPrompt, todayIn } from './rag-core.js';

export const MAX_PROFILE_VERSIONS = 25;

/** La riga salvata (la più recente), oppure null se non è mai stata toccata. */
export function getAssistantProfileRow() {
  const rows = (store.getAll('brain_assistant_profiles') || []);
  if (rows.length === 0) return null;
  return [...rows].sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')))[0];
}

/** Profilo completo e pronto all'uso (i campi mancanti prendono i valori di partenza; finanze spente se non accese). */
export function getAssistantProfile() {
  return normalizeProfile(getAssistantProfileRow());
}

function cleanSnapshot(profile) {
  const p = normalizeProfile(profile);
  return {
    identity_context: p.identity_context,
    global_instructions: p.global_instructions,
    domain_rules: { ...p.domain_rules },
    live_data_permissions: { ...p.live_data_permissions },
  };
}

function profilesAreEqual(a, b) {
  return JSON.stringify(cleanSnapshot(a)) === JSON.stringify(cleanSnapshot(b));
}

/** Restituisce lo storico snapshot salvato localmente sulla riga del profilo (dal più recente al più vecchio). */
export function getAssistantProfileVersions() {
  const row = getAssistantProfileRow();
  const list = Array.isArray(row?.versions) ? row.versions : [];
  return [...list].sort((a, b) => (Number(b.version_number) || 0) - (Number(a.version_number) || 0));
}

/**
 * Legge lo storico versioni completo unendo `public.brain_assistant_profile_versions` (se il cloud è attivo)
 * con gli snapshot locali.
 */
export async function fetchAssistantProfileVersions({ client = cloud?.client || null, userId = cloud?.userId || null } = {}) {
  const local = getAssistantProfileVersions();
  if (!client) return local;

  try {
    let q = client.from('brain_assistant_profile_versions').select('*').order('created_at', { ascending: false }).limit(MAX_PROFILE_VERSIONS);
    if (userId) q = q.eq('user_id', userId);
    const { data, error } = await q;
    if (error || !Array.isArray(data)) return local;

    const byKey = new Map();
    for (const v of data) {
      const key = v.id || `v_${v.version_number}_${v.created_at}`;
      byKey.set(key, {
        id: v.id,
        version_number: Number(v.version_number) || 1,
        note: v.note || '',
        snapshot: cleanSnapshot(v.snapshot),
        created_at: v.created_at,
      });
    }
    for (const v of local) {
      const key = v.id || `v_${v.version_number}_${v.created_at}`;
      const dupByNum = [...byKey.values()].some(x => x.version_number === v.version_number && String(x.created_at || '').slice(0, 19) === String(v.created_at || '').slice(0, 19));
      if (!byKey.has(key) && !dupByNum) byKey.set(key, v);
    }
    return [...byKey.values()]
      .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')) || (b.version_number - a.version_number))
      .slice(0, MAX_PROFILE_VERSIONS);
  } catch {
    return local;
  }
}

/**
 * Salva il profilo creando automaticamente uno snapshot della versione precedente quando il profilo cambia
 * (o se viene richiesta una nota di versione esplicita).
 *
 * `patch` può contenere `identity_context`, `global_instructions`, `domain_rules`, `live_data_permissions` (anche parziali).
 * `options` può contenere `{ note, client, userId, skipVersion }`.
 */
export function saveAssistantProfile(patch = {}, options = {}) {
  const row = getAssistantProfileRow();
  const current = normalizeProfile(row);
  const next = {
    identity_context: patch.identity_context !== undefined
      ? String(patch.identity_context).trim()
      : current.identity_context,
    global_instructions: patch.global_instructions !== undefined
      ? String(patch.global_instructions).trim()
      : current.global_instructions,
    domain_rules: { ...current.domain_rules, ...(patch.domain_rules || {}) },
    live_data_permissions: { ...current.live_data_permissions, ...(patch.live_data_permissions || {}) },
  };
  for (const k of Object.keys(next.live_data_permissions)) {
    next.live_data_permissions[k] = next.live_data_permissions[k] === true;
  }

  const prevVersions = Array.isArray(row?.versions) ? [...row.versions] : [];
  const changed = !profilesAreEqual(current, next) || Boolean(options?.note);
  let snapshotEntry = null;

  if (!options?.skipVersion && changed) {
    const maxNum = prevVersions.reduce((m, v) => Math.max(m, Number(v?.version_number) || 0), 0);
    const defaultNote = typeof options?.note === 'string' && options.note.trim()
      ? options.note.trim().slice(0, 240)
      : (row ? '' : 'Profilo iniziale predefinito');
    snapshotEntry = {
      id: generateId(),
      version_number: maxNum + 1,
      note: defaultNote,
      snapshot: cleanSnapshot(current),
      created_at: new Date().toISOString(),
    };
  }

  const nextVersions = snapshotEntry
    ? [snapshotEntry, ...prevVersions].slice(0, MAX_PROFILE_VERSIONS)
    : prevVersions;

  const payload = { ...next, versions: nextVersions };
  const savedRow = row
    ? store.update('brain_assistant_profiles', row.id, payload)
    : store.create('brain_assistant_profiles', payload);

  // Scrittura asincrona best-effort su `public.brain_assistant_profile_versions` se collegati a Supabase
  const client = options?.client !== undefined ? options.client : (cloud?.started && cloud?.client ? cloud.client : null);
  const userId = options?.userId !== undefined ? options.userId : (cloud?.userId || null);
  if (snapshotEntry && client) {
    Promise.resolve(
      client.from('brain_assistant_profile_versions').insert({
        id: snapshotEntry.id,
        ...(userId ? { user_id: userId } : {}),
        profile_id: savedRow?.id || row?.id || null,
        version_number: snapshotEntry.version_number,
        note: snapshotEntry.note,
        snapshot: snapshotEntry.snapshot,
        created_at: snapshotEntry.created_at,
      }),
    ).then(res => {
      if (res?.error) console.warn('[assistant-profile] Impossibile salvare versione profilo su cloud:', res.error.message);
    }).catch(err => {
      console.warn('[assistant-profile] Errore salvataggio versione profilo:', err?.message || err);
    });
  }

  return savedRow;
}

/**
 * Ripristina uno snapshot precedente (identificato da `versionId` o `version_number`),
 * salvando prima automaticamente uno snapshot dello stato attuale così non si perde mai nulla.
 */
export async function restoreAssistantProfileVersion(versionIdOrNumber, options = {}) {
  const all = await fetchAssistantProfileVersions(options);
  const target = all.find(v => v.id === versionIdOrNumber || Number(v.version_number) === Number(versionIdOrNumber));
  if (!target?.snapshot) {
    throw new Error('Versione del profilo non trovata.');
  }
  const snap = cleanSnapshot(target.snapshot);
  return saveAssistantProfile(snap, {
    ...options,
    note: options?.note || `Ripristino dalla versione #${target.version_number}`,
  });
}

/**
 * Genera l'anteprima esatta del System Prompt completo che il modello riceve per un dato dominio.
 */
export function buildSystemPromptPreview(profileInput = null, { domain = 'work', today = null } = {}) {
  const profile = normalizeProfile(profileInput || getAssistantProfileRow());
  const tz = store.getSettings()?.timezone || 'Europe/Rome';
  const { system } = buildRagPrompt({
    profile,
    domain,
    chunks: [],
    facts: [],
    graph: [],
    live: [],
    today: today || todayIn(tz),
  });
  return system;
}
