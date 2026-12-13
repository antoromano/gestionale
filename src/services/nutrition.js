// src/services/nutrition.js
// Motore completo Nutrizione (BLOCCO P3):
// - Catalogo Alimenti & Ricette comunitario (`public.food_catalog`): tutti possono aggiungere,
//   solo admin (user_profiles.is_admin) o proprietario di voci private (is_public = false) può modificare/eliminare.
// - Diario Alimentare privato (`public.food_diary_entries`): sincronizzato via store/cloud con ricalcolo
//   automatico dei totali del giorno su `body_daily_logs` + supporto Annulla.
// - Ricette componibili ispezionabili e modificabili ingrediente per ingrediente (anche come nuova variante).
// - Aggregazione Giorno / Settimana / Mese (`summarizeNutritionPeriod`) e Import CSV MyFitnessPal.

import { store } from './store.js';
import { cloud } from './cloud.js';
import { generateId } from '../utils/id.js';
import { localTodayIso, round2 } from './finances.js';
import { parseCsv, parseNumber } from '../utils/csv-importer.js';

const round1 = (n) => Math.round((Number(n) || 0) * 10) / 10;
const round0 = (n) => Math.round(Number(n) || 0);

const numOrZero = (v) => {
  const n = parseNumber(v);
  return n !== null && Number.isFinite(n) && n >= 0 ? n : 0;
};

function isCloudNutritionMode(opts = {}) {
  const client = opts.client ?? (cloud.started ? cloud.client : null);
  const userId = opts.userId ?? (cloud.started ? cloud.userId : null);
  return Boolean(client && userId);
}

function resolveActor(opts = {}) {
  const profile = store.getUserProfile();
  const userId = opts.userId ?? cloud.userId ?? store.currentUserId ?? 'local-user';
  const isAdmin = opts.isAdmin !== undefined ? Boolean(opts.isAdmin) : Boolean(profile?.is_admin);
  return { userId, isAdmin };
}

// ---------------------------------------------------------------------------
// 1. Calcoli Puri: Macro, Porzioni, Ricette & Riepilogo Periodo
// ---------------------------------------------------------------------------

/**
 * Scala i macro di un alimento del catalogo per la quantità richiesta.
 * - Per `serving_unit === 'pz'`: `kcal_per_100` rappresenta i valori per `serving_size` (default 1 pz).
 * - Per `g` / `ml`: `kcal_per_100` rappresenta i valori per 100g / 100ml.
 */
export function scaleFoodMacros(food, quantity = 100) {
  const qty = numOrZero(quantity);
  const unit = food?.serving_unit || 'g';
  const base = unit === 'pz'
    ? Math.max(0.01, numOrZero(food?.serving_size) || 1)
    : 100;
  const factor = qty / base;

  return {
    calories_kcal: round0(numOrZero(food?.kcal_per_100) * factor),
    protein_g: round1(numOrZero(food?.protein_per_100) * factor),
    carbs_g: round1(numOrZero(food?.carbs_per_100) * factor),
    fat_g: round1(numOrZero(food?.fat_per_100) * factor),
  };
}

/**
 * Normalizza gli ingredienti di una ricetta e ne calcola totali e valori equivalenti per 100g/porzione.
 */
export function computeRecipeTotals(rawIngredients = []) {
  const ingredients = (Array.isArray(rawIngredients) ? rawIngredients : [])
    .filter(ing => ing && String(ing.name || ing.food_name || '').trim())
    .map(ing => {
      const unit = ['g', 'ml', 'pz'].includes(ing.unit || ing.serving_unit) ? (ing.unit || ing.serving_unit) : 'g';
      const quantity = numOrZero(ing.quantity ?? ing.serving_size ?? (unit === 'pz' ? 1 : 100));
      const hasPer100 =
        ing.kcal_per_100 !== undefined
        || ing.protein_per_100 !== undefined
        || ing.carbs_per_100 !== undefined
        || ing.fat_per_100 !== undefined;

      const scaled = hasPer100
        ? scaleFoodMacros({
            kcal_per_100: ing.kcal_per_100,
            protein_per_100: ing.protein_per_100,
            carbs_per_100: ing.carbs_per_100,
            fat_per_100: ing.fat_per_100,
            serving_unit: unit,
            serving_size: ing.serving_size || (unit === 'pz' ? 1 : 100),
          }, quantity)
        : {
            calories_kcal: round0(numOrZero(ing.calories_kcal)),
            protein_g: round1(numOrZero(ing.protein_g)),
            carbs_g: round1(numOrZero(ing.carbs_g)),
            fat_g: round1(numOrZero(ing.fat_g)),
          };

      const baseDenom = unit === 'pz' ? Math.max(0.01, quantity || 1) : Math.max(0.01, quantity || 100);
      const mult = unit === 'pz' ? 1 : 100;

      return {
        food_id: ing.food_id || null,
        name: String(ing.name || ing.food_name).trim(),
        quantity,
        unit,
        kcal_per_100: hasPer100 ? numOrZero(ing.kcal_per_100) : round2((scaled.calories_kcal / baseDenom) * mult),
        protein_per_100: hasPer100 ? numOrZero(ing.protein_per_100) : round2((scaled.protein_g / baseDenom) * mult),
        carbs_per_100: hasPer100 ? numOrZero(ing.carbs_per_100) : round2((scaled.carbs_g / baseDenom) * mult),
        fat_per_100: hasPer100 ? numOrZero(ing.fat_per_100) : round2((scaled.fat_g / baseDenom) * mult),
        serving_size: unit === 'pz' ? 1 : 100,
        serving_unit: unit,
        ...scaled,
      };
    });

  let calories_kcal = 0;
  let protein_g = 0;
  let carbs_g = 0;
  let fat_g = 0;
  let total_weight_g = 0;

  for (const ing of ingredients) {
    calories_kcal += ing.calories_kcal;
    protein_g += ing.protein_g;
    carbs_g += ing.carbs_g;
    fat_g += ing.fat_g;
    if (ing.unit === 'g' || ing.unit === 'ml') total_weight_g += ing.quantity;
  }

  calories_kcal = round0(calories_kcal);
  protein_g = round1(protein_g);
  carbs_g = round1(carbs_g);
  fat_g = round1(fat_g);

  return {
    ingredients,
    calories_kcal,
    protein_g,
    carbs_g,
    fat_g,
    total_weight_g: round0(total_weight_g),
    // Per le ricette l'unità base in catalogo è 'pz' (1 porzione = somma degli ingredienti)
    perServing: {
      kcal_per_100: calories_kcal,
      protein_per_100: protein_g,
      carbs_per_100: carbs_g,
      fat_per_100: fat_g,
      serving_size: 1,
      serving_unit: 'pz',
    },
  };
}

/**
 * Aggrega le voci del diario alimentare nell'intervallo [startIso, endIso] (estremi inclusi).
 * Restituisce totali, giorni tracciati, medie giornaliere (sui soli giorni tracciati) e mappa per data.
 */
export function summarizeNutritionPeriod(entries = [], startIso, endIso) {
  const filtered = (entries || [])
    .filter(e => e && !e.is_deleted)
    .filter(e => {
      const d = String(e.log_date || '').slice(0, 10);
      return d && (!startIso || d >= startIso) && (!endIso || d <= endIso);
    })
    .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));

  const byDate = {};
  let totalCalories = 0;
  let totalProtein = 0;
  let totalCarbs = 0;
  let totalFat = 0;

  for (const e of filtered) {
    const d = String(e.log_date).slice(0, 10);
    const kcal = numOrZero(e.calories_kcal);
    const pro = numOrZero(e.protein_g);
    const carb = numOrZero(e.carbs_g);
    const fat = numOrZero(e.fat_g);

    totalCalories += kcal;
    totalProtein += pro;
    totalCarbs += carb;
    totalFat += fat;

    if (!byDate[d]) {
      byDate[d] = { date: d, calories: 0, protein: 0, carbs: 0, fat: 0, count: 0 };
    }
    byDate[d].calories = round0(byDate[d].calories + kcal);
    byDate[d].protein = round1(byDate[d].protein + pro);
    byDate[d].carbs = round1(byDate[d].carbs + carb);
    byDate[d].fat = round1(byDate[d].fat + fat);
    byDate[d].count += 1;
  }

  const daysList = Object.values(byDate).sort((a, b) => b.date.localeCompare(a.date));
  const trackedDays = daysList.length;

  return {
    entries: filtered,
    byDate,
    daysList,
    trackedDays,
    totalCalories: round0(totalCalories),
    totalProtein: round1(totalProtein),
    totalCarbs: round1(totalCarbs),
    totalFat: round1(totalFat),
    avgCalories: trackedDays > 0 ? round0(totalCalories / trackedDays) : 0,
    avgProtein: trackedDays > 0 ? round1(totalProtein / trackedDays) : 0,
    avgCarbs: trackedDays > 0 ? round1(totalCarbs / trackedDays) : 0,
    avgFat: trackedDays > 0 ? round1(totalFat / trackedDays) : 0,
  };
}

// ---------------------------------------------------------------------------
// 2. Permessi & Catalogo Alimenti Comunitario (`food_catalog`)
// ---------------------------------------------------------------------------

/** Regola comunitaria: tutti aggiungono, solo admin modifica/elimina voci pubbliche (o owner per voci private). */
export function canEditCatalogItem(item, opts = {}) {
  if (!item) return false;
  const { userId, isAdmin } = resolveActor(opts);
  if (isAdmin) return true;
  return item.is_public === false && Boolean(userId) && item.created_by === userId;
}

function getLocalCatalogArray() {
  if (!Array.isArray(store.data.food_catalog)) store.data.food_catalog = [];
  return store.data.food_catalog;
}

export async function searchFoodCatalog({ query = '', kind = 'all', limit = 30 } = {}, opts = {}) {
  const q = String(query || '').trim();
  const safeLimit = Math.max(1, Math.min(100, Number(limit) || 30));

  if (isCloudNutritionMode(opts)) {
    const client = opts.client || cloud.client;
    let req = client
      .from('food_catalog')
      .select('id, created_by, is_public, kind, name, brand, barcode, kcal_per_100, protein_per_100, carbs_per_100, fat_per_100, serving_size, serving_unit, ingredients, source, usage_count, is_deleted, created_at, updated_at')
      .eq('is_deleted', false);

    if (kind === 'food' || kind === 'recipe') {
      req = req.eq('kind', kind);
    }
    if (q) {
      const escaped = q.replace(/[%_,()]/g, ' ').trim();
      req = req.or(`name.ilike.%${escaped}%,brand.ilike.%${escaped}%,barcode.eq.${escaped}`);
    }
    req = req.order('usage_count', { ascending: false }).order('name', { ascending: true }).limit(safeLimit);

    const { data, error } = await req;
    if (error) throw new Error(`Ricerca catalogo fallita: ${error.message}`);
    return data || [];
  }

  // Modalità locale / test
  const { userId } = resolveActor(opts);
  const tokens = q.toLowerCase().split(/\s+/).filter(Boolean);
  return getLocalCatalogArray()
    .filter(item => !item.is_deleted && (item.is_public !== false || item.created_by === userId))
    .filter(item => kind === 'all' || item.kind === kind)
    .filter(item => {
      if (!tokens.length) return true;
      const hay = `${item.name || ''} ${item.brand || ''} ${item.barcode || ''}`.toLowerCase();
      return tokens.every(tk => hay.includes(tk));
    })
    .sort((a, b) => (b.usage_count || 0) - (a.usage_count || 0) || String(a.name || '').localeCompare(String(b.name || '')))
    .slice(0, safeLimit);
}

export async function getTopFoods(limit = 8, opts = {}) {
  return searchFoodCatalog({ query: '', kind: 'all', limit }, opts);
}

export async function findCatalogByBarcode(barcode, opts = {}) {
  const clean = String(barcode || '').replace(/\D+/g, '');
  if (!clean) return null;

  if (isCloudNutritionMode(opts)) {
    const client = opts.client || cloud.client;
    const { data, error } = await client
      .from('food_catalog')
      .select('id, created_by, is_public, kind, name, brand, barcode, kcal_per_100, protein_per_100, carbs_per_100, fat_per_100, serving_size, serving_unit, ingredients, source, usage_count, is_deleted, created_at, updated_at')
      .eq('barcode', clean)
      .eq('is_deleted', false)
      .maybeSingle();
    if (error) throw new Error(`Ricerca barcode fallita: ${error.message}`);
    return data || null;
  }

  const { userId } = resolveActor(opts);
  return getLocalCatalogArray().find(
    it => !it.is_deleted && it.barcode === clean && (it.is_public !== false || it.created_by === userId),
  ) || null;
}

export async function createFoodInCatalog(payload = {}, opts = {}) {
  const { userId } = resolveActor(opts);
  const name = String(payload.name || '').trim();
  if (!name) throw new Error('Inserisci il nome dell\'alimento o della ricetta.');

  const kind = payload.kind === 'recipe' ? 'recipe' : 'food';
  let ingredients = [];
  let kcal = numOrZero(payload.kcal_per_100);
  let protein = numOrZero(payload.protein_per_100);
  let carbs = numOrZero(payload.carbs_per_100);
  let fat = numOrZero(payload.fat_per_100);
  let servingUnit = ['g', 'ml', 'pz'].includes(payload.serving_unit) ? payload.serving_unit : 'g';
  let servingSize = numOrZero(payload.serving_size) || (servingUnit === 'pz' ? 1 : 100);

  if (kind === 'recipe') {
    const computed = computeRecipeTotals(payload.ingredients);
    if (!computed.ingredients.length) {
      throw new Error('Una ricetta deve contenere almeno un ingrediente.');
    }
    ingredients = computed.ingredients;
    kcal = computed.perServing.kcal_per_100;
    protein = computed.perServing.protein_per_100;
    carbs = computed.perServing.carbs_per_100;
    fat = computed.perServing.fat_per_100;
    servingUnit = 'pz';
    servingSize = 1;
  }

  const row = {
    created_by: userId,
    is_public: payload.is_public !== false,
    kind,
    name,
    brand: String(payload.brand || '').trim(),
    barcode: payload.barcode ? String(payload.barcode).replace(/\D+/g, '') || null : null,
    kcal_per_100: round2(kcal),
    protein_per_100: round2(protein),
    carbs_per_100: round2(carbs),
    fat_per_100: round2(fat),
    serving_size: round2(servingSize),
    serving_unit: servingUnit,
    ingredients,
    source: ['user', 'mfp_import', 'openfoodfacts', 'crea'].includes(payload.source) ? payload.source : 'user',
    usage_count: Number(payload.usage_count) || 0,
    is_deleted: false,
  };

  if (isCloudNutritionMode(opts)) {
    const client = opts.client || cloud.client;
    const { data, error } = await client
      .from('food_catalog')
      .insert(row)
      .select()
      .single();
    if (error) throw new Error(`Salvataggio nel catalogo fallito: ${error.message}`);
    return data;
  }

  const list = getLocalCatalogArray();
  const created = {
    id: payload.id || generateId(),
    ...row,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
  list.push(created);
  return created;
}

export async function updateFoodInCatalog(foodId, patch = {}, opts = {}) {
  const { userId, isAdmin } = resolveActor(opts);

  if (isCloudNutritionMode(opts)) {
    const client = opts.client || cloud.client;
    const { data: existing, error: readErr } = await client
      .from('food_catalog')
      .select('*')
      .eq('id', foodId)
      .maybeSingle();
    if (readErr) throw new Error(readErr.message);
    if (!existing) throw new Error('Alimento non trovato.');
    if (!canEditCatalogItem(existing, { userId, isAdmin })) {
      throw new Error('Solo l\'amministratore può modificare alimenti pubblici del catalogo comunitario.');
    }

    const next = { ...patch };
    if ((next.kind || existing.kind) === 'recipe' && Array.isArray(next.ingredients)) {
      const computed = computeRecipeTotals(next.ingredients);
      next.ingredients = computed.ingredients;
      next.kcal_per_100 = computed.perServing.kcal_per_100;
      next.protein_per_100 = computed.perServing.protein_per_100;
      next.carbs_per_100 = computed.perServing.carbs_per_100;
      next.fat_per_100 = computed.perServing.fat_per_100;
      next.serving_size = 1;
      next.serving_unit = 'pz';
    }

    const { data, error } = await client
      .from('food_catalog')
      .update(next)
      .eq('id', foodId)
      .select()
      .single();
    if (error) throw new Error(`Aggiornamento catalogo negato: ${error.message}`);
    return data;
  }

  const list = getLocalCatalogArray();
  const idx = list.findIndex(x => x.id === foodId && !x.is_deleted);
  if (idx === -1) throw new Error('Alimento non trovato.');
  const existing = list[idx];
  if (!canEditCatalogItem(existing, { userId, isAdmin })) {
    throw new Error('Solo l\'amministratore può modificare alimenti pubblici del catalogo comunitario.');
  }

  const next = { ...existing, ...patch, updated_at: new Date().toISOString() };
  if (next.kind === 'recipe' && Array.isArray(patch.ingredients)) {
    const computed = computeRecipeTotals(patch.ingredients);
    next.ingredients = computed.ingredients;
    next.kcal_per_100 = computed.perServing.kcal_per_100;
    next.protein_per_100 = computed.perServing.protein_per_100;
    next.carbs_per_100 = computed.perServing.carbs_per_100;
    next.fat_per_100 = computed.perServing.fat_per_100;
    next.serving_size = 1;
    next.serving_unit = 'pz';
  }
  list[idx] = next;
  return next;
}

export async function deleteFoodInCatalog(foodId, opts = {}) {
  const { userId, isAdmin } = resolveActor(opts);

  if (isCloudNutritionMode(opts)) {
    const client = opts.client || cloud.client;
    const { data: existing, error: readErr } = await client
      .from('food_catalog')
      .select('*')
      .eq('id', foodId)
      .maybeSingle();
    if (readErr) throw new Error(readErr.message);
    if (!existing) return false;
    if (!canEditCatalogItem(existing, { userId, isAdmin })) {
      throw new Error('Solo l\'amministratore può eliminare alimenti pubblici del catalogo comunitario.');
    }
    const { error } = await client
      .from('food_catalog')
      .update({ is_deleted: true })
      .eq('id', foodId);
    if (error) throw new Error(`Eliminazione negata: ${error.message}`);
    return true;
  }

  const list = getLocalCatalogArray();
  const existing = list.find(x => x.id === foodId && !x.is_deleted);
  if (!existing) return false;
  if (!canEditCatalogItem(existing, { userId, isAdmin })) {
    throw new Error('Solo l\'amministratore può eliminare alimenti pubblici del catalogo comunitario.');
  }
  existing.is_deleted = true;
  existing.updated_at = new Date().toISOString();
  return true;
}

async function bumpFoodUsage(foodId, opts = {}) {
  if (!foodId) return;
  if (isCloudNutritionMode(opts)) {
    const client = opts.client || cloud.client;
    try {
      await client.rpc('increment_food_usage', { p_food_id: foodId });
    } catch {
      /* non bloccante */
    }
    return;
  }
  const found = getLocalCatalogArray().find(x => x.id === foodId);
  if (found) found.usage_count = (Number(found.usage_count) || 0) + 1;
}

// ---------------------------------------------------------------------------
// 3. Diario Privato (`food_diary_entries`) + Sync Automatica `body_daily_logs`
// ---------------------------------------------------------------------------

export function listDiaryEntriesForDate(logDate = localTodayIso()) {
  const d = String(logDate || localTodayIso()).slice(0, 10);
  return store.getAll('food_diary_entries')
    .filter(e => String(e.log_date || '').slice(0, 10) === d)
    .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
}

export function listDiaryEntriesInRange(startIso, endIso) {
  return store.getAll('food_diary_entries')
    .filter(e => {
      const d = String(e.log_date || '').slice(0, 10);
      return d >= startIso && d <= endIso;
    })
    .sort((a, b) => String(b.log_date || '').localeCompare(String(a.log_date || '')) || String(b.created_at || '').localeCompare(String(a.created_at || '')));
}

/**
 * Restituisce le voci effettive di nutrizione in un intervallo `[startIso, endIso]`,
 * combinando `food_diary_entries` con i totali storici di `body_daily_logs`
 * per i giorni in cui non esistono ancora voci di diario dettagliate.
 */
export function getEffectiveNutritionEntries(startIso, endIso) {
  const start = startIso ? String(startIso).slice(0, 10) : '';
  const end = endIso ? String(endIso).slice(0, 10) : '';
  const diaryEntries = listDiaryEntriesInRange(start, end);
  const datesWithDiary = new Set(diaryEntries.map(e => String(e.log_date || '').slice(0, 10)));

  const dailyLogs = store.getAll('body_daily_logs') || [];
  const historical = [];
  for (const log of dailyLogs) {
    const d = String(log?.date || '').slice(0, 10);
    if (!d) continue;
    if (start && d < start) continue;
    if (end && d > end) continue;
    if (datesWithDiary.has(d)) continue;

    const kcal = numOrZero(log.calories_kcal);
    const pro = numOrZero(log.protein_g);
    const carb = numOrZero(log.carbs_g);
    const fat = numOrZero(log.fat_g);
    if (kcal <= 0 && pro <= 0 && carb <= 0 && fat <= 0) continue;

    historical.push({
      id: `hist-${d}`,
      log_date: d,
      food_id: null,
      food_name: 'Storico importato (MyFitnessPal / Corpo)',
      is_recipe: false,
      recipe_ingredients: null,
      quantity: 1,
      unit: 'giorno',
      calories_kcal: round0(kcal),
      protein_g: round0(pro),
      carbs_g: round0(carb),
      fat_g: round0(fat),
      is_historical_log: true,
      body_daily_log_id: log.id || null,
      created_at: log.updated_at || `${d}T12:00:00.000Z`,
    });
  }

  return [...diaryEntries, ...historical].sort((a, b) => {
    const dateCmp = String(b.log_date || '').localeCompare(String(a.log_date || ''));
    if (dateCmp !== 0) return dateCmp;
    return String(b.created_at || '').localeCompare(String(a.created_at || ''));
  });
}

export function getEffectiveNutritionForDate(logDate = localTodayIso()) {
  const d = String(logDate || localTodayIso()).slice(0, 10);
  return getEffectiveNutritionEntries(d, d);
}

/** Ricalcola i totali del giorno su `body_daily_logs` a partire dalle voci attive di `food_diary_entries`. */
export function syncBodyDailyLogForDate(logDate = localTodayIso(), { clearIfEmpty = false } = {}) {
  const date = String(logDate || localTodayIso()).slice(0, 10);
  const entries = listDiaryEntriesForDate(date);
  if (!entries.length) {
    if (clearIfEmpty) {
      const existing = store.getAll('body_daily_logs').find(l => l.date === date);
      if (existing) {
        store.upsertBodyDailyLog({
          date,
          calories_kcal: null,
          protein_g: null,
          carbs_g: null,
          fat_g: null,
        });
      }
    }
    return { date, calories_kcal: 0, protein_g: 0, carbs_g: 0, fat_g: 0, count: 0 };
  }

  let calories_kcal = 0;
  let protein_g = 0;
  let carbs_g = 0;
  let fat_g = 0;
  for (const e of entries) {
    calories_kcal += numOrZero(e.calories_kcal);
    protein_g += numOrZero(e.protein_g);
    carbs_g += numOrZero(e.carbs_g);
    fat_g += numOrZero(e.fat_g);
  }
  // `body_daily_logs` usa colonne Postgres integer per calorie e macro
  const totals = {
    date,
    calories_kcal: round0(calories_kcal),
    protein_g: round0(protein_g),
    carbs_g: round0(carbs_g),
    fat_g: round0(fat_g),
  };
  store.upsertBodyDailyLog(totals);
  return { ...totals, count: entries.length };
}

/** Aggiunge una voce (alimento, ricetta o macro manuali) al diario privato e ricalcola `body_daily_logs`. */
export async function addDiaryEntry({
  log_date = localTodayIso(),
  food = null,
  quantity = 100,
  unit = null,
  is_recipe = false,
  recipe_ingredients = null,
  custom_name = '',
  custom_macros = null,
} = {}, opts = {}) {
  const date = String(log_date || localTodayIso()).slice(0, 10);
  let foodName = String(custom_name || food?.name || '').trim();
  if (!foodName) throw new Error('Nome alimento mancante.');

  const isRec = Boolean(is_recipe || food?.kind === 'recipe' || (Array.isArray(recipe_ingredients) && recipe_ingredients.length > 0));
  let finalUnit = unit || food?.serving_unit || (isRec ? 'pz' : 'g');
  let finalQty = numOrZero(quantity || (finalUnit === 'pz' ? 1 : 100));
  let macros;
  let storedIngredients = null;

  if (isRec) {
    const baseIngredients = Array.isArray(recipe_ingredients) && recipe_ingredients.length
      ? recipe_ingredients
      : (Array.isArray(food?.ingredients) ? food.ingredients : []);
    const computed = computeRecipeTotals(baseIngredients);
    const mult = finalQty > 0 ? finalQty : 1;
    // Se l'utente passa ingredienti già scalati per il log (1 porzione), mult = 1; se scala le porzioni (es. 1.5), scala proporzionalmente
    storedIngredients = mult === 1
      ? computed.ingredients
      : computed.ingredients.map(ing => ({
          ...ing,
          quantity: round1(ing.quantity * mult),
          calories_kcal: round0(ing.calories_kcal * mult),
          protein_g: round1(ing.protein_g * mult),
          carbs_g: round1(ing.carbs_g * mult),
          fat_g: round1(ing.fat_g * mult),
        }));
    const recomputed = computeRecipeTotals(storedIngredients);
    macros = {
      calories_kcal: recomputed.calories_kcal,
      protein_g: recomputed.protein_g,
      carbs_g: recomputed.carbs_g,
      fat_g: recomputed.fat_g,
    };
    finalUnit = 'pz';
  } else if (custom_macros) {
    macros = {
      calories_kcal: round0(numOrZero(custom_macros.calories_kcal)),
      protein_g: round1(numOrZero(custom_macros.protein_g)),
      carbs_g: round1(numOrZero(custom_macros.carbs_g)),
      fat_g: round1(numOrZero(custom_macros.fat_g)),
    };
  } else if (food) {
    macros = scaleFoodMacros(food, finalQty);
  } else {
    throw new Error('Specifica un alimento o i macro da registrare.');
  }

  let entry;
  store.runBatch(() => {
    entry = store.create('food_diary_entries', {
      log_date: date,
      food_id: food?.id || null,
      food_name: foodName,
      is_recipe: isRec,
      recipe_ingredients: storedIngredients,
      quantity: round2(finalQty),
      unit: finalUnit,
      calories_kcal: macros.calories_kcal,
      protein_g: macros.protein_g,
      carbs_g: macros.carbs_g,
      fat_g: macros.fat_g,
    });
    syncBodyDailyLogForDate(date);
  });

  if (food?.id) {
    await bumpFoodUsage(food.id, opts);
  }

  return {
    entry,
    undo: () => {
      store.runBatch(() => {
        store.moveToTrash('food_diary_entries', entry.id);
        syncBodyDailyLogForDate(date);
      });
    },
  };
}

/** Modifica una voce del diario (quantità, ingredienti ricetta o macro) e ricalcola `body_daily_logs`. */
export function updateDiaryEntry(entryId, patch = {}) {
  const existing = store.getById('food_diary_entries', entryId);
  if (!existing) return null;
  const before = { ...existing, recipe_ingredients: existing.recipe_ingredients ? JSON.parse(JSON.stringify(existing.recipe_ingredients)) : null };
  const date = String(patch.log_date || existing.log_date).slice(0, 10);

  const next = { ...patch };

  // Se la voce è una ricetta e sono stati modificati gli ingredienti, ricalcola automaticamente tutti i macro
  if (Array.isArray(patch.recipe_ingredients)) {
    const computed = computeRecipeTotals(patch.recipe_ingredients);
    next.is_recipe = true;
    next.recipe_ingredients = computed.ingredients;
    next.calories_kcal = computed.calories_kcal;
    next.protein_g = computed.protein_g;
    next.carbs_g = computed.carbs_g;
    next.fat_g = computed.fat_g;
  } else if (patch.quantity !== undefined && patch.calories_kcal === undefined && Number(existing.quantity) > 0) {
    const ratio = numOrZero(patch.quantity) / Number(existing.quantity);
    next.quantity = round2(numOrZero(patch.quantity));
    next.calories_kcal = round0(numOrZero(existing.calories_kcal) * ratio);
    next.protein_g = round1(numOrZero(existing.protein_g) * ratio);
    next.carbs_g = round1(numOrZero(existing.carbs_g) * ratio);
    next.fat_g = round1(numOrZero(existing.fat_g) * ratio);
  }

  let updated;
  store.runBatch(() => {
    updated = store.update('food_diary_entries', entryId, next);
    syncBodyDailyLogForDate(existing.log_date);
    if (date !== existing.log_date) syncBodyDailyLogForDate(date);
  });

  return {
    entry: updated,
    undo: () => {
      store.runBatch(() => {
        store.update('food_diary_entries', entryId, before);
        syncBodyDailyLogForDate(before.log_date);
        if (date !== before.log_date) syncBodyDailyLogForDate(date);
      });
    },
  };
}

/** Elimina (soft-delete) una voce del diario e ricalcola `body_daily_logs`, restituendo la funzione `undo`. */
export function deleteDiaryEntry(entryId) {
  const existing = store.getById('food_diary_entries', entryId);
  if (!existing) return null;
  const date = String(existing.log_date).slice(0, 10);

  store.runBatch(() => {
    store.moveToTrash('food_diary_entries', entryId);
    syncBodyDailyLogForDate(date, { clearIfEmpty: true });
  });

  return {
    undo: () => {
      store.runBatch(() => {
        store.restoreFromTrash('food_diary_entries', entryId);
        syncBodyDailyLogForDate(date);
      });
    },
  };
}

/** Salva una ricetta modificata come nuova variante nel catalogo (condivisa o privata). */
export async function saveRecipeVariant({ name, ingredients, is_public = true, brand = '' }, opts = {}) {
  return createFoodInCatalog({
    kind: 'recipe',
    name,
    brand,
    ingredients,
    is_public,
    source: 'user',
  }, opts);
}

// ---------------------------------------------------------------------------
// 4. Import CSV MyFitnessPal / Simili
// ---------------------------------------------------------------------------

function splitCsvLine(line, sep) {
  const out = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === sep && !inQuotes) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

function normalizeDateString(raw) {
  const s = String(raw || '').trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const dmy = s.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})$/);
  if (dmy) {
    return `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
  }
  return null;
}

/** Converte testo CSV (MyFitnessPal IT/EN, Nutrition-Summary o export tabellari simili) in righe strutturate. */
export function parseMfpCsvText(csvText = '') {
  const table = parseCsv(String(csvText || ''))
    .filter(row => Array.isArray(row) && row.some(cell => String(cell || '').trim() !== ''));
  if (table.length < 2) return [];

  const headers = table[0].map(h => String(h || '').toLowerCase().trim());
  const findCol = (patterns) => headers.findIndex(h => patterns.some(p => h === p || h.includes(p)));
  const idxDate = findCol(['date', 'data', 'giorno']);
  const idxFood = findCol(['food', 'alimento', 'item', 'nome', 'name', 'descrizione']);
  const idxMeal = findCol(['meal', 'pasto']);
  const idxName = idxFood >= 0 ? idxFood : idxMeal;
  const isSummaryMeal = idxFood < 0 && idxMeal >= 0;
  const idxBrand = findCol(['brand', 'marca']);
  const idxQty = findCol(['quantity', 'quantit', 'grammi', 'peso', 'serving']);
  const idxUnit = findCol(['unit', 'unità']);
  const idxKcal = findCol(['calories', 'calorie', 'kcal', 'energia']);
  const idxPro = findCol(['protein', 'proteine']);
  const idxCarbs = findCol(['carbohydrates', 'carbs', 'carboidrati', 'carbo']);
  const idxFat = findCol(['fat', 'grassi', 'lipidi']);

  const rows = [];
  for (let i = 1; i < table.length; i++) {
    const cols = table[i];
    const name = idxName >= 0 ? String(cols[idxName] || '').trim() : '';
    const kcal = idxKcal >= 0 ? numOrZero(cols[idxKcal]) : 0;
    const protein = idxPro >= 0 ? numOrZero(cols[idxPro]) : 0;
    const carbs = idxCarbs >= 0 ? numOrZero(cols[idxCarbs]) : 0;
    const fat = idxFat >= 0 ? numOrZero(cols[idxFat]) : 0;

    if (!name && kcal === 0 && protein === 0 && carbs === 0 && fat === 0) continue;

    const rawDate = idxDate >= 0 ? cols[idxDate] : '';
    const log_date = normalizeDateString(rawDate) || localTodayIso();
    const rawUnit = idxUnit >= 0 ? String(cols[idxUnit] || '').toLowerCase().trim() : (isSummaryMeal ? 'pz' : 'g');
    const unit = ['g', 'ml', 'pz'].includes(rawUnit) ? rawUnit : (isSummaryMeal ? 'pz' : 'g');
    const quantity = idxQty >= 0 ? (numOrZero(cols[idxQty]) || (unit === 'pz' ? 1 : 100)) : (unit === 'pz' ? 1 : 100);

    rows.push({
      log_date,
      name: (name || 'Pasto importato').trim(),
      brand: idxBrand >= 0 ? String(cols[idxBrand] || '').trim() : '',
      quantity,
      unit,
      calories_kcal: round0(kcal),
      protein_g: round1(protein),
      carbs_g: round1(carbs),
      fat_g: round1(fat),
      skipCatalog: isSummaryMeal,
    });
  }
  return rows;
}

async function loadExistingCatalogMap(opts = {}) {
  const catalogByKey = new Map();
  const addItem = (it) => {
    if (!it) return;
    const key = `${String(it.name || '').trim().toLowerCase()}|${String(it.brand || '').trim().toLowerCase()}`;
    if (!catalogByKey.has(key)) catalogByKey.set(key, it);
  };

  if (isCloudNutritionMode(opts)) {
    const client = opts.client || cloud.client;
    const pageSize = 1000;
    for (let page = 0; page < 5; page++) {
      const from = page * pageSize;
      const to = from + pageSize - 1;
      const query = client
        .from('food_catalog')
        .select('id, name, brand, serving_unit, serving_size, kcal_per_100, protein_per_100, carbs_per_100, fat_per_100')
        .eq('is_deleted', false);
      const { data, error } = typeof query.range === 'function'
        ? await query.range(from, to)
        : await query.limit(pageSize);
      if (error || !Array.isArray(data) || !data.length) break;
      for (const it of data) addItem(it);
      if (data.length < pageSize || typeof query.range !== 'function') break;
    }
    return catalogByKey;
  }

  const existingCatalog = await searchFoodCatalog({ query: '', limit: 1000 }, opts);
  for (const it of existingCatalog) addItem(it);
  return catalogByKey;
}

/**
 * Importa righe CSV MyFitnessPal:
 * - Aggiunge al catalogo comunitario (`is_public: true`, `source: 'mfp_import'`) gli alimenti nuovi deduplicati in batch
 * - Inserisce ogni riga datata nel diario privato `food_diary_entries` dell'utente
 * - Ricalcola `body_daily_logs` per tutte le date toccate.
 */
export async function importMfpCsvToNutrition(rowsOrText, opts = {}) {
  const rows = typeof rowsOrText === 'string' ? parseMfpCsvText(rowsOrText) : (Array.isArray(rowsOrText) ? rowsOrText : []);
  if (!rows.length) {
    return { importedEntries: 0, addedCatalogFoods: 0, updatedDates: [] };
  }

  const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null;
  onProgress?.({ phase: 'catalog', done: 0, total: rows.length });

  const catalogByKey = await loadExistingCatalogMap(opts);
  const { userId } = resolveActor(opts);
  const pendingCatalogRows = [];
  const pendingKeys = new Set();

  for (const r of rows) {
    if (r.skipCatalog) continue;
    const cleanName = String(r.name || '').trim();
    if (!cleanName) continue;
    const cleanBrand = String(r.brand || '').trim();
    const key = `${cleanName.toLowerCase()}|${cleanBrand.toLowerCase()}`;
    if (catalogByKey.has(key) || pendingKeys.has(key)) continue;
    pendingKeys.add(key);

    const unit = ['g', 'ml', 'pz'].includes(r.unit) ? r.unit : 'g';
    const qty = numOrZero(r.quantity) || (unit === 'pz' ? 1 : 100);
    const scale = unit === 'pz' ? (1 / Math.max(0.01, qty)) : (100 / Math.max(0.01, qty));

    pendingCatalogRows.push({
      key,
      payload: {
        created_by: userId,
        kind: 'food',
        is_public: true,
        source: 'mfp_import',
        name: cleanName,
        brand: cleanBrand,
        barcode: null,
        serving_unit: unit,
        serving_size: unit === 'pz' ? 1 : 100,
        kcal_per_100: round2(numOrZero(r.calories_kcal) * scale),
        protein_per_100: round2(numOrZero(r.protein_g) * scale),
        carbs_per_100: round2(numOrZero(r.carbs_g) * scale),
        fat_per_100: round2(numOrZero(r.fat_g) * scale),
        ingredients: [],
        usage_count: 0,
        is_deleted: false,
      },
    });
  }

  let addedCatalogFoods = 0;
  if (pendingCatalogRows.length) {
    if (isCloudNutritionMode(opts)) {
      const client = opts.client || cloud.client;
      const CHUNK = 100;
      for (let i = 0; i < pendingCatalogRows.length; i += CHUNK) {
        const slice = pendingCatalogRows.slice(i, i + CHUNK);
        const { data, error } = await client
          .from('food_catalog')
          .insert(slice.map(s => s.payload))
          .select();
        if (!error && Array.isArray(data)) {
          for (const created of data) {
            const key = `${String(created.name || '').trim().toLowerCase()}|${String(created.brand || '').trim().toLowerCase()}`;
            catalogByKey.set(key, created);
            addedCatalogFoods++;
          }
        } else {
          // Fallback singolo solo in caso di conflitto univoco dentro il chunk
          for (const item of slice) {
            try {
              const created = await createFoodInCatalog(item.payload, opts);
              catalogByKey.set(item.key, created);
              addedCatalogFoods++;
            } catch {
              /* conflitto indice univoco concorrente: proseguiamo comunque col diario */
            }
          }
        }
        onProgress?.({ phase: 'catalog', done: Math.min(i + slice.length, pendingCatalogRows.length), total: pendingCatalogRows.length });
      }
    } else {
      for (const item of pendingCatalogRows) {
        try {
          const created = await createFoodInCatalog(item.payload, opts);
          catalogByKey.set(item.key, created);
          addedCatalogFoods++;
        } catch {
          /* conflitto indice univoco concorrente: proseguiamo comunque col diario */
        }
      }
    }
  }

  onProgress?.({ phase: 'diary', done: 0, total: rows.length });
  const touchedDates = new Set();
  const diaryItems = [];
  for (const r of rows) {
    const cleanName = String(r.name || '').trim();
    if (!cleanName) continue;
    const cleanBrand = String(r.brand || '').trim();
    const key = `${cleanName.toLowerCase()}|${cleanBrand.toLowerCase()}`;
    const food = r.skipCatalog ? null : (catalogByKey.get(key) || null);
    const date = normalizeDateString(r.log_date) || localTodayIso();
    const unit = ['g', 'ml', 'pz'].includes(r.unit) ? r.unit : 'g';
    const qty = numOrZero(r.quantity) || (unit === 'pz' ? 1 : 100);

    diaryItems.push({
      log_date: date,
      food_id: food?.id || null,
      food_name: cleanName,
      is_recipe: false,
      recipe_ingredients: null,
      quantity: round2(qty),
      unit,
      calories_kcal: round0(numOrZero(r.calories_kcal)),
      protein_g: round1(numOrZero(r.protein_g)),
      carbs_g: round1(numOrZero(r.carbs_g)),
      fat_g: round1(numOrZero(r.fat_g)),
    });
    touchedDates.add(date);
  }

  if (diaryItems.length) {
    store.runBatch(() => {
      store.createBatch('food_diary_entries', diaryItems);
      for (const d of touchedDates) {
        syncBodyDailyLogForDate(d);
      }
    });
  }

  onProgress?.({ phase: 'done', done: diaryItems.length, total: diaryItems.length });
  return {
    importedEntries: diaryItems.length,
    addedCatalogFoods,
    updatedDates: [...touchedDates].sort(),
  };
}
