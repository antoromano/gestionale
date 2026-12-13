// tests/unified-entry-and-discovery.test.js
// Test suite BLOCCO C:
//  1. Router d'Intento a 3 Livelli (Livello 1 0-token, Livello 2 Multi-Intento AI, Livello 3 Auto-Dominio)
//  2. Flusso di conferma ibrido (salvataggio + Annulla, stime in sospeso, regole MAI salvate in silenzio)
//  3. Ciclo completo "20 Ricette": singola ricetta in Archivio → ricercabile subito → cluster >= 10 →
//     proposta in Waiting (1 chiamata AI) → approvazione crea Raccolta + migra record → future ricette nella Raccolta
//  4. Rifiuto proposta emergente in Waiting → tema ignorato (non riproposto)
//  5. Ristrutturazione Second Brain Opzione 1 (5 tab umani, zero menu "Argomento", zero gergo interno in 1° livello)
//  6. Telegram: domanda pura senza /ask instradata automaticamente al RAG

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { store } from '../src/services/store.js';
import { cloud } from '../src/services/cloud.js';
import { detectDomain } from '../src/services/rag-core.js';
import {
  classifyAttachmentKind,
  classifyTier1Text,
  normalizeTier2Plan,
} from '../src/services/unified-entry-core.js';
import {
  processUnifiedEntry,
  undoUnifiedEntry,
  commitProposedRule,
  sendProposedRuleToWaiting,
  confirmPendingConfirmation,
  sendPendingConfirmationToWaiting,
} from '../src/services/unified-entry.js';
import { getAssistantProfile } from '../src/services/assistant-profile.js';
import {
  discoverEmergentCollections,
  getDismissedEmergentThemes,
  clearDismissedEmergentThemes,
} from '../src/services/collection-discovery.js';
import {
  createFolder,
  createCollection,
  createCollectionItem,
  listCollections,
  listCollectionItems,
} from '../src/services/collections.js';
import {
  listWaitingItems,
  approveWaitingItem,
  rejectWaitingItem,
} from '../src/services/waiting.js';
import { askPersonalRag } from '../src/services/personal-rag.js';
import { handleUpdate } from '../supabase/functions/telegram-webhook/handler.js';
import { createFakeCloud } from './helpers/fake-supabase.js';

function makeOpenAiFetchMock(handler) {
  const calls = [];
  const fn = vi.fn(async (url, opts = {}) => {
    const u = String(url);
    if (u.includes('/models')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ data: [{ id: 'gpt-4.1-mini' }] }),
        text: async () => JSON.stringify({ data: [{ id: 'gpt-4.1-mini' }] }),
      };
    }
    if (u.includes('/embeddings')) {
      const vec = new Array(768).fill(0);
      vec[0] = 1;
      return {
        ok: true,
        status: 200,
        json: async () => ({ data: [{ embedding: vec }] }),
        text: async () => JSON.stringify({ data: [{ embedding: vec }] }),
      };
    }
    const body = opts.body ? JSON.parse(opts.body) : {};
    calls.push({ url: u, body });
    const reply = await handler({ url: u, body, index: calls.length });
    const content = typeof reply === 'string' ? reply : JSON.stringify(reply);
    return {
      ok: true,
      status: 200,
      json: async () => ({
        model: body.model || 'gpt-4.1-mini',
        choices: [{ message: { content } }],
        usage: { prompt_tokens: 120, completion_tokens: 60 },
      }),
      text: async () => JSON.stringify({
        model: body.model || 'gpt-4.1-mini',
        choices: [{ message: { content } }],
      }),
    };
  });
  return { fn, calls };
}

describe('BLOCCO C — Ingresso Unico, Router 3-Livelli, Second Brain Opzione 1 & Raccolte Emergenti', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    cloud.stop();
    store.clearAll();
    clearDismissedEmergentThemes();
    store.updateSettings({
      ai_provider: 'openai',
      openai_api_key: 'sk-test-unified-entry',
      openai_model: 'gpt-4.1-mini',
    });
  });

  afterEach(() => {
    cloud.stop();
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  // -------------------------------------------------------------------------
  // 1. Livello 1 — Regole Veloci a 0 Token
  // -------------------------------------------------------------------------
  describe('Livello 1 — Regole Veloci a 0 Token', () => {
    it('instrada allegati tabellari a Raccolte (Import Mapper) e documenti/foto ad Archivio a 0 token', async () => {
      expect(classifyAttachmentKind({ name: 'myfitnesspal.csv', type: 'text/csv' })).toBe('tabular_import');
      expect(classifyAttachmentKind({ name: 'export.tsv', type: 'text/tab-separated-values' })).toBe('tabular_import');
      expect(classifyAttachmentKind({ name: 'alimenti.json', previewText: '[{"nome":"Riso","kcal":350}]' })).toBe('tabular_import');
      expect(classifyAttachmentKind({ name: 'contratto.pdf', type: 'application/pdf' })).toBe('archive_document');
      expect(classifyAttachmentKind({ name: 'conversations.json', previewText: '{"mapping":{}}' })).toBe('archive_document');
      expect(classifyAttachmentKind({ name: 'diario.jpg', type: 'image/jpeg' })).toBe('image');

      const fetchSpy = vi.fn();
      globalThis.fetch = fetchSpy;

      const csvRes = await processUnifiedEntry({
        attachments: [{ name: 'cibi.csv', type: 'text/csv' }],
      });
      expect(csvRes.tier).toBe(1);
      expect(csvRes.intent).toBe('collection_import');
      expect(csvRes.aiCalls).toBe(0);
      expect(fetchSpy).not.toHaveBeenCalled();

      const pdfRes = await processUnifiedEntry({
        attachments: [{ name: 'preventivo.pdf', type: 'application/pdf' }],
      });
      expect(pdfRes.tier).toBe(1);
      expect(pdfRes.intent).toBe('archive_import');
      expect(pdfRes.aiCalls).toBe(0);
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('risolve pasti tramite Lookup-First su raccolta Alimenti con 0 chiamate LLM e supporta Annulla', async () => {
      const alimenti = createCollection({
        name: 'Alimenti',
        domain: 'body',
        schema_fields: [
          { key: 'kcal', label: 'Kcal', type: 'number', unit: 'kcal' },
          { key: 'proteine', label: 'Proteine', type: 'number', unit: 'g' },
          { key: 'carboidrati', label: 'Carboidrati', type: 'number', unit: 'g' },
          { key: 'grassi', label: 'Grassi', type: 'number', unit: 'g' },
          { key: 'porzione_g', label: 'Porzione', type: 'number', unit: 'g' },
        ],
        bridge_config: {
          type: 'scale_and_sum_to_body',
          base_quantity: 100,
          base_unit: 'g',
          mapping: {
            calories_kcal: 'kcal',
            protein_g: 'proteine',
            carbs_g: 'carboidrati',
            fat_g: 'grassi',
          },
        },
      });
      createCollectionItem(alimenti.id, {
        title: 'Riso Basmati',
        data: { kcal: 350, proteine: 8, carboidrati: 78, grassi: 0.6, porzione_g: 100 },
      });
      createCollectionItem(alimenti.id, {
        title: 'Petto di Pollo',
        data: { kcal: 110, proteine: 23, carboidrati: 0, grassi: 1.5, porzione_g: 100 },
      });

      const mock = makeOpenAiFetchMock(() => ({}));
      globalThis.fetch = mock.fn;

      const res = await processUnifiedEntry({
        text: '200g riso basmati, 150g petto di pollo',
        logDate: '2026-12-07',
      });

      expect(res.tier).toBe(1);
      expect(res.intent).toBe('collection_log');
      expect(res.aiCalls).toBe(0);
      // Zero chiamate chat/completions al modello LLM (solo eventuali embeddings locali/bg su brain_facts)
      expect(mock.calls.length).toBe(0);

      const bodyLog = store.getAll('body_daily_logs').find(l => l.date === '2026-12-07');
      expect(bodyLog).toBeTruthy();
      // 200g riso (700 kcal, 16g P) + 150g pollo (165 kcal, 34.5g P) = 865 kcal, 50.5g → 51g P
      expect(bodyLog.calories_kcal).toBeCloseTo(865, 0);
      expect(bodyLog.protein_g).toBe(51);

      await undoUnifiedEntry(res);
      const afterUndo = store.getAll('body_daily_logs').find(l => l.date === '2026-12-07');
      expect(afterUndo?.calories_kcal || 0).toBe(0);
    });

    it('instrada domande pure direttamente al RAG senza chiamare il classificatore Livello 2', async () => {
      expect(classifyTier1Text('Quanto avevo preventivato a TechCorp?').intent).toBe('rag_question');
      expect(classifyTier1Text('Dormito 6h, segna 14€ di pranzo e dimmi quanto avevo preventivato a TechCorp').intent).toBe('needs_tier2');

      const mock = makeOpenAiFetchMock(() => ({
        answer: 'Avevi preventivato 3.200 € a TechCorp per la web app.',
        used_sources: [],
        suggested_rule: null,
      }));
      globalThis.fetch = mock.fn;

      const res = await processUnifiedEntry({
        text: 'Quanto avevo preventivato a TechCorp?',
      });

      expect(res.tier).toBe(1);
      expect(res.intent).toBe('rag_question');
      expect(res.answer).toContain('3.200 €');
      // Solo 1 chiamata LLM (RAG answer), NESSUNA chiamata al classificatore Livello 2
      expect(mock.calls.length).toBe(1);
    });
  });

  // -------------------------------------------------------------------------
  // 2. Livello 2 — Classificatore Multi-Intento AI (frase mista)
  // -------------------------------------------------------------------------
  describe('Livello 2 — Classificatore Multi-Intento AI', () => {
    it('scompone una frase mista in body_log + finance_transactions + rag_question in un unico ingresso', async () => {
      store.create('clients', { company_name: 'TechCorp', contact_person: 'Marco' });
      store.create('brain_memories', {
        title: 'Preventivo TechCorp',
        content: 'Preventivo confermato con TechCorp da 4.500 € per piattaforma B2B.',
        domain: 'client',
      });

      const mock = makeOpenAiFetchMock(({ index }) => {
        if (index === 1) {
          // Risposta del classificatore multi-intento Livello 2
          return {
            domain: 'work',
            actions: [
              {
                type: 'structured_capture',
                confidence: 0.95,
                body_log: { date: '2026-12-07', sleep_hours: 6 },
                finance_transactions: [
                  { type: 'expense', description: 'Pranzo', amount: 14, category: 'cibo', date: '2026-12-07' },
                ],
              },
              {
                type: 'rag_question',
                confidence: 0.96,
                question: 'Quanto avevo preventivato a TechCorp?',
                domain: 'work',
              },
            ],
          };
        }
        // Risposta RAG per la sotto-domanda
        return {
          answer: 'Per TechCorp risulta un preventivo di 4.500 €.',
          used_sources: ['S1'],
          suggested_rule: null,
        };
      });
      globalThis.fetch = mock.fn;

      const res = await processUnifiedEntry({
        text: 'Dormito 6h, segna 14€ di pranzo e dimmi quanto avevo preventivato a TechCorp',
        logDate: '2026-12-07',
      });

      expect(res.tier).toBe(2);
      expect(res.intent).toBe('multi_intent');
      expect(res.answer).toContain('4.500 €');
      expect(res.appliedSummaries.length).toBeGreaterThan(0);

      const log = store.getAll('body_daily_logs').find(l => l.date === '2026-12-07');
      expect(log?.sleep_hours).toBe(6);

      const tx = store.getAll('finance_transactions').find(t => t.description === 'Pranzo');
      expect(tx).toBeTruthy();
      expect(tx.amount).toBe(14);

      // Annulla ripristina sia il log corpo che la spesa
      await undoUnifiedEntry(res);
      expect(store.getAll('finance_transactions').find(t => t.description === 'Pranzo')).toBeFalsy();
    });

    it('NON salva mai regole permanenti o aggiornamenti profilo in silenzio', async () => {
      const mock = makeOpenAiFetchMock(() => ({
        domain: 'body',
        actions: [
          {
            type: 'profile_or_rule_update',
            confidence: 0.95,
            target: 'fact',
            subject: 'Io',
            fact_key: 'dieta_pranzo',
            fact_value: 'Niente latticini a pranzo',
            category: 'rule',
            summary: 'Nuova regola alimentare: niente latticini a pranzo',
          },
        ],
      }));
      globalThis.fetch = mock.fn;

      const res = await processUnifiedEntry({
        text: 'Ricorda che da oggi non voglio mai latticini a pranzo',
      });

      expect(res.proposedRules.length).toBe(1);
      expect(store.getAll('brain_facts').length).toBe(0);

      // Conferma esplicita 1-clic
      const saved = commitProposedRule(res.proposedRules[0]);
      expect(saved.action).toBe('created');
      expect(store.getAll('brain_facts').some(f => f.fact_key === 'dieta_pranzo')).toBe(true);

      // Verifica anche percorso via Waiting
      const wItem = sendProposedRuleToWaiting({
        target: 'fact',
        subject: 'Io',
        fact_key: 'tariffa_minima',
        fact_value: 'Mai scendere sotto 70€/h',
        category: 'rule',
      });
      expect(wItem.kind).toBe('rule_suggestion');
      expect(store.getAll('brain_facts').some(f => f.fact_key === 'tariffa_minima')).toBe(false);

      await approveWaitingItem(wItem.id);
      expect(store.getAll('brain_facts').some(f => f.fact_key === 'tariffa_minima')).toBe(true);
    });
  });

  // -------------------------------------------------------------------------
  // 3. Livello 3 — Rilevamento automatico ambito & UI Second Brain Opzione 1
  // -------------------------------------------------------------------------
  describe('Livello 3 — Dominio automatico e Second Brain Opzione 1', () => {
    it('combina parole chiave, entità reali e llmDomain senza menu manuali', () => {
      const ctx = {
        clients: [{ company_name: 'TechCorp', contact_person: 'Marco' }],
        collections: [{ name: 'Ricette', domain: 'cucina' }],
        exercises: [{ name: 'Trazioni zavorrate' }],
      };
      // Entità cliente boosta `work`, collezione boosta `cucina`, esercizio boosta `body`, llmDomain boosta fallback
      expect(detectDomain('Aggiornamento TechCorp', ctx)).toBe('work');
      expect(detectDomain('Controlla le mie Ricette', ctx)).toBe('cucina');
      expect(detectDomain('Aggiungi Trazioni zavorrate domani', ctx)).toBe('body');
      expect(detectDomain('Appunto generico senza keyword', { ...ctx, llmDomain: 'finance' })).toBe('finance');
    });

    it('verifica che il menu manuale "Argomento" sia rimosso e che Second Brain usi i 5 tab umani', () => {
      const chatSrc = readFileSync(resolve('src/modules/brain-chat.js'), 'utf8');
      expect(chatSrc).not.toContain('id="chat-domain"');
      expect(chatSrc).not.toContain('Lo capisco da solo');

      const inspectorSrc = readFileSync(resolve('src/modules/ai-assistant.js'), 'utf8');
      expect(inspectorSrc).not.toContain('id="ai-brain-domain"');

      const brainSrc = readFileSync(resolve('src/modules/brain.js'), 'utf8');
      expect(brainSrc).toContain('Chiedi');
      expect(brainSrc).toContain('Waiting');
      expect(brainSrc).toContain('Cosa so di te');
      expect(brainSrc).toContain('Archivio');
      expect(brainSrc).toContain('Controllo manuale');
      // Niente gergo interno sui 5 tab di primo livello né in "Cosa so di te" / "Archivio"
      const primaryStart = brainSrc.indexOf('const primaryTabs = [');
      const manualStart = brainSrc.indexOf('function renderManualControlTab');
      expect(primaryStart).toBeGreaterThan(-1);
      expect(manualStart).toBeGreaterThan(primaryStart);
      const topLevelBlock = brainSrc.slice(primaryStart, manualStart);
      expect(topLevelBlock.length).toBeGreaterThan(500);
      expect(topLevelBlock).not.toMatch(/Mem0|vettori|chunk|embedding/i);
    });

    it('regressione: gestisce `new_client` in conferma/Waiting, `target: identity` in Waiting e fallback `domain` in normalizeTier2Plan', async () => {
      // 1. Fallback `domain` quando il modello non usa `detected_domain`
      const plan = normalizeTier2Plan({ domain: 'work', actions: [{ type: 'rag_question', question: 'Test?' }] });
      expect(plan.detected_domain).toBe('work');

      // 2. `new_client` in pendingConfirmations → Waiting → approvazione crea il cliente
      const pc = {
        kind: 'new_client',
        title: 'Nuovo cliente: Acme Srl',
        data: { company_name: 'Acme Srl', contact_person: 'Giulia', email: 'giulia@acme.it' },
      };
      const wClient = sendPendingConfirmationToWaiting(pc, { source: 'mobile' });
      expect(wClient.kind).toBe('batch_extraction');
      expect(store.getAll('clients').some(c => c.company_name === 'Acme Srl')).toBe(false);
      await approveWaitingItem(wClient.id);
      expect(store.getAll('clients').some(c => c.company_name === 'Acme Srl')).toBe(true);

      // Conferma diretta di `new_client`
      await confirmPendingConfirmation({
        kind: 'new_client',
        title: 'Nuovo cliente: Beta Srl',
        data: { company_name: 'Beta Srl', first_name: 'Luca', last_name: 'Bianchi' },
      });
      const beta = store.getAll('clients').find(c => c.company_name === 'Beta Srl');
      expect(beta?.contact_person).toBe('Luca Bianchi');

      // 3. `target: 'identity'` inviato in Waiting aggiorna `identity_context` all'approvazione
      const wIdentity = sendProposedRuleToWaiting({
        target: 'identity',
        subject: 'Io',
        fact_key: 'identita_profilo',
        fact_value: 'Sono uno sviluppatore freelance specializzato in AI e web app.',
        category: 'preference',
      }, { source: 'brain_chat' });
      await approveWaitingItem(wIdentity.id);
      expect(getAssistantProfile().identity_context).toContain('sviluppatore freelance specializzato in AI');
    });
  });

  // -------------------------------------------------------------------------
  // 4. Ciclo completo "20 Ricette" — Raccolte Emergenti + Waiting
  // -------------------------------------------------------------------------
  describe('Motore Raccolte Emergenti ("20 Ricette")', () => {
    it('salva 1 ricetta subito in Archivio ricercabile dal RAG, poi a 12 ricette propone la raccolta in Waiting con 1 sola chiamata AI, la crea su approvazione e instrada le nuove ricette dentro di essa', async () => {
      // Passo 1: Nessuna raccolta Ricette esiste ancora. L'utente salva una ricetta singola.
      const mockStep1 = makeOpenAiFetchMock(({ index }) => {
        if (index === 1) {
          return {
            domain: 'cucina',
            actions: [
              {
                type: 'knowledge_note',
                confidence: 0.94,
                title: 'Ricetta Pasta al Salmone',
                content: 'Ricetta pasta al salmone: 120g pasta, 100g salmone affumicato, zucchine, tempo 15 minuti, 580 kcal, 34g proteine.',
                domain: 'cucina',
                tags: ['ricetta', 'cucina', 'salmone'],
              },
            ],
          };
        }
        // Risposta RAG che cita S1 (la ricetta appena salvata in Archivio!)
        return {
          answer: 'Hai salvato la Ricetta Pasta al Salmone (15 minuti, 580 kcal, 34g proteine).',
          used_sources: ['S1'],
          suggested_rule: null,
        };
      });
      globalThis.fetch = mockStep1.fn;

      const saveRes = await processUnifiedEntry({
        text: 'Ricetta pasta al salmone: 120g pasta, 100g salmone affumicato, zucchine, 15 minuti, 580 kcal',
        runDiscovery: false,
      });
      expect(saveRes.intent).toBe('knowledge_note');
      expect(listCollections().length).toBe(0);
      expect(store.getAll('brain_memories').length).toBe(1);

      // Subito ricercabile dal RAG anche prima che esista la raccolta!
      const ragCheck = await askPersonalRag({ question: 'Che ricetta di pasta al salmone ho salvato?' });
      expect(ragCheck.answer).toContain('Pasta al Salmone');
      expect(ragCheck.sources.some(s => s.label.includes('Pasta al Salmone'))).toBe(true);

      // Passo 2: L'utente accumula altre 11 ricette libere in Archivio (totale 12 >= 10)
      const extraRecipes = [
        ['Ricetta Pollo al Curry', 'Ricetta pollo al curry con riso basmati e latte di cocco, tempo 25 minuti, 620 kcal, 45g proteine.'],
        ['Ricetta Risotto ai Funghi', 'Ricetta risotto ai funghi porcini con parmigiano, tempo 30 minuti, 540 kcal, 18g proteine.'],
        ['Ricetta Frittata di Zucchine', 'Ricetta frittata di zucchine con 3 uova e menta, tempo 12 minuti, 360 kcal, 24g proteine.'],
        ['Ricetta Bowl di Quinoa e Tonno', 'Ricetta bowl quinoa, tonno al naturale e avocado, tempo 15 minuti, 510 kcal, 38g proteine.'],
        ['Ricetta Pasta al Pesto e Pollo', 'Ricetta pasta integrale pesto leggero e pollo grigliato, tempo 18 minuti, 610 kcal, 42g proteine.'],
        ['Ricetta Salmone al Forno con Patate', 'Ricetta salmone al forno con patate al rosmarino, tempo 30 minuti, 590 kcal, 40g proteine.'],
        ['Ricetta Pancake Proteici Avena', 'Ricetta pancake proteici avena albume e banana, tempo 10 minuti, 410 kcal, 32g proteine.'],
        ['Ricetta Insalata Greca Proteica', 'Ricetta insalata greca con feta light, ceci e cetrioli, tempo 10 minuti, 430 kcal, 22g proteine.'],
        ['Ricetta Taco di Tacchino', 'Ricetta taco di tacchino speziato con peperoni e yogurt greco, tempo 20 minuti, 490 kcal, 39g proteine.'],
        ['Ricetta Zuppa di Lenticchie', 'Ricetta zuppa di lenticchie rosse, carote e curcuma, tempo 25 minuti, 440 kcal, 26g proteine.'],
        ['Ricetta Spaghetti alle Vongole', 'Ricetta spaghetti alle vongole veraci con aglio e prezzemolo, tempo 20 minuti, 530 kcal, 28g proteine.'],
      ];
      for (const [title, content] of extraRecipes) {
        store.create('brain_memories', {
          title,
          content,
          domain: 'cucina',
          tags: ['ricetta', 'cucina'],
        });
      }

      // Passo 3: Motore di scoperta Raccolte Emergenti (chiama AI UNA sola volta sul campione)
      const mockDiscovery = makeOpenAiFetchMock(() => ({
        name: 'Ricette',
        icon: '🍳',
        domain: 'cucina',
        suggestedFolder: 'Cucina & Casa',
        description: 'Ricette personali estratte automaticamente dall’Archivio',
        fields: [
          { key: 'ingredienti', label: 'Ingredienti', type: 'list', searchable: true },
          { key: 'tempo_min', label: 'Tempo', type: 'number', unit: 'min', summaryMetric: 'avg' },
          { key: 'kcal', label: 'Kcal', type: 'number', unit: 'kcal', summaryMetric: 'avg' },
          { key: 'proteine', label: 'Proteine', type: 'number', unit: 'g', summaryMetric: 'avg' },
        ],
      }));
      globalThis.fetch = mockDiscovery.fn;

      const discovery = await discoverEmergentCollections({ minClusterSize: 10 });
      expect(discovery.proposalsCreated).toBe(1);
      expect(discovery.waitingItems.length).toBe(1);
      // MAI creazione silenziosa!
      expect(listCollections().length).toBe(0);
      // Una sola chiamata AI sul campione di 5-8 estratti
      expect(mockDiscovery.calls.length).toBe(1);

      const waiting = listWaitingItems({ status: 'pending' });
      expect(waiting.length).toBe(1);
      expect(waiting[0].kind).toBe('emergent_collection');
      expect(waiting[0].payload.collectionConfig.name).toBe('Ricette');
      expect(waiting[0].payload.memoryIds.length).toBeGreaterThanOrEqual(10);

      // Passo 4: Approvazione in Waiting con scelta cartella → crea Raccolta + migra record
      const kitchenFolder = createFolder({ name: 'Casa & Cucina', icon: '🏡' });
      const approved = await approveWaitingItem(waiting[0].id, {
        overridePayload: {
          collectionConfig: {
            ...waiting[0].payload.collectionConfig,
            folder_id: kitchenFolder.id,
          },
        },
      });
      expect(approved.item.status).toBe('approved');
      expect(approved.applied.collection.name).toBe('Ricette');
      expect(approved.applied.collection.folder_id).toBe(kitchenFolder.id);
      expect(approved.applied.migratedCount).toBeGreaterThanOrEqual(10);

      const migratedItems = await listCollectionItems(approved.applied.collection.id, { limit: 50 });
      expect(migratedItems.total).toBeGreaterThanOrEqual(10);
      // Verifica estrazione numerica deterministica su kcal
      const salmone = migratedItems.items.find(i => i.title.includes('Salmone'));
      expect(salmone).toBeTruthy();
      expect(salmone.data.kcal).toBeGreaterThan(500);

      // Le memorie originali restano ricercabili nel RAG e marcate come migrate
      const migratedMems = store.getAll('brain_memories').filter(m => m.collection_migrated_id === approved.applied.collection.id);
      expect(migratedMems.length).toBe(approved.applied.migratedCount);

      // Passo 5: Una nuova ricetta viene ora instradata direttamente nella Raccolta "Ricette"!
      const mockNewRecipe = makeOpenAiFetchMock(() => ({
        domain: 'cucina',
        actions: [
          {
            type: 'collection_log',
            confidence: 0.94,
            collection_name: 'Ricette',
            mode: 'create_item',
            item_title: 'Ricetta Carbonara Leggera',
            item_data: {
              ingredienti: ['spaghetti', 'uova', 'guanciale', 'pecorino'],
              tempo_min: 15,
              kcal: 640,
              proteine: 29,
            },
          },
        ],
      }));
      globalThis.fetch = mockNewRecipe.fn;

      const afterRes = await processUnifiedEntry({
        text: 'Nuova ricetta Carbonara Leggera: spaghetti, uova, guanciale, pecorino, 15 min, 640 kcal, 29g proteine',
      });
      expect(afterRes.appliedSummaries.some(s => s.includes('Ricette'))).toBe(true);

      const updatedList = await listCollectionItems(approved.applied.collection.id, { limit: 50 });
      expect(updatedList.items.some(i => i.title.includes('Carbonara Leggera'))).toBe(true);
    });

    it('rifiutare una proposta emergente in Waiting ignora il tema e non la ripropone', async () => {
      for (let i = 1; i <= 11; i++) {
        store.create('brain_memories', {
          title: `Libro letto #${i}`,
          content: `Appunti libro letto #${i}: autore autore${i}, voto 8/10, genere saggistica produttività.`,
          domain: 'hobby',
          tags: ['libro', 'lettura'],
        });
      }

      const mockDiscovery = makeOpenAiFetchMock(() => ({
        name: 'Libri',
        icon: '📚',
        domain: 'hobby',
        suggestedFolder: 'Crescita',
        fields: [
          { key: 'autore', label: 'Autore', type: 'text', searchable: true },
          { key: 'voto', label: 'Voto', type: 'number', unit: '/10' },
        ],
      }));
      globalThis.fetch = mockDiscovery.fn;

      const first = await discoverEmergentCollections({ minClusterSize: 10 });
      expect(first.proposalsCreated).toBe(1);
      expect(first.waitingItems.length).toBe(1);

      rejectWaitingItem(first.waitingItems[0].id);
      expect(getDismissedEmergentThemes().length).toBeGreaterThan(0);

      // Seconda scansione: il tema è ignorato, 0 nuove proposte e 0 chiamate AI!
      mockDiscovery.calls.length = 0;
      const second = await discoverEmergentCollections({ minClusterSize: 10 });
      expect(second.proposalsCreated).toBe(0);
      expect(second.waitingItems.length).toBe(0);
      expect(mockDiscovery.calls.length).toBe(0);
    });
  });

  // -------------------------------------------------------------------------
  // 5. Telegram — Domanda pura instradata automaticamente al RAG (senza /ask)
  // -------------------------------------------------------------------------
  describe('Telegram — Ingresso unico per domande pure', () => {
    it('instrada una domanda pura senza /ask direttamente al RAG server', async () => {
      const fake = createFakeCloud();
      const { data: authData } = await fake.browser().auth.signUp({ email: 'owner@test.local', password: 'password123' });
      const ownerId = authData.user.id;
      await fake.service().from('telegram_bot_subscribers').insert({ chat_id: 12345, user_id: ownerId, is_authorized: true });
      fake.tables.brain_memories.push({
        id: 'm-recipe-1',
        user_id: ownerId,
        title: 'Ricetta Pollo al Curry',
        content: 'Pollo al curry con riso basmati, 25 minuti.',
        domain: 'cucina',
        is_deleted: false,
        created_at: '2026-12-01T10:00:00Z',
        updated_at: '2026-12-01T10:00:00Z',
      });

      const sentMessages = [];
      const mockFetch = vi.fn(async (url, opts = {}) => {
        const u = String(url);
        if (u.includes('api.telegram.org')) {
          const payload = JSON.parse(opts.body || '{}');
          sentMessages.push({ url: u, payload });
          return { ok: true, status: 200, json: async () => ({ ok: true }), text: async () => '{"ok":true}' };
        }
        if (u.includes('/models')) {
          return { ok: true, status: 200, json: async () => ({ data: [{ id: 'gpt-4.1-mini' }] }), text: async () => '{}' };
        }
        if (u.includes('/embeddings')) {
          const vec = new Array(768).fill(0);
          vec[0] = 1;
          return { ok: true, status: 200, json: async () => ({ data: [{ embedding: vec }] }), text: async () => '{}' };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            model: 'gpt-4.1-mini',
            choices: [{ message: { content: JSON.stringify({ answer: 'Stasera puoi fare il Pollo al Curry.', used_sources: ['S1'] }) } }],
            usage: { prompt_tokens: 90, completion_tokens: 30 },
          }),
          text: async () => '{}',
        };
      });

      const result = await handleUpdate(
        {
          update_id: 9001,
          message: {
            message_id: 77,
            date: 1765100000,
            chat: { id: 12345 },
            from: { id: 12345 },
            text: 'Cosa posso cucinare stasera con il pollo?',
          },
        },
        {
          supabase: fake.service(),
          fetch: mockFetch,
          env: {
            TELEGRAM_BOT_TOKEN: 'bot-token',
            TELEGRAM_ALLOWED_USER_ID: '12345',
            AI_PROVIDER: 'openai',
            OPENAI_API_KEY: 'sk-test-tg',
            OPENAI_MODEL: 'gpt-4.1-mini',
          },
        },
      );

      expect(result.status).toBe(200);
      expect(result.body.intent).toBe('rag_question');
      expect(sentMessages.some(m => String(m.payload?.text || '').includes('Pollo al Curry'))).toBe(true);
    });
  });
});
