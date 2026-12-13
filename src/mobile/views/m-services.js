// src/mobile/views/m-services.js
// Sotto-tab Lavoro -> Servizi (`services_catalog`):
// elenco ricercabile con categoria, prezzo, unità e descrizione, creazione/modifica/cestino con Annulla,
// selezione multipla e foglio pragmatico ⚙ Impostazioni Servizi (ordinamento & filtro categoria).

import { store } from '../../services/store.js';
import { showToast, showToastWithAction } from '../../utils/toast.js';
import { hapticLight, hapticSuccess, hapticWarning } from '../haptics.js';
import { header, openSheet, mi, esc, eur } from '../ui.js';
import { openServiceSheet } from '../forms.js';

const state = {
  query: '',
  category: 'all',
  sortBy: 'name', // 'name' | 'price_desc' | 'price_asc'
  selectMode: false,
  selected: new Set(),
};

function openServicesSettingsSheet(categories, onChange) {
  openSheet({
    title: 'Impostazioni Servizi',
    body: `
      <div class="m-field">
        <span class="m-label">Ordinamento listino</span>
        <div class="m-choice-row" id="srv-sort-group">
          ${[
            ['name', 'Nome A–Z'],
            ['price_desc', 'Prezzo ↓'],
            ['price_asc', 'Prezzo ↑'],
          ].map(([val, label]) => `
            <button type="button" class="m-pill" data-srv-sort="${val}" aria-pressed="${state.sortBy === val ? 'true' : 'false'}">${label}</button>`).join('')}
        </div>
      </div>

      ${categories.length ? `
        <div class="m-field">
          <span class="m-label">Filtra per categoria</span>
          <div class="m-pills m-pills-wrap" id="srv-cat-group">
            <button type="button" class="m-pill" data-srv-cat="all" aria-pressed="${state.category === 'all' ? 'true' : 'false'}">Tutte</button>
            ${categories.map(c => `
              <button type="button" class="m-pill" data-srv-cat="${esc(c)}" aria-pressed="${state.category === c ? 'true' : 'false'}">${esc(c)}</button>`).join('')}
          </div>
        </div>` : ''}`,
    footer: `
      <button type="button" class="m-btn m-btn-auto" id="srv-reset">Ripristina</button>
      <button type="button" class="m-btn m-btn-primary" data-sheet-close>Chiudi</button>`,
    onMount(el, close) {
      el.querySelectorAll('[data-srv-sort]').forEach(btn => {
        btn.addEventListener('click', () => {
          state.sortBy = btn.dataset.srvSort;
          hapticLight();
          el.querySelectorAll('[data-srv-sort]').forEach(x => x.setAttribute('aria-pressed', x === btn ? 'true' : 'false'));
          onChange?.();
        });
      });

      el.querySelectorAll('[data-srv-cat]').forEach(btn => {
        btn.addEventListener('click', () => {
          state.category = btn.dataset.srvCat;
          hapticLight();
          el.querySelectorAll('[data-srv-cat]').forEach(x => x.setAttribute('aria-pressed', x === btn ? 'true' : 'false'));
          onChange?.();
        });
      });

      el.querySelector('#srv-reset')?.addEventListener('click', () => {
        state.sortBy = 'name';
        state.category = 'all';
        hapticLight();
        close();
        onChange?.();
      });
    },
  });
}

export function render(container, ctx) {
  const all = store.getAll('services_catalog');
  const categories = [...new Set(all.map(s => s.category).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  if (state.category !== 'all' && !categories.includes(state.category)) {
    state.category = 'all';
  }

  const q = state.query.trim().toLowerCase();
  const list = all
    .filter(s => state.category === 'all' || s.category === state.category)
    .filter(s => !q || `${s.name || ''} ${s.category || ''} ${s.description || ''} ${s.details || ''}`.toLowerCase().includes(q))
    .sort((a, b) => {
      if (state.sortBy === 'price_desc') return (Number(b.price) || 0) - (Number(a.price) || 0);
      if (state.sortBy === 'price_asc') return (Number(a.price) || 0) - (Number(b.price) || 0);
      return String(a.name || '').localeCompare(String(b.name || ''));
    });

  const visibleIds = new Set(list.map(s => s.id));
  for (const id of [...state.selected]) {
    if (!visibleIds.has(id)) state.selected.delete(id);
  }

  container.innerHTML = `
    ${header({
      title: 'Servizi',
      subtitle: `${all.length} ${all.length === 1 ? 'voce' : 'voci'} a listino${state.category !== 'all' ? ` · ${state.category}` : ''}`,
      back: ctx.canGoBack,
      initial: ctx.initial,
      right: `
        <button type="button" class="m-link" id="msrv-sel-toggle">${state.selectMode ? 'Fine' : 'Seleziona'}</button>
        <button type="button" class="m-icon-btn" id="msrv-settings" aria-label="Impostazioni Servizi">${mi('settings', 19)}</button>
        <button type="button" class="m-icon-btn" id="msrv-add" aria-label="Nuovo servizio">${mi('plus', 20)}</button>`,
    })}
    <div class="m-page">
      ${state.selectMode ? `
        <div class="m-card m-card-compact" style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
          <span class="m-small"><strong>${state.selected.size}</strong> selezionati</span>
          <button type="button" class="m-btn m-btn-sm m-btn-danger m-btn-auto" id="msrv-bulk-del" ${state.selected.size === 0 ? 'disabled' : ''}>Elimina (${state.selected.size})</button>
        </div>` : ''}

      <label class="m-search">
        ${mi('search', 18)}
        <input type="search" id="msrv-q" placeholder="Cerca servizio, categoria o descrizione…" value="${esc(state.query)}" aria-label="Cerca servizi" />
      </label>

      ${categories.length > 1 ? `
        <div class="m-pills" data-no-tab-swipe role="group" aria-label="Categorie servizi">
          <button type="button" class="m-pill" data-msrv-cat="all" aria-pressed="${state.category === 'all'}">Tutti (${all.length})</button>
          ${categories.map(c => `<button type="button" class="m-pill" data-msrv-cat="${esc(c)}" aria-pressed="${state.category === c}">${esc(c)}</button>`).join('')}
        </div>` : ''}

      <div class="m-list">
        ${list.length ? list.map(s => {
          const picked = state.selected.has(s.id);
          return `
            <button type="button" class="m-row" data-msrv-item="${esc(s.id)}">
              ${state.selectMode
                ? `<span class="m-icon-badge ${picked ? 'green' : 'subtle'}">${picked ? mi('check', 18) : ''}</span>`
                : `<span class="m-icon-badge">${mi('package', 19)}</span>`}
              <span class="m-row-main">
                <span class="m-row-title">${esc(s.name || 'Servizio')}</span>
                <span class="m-row-sub">${esc([s.category || 'Generale', s.description].filter(Boolean).join(' · '))}</span>
              </span>
              <span class="m-row-end m-row-end-stack">
                <span class="m-amount">${eur(s.price ?? 0, { decimals: 2 })}</span>
                <span class="m-small">/ ${esc(s.unit || 'pz')}</span>
              </span>
            </button>`;
        }).join('') : `<div class="m-empty">${q ? 'Nessun servizio corrisponde alla ricerca.' : 'Nessun servizio nel listino. Tocca "+" in alto per aggiungerne uno.'}</div>`}
      </div>
    </div>`;

  const onChange = () => ctx.refresh();

  container.querySelector('#msrv-q')?.addEventListener('input', (e) => {
    state.query = e.target.value;
    ctx.refresh();
    const inp = container.querySelector('#msrv-q');
    if (inp) {
      inp.focus();
      try { inp.setSelectionRange(inp.value.length, inp.value.length); } catch { /* ignore */ }
    }
  });

  container.querySelectorAll('[data-msrv-cat]').forEach(btn => {
    btn.addEventListener('click', () => {
      hapticLight();
      state.category = btn.dataset.msrvCat;
      ctx.refresh();
    });
  });

  container.querySelector('#msrv-settings')?.addEventListener('click', () => {
    hapticLight();
    openServicesSettingsSheet(categories, onChange);
  });

  container.querySelector('#msrv-add')?.addEventListener('click', () => {
    hapticLight();
    openServiceSheet(null, { onChange });
  });

  container.querySelector('#msrv-sel-toggle')?.addEventListener('click', () => {
    hapticLight();
    state.selectMode = !state.selectMode;
    if (!state.selectMode) state.selected.clear();
    ctx.refresh();
  });

  container.querySelector('#msrv-bulk-del')?.addEventListener('click', () => {
    const ids = [...state.selected];
    if (!ids.length) return;
    store.runBatch(() => { for (const id of ids) store.moveToTrash('services_catalog', id); });
    state.selected.clear();
    state.selectMode = false;
    hapticWarning();
    showToastWithAction(`${ids.length} servizi spostati nel cestino.`, 'Annulla', () => {
      store.runBatch(() => { for (const id of ids) store.restoreFromTrash('services_catalog', id); });
      hapticSuccess();
      ctx.refresh();
    }, { durationMs: 6000 });
    ctx.refresh();
  });

  container.querySelectorAll('[data-msrv-item]').forEach(btn => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.msrvItem;
      if (state.selectMode) {
        hapticLight();
        if (state.selected.has(id)) state.selected.delete(id);
        else state.selected.add(id);
        ctx.refresh();
        return;
      }
      const item = store.getById('services_catalog', id);
      if (item) openServiceSheet(item, { onChange });
      else showToast('Servizio non trovato.', 'error', 2000);
    });
  });
}
