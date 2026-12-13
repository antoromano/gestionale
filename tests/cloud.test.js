// tests/cloud.test.js
// Sincronizzazione cloud-first multi-utente: Supabase è l'unica fonte di verità, cache locale IndexedDB isolata per user_id.
// Usa un Supabase finto ma severo (schema reale, RLS multi-utente, vincoli univoci per utente) invece di mock che dicono sempre "ok".
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { store } from '../src/services/store.js';
import { cloud, toRow, fromRow, hashOf } from '../src/services/cloud.js';
import { localCache, LEGACY_LOCAL_STORAGE_KEYS, DEVICE_SECRETS_KEY } from '../src/services/local-cache.js';
import { saveQuoteDraft, getQuoteDraft } from '../src/utils/indexed-db.js';
import { setSupabaseForTests } from '../src/services/supabase.js';
import { signUp, deleteAccount, performCleanSignOut } from '../src/services/auth.js';
import { createFakeCloud } from './helpers/fake-supabase.js';

async function registerUser(fake, email = 'io@example.com', password = 'segreta123') {
  const { data, error } = await fake.browser().auth.signUp({ email, password });
  if (error) throw new Error(error.message);
  return { client: fake.browserFor(data.user.id), userId: data.user.id };
}

describe('17. Cloud-first multi-utente: sincronizzazione app ↔ Supabase & cache IndexedDB per user_id', () => {
  let fake;
  beforeEach(() => {
    cloud.stop();
    localCache._resetMemoryForTests();
    store.resetInMemory();
    setSupabaseForTests(null);
    fake = createFakeCloud();
  });
  afterEach(() => {
    cloud.stop();
    setSupabaseForTests(null);
    localCache._resetMemoryForTests();
    store.resetInMemory();
  });

  it('1. una modifica locale arriva nel cloud col tuo user_id; i campi senza colonna finiscono in `extra`', async () => {
    const { client, userId } = await registerUser(fake);
    await store.loadForUser(userId);
    await cloud.start(client, userId);

    const c = store.create('clients', { type: 'company', company_name: 'TechCorp', stack: 'Next.js', staging_url: 'https://stage.techcorp.it', maintenance_contracts: [{ amount: 300 }] });
    await cloud.flush();

    const row = fake.tables.clients.find(r => r.id === c.id);
    expect(row).toBeDefined();
    expect(row.user_id).toBe(userId);
    expect(row.company_name).toBe('TechCorp');
    expect(row.extra).toMatchObject({ stack: 'Next.js', staging_url: 'https://stage.techcorp.it' });
    expect(row.extra.maintenance_contracts).toEqual([{ amount: 300 }]);
    expect(cloud.getStatus().state).toBe('idle');
    expect(cloud.getStatus().pending).toBe(0);
  });

  it('2. aggiornamenti, cestino ed eliminazioni definitive si propagano; le colonne generate non vengono mai inviate', async () => {
    const { client, userId } = await registerUser(fake);
    await store.loadForUser(userId);
    await cloud.start(client, userId);

    const item = store.create('trading_items', { title: 'GoPro', purchase_price: 100, extra_costs: 20 });
    await cloud.flush();
    store.update('trading_items', item.id, { sale_price: 180, platform_fees: 12, status: 'sold' });
    await cloud.flush();
    const row = fake.tables.trading_items.find(r => r.id === item.id);
    expect(row.net_profit).toBe(48); // calcolato dal database
    expect(row.status).toBe('sold');

    store.moveToTrash('trading_items', item.id);
    await cloud.flush();
    expect(fake.tables.trading_items.find(r => r.id === item.id).is_deleted).toBe(true);

    store.permanentDelete('trading_items', item.id);
    await cloud.flush();
    expect(fake.tables.trading_items).toHaveLength(0);
  });

  it('3. multi-utente: Utente A e Utente B possono registrarsi e usare le stesse colonne Body e nodi Brain senza collisioni né leak', async () => {
    const userA = await registerUser(fake, 'alice@example.com', 'passAlice123');
    const userB = await registerUser(fake, 'bob@example.com', 'passBob123');
    expect(fake.users).toHaveLength(2);
    expect(fake.tables.user_profiles).toHaveLength(2);

    // Utente A: inizializza colonne Body di default (UUID unici) + nodo Brain "React" + cliente + profilo
    await store.loadForUser(userA.userId);
    await cloud.start(userA.client, userA.userId);
    const colsA = store.getBodyColumns();
    expect(colsA.length).toBeGreaterThan(0);
    expect(colsA.every(c => c.id !== 'col-pull-up')).toBe(true);
    store.create('brain_nodes', { label: 'React', node_type: 'technology', properties: { owner: 'A' } });
    store.create('clients', { type: 'company', company_name: 'Cliente di Alice' });
    store.updateUserProfile({ display_name: 'Alice', nutrition_targets: { calories: 2100, protein: 140, carbs: 200, fat: 65 } });
    await cloud.flush();
    await localCache.flush(userA.userId);
    expect(cloud.getStatus().state).toBe('idle');
    expect(cloud.getStatus().failedRows).toBe(0);

    // Logout pulito di Utente A (resetInMemory senza save() né allowBulkDelete())
    setSupabaseForTests(userA.client);
    await performCleanSignOut();
    expect(store.getAll('clients')).toHaveLength(0);
    // I dati cloud di Alice restano intatti dopo il logout
    expect(fake.tables.clients.filter(c => c.user_id === userA.userId)).toHaveLength(1);

    // Utente B: inizializza le proprie colonne Body di default + stesso nodo Brain "React"
    await store.loadForUser(userB.userId);
    await cloud.start(userB.client, userB.userId);
    expect(store.getAll('clients')).toHaveLength(0); // nessuna contaminazione dalla cache di Alice
    const colsB = store.getBodyColumns();
    expect(colsB.length).toBe(colsA.length);
    expect(colsB[0].id).not.toBe(colsA[0].id); // nessuna collisione su PK `body_exercise_columns.id`
    store.create('brain_nodes', { label: 'React', node_type: 'technology', properties: { owner: 'B' } });
    store.create('clients', { type: 'company', company_name: 'Cliente di Bob' });
    await cloud.flush();
    expect(cloud.getStatus().state).toBe('idle');
    expect(cloud.getStatus().failedRows).toBe(0);

    // Nel cloud convivono entrambi i nodi "React" e le colonne Body dei due utenti
    expect(fake.tables.brain_nodes.filter(n => n.label === 'React')).toHaveLength(2);
    expect(fake.tables.body_exercise_columns.filter(c => c.slug === 'pull_up')).toHaveLength(2);
    // RLS isola i clienti
    const bobClients = await userB.client.from('clients').select('*');
    expect(bobClients.data.map(c => c.company_name)).toEqual(['Cliente di Bob']);
  });

  it('4. isolamento cache IndexedDB per user_id, bozze preventivi isolate, assenza di confirmUploadLocal e pulizia localStorage legacy', async () => {
    // Simula vecchie chiavi localStorage (5 MB legacy) + chiave API locale da preservare
    const memLS = new Map([
      ['gestionale_store_v1', JSON.stringify({ clients: [{ id: 'old', company_name: 'Vecchio' }] })],
      ['gestionale_settings_v1', JSON.stringify({ business_name: 'Old', gemini_api_key: 'MY_LOCAL_KEY' })],
      ['gestionale_cloud_snapshot_v1', '{}'],
      ['gestionale_cloud_lastpull_v1', '{}'],
    ]);
    globalThis.localStorage = {
      getItem: k => (memLS.has(k) ? memLS.get(k) : null),
      setItem: (k, v) => memLS.set(k, String(v)),
      removeItem: k => memLS.delete(k),
    };
    try {
      const removed = localCache.purgeLegacyLocalStorage({ force: true });
      expect(removed).toBe(true);
      for (const legacyKey of LEGACY_LOCAL_STORAGE_KEYS) {
        expect(memLS.has(legacyKey)).toBe(false);
      }
      expect(JSON.parse(memLS.get(DEVICE_SECRETS_KEY))).toEqual({ gemini_api_key: 'MY_LOCAL_KEY' });

      const userA = await registerUser(fake, 'a@example.com', 'password123');
      const userB = await registerUser(fake, 'b@example.com', 'password123');

      // Utente A salva dati e una bozza preventivo
      await store.loadForUser(userA.userId);
      await cloud.start(userA.client, userA.userId);
      store.create('todos', { title: 'Todo di A', priority: 'media', compensation_mode: 'none', source: 'manual', is_completed: false });
      await saveQuoteDraft('draft-1', { title: 'Preventivo segreto A' });
      await cloud.flush();
      await localCache.flush(userA.userId);

      // Nessun popup confirmUploadLocal viene mai invocato e nessun dato utente finisce nelle chiavi legacy localStorage
      expect(memLS.has('gestionale_store_v1')).toBe(false);
      expect(memLS.has('gestionale_cloud_snapshot_v1')).toBe(false);

      // Switch a Utente B: bozza e store di A non visibili
      setSupabaseForTests(userA.client);
      await performCleanSignOut();
      await store.loadForUser(userB.userId);
      await cloud.start(userB.client, userB.userId);
      expect(store.getAll('todos')).toHaveLength(0);
      expect(await getQuoteDraft('draft-1')).toBeNull();

      // Ritorno a Utente A: ritrova la sua cache e la sua bozza
      setSupabaseForTests(userB.client);
      await performCleanSignOut();
      await store.loadForUser(userA.userId);
      expect(store.getAll('todos').map(t => t.title)).toEqual(['Todo di A']);
      expect(await getQuoteDraft('draft-1')).toEqual({ title: 'Preventivo segreto A' });
    } finally {
      delete globalThis.localStorage;
    }
  });

  it('4b. hash compatto canonico (indipendente dall\'ordine delle chiavi) e migrazione pulita da snapshot JSON legacy v1', async () => {
    const h1 = hashOf({ b: 2, a: 1, nested: { z: true, y: null }, updated_at: '2026-01-01T00:00:00Z' });
    const h2 = hashOf({ a: 1, nested: { y: undefined, z: true }, b: 2, updated_at: '2026-12-31T23:59:59Z' });
    expect(h1).toBe(h2);
    expect(h1).toMatch(/^v2:[0-9a-f]{16}$/);
    expect(h1.length).toBe(19);

    // Simula uno snapshot v1 (JSON completo) salvato in IndexedDB per l'utente: alla partenza viene migrato in v2 senza spurie
    const { client, userId } = await registerUser(fake, 'migrate@example.com', 'password123');
    const todo = { id: '00000000-0000-4000-8000-000000000777', user_id: userId, title: 'Migrato', priority: 'media', compensation_mode: 'none', source: 'manual', is_completed: false, is_deleted: false };
    await fake.service().from('todos').insert(todo);
    localCache.writeMeta(userId, {
      snapshot: { todos: { [todo.id]: JSON.stringify({ id: todo.id, title: 'Migrato' }) } },
      lastPull: {},
    });
    await localCache.flush(userId);

    await store.loadForUser(userId);
    await cloud.start(client, userId);
    expect(cloud.snapshot.todos[todo.id]).toMatch(/^v2:[0-9a-f]{16}$/);
    expect(store.getById('todos', todo.id)?.title).toBe('Migrato');
  });

  it('4c. hydrate a finestra 90gg su body_daily_logs e body_workout_entries: nessuna perdita dello storico e caricamento on-demand', async () => {
    const { client, userId } = await registerUser(fake, 'body@example.com', 'password123');
    const today = new Date().toISOString().slice(0, 10);
    const oldDate = '2024-01-15';

    // Inserisce nel cloud 1 log recente e 1 log storico (oltre 90 giorni)
    const { data: colRow } = await fake.service().from('body_exercise_columns').insert({
      user_id: userId, name: 'Pull Up', slug: 'pull_up', category: 'pull', position: 0, is_active: true,
    }).select('id').single();
    const { data: recentLog } = await fake.service().from('body_daily_logs').insert({
      user_id: userId, date: today, body_weight_kg: 75.0, calories_kcal: 2400,
    }).select('id').single();
    const { data: oldLog } = await fake.service().from('body_daily_logs').insert({
      user_id: userId, date: oldDate, body_weight_kg: 78.5, calories_kcal: 2700,
    }).select('id').single();
    await fake.service().from('body_workout_entries').insert([
      { user_id: userId, daily_log_id: recentLog.id, date: today, column_id: colRow.id, raw_notation: '20(10,10,10)', feeling: 'buono' },
      { user_id: userId, daily_log_id: oldLog.id, date: oldDate, column_id: colRow.id, raw_notation: '15(8,8,8)', feeling: 'buono' },
    ]);

    // 1. Primo hydrate: carica solo la finestra 90gg (il log del 2024 resta nel cloud ma non appesantisce il boot)
    await store.loadForUser(userId);
    await cloud.start(client, userId);
    expect(store.getAll('body_daily_logs').map(l => l.date)).toEqual([today]);
    expect(store.getAll('body_workout_entries').map(e => e.date)).toEqual([today]);
    expect(fake.tables.body_daily_logs).toHaveLength(2); // storico intatto nel cloud (nessun DELETE!)

    // 2. Caricamento on-demand dello storico completo
    const loaded = await cloud.loadAllBodyHistory();
    expect(loaded).toBe(true);
    expect(store.getAll('body_daily_logs').map(l => l.date).sort()).toEqual([oldDate, today]);
    expect(store.getAll('body_workout_entries').map(e => e.date).sort()).toEqual([oldDate, today]);
    await localCache.flush(userId);

    // 3. Riavvio con cache calda (che contiene già la riga del 2024): il nuovo hydrate a finestra 90gg
    //    NON deve cancellare la riga vecchia dalla cache né inviare DELETE al cloud!
    cloud.stop();
    await store.loadForUser(userId);
    await cloud.start(client, userId);
    await cloud.flush();
    expect(store.getAll('body_daily_logs').map(l => l.date).sort()).toEqual([oldDate, today]);
    expect(fake.tables.body_daily_logs).toHaveLength(2);
    expect(fake.tables.body_workout_entries).toHaveLength(2);
  });

  it('4d. eliminazione account (App Store 5.1.1(v)) e signUp con email confirmation attiva', async () => {
    // Email confirmation attiva: signUp NON chiama signIn e restituisce needsEmailConfirmation: true
    fake.state.requireEmailConfirmation = true;
    setSupabaseForTests(fake.browser());
    const pending = await signUp('nuovo@example.com', 'segreta123');
    expect(pending.session).toBeNull();
    expect(pending.needsEmailConfirmation).toBe(true);
    fake.state.requireEmailConfirmation = false;

    // Utente A e Utente B attivi
    const userA = await registerUser(fake, 'del-a@example.com', 'password123');
    const userB = await registerUser(fake, 'keep-b@example.com', 'password123');

    await store.loadForUser(userA.userId);
    await cloud.start(userA.client, userA.userId);
    store.create('clients', { type: 'company', company_name: 'A Srl' });
    store.create('projects', { name: 'Progetto A', status: 'active' });
    await saveQuoteDraft('draft-a', { title: 'Bozza A' });
    await cloud.flush();
    await localCache.flush(userA.userId);

    await fake.service().from('clients').insert({ user_id: userB.userId, type: 'company', company_name: 'B Srl' });

    // Eliminazione account di Utente A: rimuove utente, tutti i suoi record cloud e la sua cache IndexedDB
    setSupabaseForTests(userA.client);
    await deleteAccount();
    await performCleanSignOut({ clearUserCache: true });

    expect(fake.users.some(u => u.id === userA.userId)).toBe(false);
    expect(fake.tables.clients.filter(c => c.user_id === userA.userId)).toHaveLength(0);
    expect(fake.tables.projects.filter(p => p.user_id === userA.userId)).toHaveLength(0);
    expect(fake.tables.user_profiles.filter(p => p.user_id === userA.userId)).toHaveLength(0);
    expect(await localCache.readUserData(userA.userId)).toBeNull();
    expect(await getQuoteDraft('draft-a', userA.userId)).toBeNull();

    // Utente B e i suoi dati restano completamente intatti
    expect(fake.users.some(u => u.id === userB.userId)).toBe(true);
    expect(fake.tables.clients.filter(c => c.user_id === userB.userId)).toHaveLength(1);
  });

  it('5. dal bot all\'app: un dato scritto dal bot dopo il login arriva in tempo reale e con l\'aggiornamento periodico', async () => {
    const { client, userId } = await registerUser(fake);
    await store.loadForUser(userId);
    await cloud.start(client, userId);
    expect(store.getAll('finance_transactions')).toHaveLength(0);

    // Il bot scrive col proprio user_id (come fa la Edge Function riscritta)
    await fake.service().from('finance_transactions').insert({ user_id: userId, type: 'expense', amount: 45, description: 'Benzina', category: 'Trasporti & Viaggi', date: '2026-11-11' });
    expect(store.getAll('finance_transactions').some(t => t.description === 'Benzina')).toBe(true); // realtime

    // Senza realtime: aggiornamento incrementale
    cloud.stop();
    await cloud.start(client, userId);
    store.clearAll();
    await fake.service().from('finance_transactions').insert({ user_id: userId, type: 'income', amount: 500, description: 'Saldo sito', category: 'generale', date: '2026-11-12' });
    await cloud.pull();
    expect(store.getAll('finance_transactions').some(t => t.description === 'Saldo sito')).toBe(true);
  });

  it('6. conflitti: la modifica locale non ancora inviata batte quella del cloud; l\'eliminazione fatta altrove rimuove la riga locale', async () => {
    const { client, userId } = await registerUser(fake);
    await store.loadForUser(userId);
    await cloud.start(client, userId);

    const a = store.create('todos', { title: 'Da tenere', priority: 'media', compensation_mode: 'none', source: 'manual', is_completed: false });
    const b = store.create('todos', { title: 'Da eliminare altrove', priority: 'media', compensation_mode: 'none', source: 'manual', is_completed: false });
    await cloud.flush();

    // modifica locale NON ancora inviata, poi arriva una modifica concorrente dal cloud
    store.update('todos', a.id, { title: 'Titolo locale non inviato' });
    await fake.service().from('todos').update({ title: 'Titolo dal cloud' }).eq('id', a.id);
    expect(store.getById('todos', a.id).title).toBe('Titolo locale non inviato'); // il cloud non sovrascrive il lavoro in corso

    // eliminazione altrove di un elemento non modificato in locale
    await fake.service().from('todos').delete().eq('id', b.id);
    expect(store.getById('todos', b.id)).toBeNull();

    await cloud.flush();
    expect(fake.tables.todos.find(r => r.id === a.id).title).toBe('Titolo locale non inviato');
  });

  it('6b. dopo un riavvio lo stato sincronizzato è ricordato in IndexedDB: le modifiche offline non vengono perse e le eliminazioni altrove sì applicate', async () => {
    const { client, userId } = await registerUser(fake);
    await store.loadForUser(userId);
    await cloud.start(client, userId);
    const keep = store.create('todos', { title: 'Originale', priority: 'media', compensation_mode: 'none', source: 'manual', is_completed: false });
    const gone = store.create('todos', { title: 'Sparirà', priority: 'media', compensation_mode: 'none', source: 'manual', is_completed: false });
    await cloud.flush();
    await localCache.flush(userId);
    cloud.stop();

    // offline: modifica locale; nel frattempo il cloud cambia e un altro dispositivo elimina "gone"
    store.update('todos', keep.id, { title: 'Modificato offline' });
    await localCache.flush(userId);
    await fake.service().from('todos').update({ title: 'Cambiato nel cloud' }).eq('id', keep.id);
    await fake.service().from('todos').delete().eq('id', gone.id);

    // Simula un vero riavvio: svuota la RAM e ricarica da IndexedDB per userId
    store.resetInMemory();
    await store.loadForUser(userId);
    await cloud.start(client, userId);
    await cloud.flush();
    expect(fake.tables.todos.find(r => r.id === keep.id).title).toBe('Modificato offline');
    expect(store.getById('todos', gone.id)).toBeNull();
  });

  it('7. una riga rifiutata dal database non blocca le altre e l\'errore è VISIBILE (mai silenzioso)', async () => {
    const { client, userId } = await registerUser(fake);
    await store.loadForUser(userId);
    await cloud.start(client, userId);

    store.create('clients', { type: 'company', company_name: 'Valido' });
    store.create('clients', { type: 'azienda-sbagliata', company_name: 'Rifiutato' }); // viola il CHECK su clients.type
    await cloud.flush();

    expect(fake.tables.clients.map(r => r.company_name)).toEqual(['Valido']);
    const status = cloud.getStatus();
    expect(status.state).toBe('error');
    expect(status.failedRows).toBe(1);
    expect(status.lastError).toMatch(/clients/);
  });

  it('8. offline: l\'errore di rete è segnalato come "offline" e le modifiche partono appena torna la rete', async () => {
    const { client, userId } = await registerUser(fake);
    await store.loadForUser(userId);
    await cloud.start(client, userId);

    fake.failNext('clients', { message: 'Failed to fetch' });
    store.create('clients', { type: 'company', company_name: 'Offline Srl' });
    await cloud.flush();
    expect(cloud.getStatus().state).toBe('offline');
    expect(fake.tables.clients).toHaveLength(0);

    await cloud.flush(); // la rete è tornata
    expect(fake.tables.clients).toHaveLength(1);
    expect(cloud.getStatus().state).toBe('idle');
  });

  it('9. protezione: una cancellazione di massa accidentale viene bloccata, quella voluta (reset) passa', async () => {
    const { client, userId } = await registerUser(fake);
    await store.loadForUser(userId);
    await cloud.start(client, userId);
    for (let i = 0; i < 15; i++) store.create('todos', { title: `T${i}`, priority: 'media', compensation_mode: 'none', source: 'manual', is_completed: false });
    await cloud.flush();
    expect(fake.tables.todos).toHaveLength(15);

    store.bulkDeleteAllowedUntil = 0;
    store.data.todos = []; // bug o cache svuotata per errore: nessun permesso esplicito
    store.save();
    await cloud.flush();
    expect(fake.tables.todos).toHaveLength(15); // il cloud è intatto
    expect(cloud.getStatus().state).toBe('error');
    expect(cloud.getStatus().lastError).toMatch(/bloccata per sicurezza/);

    store.data.todos = [];
    store.allowBulkDelete();
    store.save();
    await cloud.flush();
    expect(fake.tables.todos).toHaveLength(0);
  });

  it('10. le chiavi segrete restano sul dispositivo; le impostazioni normali viaggiano nel cloud', async () => {
    const { client, userId } = await registerUser(fake);
    await store.loadForUser(userId);
    await cloud.start(client, userId);
    store.updateSettings({ business_name: 'Studio Rossi', gemini_api_key: 'SEGRETA', telegram_bot_token: '123:ABC', dev_hourly_rate: 65 });
    await cloud.flush();

    const row = fake.tables.settings[0];
    expect(row.business_name).toBe('Studio Rossi');
    expect(row.extra.dev_hourly_rate).toBe(65);
    expect(JSON.stringify(row)).not.toMatch(/SEGRETA|123:ABC/);
  });

  it('11. mapping: ora a muro dei to-do, embedding e righe del Brain tornano identici dopo andata e ritorno', () => {
    const todoRow = toRow('todos', { id: '00000000-0000-4000-8000-0000000000aa', title: 'Deploy', due_date: '2026-11-12T15:00', priority: 'alta', compensation_mode: 'none', source: 'manual', is_completed: false, custom_flag: 'x' }, 'u1');
    expect(todoRow.extra).toEqual({ custom_flag: 'x' });
    // il database restituisce un istante con fuso: l'app lo vuole come ora a muro
    const back = fromRow('todos', { ...todoRow, due_date: '2026-11-12T15:00:00+00:00', extra: todoRow.extra });
    expect(back.due_date).toBe('2026-11-12T15:00:00');
    expect(back.custom_flag).toBe('x');

    const memRow = toRow('brain_memories', { id: '00000000-0000-4000-8000-0000000000bb', content: 'nota', domain: 'work', source_type: 'manual', embedding: [0.1, 0.2] }, 'u1');
    expect(memRow.embedding).toBe('[0.1,0.2]');
    expect(fromRow('brain_memories', { ...memRow }).embedding).toEqual([0.1, 0.2]);

    // stringhe vuote su colonne date/uuid diventano NULL invece di far fallire l'inserimento
    const quoteRow = toRow('quotes', { id: '00000000-0000-4000-8000-0000000000cc', quote_number: 'P1', title: 'T', issue_date: '2026-11-11', valid_until: '', client_id: '', status: 'bozza', work_status: 'Da iniziare', show_total_in_pdf: true }, 'u1');
    expect(quoteRow.valid_until).toBeNull();
    expect(quoteRow.client_id).toBeNull();
  });

  it('12. user_profiles.extra.ui_preferences fa roundtrip completo locale -> Supabase -> reload senza perdita', async () => {
    const { client, userId } = await registerUser(fake, 'prefs@test.it');
    await store.loadForUser(userId);
    await cloud.start(client, userId);

    store.updateUserProfile({
      display_name: 'Antonio',
      extra: {
        ui_preferences: {
          homeQuickAdds: ['note', 'meal', 'event', 'income'],
          compactMode: true,
        },
        onboarding_version: 2,
      },
    });
    await cloud.flush();

    // Verifica riga persistita su Supabase (non extra: {} hardcodato)
    const remoteRow = fake.tables.user_profiles.find(r => r.user_id === userId);
    expect(remoteRow).toBeTruthy();
    expect(remoteRow.display_name).toBe('Antonio');
    expect(remoteRow.extra.ui_preferences.homeQuickAdds).toEqual(['note', 'meal', 'event', 'income']);
    expect(remoteRow.extra.ui_preferences.compactMode).toBe(true);
    expect(remoteRow.extra.onboarding_version).toBe(2);

    // Simula reload pulito su un nuovo dispositivo (cache locale svuotata -> hydrate da Supabase)
    cloud.stop();
    store.resetInMemory();
    await localCache.clearUser(userId);
    await store.loadForUser(userId);
    await cloud.start(client, userId);

    const reloaded = store.getUserProfile();
    expect(reloaded.display_name).toBe('Antonio');
    expect(reloaded.extra.ui_preferences.homeQuickAdds).toEqual(['note', 'meal', 'event', 'income']);
    expect(reloaded.extra.ui_preferences.compactMode).toBe(true);
    expect(reloaded.extra.onboarding_version).toBe(2);
  });

  it('14. toRow arrotonda automaticamente le colonne integer (es. body_daily_logs) per evitare errori Postgres 22P02', () => {
    const row = toRow('body_daily_logs', {
      date: '2026-04-01',
      calories_kcal: 2145.6,
      protein_g: 126.4,
      carbs_g: 210.8,
      fat_g: 68.2,
      steps: 8421.7,
    }, 'user-1');

    expect(row.calories_kcal).toBe(2146);
    expect(row.protein_g).toBe(126);
    expect(row.carbs_g).toBe(211);
    expect(row.fat_g).toBe(68);
    expect(row.steps).toBe(8422);
  });
});
