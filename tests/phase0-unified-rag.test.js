// tests/phase0-unified-rag.test.js
// FASE 0: Unificazione domini, Knowledge Graph in Personal RAG, unificazione pipeline AI/Second Brain con chunk cloud
// e privacy, indicizzazione semantica idempotente delle entità del gestionale, telemetria token usage e auth Edge.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { store } from '../src/services/store.js';
import { cloud } from '../src/services/cloud.js';
import {
  CANONICAL_DOMAINS,
  RAG_DOMAINS,
   detectDomain,
  normalizeProfile,
  askRag,
  filterMemoriesByPrivacy,
} from '../src/services/rag-core.js';
import { askPersonalRag } from '../src/services/personal-rag.js';
import { askPersonalRagServer } from '../src/services/rag-server.js';
import { saveAssistantProfile } from '../src/services/assistant-profile.js';
import {
  BRAIN_DOMAINS,
  upsertFact,
  upsertGraphRelationship,
  querySecondBrain,
  computeLocalEmbedding,
  reindexAllGestionaleEntities,
  flushEntityIndexQueue,
} from '../src/services/brain.js';
import {
  setEntityIndexDebounceMs,
  clearPendingEntityIndexQueue,
} from '../src/services/brain-entity-indexer.js';
import { importDocument } from '../src/services/brain-docs.js';
import { processAiPrompt } from '../src/services/ai.js';
import {
  generate as geminiGenerate,
  clearModelCache,
} from '../src/services/gemini-core.js';
import {
  openaiGenerate,
  anthropicGenerate,
  generateStructured,
  verifyEdgeBearerAuth,
  clearOpenAICache,
  clearAnthropicCache,
} from '../src/services/ai-providers.js';
import { handleUpdate } from '../supabase/functions/telegram-webhook/handler.js';
import { createFakeCloud } from './helpers/fake-supabase.js';
import { stubOpenAI } from './helpers/stub-openai.js';

async function signedInClient(fake) {
  const { data } = await fake.browser().auth.signUp({
    email: 'antonio@example.com',
    password: 'password-sicura-123',
  });
  return { client: fake.browser(), userId: data.user.id };
}

describe('26. FASE 0 — Unificazione Domini, Knowledge Graph RAG, Cloud Chunks, Entity Indexing & Token Usage', () => {
  beforeEach(() => {
    clearPendingEntityIndexQueue();
    setEntityIndexDebounceMs(20);
    store.clearAll();
    clearModelCache();
    clearOpenAICache();
    clearAnthropicCache();
    vi.unstubAllGlobals();
  });

  afterEach(() => {
    clearPendingEntityIndexQueue();
    setEntityIndexDebounceMs(300);
    cloud.stop();
    vi.unstubAllGlobals();
  });

  it('1. Domini canonici unificati: RAG_DOMAINS e BRAIN_DOMAINS coincidono, detectDomain e normalizeProfile coprono tutti i domini', () => {
    expect(RAG_DOMAINS).toBe(CANONICAL_DOMAINS);
    expect(BRAIN_DOMAINS).toBe(CANONICAL_DOMAINS);
    expect(Object.keys(CANONICAL_DOMAINS)).toEqual(
      expect.arrayContaining(['work', 'client', 'tech', 'body', 'cucina', 'finance', 'personal', 'idea', 'auto', 'hobby']),
    );
    for (const meta of Object.values(CANONICAL_DOMAINS)) {
      expect(meta.label).toBeTruthy();
      expect(meta.icon).toBeTruthy();
      expect(meta.badge).toMatch(/^badge-/);
    }

    expect(detectDomain('Quanto ho pagato di F24 e qual è il ROI della compravendita Vinted?')).toBe('finance');
    expect(detectDomain('Devo fare il tagliando auto e controllare pneumatici e bollo')).toBe('auto');
    expect(detectDomain('Ho una nuova idea di side-project MVP da validare')).toBe('idea');
    expect(detectDomain('Qual è la partita IVA e la PEC del referente aziendale?')).toBe('client');
    expect(detectDomain('Come negozio la tariffa e il preventivo con il cliente?')).toBe('work');

    const prof = normalizeProfile({ domain_rules: { finance: 'Accantona il 30% per le tasse.', custom_dom: 'Regola extra' } });
    expect(prof.domain_rules.finance).toBe('Accantona il 30% per le tasse.');
    expect(prof.domain_rules.work).toBeTruthy();
    expect(prof.domain_rules.cucina).toBeTruthy();
    expect(prof.domain_rules.custom_dom).toBe('Regola extra');
  });

  it('2. Knowledge Graph 1-2 hop in askRag (locale e server): relazioni [G1]/[G2] nel prompt, citazioni verificabili ed espansione fatti', async () => {
    // Catena 2 hop: [TechCorp] ──USA_TECNOLOGIA──> [Supabase] ──DIPENDE_DA──> [Row Level Security]
    upsertGraphRelationship({
      source: 'TechCorp',
      source_type: 'client',
      target: 'Supabase',
      target_type: 'technology',
      relation_type: 'USA_TECNOLOGIA',
      evidence: 'Architettura backend 2026',
    });
    upsertGraphRelationship({
      source: 'Supabase',
      source_type: 'technology',
      target: 'Row Level Security',
      target_type: 'concept',
      relation_type: 'DIPENDE_DA',
      evidence: 'Isolamento multi-utente su Postgres',
    });
    // Fatto collegato al nodo di 1° hop ("Supabase"), non nominato direttamente nella domanda
    upsertFact({
      subject: 'Supabase',
      fact_key: 'regione_cloud',
      fact_value: 'eu-central-1 (Francoforte)',
      category: 'status',
    });

    const { calls } = stubOpenAI(() => ({
      answer: 'TechCorp usa Supabase (regione Francoforte), che dipende da Row Level Security.',
      used_sources: ['G1', 'G2', 'F1'],
      suggested_rule: null,
    }));

    // A) Percorso locale (askPersonalRag -> askRag)
    const localRes = await askPersonalRag({ question: 'Quali dipendenze tecniche ha TechCorp?' });
    const sysLocal = calls.generate[0].system;
    expect(sysLocal).toContain('### Relazioni dal Knowledge Graph (1-2 hop)');
    expect(sysLocal).toContain('[G1] (Hop 1) [TechCorp] —(USA_TECNOLOGIA)→ [Supabase]');
    expect(sysLocal).toContain('[G2] (Hop 2) [Supabase] —(DIPENDE_DA)→ [Row Level Security]');
    expect(sysLocal).toContain('eu-central-1 (Francoforte)'); // fatto trovato tramite espansione grafo!
    expect(localRes.context.graph).toBe(2);
    expect(localRes.sources.map(s => s.id)).toEqual(['G1', 'G2', 'F1']);
    expect(localRes.sources[0]).toMatchObject({
      type: 'graph',
      hop: 1,
      source_label: 'TechCorp',
      target_label: 'Supabase',
    });
    expect(localRes.sources[1]).toMatchObject({
      type: 'graph',
      hop: 2,
      source_label: 'Supabase',
      target_label: 'Row Level Security',
    });

    // B) Percorso server/cloud (askPersonalRagServer su fake-supabase)
    const fake = createFakeCloud();
    const { client, userId } = await signedInClient(fake);
    await cloud.start(client, userId);
    await cloud.flush();

    const serverRes = await askPersonalRagServer({
      client: fake.service(),
      userId,
      env: { OPENAI_API_KEY: 'sk-test' },
      fetchFn: fetch,
      question: 'Quali dipendenze tecniche ha TechCorp?',
    });
    expect(serverRes.context.graph).toBe(2);
    expect(serverRes.sources.filter(s => s.type === 'graph')).toHaveLength(2);
  });

  it('3. Pipeline AI unificata: processAiPrompt e querySecondBrain vedono i chunk cloud (PDF/chat) e rispettano profilo e privacy (anche in Avvocato del Diavolo e Telegram)', async () => {
    const fake = createFakeCloud();
    const { client, userId } = await signedInClient(fake);
    await cloud.start(client, userId);

    // 1. Importiamo un PDF in cloud: i suoi chunk vivono SOLO in Supabase (`fake.tables.brain_memories`), non nello store locale
    const stub = stubOpenAI(() => ({ summary: 'Contratto SLA', facts: [] }));
    const pdfText = 'Contratto quadro BetaStudio: penale ritardo consegna fissata a 250 euro a settimana. Massimo 2 round di revisione inclusi nel prezzo.';
    const imported = await importDocument(
      { provider: 'pdf', external_id: '', title: 'Contratto BetaStudio.pdf', date: '2026-02-10T10:00:00.000Z', text: pdfText },
      { domain: 'work' },
    );
    await cloud.flush();
    expect(imported.chunks).toBeGreaterThan(0);
    expect(store.getAll('brain_memories').filter(m => m.document_id)).toHaveLength(0); // nello store locale non ci sono i chunk del PDF

    // 2. Dati sensibili nello store: movimento finanziario, compravendita e cliente
    store.create('clients', { type: 'company', company_name: 'Cliente Riservato Srl', stack: 'Laravel' });
    store.create('finance_transactions', { type: 'expense', amount: 4200, description: 'Bonifico riservato F24', date: '2026-11-15', category: 'Tasse & Imposte' });
    store.create('trading_items', { title: 'MacBook Flip Segreto', purchase_price: 500, sale_price: 520, platform_fees: 10, hours_spent: 6, status: 'sold', sale_date: '2026-11-15' });
    clearPendingEntityIndexQueue();

    // Profilo assistente con istruzioni custom e finanze/clienti SPENTI
    saveAssistantProfile({
      global_instructions: 'Rispondi sempre come socio senior pragmatico.',
      domain_rules: { work: 'Pretendi sempre pagamento 40% all\'ordine.' },
      live_data_permissions: { body: true, todos_calendar: true, clients: false, finances: false },
    });

    // Scolleghiamo il singleton `getSupabase()` (che nei test è null) ma lasciamo attivo `cloud` su `fake`:
    // `querySecondBrain` interroga `searchChunks` su `fake` e `aiGenerate` usa `stubOpenAI`
    const callsBefore = stub.calls.generate.length;
    stubOpenAI(() => ({
      summary: 'Analisi preventivo BetaStudio',
      critique: {
        verdict: 'Attenzione alla penale di 250€/settimana',
        risks: ['Penale contrattuale BetaStudio'],
        recommendations: ['Chiedi 40% acconto'],
        buffer_percent: { min: 25, max: 35 },
        hourly_profit: null,
      },
    }));

    const aiRes = await processAiPrompt({
      prompt: 'Devo preparare il nuovo preventivo per BetaStudio e valutare le rivendite Vinted: che rischi ci sono?',
      devilsAdvocate: true,
      activeModule: 'quotes',
    });

    expect(aiRes.brainContext.relevantMemories.some(m => m.content.includes('penale ritardo consegna fissata a 250 euro'))).toBe(true);

    // Verifica prompt inviato al modello in processAiPrompt:
    const sentSystem = vi.mocked(fetch).mock.calls
      .filter(([u]) => String(u).endsWith('/chat/completions'))
      .map(([, init]) => JSON.parse(init.body).messages.find(m => m.role === 'system')?.content || '')[0];

    expect(sentSystem).toContain('penale ritardo consegna fissata a 250 euro'); // chunk PDF cloud visibile!
    expect(sentSystem).toContain('Rispondi sempre come socio senior pragmatico.'); // global_instructions
    expect(sentSystem).toContain('Pretendi sempre pagamento 40% all\'ordine.'); // domain_rules.work
    expect(sentSystem).not.toContain('Bonifico riservato F24'); // finanze spente
    expect(sentSystem).not.toContain('MacBook Flip Segreto'); // compravendita bloccata anche in Avvocato del Diavolo!
    expect(sentSystem).not.toContain('Cliente Riservato Srl'); // clienti spenti
    expect(callsBefore).toBeGreaterThanOrEqual(0);

    // 3. Accendendo `finances: true` e `clients: true`, i dati diventano visibili
    saveAssistantProfile({
      global_instructions: 'Rispondi sempre come socio senior pragmatico.',
      domain_rules: { work: 'Pretendi sempre pagamento 40% all\'ordine.' },
      live_data_permissions: { body: true, todos_calendar: true, clients: true, finances: true },
    });
    const unlockedStub = stubOpenAI(() => ({ summary: 'Ok', critique: { verdict: 'Ok', risks: [], recommendations: [] } }));
    await processAiPrompt({
      prompt: 'Valuta compravendita Vinted e preventivo cliente',
      devilsAdvocate: true,
      activeModule: 'finances',
    });
    const unlockedSystem = unlockedStub.calls.generate[0].system;
    expect(unlockedSystem).toContain('Bonifico riservato F24');
    expect(unlockedSystem).toContain('MacBook Flip Segreto');
    expect(unlockedSystem).toContain('Cliente Riservato Srl');

    // 4. Verifica che anche l'estrazione Telegram rispetti `brain_assistant_profiles`
    await cloud.flush();
    await fake.service().from('telegram_bot_subscribers').insert({ chat_id: 777, user_id: fake.currentUid, is_authorized: true });
    const tgStub = stubOpenAI(() => ({ summary: '1 → To-do', todos: [{ title: 'Inviare contratto', priority: 'alta' }] }));
    const tgFetch = async (url, init) => {
      if (String(url).includes('api.telegram.org')) return { ok: true, json: async () => ({ ok: true, result: {} }) };
      return tgStub.fn(url, init);
    };
    await handleUpdate(
      { update_id: 9001, message: { message_id: 1, date: 1763200000, chat: { id: 777 }, from: { id: 777 }, text: 'Preparare preventivo e contratto cliente domani' } },
      { env: { TELEGRAM_BOT_TOKEN: 'T', TELEGRAM_ALLOWED_USER_ID: '777', OPENAI_API_KEY: 'sk-test' }, supabase: fake.service(), fetch: tgFetch },
    );
    expect(tgStub.calls.generate[0].system).toContain('Rispondi sempre come socio senior pragmatico.');
    expect(tgStub.calls.generate[0].system).toContain('Cliente Riservato Srl');
  });

  it('4. Indicizzazione entità del gestionale: upsert idempotente (clients, quotes, appointments, body_day), no rumore finanziario e rimozione su delete/is_deleted', async () => {
    const { calls } = stubOpenAI();

    // Creazione entità gestionale
    const client = store.create('clients', {
      type: 'company',
      company_name: 'Gamma Digital Srl',
      stack: 'Next.js, PostgreSQL',
      notes: 'Referente tecnico Luca, deploy ogni giovedì',
      maintenance_contracts: [{ title: 'Canone Cloud', amount: 450, frequency: 'monthly', status: 'active' }],
    });

    const fullQuote = store.saveFullQuote({
      quote: {
        quote_number: 'PREV-2026-099',
        title: 'Rifacimento Portale B2B',
        client_id: client.id,
        status: 'accettato',
        work_status: 'In lavorazione',
        issue_date: '2026-11-10',
        agreed_total: 6800,
        internal_notes: 'Milestone 1 completata',
      },
      items: [
        { description: 'Architettura API e autenticazione SSO', quantity: 1, unit: 'corpo', unit_price: 3800, discount_percent: 0, is_freebie: false },
        { description: 'Dashboard ordini real-time', quantity: 1, unit: 'corpo', unit_price: 3000, discount_percent: 0, is_freebie: false },
      ],
      extraServices: [],
    });

    const appt = store.create('appointments', {
      title: 'Demo Sprint Portale B2B',
      client_id: client.id,
      start_time: '2026-11-20T15:00:00',
      location: 'Google Meet',
      description: 'Validazione SSO con il team Gamma Digital',
      activity_type: 'demo',
    });

    // Più scritture Body nello stesso giorno vengono coalesizzate in un unico `body_day_2026-11-15`
    store.upsertBodyDailyLog({ date: '2026-11-15', body_weight_kg: 74.9, sleep_hours: 7.8, calories_kcal: 2450, protein_g: 165 });
    store.upsertBodyWorkoutEntry({ date: '2026-11-15', column_id: 'col-pull-up', raw_notation: '25(8,8,8)' });
    store.upsertBodyWorkoutEntry({ date: '2026-11-15', column_id: 'col-dips', raw_notation: '30(10,10,9)' });

    // Movimento finanziario: NON deve mai finire in `brain_memories`
    store.create('finance_transactions', { type: 'expense', amount: 1200, description: 'Fattura commercialista riservata', date: '2026-11-15' });

    await flushEntityIndexQueue();

    const memories = store.getAll('brain_memories');
    expect(memories.some(m => m.content.includes('commercialista riservata'))).toBe(false);

    const clientMem = memories.find(m => m.source_type === 'client' && m.source_id === client.id);
    const quoteMem = memories.find(m => m.source_type === 'quote' && m.source_id === fullQuote.quote.id);
    const apptMem = memories.find(m => m.source_type === 'appointment' && m.source_id === appt.id);
    const bodyMems = memories.filter(m => m.source_type === 'body_log' && m.source_id === 'body_day_2026-11-15');

    expect(clientMem).toBeDefined();
    expect(clientMem.content).toContain('Gamma Digital Srl');
    expect(clientMem.content).toContain('450');
    expect(clientMem.embedding).toHaveLength(768);
    expect(clientMem.embedding_source).toBe('openai');

    expect(quoteMem).toBeDefined();
    expect(quoteMem.content).toContain('Rifacimento Portale B2B');
    expect(quoteMem.content).toContain('Architettura API e autenticazione SSO');
    expect(quoteMem.source_date).toBe('2026-11-10T12:00:00.000Z');

    expect(apptMem).toBeDefined();
    expect(apptMem.content).toContain('Demo Sprint Portale B2B');
    expect(apptMem.content).toContain('Google Meet');

    expect(bodyMems).toHaveLength(1); // un solo record compattato per l'intera giornata!
    expect(bodyMems[0].content).toContain('74.9 kg');
    expect(bodyMems[0].content).toContain('Pull Up: 25(8,8,8)');
    expect(bodyMems[0].content).toContain('Dips: 30(10,10,9)');

    // Privacy retrieval: con `clients: false` le memorie `client` e `quote` vengono filtrate
    const defaultFiltered = filterMemoriesByPrivacy(memories, { body: true, todos_calendar: true, clients: false, finances: false });
    expect(defaultFiltered.some(m => m.source_type === 'client' || m.source_type === 'quote')).toBe(false);
    expect(defaultFiltered.some(m => m.source_type === 'appointment')).toBe(true);
    expect(defaultFiltered.some(m => m.source_type === 'body_log')).toBe(true);

    // Idempotenza: rieseguire `reindexAllGestionaleEntities()` senza modifiche non crea duplicati né ricalcola vettori
    const embedsBeforeReindex = calls.embed.length;
    const statsSame = await reindexAllGestionaleEntities();
    expect(statsSame).toMatchObject({ total: 4, created: 0, updated: 0, unchanged: 4 });
    expect(calls.embed.length).toBe(embedsBeforeReindex);
    expect(store.getAll('brain_memories')).toHaveLength(4);

    // Aggiornamento di un preventivo -> aggiorna la stessa riga (stesso id, zero duplicati)
    store.update('quotes', fullQuote.quote.id, { work_status: 'Consegnato', agreed_total: 7200 });
    await flushEntityIndexQueue();
    const quoteMemsAfterUpdate = store.getAll('brain_memories').filter(m => m.source_type === 'quote');
    expect(quoteMemsAfterUpdate).toHaveLength(1);
    expect(quoteMemsAfterUpdate[0].id).toBe(quoteMem.id);
    expect(quoteMemsAfterUpdate[0].content).toContain('Consegnato');

    // Soft-delete (cestino) di appuntamento e cliente -> rimozione immediata da `brain_memories`
    store.moveToTrash('appointments', appt.id);
    store.moveToTrash('clients', client.id);
    expect(store.getAll('brain_memories').find(m => m.source_id === appt.id)).toBeUndefined();
    expect(store.getAll('brain_memories').find(m => m.source_id === client.id)).toBeUndefined();

    // Eliminazione definitiva preventivo + svuotamento giornata Body -> rimozione completa da `brain_memories`
    store.permanentDelete('quotes', fullQuote.quote.id);
    store.upsertBodyWorkoutEntry({ date: '2026-11-15', column_id: 'col-pull-up', raw_notation: '' });
    store.upsertBodyWorkoutEntry({ date: '2026-11-15', column_id: 'col-dips', raw_notation: '' });
    store.deleteBodyDailyLog('2026-11-15');
    await flushEntityIndexQueue();

    expect(store.getAll('brain_memories')).toHaveLength(0);
  });

  it('5. Telemetria token `usage` normalizzata (OpenAI, Gemini, Anthropic, generateStructured) e verifica auth Edge su gemini-assistant', async () => {
    // A) OpenAI con usage e senza usage
    const oaFetch = vi.fn(async (url) => {
      const u = String(url);
      if (u.endsWith('/models')) return { ok: true, json: async () => ({ data: [{ id: 'gpt-5-mini' }] }) };
      return {
        ok: true,
        json: async () => ({
          choices: [{ message: { content: '{"ok":true}' } }],
          usage: { prompt_tokens: 120, completion_tokens: 45, total_tokens: 165 },
        }),
      };
    });
    const oaRes = await openaiGenerate({ apiKey: 'sk-oa', fetchFn: oaFetch, parts: [{ text: 'test' }] });
    expect(oaRes.usage).toEqual({ inputTokens: 120, outputTokens: 45, totalTokens: 165 });

    // B) Gemini con usageMetadata (inclusi thoughtsTokenCount) e senza usageMetadata
    let includeGeminiUsage = true;
    const gemFetch = vi.fn(async (url) => {
      const u = String(url);
      if (u.includes('/models?')) {
        return {
          ok: true,
          json: async () => ({ models: [{ name: 'models/gemini-flash-latest', supportedGenerationMethods: ['generateContent'] }, { name: 'models/gemini-flash-lite-latest', supportedGenerationMethods: ['generateContent'] }] }),
        };
      }
      return {
        ok: true,
        json: async () => ({
          candidates: [{ content: { parts: [{ text: '{"ok":true}' }] } }],
          ...(includeGeminiUsage
            ? { usageMetadata: { promptTokenCount: 80, candidatesTokenCount: 30, thoughtsTokenCount: 10, totalTokenCount: 120 } }
            : {}),
        }),
      };
    });
    const gemRes = await geminiGenerate({ apiKey: 'AIzaTest', fetchFn: gemFetch, parts: [{ text: 'test' }] });
    expect(gemRes.usage).toEqual({ inputTokens: 80, outputTokens: 40, totalTokens: 120 });

    includeGeminiUsage = false;
    const gemNoUsage = await geminiGenerate({ apiKey: 'AIzaTest', fetchFn: gemFetch, parts: [{ text: 'test' }] });
    expect(gemNoUsage.usage).toBeNull();

    // C) Anthropic con usage + propagazione in generateStructured
    const antFetch = vi.fn(async (url) => {
      const u = String(url);
      if (u.includes('/models')) {
        return { ok: true, json: async () => ({ data: [{ id: 'claude-haiku-4-5', created_at: '2026-01-01T00:00:00Z' }] }) };
      }
      return {
        ok: true,
        json: async () => ({
          content: [{ type: 'text', text: '"ok":true}' }],
          stop_reason: 'end_turn',
          usage: { input_tokens: 210, output_tokens: 55 },
        }),
      };
    });
    const antRes = await anthropicGenerate({ apiKey: 'sk-ant', fetchFn: antFetch, parts: [{ text: 'test' }] });
    expect(antRes.usage).toEqual({ inputTokens: 210, outputTokens: 55, totalTokens: 265 });

    const structRes = await generateStructured({ anthropicKey: 'sk-ant', fetchFn: antFetch, parts: [{ text: 'test' }] });
    expect(structRes.provider).toBe('anthropic');
    expect(structRes.usage).toEqual({ inputTokens: 210, outputTokens: 55, totalTokens: 265 });

    // D) Verifica esplicita Authorization / utente su Edge Function (`verifyEdgeBearerAuth`)
    const mockCreateClient = (_url, _key) => ({
      auth: {
        getUser: async (token) => (token === 'jwt-valido-utente'
          ? { data: { user: { id: 'user-123', email: 'antonio@example.com' } }, error: null }
          : { data: { user: null }, error: { message: 'invalid JWT' } }),
      },
    });

    const missingHeader = await verifyEdgeBearerAuth({
      authorization: '',
      supabaseUrl: 'https://example.supabase.co',
      supabaseAnonKey: 'anon-key',
      createClientFn: mockCreateClient,
    });
    expect(missingHeader).toMatchObject({ ok: false, error: { code: 'unauthorized' } });

    const invalidJwt = await verifyEdgeBearerAuth({
      authorization: 'Bearer token-scaduto',
      supabaseUrl: 'https://example.supabase.co',
      supabaseAnonKey: 'anon-key',
      createClientFn: mockCreateClient,
    });
    expect(invalidJwt).toMatchObject({ ok: false, error: { code: 'unauthorized' } });

    const validJwt = await verifyEdgeBearerAuth({
      authorization: 'Bearer jwt-valido-utente',
      supabaseUrl: 'https://example.supabase.co',
      supabaseAnonKey: 'anon-key',
      createClientFn: mockCreateClient,
    });
    expect(validJwt).toMatchObject({ ok: true, user: { id: 'user-123' }, token: 'jwt-valido-utente' });
  });
});
