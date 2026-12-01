// tests/rag-cache-and-eval.test.js
// Suite completa FASE 3 (Cache L1/L2, Invalidazione, Fatti Semantici, Reranking Recency + Chunk Vicini, OCR PDF Vision)
// e FASE 4 (Eval Suite Qualità RAG & Export da Trace a Caso Eval).

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { store } from '../src/services/store.js';
import { cloud } from '../src/services/cloud.js';
import { SYNCED_TABLES } from '../src/services/cloud-schema.js';
import { setSupabaseForTests } from '../src/services/supabase.js';
import { saveAssistantProfile } from '../src/services/assistant-profile.js';
import {
  upsertFact,
  updateFact,
  recalculateAllEmbeddings,
  computeLocalEmbedding,
  formatFactForEmbedding,
  flushFactEmbeddingQueue,
} from '../src/services/brain.js';
import { importDocument } from '../src/services/brain-docs.js';
import {
  askPersonalRag,
  clearPersonalRagCache,
  saveRuleFromChat,
} from '../src/services/personal-rag.js';
import { askPersonalRagServer } from '../src/services/rag-server.js';
import {
  rerankChunks,
  expandNeighborChunks,
  selectRelevantFacts,
  filterFactsByPrivacy,
  chunkLabel,
} from '../src/services/rag-core.js';
import {
  normalizeQuestionForCache,
  computeProfileHash,
  buildCacheKey,
  evaluateCacheEligibility,
  clearLocalResponseCache,
  getLocalResponseCacheEntries,
} from '../src/services/ai-cache.js';
import { clearLocalTraces, getLocalTraces } from '../src/services/ai-trace.js';
import { inspectPdfFile, ocrScannedPdfFile, MAX_OCR_PAGES } from '../src/utils/pdf-ocr.js';
import { buildEvalCaseFromTrace } from '../src/modules/ai-traces-modal.js';
import { runRagEvaluation, loadDefaultEvalDataset } from './evals/run-rag-eval.mjs';
import { createFakeCloud } from './helpers/fake-supabase.js';
import { stubOpenAI } from './helpers/stub-openai.js';

describe('FASE 3 & FASE 4 — Cache L1/L2, Upgrade RAG Ibrido, OCR Vision PDF ed Eval Suite', () => {
  beforeEach(() => {
    store.clearAll();
    clearLocalTraces();
    clearLocalResponseCache();
    setSupabaseForTests(null);
    vi.unstubAllGlobals();
  });

  afterEach(() => {
    cloud.stop();
    setSupabaseForTests(null);
    clearLocalResponseCache();
    vi.unstubAllGlobals();
  });

  it('1. Cache L1 esatta e L2 semantica: hit salta la generazione LLM, incrementa hit_count e registra trace a costo 0 €', async () => {
    expect(SYNCED_TABLES).not.toContain('ai_response_cache');
    expect(normalizeQuestionForCache('  Qual è la mia TARIFFA base?! ')).toBe('qual è la mia tariffa base');

    // --- 1A. Cache L1 esatta in modalità locale (askPersonalRag) ---
    upsertFact({ subject: 'Antonio', fact_key: 'tariffa_base', fact_value: '85€/ora', category: 'status' });
    const { calls } = stubOpenAI(() => ({
      answer: 'La tua tariffa base è 85€/ora [F1].',
      used_sources: ['F1'],
      suggested_rule: null,
    }));
    await flushFactEmbeddingQueue();
    const embedsBeforeAsk = calls.embed.length;

    const first = await askPersonalRag({ question: 'Qual è la mia tariffa base?' });
    expect(first.cacheHit).toBe(false);
    expect(calls.generate).toHaveLength(1);
    expect(calls.embed.length).toBe(embedsBeforeAsk + 1);
    expect(getLocalResponseCacheEntries()).toHaveLength(1);

    // Ripetizione con punteggiatura e maiuscole diverse -> HIT L1 esatto (zero embed e zero generate!)
    const second = await askPersonalRag({ question: '  QUAL È LA MIA TARIFFA BASE?! ' });
    expect(second.cacheHit).toBe(true);
    expect(second.cacheKind).toBe('exact');
    expect(second.estimatedCostEur).toBe(0);
    expect(second.routerReason).toBe('cache_exact');
    expect(second.answer).toBe(first.answer);
    expect(calls.generate).toHaveLength(1); // invariato!
    expect(calls.embed.length).toBe(embedsBeforeAsk + 1); // L1 salta anche l'embedding!
    expect(getLocalResponseCacheEntries()[0].hit_count).toBe(1);

    const traces = getLocalTraces();
    const hitTrace = traces.find(t => t.trace_id === second.traceId);
    expect(hitTrace).toBeDefined();
    expect(hitTrace.cache_hit).toBe(true);
    expect(Number(hitTrace.estimated_cost_eur)).toBe(0);
    expect(hitTrace.router_reason).toBe('cache_exact');

    // --- 1B. Cache L2 semantica (>= 0.94) lato server su `ai_response_cache` ---
    const fake = createFakeCloud();
    const { data: authData } = await fake.browser().auth.signUp({ email: 'antonio@test.it', password: 'pw' });
    const userId = authData.user.id;
    const serverClient = fake.service();

    // Creiamo una funzione fetch deterministica in cui due formulazioni quasi identiche hanno coseno >= 0.96
    const baseVec = new Array(768).fill(0);
    baseVec[0] = 0.98;
    baseVec[1] = 0.198997;
    const closeVec = new Array(768).fill(0);
    closeVec[0] = 0.995;
    closeVec[1] = 0.099875;

    let serverLlmCalls = 0;
    const serverFetch = async (url, init = {}) => {
      if (String(url).includes('/models')) {
        return { ok: true, status: 200, json: async () => ({ data: [{ id: 'gpt-4o-mini' }, { id: 'gpt-4o' }] }) };
      }
      const body = init.body ? JSON.parse(init.body) : {};
      if (String(url).includes('/embeddings')) {
        const text = Array.isArray(body.input) ? body.input[0] : body.input;
        const v = String(text).includes('formulazione variante') ? closeVec : baseVec;
        return { ok: true, status: 200, json: async () => ({ data: [{ index: 0, embedding: v }], usage: { total_tokens: 12 } }) };
      }
      serverLlmCalls++;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          choices: [{ message: { content: JSON.stringify({ answer: 'Protocollo recupero: 48-72h.', used_sources: [], suggested_rule: null }) } }],
          usage: { prompt_tokens: 300, completion_tokens: 40, total_tokens: 340 },
        }),
      };
    };

    const s1 = await askPersonalRagServer({
      client: serverClient,
      userId,
      env: { OPENAI_API_KEY: 'sk-server' },
      fetchFn: serverFetch,
      question: 'Spiegami il protocollo di recupero allenamento completo',
    });
    expect(s1.cacheHit).toBe(false);
    expect(serverLlmCalls).toBe(1);
    expect(fake.tables.ai_response_cache).toHaveLength(1);

    // Domanda con testo diverso (chiave L1 diversa!) ma vettore semanticamente >= 0.94 -> HIT L2 semantico!
    const s2 = await askPersonalRagServer({
      client: serverClient,
      userId,
      env: { OPENAI_API_KEY: 'sk-server' },
      fetchFn: serverFetch,
      question: 'Spiegami il protocollo di recupero allenamento (formulazione variante)',
    });
    expect(s2.cacheHit).toBe(true);
    expect(s2.cacheKind).toBe('semantic');
    expect(s2.estimatedCostEur).toBe(0);
    expect(s2.routerReason).toBe('cache_semantic');
    expect(serverLlmCalls).toBe(1); // nessun nuovo giro LLM!
    expect(fake.tables.ai_response_cache[0].hit_count).toBe(1);

    const serverHitTrace = fake.tables.ai_traces.find(t => t.trace_id === s2.traceId);
    expect(serverHitTrace).toBeDefined();
    expect(serverHitTrace.cache_hit).toBe(true);
    expect(Number(serverHitTrace.estimated_cost_eur)).toBe(0);
  });

  it('2. Invalidazione automatica (kb_version / profile_hash) e bypass sicurezza su dati vivi, multi-turno e "Rigenera"', async () => {
    upsertFact({ subject: 'Antonio', fact_key: 'stack_preferito', fact_value: 'Supabase + Vanilla JS', category: 'preference' });
    let answerCounter = 0;
    const { calls } = stubOpenAI(() => {
      answerCounter++;
      return { answer: `Risposta v${answerCounter}`, used_sources: ['F1'], suggested_rule: null };
    });
    await flushFactEmbeddingQueue();

    const r1 = await askPersonalRag({ question: 'Qual è il mio stack tecnologico preferito?' });
    expect(r1.cacheHit).toBe(false);
    expect(r1.answer).toBe('Risposta v1');

    // Hit immediato prima di qualsiasi modifica
    const rHit = await askPersonalRag({ question: 'Qual è il mio stack tecnologico preferito?' });
    expect(rHit.cacheHit).toBe(true);
    expect(rHit.answer).toBe('Risposta v1');

    // A) "Rigenera" esplicito (`bypassCache: true`) salta la lettura e aggiorna la risposta
    const rRegen = await askPersonalRag({ question: 'Qual è il mio stack tecnologico preferito?', bypassCache: true });
    expect(rRegen.cacheHit).toBe(false);
    expect(rRegen.answer).toBe('Risposta v2');

    // B) Modifica di un fatto -> cambia `kb_version` -> invalidazione automatica!
    upsertFact({ subject: 'Antonio', fact_key: 'stack_preferito', fact_value: 'Supabase + TypeScript', category: 'preference' });
    await flushFactEmbeddingQueue();
    const rAfterFact = await askPersonalRag({ question: 'Qual è il mio stack tecnologico preferito?' });
    expect(rAfterFact.cacheHit).toBe(false);
    expect(rAfterFact.answer).toBe('Risposta v3');

    // C) Modifica del profilo (`global_instructions` / `live_data_permissions`) -> cambia `profile_hash` -> invalidazione!
    saveAssistantProfile({ global_instructions: 'Rispondi sempre per punti sintetici.' });
    const rAfterProfile = await askPersonalRag({ question: 'Qual è il mio stack tecnologico preferito?' });
    expect(rAfterProfile.cacheHit).toBe(false);
    expect(rAfterProfile.answer).toBe('Risposta v4');

    // D) Sicurezza dati vivi e multi-turno: non leggono né scrivono in cache
    expect(evaluateCacheEligibility({
      question: 'Cosa ho in agenda oggi?',
      permissions: { todos_calendar: true },
    })).toMatchObject({ readAllowed: false, writeAllowed: false });

    expect(evaluateCacheEligibility({
      question: 'E con il riso?',
      history: [{ role: 'user', content: 'Cosa cucino stasera?' }],
      permissions: {},
    })).toMatchObject({ readAllowed: false, writeAllowed: false, reason: 'multi_turn_context' });

    const beforeLiveCalls = calls.generate.length;
    await askPersonalRag({ question: 'Cosa ho in agenda oggi?' });
    await askPersonalRag({ question: 'Cosa ho in agenda oggi?' });
    expect(calls.generate.length).toBe(beforeLiveCalls + 2); // mai servita da cache!

    // E) Disattivazione da Impostazioni (`ai_cache_enabled: false`) e svuotamento manuale
    store.updateSettings({ ai_cache_enabled: false });
    const rDisabled = await askPersonalRag({ question: 'Qual è il mio stack tecnologico preferito?' });
    expect(rDisabled.cacheHit).toBe(false);

    await clearPersonalRagCache();
    expect(getLocalResponseCacheEntries()).toHaveLength(0);

    // Verifica anche `buildCacheKey` sensibile ai permessi privacy
    const kNoFin = buildCacheKey({ question: 'Test', domain: 'finance', profileHash: computeProfileHash({}), kbVersion: 'kb1', permissions: { finances: false } });
    const kWithFin = buildCacheKey({ question: 'Test', domain: 'finance', profileHash: computeProfileHash({}), kbVersion: 'kb1', permissions: { finances: true } });
    expect(kNoFin).not.toBe(kWithFin);
  });

  it('3. Ricerca ibrida semantica su `brain_facts`: sinonimi senza overlap lessicale, ricalcolo batch e rispetto privacy', async () => {
    const fCompenso = upsertFact({
      subject: 'Studio',
      fact_key: 'tariffa_oraria',
      fact_value: '90 euro/ora',
      category: 'status',
    });
    const fAuto = updateFact(
      upsertFact({
        subject: 'Auto Golf',
        fact_key: 'ultimo_tagliando',
        fact_value: 'ottobre 2026 a 68.000 km',
        category: 'status',
      }).id,
      { fact_value: '14 ottobre 2026 a 68.400 km' },
    );
    const fFinanceSegreto = upsertFact({
      subject: 'Banca',
      fact_key: 'saldo_conto_riserva',
      fact_value: '42.000 euro',
      category: 'finance',
    });
    const fRegola = saveRuleFromChat({
      subject: 'Io',
      fact_key: 'stile_risposta',
      fact_value: 'Mai usare elenchi prolissi',
      category: 'rule',
    });

    expect(fCompenso.embedding).toHaveLength(768);
    expect(fAuto.embedding).toHaveLength(768);
    expect(fRegola.embedding).toHaveLength(768);

    // Query con sinonimo puro ("compenso" / "parcella") senza la parola "tariffa" né "studio"
    const qCompenso = 'Qual è il mio compenso o parcella per i progetti?';
    const permittedNoFin = filterFactsByPrivacy(store.getActiveFacts(), { finances: false, clients: false, body: true, todos_calendar: true });
    expect(permittedNoFin.some(f => f.id === fFinanceSegreto.id)).toBe(false);

    const matched = selectRelevantFacts(permittedNoFin, qCompenso, {
      queryEmbedding: computeLocalEmbedding(qCompenso),
      embeddingSource: 'local',
    });
    expect(matched.some(f => f.fact_key === 'stile_risposta')).toBe(true); // rule sempre presente
    expect(matched.some(f => f.fact_key === 'tariffa_oraria')).toBe(true); // trovato via embedding semantico!

    // Verifica ricalcolo batch `recalculateAllEmbeddings` anche sui fatti attivi
    stubOpenAI(() => ({ answer: 'ok', used_sources: [] }));
    const recalc = await recalculateAllEmbeddings();
    expect(recalc.factsUpdated).toBe(4);
    expect(store.getById('brain_facts', fCompenso.id).embedding_source).toBe('openai');

    // Verifica RPC server `match_brain_facts_hybrid` in `fakeSupabase`
    const fake = createFakeCloud();
    const { data: authData } = await fake.browser().auth.signUp({ email: 'antonio@test.it', password: 'pw' });
    const userId = authData.user.id;
    const autoText = formatFactForEmbedding(fAuto);
    fake.tables.brain_facts.push({
      id: '00000000-0000-4000-8000-0000000000f1',
      user_id: userId,
      subject: 'Auto Golf',
      fact_key: 'ultimo_tagliando',
      fact_value: '14 ottobre 2026 a 68.400 km',
      category: 'status',
      is_active: true,
      embedding_source: 'openai',
      embedding: JSON.stringify(computeLocalEmbedding(autoText)),
      extra: {},
    });
    const rpcRes = await fake.service().rpc('match_brain_facts_hybrid', {
      query_embedding: JSON.stringify(computeLocalEmbedding('Quando ho portato la vettura in officina?')),
      query_text: 'Quando ho portato la vettura in officina?',
      match_threshold: 0.35,
      match_count: 10,
      filter_source: 'openai',
      filter_user: userId,
    });
    expect(rpcRes.error).toBeNull();
    expect(rpcRes.data.some(r => r.fact_key === 'ultimo_tagliando')).toBe(true);
  });

  it('4. Reranking con recency boost (2026 batte 2023 a parità di match) e unione automatica chunk adiacenti (chunk_index ± 1)', async () => {
    const rawChunks = [
      {
        id: 'chunk-old-2023',
        document_id: 'doc-old',
        chunk_index: 0,
        title: 'Listino Sviluppo',
        content: 'Tariffa sprint sviluppo web: 1.800 €',
        domain: 'work',
        score: 0.72,
        source_date: '2023-02-10T10:00:00.000Z',
      },
      {
        id: 'chunk-new-2026',
        document_id: 'doc-new',
        chunk_index: 0,
        title: 'Listino Sviluppo',
        content: 'Tariffa sprint sviluppo web: 2.900 €',
        domain: 'work',
        score: 0.72,
        source_date: '2026-11-20T10:00:00.000Z',
      },
    ];

    const reranked = rerankChunks(rawChunks, { domain: 'work', graphTerms: [], today: '2026-12-01' });
    expect(reranked[0].id).toBe('chunk-new-2026');
    expect(reranked[0].recency_boost).toBeGreaterThan(reranked[1].recency_boost);

    // Espansione chunk adiacenti (±1) entro il budget caratteri
    const neighborPool = [
      { id: 'c0', document_id: 'doc-contratto', chunk_index: 0, content: 'Premessa generale del contratto.' },
      { id: 'c1', document_id: 'doc-contratto', chunk_index: 1, title: 'Contratto', content: 'Articolo 4 — Termini di pagamento:' },
      { id: 'c2', document_id: 'doc-contratto', chunk_index: 2, content: 'Saldo a 30 giorni data fattura fine mese tramite bonifico.' },
    ];

    const expanded = await expandNeighborChunks(
      [{ ...neighborPool[1], rerank_score: 0.85 }],
      {
        fetchNeighbors: async (reqs) => {
          expect(reqs).toEqual([{ document_id: 'doc-contratto', indices: [0, 2] }]);
          return [neighborPool[0], neighborPool[2]];
        },
      },
    );
    expect(expanded[0].neighbor_expanded).toBe(true);
    expect(expanded[0].expanded_neighbors).toEqual([0, 2]);
    expect(expanded[0].chunk_range).toEqual([0, 2]);
    expect(expanded[0].content).toContain('Premessa generale');
    expect(expanded[0].content).toContain('Articolo 4');
    expect(expanded[0].content).toContain('Saldo a 30 giorni');
    expect(chunkLabel(expanded[0])).toContain('pezzi #1–3');
  });

  it('5. Fallback OCR / Vision per PDF scansionati: rileva scansioni (< 20 char), limita le pagine, estrae testo con Vision e indicizza', async () => {
    const makeFakePdfDoc = (pageTexts = []) => ({
      numPages: pageTexts.length,
      async getPage(n) {
        const txt = pageTexts[n - 1] || '';
        return {
          async getTextContent() {
            return { items: txt ? [{ str: txt, hasEOL: true }] : [] };
          },
          getViewport({ scale }) {
            return { width: 800 * scale, height: 1000 * scale };
          },
          render() {
            return { promise: Promise.resolve() };
          },
        };
      },
    });

    const fakeCanvasFactory = (w, h) => ({
      width: w,
      height: h,
      getContext: () => ({}),
      toDataURL: () => 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    });

    // 5A. PDF digitale normale (>= 20 caratteri selezionabili) -> `isScanned: false`
    const normalInfo = await inspectPdfFile(
      { name: 'preventivo.pdf' },
      { loadPdfDocument: async () => makeFakePdfDoc(['Preventivo sviluppo piattaforma web completo per cliente Alfa.']) },
    );
    expect(normalInfo.isScanned).toBe(false);
    expect(normalInfo.text).toContain('Preventivo sviluppo');

    // 5B. PDF scansionato di 16 pagine vuote -> `isScanned: true`, `ocrPages` limitato a `MAX_OCR_PAGES` (12)
    const scanned16 = await inspectPdfFile(
      { name: 'scansione.pdf' },
      { loadPdfDocument: async () => makeFakePdfDoc(new Array(16).fill('')) },
    );
    expect(scanned16.isScanned).toBe(true);
    expect(scanned16.ocrPages).toBe(MAX_OCR_PAGES);
    expect(scanned16.truncated).toBe(true);

    // 5C. Senza IA configurata lancia errore esplicito in italiano
    await expect(
      ocrScannedPdfFile(
        { name: 'scansione.pdf' },
        {
          loadPdfDocument: async () => makeFakePdfDoc(['', '']),
          createCanvas: fakeCanvasFactory,
          checkConfiguredFn: () => false,
        },
      ),
    ).rejects.toThrow(/Vision/i);

    // 5D. Flusso end-to-end: PDF scansionato di 2 pagine -> OCR Vision -> `importDocument` salva documento e chunk ricercabili
    stubOpenAI(() => ({ summary: 'Contratto scansionato', facts: [] }));
    const visionCalls = [];
    const stages = [];

    const imported = await importDocument(
      {
        provider: 'pdf',
        external_id: '',
        title: 'Contratto Firmato Scansione',
        date: '2026-11-10T10:00:00.000Z',
        text: '',
        needsOcr: true,
        ocrPages: 2,
        pdfFile: { name: 'Contratto Firmato Scansione.pdf' },
      },
      {
        domain: 'work',
        onStage: (s) => stages.push(s),
        ocrOptions: {
          loadPdfDocument: async () => makeFakePdfDoc(['', '']),
          createCanvas: fakeCanvasFactory,
          generateFn: async (payload) => {
            visionCalls.push(payload);
            const pageIdx = visionCalls.length;
            return {
              data: {
                text: pageIdx === 1
                  ? 'Contratto di manutenzione evolutiva con canone mensile fissato a 650 euro.'
                  : 'Durata annuale con rinnovo tacito salvo disdetta a 60 giorni.',
              },
              provider: 'openai',
              model: 'gpt-4o-mini',
              usage: { inputTokens: 900, outputTokens: 45, totalTokens: 945 },
            };
          },
        },
      },
    );

    expect(visionCalls).toHaveLength(2);
    expect(visionCalls[0].parts[1]).toMatchObject({ inline_data: { mime_type: 'image/png' } });
    expect(stages.some(s => s.includes('OCR IA Vision pagina 1 di 2'))).toBe(true);
    expect(imported.chunks).toBeGreaterThanOrEqual(1);
    expect(imported.document.title).toBe('Contratto Firmato Scansione');

    const storedChunks = store.getAll('brain_memories').filter(m => m.document_id === imported.document.id);
    expect(storedChunks[0].content).toContain('650 euro');
    expect(storedChunks[0].content).toContain('rinnovo tacito');
    expect(getLocalTraces().some(t => t.source === 'ocr_pdf' && t.status === 'ok')).toBe(true);
  });

  it('6. Eval Suite Qualità RAG (20 casi golden al 100%, zero privacy leak) ed export da Trace reale a Caso Eval JSON', async () => {
    const dataset = loadDefaultEvalDataset();
    expect(dataset.cases.length).toBeGreaterThanOrEqual(20);

    const summary = await runRagEvaluation({ dataset, mode: 'offline', silent: true });
    expect(summary.ok).toBe(true);
    expect(summary.privacyViolations).toBe(0);
    expect(summary.passedCases).toBe(summary.totalCases);
    expect(summary.passRate).toBe(1);

    // Modalità --live senza chiavi fallisce esplicitamente in italiano
    await expect(runRagEvaluation({ dataset, mode: 'live', env: {}, silent: true })).rejects.toThrow(/nessuna chiave IA/i);

    // Export da Trace reale (es. risposta con feedback 👎) a caso JSON per `rag-eval.dataset.json`
    const exported = buildEvalCaseFromTrace({
      trace_id: 'tr_20261201_neg01',
      domain: 'work',
      user_input: 'Qual è la penale sul contratto Omega?',
      user_feedback: -1,
      retrieved_context: {
        chunks: [{ id: 'm-omega-0', document_id: 'doc-contratto-omega' }],
        facts: [{ id: 'f-1', subject: 'Antonio', fact_key: 'tariffa_base', fact_value: '85€/ora' }],
        graphEdges: [{ source: 'Omega', relation: 'USA_TECNOLOGIA', target: 'Supabase' }],
      },
    });
    expect(exported).toMatchObject({
      id: 'trace_tr_20261201_neg01',
      domain: 'work',
      question: 'Qual è la penale sul contratto Omega?',
      expectedSourceIds: ['doc-contratto-omega'],
      expectedFactKeys: ['tariffa_base'],
      expectedGraphRelations: ['Omega->USA_TECNOLOGIA->Supabase'],
    });
    expect(exported.notes).toContain('feedback negativo');
  });
});
