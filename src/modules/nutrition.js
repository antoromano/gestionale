// src/modules/nutrition.js
// Vista Desktop completa "Corpo → Nutrizione" (BLOCCO P3):
// Condivide al 100% i servizi `nutrition.js`, `food-barcode.js`, `food-vision-byok.js` e `time-scope.js`.
// Supporta Giorno / Settimana / Mese, anelli target ON/OFF, elenco piatto diario con Annulla,
// catalogo comunitario (tutti aggiungono, solo admin modifica/elimina), ricette componibili ispezionabili,
// lookup barcode Open Food Facts, Foto IA Vision BYOK e ⚙ Impostazioni Nutrizione + Import CSV MFP.

import { store } from '../services/store.js';
import { cloud } from '../services/cloud.js';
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
} from '../services/nutrition.js';
import { lookupBarcode } from '../services/food-barcode.js';
import {
  VISION_PROVIDERS,
  getVisionByokConfig,
  saveVisionByokConfig,
  captureFoodPhoto,
  analyzeFoodPhotoByok,
  testVisionByokKey,
} from '../services/food-vision-byok.js';
import { getPeriodRange, shiftPeriod } from '../mobile/time-scope.js';
import { localTodayIso } from '../services/finances.js';
import { escapeHtml } from '../utils/formatters.js';
import { icon } from '../utils/icons.js';
import { showToast, showToastWithAction } from '../utils/toast.js';

const esc = escapeHtml;

const state = {
  scope: 'day', // 'day' | 'week' | 'month'
  anchorIso: null,
  catalogQuery: '',
  catalogKind: 'all',
  catalogResults: [],
  catalogLoaded: false,
};

function ringHtml(label, val, target, unit, color) {
  const r = 26;
  const c = 2 * Math.PI * r;
  const ratio = Math.min(1, (Number(val) || 0) / Math.max(1, Number(target) || 1));
  const dash = c * (1 - ratio);
  return `
    <div class="card card-compact" style="display:flex;align-items:center;gap:14px;">
      <svg width="64" height="64" viewBox="0 0 64 64" style="flex-shrink:0;transform:rotate(-90deg);">
        <circle cx="32" cy="32" r="${r}" fill="none" stroke="var(--border-subtle, #e5e7eb)" stroke-width="6" />
        <circle cx="32" cy="32" r="${r}" fill="none" stroke="${color}" stroke-width="6" stroke-linecap="round"
          stroke-dasharray="${c.toFixed(1)}" stroke-dashoffset="${dash.toFixed(1)}" />
      </svg>
      <div>
        <div class="text-xs text-tertiary font-semibold">${esc(label)}</div>
        <div class="mono font-bold text-lg">${Math.round(Number(val) || 0)}${esc(unit)}</div>
        <div class="mono text-xs text-secondary">/ ${target}${esc(unit)}</div>
      </div>
    </div>`;
}

export async function renderNutritionDesktop(container, onParentRefresh = null) {
  const today = localTodayIso();
  if (!state.anchorIso) state.anchorIso = today;
  if (!state.catalogLoaded) {
    state.catalogResults = await getTopFoods(20);
    state.catalogLoaded = true;
  }

  const profile = store.getUserProfile();
  const targets = profile.nutrition_targets;
  const targetsOn = targets.enabled !== false;
  const visionCfg = getVisionByokConfig();

  const range = getPeriodRange(state.scope, state.anchorIso);
  const eightyFiveDaysAgo = new Date(Date.now() - 85 * 86400000).toISOString().slice(0, 10);
  if (range.startIso < eightyFiveDaysAgo && !state.fullHistoryLoaded && cloud.started) {
    cloud.loadAllBodyHistory().then((loaded) => {
      state.fullHistoryLoaded = true;
      if (loaded) renderNutritionDesktop(container, onParentRefresh);
    }).catch(() => {});
  }

  const entries = state.scope === 'day'
    ? getEffectiveNutritionForDate(state.anchorIso)
    : getEffectiveNutritionEntries(range.startIso, range.endIso);
  const summary = summarizeNutritionPeriod(entries, range.startIso, range.endIso);

  const rerender = async () => {
    await renderNutritionDesktop(container, onParentRefresh);
    onParentRefresh?.();
  };

  container.innerHTML = `
    <div class="stack-md">
      <div class="card card-compact row-between flex-wrap" style="gap:10px;">
        <div class="cluster-sm">
          <div class="segmented-tabs" role="group" aria-label="Intervallo Nutrizione">
            ${[['day', 'Giorno'], ['week', 'Settimana'], ['month', 'Mese']].map(([k, l]) => `
              <button type="button" class="segmented-tab-btn dn-scope-btn ${state.scope === k ? 'active' : ''}" data-scope="${k}">${l}</button>`).join('')}
          </div>
          <div class="cluster-xs">
            <button type="button" class="btn btn-sm btn-secondary" id="dn-prev">‹</button>
            <span class="font-semibold text-sm mono" style="min-width:140px;text-align:center;">${esc(range.label)}</span>
            <button type="button" class="btn btn-sm btn-secondary" id="dn-next">›</button>
            <button type="button" class="btn btn-sm btn-secondary" id="dn-today">Oggi</button>
          </div>
        </div>

        <div class="cluster-xs">
          <button type="button" class="btn btn-sm btn-secondary" id="dn-barcode">Barcode EAN</button>
          <button type="button" class="btn btn-sm btn-secondary" id="dn-vision">${visionCfg.isConfigured ? 'Foto IA' : 'Foto IA (BYOK)'}</button>
          <button type="button" class="btn btn-sm btn-secondary" id="dn-new-recipe">+ Ricetta</button>
          <button type="button" class="btn btn-sm btn-secondary" id="dn-settings">${icon('sliders', 14)} <span>Impostazioni</span></button>
        </div>
      </div>

      ${state.scope === 'day' ? `
        ${targetsOn ? `
          <div class="kpi-grid">
            ${ringHtml('Calorie', summary.totalCalories, targets.calories, ' kcal', '#2563EB')}
            ${ringHtml('Proteine', summary.totalProtein, targets.protein, ' g', '#16A34A')}
            ${ringHtml('Carboidrati', summary.totalCarbs, targets.carbs, ' g', '#D97706')}
            ${ringHtml('Grassi', summary.totalFat, targets.fat, ' g', '#7C3AED')}
          </div>` : `
          <div class="card card-compact row-between">
            <span class="text-sm font-semibold">Totali del giorno (${esc(state.anchorIso)})</span>
            <span class="mono font-bold">${summary.totalCalories} kcal · P ${summary.totalProtein}g · C ${summary.totalCarbs}g · G ${summary.totalFat}g</span>
          </div>`}

        <div class="grid-2" style="align-items:start;">
          <div class="card">
            <div class="row-between mb-3">
              <div class="font-semibold text-md">Diario del giorno (${summary.entries.length})</div>
              <span class="text-xs text-tertiary">Elenco piatto · clicca per modificare o ispezionare ricette</span>
            </div>
            <div class="stack-xs">
              ${summary.entries.length ? summary.entries.map(e => `
                <div class="surface-box-white row-between" style="gap:10px;">
                  <div class="min-w-0 flex-1">
                    <div class="font-semibold text-sm">${esc(e.food_name)} ${e.is_recipe ? '<span class="badge badge-purple badge-sm">Ricetta</span>' : (e.is_historical_log ? '<span class="badge badge-sm">Storico</span>' : '')}</div>
                    <div class="mono text-xs text-secondary">${e.quantity} ${esc(e.unit || 'g')} · P ${e.protein_g}g · C ${e.carbs_g}g · G ${e.fat_g}g</div>
                  </div>
                  <div class="cluster-xs">
                    <span class="mono font-bold text-sm">${Math.round(e.calories_kcal)} kcal</span>
                    ${e.is_historical_log ? '' : `
                      <button type="button" class="btn btn-sm btn-secondary dn-edit-entry" data-id="${esc(e.id)}">Modifica</button>
                      <button type="button" class="btn btn-sm btn-danger dn-del-entry" data-id="${esc(e.id)}" aria-label="Elimina">${icon('trash', 13)}</button>
                    `}
                  </div>
                </div>`).join('') : '<div class="empty-state empty-state-compact">Nessuna voce per questo giorno. Scegli un alimento dal catalogo a destra.</div>'}
            </div>
          </div>

          <div class="card">
            <div class="row-between mb-2">
              <div class="font-semibold text-md">Catalogo Comunitario</div>
              <button type="button" class="btn btn-sm btn-primary" id="dn-new-food">+ Nuovo alimento</button>
            </div>
            <div class="form-row mb-2">
              <input type="search" id="dn-cat-search" class="form-input flex-2" placeholder="Cerca alimento o ricetta..." value="${esc(state.catalogQuery)}" />
              <select id="dn-cat-kind" class="form-select flex-1">
                <option value="all" ${state.catalogKind === 'all' ? 'selected' : ''}>Tutti</option>
                <option value="food" ${state.catalogKind === 'food' ? 'selected' : ''}>Alimenti</option>
                <option value="recipe" ${state.catalogKind === 'recipe' ? 'selected' : ''}>Ricette</option>
              </select>
            </div>
            <div class="stack-xs" style="max-height:420px;overflow-y:auto;">
              ${state.catalogResults.length ? state.catalogResults.map((f, idx) => `
                <div class="surface-box-white row-between" style="gap:8px;">
                  <div class="min-w-0 flex-1">
                    <div class="font-medium text-sm">${esc(f.name)} ${f.kind === 'recipe' ? '<span class="badge badge-purple badge-sm">Ricetta</span>' : ''}</div>
                    <div class="mono text-xs text-secondary">${esc([f.brand, `${Math.round(f.kcal_per_100)} kcal · P:${Math.round(f.protein_per_100)} C:${Math.round(f.carbs_per_100)} G:${Math.round(f.fat_per_100)}`].filter(Boolean).join(' · '))}</div>
                  </div>
                  <div class="cluster-xs">
                    ${canEditCatalogItem(f) ? `<button type="button" class="btn btn-sm btn-secondary dn-admin-edit" data-idx="${idx}" title="Modifica (Admin)">${icon('edit', 13)}</button>` : ''}
                    <button type="button" class="btn btn-sm btn-primary dn-add-cat" data-idx="${idx}">+ Log</button>
                  </div>
                </div>`).join('') : '<div class="empty-state empty-state-compact">Nessun alimento trovato.</div>'}
            </div>
          </div>
        </div>
      ` : `
        <div class="kpi-grid">
          <div class="kpi-card"><div class="kpi-label">Media Kcal / giorno</div><div class="kpi-value">${summary.avgCalories} kcal</div><div class="kpi-sub">${summary.trackedDays} giorni tracciati su ${range.days.length}</div></div>
          <div class="kpi-card"><div class="kpi-label">Media Proteine</div><div class="kpi-value positive">${summary.avgProtein} g</div></div>
          <div class="kpi-card"><div class="kpi-label">Media Carboidrati</div><div class="kpi-value">${summary.avgCarbs} g</div></div>
          <div class="kpi-card"><div class="kpi-label">Media Grassi</div><div class="kpi-value">${summary.avgFat} g</div></div>
        </div>
        <div class="card">
          <div class="font-semibold text-md mb-3">Riepilogo giorni tracciati</div>
          <div class="stack-xs">
            ${summary.daysList.length ? summary.daysList.map(d => `
              <button type="button" class="surface-box-white row-between dn-open-day" data-date="${esc(d.date)}" style="width:100%;cursor:pointer;text-align:left;">
                <span class="mono font-semibold">${esc(d.date)} <span class="text-xs text-tertiary">(${d.count} voci)</span></span>
                <span class="mono text-sm"><strong>${d.calories} kcal</strong> · P ${d.protein}g · C ${d.carbs}g · G ${d.fat}g</span>
              </button>`).join('') : '<div class="empty-state empty-state-compact">Nessun giorno tracciato in questo periodo.</div>'}
          </div>
        </div>
      `}
      <div id="dn-modal-host"></div>
    </div>`;

  const modalHost = container.querySelector('#dn-modal-host');

  // Scope & Period navigation
  container.querySelectorAll('.dn-scope-btn').forEach(btn => {
    btn.addEventListener('click', () => { state.scope = btn.dataset.scope; rerender(); });
  });
  container.querySelector('#dn-prev')?.addEventListener('click', () => { state.anchorIso = shiftPeriod(state.scope, state.anchorIso, -1); rerender(); });
  container.querySelector('#dn-next')?.addEventListener('click', () => { state.anchorIso = shiftPeriod(state.scope, state.anchorIso, 1); rerender(); });
  container.querySelector('#dn-today')?.addEventListener('click', () => { state.anchorIso = localTodayIso(); rerender(); });
  container.querySelectorAll('.dn-open-day').forEach(btn => {
    btn.addEventListener('click', () => { state.anchorIso = btn.dataset.date; state.scope = 'day'; rerender(); });
  });

  // Catalog search
  let searchTimer = null;
  container.querySelector('#dn-cat-search')?.addEventListener('input', (e) => {
    state.catalogQuery = e.target.value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(async () => {
      state.catalogResults = await searchFoodCatalog({ query: state.catalogQuery, kind: state.catalogKind, limit: 25 });
      await rerender();
      const inp = container.querySelector('#dn-cat-search');
      if (inp) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }
    }, 180);
  });
  container.querySelector('#dn-cat-kind')?.addEventListener('change', async (e) => {
    state.catalogKind = e.target.value;
    state.catalogResults = await searchFoodCatalog({ query: state.catalogQuery, kind: state.catalogKind, limit: 25 });
    rerender();
  });

  // Quick log from catalog
  container.querySelectorAll('.dn-add-cat').forEach(btn => {
    btn.addEventListener('click', async () => {
      const f = state.catalogResults[Number(btn.dataset.idx)];
      if (!f) return;
      const defaultQty = f.serving_unit === 'pz' ? (Number(f.serving_size) || 1) : 100;
      const raw = prompt(`Quantità (${f.serving_unit || 'g'}) per "${f.name}":`, String(defaultQty));
      if (raw === null) return;
      const qty = Number(String(raw).replace(',', '.')) || defaultQty;
      const logged = await addDiaryEntry({
        log_date: state.anchorIso,
        food: f,
        quantity: qty,
        unit: f.serving_unit || 'g',
        is_recipe: f.kind === 'recipe',
        recipe_ingredients: f.kind === 'recipe' ? f.ingredients : null,
      });
      showToastWithAction(`Aggiunto: ${f.name}`, 'Annulla', () => { logged.undo(); rerender(); }, { durationMs: 6000 });
      rerender();
    });
  });

  // Edit / Delete diary entry
  container.querySelectorAll('.dn-del-entry').forEach(btn => {
    btn.addEventListener('click', () => {
      const res = deleteDiaryEntry(btn.dataset.id);
      showToastWithAction('Voce rimossa dal diario.', 'Annulla', () => { res?.undo?.(); rerender(); }, { durationMs: 5000 });
      rerender();
    });
  });
  container.querySelectorAll('.dn-edit-entry').forEach(btn => {
    btn.addEventListener('click', () => {
      const entry = store.getById('food_diary_entries', btn.dataset.id);
      if (!entry) return;
      if (entry.is_recipe && Array.isArray(entry.recipe_ingredients)) {
        openDesktopRecipeModal(modalHost, { entry, logDate: state.anchorIso, onSaved: rerender });
        return;
      }
      const raw = prompt(`Nuova quantità (${entry.unit || 'g'}) per "${entry.food_name}":`, String(entry.quantity));
      if (raw === null) return;
      const qty = Number(String(raw).replace(',', '.'));
      if (!Number.isFinite(qty) || qty <= 0) return;
      const res = updateDiaryEntry(entry.id, { quantity: qty });
      showToastWithAction('Quantità aggiornata.', 'Annulla', () => { res?.undo?.(); rerender(); }, { durationMs: 5000 });
      rerender();
    });
  });

  // New food / Admin edit
  container.querySelector('#dn-new-food')?.addEventListener('click', () => {
    openDesktopFoodModal(modalHost, {
      onSaved: async () => {
        state.catalogResults = await searchFoodCatalog({ query: state.catalogQuery, kind: state.catalogKind, limit: 25 });
        rerender();
      },
    });
  });
  container.querySelectorAll('.dn-admin-edit').forEach(btn => {
    btn.addEventListener('click', () => {
      const f = state.catalogResults[Number(btn.dataset.idx)];
      if (!f) return;
      openDesktopFoodModal(modalHost, {
        food: f,
        onSaved: async () => {
          state.catalogResults = await searchFoodCatalog({ query: state.catalogQuery, kind: state.catalogKind, limit: 25 });
          rerender();
        },
      });
    });
  });

  // New recipe
  container.querySelector('#dn-new-recipe')?.addEventListener('click', () => {
    openDesktopRecipeModal(modalHost, {
      logDate: state.anchorIso,
      onSaved: async () => {
        state.catalogResults = await searchFoodCatalog({ query: state.catalogQuery, kind: state.catalogKind, limit: 25 });
        rerender();
      },
    });
  });

  // Barcode EAN lookup
  container.querySelector('#dn-barcode')?.addEventListener('click', async () => {
    const ean = prompt('Inserisci codice a barre (EAN/UPC 8–14 cifre):');
    if (!ean) return;
    try {
      const res = await lookupBarcode(ean);
      if (!res.found) {
        showToast(`Barcode ${res.barcode} non trovato su Open Food Facts.`, 'info', 3500);
        return;
      }
      const f = res.food;
      const qty = Number(String(prompt(`Trovato "${f.name}" (${Math.round(f.kcal_per_100)} kcal/100${f.serving_unit}). Quantità:`, '100') || '0').replace(',', '.'));
      if (qty > 0) {
        const logged = await addDiaryEntry({ log_date: state.anchorIso, food: f, quantity: qty, unit: f.serving_unit || 'g' });
        showToastWithAction(`Aggiunto: ${f.name}`, 'Annulla', () => { logged.undo(); rerender(); }, { durationMs: 6000 });
        rerender();
      }
    } catch (err) {
      showToast(err.message, 'error', 4000);
    }
  });

  // Foto IA Vision BYOK
  container.querySelector('#dn-vision')?.addEventListener('click', async () => {
    if (!getVisionByokConfig().isConfigured) {
      showToast('Configura prima la chiave API Foto IA in Impostazioni Nutrizione.', 'info', 3500);
      openDesktopSettingsModal(modalHost, rerender);
      return;
    }
    try {
      const photo = await captureFoodPhoto();
      if (!photo) return;
      const pending = showToast('Analisi Foto IA in corso…', 'info', 30000);
      const est = await analyzeFoodPhotoByok(photo);
      pending?.remove?.();
      if (!est.items.length) {
        showToast('Nessun alimento stimato dalla foto.', 'info', 3000);
        return;
      }
      const undos = [];
      for (const it of est.items) {
        const res = await addDiaryEntry({ log_date: state.anchorIso, custom_name: it.name, quantity: it.quantity, unit: it.unit, custom_macros: it });
        undos.push(res.undo);
      }
      showToastWithAction(`Aggiunte ${est.items.length} voci stimate da Foto IA.`, 'Annulla', () => {
        undos.forEach(fn => fn());
        rerender();
      }, { durationMs: 6000 });
      rerender();
    } catch (err) {
      showToast(err.message, 'error', 4500);
    }
  });

  // Settings modal
  container.querySelector('#dn-settings')?.addEventListener('click', () => {
    openDesktopSettingsModal(modalHost, rerender);
  });
}

function openDesktopFoodModal(host, { food = null, onSaved } = {}) {
  const isEdit = Boolean(food?.id);
  host.innerHTML = `
    <div class="modal-overlay" id="dn-food-ov">
      <div class="modal-dialog">
        <div class="modal-header">
          <div class="modal-title">${isEdit ? 'Modifica alimento (Admin)' : 'Nuovo alimento comunitario'}</div>
          <button type="button" class="btn btn-sm btn-secondary btn-icon" data-close>${icon('close', 14)}</button>
        </div>
        <form id="dn-food-form" class="modal-body stack-sm">
          <div class="form-row">
            <div class="form-group flex-2"><label class="form-label">Nome *</label><input id="dnf-name" class="form-input" required value="${esc(food?.name || '')}" /></div>
            <div class="form-group flex-1"><label class="form-label">Marca</label><input id="dnf-brand" class="form-input" value="${esc(food?.brand || '')}" /></div>
          </div>
          <div class="form-row">
            <div class="form-group flex-1"><label class="form-label">Kcal *</label><input id="dnf-kcal" class="form-input mono" type="number" step="0.1" required value="${food?.kcal_per_100 ?? ''}" /></div>
            <div class="form-group flex-1"><label class="form-label">Proteine (g)</label><input id="dnf-pro" class="form-input mono" type="number" step="0.1" value="${food?.protein_per_100 ?? 0}" /></div>
            <div class="form-group flex-1"><label class="form-label">Carbo (g)</label><input id="dnf-carbs" class="form-input mono" type="number" step="0.1" value="${food?.carbs_per_100 ?? 0}" /></div>
            <div class="form-group flex-1"><label class="form-label">Grassi (g)</label><input id="dnf-fat" class="form-input mono" type="number" step="0.1" value="${food?.fat_per_100 ?? 0}" /></div>
          </div>
          <div class="form-row">
            <div class="form-group flex-1"><label class="form-label">Unità base</label>
              <select id="dnf-unit" class="form-select">
                <option value="g" ${(food?.serving_unit || 'g') === 'g' ? 'selected' : ''}>100 g</option>
                <option value="ml" ${food?.serving_unit === 'ml' ? 'selected' : ''}>100 ml</option>
                <option value="pz" ${food?.serving_unit === 'pz' ? 'selected' : ''}>1 pz</option>
              </select>
            </div>
            <div class="form-group flex-2"><label class="form-label">Barcode EAN (opz.)</label><input id="dnf-bc" class="form-input mono" value="${esc(food?.barcode || '')}" /></div>
          </div>
          <div class="modal-footer">
            ${isEdit ? '<button type="button" class="btn btn-danger" id="dnf-del">Elimina</button>' : ''}
            <button type="button" class="btn btn-secondary" data-close>Annulla</button>
            <button type="submit" class="btn btn-primary">Salva</button>
          </div>
        </form>
      </div>
    </div>`;

  const close = () => { host.innerHTML = ''; };
  host.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', close));
  host.querySelector('#dnf-del')?.addEventListener('click', async () => {
    if (!confirm(`Eliminare "${food.name}" dal catalogo comunitario?`)) return;
    await deleteFoodInCatalog(food.id);
    close();
    showToast('Alimento rimosso.', 'info', 2500);
    onSaved?.();
  });
  host.querySelector('#dn-food-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const u = host.querySelector('#dnf-unit').value;
    const payload = {
      kind: 'food',
      is_public: true,
      name: host.querySelector('#dnf-name').value.trim(),
      brand: host.querySelector('#dnf-brand').value.trim(),
      barcode: host.querySelector('#dnf-bc').value.trim() || null,
      serving_unit: u,
      serving_size: u === 'pz' ? 1 : 100,
      kcal_per_100: Number(host.querySelector('#dnf-kcal').value) || 0,
      protein_per_100: Number(host.querySelector('#dnf-pro').value) || 0,
      carbs_per_100: Number(host.querySelector('#dnf-carbs').value) || 0,
      fat_per_100: Number(host.querySelector('#dnf-fat').value) || 0,
    };
    try {
      if (isEdit) await updateFoodInCatalog(food.id, payload);
      else await createFoodInCatalog(payload);
      close();
      showToast('Catalogo aggiornato.', 'success', 2400);
      onSaved?.();
    } catch (err) {
      showToast(err.message, 'error', 4000);
    }
  });
}

function openDesktopRecipeModal(host, { entry = null, logDate = localTodayIso(), onSaved } = {}) {
  let ingredients = computeRecipeTotals(entry?.recipe_ingredients || []).ingredients;
  let found = [];

  const paint = () => {
    const totals = computeRecipeTotals(ingredients);
    ingredients = totals.ingredients;
    host.innerHTML = `
      <div class="modal-overlay">
        <div class="modal-dialog modal-lg">
          <div class="modal-header">
            <div class="modal-title">${entry ? `Modifica ricetta · ${esc(entry.food_name)}` : 'Nuova ricetta componibile'}</div>
            <button type="button" class="btn btn-sm btn-secondary btn-icon" data-close>${icon('close', 14)}</button>
          </div>
          <div class="modal-body stack-sm">
            <div class="form-row">
              <div class="form-group flex-2 mb-0"><label class="form-label">Nome ricetta *</label><input id="dnr-name" class="form-input" value="${esc(entry?.food_name || '')}" placeholder="es. Bowl Pollo e Riso" /></div>
              <div class="surface-box flex-1 mono text-sm"><strong>${totals.calories_kcal} kcal</strong><br/>P ${totals.protein_g}g · C ${totals.carbs_g}g · G ${totals.fat_g}g</div>
            </div>
            <div class="stack-xs">
              ${ingredients.map((ing, i) => `
                <div class="surface-box-white row-between">
                  <span><strong>${esc(ing.name)}</strong> <span class="mono text-xs text-secondary">${ing.calories_kcal} kcal</span></span>
                  <div class="cluster-xs">
                    <input type="number" class="form-input mono dnr-qty" data-idx="${i}" value="${ing.quantity}" style="width:82px;" />
                    <span class="text-xs">${esc(ing.unit)}</span>
                    <button type="button" class="btn btn-sm btn-danger dnr-rem" data-idx="${i}">×</button>
                  </div>
                </div>`).join('') || '<div class="text-sm text-tertiary">Aggiungi ingredienti cercando nel catalogo qui sotto.</div>'}
            </div>
            <div class="form-group mb-0">
              <label class="form-label">Aggiungi ingrediente</label>
              <input id="dnr-search" type="search" class="form-input" placeholder="Cerca alimento..." />
              <div id="dnr-results" class="stack-xs mt-2"></div>
            </div>
          </div>
          <div class="modal-footer">
            ${entry ? '<button type="button" class="btn btn-secondary" id="dnr-variant">Salva come variante</button>' : ''}
            <button type="button" class="btn btn-secondary" data-close>Annulla</button>
            <button type="button" class="btn btn-primary" id="dnr-save">${entry ? 'Aggiorna log' : 'Salva ricetta e aggiungi'}</button>
          </div>
        </div>
      </div>`;

    const close = () => { host.innerHTML = ''; };
    host.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', close));
    host.querySelectorAll('.dnr-qty').forEach(inp => {
      inp.addEventListener('change', () => {
        const idx = Number(inp.dataset.idx);
        const val = Number(inp.value);
        if (val > 0 && ingredients[idx]) { ingredients[idx].quantity = val; paint(); }
      });
    });
    host.querySelectorAll('.dnr-rem').forEach(btn => {
      btn.addEventListener('click', () => { ingredients.splice(Number(btn.dataset.idx), 1); paint(); });
    });
    let t = null;
    host.querySelector('#dnr-search').addEventListener('input', (e) => {
      clearTimeout(t);
      const q = e.target.value.trim();
      t = setTimeout(async () => {
        found = q ? await searchFoodCatalog({ query: q, kind: 'food', limit: 10 }) : [];
        const resBox = host.querySelector('#dnr-results');
        if (!resBox) return;
        resBox.innerHTML = found.map((f, idx) => `
          <button type="button" class="surface-box-white row-between dnr-add" data-idx="${idx}" style="width:100%;cursor:pointer;">
            <span>${esc(f.name)}</span><span class="mono text-xs">${Math.round(f.kcal_per_100)} kcal</span>
          </button>`).join('');
        resBox.querySelectorAll('.dnr-add').forEach(b => b.addEventListener('click', () => {
          const f = found[Number(b.dataset.idx)];
          ingredients.push({
            food_id: f.id, name: f.name, quantity: f.serving_unit === 'pz' ? 1 : 100, unit: f.serving_unit || 'g',
            kcal_per_100: f.kcal_per_100, protein_per_100: f.protein_per_100, carbs_per_100: f.carbs_per_100, fat_per_100: f.fat_per_100,
          });
          paint();
        }));
      }, 160);
    });
    host.querySelector('#dnr-variant')?.addEventListener('click', async () => {
      const name = host.querySelector('#dnr-name').value.trim();
      if (!name || !ingredients.length) return;
      await saveRecipeVariant({ name: `${name} (variante)`, ingredients, is_public: true });
      showToast('Nuova variante salvata nel catalogo.', 'success', 2500);
    });
    host.querySelector('#dnr-save').addEventListener('click', async () => {
      const name = host.querySelector('#dnr-name').value.trim();
      if (!name || !ingredients.length) return;
      if (entry) {
        updateDiaryEntry(entry.id, { food_name: name, recipe_ingredients: ingredients });
      } else {
        const rec = await saveRecipeVariant({ name, ingredients, is_public: true });
        await addDiaryEntry({ log_date: logDate, food: rec, quantity: 1, unit: 'pz', is_recipe: true, recipe_ingredients: ingredients });
      }
      close();
      showToast('Ricetta salvata.', 'success', 2400);
      onSaved?.();
    });
  };
  paint();
}

function openDesktopSettingsModal(host, onSaved) {
  const t = store.getUserProfile().nutrition_targets;
  const vis = getVisionByokConfig();

  host.innerHTML = `
    <div class="modal-overlay">
      <div class="modal-dialog">
        <div class="modal-header">
          <div class="modal-title">Impostazioni Nutrizione</div>
          <button type="button" class="btn btn-sm btn-secondary btn-icon" data-close>${icon('close', 14)}</button>
        </div>
        <div class="modal-body stack-md">
          <label class="row-between" style="cursor:pointer;">
            <span class="font-semibold text-sm">Mostra target giornalieri & anelli</span>
            <input type="checkbox" id="dns-en" ${t.enabled !== false ? 'checked' : ''} />
          </label>
          <div class="form-row">
            <div class="form-group flex-1"><label class="form-label">Kcal</label><input id="dns-kcal" type="number" class="form-input mono" value="${t.calories}" /></div>
            <div class="form-group flex-1"><label class="form-label">Proteine (g)</label><input id="dns-pro" type="number" class="form-input mono" value="${t.protein}" /></div>
            <div class="form-group flex-1"><label class="form-label">Carbo (g)</label><input id="dns-carbs" type="number" class="form-input mono" value="${t.carbs}" /></div>
            <div class="form-group flex-1"><label class="form-label">Grassi (g)</label><input id="dns-fat" type="number" class="form-input mono" value="${t.fat}" /></div>
          </div>

          <div class="surface-box stack-xs">
            <div class="font-semibold text-sm">Importa CSV (MyFitnessPal / simili)</div>
            <input type="file" id="dns-csv" accept=".csv,text/csv" class="form-input" />
            <div id="dns-csv-msg" class="text-xs text-secondary"></div>
          </div>

          <div class="surface-box stack-xs">
            <div class="font-semibold text-sm">Foto IA Vision (BYOK — chiave salvata solo su questo dispositivo)</div>
            <div class="form-row">
              <select id="dns-vprov" class="form-select flex-1">
                ${VISION_PROVIDERS.map(p => `<option value="${p.id}" ${vis.provider === p.id ? 'selected' : ''}>${esc(p.label)}</option>`).join('')}
              </select>
              <input id="dns-vkey" type="password" class="form-input flex-2" value="${esc(vis.apiKey)}" placeholder="Chiave API personale" />
            </div>
            <div class="cluster-xs">
              <button type="button" class="btn btn-sm btn-secondary" id="dns-vtest">Testa chiave</button>
              <span id="dns-vmsg" class="text-xs text-secondary"></span>
            </div>
          </div>
        </div>
        <div class="modal-footer">
          <button type="button" class="btn btn-secondary" data-close>Annulla</button>
          <button type="button" class="btn btn-primary" id="dns-save">Salva</button>
        </div>
      </div>
    </div>`;

  const close = () => { host.innerHTML = ''; };
  host.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', close));

  host.querySelector('#dns-csv').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const msg = host.querySelector('#dns-csv-msg');
    msg.textContent = 'Lettura file CSV in corso…';
    try {
      const res = await importMfpCsvToNutrition(await file.text(), {
        onProgress: ({ phase, done, total }) => {
          if (phase === 'catalog') {
            msg.textContent = total ? `Allineamento catalogo alimenti (${done}/${total})…` : 'Allineamento catalogo alimenti…';
          } else if (phase === 'diary') {
            msg.textContent = `Salvataggio ${total} voci nel diario…`;
          }
        },
      });
      msg.textContent = `Importate ${res.importedEntries} voci (${res.addedCatalogFoods} nuovi alimenti nel catalogo).`;
      onSaved?.();
    } catch (err) {
      msg.textContent = err.message;
    }
  });

  host.querySelector('#dns-vtest').addEventListener('click', async () => {
    const msg = host.querySelector('#dns-vmsg');
    msg.textContent = 'Verifica in corso…';
    try {
      await testVisionByokKey({ provider: host.querySelector('#dns-vprov').value, apiKey: host.querySelector('#dns-vkey').value });
      msg.textContent = 'Chiave valida!';
    } catch (err) {
      msg.textContent = err.message;
    }
  });

  host.querySelector('#dns-save').addEventListener('click', () => {
    store.updateUserProfile({
      nutrition_targets: {
        enabled: host.querySelector('#dns-en').checked,
        calories: Number(host.querySelector('#dns-kcal').value) || t.calories,
        protein: Number(host.querySelector('#dns-pro').value) || t.protein,
        carbs: Number(host.querySelector('#dns-carbs').value) || t.carbs,
        fat: Number(host.querySelector('#dns-fat').value) || t.fat,
      },
    });
    saveVisionByokConfig({
      provider: host.querySelector('#dns-vprov').value,
      apiKey: host.querySelector('#dns-vkey').value,
    });
    close();
    showToast('Impostazioni Nutrizione salvate.', 'success', 2400);
    onSaved?.();
  });
}
