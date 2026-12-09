// src/modules/catalog.js
// Catalogo Servizi e Prodotti: Anagrafica, categorie e inserimento rapido nei preventivi

import { store } from '../services/store.js';
import { formatCurrency } from '../utils/formatters.js';
import { showToastWithAction } from '../utils/toast.js';
import { renderAppleMenu, closeAppleMenus } from '../utils/apple-menu.js';
import { icon } from '../utils/icons.js';

let catalogSearch = '';
let catalogCatFilter = 'all';
let catalogSortBy = 'name'; // 'name' | 'price_desc' | 'price_asc'
let catalogSelectMode = false;
const selectedCatalogIds = new Set();

const esc = (v) => String(v ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');

export function renderCatalog(container, router) {
  const items = store.getAll('services_catalog');

  // Preserve search focus across live keystrokes
  const activeEl = document.activeElement;
  const restoreSearchFocus = activeEl?.id === 'cat-search-input';
  const selStart = restoreSearchFocus ? activeEl.selectionStart : null;
  const selEnd = restoreSearchFocus ? activeEl.selectionEnd : null;

  const filtered = items.filter(it => {
    if (catalogCatFilter !== 'all' && it.category !== catalogCatFilter) return false;
    if (catalogSearch) {
      const q = catalogSearch.toLowerCase();
      const nMatch = (it.name || '').toLowerCase().includes(q);
      const dMatch = (it.description || '').toLowerCase().includes(q);
      return nMatch || dMatch;
    }
    return true;
  }).sort((a, b) => {
    if (catalogSortBy === 'price_desc') return (Number(b.price) || 0) - (Number(a.price) || 0);
    if (catalogSortBy === 'price_asc') return (Number(a.price) || 0) - (Number(b.price) || 0);
    return String(a.name || '').localeCompare(String(b.name || ''));
  });

  const visibleCatIds = new Set(filtered.map(it => it.id));
  for (const id of [...selectedCatalogIds]) {
    if (!visibleCatIds.has(id)) selectedCatalogIds.delete(id);
  }
  const categories = Array.from(new Set(items.map(it => it.category).filter(Boolean)));
  const activeCatFilters = (catalogCatFilter !== 'all' ? 1 : 0) + (catalogSortBy !== 'name' ? 1 : 0);

  const filterMenu = renderAppleMenu({
    label: 'Filtra & Ordina',
    badge: activeCatFilters || '',
    bodyHtml: `
      <div class="apple-menu-section">Categoria</div>
      <select id="cat-category-filter" class="form-select" aria-label="Filtra per categoria">
        <option value="all" ${catalogCatFilter === 'all' ? 'selected' : ''}>Tutte le categorie</option>
        ${categories.map(c => `<option value="${esc(c)}" ${catalogCatFilter === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}
      </select>
      <div class="apple-menu-sep"></div>
      <div class="apple-menu-section">Ordina per</div>
      <select id="cat-sort-select" class="form-select">
        <option value="name" ${catalogSortBy === 'name' ? 'selected' : ''}>Nome (A → Z)</option>
        <option value="price_desc" ${catalogSortBy === 'price_desc' ? 'selected' : ''}>Prezzo decrescente</option>
        <option value="price_asc" ${catalogSortBy === 'price_asc' ? 'selected' : ''}>Prezzo crescente</option>
      </select>
      ${activeCatFilters ? '<button type="button" class="apple-menu-item" id="cat-reset-filters">Ripristina filtri</button>' : ''}
    `,
  });

  const actionsMenu = renderAppleMenu({
    label: 'Azioni',
    bodyHtml: `
      <button type="button" class="apple-menu-item" id="cat-toggle-select">
        <span>${catalogSelectMode ? 'Esci da selezione multipla' : 'Selezione multipla'}</span>
      </button>
    `,
  });

  container.innerHTML = `
    <div class="card filter-bar-card">
      <div class="filter-toolbar">
        <div class="filter-toolbar-left">
          <input
            type="search"
            id="cat-search-input"
            class="form-input max-w-input"
            placeholder="Cerca nel catalogo..."
            value="${esc(catalogSearch)}"
            aria-label="Cerca nel catalogo"
          />
        </div>

        <div class="filter-toolbar-right cluster-sm">
          ${filterMenu}
          ${actionsMenu}
          <button type="button" id="new-catalog-item-btn" class="btn btn-primary">
            ${icon('plus', 14)}
            <span>Nuovo Servizio / Prodotto</span>
          </button>
        </div>
      </div>
    </div>

    ${catalogSelectMode ? `
      <div class="card card-compact row-between mb-3" style="background:var(--surface-subtle, #f5f5f7);">
        <div class="cluster-sm">
          <button type="button" class="btn btn-sm btn-secondary" id="cat-sel-all">
            ${selectedCatalogIds.size === filtered.length && filtered.length > 0 ? 'Deseleziona tutti' : `Seleziona tutti (${filtered.length})`}
          </button>
          <span class="text-sm font-semibold">${selectedCatalogIds.size} selezionati</span>
        </div>
        ${selectedCatalogIds.size > 0 ? `
          <button type="button" class="btn btn-sm btn-danger" id="cat-bulk-trash">${icon('trash', 13)} <span>Sposta nel cestino (${selectedCatalogIds.size})</span></button>
        ` : ''}
      </div>` : ''}

    ${filtered.length === 0 ? `
      <div class="card empty-state">
        Nessun elemento nel catalogo. Aggiungi i tuoi servizi standard per velocizzare la creazione dei preventivi.
      </div>
    ` : `
      <div class="grid-3">
        ${filtered.map(it => `
          <div class="card kpi-card">
            <div>
              <div class="row-between-start mb-2">
                <div class="cluster-xs">
                  ${catalogSelectMode ? `<input type="checkbox" class="cat-sel-check" data-id="${esc(it.id)}" ${selectedCatalogIds.has(it.id) ? 'checked' : ''} />` : ''}
                  <span class="badge badge-gray">${esc(it.category || 'Generale')}</span>
                </div>
                <div class="row-actions">
                  <button type="button" class="btn btn-sm btn-secondary btn-icon cat-edit-btn" data-id="${esc(it.id)}" title="Modifica" aria-label="Modifica">${icon('edit', 13)}</button>
                  <button type="button" class="btn btn-sm btn-secondary btn-icon cat-duplicate-btn" data-id="${esc(it.id)}" title="Duplica questa voce" aria-label="Duplica questa voce">${icon('quotes', 13)}</button>
                  <button type="button" class="btn btn-sm btn-danger btn-icon cat-trash-btn" data-id="${esc(it.id)}" title="Sposta nel cestino" aria-label="Sposta nel cestino">${icon('trash', 13)}</button>
                </div>
              </div>

              <div class="font-semibold text-md text-primary mb-2">${esc(it.name)}</div>
              <div class="mb-2">
                <span class="mono font-bold text-lg text-accent">${formatCurrency(it.price)}</span>
                <span class="text-xs text-tertiary"> / ${esc(it.unit || 'pz')}</span>
              </div>

              ${it.description ? `<div class="text-sm text-secondary mb-2">${esc(it.description)}</div>` : ''}
              ${it.details ? `<div class="text-xs text-tertiary italic">${esc(it.details)}</div>` : ''}
            </div>

            <div class="mt-3 pt-3 border-top-subtle">
              <button type="button" class="btn btn-sm btn-secondary w-full create-quote-with-item-btn" data-id="${esc(it.id)}">
                ${icon('plus', 13)}
                <span>Crea Preventivo con questa voce</span>
              </button>
            </div>
          </div>
        `).join('')}
      </div>
    `}

    <div id="catalog-modal-container"></div>
  `;

  const searchInput = container.querySelector('#cat-search-input');
  if (restoreSearchFocus && searchInput) {
    searchInput.focus();
    if (selStart !== null && selEnd !== null) {
      try { searchInput.setSelectionRange(selStart, selEnd); } catch (_) { /* ignore */ }
    }
  }

  searchInput?.addEventListener('input', (e) => {
    catalogSearch = e.target.value;
    renderCatalog(container, router);
  });
  container.querySelector('#cat-category-filter')?.addEventListener('change', (e) => {
    catalogCatFilter = e.target.value;
    renderCatalog(container, router);
  });
  container.querySelector('#cat-sort-select')?.addEventListener('change', (e) => {
    catalogSortBy = e.target.value;
    renderCatalog(container, router);
  });
  container.querySelector('#cat-reset-filters')?.addEventListener('click', () => {
    catalogCatFilter = 'all';
    catalogSortBy = 'name';
    closeAppleMenus();
    renderCatalog(container, router);
  });
  container.querySelector('#cat-toggle-select')?.addEventListener('click', () => {
    catalogSelectMode = !catalogSelectMode;
    if (!catalogSelectMode) selectedCatalogIds.clear();
    closeAppleMenus();
    renderCatalog(container, router);
  });
  container.querySelector('#cat-sel-all')?.addEventListener('click', () => {
    if (selectedCatalogIds.size === filtered.length) selectedCatalogIds.clear();
    else filtered.forEach(it => selectedCatalogIds.add(it.id));
    renderCatalog(container, router);
  });
  container.querySelectorAll('.cat-sel-check').forEach(chk => {
    chk.addEventListener('change', () => {
      if (chk.checked) selectedCatalogIds.add(chk.dataset.id);
      else selectedCatalogIds.delete(chk.dataset.id);
      renderCatalog(container, router);
    });
  });
  container.querySelector('#cat-bulk-trash')?.addEventListener('click', () => {
    const ids = [...selectedCatalogIds];
    if (!ids.length) return;
    store.runBatch(() => { for (const id of ids) store.moveToTrash('services_catalog', id); });
    selectedCatalogIds.clear();
    catalogSelectMode = false;
    showToastWithAction(`${ids.length} servizi spostati nel cestino.`, 'Annulla', () => {
      store.runBatch(() => { for (const id of ids) store.restoreFromTrash('services_catalog', id); });
      renderCatalog(container, router);
    }, { durationMs: 6000 });
    renderCatalog(container, router);
  });

  container.querySelector('#new-catalog-item-btn')?.addEventListener('click', () => {
    openCatalogModal(null, container, router);
  });

  container.querySelectorAll('.cat-edit-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-id');
      const item = store.getById('services_catalog', id);
      openCatalogModal(item, container, router);
    });
  });

  container.querySelectorAll('.cat-duplicate-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      store.duplicateCatalogItem(btn.getAttribute('data-id'));
      renderCatalog(container, router);
    });
  });

  container.querySelectorAll('.cat-trash-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-id');
      if (confirm('Spostare questa voce nel cestino?')) {
        store.moveToTrash('services_catalog', id);
        renderCatalog(container, router);
      }
    });
  });

  container.querySelectorAll('.create-quote-with-item-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-id');
      const item = store.getById('services_catalog', id);
      if (item) {
        router.navigate('quotes');
        setTimeout(() => {
          const quotesModule = window._appModules?.quotes;
          if (quotesModule) {
            quotesModule.openQuoteEditorModal({
              items: [{
                description: item.name,
                quantity: 1,
                unit: item.unit || 'pz',
                unit_price: item.price,
                discount_percent: 0,
                is_freebie: false,
                visible_details: item.details || item.description || '',
                images: [],
              }],
            }, document.getElementById('app-main-content'), router);
          }
        }, 50);
      }
    });
  });
}

function openCatalogModal(item, parentContainer, router) {
  const modalContainer = parentContainer.querySelector('#catalog-modal-container') || document.body;
  const isEdit = Boolean(item);

  const modalHtml = `
    <div class="modal-overlay" id="catalog-modal-overlay">
      <div class="modal-dialog">
        <div class="modal-header">
          <div class="modal-title">${isEdit ? 'Modifica Servizio/Prodotto' : 'Nuovo Servizio/Prodotto'}</div>
          <button type="button" class="btn btn-sm btn-secondary btn-icon" id="close-cat-modal-btn" aria-label="Chiudi">${icon('close', 14)}</button>
        </div>

        <form id="cat-modal-form">
          <div class="modal-body">
            <div class="form-row">
              <div class="form-group flex-2">
                <label class="form-label" for="cat-name">Nome Servizio / Articolo *</label>
                <input type="text" id="cat-name" class="form-input" value="${esc(item?.name || '')}" required placeholder="es. Sviluppo Web App SaaS / API Integration" />
              </div>
              <div class="form-group flex-1">
                <label class="form-label" for="cat-category">Categoria</label>
                <input type="text" id="cat-category" class="form-input" list="cat-preset-list" value="${esc(item?.category || 'Sviluppo Software')}" />
                <datalist id="cat-preset-list">
                  <option value="Sviluppo Web & SaaS"></option>
                  <option value="API & Integrazioni Backend"></option>
                  <option value="DevOps & Cloud (Docker/CI-CD)"></option>
                  <option value="Canone Manutenzione & SLA"></option>
                  <option value="Code Audit & Ottimizzazione"></option>
                  <option value="Consulenza Tecnica"></option>
                </datalist>
              </div>
            </div>

            <div class="form-row">
              <div class="form-group flex-1">
                <label class="form-label" for="cat-price">Prezzo Base (€) *</label>
                <input type="number" id="cat-price" class="form-input mono" step="0.01" value="${item?.price ?? ''}" required placeholder="0.00" />
              </div>
              <div class="form-group flex-1">
                <label class="form-label" for="cat-unit">Unità di Misura</label>
                <input type="text" id="cat-unit" class="form-input" value="${esc(item?.unit || 'pz')}" placeholder="pz, ore, giorni, a corpo" />
              </div>
            </div>

            <div class="form-group">
              <label class="form-label" for="cat-desc">Descrizione Sintetica</label>
              <input type="text" id="cat-desc" class="form-input" value="${esc(item?.description || '')}" placeholder="Breve sintesi per il listino" />
            </div>

            <div class="form-group form-group-last">
              <label class="form-label" for="cat-details">Dettagli Predefiniti (da inserire nel preventivo)</label>
              <textarea id="cat-details" class="form-textarea" rows="3" placeholder="Specifiche tecniche dettagliate che appariranno nel PDF...">${esc(item?.details || '')}</textarea>
            </div>
          </div>

          <div class="modal-footer">
            <button type="button" class="btn btn-secondary" id="cancel-cat-modal-btn">Annulla</button>
            <button type="submit" class="btn btn-primary">${isEdit ? 'Salva Modifiche' : 'Aggiungi al Catalogo'}</button>
          </div>
        </form>
      </div>
    </div>
  `;

  const div = document.createElement('div');
  div.innerHTML = modalHtml;
  modalContainer.appendChild(div);

  const overlay = div.querySelector('#catalog-modal-overlay');
  const form = div.querySelector('#cat-modal-form');

  const closeModal = () => div.remove();
  div.querySelector('#close-cat-modal-btn').addEventListener('click', closeModal);
  div.querySelector('#cancel-cat-modal-btn').addEventListener('click', closeModal);

  let mouseDownOnBackdrop = false;
  overlay.addEventListener('mousedown', (e) => {
    mouseDownOnBackdrop = (e.target === overlay);
  });
  overlay.addEventListener('mouseup', (e) => {
    if (mouseDownOnBackdrop && e.target === overlay) closeModal();
    mouseDownOnBackdrop = false;
  });

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const name = div.querySelector('#cat-name').value.trim();
    const price = parseFloat(div.querySelector('#cat-price').value);
    if (!name || isNaN(price)) {
      alert('Compila nome e prezzo.');
      return;
    }

    const payload = {
      name,
      category: div.querySelector('#cat-category').value.trim() || 'Generale',
      price,
      unit: div.querySelector('#cat-unit').value.trim() || 'pz',
      description: div.querySelector('#cat-desc').value.trim(),
      details: div.querySelector('#cat-details').value.trim(),
    };

    if (isEdit) {
      store.update('services_catalog', item.id, payload);
    } else {
      store.create('services_catalog', payload);
    }

    closeModal();
    renderCatalog(parentContainer, router);
  });
}
