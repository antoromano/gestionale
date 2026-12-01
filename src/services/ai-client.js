// src/services/ai-client.js
// Unico punto di accesso all'IA per l'app. Ordine: Edge Function (chiavi sul server) → chiavi personali su questo
// browser (facoltative: OpenAI, Gemini, Claude) → ERRORE ESPLICITO. I modelli per rispondere si scoprono dai fornitori.

import { getSupabase } from './supabase.js';
import { store } from './store.js';
import * as core from './gemini-core.js';
import {
  generateStructured,
  openaiEmbed,
  openaiGenerate,
  resolveOpenAIModel,
  listOpenAIAvailableModels,
  anthropicGenerate,
  resolveAnthropicModel,
  listAnthropicAvailableModels,
  OPENAI_EMBED_MODEL,
} from './ai-providers.js';
import { routeAiRequest } from './ai-router.js';

export { GeminiError } from './gemini-core.js';

/** L'IA è disponibile in linea di principio? (cloud collegato o chiave personale presente) */
export function isAiConfigured() {
  const s = store.getSettings();
  return Boolean(getSupabase()) || Boolean(s.gemini_api_key) || Boolean(s.openai_api_key) || Boolean(s.anthropic_api_key);
}

async function viaEdge(action, body) {
  const client = getSupabase();
  if (!client) return null;
  const timeoutMs = 110000;
  const { data, error } = await Promise.race([
    client.functions.invoke('gemini-assistant', { body: { action, ...body } }),
    new Promise((_, rej) => setTimeout(() => rej(new core.GeminiError('timeout', `La funzione IA sul cloud non ha risposto entro ${timeoutMs / 1000} secondi.`)), timeoutMs)),
  ]);
  if (error) {
    let detail = error.message || 'errore sconosciuto';
    try {
      const j = await error.context?.json?.();
      if (j?.error?.message) detail = j.error.message;
    } catch {
      /* corpo non leggibile */
    }
    throw new core.GeminiError('unavailable', `La funzione IA sul cloud non risponde (${detail}).`);
  }
  if (data?.ok) return data;
  const err = data?.error || {};
  throw new core.GeminiError(err.code || 'unavailable', err.message || 'Errore IA sconosciuto.', err.details);
}

/** Chiavi personali salvate solo su questo dispositivo (facoltative: di norma le chiavi stanno sul server). */
function personalKeys() {
  const s = store.getSettings();
  return {
    openaiKey: s.openai_api_key || '',
    geminiKey: s.gemini_api_key || '',
    anthropicKey: s.anthropic_api_key || '',
    routingConfig: s.ai_routing || null,
    env: s.openai_chat_model ? { OPENAI_MODEL: s.openai_chat_model } : {},
  };
}

/**
 * Genera testo/JSON con l'IA rispettando `tier`, `providerOrder` e `modelOverrides`.
 * @returns {Promise<{data:any, model:string, via:'edge'|'direct', provider?:string, usage?:object|null, fallbackReason?:string|null, ms?:number, traceId?:string|null}>}
 */
export async function aiGenerate({
  system = '',
  parts,
  temperature = 0.1,
  json = true,
  maxTokens = undefined,
  budgetMs = undefined,
  tier = null,
  providerOrder = null,
  modelOverrides = null,
  skipEdgeTrace = false,
  traceSource = undefined,
}) {
  const { openaiKey, geminiKey, anthropicKey, routingConfig, env } = personalKeys();
  const hasPersonal = Boolean(openaiKey || geminiKey || anthropicKey);
  let edgeError = null;

  try {
    const res = await viaEdge('generate', {
      system,
      parts,
      temperature,
      json,
      maxTokens,
      budgetMs,
      tier,
      providerOrder,
      modelOverrides,
      skipEdgeTrace,
      traceSource,
    });
    if (res) {
      return {
        data: res.data,
        model: res.model,
        provider: res.provider,
        usage: res.usage ?? null,
        fallbackReason: res.fallbackReason ?? null,
        ms: res.ms ?? null,
        traceId: res.traceId ?? null,
        via: 'edge',
      };
    }
  } catch (err) {
    edgeError = err;
    if (!(err.code === 'no_api_key' && hasPersonal)) throw err;
  }

  if (hasPersonal) {
    const fallbackRoute = (!providerOrder || !modelOverrides)
      ? routeAiRequest({ manualTier: tier, routingConfig })
      : null;
    const res = await generateStructured({
      openaiKey,
      geminiKey,
      anthropicKey,
      env,
      system,
      parts,
      temperature,
      json,
      tier: tier || fallbackRoute?.tier || 'fast',
      providerOrder: providerOrder || fallbackRoute?.providerOrder || null,
      modelOverrides: modelOverrides || fallbackRoute?.modelOverrides || null,
      ...(maxTokens ? { maxTokens } : {}),
      ...(budgetMs ? { budgetMs } : {}),
    });
    return {
      data: res.data,
      model: res.model,
      provider: res.provider,
      usage: res.usage ?? null,
      fallbackReason: res.fallbackReason ?? null,
      ms: res.ms ?? null,
      traceId: null,
      via: 'direct',
    };
  }
  throw edgeError || new core.GeminiError('not_configured', 'IA non configurata: aggiungi la chiave sul server (secret OPENAI_API_KEY su Supabase) o una chiave personale in Impostazioni.');
}

/**
 * Vettori di ricerca a 768 numeri per uno o più testi. `source` dice chi li ha calcolati ('openai' | 'gemini'):
 * vettori di fornitori diversi non si possono confrontare tra loro.
 * @returns {Promise<{vectors:number[][], model:string, source:string, via:'edge'|'direct'}>}
 */
export async function aiEmbedBatch(texts) {
  const list = (Array.isArray(texts) ? texts : [texts]).map(t => String(t || ''));
  const { openaiKey, geminiKey, env } = personalKeys();
  const hasPersonal = Boolean(openaiKey || geminiKey);
  let edgeError = null;
  try {
    const res = await viaEdge('embed', list.length === 1 ? { text: list[0] } : { texts: list });
    if (res) {
      const vectors = Array.isArray(res.vectors) ? res.vectors : [res.values];
      return { vectors, model: res.model, source: res.source || 'gemini', via: 'edge' };
    }
  } catch (err) {
    edgeError = err;
    if (!(err.code === 'no_api_key' && hasPersonal)) throw err;
  }
  if (openaiKey) {
    const res = await openaiEmbed({ apiKey: openaiKey, env, texts: list });
    return { vectors: res.vectors, model: res.model, source: 'openai', via: 'direct' };
  }
  if (geminiKey) {
    const vectors = [];
    let model = '';
    for (const text of list) {
      const r = await core.embed({ apiKey: geminiKey, text });
      vectors.push(r.values);
      model = r.model;
    }
    return { vectors, model, source: 'gemini', via: 'direct' };
  }
  throw edgeError || new core.GeminiError('not_configured', 'IA non configurata.');
}

/** Vettore di ricerca per un solo testo. */
export async function aiEmbed(text) {
  const res = await aiEmbedBatch([text]);
  return { values: res.vectors[0], model: res.model, source: res.source, via: res.via };
}

/**
 * Diagnostica per Impostazioni: quali modelli userà, la lista di tutti i modelli chat/embedding disponibili
 * (`availableModels`) per ogni provider attivo e quale provider sta calcolando i vettori di ricerca.
 */
export async function aiDiagnose() {
  const { openaiKey, geminiKey, anthropicKey, env } = personalKeys();
  const hasAnyPersonal = Boolean(openaiKey || geminiKey || anthropicKey);
  try {
    const res = await viaEdge('diagnose', {});
    if (res) {
      return {
        ok: true,
        via: 'edge',
        openai: res.openai || null,
        gemini: res.gemini || null,
        anthropic: res.anthropic || null,
        embeddingActive: res.embeddingActive || null,
      };
    }
  } catch (err) {
    if (!(err.code === 'no_api_key' && hasAnyPersonal)) return { ok: false, code: err.code, message: err.message };
  }

  if (hasAnyPersonal) {
    const out = { ok: true, via: 'direct', openai: null, gemini: null, anthropic: null, embeddingActive: null };
    let anyOk = false;
    let firstErr = null;

    if (openaiKey) {
      try {
        const t0 = Date.now();
        const availableModels = await listOpenAIAvailableModels(openaiKey, { force: true });
        const model = await resolveOpenAIModel(openaiKey, { env });
        const probe = await openaiGenerate({ apiKey: openaiKey, env, parts: [{ text: 'Rispondi con questo JSON: {"ok":true}' }], timeoutMs: 20000 });
        out.openai = {
          ok: true,
          model,
          embedModel: env.OPENAI_EMBED_MODEL || OPENAI_EMBED_MODEL,
          probeOk: probe.data?.ok === true,
          usage: probe.usage ?? null,
          availableModels,
          ms: Date.now() - t0,
        };
        anyOk = true;
      } catch (err) {
        firstErr = firstErr || err;
        out.openai = { ok: false, code: err.code || 'unavailable', message: err.message };
      }
    }

    if (geminiKey) {
      try {
        const d = await core.diagnose({ apiKey: geminiKey, env });
        out.gemini = { ok: true, ...d };
        Object.assign(out, d); // retrocompatibilità campi radice generateModel / embedModel
        anyOk = true;
      } catch (err) {
        firstErr = firstErr || err;
        out.gemini = { ok: false, code: err.code || 'unavailable', message: err.message };
      }
    }

    if (anthropicKey) {
      try {
        const t0 = Date.now();
        const availableModels = await listAnthropicAvailableModels(anthropicKey, { force: true });
        const model = await resolveAnthropicModel(anthropicKey, { env });
        const probe = await anthropicGenerate({ apiKey: anthropicKey, env, parts: [{ text: 'Rispondi con {"ok":true}' }], temperature: 0 });
        out.anthropic = {
          ok: true,
          model,
          probeOk: probe.data?.ok === true,
          usage: probe.usage ?? null,
          availableModels,
          ms: Date.now() - t0,
        };
        anyOk = true;
      } catch (err) {
        firstErr = firstErr || err;
        out.anthropic = { ok: false, code: err.code || 'unavailable', message: err.message };
      }
    }

    if (openaiKey && out.openai?.ok) {
      out.embeddingActive = { provider: 'openai', model: out.openai.embedModel || OPENAI_EMBED_MODEL };
    } else if (geminiKey && out.gemini?.ok && out.gemini.embedModel) {
      out.embeddingActive = { provider: 'gemini', model: out.gemini.embedModel };
    }

    if (!anyOk && firstErr) {
      return { ok: false, code: firstErr.code || 'unavailable', message: firstErr.message };
    }
    return out;
  }

  return { ok: false, code: 'not_configured', message: 'IA non configurata.' };
}
