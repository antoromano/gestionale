// src/modules/body-meal-picker.js
// Selettore deterministico "Aggiungi Pasto" stile MyFitnessPal (0 chiamate IA):
// cerca nella raccolta Alimenti (bridge scale_and_sum_to_body), scala grammi/porzioni,
// somma su body_daily_logs con Annulla e permette di creare nuovi alimenti al volo.

import { escapeHtml } from '../utils/formatters.js';
import { icon } from '../utils/icons.js';
import { showToast, showToastWithAction } from '../utils/toast.js';
import { resolveItemBaseServing } from '../services/collections-core.js';
import {
  listCollections,
  getCollectionSummary,
  listCollectionItems,
  createCollectionItem,
  logCollectionUsage,
  undoCollectionLogActions,
} from '../services/collections.js';
import { localTodayIso } from '../services/finances.js';

export function findFoodCollection() {
  const cols = listCollections();
  return cols.find(c => c.bridge_config?.type === 'scale_and_sum_to_body') || null;
}

function getMacroKeys(col) {
  const map = col?.bridge_config?.field_map || {};
  return {
    kcal: map.calories_kcal || 'kcal_per_100g',
    prot: map.protein_g || 'protein_per_100g',
    carbs: map.carbs_g || 'carbs_per_100g',
    fat: map.fat_g || 'fat_per_100g',
  };
}

function readFoodMacros(item, col) {
  const k = getMacroKeys(col);
  const d = item?.data || {};
  const pick = (primary, fallbacks) => {
    for (const key of [primary, ...fallbacks]) {
      const v = Number(d[key]);
      if (Number.isFinite(v)) return v;
    }
    return 0;
  };
  return {
    kcal: pick(k.kcal, ['kcal', 'calories', 'calorie', 'kcal_per_100g']),
    prot: pick(k.prot, ['protein_g', 'proteine', 'protein', 'protein_per_100g']),
    carbs: pick(k.carbs, ['carbs_g', 'carboidrati', 'carbs', 'carbs_per_100g']),
    fat: pick(k.fat, ['fat_g', 'grassi', 'fat', 'fat_per_100g']),
  };
}

export async function openBodyMealPickerModal({ date = localTodayIso(), onSaved = null } = {}) {
  const col = findFoodCollection();
  if (!col) {
    showToast('Nessuna raccolta Alimenti collegata a Corpo. Creane una nella tab Raccolte.', 'info', 4500);
    return;
  }

  document.getElementById('body-meal-picker-overlay')?.parentElement?.remove();
  const wrap = document.createElement('div');
  document.body.appendChild(wrap);

  let selectedDate = date || localTodayIso();
  let search = '';
  let pickedItem = null;
  let qty = 100;
  let unit = 'g';
  let showNewFood = false;
  let summary = { topUsed: [], totalCount: 0 };
  let items = [];

  const close = () => wrap.remove();

  async function loadData() {
    const [sumRes, listRes] = await Promise.all([
      getCollectionSummary(col.id, { topN: 8 }),
      listCollectionItems(col.id, { search, page: 1, pageSize: 25 }),
    ]);
    summary = sumRes;
    items = listRes.items || [];
  }

  function render() {
    const baseServing = pickedItem ? resolveItemBaseServing(pickedItem, col.bridge_config) : { quantity: 100, unit: 'g' };
    const macros = pickedItem ? readFoodMacros(pickedItem, col) : null;
    const factor = pickedItem && baseServing.quantity > 0 ? (Number(qty) || 0) / baseServing.quantity : 0;

    wrap.innerHTML = `
      <div class="modal-overlay" id="body-meal-picker-overlay">
        <div class="modal-dialog modal-lg">
          <div class="modal-header">
            <div>
              <div class="modal-title">${icon('plus', 15)} <span>Aggiungi Pasto · ${escapeHtml(col.name)}</span></div>
              <div class="modal-subtitle">Lookup deterministico a 0 token · somma automatica su Corpo (${summary.totalCount} alimenti)</div>
            </div>
            <button type="button" class="btn btn-sm btn-secondary btn-icon" data-close-modal aria-label="Chiudi">${icon('close', 14)}</button>
          </div>

          <div class="modal-body stack-md">
            <div class="form-row row-center">
              <div class="form-group flex-1 mb-0">
                <label class="form-label" for="bmp-date">Data</label>
                <input type="date" id="bmp-date" class="form-input mono" value="${escapeHtml(selectedDate)}" />
              </div>
              <div class="form-group flex-2 mb-0">
                <label class="form-label" for="bmp-search">Cerca alimento nel catalogo</label>
                <input type="search" id="bmp-search" class="form-input" placeholder="Es. riso basmati, pollo, yogurt greco..." value="${escapeHtml(search)}" autocomplete="off" />
              </div>
              <div class="mt-3">
                <button type="button" id="bmp-toggle-new" class="btn btn-secondary">
                  ${showNewFood ? 'Torna alla ricerca' : '+ Nuovo alimento'}
                </button>
              </div>
            </div>

            ${showNewFood ? `
              <form id="bmp-new-food-form" class="surface-box stack-sm">
                <div class="font-semibold text-sm">Nuovo alimento (valori per 100g / 1 porzione)</div>
                <div class="form-row">
                  <div class="form-group flex-2 mb-0">
                    <label class="form-label" for="bmp-nf-title">Nome alimento *</label>
                    <input type="text" id="bmp-nf-title" class="form-input" required value="${escapeHtml(search)}" placeholder="es. Petto di pollo ai ferri" />
                  </div>
                  <div class="form-group flex-1 mb-0">
                    <label class="form-label" for="bmp-nf-unit">Unità base</label>
                    <select id="bmp-nf-unit" class="form-select">
                      <option value="g">100 g</option>
                      <option value="ml">100 ml</option>
                      <option value="pz">1 pz / porzione</option>
                    </select>
                  </div>
                </div>
                <div class="form-row">
                  <div class="form-group flex-1 mb-0">
                    <label class="form-label" for="bmp-nf-kcal">Kcal *</label>
                    <input type="number" id="bmp-nf-kcal" class="form-input mono" step="1" min="0" required placeholder="165" />
                  </div>
                  <div class="form-group flex-1 mb-0">
                    <label class="form-label" for="bmp-nf-p">Proteine (g)</label>
                    <input type="number" id="bmp-nf-p" class="form-input mono" step="0.1" min="0" value="0" />
                  </div>
                  <div class="form-group flex-1 mb-0">
                    <label class="form-label" for="bmp-nf-c">Carbo (g)</label>
                    <input type="number" id="bmp-nf-c" class="form-input mono" step="0.1" min="0" value="0" />
                  </div>
                  <div class="form-group flex-1 mb-0">
                    <label class="form-label" for="bmp-nf-f">Grassi (g)</label>
                    <input type="number" id="bmp-nf-f" class="form-input mono" step="0.1" min="0" value="0" />
                  </div>
                </div>
                <div class="row-end">
                  <button type="submit" class="btn btn-primary">Salva alimento nel catalogo</button>
                </div>
              </form>
            ` : `
              ${pickedItem ? `
                <div class="callout-box callout-success stack-sm">
                  <div class="row-between">
                    <strong>${escapeHtml(pickedItem.title)}</strong>
                    <button type="button" class="btn btn-sm btn-secondary" id="bmp-clear-pick">Cambia</button>
                  </div>
                  <div class="form-row row-center">
                    <div class="form-group flex-1 mb-0">
                      <label class="form-label" for="bmp-qty">Quantità (${escapeHtml(unit)})</label>
                      <input type="number" id="bmp-qty" class="form-input mono" step="1" min="1" value="${escapeHtml(qty)}" />
                    </div>
                    <div class="flex-2 text-sm mono">
                      <strong>${Math.round(macros.kcal * factor)} kcal</strong> ·
                      P ${Math.round(macros.prot * factor * 10) / 10}g ·
                      C ${Math.round(macros.carbs * factor * 10) / 10}g ·
                      G ${Math.round(macros.fat * factor * 10) / 10}g
                    </div>
                    <button type="button" id="bmp-commit-btn" class="btn btn-primary">Aggiungi al diario</button>
                  </div>
                </div>` : ''}

              ${summary.topUsed.length > 0 && !search ? `
                <div>
                  <div class="text-xs text-tertiary font-semibold mb-1">Più usati</div>
                  <div class="cluster-xs flex-wrap">
                    ${summary.topUsed.map(it => `
                      <button type="button" class="btn btn-sm btn-secondary bmp-pick-btn" data-id="${escapeHtml(it.id)}">
                        + ${escapeHtml(it.title)}
                      </button>`).join('')}
                  </div>
                </div>` : ''}

              <div class="stack-xs" style="max-height:280px;overflow-y:auto;">
                ${items.length === 0 ? `
                  <div class="empty-state empty-state-compact">
                    Nessun alimento trovato per “${escapeHtml(search)}”. Clicca <strong>+ Nuovo alimento</strong> per salvarlo subito nel catalogo.
                  </div>` : items.map(it => {
                    const m = readFoodMacros(it, col);
                    const srv = resolveItemBaseServing(it, col.bridge_config);
                    return `
                      <button type="button" class="surface-box-white row-between bmp-pick-btn" data-id="${escapeHtml(it.id)}" style="width:100%;text-align:left;cursor:pointer;">
                        <span class="font-medium text-sm">${escapeHtml(it.title)}</span>
                        <span class="mono text-xs text-secondary">${Math.round(m.kcal)} kcal · P:${Math.round(m.prot)} C:${Math.round(m.carbs)} G:${Math.round(m.fat)} <span class="text-tertiary">/ ${srv.quantity}${srv.unit}</span></span>
                      </button>`;
                  }).join('')}
              </div>
            `}
          </div>

          <div class="modal-footer">
            <button type="button" class="btn btn-secondary" data-close-modal>Chiudi</button>
          </div>
        </div>
      </div>`;

    bind();
  }

  const allMap = () => new Map([...summary.topUsed, ...items].map(i => [i.id, i]));
  let searchTimer = null;

  function bind() {
    wrap.querySelectorAll('[data-close-modal]').forEach(b => b.addEventListener('click', close));
    wrap.querySelector('#bmp-date')?.addEventListener('change', (e) => { selectedDate = e.target.value || localTodayIso(); });
    wrap.querySelector('#bmp-toggle-new')?.addEventListener('click', () => {
      showNewFood = !showNewFood;
      render();
    });
    wrap.querySelector('#bmp-search')?.addEventListener('input', (e) => {
      search = e.target.value;
      clearTimeout(searchTimer);
      searchTimer = setTimeout(async () => {
        const res = await listCollectionItems(col.id, { search, page: 1, pageSize: 25 });
        items = res.items || [];
        render();
        const el = wrap.querySelector('#bmp-search');
        if (el) {
          el.focus();
          el.setSelectionRange(el.value.length, el.value.length);
        }
      }, 150);
    });
    wrap.querySelectorAll('.bmp-pick-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const it = allMap().get(btn.dataset.id);
        if (!it) return;
        pickedItem = it;
        const srv = resolveItemBaseServing(it, col.bridge_config);
        qty = srv.quantity || 100;
        unit = srv.unit || 'g';
        showNewFood = false;
        render();
        wrap.querySelector('#bmp-qty')?.focus();
      });
    });
    wrap.querySelector('#bmp-clear-pick')?.addEventListener('click', () => {
      pickedItem = null;
      render();
    });
    wrap.querySelector('#bmp-qty')?.addEventListener('input', (e) => {
      qty = Number(e.target.value) || 0;
      const baseServing = resolveItemBaseServing(pickedItem, col.bridge_config);
      const macros = readFoodMacros(pickedItem, col);
      const factor = baseServing.quantity > 0 ? qty / baseServing.quantity : 0;
      const preview = wrap.querySelector('#bmp-qty')?.closest('.form-row')?.querySelector('.mono.text-sm');
      if (preview) {
        preview.innerHTML = `<strong>${Math.round(macros.kcal * factor)} kcal</strong> · P ${Math.round(macros.prot * factor * 10) / 10}g · C ${Math.round(macros.carbs * factor * 10) / 10}g · G ${Math.round(macros.fat * factor * 10) / 10}g`;
      }
    });
    wrap.querySelector('#bmp-commit-btn')?.addEventListener('click', async (e) => {
      if (!pickedItem || qty <= 0) return;
      const btn = e.currentTarget;
      btn.disabled = true;
      try {
        const res = await logCollectionUsage({
          collectionId: col.id,
          item: pickedItem,
          quantity: qty,
          unit,
          logDate: selectedDate,
        });
        const label = `${pickedItem.title} (${qty} ${unit})`;
        pickedItem = null;
        showToastWithAction(`Aggiunto a Corpo: ${label}`, 'Annulla', async () => {
          await undoCollectionLogActions([res.undoToken]);
          onSaved?.();
        }, { durationMs: 6000 });
        onSaved?.();
        await loadData();
        render();
      } catch (err) {
        btn.disabled = false;
        showToast(`Errore: ${err.message}`, 'error', 4000);
      }
    });
    wrap.querySelector('#bmp-new-food-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const title = wrap.querySelector('#bmp-nf-title').value.trim();
      if (!title) return;
      const u = wrap.querySelector('#bmp-nf-unit').value || 'g';
      const k = getMacroKeys(col);
      const data = {
        [k.kcal]: Number(wrap.querySelector('#bmp-nf-kcal').value) || 0,
        [k.prot]: Number(wrap.querySelector('#bmp-nf-p').value) || 0,
        [k.carbs]: Number(wrap.querySelector('#bmp-nf-c').value) || 0,
        [k.fat]: Number(wrap.querySelector('#bmp-nf-f').value) || 0,
        serving_unit: u,
        base_serving_qty: u === 'pz' ? 1 : 100,
      };
      try {
        const created = await createCollectionItem(col.id, { title, data });
        pickedItem = created;
        qty = u === 'pz' ? 1 : 100;
        unit = u;
        showNewFood = false;
        search = '';
        await loadData();
        showToast(`Alimento "${title}" salvato nel catalogo.`, 'success', 2500);
        render();
      } catch (err) {
        showToast(`Errore salvataggio alimento: ${err.message}`, 'error', 4000);
      }
    });
  }

  await loadData();
  render();
}
