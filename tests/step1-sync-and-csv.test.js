// tests/step1-sync-and-csv.test.js
// Regressioni Step 1 (Gestionale Deterministico):
// 1. Enum normalization in cloud.toRow() (clients.type 'individual' -> 'person') + sync senza rigetti
// 2. normalizeTradingItem non inventa sale_date = oggi quando manca
// 3. CSV Compravendita: date seriali Excel, articoli in_stock senza prezzo acquisto (0 €), rollback per batchId

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { store } from '../src/services/store.js';
import { cloud, toRow } from '../src/services/cloud.js';
import { normalizeTradingItem } from '../src/services/finances.js';
import {
  parseCsv,
  parseDateValue,
  analyzeRows,
  buildImportPlan,
  buildWizardPlan,
  commitImportPlan,
  rollbackImportBatch,
} from '../src/utils/csv-importer.js';
import { createFakeCloud } from './helpers/fake-supabase.js';

describe('Step 1 — Sync difensivo, Compravendita CSV & Rollback', () => {
  let fake;
  beforeEach(() => {
    store.clearAll();
    fake = createFakeCloud();
  });
  afterEach(() => {
    cloud.stop();
  });

  it('normalizza clients.type "individual" -> "person" in toRow() e sincronizza senza rigetti CHECK su Supabase', async () => {
    const row = toRow('clients', { id: 'c1', type: 'individual', company_name: 'Niolab studio' }, 'u1');
    expect(row.type).toBe('person');

    const { data } = await fake.browser().auth.signUp({ email: 'test@example.com', password: 'secret' });
    await cloud.start(fake.browser(), data.user.id);

    const created = store.create('clients', { type: 'individual', company_name: 'Serrify' });
    const linkedTodo = store.create('todos', { title: 'Follow-up Serrify', client_id: created.id, priority: 'alta' });
    await cloud.flush();

    expect(cloud.getStatus().failedRows).toBe(0);
    expect(fake.tables.clients.find(r => r.id === created.id)?.type).toBe('person');
    expect(fake.tables.todos.find(r => r.id === linkedTodo.id)?.client_id).toBe(created.id);
  });

  it('normalizeTradingItem non inventa sale_date = oggi quando manca', () => {
    const soldNoDate = normalizeTradingItem({
      title: 'iPhone 13',
      purchase_price: 250,
      sale_price: 380,
      status: 'sold',
    });
    expect(soldNoDate.sale_date).toBeNull();
    expect(soldNoDate.net_profit).toBe(130);

    const soldWithDate = normalizeTradingItem({
      title: 'iPad Mini',
      purchase_price: 200,
      sale_price: 310,
      sale_date: '2025-11-12',
    });
    expect(soldWithDate.sale_date).toBe('2025-11-12');
  });

  it('parseDateValue riconosce i seriali numerici Excel', () => {
    // 45634 = 2024-12-08
    expect(parseDateValue(45634)).toBe('2024-12-08');
    expect(parseDateValue('45634')).toBe('2024-12-08');
    expect(parseDateValue('15/03/2025')).toBe('2025-03-15');
  });

  it('CSV Compravendita importa anche articoli in vendita senza prezzo acquisto, preserva sale_date e supporta rollback batch', () => {
    const csv = [
      'Oggetto;Prezzo Acquisto;Prezzo Vendita;Data Acquisto;Data Vendita;Piattaforma;Stato',
      'Nikon F3;120;210;10/01/2025;22/02/2025;eBay;Venduto',
      'Giacca Vintage;; ;05/03/2025;;Vinted;In Vendita',
      'Obiettivo 50mm;45;90;01/02/2025;;Subito;Venduto',
    ].join('\n');

    const { table, detection } = analyzeRows(parseCsv(csv));
    expect(detection.template).toBe('trading');
    const plan = buildImportPlan(table, detection.template, detection.mapping);

    expect(plan.errors).toHaveLength(0);
    expect(plan.records).toHaveLength(3);

    const nikon = plan.records.find(r => r.title === 'Nikon F3');
    expect(nikon.purchase_date).toBe('2025-01-10');
    expect(nikon.sale_date).toBe('2025-02-22');
    expect(nikon.status).toBe('sold');

    const giacca = plan.records.find(r => r.title === 'Giacca Vintage');
    expect(giacca.purchase_price).toBe(0);
    expect(giacca.sale_price).toBeNull();
    expect(giacca.sale_date).toBeNull();
    expect(giacca.status).toBe('in_stock');

    const lens = plan.records.find(r => r.title === 'Obiettivo 50mm');
    expect(lens.sale_date).toBeNull(); // NON inventata la data odierna!

    const res = commitImportPlan(plan, store);
    expect(res.imported).toBe(3);
    expect(res.batchId).toBeTruthy();
    expect(store.getAll('trading_items')).toHaveLength(3);

    const rb = rollbackImportBatch(res.batchId, 'trading_items', store);
    expect(rb.rolledBack).toBe(3);
    expect(store.getAll('trading_items')).toHaveLength(0);
    expect(store.getAllTrash().filter(t => t.collection === 'trading_items')).toHaveLength(3);
  });

  it('sincronizza Progetti e collegamento todos.project_id senza errori su Supabase', async () => {
    const { data } = await fake.browser().auth.signUp({ email: 'proj@example.com', password: 'secret' });
    await cloud.start(fake.browser(), data.user.id);

    const proj = store.create('projects', { name: 'Niolab studio', status: 'active', category: 'personale' });
    const todo = store.create('todos', { title: 'Pubblica video', project_id: proj.id, priority: 'alta' });
    await cloud.flush();

    expect(cloud.getStatus().failedRows).toBe(0);
    expect(fake.tables.projects.find(r => r.id === proj.id)?.name).toBe('Niolab studio');
    expect(fake.tables.todos.find(r => r.id === todo.id)?.project_id).toBe(proj.id);
  });

  it('CSV adattivo preserva colonne extra non mappate e supporta colonne Compravendita estese nel wizard', () => {
    const csv = [
      'Nome;Costo;Ricavo;VendutoIl;Canale;Colore',
      'Borsa Vintage;30;75;14/04/2025;Vinted;Marrone',
    ].join('\n');
    const { table } = analyzeRows(parseCsv(csv));
    const plan = buildWizardPlan(table, {
      description: 0,
      amount: 1,
      sale_price: 2,
      sale_date: 3,
      platform: 4,
      date: null,
      type: null,
    }, { destination: 'trading' });

    expect(plan.errors).toHaveLength(0);
    expect(plan.records).toHaveLength(1);
    expect(plan.records[0].sale_price).toBe(75);
    expect(plan.records[0].sale_date).toBe('2025-04-14');
    expect(plan.records[0].platform).toBe('Vinted');
    expect(plan.records[0].extra_columns).toEqual({ Colore: 'Marrone' });
  });
});
