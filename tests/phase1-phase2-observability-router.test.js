// tests/phase1-phase2-observability-router.test.js
// Test completi FASE 1 (Osservabilità: ai_traces, calcolo costi, feedback 👍/👎, check Edge sync)
// e FASE 2 (System Prompt con identity_context + versioning profilo + Router Modelli a 3 tier).

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

import { store } from '../src/services/store.js';
import { cloud, LOCAL_ONLY_SETTINGS } from '../src/services/cloud.js';
import { SYNCED_TABLES } from '../src/services/cloud-schema.js';
import { setSupabaseForTests } from '../src/services/supabase.js';
import { createFakeCloud } from './helpers/fake-supabase.js';

import {
  estimateCostEur,
  registerModelPricing,
  setModelPricingTable,
  DEFAULT_MODEL_PRICING_EUR_PER_1M,
  recordTrace,
  submitTraceFeedback,
  fetchTraces,
  summarizeTraces,
  clearLocalTraces,
  getLocalTraces,
  hashPrompt,
} from '../src/services/ai-trace.js';
import {
  routeAiRequest,
  normalizeRoutingConfig,
} from '../src/services/ai-router.js';
import {
  generateStructured,
  pickOpenAIModel,
  pickAnthropicModel,
  listUsableOpenAIModels,
  listUsableAnthropicModels,
  clearOpenAICache,
  clearAnthropicCache,
} from '../src/services/ai-providers.js';
import {
  pickGenerateModel,
  listUsableGeminiModels,
  clearModelCache,
} from '../src/services/gemini-core.js';
import { buildRagPrompt, normalizeProfile } from '../src/services/rag-core.js';
import { askPersonalRagServer } from '../src/services/rag-server.js';
import { askPersonalRag } from '../src/services/personal-rag.js';
import { buildAiPayload, composeSystemInstruction, processAiPrompt } from '../src/services/ai.js';
import {
  getAssistantProfile,
  saveAssistantProfile,
  getAssistantProfileVersions,
  fetchAssistantProfileVersions,
  restoreAssistantProfileVersion,
  buildSystemPromptPreview,
} from '../src/services/assistant-profile.js';
import { extractAuthorFacts } from '../src/services/brain-docs.js';
import { handleUpdate } from '../supabase/functions/telegram-webhook/handler.js';
import { COPIES, HEADER, checkEdgeShared } from '../scripts/sync-edge-shared.mjs';

async function makeSignedInFake() {
  const fake = createFakeCloud();
  const { data: { user } } = await fake.browser().auth.signUp({ email: 'antonio@test.it', password: 'pw' });
  return { fake, client: fake.browser(), userId: user.id };
}

const OPENAI_MODELS_LIST = [
  { id: 'gpt-5.5' },
  { id: 'gpt-5.5-mini' },
  { id: 'gpt-5.5-nano' },
  { id: 'gpt-5.5-2026-03-01' },
  { id: 'o3-mini' },
  { id: 'text-embedding-3-small' },
  { id: 'whisper-1' },
];

const GEMINI_MODELS_LIST = [
  { name: 'models/gemini-2.5-pro', supportedGenerationMethods: ['generateContent'] },
  { name: 'models/gemini-flash-latest', supportedGenerationMethods: ['generateContent'] },
  { name: 'models/gemini-flash-lite-latest', supportedGenerationMethods: ['generateContent'] },
  { name: 'models/gemini-embedding-001', supportedGenerationMethods: ['embedContent'] },
];

const CLAUDE_MODELS_LIST = [
  { id: 'claude-opus-4-5', created_at: '2026-04-01T00:00:00Z' },
  { id: 'claude-sonnet-4-5', created_at: '2026-03-01T00:00:00Z' },
  { id: 'claude-haiku-5-5', created_at: '2026-05-01T00:00:00Z' },
];

function makeMultiProviderFetch({
  openaiStatus = 200,
  geminiStatus = 200,
  anthropicStatus = 200,
  answerJson = { answer: 'Risposta verificata dalle fonti.', used_sources: [], suggested_rule: null },
} = {}) {
  const calls = [];
  const vec768 = Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0));

  const fetchFn = async (url, init = {}) => {
    const u = String(url);
    calls.push({ url: u, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null });

    if (u.includes('api.openai.com')) {
      if (u.endsWith('/models')) {
        return { ok: true, status: 200, json: async () => ({ data: OPENAI_MODELS_LIST }) };
      }
      if (u.endsWith('/embeddings')) {
        const input = JSON.parse(init.body || '{}').input || [''];
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: input.map((_, index) => ({ index, embedding: vec768 })),
            usage: { total_tokens: 18 },
          }),
        };
      }
      if (u.endsWith('/chat/completions')) {
        if (openaiStatus !== 200) {
          return {
            ok: false,
            status: openaiStatus,
            text: async () => JSON.stringify({ error: { code: 'rate_limit', message: 'OpenAI temporaneamente saturo' } }),
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            choices: [{ message: { content: JSON.stringify(answerJson) } }],
            usage: { prompt_tokens: 1200, completion_tokens: 300, total_tokens: 1500 },
          }),
        };
      }
    }

    if (u.includes('generativelanguage.googleapis.com')) {
      if (u.includes('/models?')) {
        return { ok: true, status: 200, json: async () => ({ models: GEMINI_MODELS_LIST }) };
      }
      if (u.includes(':embedContent')) {
        return { ok: true, status: 200, json: async () => ({ embedding: { values: vec768 } }) };
      }
      if (u.includes(':generateContent')) {
        if (geminiStatus !== 200) {
          return {
            ok: false,
            status: geminiStatus,
            text: async () => JSON.stringify({ error: { message: 'Gemini overloaded' } }),
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            candidates: [{ content: { parts: [{ text: JSON.stringify(answerJson) }] } }],
            usageMetadata: { promptTokenCount: 900, candidatesTokenCount: 220, totalTokenCount: 1120 },
          }),
        };
      }
    }

    if (u.includes('api.anthropic.com')) {
      if (u.includes('/models')) {
        return { ok: true, status: 200, json: async () => ({ data: CLAUDE_MODELS_LIST }) };
      }
      if (u.endsWith('/messages')) {
        if (anthropicStatus !== 200) {
          return {
            ok: false,
            status: anthropicStatus,
            text: async () => JSON.stringify({ error: { message: 'Claude unavailable' } }),
          };
        }
        const raw = JSON.stringify(answerJson).slice(1); // prefill `{`
        return {
          ok: true,
          status: 200,
          json: async () => ({
            content: [{ type: 'text', text: raw }],
            stop_reason: 'end_turn',
            usage: { input_tokens: 1100, output_tokens: 280 },
          }),
        };
      }
    }

    return { ok: false, status: 404, text: async () => 'not found' };
  };

  return { fetchFn, calls };
}

describe('FASE 1 & FASE 2 — Osservabilità, Versioning System Prompt & Router Modelli', () => {
  beforeEach(() => {
    store.resetForTests?.();
    store.clearAll();
    cloud.stop?.();
    setSupabaseForTests(null);
    clearLocalTraces();
    clearOpenAICache();
    clearAnthropicCache();
    clearModelCache();
    setModelPricingTable(DEFAULT_MODEL_PRICING_EUR_PER_1M);
  });

  // ---------------------------------------------------------------------------
  // 1. Scrittura ai_traces (ok, errore, fallback, cache_hit, costi) + non-blocking
  // ---------------------------------------------------------------------------
  describe('1. Osservabilità: ai_traces, stima costi e non-blocking su errore DB', () => {
    it('non sincronizza ai_traces in SYNCED_TABLES e mantiene anthropic_api_key solo locale', () => {
      expect(SYNCED_TABLES).not.toContain('ai_traces');
      expect(SYNCED_TABLES).not.toContain('brain_assistant_profile_versions');
      expect(LOCAL_ONLY_SETTINGS).toContain('anthropic_api_key');
      expect(LOCAL_ONLY_SETTINGS).toContain('openai_api_key');
      expect(LOCAL_ONLY_SETTINGS).toContain('gemini_api_key');
    });

    it('calcola estimated_cost_eur per modelli noti, supporta aggiornamento tariffe e restituisce null su modelli sconosciuti', () => {
      // gpt-5.5-mini: input 0.25€/1M, output 2.00€/1M -> 10.000 in + 2.000 out = 0.0025 + 0.004 = 0.0065 €
      const known = estimateCostEur({
        provider: 'openai',
        model: 'gpt-5.5-mini',
        inputTokens: 10000,
        outputTokens: 2000,
      });
      expect(known).toBeCloseTo(0.0065, 6);

      // Modello sconosciuto -> rigorosamente null (nessuna cifra inventata)
      expect(estimateCostEur({
        provider: 'openai',
        model: 'modello-futuro-sconosciuto-99',
        inputTokens: 5000,
        outputTokens: 1000,
      })).toBeNull();

      // Registrazione dinamica di una nuova tariffa
      registerModelPricing({ match: 'modello-futuro-sconosciuto-99', provider: 'openai', input: 1.0, output: 3.0 });
      expect(estimateCostEur({
        provider: 'openai',
        model: 'modello-futuro-sconosciuto-99',
        inputTokens: 1_000_000,
        outputTokens: 1_000_000,
      })).toBeCloseTo(4.0, 6);
    });

    it('scrive ai_traces completi (ok, fallback, errore e cache_hit) su Supabase con RLS attiva', async () => {
      const { fake, client, userId } = await makeSignedInFake();

      // 1) Caso OK + fallback (OpenAI 503 -> Gemini risponde)
      const { fetchFn } = makeMultiProviderFetch({
        openaiStatus: 503,
        geminiStatus: 200,
        answerJson: { answer: 'Il tagliando scade a maggio.', used_sources: [], suggested_rule: null },
      });

      const resOk = await askPersonalRagServer({
        client,
        env: { OPENAI_API_KEY: 'sk-oa', GEMINI_API_KEY: 'AIza-gem' },
        fetchFn,
        question: 'Quando scade il tagliando della macchina?',
      });

      expect(resOk.answer).toContain('maggio');
      expect(resOk.traceId).toMatch(/^trc_/);
      expect(resOk.provider).toBe('gemini');
      expect(resOk.usage).toEqual({ inputTokens: 900, outputTokens: 220, totalTokens: 1120 });
      expect(typeof resOk.estimatedCostEur).toBe('number');
      expect(resOk.routerTier).toBeDefined();

      expect(fake.tables.ai_traces).toHaveLength(1);
      const rowOk = fake.tables.ai_traces[0];
      expect(rowOk.trace_id).toBe(resOk.traceId);
      expect(rowOk.user_id).toBe(userId);
      expect(rowOk.source).toBe('rag_chat');
      expect(rowOk.status).toBe('ok');
      expect(rowOk.provider).toBe('gemini');
      expect(rowOk.fallback_reason).toMatch(/OpenAI/i);
      expect(rowOk.prompt_hash).toBe(hashPrompt(rowOk.system_prompt));
      expect(rowOk.breakdown_ms).toHaveProperty('embed');
      expect(rowOk.breakdown_ms).toHaveProperty('retrieval');
      expect(rowOk.breakdown_ms).toHaveProperty('llm');
      expect(rowOk.cache_hit).toBe(false);

      // 2) Caso ERRORE (tutti i provider giù) -> registra status='error' e propaga l'errore all'utente
      const { fetchFn: failFetch } = makeMultiProviderFetch({ openaiStatus: 503, geminiStatus: 503 });
      await expect(askPersonalRagServer({
        client,
        env: { OPENAI_API_KEY: 'sk-oa', GEMINI_API_KEY: 'AIza-gem' },
        fetchFn: failFetch,
        question: 'Domanda che fallirà',
      })).rejects.toThrow(/Nessun fornitore IA ha risposto/);

      expect(fake.tables.ai_traces).toHaveLength(2);
      const rowErr = fake.tables.ai_traces[1];
      expect(rowErr.status).toBe('error');
      expect(rowErr.error_code).toBe('unavailable');
      expect(rowErr.error_message).toMatch(/OpenAI.*Gemini/);

      // 3) Predisposizione cache_hit = true per Fase 3
      await recordTrace({
        source: 'rag_chat',
        cache_hit: true,
        user_input: 'Domanda in cache',
        raw_output: { answer: 'Da cache' },
        latency_ms: 4,
        status: 'ok',
      }, { client });
      expect(fake.tables.ai_traces[2].cache_hit).toBe(true);

      // Riepilogo KPI
      const fetched = await fetchTraces({ days: 7 }, { client });
      const summary = summarizeTraces(fetched);
      expect(summary.totalCalls).toBe(3);
      expect(summary.errorCalls).toBe(1);
      expect(summary.cacheHits).toBe(1);
      expect(summary.totalTokens).toBe(1120);
    });

    it('NON blocca mai la risposta AI se il salvataggio su ai_traces fallisce nel database', async () => {
      const { fake, client } = await makeSignedInFake();
      fake.failNext('ai_traces', { message: 'Connessione al log database rifiutata' });

      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const { fetchFn } = makeMultiProviderFetch({
        answerJson: { answer: 'Risposta consegnata nonostante il guasto ai log!', used_sources: [], suggested_rule: null },
      });

      const res = await askPersonalRagServer({
        client,
        env: { OPENAI_API_KEY: 'sk-oa' },
        fetchFn,
        question: 'Qual è la mia tariffa?',
      });

      expect(res.answer).toBe('Risposta consegnata nonostante il guasto ai log!');
      expect(res.traceId).toMatch(/^trc_/);
      expect(fake.tables.ai_traces).toHaveLength(0); // scrittura DB fallita
      expect(warnSpy).toHaveBeenCalled();
      warnSpy.mockRestore();
    });

    it('traccia anche processAiPrompt (inspector) ed extractAuthorFacts (import_facts) restituendo traceId e usage', async () => {
      const { fetchFn } = makeMultiProviderFetch({
        answerJson: {
          summary: '1 → spesa registrata',
          clients_to_create: [],
          todos: [{ title: 'Inviare fattura', priority: 'alta' }],
          appointments: [],
          body_log: null,
          finance_transactions: [],
          trading_items: [],
          critique: null,
          facts: [{ subject: 'Io', fact_key: 'linguaggio', fact_value: 'TypeScript', category: 'preference', evidence: 'uso sempre TypeScript' }],
        },
      });
      const origFetch = globalThis.fetch;
      globalThis.fetch = fetchFn;
      try {
        store.updateSettings({ openai_api_key: 'sk-personal-test' });
        const insp = await processAiPrompt({ prompt: 'Ricordami di inviare la fattura entro domani' });
        expect(insp.traceId).toMatch(/^trc_/);
        expect(insp.routerTier).toBe('fast');
        expect(insp.usage).toEqual({ inputTokens: 1200, outputTokens: 300, totalTokens: 1500 });
        expect(typeof insp.estimatedCostEur).toBe('number');
        expect(typeof insp.latencyMs).toBe('number');

        await extractAuthorFacts({
          title: 'Chat Architettura',
          provider: 'chatgpt',
          messages: [{ role: 'user', content: 'Nei nuovi progetti uso sempre TypeScript per sicurezza.' }],
        });

        const local = getLocalTraces();
        expect(local.some(t => t.source === 'inspector' && t.trace_id === insp.traceId)).toBe(true);
        expect(local.some(t => t.source === 'import_facts' && t.status === 'ok')).toBe(true);
      } finally {
        globalThis.fetch = origFetch;
      }

      // Verifica anche il tracciamento su `telegram-webhook` (sia estrazione messaggio sia /ask)
      const { fake: fakeTg } = await makeSignedInFake();
      await fakeTg.service().from('telegram_bot_subscribers').insert({ chat_id: 777, user_id: fakeTg.currentUid, is_authorized: true });
      const baseAiFetch = makeMultiProviderFetch({
        answerJson: {
          summary: '1 → spesa benzina',
          finance_transactions: [{ type: 'expense', amount: 35, description: 'Benzina', category: 'Trasporti', date: '2026-12-01' }],
          answer: 'Hai speso 35€ di benzina.',
          used_sources: [],
          suggested_rule: null,
        },
      }).fetchFn;
      const tgFetch = async (url, init) => {
        if (String(url).includes('api.telegram.org')) {
          return { ok: true, status: 200, json: async () => ({ ok: true, result: { message_id: 1 } }) };
        }
        return baseAiFetch(url, init);
      };
      const tgDeps = {
        env: { TELEGRAM_BOT_TOKEN: 'bot-tok', TELEGRAM_ALLOWED_USER_ID: '777', OPENAI_API_KEY: 'sk-oa' },
        supabase: fakeTg.service(),
        fetch: tgFetch,
      };
      await handleUpdate({ message: { chat: { id: 777 }, from: { id: 777 }, text: 'Ho speso 35 euro di benzina', date: 1764580000 } }, tgDeps);
      await handleUpdate({ message: { chat: { id: 777 }, from: { id: 777 }, text: '/ask Quanto ho speso oggi?', date: 1764580010 } }, tgDeps);

      expect(fakeTg.tables.ai_traces.filter(t => t.source === 'telegram')).toHaveLength(2);
    });
  });

  // ---------------------------------------------------------------------------
  // 2. Salvataggio feedback 👍 / 👎 su un trace
  // ---------------------------------------------------------------------------
  describe('2. Feedback rapido 👍 / 👎 su trace_id', () => {
    it('aggiorna user_feedback (+1 / -1) su ai_traces e permette di filtrare i feedback negativi', async () => {
      const { fake, client } = await makeSignedInFake();

      const { traceId } = await recordTrace({
        source: 'rag_chat',
        domain: 'work',
        router_tier: 'balanced',
        provider: 'openai',
        model: 'gpt-5.5-mini',
        user_input: 'Riassumi gli accordi con Rossi',
        raw_output: { answer: 'Accordo mensile.' },
        status: 'ok',
      }, { client });

      const up = await submitTraceFeedback(traceId, 1, { client });
      expect(up.ok).toBe(true);
      expect(fake.tables.ai_traces[0].user_feedback).toBe(1);

      const down = await submitTraceFeedback(traceId, -1, { client });
      expect(down.ok).toBe(true);
      expect(fake.tables.ai_traces[0].user_feedback).toBe(-1);

      const negOnly = await fetchTraces({ status: 'negative' }, { client });
      expect(negOnly).toHaveLength(1);
      expect(negOnly[0].trace_id).toBe(traceId);

      // Valori fuori da {-1, 1, null} vengono rifiutati
      await expect(submitTraceFeedback(traceId, 5, { client })).rejects.toThrow(/feedback/);
    });
  });

  // ---------------------------------------------------------------------------
  // 3. Versioning brain_assistant_profiles + identity_context nel System Prompt
  // ---------------------------------------------------------------------------
  describe('3. System Prompt evoluto (identity_context) e Versioning con Ripristino', () => {
    it('include "## Identità e Contesto Aziendale" prima di "## Come rispondere" in RAG e Inspector, mantenendo retrocompatibilità se vuoto', () => {
      // Caso vuoto: retrocompatibile, nessuna intestazione vuota
      const legacyPrompt = buildRagPrompt({
        profile: { global_instructions: 'Sii sintetico.' },
        domain: 'work',
        today: '2026-12-01',
      }).system;
      expect(legacyPrompt).not.toContain('## Identità e Contesto Aziendale');
      expect(legacyPrompt).toContain('## Come rispondere (regole generali)');

      // Caso popolato: Identità aziendale compare PRIMA di Come rispondere
      const evolvedProfile = normalizeProfile({
        identity_context: 'Studio di sviluppo software B2B su stack Next.js + Supabase. Tariffa 65€/h.',
        global_instructions: 'Risposte dirette con elenchi puntati.',
        domain_rules: { work: 'Proteggi il margine orario.' },
      });
      const ragSystem = buildRagPrompt({ profile: evolvedProfile, domain: 'work', today: '2026-12-01' }).system;
      const idxIdentity = ragSystem.indexOf('## Identità e Contesto Aziendale');
      const idxHow = ragSystem.indexOf('## Come rispondere');
      expect(idxIdentity).toBeGreaterThan(-1);
      expect(idxHow).toBeGreaterThan(idxIdentity);
      expect(ragSystem).toContain('Tariffa 65€/h');

      // Anche composeSystemInstruction (Inspector AI / Avvocato del Diavolo) rispetta lo stesso ordine
      const aiPayload = buildAiPayload({
        prompt: 'Valuta preventivo per cliente Alfa',
        assistantProfile: evolvedProfile,
        domain: 'work',
      });
      const inspectorSystem = composeSystemInstruction(aiPayload);
      const inspIdxIdentity = inspectorSystem.indexOf('## Identità e Contesto Aziendale');
      const inspIdxHow = inspectorSystem.indexOf('## Come rispondere');
      expect(inspIdxIdentity).toBeGreaterThan(-1);
      expect(inspIdxHow).toBeGreaterThan(inspIdxIdentity);
      expect(inspectorSystem).toContain('Studio di sviluppo software B2B');
    });

    it('crea snapshot ad ogni salvataggio (locale + cloud) e ripristina una versione precedente senza perdere lo storico', async () => {
      const { fake, client, userId } = await makeSignedInFake();

      // 1° salvataggio: archivia il profilo iniziale predefinito come versione #1
      saveAssistantProfile({
        identity_context: 'Consulente Cloud v1',
        global_instructions: 'Tono sobrio v1.',
      }, { note: 'Prima impostazione', client, userId });

      // 2° salvataggio: archivia 'Consulente Cloud v1' come versione #2
      saveAssistantProfile({
        identity_context: 'Agenzia Prodotto AI v2',
        global_instructions: 'Tono analitico v2.',
        live_data_permissions: { body: false, todos_calendar: true, clients: true, finances: false },
      }, { note: 'Passaggio ad agenzia v2', client, userId });

      await new Promise(r => setTimeout(r, 20)); // attende insert best-effort su fake-supabase

      expect(getAssistantProfile().identity_context).toBe('Agenzia Prodotto AI v2');
      const versions = await fetchAssistantProfileVersions({ client, userId });
      expect(versions.length).toBe(2);
      expect(fake.tables.brain_assistant_profile_versions.length).toBe(2);

      const v2Snapshot = versions.find(v => v.version_number === 2);
      expect(v2Snapshot.snapshot.identity_context).toBe('Consulente Cloud v1');

      // Ripristino della versione #2 (che conteneva lo stato v1)
      await restoreAssistantProfileVersion(v2Snapshot.id, { client, userId });
      const restored = getAssistantProfile();
      expect(restored.identity_context).toBe('Consulente Cloud v1');
      expect(restored.global_instructions).toBe('Tono sobrio v1.');
      expect(restored.live_data_permissions.clients).toBe(false);

      // Il ripristino ha salvato a sua volta lo stato v2 come versione #3
      expect(getAssistantProfileVersions().length).toBe(3);
      expect(buildSystemPromptPreview()).toContain('Consulente Cloud v1');
    });
  });

  // ---------------------------------------------------------------------------
  // 4. Router Modelli (fast / balanced / strong, override, ordine provider e pick modelli)
  // ---------------------------------------------------------------------------
  describe('4. Router Modelli (ai-router.js) e selezione modelli per tier nei provider', () => {
    it('classifica correttamente fast, balanced, strong e rispetta manualTier, providerOrder e modelOverrides', () => {
      // Domanda breve fattuale -> fast
      const rFast = routeAiRequest({
        task: 'rag_chat',
        question: 'Qual è la targa dell\'auto?',
        chunkCount: 1,
      });
      expect(rFast.tier).toBe('fast');

      // Ingestion batch -> fast
      expect(routeAiRequest({ task: 'ingestion_batch', profile: 'ingestion_batch', question: '10 note' }).tier).toBe('fast');

      // Chat RAG standard multi-fonte -> balanced
      const rBal = routeAiRequest({
        task: 'rag_chat',
        question: 'Riassumi gli aggiornamenti emersi nelle ultime riunioni con il team sul portale clienti e le consegne previste.',
        chunkCount: 3,
      });
      expect(rBal.tier).toBe('balanced');

      // Devils advocate -> strong
      expect(routeAiRequest({ task: 'inspector', devilsAdvocate: true, question: 'Preventivo 2000€' }).tier).toBe('strong');

      // Analisi preventivi/margini o molti chunk -> strong
      expect(routeAiRequest({ task: 'rag_chat', question: 'Analizza questo preventivo e la marginalità netta del progetto', chunkCount: 2 }).tier).toBe('strong');
      expect(routeAiRequest({ task: 'rag_chat', question: 'Cosa dice lo storico?', chunkCount: 7 }).tier).toBe('strong');

      // Override manuale + routingConfig utente con ordine provider personalizzato e override modello
      const customRouting = normalizeRoutingConfig({
        providerOrder: ['anthropic', 'openai', 'gemini'],
        tiers: {
          strong: { preferredProvider: 'anthropic', model: 'claude-opus-4-5' },
          fast: { preferredProvider: 'gemini', model: '' },
        },
      });
      const rManual = routeAiRequest({
        task: 'rag_chat',
        question: 'Ciao',
        manualTier: 'potente',
        routingConfig: customRouting,
      });
      expect(rManual.tier).toBe('strong');
      expect(rManual.providerOrder).toEqual(['anthropic', 'openai', 'gemini']);
      expect(rManual.modelOverrides).toEqual({ anthropic: 'claude-opus-4-5' });
    });

    it('sceglie modelli diversi per tier (fast / balanced / strong) in OpenAI, Gemini e Claude ed espone availableModels', async () => {
      // OpenAI
      expect(pickOpenAIModel(OPENAI_MODELS_LIST, '', { tier: 'fast' })).toBe('gpt-5.5-mini');
      expect(pickOpenAIModel(OPENAI_MODELS_LIST, '', { tier: 'strong' })).toBe('gpt-5.5');
      expect(listUsableOpenAIModels(OPENAI_MODELS_LIST)).toEqual({
        chat: ['gpt-5.5', 'gpt-5.5-mini', 'gpt-5.5-nano', 'o3-mini'],
        embedding: ['text-embedding-3-small'],
      });

      // Gemini
      expect(pickGenerateModel(GEMINI_MODELS_LIST, '', { tier: 'fast' })).toBe('gemini-flash-lite-latest');
      expect(pickGenerateModel(GEMINI_MODELS_LIST, '', { tier: 'balanced' })).toBe('gemini-flash-latest');
      expect(pickGenerateModel(GEMINI_MODELS_LIST, '', { tier: 'strong' })).toBe('gemini-2.5-pro');
      expect(listUsableGeminiModels(GEMINI_MODELS_LIST).embedding).toContain('gemini-embedding-001');

      // Claude
      expect(pickAnthropicModel(CLAUDE_MODELS_LIST, '', { tier: 'fast' })).toBe('claude-haiku-5-5');
      expect(pickAnthropicModel(CLAUDE_MODELS_LIST, '', { tier: 'balanced' })).toBe('claude-sonnet-4-5');
      expect(pickAnthropicModel(CLAUDE_MODELS_LIST, '', { tier: 'strong' })).toBe('claude-opus-4-5');
      expect(listUsableAnthropicModels(CLAUDE_MODELS_LIST).chat).toContain('claude-sonnet-4-5');

      // End-to-end su generateStructured con ordine ['anthropic', 'openai', 'gemini'] e fallback se Claude fallisce
      const { fetchFn } = makeMultiProviderFetch({ anthropicStatus: 529, openaiStatus: 200 });
      const res = await generateStructured({
        openaiKey: 'sk-oa',
        geminiKey: 'AIza-gem',
        anthropicKey: 'sk-ant',
        fetchFn,
        tier: 'strong',
        providerOrder: ['anthropic', 'openai', 'gemini'],
        parts: [{ text: 'Analisi strategica' }],
      });
      expect(res.provider).toBe('openai');
      expect(res.model).toBe('gpt-5.5'); // modello flagship scelto per tier strong!
      expect(res.fallbackReason).toMatch(/Claude/);

      // Verifica anche askPersonalRag locale con tierOverride = 'strong'
      const origFetch = globalThis.fetch;
      globalThis.fetch = makeMultiProviderFetch().fetchFn;
      try {
        store.updateSettings({
          openai_api_key: 'sk-oa',
          anthropic_api_key: 'sk-ant',
          ai_routing: {
            providerOrder: ['anthropic', 'openai', 'gemini'],
            tiers: {
              fast: { preferredProvider: 'auto', model: '' },
              balanced: { preferredProvider: 'auto', model: '' },
              strong: { preferredProvider: 'anthropic', model: 'claude-sonnet-4-5' },
            },
          },
        });
        const ragRes = await askPersonalRag({ question: 'Ciao', tierOverride: 'strong' });
        expect(ragRes.routerTier).toBe('strong');
        expect(ragRes.provider).toBe('anthropic');
        expect(ragRes.model).toBe('claude-sonnet-4-5');
        expect(ragRes.traceId).toMatch(/^trc_/);
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  // ---------------------------------------------------------------------------
  // 5. Verifica --check su scripts/sync-edge-shared.mjs
  // ---------------------------------------------------------------------------
  describe('5. Verifica anti-deriva scripts/sync-edge-shared.mjs --check', () => {
    it('esce con codice 0 quando le copie Edge combaciano con src/ ed esce != 0 quando un file diverge', () => {
      const repoRoot = resolve('.');
      const cliCheckOk = spawnSync(process.execPath, ['scripts/sync-edge-shared.mjs', '--check'], {
        cwd: repoRoot,
        encoding: 'utf8',
      });
      expect(cliCheckOk.status).toBe(0);

      // Crea una directory temporanea isolata e simula una modifica manuale a una copia Edge
      const tempRoot = mkdtempSync(join(tmpdir(), 'edge-sync-test-'));
      try {
        for (const [from, to] of COPIES) {
          const srcContent = readFileSync(join(repoRoot, from), 'utf8');
          const tempFrom = join(tempRoot, from);
          const tempTo = join(tempRoot, to);
          mkdirSync(dirname(tempFrom), { recursive: true });
          mkdirSync(dirname(tempTo), { recursive: true });
          writeFileSync(tempFrom, srcContent);
          writeFileSync(tempTo, HEADER(from) + srcContent);
        }
        expect(checkEdgeShared({ rootDir: tempRoot }).ok).toBe(true);

        // Corrompiamo una copia condivisa in supabase/functions/
        const targetCopy = join(tempRoot, COPIES[0][1]);
        writeFileSync(targetCopy, '// modifica manuale non sincronizzata\n');

        const driftResult = checkEdgeShared({ rootDir: tempRoot });
        expect(driftResult.ok).toBe(false);
        expect(driftResult.drifted[0]).toContain(COPIES[0][1]);
      } finally {
        rmSync(tempRoot, { recursive: true, force: true });
      }
    });
  });
});
