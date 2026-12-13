// src/services/food-barcode.js
// Scansione Barcode nativa iOS (@capacitor/barcode-scanner, con fallback manuale su Web)
// + Lookup multi-step: 1) public.food_catalog (istantaneo) -> 2) Open Food Facts API v2
// con salvataggio automatico nel catalogo comunitario condiviso.

import { Capacitor } from '@capacitor/core';
import { findCatalogByBarcode, createFoodInCatalog } from './nutrition.js';

const OFF_API_BASE = 'https://world.openfoodfacts.org/api/v2/product';

export function normalizeBarcode(raw) {
  const digits = String(raw ?? '').replace(/\D+/g, '');
  if (digits.length < 8 || digits.length > 14) return null;
  return digits;
}

export function isNativeBarcodeScannerAvailable() {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

/**
 * Avvia la fotocamera nativa per scansionare un codice EAN/UPC.
 * Su Web restituisce `{ supported: false }` per aprire il fallback di inserimento manuale EAN.
 */
export async function scanBarcodeNative() {
  if (!isNativeBarcodeScannerAvailable()) {
    return { supported: false, barcode: null };
  }
  try {
    const { CapacitorBarcodeScanner, CapacitorBarcodeScannerTypeHint } = await import('@capacitor/barcode-scanner');
    const result = await CapacitorBarcodeScanner.scanBarcode({
      hint: CapacitorBarcodeScannerTypeHint.ALL,
      scanInstructions: 'Inquadra il codice a barre del prodotto alimentare',
      scanButton: false,
    });
    const raw = result?.ScanResult || '';
    return {
      supported: true,
      barcode: normalizeBarcode(raw),
      raw,
    };
  } catch (err) {
    const msg = String(err?.message || err || '');
    if (/cancel/i.test(msg)) {
      return { supported: true, cancelled: true, barcode: null };
    }
    throw new Error(`Scansione fotocamera non riuscita: ${msg}`);
  }
}

/** Parser puro del payload JSON di Open Food Facts v2. */
export function parseOpenFoodFactsProduct(payload, ean) {
  const p = payload?.product;
  if (!p || payload?.status === 0) return null;

  const name = String(p.product_name_it || p.product_name || p.generic_name_it || p.generic_name || '').trim();
  if (!name) return null;

  const nut = p.nutriments || {};
  const pickNum = (...keys) => {
    for (const k of keys) {
      const v = Number(nut[k]);
      if (Number.isFinite(v) && v >= 0) return Math.round(v * 100) / 100;
    }
    return 0;
  };

  let kcal = pickNum('energy-kcal_100g', 'energy-kcal_value', 'energy-kcal');
  if (kcal === 0) {
    const kj = pickNum('energy-kj_100g', 'energy_100g');
    if (kj > 0) kcal = Math.round((kj / 4.184) * 100) / 100;
  }

  const rawQty = String(p.quantity || p.serving_size || '').toLowerCase();
  const isLiquid = /\b(ml|cl|l|litr)\b/.test(rawQty);

  return {
    kind: 'food',
    is_public: true,
    name,
    brand: String(p.brands || '').split(',')[0].trim(),
    barcode: normalizeBarcode(ean),
    kcal_per_100: kcal,
    protein_per_100: pickNum('proteins_100g', 'proteins_value', 'proteins'),
    carbs_per_100: pickNum('carbohydrates_100g', 'carbohydrates_value', 'carbohydrates'),
    fat_per_100: pickNum('fat_100g', 'fat_value', 'fat'),
    serving_size: 100,
    serving_unit: isLiquid ? 'ml' : 'g',
    source: 'openfoodfacts',
  };
}

/**
 * Cerca un prodotto per codice a barre:
 * 1. Controlla prima `food_catalog` (cache comunitaria condivisa)
 * 2. Se assente, interroga Open Food Facts API v2 e lo salva subito in `food_catalog` (`source: 'openfoodfacts'`)
 */
export async function lookupBarcode(rawEan, opts = {}) {
  const ean = normalizeBarcode(rawEan);
  if (!ean) throw new Error('Codice a barre non valido (inserisci 8–14 cifre EAN/UPC).');

  // Step 1: Catalogo comunitario locale/Supabase
  const existing = await findCatalogByBarcode(ean, opts);
  if (existing) {
    return { found: true, source: 'catalog', barcode: ean, food: existing };
  }

  // Step 2: Open Food Facts API v2
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    return { found: false, barcode: ean, food: null };
  }

  const url = `${OFF_API_BASE}/${encodeURIComponent(ean)}.json?fields=product_name,product_name_it,generic_name,generic_name_it,brands,nutriments,serving_size,serving_quantity,quantity`;
  const res = await fetchImpl(url, {
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) {
    if (res.status === 404) return { found: false, barcode: ean, food: null };
    throw new Error(`Open Food Facts non raggiungibile (HTTP ${res.status}).`);
  }

  const json = await res.json();
  const parsed = parseOpenFoodFactsProduct(json, ean);
  if (!parsed) {
    return { found: false, barcode: ean, food: null };
  }

  // Salva nel catalogo comunitario così gli utenti successivi lo trovano subito
  let saved = parsed;
  try {
    saved = await createFoodInCatalog(parsed, opts);
  } catch {
    // Se un altro utente lo ha appena inserito in parallelo, proviamo a rileggerlo
    saved = (await findCatalogByBarcode(ean, opts)) || parsed;
  }

  return { found: true, source: 'openfoodfacts', barcode: ean, food: saved };
}
