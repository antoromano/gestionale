import { describe, it, expect, beforeEach, vi } from 'vitest';
import { store } from '../src/services/store.js';
import { LOCAL_ONLY_SETTINGS } from '../src/services/local-cache.js';
import {
  scaleFoodMacros,
  computeRecipeTotals,
  summarizeNutritionPeriod,
  canEditCatalogItem,
  searchFoodCatalog,
  createFoodInCatalog,
  updateFoodInCatalog,
  deleteFoodInCatalog,
  addDiaryEntry,
  updateDiaryEntry,
  deleteDiaryEntry,
  saveRecipeVariant,
  importMfpCsvToNutrition,
  getEffectiveNutritionEntries,
  getEffectiveNutritionForDate,
  syncBodyDailyLogForDate,
} from '../src/services/nutrition.js';
import { lookupBarcode } from '../src/services/food-barcode.js';
import {
  getVisionByokConfig,
  saveVisionByokConfig,
  analyzeFoodPhotoByok,
  parseVisionEstimateResponse,
  VisionByokNotConfiguredError,
} from '../src/services/food-vision-byok.js';

beforeEach(() => {
  store.resetInMemory();
  store.data.food_catalog = [];
  store.data.food_diary_entries = [];
  store.data.body_daily_logs = [];
});

describe('BLOCCO P3 — Catalogo Comunitario & Permessi Admin/Utente', () => {
  it('tutti gli utenti aggiungono al catalogo condiviso, ma solo admin modifica/elimina voci pubbliche', async () => {
    const userA = { userId: 'user-a', isAdmin: false };
    const userB = { userId: 'user-b', isAdmin: false };
    const admin = { userId: 'user-admin', isAdmin: true };

    // Utente A aggiunge un alimento pubblico
    const publicFood = await createFoodInCatalog({
      name: 'Yogurt Greco 0%',
      brand: 'Fage',
      kcal_per_100: 57,
      protein_per_100: 10.3,
      carbs_per_100: 3.8,
      fat_per_100: 0.1,
      is_public: true,
    }, userA);

    // Utente B lo vede nella ricerca comunitaria
    const seenByB = await searchFoodCatalog({ query: 'yogurt' }, userB);
    expect(seenByB).toHaveLength(1);
    expect(seenByB[0].id).toBe(publicFood.id);

    // Né A né B possono modificare o eliminare l'alimento pubblico
    expect(canEditCatalogItem(publicFood, userA)).toBe(false);
    expect(canEditCatalogItem(publicFood, userB)).toBe(false);
    await expect(updateFoodInCatalog(publicFood.id, { kcal_per_100: 99 }, userA)).rejects.toThrow(/amministratore/i);
    await expect(deleteFoodInCatalog(publicFood.id, userB)).rejects.toThrow(/amministratore/i);

    // Admin PUÒ modificare ed eliminare l'alimento pubblico
    expect(canEditCatalogItem(publicFood, admin)).toBe(true);
    const edited = await updateFoodInCatalog(publicFood.id, { kcal_per_100: 54 }, admin);
    expect(edited.kcal_per_100).toBe(54);
    expect(await deleteFoodInCatalog(publicFood.id, admin)).toBe(true);
    expect(await searchFoodCatalog({ query: 'yogurt' }, userB)).toHaveLength(0);

    // Voce privata: solo il creatore A la vede e la modifica
    const privateFood = await createFoodInCatalog({
      name: 'Mix Proteico Segreto',
      kcal_per_100: 380,
      protein_per_100: 70,
      is_public: false,
    }, userA);
    expect(await searchFoodCatalog({ query: 'segreto' }, userB)).toHaveLength(0);
    expect(canEditCatalogItem(privateFood, userA)).toBe(true);
    expect(canEditCatalogItem(privateFood, userB)).toBe(false);
    const updatedPriv = await updateFoodInCatalog(privateFood.id, { kcal_per_100: 390 }, userA);
    expect(updatedPriv.kcal_per_100).toBe(390);
  });
});

describe('BLOCCO P3 — Ricette Componibili, Modifica per Log & Varianti', () => {
  it('permette di ispezionare e modificare gli ingredienti di una ricetta per il log e salvare una nuova variante', async () => {
    const userA = { userId: 'user-a', isAdmin: false };
    const userB = { userId: 'user-b', isAdmin: false };

    const recipeA = await createFoodInCatalog({
      kind: 'recipe',
      name: 'Bowl Riso e Pollo',
      is_public: true,
      ingredients: [
        { name: 'Riso basmati', quantity: 100, unit: 'g', kcal_per_100: 350, protein_per_100: 8, carbs_per_100: 78, fat_per_100: 1 },
        { name: 'Petto di pollo', quantity: 150, unit: 'g', kcal_per_100: 110, protein_per_100: 23, carbs_per_100: 0, fat_per_100: 1.2 },
      ],
    }, userA);

    // Totale ricetta A: 350 + 165 = 515 kcal, P = 8 + 34.5 = 42.5g
    expect(recipeA.kcal_per_100).toBe(515);
    expect(recipeA.protein_per_100).toBe(42.5);
    expect(recipeA.ingredients).toHaveLength(2);

    // Utente B logga la ricetta di A e poi personalizza i grammi + aggiunge olio EVO nel proprio diario
    const logged = await addDiaryEntry({
      log_date: '2026-04-10',
      food: recipeA,
      quantity: 1,
      is_recipe: true,
    }, userB);

    const modifiedIngredients = [
      { ...recipeA.ingredients[0], quantity: 120 }, // 420 kcal
      { ...recipeA.ingredients[1], quantity: 200 }, // 220 kcal
      { name: 'Olio EVO', quantity: 10, unit: 'g', kcal_per_100: 900, protein_per_100: 0, carbs_per_100: 0, fat_per_100: 100 }, // 90 kcal
    ];
    const upd = updateDiaryEntry(logged.entry.id, { recipe_ingredients: modifiedIngredients });
    expect(upd.entry.calories_kcal).toBe(730);
    expect(upd.entry.recipe_ingredients).toHaveLength(3);

    // La ricetta originale di A resta intatta nel catalogo
    expect(recipeA.kcal_per_100).toBe(515);

    // B può salvare la variante nel catalogo
    const variant = await saveRecipeVariant({
      name: 'Bowl Riso e Pollo (extra olio)',
      ingredients: modifiedIngredients,
    }, userB);
    expect(variant.kind).toBe('recipe');
    expect(variant.kcal_per_100).toBe(730);
  });
});

describe('BLOCCO P3 — Sync body_daily_logs, Annulla, Target ON/OFF & Medie Periodo', () => {
  it('sincronizza automaticamente body_daily_logs su aggiunta/modifica/eliminazione e ripristina con undo()', async () => {
    const pollo = await createFoodInCatalog({
      name: 'Petto di pollo',
      kcal_per_100: 110,
      protein_per_100: 23,
      carbs_per_100: 0,
      fat_per_100: 1.2,
    });
    expect(scaleFoodMacros(pollo, 200)).toEqual({
      calories_kcal: 220,
      protein_g: 46,
      carbs_g: 0,
      fat_g: 2.4,
    });

    const add1 = await addDiaryEntry({ log_date: '2026-04-12', food: pollo, quantity: 200 });
    let dayLog = store.getAll('body_daily_logs').find(l => l.date === '2026-04-12');
    expect(dayLog.calories_kcal).toBe(220);
    expect(dayLog.protein_g).toBe(46);

    // Aggiorna quantità a 300g -> ricalcolo automatico su body_daily_logs
    const upd = updateDiaryEntry(add1.entry.id, { quantity: 300 });
    dayLog = store.getAll('body_daily_logs').find(l => l.date === '2026-04-12');
    expect(dayLog.calories_kcal).toBe(330);
    expect(dayLog.protein_g).toBe(69);

    // Annulla modifica -> torna a 220 kcal
    upd.undo();
    dayLog = store.getAll('body_daily_logs').find(l => l.date === '2026-04-12');
    expect(dayLog.calories_kcal).toBe(220);

    // Elimina e poi Annulla eliminazione
    const del = deleteDiaryEntry(add1.entry.id);
    dayLog = store.getAll('body_daily_logs').find(l => l.date === '2026-04-12');
    expect(dayLog.calories_kcal).toBeNull();

    del.undo();
    dayLog = store.getAll('body_daily_logs').find(l => l.date === '2026-04-12');
    expect(dayLog.calories_kcal).toBe(220);
  });

  it('gestisce Target nutrizionali ON/OFF preservando i valori e calcola medie settimanali/mensili sui giorni tracciati', () => {
    expect(store.getUserProfile().nutrition_targets.enabled).toBe(true);
    store.updateUserProfile({ nutrition_targets: { enabled: false, calories: 2500 } });
    const afterOff = store.getUserProfile().nutrition_targets;
    expect(afterOff.enabled).toBe(false);
    expect(afterOff.calories).toBe(2500);
    expect(afterOff.protein).toBe(150);

    const summary = summarizeNutritionPeriod([
      { log_date: '2026-04-06', calories_kcal: 2000, protein_g: 140, carbs_g: 200, fat_g: 60 },
      { log_date: '2026-04-06', calories_kcal: 400, protein_g: 30, carbs_g: 40, fat_g: 10 },
      { log_date: '2026-04-08', calories_kcal: 1800, protein_g: 130, carbs_g: 180, fat_g: 50 },
      // Fuori settimana
      { log_date: '2026-04-20', calories_kcal: 3000, protein_g: 200, carbs_g: 300, fat_g: 90 },
    ], '2026-04-06', '2026-04-12');

    // 2 giorni tracciati nella settimana: 2400 + 1800 = 4200 -> media 2100 kcal/gg
    expect(summary.trackedDays).toBe(2);
    expect(summary.totalCalories).toBe(4200);
    expect(summary.avgCalories).toBe(2100);
    expect(summary.avgProtein).toBe(150);
    expect(summary.avgCarbs).toBe(210);
    expect(summary.avgFat).toBe(60);
  });
});

describe('BLOCCO P3 — Import CSV MyFitnessPal, Barcode Open Food Facts & Vision BYOK', () => {
  it('importa CSV MyFitnessPal deduplicando nuovi cibi nel catalogo condiviso e aggiornando diario e body_daily_logs', async () => {
    const csv = [
      'Data;Alimento;Marca;Quantità;Unità;Calorie;Proteine;Carboidrati;Grassi',
      '2026-04-01;Fiocchi d\'avena;Quaker;80;g;298;10.8;48;5.6',
      '2026-04-01;Petto di pollo;Bio;200;g;220;46;0;2.4',
      '2026-04-02;Fiocchi d\'avena;Quaker;100;g;373;13.5;60;7',
    ].join('\n');

    const res = await importMfpCsvToNutrition(csv);
    expect(res.importedEntries).toBe(3);
    expect(res.addedCatalogFoods).toBe(2); // Fiocchi d'avena deduplicato!
    expect(res.updatedDates).toEqual(['2026-04-01', '2026-04-02']);

    const day1 = store.getAll('body_daily_logs').find(l => l.date === '2026-04-01');
    expect(day1.calories_kcal).toBe(518);
    expect(day1.protein_g).toBe(57);

    const day2 = store.getAll('body_daily_logs').find(l => l.date === '2026-04-02');
    expect(day2.calories_kcal).toBe(373);
  });

  it('mostra lo storico di body_daily_logs se food_diary_entries è vuoto e importa Nutrition-Summary MFP senza sporcare il catalogo', async () => {
    store.upsertBodyDailyLog({
      date: '2024-11-10',
      calories_kcal: 2350,
      protein_g: 160,
      carbs_g: 260,
      fat_g: 72,
    });

    // syncBodyDailyLogForDate senza clearIfEmpty non cancella lo storico esistente
    syncBodyDailyLogForDate('2024-11-10');
    const dayHist = getEffectiveNutritionForDate('2024-11-10');
    expect(dayHist).toHaveLength(1);
    expect(dayHist[0].is_historical_log).toBe(true);
    expect(dayHist[0].calories_kcal).toBe(2350);

    const rangeHist = getEffectiveNutritionEntries('2024-11-01', '2024-11-30');
    expect(summarizeNutritionPeriod(rangeHist, '2024-11-01', '2024-11-30').avgCalories).toBe(2350);

    // Import Nutrition-Summary con sep=; e decimali italiani
    const summaryCsv = [
      'sep=;',
      'Date;Meal;Calories;Fat (g);Carbohydrates (g);Protein (g)',
      '2026-05-01;Breakfast;"540,5";"14,2";"62,8";"38,4"',
      '2026-05-01;Lunch;"820";"22,5";"95";"56,6"',
    ].join('\n');

    const res = await importMfpCsvToNutrition(summaryCsv);
    expect(res.importedEntries).toBe(2);
    expect(res.addedCatalogFoods).toBe(0);
    expect(store.data.food_catalog).toHaveLength(0);

    const dayNew = store.getAll('body_daily_logs').find(l => l.date === '2026-05-01');
    expect(dayNew.calories_kcal).toBe(1361);
    expect(dayNew.protein_g).toBe(95);
  });

  it('lookupBarcode interroga Open Food Facts, salva nel catalogo comunitario e serve dalla cache alla seconda scansione', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        status: 1,
        product: {
          product_name_it: 'Pasta Penne Rigate n.73',
          brands: 'Barilla',
          quantity: '500 g',
          nutriments: {
            'energy-kcal_100g': 359,
            proteins_100g: 13,
            carbohydrates_100g: 71.2,
            fat_100g: 2,
          },
        },
      }),
    });

    const first = await lookupBarcode('8076800195057', { fetchImpl: fetchMock });
    expect(first.found).toBe(true);
    expect(first.source).toBe('openfoodfacts');
    expect(first.food.name).toBe('Pasta Penne Rigate n.73');
    expect(first.food.kcal_per_100).toBe(359);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Seconda scansione dello stesso EAN -> trovato subito in food_catalog (0 chiamate di rete)
    const second = await lookupBarcode('8076800195057', { fetchImpl: fetchMock });
    expect(second.found).toBe(true);
    expect(second.source).toBe('catalog');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('bypassa completamente Foto IA Vision BYOK con 0 chiamate di rete se la chiave personale è assente', async () => {
    saveVisionByokConfig({ provider: 'gemini', apiKey: '' });
    expect(getVisionByokConfig().isConfigured).toBe(false);
    expect(LOCAL_ONLY_SETTINGS).toContain('vision_api_key');
    expect(LOCAL_ONLY_SETTINGS).toContain('vision_provider');

    const fetchMock = vi.fn();
    await expect(
      analyzeFoodPhotoByok({ base64: 'AAAA', mimeType: 'image/jpeg' }, { fetchImpl: fetchMock }),
    ).rejects.toBeInstanceOf(VisionByokNotConfiguredError);
    expect(fetchMock).not.toHaveBeenCalled();

    // Parser anteprima editabile
    const parsed = parseVisionEstimateResponse('```json\n{"items":[{"name":"Salmone grigliato","quantity":180,"unit":"g","calories_kcal":330,"protein_g":36,"carbs_g":0,"fat_g":20}],"notes":"Stima visiva"}\n```');
    expect(parsed.items).toHaveLength(1);
    expect(parsed.items[0]).toMatchObject({ name: 'Salmone grigliato', quantity: 180, calories_kcal: 330 });
  });
});
