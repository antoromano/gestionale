// src/mobile/views/m-nutrition.js
// UI Mobile completa "Corpo → Nutrizione" (BLOCCO P3):
// - Selettore temporale unificato Giorno | Settimana | Mese
// - Giorno: anelli SVG Kcal/P/C/G se target ON, oppure riga compatta totali se target OFF
// - Elenco piatto delle voci (nessun pasto, nessun orario), modifica/elimina con Annulla
// - Catalogo comunitario (tutti aggiungono, solo admin modifica/elimina voci pubbliche)
// - Ricette componibili ispezionabili e modificabili ingrediente per ingrediente (+ salva come nuova variante)
// - Barcode nativo iOS + Open Food Facts + Foto IA Vision BYOK (anteprima editabile)
// - ⚙ Impostazioni Nutrizione: Target ON/OFF + valori, Import CSV MFP, Chiave Vision BYOK + test chiave.

import { store } from '../../services/store.js';
import { cloud } from '../../services/cloud.js';
import {
  scaleFoodMacros,
  computeRecipeTotals,
  summarizeNutritionPeriod,
  canEditCatalogItem,
  searchFoodCatalog,
  getTopFoods,
  createFoodInCatalog,
  updateFoodInCatalog,
  deleteFoodInCatalog,
  getEffectiveNutritionEntries,
  getEffectiveNutritionForDate,
  addDiaryEntry,
  updateDiaryEntry,
  deleteDiaryEntry,
  saveRecipeVariant,
  importMfpCsvToNutrition,
} from '../../services/nutrition.js';
import {
  scanBarcodeNative,
  lookupBarcode,
} from '../../services/food-barcode.js';
import {
  VISION_PROVIDERS,
  getVisionByokConfig,
  saveVisionByokConfig,
  captureFoodPhoto,
  analyzeFoodPhotoByok,
  testVisionByokKey,
} from '../../services/food-vision-byok.js';
import { showToast, showToastWithAction } from '../../utils/toast.js';
import { hapticLight, hapticSuccess, hapticWarning } from '../haptics.js';
import {
  getPeriodRange,
  renderTimeScopeBar,
  bindTimeScopeBar,
} from '../time-scope.js';
import { header, openSheet, confirmSheet, mi, esc, todayIso, relativeDay, num } from '../ui.js';

const state = {
  scope: 'day', // 'day' | 'week' | 'month'
  anchorIso: null,
};

const RING_RADIUS = 24;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

function renderRingCard(label, value, target, unit, toneClass) {
  const safeVal = Number(value) || 0;
  const safeTarget = Math.max(1, Number(target) || 1);
  const ratio = Math.min(1, safeVal / safeTarget);
  const offset = RING_CIRCUMFERENCE * (1 - ratio);
  const over = safeVal > safeTarget * 1.05;

  return `
    <div class="m-ring-card">
      <div class="m-ring-svg-wrap">
        <svg class="m-ring-svg" viewBox="0 0 60 60" aria-hidden="true">
          <circle class="m-ring-track" cx="30" cy="30" r="${RING_RADIUS}" />
          <circle
            class="m-ring-fill ${over ? 'tone-red' : toneClass}"
            cx="30"
            cy="30"
            r="${RING_RADIUS}"
            stroke-dasharray="${RING_CIRCUMFERENCE.toFixed(2)}"
            stroke-dashoffset="${offset.toFixed(2)}"
          />
        </svg>
        <div class="m-ring-center">
          <span class="m-ring-val">${esc(num(safeVal, 0) ?? '0')}</span>
        </div>
      </div>
      <div class="m-ring-label">${esc(label)}</div>
      <div class="m-ring-sub">/ ${esc(String(safeTarget))}${esc(unit)}</div>
    </div>`;
}

// ---------------------------------------------------------------------------
// ⚙ Impostazioni Nutrizione (Target ON/OFF, Import CSV MFP, Vision BYOK + test)
// ---------------------------------------------------------------------------

export function openNutritionSettingsSheet(onChange = null) {
  const profile = store.getUserProfile();
  const t = profile.nutrition_targets;
  const vision = getVisionByokConfig();

  return openSheet({
    title: 'Impostazioni Nutrizione',
    body: `
      <div class="m-field">
        <label class="m-switch-row" for="ns-enabled">
          <span>
            <span class="m-switch-title">Target giornalieri & barre ad anello</span>
            <span class="m-hint">Se disattivo mostra solo i totali compatti del giorno senza obiettivi.</span>
          </span>
          <input type="checkbox" class="m-ios-switch" id="ns-enabled" ${t.enabled !== false ? 'checked' : ''} />
        </label>
      </div>

      <div id="ns-targets-box" ${t.enabled === false ? 'hidden' : ''}>
        <div class="m-row2">
          <div class="m-field">
            <label for="ns-kcal">Target Kcal</label>
            <input id="ns-kcal" class="m-input" type="text" inputmode="decimal" pattern="[0-9]*[.,]?[0-9]*" value="${esc(String(t.calories))}" />
          </div>
          <div class="m-field">
            <label for="ns-pro">Proteine (g)</label>
            <input id="ns-pro" class="m-input" type="text" inputmode="decimal" pattern="[0-9]*[.,]?[0-9]*" value="${esc(String(t.protein))}" />
          </div>
        </div>
        <div class="m-row2">
          <div class="m-field">
            <label for="ns-carb">Carboidrati (g)</label>
            <input id="ns-carb" class="m-input" type="text" inputmode="decimal" pattern="[0-9]*[.,]?[0-9]*" value="${esc(String(t.carbs))}" />
          </div>
          <div class="m-field">
            <label for="ns-fat">Grassi (g)</label>
            <input id="ns-fat" class="m-input" type="text" inputmode="decimal" pattern="[0-9]*[.,]?[0-9]*" value="${esc(String(t.fat))}" />
          </div>
        </div>
      </div>

      <div class="m-card m-card-compact m-mb-3">
        <div class="m-card-title m-mb-2">Importa CSV (MyFitnessPal / simili)</div>
        <p class="m-small m-mb-2">Importa il diario alimentare (privato) e aggiunge automaticamente i nuovi alimenti al catalogo comunitario.</p>
        <input type="file" id="ns-csv-file" accept=".csv,.tsv,.txt,text/csv,text/plain,application/csv,application/vnd.ms-excel" class="m-sr" />
        <label for="ns-csv-file" class="m-btn m-btn-sm m-btn-block" id="ns-csv-btn" role="button" tabindex="0">${mi('doc', 17)} Seleziona file CSV</label>
        <div id="ns-csv-status" class="m-small m-mt-2" hidden></div>
      </div>

      <div class="m-card m-card-compact">
        <div class="m-card-title m-mb-2">Foto IA Vision (BYOK — locale)</div>
        <p class="m-small m-mb-2">Usa la tua chiave API personale per stimare i macro da una foto. Resta salvata <strong>solo su questo dispositivo</strong>.</p>
        <div class="m-field">
          <span class="m-label">Provider</span>
          <div class="m-choice-row" id="ns-vis-prov">
            ${VISION_PROVIDERS.map(p => `
              <button type="button" class="m-pill" data-vis-p="${p.id}" aria-pressed="${vision.provider === p.id ? 'true' : 'false'}">${esc(p.id === 'gemini' ? 'Gemini' : p.id === 'openai' ? 'OpenAI' : 'Claude')}</button>`).join('')}
          </div>
        </div>
        <div class="m-field">
          <label for="ns-vis-key">Chiave API personale</label>
          <input id="ns-vis-key" class="m-input" type="password" value="${esc(vision.apiKey)}" placeholder="Lascia vuoto per disattivare Foto IA" autocomplete="off" />
        </div>
        <div class="m-btn-row">
          <button type="button" class="m-btn m-btn-sm" id="ns-vis-test">Testa chiave</button>
          <button type="button" class="m-btn m-btn-sm" id="ns-vis-clear">Rimuovi chiave</button>
        </div>
        <div id="ns-vis-status" class="m-small m-mt-2" hidden></div>
      </div>`,
    footer: `
      <button type="button" class="m-btn m-btn-auto" data-sheet-close>Annulla</button>
      <button type="button" class="m-btn m-btn-primary" id="ns-save">Salva impostazioni</button>`,
    onMount(el, close) {
      let pickedProvider = vision.provider;
      const enabledEl = el.querySelector('#ns-enabled');
      const targetsBox = el.querySelector('#ns-targets-box');

      enabledEl.addEventListener('change', () => {
        hapticLight();
        targetsBox.hidden = !enabledEl.checked;
      });

      el.querySelectorAll('[data-vis-p]').forEach(btn => {
        btn.addEventListener('click', () => {
          pickedProvider = btn.dataset.visP;
          hapticLight();
          el.querySelectorAll('[data-vis-p]').forEach(x => x.setAttribute('aria-pressed', x === btn ? 'true' : 'false'));
        });
      });

      // Import CSV MFP
      const csvInput = el.querySelector('#ns-csv-file');
      const csvStatus = el.querySelector('#ns-csv-status');
      csvInput.addEventListener('change', async () => {
        const file = csvInput.files?.[0];
        if (!file) return;
        csvStatus.hidden = false;
        csvStatus.textContent = 'Lettura file CSV in corso…';
        try {
          const text = await file.text();
          const res = await importMfpCsvToNutrition(text, {
            onProgress: ({ phase, done, total }) => {
              if (phase === 'catalog') {
                csvStatus.textContent = total ? `Allineamento catalogo alimenti (${done}/${total})…` : 'Allineamento catalogo alimenti…';
              } else if (phase === 'diary') {
                csvStatus.textContent = `Salvataggio ${total} voci nel diario…`;
              }
            },
          });
          hapticSuccess();
          csvStatus.textContent = `Importate ${res.importedEntries} voci (${res.addedCatalogFoods} nuovi cibi aggiunti al catalogo).`;
          showToast(`Import CSV completato: ${res.importedEntries} voci.`, 'success', 3200);
          onChange?.();
        } catch (err) {
          hapticWarning();
          csvStatus.textContent = `Errore importazione: ${err.message}`;
        } finally {
          csvInput.value = '';
        }
      });

      // Test & rimozione chiave Vision BYOK
      const visStatus = el.querySelector('#ns-vis-status');
      el.querySelector('#ns-vis-test').addEventListener('click', async (ev) => {
        const key = el.querySelector('#ns-vis-key').value.trim();
        if (!key) {
          visStatus.hidden = false;
          visStatus.textContent = 'Inserisci prima una chiave API da verificare.';
          return;
        }
        ev.currentTarget.disabled = true;
        visStatus.hidden = false;
        visStatus.textContent = 'Verifica chiave in corso…';
        try {
          await testVisionByokKey({ provider: pickedProvider, apiKey: key });
          hapticSuccess();
          visStatus.textContent = 'Chiave valida e pronta per Foto IA.';
        } catch (err) {
          hapticWarning();
          visStatus.textContent = err.message;
        } finally {
          ev.currentTarget.disabled = false;
        }
      });

      el.querySelector('#ns-vis-clear').addEventListener('click', () => {
        el.querySelector('#ns-vis-key').value = '';
        saveVisionByokConfig({ provider: pickedProvider, apiKey: '' });
        visStatus.hidden = false;
        visStatus.textContent = 'Chiave rimossa dal dispositivo.';
        hapticLight();
      });

      const parseIntOr = (val, fallback) => {
        const n = Math.round(Number(String(val ?? '').trim().replace(',', '.')));
        return Number.isFinite(n) && n > 0 ? n : fallback;
      };

      el.querySelector('#ns-save').addEventListener('click', () => {
        store.updateUserProfile({
          nutrition_targets: {
            enabled: Boolean(enabledEl.checked),
            calories: parseIntOr(el.querySelector('#ns-kcal').value, t.calories),
            protein: parseIntOr(el.querySelector('#ns-pro').value, t.protein),
            carbs: parseIntOr(el.querySelector('#ns-carb').value, t.carbs),
            fat: parseIntOr(el.querySelector('#ns-fat').value, t.fat),
          },
        });
        saveVisionByokConfig({
          provider: pickedProvider,
          apiKey: el.querySelector('#ns-vis-key').value.trim(),
        });
        hapticSuccess();
        close();
        showToast('Impostazioni Nutrizione salvate.', 'success', 2400);
        onChange?.();
      });
    },
  });
}

// ---------------------------------------------------------------------------
// Sheet Creazione / Modifica Alimento nel Catalogo Comunitario
// ---------------------------------------------------------------------------

function openFoodCatalogFormSheet({ food = null, initialName = '', initialBarcode = '', onSaved } = {}) {
  const isEdit = Boolean(food?.id);
  const unit = food?.serving_unit || 'g';

  return openSheet({
    title: isEdit ? 'Modifica alimento (Admin)' : 'Nuovo alimento comunitario',
    body: `
      <p class="m-small m-mb-3">${isEdit ? 'Le modifiche saranno visibili a tutti gli utenti del catalogo.' : 'L\'alimento verrà condiviso nel catalogo comunitario (stile MyFitnessPal).'}</p>
      <div class="m-field">
        <label for="fc-name">Nome alimento *</label>
        <input id="fc-name" class="m-input" type="text" value="${esc(food?.name || initialName)}" placeholder="es. Yogurt greco Fage 0%" autocomplete="off" />
      </div>
      <div class="m-row2">
        <div class="m-field">
          <label for="fc-brand">Marca (opz.)</label>
          <input id="fc-brand" class="m-input" type="text" value="${esc(food?.brand || '')}" placeholder="es. Fage, Barilla" autocomplete="off" />
        </div>
        <div class="m-field">
          <label for="fc-unit">Unità base</label>
          <select id="fc-unit" class="m-select">
            <option value="g" ${unit === 'g' ? 'selected' : ''}>per 100 g</option>
            <option value="ml" ${unit === 'ml' ? 'selected' : ''}>per 100 ml</option>
            <option value="pz" ${unit === 'pz' ? 'selected' : ''}>per 1 pz</option>
          </select>
        </div>
      </div>
      <div class="m-row2">
        <div class="m-field">
          <label for="fc-kcal">Calorie (kcal) *</label>
          <input id="fc-kcal" class="m-input" type="text" inputmode="decimal" value="${esc(food?.kcal_per_100 ?? '')}" placeholder="es. 165" />
        </div>
        <div class="m-field">
          <label for="fc-pro">Proteine (g)</label>
          <input id="fc-pro" class="m-input" type="text" inputmode="decimal" value="${esc(food?.protein_per_100 ?? 0)}" />
        </div>
      </div>
      <div class="m-row2">
        <div class="m-field">
          <label for="fc-carbs">Carboidrati (g)</label>
          <input id="fc-carbs" class="m-input" type="text" inputmode="decimal" value="${esc(food?.carbs_per_100 ?? 0)}" />
        </div>
        <div class="m-field">
          <label for="fc-fat">Grassi (g)</label>
          <input id="fc-fat" class="m-input" type="text" inputmode="decimal" value="${esc(food?.fat_per_100 ?? 0)}" />
        </div>
      </div>
      <div class="m-field">
        <label for="fc-barcode">Barcode EAN (opz.)</label>
        <input id="fc-barcode" class="m-input" type="text" inputmode="numeric" value="${esc(food?.barcode || initialBarcode)}" placeholder="es. 8076800195057" />
      </div>
      <div id="fc-err" class="m-error" hidden></div>`,
    footer: `
      ${isEdit ? '<button type="button" class="m-btn m-btn-danger m-btn-auto" id="fc-del">Elimina</button>' : '<button type="button" class="m-btn m-btn-auto" data-sheet-close>Annulla</button>'}
      <button type="button" class="m-btn m-btn-primary" id="fc-save">${isEdit ? 'Salva modifiche' : 'Salva nel catalogo'}</button>`,
    onMount(el, close) {
      const errBox = el.querySelector('#fc-err');
      el.querySelector('#fc-save').addEventListener('click', async (ev) => {
        const name = el.querySelector('#fc-name').value.trim();
        if (!name) {
          errBox.textContent = 'Inserisci il nome dell\'alimento.';
          errBox.hidden = false;
          return;
        }
        const serving_unit = el.querySelector('#fc-unit').value || 'g';
        const payload = {
          kind: 'food',
          is_public: true,
          name,
          brand: el.querySelector('#fc-brand').value.trim(),
          barcode: el.querySelector('#fc-barcode').value.trim() || null,
          serving_unit,
          serving_size: serving_unit === 'pz' ? 1 : 100,
          kcal_per_100: Number(String(el.querySelector('#fc-kcal').value).replace(',', '.')) || 0,
          protein_per_100: Number(String(el.querySelector('#fc-pro').value).replace(',', '.')) || 0,
          carbs_per_100: Number(String(el.querySelector('#fc-carbs').value).replace(',', '.')) || 0,
          fat_per_100: Number(String(el.querySelector('#fc-fat').value).replace(',', '.')) || 0,
        };
        ev.currentTarget.disabled = true;
        try {
          const saved = isEdit
            ? await updateFoodInCatalog(food.id, payload)
            : await createFoodInCatalog(payload);
          hapticSuccess();
          close();
          showToast(isEdit ? 'Alimento aggiornato.' : `"${saved.name}" aggiunto al catalogo.`, 'success', 2600);
          onSaved?.(saved);
        } catch (err) {
          ev.currentTarget.disabled = false;
          errBox.textContent = err.message;
          errBox.hidden = false;
        }
      });

      el.querySelector('#fc-del')?.addEventListener('click', () => {
        confirmSheet({
          title: 'Elimina dal catalogo',
          message: `Vuoi rimuovere "${food.name}" dal catalogo comunitario? I log passati degli utenti resteranno intatti.`,
          confirmLabel: 'Elimina',
          danger: true,
          onConfirm: async () => {
            await deleteFoodInCatalog(food.id);
            hapticWarning();
            showToast('Alimento rimosso dal catalogo.', 'info', 2500);
            onSaved?.(null);
          },
        });
      });
    },
  });
}

// ---------------------------------------------------------------------------
// Sheet Composizione Ricetta (nuova ricetta comunitaria o modifica per log)
// ---------------------------------------------------------------------------

function openRecipeBuilderSheet({
  title = 'Nuova ricetta componibile',
  initialName = '',
  initialIngredients = [],
  logDate = todayIso(),
  entryId = null,
  onChange = null,
} = {}) {
  let ingredients = computeRecipeTotals(initialIngredients).ingredients;
  let searchResults = [];

  return openSheet({
    title,
    body: `
      <div class="m-field">
        <label for="rb-name">Nome ricetta *</label>
        <input id="rb-name" class="m-input" type="text" value="${esc(initialName)}" placeholder="es. Bowl Riso, Pollo e Avocado" autocomplete="off" />
      </div>

      <div class="m-card m-card-compact m-mb-3" id="rb-totals-box"></div>

      <div class="m-field">
        <span class="m-label">Ingredienti (modifica quantità o rimuovi liberamente)</span>
        <div class="m-list" id="rb-ing-list"></div>
      </div>

      <div class="m-field">
        <label for="rb-search">Aggiungi ingrediente dal catalogo</label>
        <input id="rb-search" class="m-input" type="search" placeholder="Cerca alimento (es. riso, pollo, olio)…" autocomplete="off" />
        <div class="m-list m-mt-2" id="rb-search-list" hidden></div>
      </div>
      <div id="rb-err" class="m-error" hidden></div>`,
    footer: entryId
      ? `
        <button type="button" class="m-btn m-btn-danger m-btn-auto" id="rb-del-entry">Elimina</button>
        <button type="button" class="m-btn m-btn-auto" id="rb-save-variant">Variante</button>
        <button type="button" class="m-btn m-btn-primary" id="rb-commit">Aggiorna log</button>`
      : `
        <button type="button" class="m-btn m-btn-auto" id="rb-save-only">Salva ricetta</button>
        <button type="button" class="m-btn m-btn-primary" id="rb-commit">Salva e aggiungi</button>`,
    onMount(el, close) {
      const totalsBox = el.querySelector('#rb-totals-box');
      const ingList = el.querySelector('#rb-ing-list');
      const searchList = el.querySelector('#rb-search-list');
      const errBox = el.querySelector('#rb-err');

      const paint = () => {
        const totals = computeRecipeTotals(ingredients);
        ingredients = totals.ingredients;
        totalsBox.innerHTML = `
          <div class="m-row-title">${totals.calories_kcal} kcal totali</div>
          <div class="m-small">P ${totals.protein_g}g · C ${totals.carbs_g}g · G ${totals.fat_g}g${totals.total_weight_g ? ` · ~${totals.total_weight_g}g` : ''}</div>`;

        ingList.innerHTML = ingredients.length ? ingredients.map((ing, idx) => `
          <div class="m-row">
            <span class="m-row-main">
              <span class="m-row-title">${esc(ing.name)}</span>
              <span class="m-row-sub">${ing.calories_kcal} kcal · P${ing.protein_g} C${ing.carbs_g} G${ing.fat_g}</span>
            </span>
            <span class="m-row-end">
              <input type="text" inputmode="decimal" class="m-input m-ing-qty" data-ing-qty="${idx}" value="${esc(String(ing.quantity))}" style="width:68px;min-height:36px;padding:6px 8px;text-align:right;" aria-label="Quantità ${esc(ing.name)}" />
              <span class="m-small">${esc(ing.unit)}</span>
              <button type="button" class="m-icon-btn m-icon-btn-sm m-icon-btn-danger" data-ing-rem="${idx}" aria-label="Rimuovi ingrediente">${mi('close', 15)}</button>
            </span>
          </div>`).join('') : '<div class="m-empty">Aggiungi almeno un ingrediente cercandolo qui sotto.</div>';
      };

      paint();

      ingList.addEventListener('change', (e) => {
        const inp = e.target.closest('[data-ing-qty]');
        if (!inp) return;
        const idx = Number(inp.dataset.ingQty);
        const val = Number(String(inp.value).replace(',', '.'));
        if (Number.isFinite(val) && val > 0 && ingredients[idx]) {
          ingredients[idx] = { ...ingredients[idx], quantity: val };
          paint();
        }
      });

      ingList.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-ing-rem]');
        if (!btn) return;
        const idx = Number(btn.dataset.ingRem);
        ingredients.splice(idx, 1);
        hapticLight();
        paint();
      });

      let timer = null;
      el.querySelector('#rb-search').addEventListener('input', (e) => {
        const q = e.target.value.trim();
        clearTimeout(timer);
        if (!q) {
          searchList.hidden = true;
          return;
        }
        timer = setTimeout(async () => {
          searchResults = await searchFoodCatalog({ query: q, kind: 'food', limit: 12 });
          searchList.hidden = false;
          searchList.innerHTML = searchResults.length ? searchResults.map((f, idx) => `
            <button type="button" class="m-row" data-add-ing="${idx}">
              <span class="m-row-main">
                <span class="m-row-title">${esc(f.name)}</span>
                <span class="m-row-sub">${Math.round(f.kcal_per_100)} kcal / ${f.serving_unit === 'pz' ? '1 pz' : `100 ${f.serving_unit}`}</span>
              </span>
              <span class="m-row-end"><span class="m-tag green">+ Aggiungi</span></span>
            </button>`).join('') : '<div class="m-empty">Nessun alimento trovato.</div>';
        }, 160);
      });

      searchList.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-add-ing]');
        if (!btn) return;
        const f = searchResults[Number(btn.dataset.addIng)];
        if (!f) return;
        ingredients.push({
          food_id: f.id,
          name: f.name,
          quantity: f.serving_unit === 'pz' ? (Number(f.serving_size) || 1) : 100,
          unit: f.serving_unit || 'g',
          kcal_per_100: f.kcal_per_100,
          protein_per_100: f.protein_per_100,
          carbs_per_100: f.carbs_per_100,
          fat_per_100: f.fat_per_100,
          serving_size: f.serving_size,
          serving_unit: f.serving_unit,
        });
        hapticLight();
        el.querySelector('#rb-search').value = '';
        searchList.hidden = true;
        paint();
      });

      const validate = () => {
        const name = el.querySelector('#rb-name').value.trim();
        if (!name) {
          errBox.textContent = 'Inserisci il nome della ricetta.';
          errBox.hidden = false;
          return null;
        }
        if (!ingredients.length) {
          errBox.textContent = 'Aggiungi almeno un ingrediente.';
          errBox.hidden = false;
          return null;
        }
        errBox.hidden = true;
        return name;
      };

      el.querySelector('#rb-save-only')?.addEventListener('click', async () => {
        const name = validate();
        if (!name) return;
        try {
          await saveRecipeVariant({ name, ingredients, is_public: true });
          hapticSuccess();
          close();
          showToast(`Ricetta "${name}" salvata nel catalogo.`, 'success', 2600);
          onChange?.();
        } catch (err) {
          errBox.textContent = err.message;
          errBox.hidden = false;
        }
      });

      el.querySelector('#rb-save-variant')?.addEventListener('click', async () => {
        const name = validate();
        if (!name) return;
        try {
          const variantName = name.includes('(variante)') ? name : `${name} (variante)`;
          await saveRecipeVariant({ name: variantName, ingredients, is_public: true });
          hapticSuccess();
          showToast(`Variante "${variantName}" salvata nel catalogo.`, 'success', 2600);
        } catch (err) {
          errBox.textContent = err.message;
          errBox.hidden = false;
        }
      });

      el.querySelector('#rb-commit').addEventListener('click', async (ev) => {
        const name = validate();
        if (!name) return;
        ev.currentTarget.disabled = true;
        try {
          if (entryId) {
            const res = updateDiaryEntry(entryId, { food_name: name, recipe_ingredients: ingredients });
            hapticSuccess();
            close();
            onChange?.();
            showToastWithAction(`Ricetta "${name}" aggiornata.`, 'Annulla', () => {
              res?.undo?.();
              onChange?.();
            }, { durationMs: 5000 });
          } else {
            const created = await saveRecipeVariant({ name, ingredients, is_public: true });
            const logged = await addDiaryEntry({
              log_date: logDate,
              food: created,
              quantity: 1,
              unit: 'pz',
              is_recipe: true,
              recipe_ingredients: ingredients,
            });
            hapticSuccess();
            close();
            onChange?.();
            showToastWithAction(`Aggiunta ricetta: ${name}`, 'Annulla', () => {
              logged.undo();
              onChange?.();
            }, { durationMs: 6000 });
          }
        } catch (err) {
          ev.currentTarget.disabled = false;
          errBox.textContent = err.message;
          errBox.hidden = false;
        }
      });

      el.querySelector('#rb-del-entry')?.addEventListener('click', () => {
        const res = deleteDiaryEntry(entryId);
        hapticWarning();
        close();
        onChange?.();
        showToastWithAction('Ricetta rimossa dal diario.', 'Annulla', () => {
          res?.undo?.();
          hapticSuccess();
          onChange?.();
        }, { durationMs: 5000 });
      });
    },
  });
}

// ---------------------------------------------------------------------------
// Sheet Modifica Voce Diario (Alimento semplice o Ricetta)
// ---------------------------------------------------------------------------

function openEditDiaryEntrySheet(entry, onChange) {
  if (entry.is_recipe && Array.isArray(entry.recipe_ingredients) && entry.recipe_ingredients.length) {
    return openRecipeBuilderSheet({
      title: `Ricetta · ${entry.food_name}`,
      initialName: entry.food_name,
      initialIngredients: entry.recipe_ingredients,
      logDate: entry.log_date,
      entryId: entry.id,
      onChange,
    });
  }

  return openSheet({
    title: entry.food_name,
    body: `
      <div class="m-row2">
        <div class="m-field">
          <label for="ed-qty">Quantità (${esc(entry.unit || 'g')})</label>
          <input id="ed-qty" class="m-input" type="text" inputmode="decimal" value="${esc(String(entry.quantity ?? 100))}" />
        </div>
        <div class="m-field">
          <label for="ed-kcal">Calorie (kcal)</label>
          <input id="ed-kcal" class="m-input" type="text" inputmode="decimal" value="${esc(String(entry.calories_kcal ?? 0))}" />
        </div>
      </div>
      <div class="m-row2">
        <div class="m-field">
          <label for="ed-pro">Proteine (g)</label>
          <input id="ed-pro" class="m-input" type="text" inputmode="decimal" value="${esc(String(entry.protein_g ?? 0))}" />
        </div>
        <div class="m-field">
          <label for="ed-carbs">Carbo (g)</label>
          <input id="ed-carbs" class="m-input" type="text" inputmode="decimal" value="${esc(String(entry.carbs_g ?? 0))}" />
        </div>
      </div>
      <div class="m-field">
        <label for="ed-fat">Grassi (g)</label>
        <input id="ed-fat" class="m-input" type="text" inputmode="decimal" value="${esc(String(entry.fat_g ?? 0))}" />
      </div>`,
    footer: `
      <button type="button" class="m-btn m-btn-danger m-btn-auto" id="ed-del">Elimina</button>
      <button type="button" class="m-btn m-btn-primary" id="ed-save">Salva</button>`,
    onMount(el, close) {
      const qtyInp = el.querySelector('#ed-qty');
      const baseQty = Number(entry.quantity) || 0;
      // Riscala automaticamente i macro quando cambia la quantità
      qtyInp.addEventListener('input', () => {
        const nextQty = Number(String(qtyInp.value).replace(',', '.'));
        if (!Number.isFinite(nextQty) || nextQty <= 0 || baseQty <= 0) return;
        const ratio = nextQty / baseQty;
        el.querySelector('#ed-kcal').value = String(Math.round((Number(entry.calories_kcal) || 0) * ratio));
        el.querySelector('#ed-pro').value = String(Math.round((Number(entry.protein_g) || 0) * ratio * 10) / 10);
        el.querySelector('#ed-carbs').value = String(Math.round((Number(entry.carbs_g) || 0) * ratio * 10) / 10);
        el.querySelector('#ed-fat').value = String(Math.round((Number(entry.fat_g) || 0) * ratio * 10) / 10);
      });

      el.querySelector('#ed-save').addEventListener('click', () => {
        const res = updateDiaryEntry(entry.id, {
          quantity: Number(String(qtyInp.value).replace(',', '.')) || entry.quantity,
          calories_kcal: Number(String(el.querySelector('#ed-kcal').value).replace(',', '.')) || 0,
          protein_g: Number(String(el.querySelector('#ed-pro').value).replace(',', '.')) || 0,
          carbs_g: Number(String(el.querySelector('#ed-carbs').value).replace(',', '.')) || 0,
          fat_g: Number(String(el.querySelector('#ed-fat').value).replace(',', '.')) || 0,
        });
        hapticSuccess();
        close();
        onChange?.();
        showToastWithAction('Voce aggiornata.', 'Annulla', () => {
          res?.undo?.();
          onChange?.();
        }, { durationMs: 5000 });
      });

      el.querySelector('#ed-del').addEventListener('click', () => {
        const res = deleteDiaryEntry(entry.id);
        hapticWarning();
        close();
        onChange?.();
        showToastWithAction(`${entry.food_name} eliminato.`, 'Annulla', () => {
          res?.undo?.();
          hapticSuccess();
          onChange?.();
        }, { durationMs: 5000 });
      });
    },
  });
}

// ---------------------------------------------------------------------------
// Sheet Barcode Scanner + Open Food Facts
// ---------------------------------------------------------------------------

export async function openBarcodeFlow({ date = todayIso(), onChange } = {}) {
  let scanned = null;
  try {
    const res = await scanBarcodeNative();
    if (res?.cancelled) return;
    if (res?.barcode) scanned = res.barcode;
  } catch (err) {
    showToast(err.message, 'error', 3500);
  }

  return openSheet({
    title: 'Scansione Barcode (EAN)',
    body: `
      <p class="m-small m-mb-3">Cerca prima nel catalogo comunitario e poi su <strong>Open Food Facts</strong> (salvando il prodotto per tutta la community).</p>
      <div class="m-field">
        <label for="bc-ean">Codice a barre (EAN / UPC)</label>
        <div style="display:flex;gap:8px;">
          <input id="bc-ean" class="m-input" style="flex:1;" type="text" inputmode="numeric" value="${esc(scanned || '')}" placeholder="es. 8076800195057" autocomplete="off" />
          <button type="button" class="m-btn m-btn-primary m-btn-auto" id="bc-lookup">Cerca</button>
        </div>
      </div>
      <div id="bc-result"></div>`,
    footer: '<button type="button" class="m-btn" data-sheet-close>Chiudi</button>',
    onMount(el, close) {
      const eanInput = el.querySelector('#bc-ean');
      const resultBox = el.querySelector('#bc-result');

      const runLookup = async () => {
        const ean = eanInput.value.trim();
        if (!ean) return;
        resultBox.innerHTML = '<p class="m-muted">Ricerca prodotto in corso…</p>';
        try {
          const res = await lookupBarcode(ean);
          if (!res.found) {
            resultBox.innerHTML = `
              <div class="m-card m-card-compact">
                <div class="m-row-title m-mb-2">Prodotto non trovato (${esc(res.barcode)})</div>
                <p class="m-small m-mb-2">Puoi aggiungerlo subito al catalogo comunitario con i valori in etichetta.</p>
                <button type="button" class="m-btn m-btn-primary m-btn-sm m-btn-block" id="bc-create-manual">+ Aggiungi manualmente</button>
              </div>`;
            resultBox.querySelector('#bc-create-manual').addEventListener('click', () => {
              close();
              setTimeout(() => openFoodCatalogFormSheet({
                initialBarcode: res.barcode,
                onSaved: (food) => {
                  if (food) openAddFoodSheet({ date, initialPicked: food, onChange });
                },
              }), 0);
            });
            return;
          }

          const f = res.food;
          hapticSuccess();
          resultBox.innerHTML = `
            <div class="m-card m-card-compact">
              <div class="m-row-title">${esc(f.name)}</div>
              <div class="m-small m-mb-2">${esc([f.brand, res.source === 'openfoodfacts' ? 'Open Food Facts' : 'Catalogo'].filter(Boolean).join(' · '))} · ${Math.round(f.kcal_per_100)} kcal / 100${esc(f.serving_unit)}</div>
              <div style="display:flex;gap:8px;align-items:center;">
                <input id="bc-qty" class="m-input" style="flex:1;" type="text" inputmode="decimal" value="${esc(String(f.serving_size || 100))}" />
                <span class="m-small">${esc(f.serving_unit || 'g')}</span>
                <button type="button" class="m-btn m-btn-primary m-btn-auto" id="bc-log">Aggiungi</button>
              </div>
            </div>`;
          resultBox.querySelector('#bc-log').addEventListener('click', async () => {
            const qty = Number(String(resultBox.querySelector('#bc-qty').value).replace(',', '.')) || 100;
            const logged = await addDiaryEntry({ log_date: date, food: f, quantity: qty, unit: f.serving_unit || 'g' });
            hapticSuccess();
            close();
            onChange?.();
            showToastWithAction(`Aggiunto: ${f.name} (${qty}${f.serving_unit || 'g'})`, 'Annulla', () => {
              logged.undo();
              onChange?.();
            }, { durationMs: 6000 });
          });
        } catch (err) {
          hapticWarning();
          resultBox.innerHTML = `<div class="m-error">${esc(err.message)}</div>`;
        }
      };

      el.querySelector('#bc-lookup').addEventListener('click', runLookup);
      if (scanned) runLookup();
    },
  });
}

// ---------------------------------------------------------------------------
// Sheet Foto IA Vision (BYOK) con anteprima editabile prima di salvare
// ---------------------------------------------------------------------------

export async function openVisionPhotoFlow({ date = todayIso(), onChange } = {}) {
  const cfg = getVisionByokConfig();
  if (!cfg.isConfigured) {
    showToast('Configura la tua chiave API personale in ⚙ Impostazioni Nutrizione per usare Foto IA.', 'info', 4000);
    return openNutritionSettingsSheet(onChange);
  }

  let photo;
  try {
    photo = await captureFoodPhoto();
  } catch (err) {
    showToast(`Fotocamera non disponibile: ${err.message}`, 'error', 3500);
    return;
  }
  if (!photo) return;

  const loading = showToast('Analisi Foto IA in corso…', 'info', 30000);
  let estimate;
  try {
    estimate = await analyzeFoodPhotoByok(photo);
  } catch (err) {
    loading?.remove?.();
    hapticWarning();
    showToast(err.message, 'error', 4500);
    return;
  }
  loading?.remove?.();

  let draftItems = estimate.items || [];
  if (!draftItems.length) {
    showToast('Nessun alimento riconosciuto nella foto. Riprova o inserisci manualmente.', 'info', 3500);
    return;
  }

  return openSheet({
    title: 'Anteprima Foto IA (editabile)',
    body: `
      ${estimate.notes ? `<p class="m-small m-mb-2">${esc(estimate.notes)}</p>` : ''}
      <p class="m-small m-mb-3">Verifica e correggi quantità o macro prima di salvare nel diario.</p>
      <div id="vis-items-list" class="m-section"></div>`,
    footer: `
      <button type="button" class="m-btn m-btn-auto" data-sheet-close>Annulla</button>
      <button type="button" class="m-btn m-btn-primary" id="vis-commit">Salva nel diario</button>`,
    onMount(el, close) {
      const host = el.querySelector('#vis-items-list');
      const paint = () => {
        host.innerHTML = draftItems.map((it, idx) => `
          <div class="m-card m-card-compact">
            <div style="display:flex;gap:8px;align-items:center;margin-bottom:8px;">
              <input type="text" class="m-input" style="flex:1;" data-vi-field="name" data-vi-idx="${idx}" value="${esc(it.name)}" />
              <button type="button" class="m-icon-btn m-icon-btn-sm m-icon-btn-danger" data-vi-rem="${idx}" aria-label="Rimuovi">${mi('close', 15)}</button>
            </div>
            <div style="display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:6px;">
              <div><label class="m-small">Qtà (${esc(it.unit)})</label><input class="m-input" type="text" inputmode="decimal" data-vi-field="quantity" data-vi-idx="${idx}" value="${it.quantity}" style="padding:6px;min-height:36px;" /></div>
              <div><label class="m-small">Kcal</label><input class="m-input" type="text" inputmode="decimal" data-vi-field="calories_kcal" data-vi-idx="${idx}" value="${it.calories_kcal}" style="padding:6px;min-height:36px;" /></div>
              <div><label class="m-small">P (g)</label><input class="m-input" type="text" inputmode="decimal" data-vi-field="protein_g" data-vi-idx="${idx}" value="${it.protein_g}" style="padding:6px;min-height:36px;" /></div>
              <div><label class="m-small">C (g)</label><input class="m-input" type="text" inputmode="decimal" data-vi-field="carbs_g" data-vi-idx="${idx}" value="${it.carbs_g}" style="padding:6px;min-height:36px;" /></div>
              <div><label class="m-small">G (g)</label><input class="m-input" type="text" inputmode="decimal" data-vi-field="fat_g" data-vi-idx="${idx}" value="${it.fat_g}" style="padding:6px;min-height:36px;" /></div>
            </div>
          </div>`).join('');
      };
      paint();

      host.addEventListener('input', (e) => {
        const inp = e.target.closest('[data-vi-field]');
        if (!inp) return;
        const idx = Number(inp.dataset.viIdx);
        const f = inp.dataset.viField;
        if (!draftItems[idx]) return;
        draftItems[idx][f] = f === 'name' ? inp.value : (Number(String(inp.value).replace(',', '.')) || 0);
      });

      host.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-vi-rem]');
        if (!btn) return;
        draftItems.splice(Number(btn.dataset.viRem), 1);
        hapticLight();
        paint();
      });

      el.querySelector('#vis-commit').addEventListener('click', async () => {
        const valid = draftItems.filter(it => String(it.name || '').trim());
        if (!valid.length) return;
        const undos = [];
        for (const it of valid) {
          const res = await addDiaryEntry({
            log_date: date,
            custom_name: it.name,
            quantity: it.quantity,
            unit: it.unit,
            custom_macros: it,
          });
          undos.push(res.undo);
        }
        hapticSuccess();
        close();
        onChange?.();
        showToastWithAction(`Salvate ${valid.length} voci da Foto IA.`, 'Annulla', () => {
          undos.forEach(fn => fn());
          onChange?.();
        }, { durationMs: 6000 });
      });
    },
  });
}

// ---------------------------------------------------------------------------
// Sheet Principale "+ Aggiungi al Diario" (Catalogo Comunitario + Ricette)
// ---------------------------------------------------------------------------

export async function openAddFoodSheet({ date = todayIso(), initialPicked = null, onChange = null } = {}) {
  let kindFilter = 'all'; // 'all' | 'food' | 'recipe'
  let query = '';
  let picked = initialPicked;
  let pickedIngredients = initialPicked?.kind === 'recipe'
    ? computeRecipeTotals(initialPicked.ingredients || []).ingredients
    : null;
  let results = await getTopFoods(20);

  return openSheet({
    title: `Aggiungi · ${relativeDay(date)}`,
    body: `
      <div class="m-btn-row m-mb-2">
        <button type="button" class="m-btn m-btn-sm" id="af-new-food">+ Alimento</button>
        <button type="button" class="m-btn m-btn-sm" id="af-new-recipe">+ Ricetta</button>
        <button type="button" class="m-btn m-btn-sm" id="af-barcode">Barcode</button>
      </div>
      <div class="m-seg m-mb-2" role="group" aria-label="Tipo catalogo">
        <button type="button" data-af-kind="all" aria-pressed="true">Tutti</button>
        <button type="button" data-af-kind="food" aria-pressed="false">Alimenti</button>
        <button type="button" data-af-kind="recipe" aria-pressed="false">Ricette</button>
      </div>
      <input type="search" id="af-search" class="m-input m-mb-2" placeholder="Cerca tra gli alimenti e ricette…" autocomplete="off" />
      <div id="af-picked-box"></div>
      <div class="m-list" id="af-list"></div>`,
    footer: '<button type="button" class="m-btn" data-sheet-close>Chiudi</button>',
    onMount(el, close) {
      const listEl = el.querySelector('#af-list');
      const pickedBox = el.querySelector('#af-picked-box');

      const paintPicked = () => {
        if (!picked) {
          pickedBox.innerHTML = '';
          return;
        }
        const editable = canEditCatalogItem(picked);
        if (picked.kind === 'recipe') {
          const totals = computeRecipeTotals(pickedIngredients || picked.ingredients || []);
          pickedIngredients = totals.ingredients;
          pickedBox.innerHTML = `
            <div class="m-card m-card-compact m-mb-2">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px;">
                <span class="m-row-title">${esc(picked.name)} <span class="m-tag purple">Ricetta</span></span>
                <button type="button" class="m-link" id="af-customize-rec" style="min-height:32px;">Personalizza</button>
              </div>
              <div class="m-small m-mb-2">
                ${totals.calories_kcal} kcal · P${totals.protein_g}g · C${totals.carbs_g}g · G${totals.fat_g}g
              </div>
              <div class="m-small m-mb-2">${esc(totals.ingredients.map(i => `${i.name} (${i.quantity}${i.unit})`).join(', '))}</div>
              <div style="display:flex;gap:8px;align-items:center;">
                <input type="text" inputmode="decimal" id="af-qty" class="m-input" style="flex:1;" value="1" />
                <span class="m-small">porz.</span>
                <button type="button" class="m-btn m-btn-primary m-btn-auto" id="af-log-btn">Aggiungi</button>
              </div>
            </div>`;
          pickedBox.querySelector('#af-customize-rec')?.addEventListener('click', () => {
            close();
            setTimeout(() => openRecipeBuilderSheet({
              title: `Personalizza · ${picked.name}`,
              initialName: picked.name,
              initialIngredients: pickedIngredients,
              logDate: date,
              onChange,
            }), 0);
          });
        } else {
          const defQty = picked.serving_unit === 'pz' ? (Number(picked.serving_size) || 1) : 100;
          const m = scaleFoodMacros(picked, defQty);
          pickedBox.innerHTML = `
            <div class="m-card m-card-compact m-mb-2">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px;">
                <span class="m-row-title">${esc(picked.name)}${picked.brand ? ` <span class="m-small">· ${esc(picked.brand)}</span>` : ''}</span>
                ${editable ? '<button type="button" class="m-link" id="af-admin-edit" style="min-height:32px;">Modifica</button>' : ''}
              </div>
              <div class="m-small m-mb-2" id="af-macro-prev">
                ${m.calories_kcal} kcal · P ${m.protein_g}g · C ${m.carbs_g}g · G ${m.fat_g}g
              </div>
              <div style="display:flex;gap:8px;align-items:center;">
                <input type="text" inputmode="decimal" id="af-qty" class="m-input" style="flex:1;" value="${esc(String(defQty))}" />
                <span class="m-small">${esc(picked.serving_unit || 'g')}</span>
                <button type="button" class="m-btn m-btn-primary m-btn-auto" id="af-log-btn">Aggiungi</button>
              </div>
            </div>`;

          pickedBox.querySelector('#af-qty')?.addEventListener('input', (e) => {
            const q = Number(String(e.target.value).replace(',', '.')) || 0;
            const prev = scaleFoodMacros(picked, q);
            const pEl = pickedBox.querySelector('#af-macro-prev');
            if (pEl) pEl.textContent = `${prev.calories_kcal} kcal · P ${prev.protein_g}g · C ${prev.carbs_g}g · G ${prev.fat_g}g`;
          });
          pickedBox.querySelector('#af-admin-edit')?.addEventListener('click', () => {
            close();
            setTimeout(() => openFoodCatalogFormSheet({
              food: picked,
              onSaved: (updated) => {
                if (updated) openAddFoodSheet({ date, initialPicked: updated, onChange });
                else onChange?.();
              },
            }), 0);
          });
        }

        pickedBox.querySelector('#af-log-btn')?.addEventListener('click', async (ev) => {
          const qty = Number(String(pickedBox.querySelector('#af-qty').value).replace(',', '.')) || 0;
          if (qty <= 0) return;
          ev.currentTarget.disabled = true;
          try {
            const logged = await addDiaryEntry({
              log_date: date,
              food: picked,
              quantity: qty,
              unit: picked.serving_unit || 'g',
              is_recipe: picked.kind === 'recipe',
              recipe_ingredients: picked.kind === 'recipe' ? pickedIngredients : null,
            });
            hapticSuccess();
            close();
            onChange?.();
            showToastWithAction(`Aggiunto: ${picked.name}`, 'Annulla', () => {
              logged.undo();
              onChange?.();
            }, { durationMs: 6000 });
          } catch (err) {
            ev.currentTarget.disabled = false;
            showToast(err.message, 'error', 4000);
          }
        });
      };

      const paintList = () => {
        listEl.innerHTML = results.length ? results.map((f, idx) => `
          <button type="button" class="m-row" data-af-pick="${idx}">
            <span class="m-row-main">
              <span class="m-row-title">${esc(f.name)} ${f.kind === 'recipe' ? '<span class="m-tag purple">Ricetta</span>' : ''}</span>
              <span class="m-row-sub">${esc([
                f.brand,
                `${Math.round(f.kcal_per_100)} kcal · P${Math.round(f.protein_per_100)} C${Math.round(f.carbs_per_100)} G${Math.round(f.fat_per_100)}`,
                f.serving_unit === 'pz' ? '/ 1 pz' : `/ 100${f.serving_unit || 'g'}`,
              ].filter(Boolean).join(' · '))}</span>
            </span>
            <span class="m-row-end"><span class="m-tag green">Scegli</span></span>
          </button>`).join('') : '<div class="m-empty">Nessun risultato. Usa "+ Alimento" o "Barcode" per aggiungerlo al catalogo!</div>';
      };

      paintPicked();
      paintList();

      let timer = null;
      const runSearch = async () => {
        results = await searchFoodCatalog({ query, kind: kindFilter, limit: 25 });
        paintList();
      };

      el.querySelector('#af-search').addEventListener('input', (e) => {
        query = e.target.value;
        clearTimeout(timer);
        timer = setTimeout(runSearch, 160);
      });

      el.querySelectorAll('[data-af-kind]').forEach(btn => {
        btn.addEventListener('click', () => {
          kindFilter = btn.dataset.afKind;
          hapticLight();
          el.querySelectorAll('[data-af-kind]').forEach(x => x.setAttribute('aria-pressed', x === btn ? 'true' : 'false'));
          runSearch();
        });
      });

      listEl.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-af-pick]');
        if (!btn) return;
        const f = results[Number(btn.dataset.afPick)];
        if (!f) return;
        hapticLight();
        picked = f;
        pickedIngredients = f.kind === 'recipe' ? computeRecipeTotals(f.ingredients || []).ingredients : null;
        paintPicked();
      });

      el.querySelector('#af-new-food').addEventListener('click', () => {
        close();
        setTimeout(() => openFoodCatalogFormSheet({
          initialName: query,
          onSaved: (created) => {
            if (created) openAddFoodSheet({ date, initialPicked: created, onChange });
          },
        }), 0);
      });

      el.querySelector('#af-new-recipe').addEventListener('click', () => {
        close();
        setTimeout(() => openRecipeBuilderSheet({ initialName: query, logDate: date, onChange }), 0);
      });

      el.querySelector('#af-barcode').addEventListener('click', () => {
        close();
        setTimeout(() => openBarcodeFlow({ date, onChange }), 0);
      });
    },
  });
}

// ---------------------------------------------------------------------------
// Rendering principale "Corpo → Nutrizione"
// ---------------------------------------------------------------------------

export function render(container, ctx) {
  const today = todayIso();
  if (!state.anchorIso) state.anchorIso = today;

  const profile = store.getUserProfile();
  const targets = profile.nutrition_targets;
  const targetsOn = targets.enabled !== false;
  const visionCfg = getVisionByokConfig();

  const range = getPeriodRange(state.scope, state.anchorIso);
  const eightyFiveDaysAgo = new Date(Date.now() - 85 * 86400000).toISOString().slice(0, 10);
  if (range.startIso < eightyFiveDaysAgo && !state.fullHistoryLoaded && cloud.started) {
    cloud.loadAllBodyHistory().then((loaded) => {
      state.fullHistoryLoaded = true;
      if (loaded) ctx.refresh();
    }).catch(() => {});
  }

  const periodEntries = state.scope === 'day'
    ? getEffectiveNutritionForDate(state.anchorIso)
    : getEffectiveNutritionEntries(range.startIso, range.endIso);
  const summary = summarizeNutritionPeriod(periodEntries, range.startIso, range.endIso);

  let bodyHtml = '';
  if (state.scope === 'day') {
    bodyHtml = `
      ${targetsOn ? `
        <div class="m-ring-grid">
          ${renderRingCard('Kcal', summary.totalCalories, targets.calories, '', 'tone-blue')}
          ${renderRingCard('Proteine', summary.totalProtein, targets.protein, 'g', 'tone-green')}
          ${renderRingCard('Carbo', summary.totalCarbs, targets.carbs, 'g', 'tone-amber')}
          ${renderRingCard('Grassi', summary.totalFat, targets.fat, 'g', 'tone-purple')}
        </div>` : `
        <div class="m-card m-card-compact m-nut-compact-bar">
          <strong>${summary.totalCalories} kcal</strong>
          <span>P ${summary.totalProtein}g</span>
          <span>C ${summary.totalCarbs}g</span>
          <span>G ${summary.totalFat}g</span>
        </div>`}

      <div class="m-nut-actions">
        <button type="button" class="m-btn m-btn-primary m-btn-sm" id="nut-add-food">${mi('plus', 17)} Aggiungi</button>
        <button type="button" class="m-btn m-btn-sm" id="nut-barcode">${mi('search', 16)} Barcode</button>
        <button type="button" class="m-btn m-btn-sm" id="nut-vision">${mi('camera', 16)} ${visionCfg.isConfigured ? 'Foto IA' : 'Foto IA (BYOK)'}</button>
      </div>

      <section class="m-section">
        <div class="m-section-head">
          <h2>Diario · ${esc(relativeDay(state.anchorIso))}</h2>
          <span class="m-small">${summary.entries.length} ${summary.entries.length === 1 ? 'voce' : 'voci'}</span>
        </div>
        <div class="m-list">
          ${summary.entries.length ? summary.entries.map(e => `
            <button type="button" class="m-row" data-nut-entry="${esc(e.id)}">
              <span class="m-icon-badge ${e.is_recipe ? 'purple' : 'green'}">${mi(e.is_recipe ? 'folder' : 'flame', 18)}</span>
              <span class="m-row-main">
                <span class="m-row-title">${esc(e.food_name)} ${e.is_recipe ? '<span class="m-tag purple">Ricetta</span>' : (e.is_historical_log ? '<span class="m-tag">Storico</span>' : '')}</span>
                <span class="m-row-sub">${esc(`${e.quantity} ${e.unit || 'g'} · P ${e.protein_g}g · C ${e.carbs_g}g · G ${e.fat_g}g`)}</span>
              </span>
              <span class="m-row-end"><span class="m-amount">${Math.round(e.calories_kcal)} kcal</span></span>
            </button>`).join('') : '<div class="m-empty">Nessun alimento registrato in questa giornata. Tocca "+ Aggiungi" o scansiona un barcode.</div>'}
        </div>
      </section>`;
  } else {
    bodyHtml = `
      <div class="m-hero-grid">
        <div class="m-hero">
          <div>
            <span class="m-hero-label">Media giornaliera</span>
            <span class="m-hero-value">${summary.avgCalories} <span class="m-hero-unit">kcal</span></span>
          </div>
          <span class="m-hero-foot">${summary.trackedDays} ${summary.trackedDays === 1 ? 'giorno tracciato' : 'giorni tracciati'} su ${range.days.length}</span>
        </div>

        <div class="m-hero m-light">
          <div class="m-hero-split">
            <div class="m-hero-line"><span class="m-tone-sec">Proteine/gg</span><span class="m-tone-green">${summary.avgProtein} g</span></div>
            <div class="m-hero-line"><span class="m-tone-sec">Carbo/gg</span><span>${summary.avgCarbs} g</span></div>
            <div class="m-hero-line"><span class="m-tone-sec">Grassi/gg</span><span>${summary.avgFat} g</span></div>
          </div>
        </div>
      </div>

      <section class="m-section">
        <div class="m-section-head">
          <h2>Giorni nel periodo</h2>
          <span class="m-small">${summary.entries.length} voci totali</span>
        </div>
        <div class="m-list">
          ${summary.daysList.length ? summary.daysList.map(d => `
            <button type="button" class="m-row" data-nut-open-day="${esc(d.date)}">
              <span class="m-icon-badge green">${mi('flame', 18)}</span>
              <span class="m-row-main">
                <span class="m-row-title">${esc(relativeDay(d.date))} · ${esc(d.date)}</span>
                <span class="m-row-sub">P ${d.protein}g · C ${d.carbs}g · G ${d.fat}g (${d.count} ${d.count === 1 ? 'voce' : 'voci'})</span>
              </span>
              <span class="m-row-end"><span class="m-amount">${d.calories} kcal</span>${mi('chevron', 16)}</span>
            </button>`).join('') : '<div class="m-empty">Nessun giorno tracciato in questo intervallo.</div>'}
        </div>
      </section>`;
  }

  container.innerHTML = `
    ${header({
      title: 'Nutrizione',
      subtitle: range.label,
      back: ctx.canGoBack,
      initial: ctx.initial,
      right: `
        <button type="button" class="m-icon-btn" id="nut-settings" aria-label="Impostazioni Nutrizione">${mi('settings', 19)}</button>
        <button type="button" class="m-icon-btn" id="nut-add-top" aria-label="Aggiungi alimento">${mi('plus', 20)}</button>`,
    })}
    <div class="m-page">
      ${renderTimeScopeBar({ scope: state.scope, anchorIso: state.anchorIso, idPrefix: 'nutrition' })}
      ${bodyHtml}
    </div>`;

  const onChange = () => ctx.refresh();

  bindTimeScopeBar(container, {
    scope: state.scope,
    anchorIso: state.anchorIso,
    idPrefix: 'nutrition',
    onChange: ({ scope, anchorIso }) => {
      state.scope = scope;
      state.anchorIso = anchorIso;
      ctx.refresh();
    },
  });

  const openAdd = () => {
    hapticLight();
    openAddFoodSheet({ date: state.anchorIso, onChange });
  };

  container.querySelector('#nut-settings')?.addEventListener('click', () => {
    hapticLight();
    openNutritionSettingsSheet(onChange);
  });
  container.querySelector('#nut-add-top')?.addEventListener('click', openAdd);
  container.querySelector('#nut-add-food')?.addEventListener('click', openAdd);
  container.querySelector('#nut-barcode')?.addEventListener('click', () => {
    hapticLight();
    openBarcodeFlow({ date: state.anchorIso, onChange });
  });
  container.querySelector('#nut-vision')?.addEventListener('click', () => {
    hapticLight();
    openVisionPhotoFlow({ date: state.anchorIso, onChange });
  });

  container.querySelectorAll('[data-nut-entry]').forEach(btn => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.nutEntry;
      if (id.startsWith('hist-')) {
        const logDate = id.slice(5);
        const existing = store.getAll('body_daily_logs').find(l => l.date === logDate) || { date: logDate };
        openSheet({
          title: `Storico · ${logDate}`,
          body: `
            <p class="m-small m-mb-3">Totali giornalieri importati in <strong>body_daily_logs</strong>. Puoi aggiornarli manualmente oppure usare "+ Aggiungi" per registrare i singoli alimenti.</p>
            <div class="m-grid-2">
              <div class="m-field"><label for="mhist-kcal">Calorie (kcal)</label><input id="mhist-kcal" class="m-input" type="number" inputmode="numeric" value="${Math.round(Number(existing.calories_kcal) || 0)}" /></div>
              <div class="m-field"><label for="mhist-pro">Proteine (g)</label><input id="mhist-pro" class="m-input" type="number" inputmode="numeric" value="${Math.round(Number(existing.protein_g) || 0)}" /></div>
              <div class="m-field"><label for="mhist-carbs">Carboidrati (g)</label><input id="mhist-carbs" class="m-input" type="number" inputmode="numeric" value="${Math.round(Number(existing.carbs_g) || 0)}" /></div>
              <div class="m-field"><label for="mhist-fat">Grassi (g)</label><input id="mhist-fat" class="m-input" type="number" inputmode="numeric" value="${Math.round(Number(existing.fat_g) || 0)}" /></div>
            </div>`,
          footer: `
            <button type="button" class="m-btn m-btn-auto" data-sheet-close>Chiudi</button>
            <button type="button" class="m-btn m-btn-primary" id="mhist-save">Salva totali</button>`,
          onMount(el, close) {
            el.querySelector('#mhist-save').addEventListener('click', () => {
              store.upsertBodyDailyLog({
                date: logDate,
                calories_kcal: Math.round(Number(el.querySelector('#mhist-kcal').value) || 0),
                protein_g: Math.round(Number(el.querySelector('#mhist-pro').value) || 0),
                carbs_g: Math.round(Number(el.querySelector('#mhist-carbs').value) || 0),
                fat_g: Math.round(Number(el.querySelector('#mhist-fat').value) || 0),
              });
              hapticSuccess();
              close();
              showToast('Totali storici aggiornati.', 'success', 2400);
              onChange?.();
            });
          },
        });
        return;
      }
      const entry = store.getById('food_diary_entries', id);
      if (entry) openEditDiaryEntrySheet(entry, onChange);
    });
  });

  container.querySelectorAll('[data-nut-open-day]').forEach(btn => {
    btn.addEventListener('click', () => {
      hapticLight();
      state.anchorIso = btn.dataset.nutOpenDay;
      state.scope = 'day';
      ctx.refresh();
    });
  });
}
