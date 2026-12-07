// tests/collections.test.js
// Test suite BLOCCO B:
//  1. Albero cartelle (max 3 livelli, anti-cicli, spostamento raccolte)
//  2. Import Mapper stile MyFitnessPal (1 chiamata AI sul campione di 20 righe, batch deterministico 0€)
//  3. Modalità Cloud: `brain_collection_items` paginati on-demand, NON scaricati in store all'avvio
//  4. Router Lookup-First (0 chiamate AI su match completo, AI solo sugli sconosciuti, pop-up vs Waiting)
//  5. Tutti e 3 i Ponti Sicuri (Corpo con ricalcolo/modifica/elimina/annulla, Finanze, Agenda)
//  6. Coda persistente Waiting (`approve`, `reject`, `batch_extraction`, `emergent_collection`, `rule_suggestion`)
//  7. Mini-BI deterministico & Integrazione RAG con rispetto rigoroso di `live_data_permissions`

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { store } from '../src/services/store.js';
import { cloud } from '../src/services/cloud.js';
import { SYNCED_TABLES } from '../src/services/cloud-schema.js';
import {
  MAX_FOLDER_DEPTH,
  MAX_SCHEMA_FIELDS,
  normalizeSchemaFields,
  parseTabularPreview,
  parseCollectionInputEntries,
  convertUnitRatio,
  resolveItemBaseServing,
  computeScaleAndSumValues,
  computeCollectionSummary,
} from '../src/services/collections-core.js';
import {
  createFolder,
  updateFolder,
  deleteFolder,
  createCollection,
  moveCollectionToFolder,
  getCollectionTree,
  createCollectionItem,
  listCollectionItems,
  proposeCollectionSchemaFromSample,
  importCollectionRowsBatch,
  logCollectionUsage,
  listCollectionLogsByDate,
  updateCollectionLog,
  deleteCollectionLog,
  undoCollectionLogActions,
  resolveCollectionInput,
  commitResolvedCollectionDraft,
} from '../src/services/collections.js';
import {
  listWaitingItems,
  getPendingWaitingCount,
  createWaitingItem,
  approveWaitingItem,
  rejectWaitingItem,
  enqueueBatchResultToWaiting,
  enqueueCollectionDraftToWaiting,
} from '../src/services/waiting.js';
import { askRag, searchCollectionItemsLocal } from '../src/services/rag-core.js';
import { askPersonalRagServer } from '../src/services/rag-server.js';
import { createFakeCloud } from './helpers/fake-supabase.js';

function createFoodCollection() {
  return createCollection({
    name: 'Alimenti MyFitnessPal',
    icon: '🥗',
    domain: 'body',
    schema_fields: [
      { key: 'brand', label: 'Marca', type: 'text' },
      { key: 'serving_label', label: 'Porzione', type: 'text' },
      { key: 'calories_kcal', label: 'Calorie', type: 'number', unit: 'kcal', summaryMetric: true },
      { key: 'protein_g', label: 'Proteine', type: 'number', unit: 'g', summaryMetric: true },
      { key: 'carbs_g', label: 'Carboidrati', type: 'number', unit: 'g', summaryMetric: true },
      { key: 'fat_g', label: 'Grassi', type: 'number', unit: 'g', summaryMetric: true },
    ],
    bridge_config: {
      type: 'scale_and_sum_to_body',
      base_quantity: 100,
      base_unit: 'g',
      mapping: {
        calories_kcal: 'calories_kcal',
        protein_g: 'protein_g',
        carbs_g: 'carbs_g',
        fat_g: 'fat_g',
        base_unit_field: 'serving_label',
      },
    },
  });
}

describe('BLOCCO B — Motore Raccolte Tipizzate ad Albero, 3 Ponti Sicuri, Lookup-First & Waiting', () => {
  beforeEach(() => {
    cloud.stop();
    store.clearAll();
  });

  afterEach(() => {
    cloud.stop();
  });

  // -------------------------------------------------------------------------
  // 1. ALBERO CARTELLE (LIMITE 3 LIVELLI) & SCHEMA FISSO (MAX 12 CAMPI)
  // -------------------------------------------------------------------------
  describe('1. Albero gerarchico cartelle (max 3 livelli) e spostamento raccolte', () => {
    it('consente 3 livelli esatti e blocca il 4° livello sia in creazione sia in spostamento sottoalbero', () => {
      const l1 = createFolder({ name: 'Persona', icon: '🧠' });
      const l2 = createFolder({ name: 'Nutrizione', parent_id: l1.id });
      const l3 = createFolder({ name: 'Alimenti Base', parent_id: l2.id });

      // 4° livello vietato
      expect(() => createFolder({ name: 'Troppo Profondo', parent_id: l3.id })).toThrow(/3 livelli/);

      // Spostare una cartella con figlio dentro una cartella di livello 2 porterebbe a profondità 4 -> bloccato
      const otherRoot = createFolder({ name: 'Casa' });
      const otherChild = createFolder({ name: 'Manutenzione', parent_id: otherRoot.id });
      expect(() => updateFolder(otherRoot.id, { parent_id: l2.id })).toThrow(/3 livelli/);

      // Spostare una cartella dentro sé stessa o un proprio discendente -> bloccato
      expect(() => updateFolder(otherRoot.id, { parent_id: otherRoot.id })).toThrow();
      expect(() => updateFolder(otherRoot.id, { parent_id: otherChild.id })).toThrow();

      // Spostare una foglia sotto l2 (diventa livello 3) -> consentito
      const leaf = createFolder({ name: 'Ricette Veloci' });
      const moved = updateFolder(leaf.id, { parent_id: l2.id });
      expect(moved.parent_id).toBe(l2.id);

      // Spostamento raccolta tra cartelle
      const col = createCollection({ name: 'Dispensa', folder_id: l1.id });
      moveCollectionToFolder(col.id, l3.id);
      const tree = getCollectionTree();
      expect(tree.roots.find(r => r.id === l1.id).children[0].children[0].collections[0].id).toBe(col.id);

      // Eliminazione cartella promuove le raccolte al padre senza perderle
      deleteFolder(l3.id);
      const afterDelete = store.getById('brain_collections', col.id);
      expect(afterDelete.folder_id).toBe(l2.id);
      expect(MAX_FOLDER_DEPTH).toBe(3);
    });

    it('impone il limite massimo di 12 campi tipizzati per raccolta', () => {
      const tooMany = Array.from({ length: 18 }, (_, i) => ({
        key: `campo_${i + 1}`,
        label: `Campo ${i + 1}`,
        type: i % 2 === 0 ? 'number' : 'text',
      }));
      const normalized = normalizeSchemaFields(tooMany);
      expect(normalized).toHaveLength(MAX_SCHEMA_FIELDS);
      expect(MAX_SCHEMA_FIELDS).toBe(12);
    });
  });

  // -------------------------------------------------------------------------
  // 2. IMPORT MAPPER STILE MYFITNESSPAL (1 CHIAMATA AI SUL CAMPIONE, BATCH 0€)
  // -------------------------------------------------------------------------
  describe('2. Import Mapper CSV/JSON stile MyFitnessPal (1 chiamata AI campione + batch deterministico)', () => {
    it('chiama l\'AI UNA sola volta sulle prime 20 righe e importa 1.200 righe in batch deterministici a 0 chiamate AI', async () => {
      const header = 'Name,Brand,Type,Serving,Calories,Carbs,Fat,Protein';
      const csvLines = [header];
      for (let i = 1; i <= 1200; i++) {
        csvLines.push(`Alimento MFP ${i},Brand ${i % 10},User Food,100 g,${100 + (i % 400)},${10 + (i % 60)},${2 + (i % 25)},${5 + (i % 35)}`);
      }
      const csvText = csvLines.join('\n');

      const preview = parseTabularPreview(csvText, { maxSampleRows: 20 });
      expect(preview.totalRows).toBe(1200);
      expect(preview.sampleRows).toHaveLength(20);
      expect(preview.headers).toContain('Calories');

      const aiMock = vi.fn(async ({ parts }) => {
        // Verifica che all'AI vengano passate SOLO le prime 20 righe campione, mai tutte le 1.200!
        const parsedInput = JSON.parse(parts[0].text);
        expect(parsedInput.sampleRows).toHaveLength(20);
        expect(parsedInput.totalRows).toBe(1200);
        return {
          data: {
            name: 'Database MyFitnessPal',
            description: 'Export completo alimenti',
            icon: '🥗',
            domain: 'body',
            title_column: 'Name',
            secondary_title_column: 'Brand',
            tags_column: 'Type',
            schema_fields: [
              { key: 'brand', label: 'Marca', type: 'text' },
              { key: 'serving_label', label: 'Porzione', type: 'text' },
              { key: 'calories_kcal', label: 'Calorie', type: 'number', unit: 'kcal', summaryMetric: true },
              { key: 'protein_g', label: 'Proteine', type: 'number', unit: 'g', summaryMetric: true },
              { key: 'carbs_g', label: 'Carboidrati', type: 'number', unit: 'g', summaryMetric: true },
              { key: 'fat_g', label: 'Grassi', type: 'number', unit: 'g', summaryMetric: true },
            ],
            column_mapping: {
              brand: 'Brand',
              serving_label: 'Serving',
              calories_kcal: 'Calories',
              protein_g: 'Protein',
              carbs_g: 'Carbs',
              fat_g: 'Fat',
            },
            bridge_config: {
              type: 'scale_and_sum_to_body',
              base_quantity: 100,
              base_unit: 'g',
              mapping: {
                calories_kcal: 'calories_kcal',
                protein_g: 'protein_g',
                carbs_g: 'carbs_g',
                fat_g: 'fat_g',
                base_unit_field: 'serving_label',
              },
            },
          },
          model: 'gpt-4.1-mini',
          provider: 'openai',
        };
      });

      const proposal = await proposeCollectionSchemaFromSample(preview, {
        fileName: 'myfitnesspal_foods.csv',
        aiGenerateFn: aiMock,
      });
      expect(aiMock).toHaveBeenCalledTimes(1);
      expect(proposal.aiCalls).toBe(1);
      expect(proposal.bridge_config?.type).toBe('scale_and_sum_to_body');

      const col = createCollection({
        name: proposal.name,
        description: proposal.description,
        icon: proposal.icon,
        domain: proposal.domain,
        schema_fields: proposal.schema_fields,
        bridge_config: proposal.bridge_config,
      });

      const progressEvents = [];
      const importRes = await importCollectionRowsBatch({
        collectionId: col.id,
        rows: preview.rows,
        schemaFields: col.schema_fields,
        columnMapping: proposal.column_mapping,
        titleColumn: proposal.title_column,
        secondaryTitleColumn: proposal.secondary_title_column,
        tagsColumn: proposal.tags_column,
        batchSize: 300,
        onProgress: (p) => progressEvents.push(p),
      });

      expect(importRes.imported).toBe(1200);
      expect(importRes.batches).toBe(4);
      expect(importRes.aiCalls).toBe(0);
      expect(aiMock).toHaveBeenCalledTimes(1); // Mai più chiamata durante l'import batch!
      expect(progressEvents[progressEvents.length - 1].percent).toBe(100);

      // Verifica paginazione
      const page1 = await listCollectionItems(col.id, { page: 1, pageSize: 50 });
      expect(page1.total).toBe(1200);
      expect(page1.items).toHaveLength(50);
    });

    it('in modalità cloud NON scarica `brain_collection_items` nello store all\'avvio ma interroga Supabase on-demand', async () => {
      expect(SYNCED_TABLES).toContain('brain_collection_folders');
      expect(SYNCED_TABLES).toContain('brain_collections');
      expect(SYNCED_TABLES).toContain('brain_waiting_items');
      expect(SYNCED_TABLES).not.toContain('brain_collection_items');
      expect(SYNCED_TABLES).not.toContain('brain_collection_logs');

      const fake = createFakeCloud();
      const { data } = await fake.browser().auth.signUp({ email: 'col@example.com', password: 'password123' });
      const userId = data.user.id;
      const client = fake.browser();
      await cloud.start(client, userId);

      const col = createFoodCollection();
      await cloud.flush();

      const rows = Array.from({ length: 60 }, (_, i) => ({
        Name: `Alimento Cloud ${i + 1}`,
        Serving: '100 g',
        Calories: 200 + i,
        Protein: 10,
        Carbs: 20,
        Fat: 5,
      }));
      await importCollectionRowsBatch({
        collectionId: col.id,
        rows,
        schemaFields: col.schema_fields,
        columnMapping: { serving_label: 'Serving', calories_kcal: 'Calories', protein_g: 'Protein', carbs_g: 'Carbs', fat_g: 'Fat' },
        titleColumn: 'Name',
        batchSize: 50,
      });

      // Nel cloud ci sono 60 righe, nello store locale 0!
      expect(fake.tables.brain_collection_items).toHaveLength(60);
      expect(store.data.brain_collection_items).toHaveLength(0);

      // Lettura paginata on-demand dal cloud
      const page1 = await listCollectionItems(col.id, { page: 1, pageSize: 20 });
      expect(page1.items).toHaveLength(20);
      expect(page1.total).toBe(60);
    });
  });

  // -------------------------------------------------------------------------
  // 3. ROUTER LOOKUP-FIRST (0€ VS AI SOLO SUGLI SCONOSCIUTI + WAITING)
  // -------------------------------------------------------------------------
  describe('3. Router Lookup-First deterministico vs stima AI e conferma', () => {
    it('esegue 0 chiamate AI quando tutte le voci sono trovate in raccolta e aggiorna body_daily_logs', async () => {
      const col = createFoodCollection();
      await createCollectionItem(col.id, {
        title: 'Riso Basmati',
        data: { serving_label: '100 g', calories_kcal: 350, protein_g: 8, carbs_g: 78, fat_g: 1 },
        usage_count: 15,
      });
      await createCollectionItem(col.id, {
        title: 'Latte Intero',
        data: { serving_label: '100 ml', calories_kcal: 64, protein_g: 3.3, carbs_g: 4.8, fat_g: 3.6 },
        usage_count: 10,
      });

      const aiMock = vi.fn();
      const res = await resolveCollectionInput({
        collectionId: col.id,
        rawText: '250g riso basmati, 200ml latte intero',
        logDate: '2026-12-07',
        aiGenerateFn: aiMock,
      });

      expect(res.status).toBe('saved');
      expect(res.aiCalls).toBe(0);
      expect(res.estimatedCostEur).toBe(0);
      expect(aiMock).not.toHaveBeenCalled();

      // Verifica calcolo esatto:
      // 250g riso (2.5x): 875 kcal, 20 P, 195 C, 3 G (rounded)
      // 200ml latte (2x): 128 kcal, 7 P, 10 C, 7 G (rounded)
      // Totale: 1003 kcal, 27 P, 205 C, 10 G
      const daily = store.getAll('body_daily_logs').find(l => l.date === '2026-12-07');
      expect(daily.calories_kcal).toBe(1003);
      expect(daily.protein_g).toBe(27);
      expect(daily.carbs_g).toBe(205);
      expect(daily.fat_g).toBe(10);
    });

    it('chiama l\'AI SOLO per gli sconosciuti, restituisce bozza da confermare e dopo il salvataggio diventa 0€', async () => {
      const col = createFoodCollection();
      await createCollectionItem(col.id, {
        title: 'Riso Basmati',
        data: { serving_label: '100 g', calories_kcal: 350, protein_g: 8, carbs_g: 78, fat_g: 1 },
      });

      const aiMock = vi.fn(async ({ parts }) => {
        const req = JSON.parse(parts[0].text);
        // L'AI riceve SOLO "avocado hass", NON "riso basmati" che era già in archivio!
        expect(req.missing_entries).toHaveLength(1);
        expect(req.missing_entries[0].query_name.toLowerCase()).toBe('avocado hass');
        return {
          data: {
            estimated_items: [{
              query_name: 'avocado hass',
              title: 'Avocado Hass',
              data: { serving_label: '100 g', calories_kcal: 160, protein_g: 2, carbs_g: 9, fat_g: 15 },
              tags: ['frutta'],
            }],
          },
          model: 'gpt-4.1-mini',
          provider: 'openai',
        };
      });

      const draft = await resolveCollectionInput({
        collectionId: col.id,
        rawText: '100g riso basmati, 100g avocado hass',
        logDate: '2026-12-07',
        aiGenerateFn: aiMock,
      });

      expect(draft.status).toBe('needs_confirmation');
      expect(draft.aiCalls).toBe(1);
      expect(draft.matched).toHaveLength(1);
      expect(draft.estimated).toHaveLength(1);
      // Nessuna scrittura silenziosa prima della conferma!
      expect(store.getAll('body_daily_logs')).toHaveLength(0);

      // Conferma con salvataggio del nuovo elemento in raccolta
      const commitRes = await commitResolvedCollectionDraft(draft, { saveNewItems: true });
      expect(commitRes.createdItems).toHaveLength(1);
      const daily = store.getAll('body_daily_logs').find(l => l.date === '2026-12-07');
      expect(daily.calories_kcal).toBe(510); // 350 + 160

      // Seconda volta con Avocado Hass -> 0 chiamate AI!
      aiMock.mockClear();
      const second = await resolveCollectionInput({
        collectionId: col.id,
        rawText: '50g avocado hass',
        logDate: '2026-12-07',
        aiGenerateFn: aiMock,
      });
      expect(second.status).toBe('saved');
      expect(second.aiCalls).toBe(0);
      expect(aiMock).not.toHaveBeenCalled();
      expect(store.getAll('body_daily_logs').find(l => l.date === '2026-12-07').calories_kcal).toBe(590);
    });

    it('supporta "Sposta in Waiting" invece della conferma immediata', async () => {
      const col = createFoodCollection();
      const aiMock = vi.fn(async () => ({
        data: {
          estimated_items: [{
            query_name: 'salmone affumicato',
            title: 'Salmone Affumicato',
            data: { serving_label: '100 g', calories_kcal: 180, protein_g: 22, carbs_g: 0, fat_g: 10 },
          }],
        },
      }));

      const draft = await resolveCollectionInput({
        collectionId: col.id,
        rawText: '150g salmone affumicato',
        logDate: '2026-12-07',
        aiGenerateFn: aiMock,
      });
      const waitingItem = enqueueCollectionDraftToWaiting(draft);
      expect(getPendingWaitingCount()).toBe(1);
      expect(store.getAll('body_daily_logs')).toHaveLength(0);

      await approveWaitingItem(waitingItem.id, { saveNewItems: true });
      expect(getPendingWaitingCount()).toBe(0);
      expect(store.getAll('body_daily_logs').find(l => l.date === '2026-12-07').calories_kcal).toBe(270);
    });
  });

  // -------------------------------------------------------------------------
  // 4. TUTTI E 3 I PONTI SICURI (CON MODIFICA, ELIMINAZIONE E ANNULLA)
  // -------------------------------------------------------------------------
  describe('4. Tutti e 3 i Ponti Sicuri (Corpo, Finanze, Agenda)', () => {
    it('Ponte 1 (Corpo): conversioni kg/g, modifica quantità, eliminazione voce e Annulla', async () => {
      expect(convertUnitRatio(0.25, 'kg', 100, 'g')).toBeCloseTo(2.5, 4);
      expect(convertUnitRatio(1, 'l', 100, 'ml')).toBeCloseTo(10, 4);

      const col = createFoodCollection();
      const chicken = await createCollectionItem(col.id, {
        title: 'Petto di Pollo',
        data: { serving_label: '100 g', calories_kcal: 110, protein_g: 23, carbs_g: 0, fat_g: 1 },
      });

      // 0.2 kg = 200g -> 220 kcal, 46 P
      const log1 = await logCollectionUsage({
        collectionId: col.id,
        item: chicken,
        quantity: 0.2,
        unit: 'kg',
        logDate: '2026-12-07',
      });
      expect(store.getAll('body_daily_logs').find(l => l.date === '2026-12-07').calories_kcal).toBe(220);

      // Modifica quantità log1 a 0.3 kg (300g -> 330 kcal, 69 P)
      await updateCollectionLog(log1.log.id, { quantity: 0.3, unit: 'kg' });
      const afterEdit = store.getAll('body_daily_logs').find(l => l.date === '2026-12-07');
      expect(afterEdit.calories_kcal).toBe(330);
      expect(afterEdit.protein_g).toBe(69);

      // Secondo log da 100g (+110 kcal -> 440 kcal) e poi Annulla
      const log2 = await logCollectionUsage({
        collectionId: col.id,
        item: chicken,
        quantity: 100,
        unit: 'g',
        logDate: '2026-12-07',
      });
      expect(store.getAll('body_daily_logs').find(l => l.date === '2026-12-07').calories_kcal).toBe(440);
      expect(await listCollectionLogsByDate('2026-12-07', { targetTable: 'body_daily_logs' })).toHaveLength(2);

      await undoCollectionLogActions([log2.undoToken]);
      expect(store.getAll('body_daily_logs').find(l => l.date === '2026-12-07').calories_kcal).toBe(330);

      // Elimina anche log1 -> ritorna a 0
      await deleteCollectionLog(log1.log.id);
      expect(store.getAll('body_daily_logs').find(l => l.date === '2026-12-07').calories_kcal).toBe(0);
    });

    it('Ponte 2 (Finanze): crea spesa/entrata in finance_transactions e supporta Annulla', async () => {
      const col = createCollection({
        name: 'Abbonamenti & Servizi',
        domain: 'finance',
        schema_fields: [
          { key: 'prezzo', label: 'Prezzo', type: 'number', unit: '€', summaryMetric: true },
          { key: 'categoria', label: 'Categoria', type: 'text' },
        ],
        bridge_config: {
          type: 'create_finance_transaction',
          default_type: 'expense',
          default_category: 'Software & Abbonamenti',
          mapping: { amount: 'prezzo', category: 'categoria' },
        },
      });
      const item = await createCollectionItem(col.id, {
        title: 'Supabase Pro',
        data: { prezzo: 25, categoria: 'Hosting & Cloud' },
      });

      const res = await logCollectionUsage({ collectionId: col.id, item, logDate: '2026-12-07' });
      const txs = store.getAll('finance_transactions');
      expect(txs).toHaveLength(1);
      expect(txs[0].amount).toBe(25);
      expect(txs[0].category).toBe('Hosting & Cloud');
      expect(txs[0].type).toBe('expense');

      await undoCollectionLogActions([res.undoToken]);
      expect(store.getAll('finance_transactions')).toHaveLength(0);
    });

    it('Ponte 3 (Agenda): crea to-do o appuntamento dalla data/titolo del record', async () => {
      const autoCol = createCollection({
        name: 'Manutenzione Auto',
        domain: 'auto',
        schema_fields: [
          { key: 'prossima_data', label: 'Prossima Scadenza', type: 'date' },
          { key: 'officina', label: 'Officina', type: 'text' },
          { key: 'note', label: 'Note', type: 'text' },
        ],
        bridge_config: {
          type: 'create_todo_or_appointment',
          mode: 'appointment',
          mapping: { date: 'prossima_data', location: 'officina', notes: 'note' },
        },
      });
      const item = await createCollectionItem(autoCol.id, {
        title: 'Tagliando Golf',
        data: { prossima_data: '2027-03-15', officina: 'Officina Bianchi', note: 'Cambio olio e filtri' },
      });

      await logCollectionUsage({ collectionId: autoCol.id, item, logDate: '2026-12-07' });
      const appts = store.getAll('appointments');
      expect(appts).toHaveLength(1);
      expect(appts[0].title).toBe('Tagliando Golf');
      expect(appts[0].location).toBe('Officina Bianchi');
      expect(appts[0].start_time).toMatch(/^2027-03-15/);

      // Variante mode = 'todo'
      const todoCol = createCollection({
        name: 'Visite Mediche',
        domain: 'personal',
        schema_fields: [
          { key: 'scadenza', label: 'Scadenza', type: 'date' },
          { key: 'priorita', label: 'Priorità', type: 'text' },
        ],
        bridge_config: {
          type: 'create_todo_or_appointment',
          mode: 'todo',
          mapping: { date: 'scadenza', priority: 'priorita' },
        },
      });
      const visit = await createCollectionItem(todoCol.id, {
        title: 'Prenotare dentista',
        data: { scadenza: '2027-01-20', priorita: 'alta' },
      });
      await logCollectionUsage({ collectionId: todoCol.id, item: visit });
      const todos = store.getAll('todos');
      expect(todos).toHaveLength(1);
      expect(todos[0].title).toBe('Prenotare dentista');
      expect(todos[0].priority).toBe('alta');
    });
  });

  // -------------------------------------------------------------------------
  // 5. FLUSSO WAITING COMPLETO (APPROVE / REJECT / BATCH CODA NOTE)
  // -------------------------------------------------------------------------
  describe('5. Coda persistente Waiting: approvazione, rifiuto e integrazione coda note batch', () => {
    it('gestisce batch_extraction, emergent_collection e rule_suggestion solo dopo approvazione esplicita', async () => {
      const n1 = store.addQueuedNote('Speso 42€ benzina', 'web');
      const n2 = store.addQueuedNote('Chiamare commercialista domani', 'web');

      const wBatch = enqueueBatchResultToWaiting({
        summary: '1 → finanze, 2 → to-do',
        noteIds: [n1.id, n2.id],
        notesCount: 2,
        finance_transactions: [{ type: 'expense', amount: 42, description: 'Benzina', category: 'Trasporti', date: '2026-12-07' }],
        todos: [{ title: 'Chiamare commercialista', priority: 'alta' }],
      });

      expect(store.getQueuedNotes()).toHaveLength(0);
      expect(getPendingWaitingCount()).toBe(1);
      // Ancora nulla scritto in finanze/to-do prima dell'approvazione!
      expect(store.getAll('finance_transactions')).toHaveLength(0);
      expect(store.getAll('todos')).toHaveLength(0);

      await approveWaitingItem(wBatch.id);
      expect(store.getAll('finance_transactions')).toHaveLength(1);
      expect(store.getAll('todos')).toHaveLength(1);
      expect(listWaitingItems({ status: 'approved' })).toHaveLength(1);

      // Suggerimento nuova raccolta -> se rifiutato non viene creata alcuna raccolta
      const wEmergent = createWaitingItem({
        kind: 'emergent_collection',
        title: 'Crea raccolta Libri',
        payload: { collectionConfig: { name: 'Libri', domain: 'hobby', schema_fields: [{ key: 'autore', label: 'Autore', type: 'text' }] } },
      });
      rejectWaitingItem(wEmergent.id);
      expect(store.getAll('brain_collections')).toHaveLength(0);

      // Suggerimento regola -> approvato salva fatto attivo
      const wRule = createWaitingItem({
        kind: 'rule_suggestion',
        title: 'Nuova regola dieta',
        payload: { rule: { subject: 'Io', fact_key: 'proteine_minime', fact_value: '160g/giorno', category: 'rule' } },
      });
      await approveWaitingItem(wRule.id);
      expect(store.getActiveFacts('Io').some(f => f.fact_key === 'proteine_minime')).toBe(true);
    });
  });

  // -------------------------------------------------------------------------
  // 6. MINI-BI & INTEGRAZIONE RAG RISPETTANDO live_data_permissions
  // -------------------------------------------------------------------------
  describe('6. Mini-BI deterministico e Integrazione RAG nel rispetto della privacy', () => {
    it('calcola KPI Mini-BI (totale, top usati, medie/somme, tag)', async () => {
      const col = createFoodCollection();
      await createCollectionItem(col.id, { title: 'Avena', data: { calories_kcal: 380, protein_g: 14 }, tags: ['colazione'], usage_count: 12 });
      await createCollectionItem(col.id, { title: 'Pollo', data: { calories_kcal: 110, protein_g: 23 }, tags: ['pranzo', 'proteine'], usage_count: 25 });
      await createCollectionItem(col.id, { title: 'Riso', data: { calories_kcal: 350, protein_g: 8 }, tags: ['pranzo'], usage_count: 0 });

      const summary = computeCollectionSummary(col, store.getAll('brain_collection_items'));
      expect(summary.totalCount).toBe(3);
      expect(summary.totalUsage).toBe(37);
      expect(summary.topUsed[0].title).toBe('Pollo');
      expect(summary.numericMetrics.find(m => m.key === 'calories_kcal').avg).toBe(280);
      expect(summary.topTags[0]).toEqual({ tag: 'pranzo', count: 2 });
    });

    it('include le raccolte pertinenti in askRag e rispetta live_data_permissions (zero leak su finance disattivato)', async () => {
      const foodCol = createFoodCollection();
      await createCollectionItem(foodCol.id, {
        title: 'Quinoa Biologica',
        data: { calories_kcal: 368, protein_g: 14, carbs_g: 64, fat_g: 6 },
      });
      const finCol = createCollection({
        name: 'Conti Segreti',
        domain: 'finance',
        schema_fields: [{ key: 'saldo', label: 'Saldo', type: 'number', unit: '€' }],
      });
      await createCollectionItem(finCol.id, {
        title: 'Conto Quinoa Risparmio',
        data: { saldo: 99999 },
      });

      let capturedSystem = '';
      const res = await askRag({
        question: 'Quante calorie e proteine ha la Quinoa Biologica?',
        deps: {
          getProfile: async () => ({
            live_data_permissions: { body: true, todos_calendar: true, clients: false, finances: false },
          }),
          embed: async () => null,
          searchChunks: async () => [],
          getFacts: async () => [],
          getGraph: async () => ({ nodes: [], edges: [] }),
          searchCollections: async ({ text, permissions, limit }) => searchCollectionItemsLocal(
            store.getAll('brain_collections'),
            store.getAll('brain_collection_items'),
            { text, permissions, limit },
          ),
          getLiveData: async () => ({}),
          generate: async ({ system }) => {
            capturedSystem = system;
            return {
              data: { answer: 'La Quinoa Biologica ha 368 kcal e 14 g di proteine.', used_sources: ['C1'], suggested_rule: null },
              model: 'test-model',
              provider: 'test',
            };
          },
        },
        cacheEnabled: false,
      });

      expect(capturedSystem).toContain('Quinoa Biologica');
      expect(capturedSystem).toContain('368 kcal');
      expect(capturedSystem).not.toContain('99999');
      expect(capturedSystem).not.toContain('Conto Quinoa Risparmio');
      expect(res.sources).toHaveLength(1);
      expect(res.sources[0].type).toBe('collection_item');
    });

    it('rag-server interroga `search_collection_items_hybrid` rispettando i permessi privacy sul cloud', async () => {
      const fake = createFakeCloud();
      const { data } = await fake.browser().auth.signUp({ email: 'rag@example.com', password: 'password123' });
      const userId = data.user.id;
      const svc = fake.service();

      const { data: colRows } = await svc.from('brain_collections').insert({
        user_id: userId,
        slug: 'alimenti',
        name: 'Alimenti',
        domain: 'body',
        lookup_enabled: true,
        schema_fields: [{ key: 'calories_kcal', label: 'Calorie', type: 'number', unit: 'kcal' }],
      }).select();
      await svc.from('brain_collection_items').insert({
        user_id: userId,
        collection_id: colRows[0].id,
        title: 'Mandorle Tostate',
        data: { calories_kcal: 579 },
        search_text: 'Mandorle Tostate frutta secca 579',
        usage_count: 8,
      });

      const fetchMock = vi.fn(async (url, init) => {
        if (String(url).includes('/models')) {
          return new Response(JSON.stringify({ data: [{ id: 'gpt-4.1-mini' }] }), { status: 200 });
        }
        if (String(url).includes('/embeddings')) {
          return new Response(JSON.stringify({ data: [{ embedding: Array(768).fill(0.01) }] }), { status: 200 });
        }
        const body = JSON.parse(init.body);
        const sys = body.messages?.[0]?.content || '';
        expect(sys).toContain('Mandorle Tostate');
        expect(sys).toContain('579 kcal');
        return new Response(JSON.stringify({
          choices: [{ message: { content: JSON.stringify({ answer: '579 kcal per 100g.', used_sources: ['C1'], suggested_rule: null }) } }],
          usage: { prompt_tokens: 100, completion_tokens: 20 },
        }), { status: 200 });
      });

      const res = await askPersonalRagServer({
        client: svc,
        userId,
        env: { OPENAI_API_KEY: 'test-key', OPENAI_MODEL: 'gpt-4.1-mini' },
        fetchFn: fetchMock,
        question: 'Quante calorie hanno le mandorle tostate?',
        bypassCache: true,
      });

      expect(res.answer).toContain('579');
      expect(res.context.collectionItems).toBe(1);
    });

    it('parsing input naturale riconosce virgole, +, e, unità attaccate o staccate', () => {
      const entries = parseCollectionInputEntries('250g riso basmati, 200 ml latte intero + 2 uova e 15g olio evo');
      expect(entries).toHaveLength(4);
      expect(entries[0]).toMatchObject({ name: 'riso basmati', quantity: 250, unit: 'g' });
      expect(entries[1]).toMatchObject({ name: 'latte intero', quantity: 200, unit: 'ml' });
      expect(entries[2]).toMatchObject({ name: 'uova', quantity: 2, unit: '' });
      expect(entries[3]).toMatchObject({ name: 'olio evo', quantity: 15, unit: 'g' });
    });

    it('regressione Bug 1 (MFP porzioni discrete): resolveItemBaseServing usa la porzione propria e convertUnitRatio evita moltiplicazioni 100x', () => {
      const bridge = {
        type: 'scale_and_sum_to_body',
        base_quantity: 100,
        base_unit: 'g',
        mapping: {
          calories_kcal: 'calories_kcal',
          protein_g: 'protein_g',
          carbs_g: 'carbs_g',
          fat_g: 'fat_g',
          base_unit_field: 'serving_label',
        },
      };
      const item = {
        title: 'Yogurt Greco',
        data: { serving_label: '1 barattolo', calories_kcal: 105, protein_g: 15, carbs_g: 6, fat_g: 2 },
      };

      expect(resolveItemBaseServing(item, bridge)).toEqual({ quantity: 1, unit: 'barattolo' });
      // Anche se venisse passato erroneamente "100 g" contro base "1 barattolo", non deve mai moltiplicare 100x
      expect(convertUnitRatio(100, 'g', 1, 'barattolo')).toBe(1);
      const scaled = computeScaleAndSumValues(item, 100, 'g', bridge);
      expect(scaled.calories_kcal).toBe(105);
      // Con 2 barattoli scala normalmente a 2x
      expect(computeScaleAndSumValues(item, 2, 'barattolo', bridge).calories_kcal).toBe(210);
    });

    it('regressione Bug 2 (Cloud tag filter): listCollectionItems filtra per tag lato server PRIMA della paginazione', async () => {
      const fake = createFakeCloud();
      const { data } = await fake.browser().auth.signUp({ email: 'tagfilter@example.com', password: 'password123' });
      await cloud.start(fake.browser(), data.user.id);

      const col = createFoodCollection();
      await cloud.flush();

      // Inserisce 25 righe senza tag "proteico" e 3 righe con tag "proteico" in coda (oltre pageSize=10)
      const rows = [
        ...Array.from({ length: 25 }, (_, i) => ({
          title: `Alimento Base ${i + 1}`,
          data: { calories_kcal: 100 },
          search_text: `Alimento Base ${i + 1}`,
          tags: ['base'],
          usage_count: 10,
        })),
        ...Array.from({ length: 3 }, (_, i) => ({
          title: `Pollo Proteico ${i + 1}`,
          data: { calories_kcal: 165 },
          search_text: `Pollo Proteico ${i + 1}`,
          tags: ['proteico'],
          usage_count: 1,
        })),
      ];
      const svc = fake.service();
      await svc.from('brain_collection_items').insert(
        rows.map(r => ({ ...r, user_id: data.user.id, collection_id: col.id, is_deleted: false })),
      );

      const page1 = await listCollectionItems(col.id, { tag: 'proteico', page: 1, pageSize: 10 });
      expect(page1.items).toHaveLength(3);
      expect(page1.total).toBe(3);
      expect(page1.items.every(it => it.tags.includes('proteico'))).toBe(true);
    });
  });
});
