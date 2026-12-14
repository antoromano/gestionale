// src/mobile/views/m-projects.js
// Vista Mobile iOS-native per Progetti personali/interni: filtri stato, selezione multipla e dettaglio con to-do.

import { store } from '../../services/store.js';
import { showToastWithAction } from '../../utils/toast.js';
import { header, mi, esc, checkButton, dueLabel } from '../ui.js';
import { openProjectSheet, openTodoSheet, toggleTodo } from '../forms.js';

const STATUS_META = {
  idea: { label: 'Idea', tone: '' },
  active: { label: 'Attivo', tone: 'green' },
  paused: { label: 'In pausa', tone: 'amber' },
  completed: { label: 'Completato', tone: 'blue' },
  archived: { label: 'Archiviato', tone: '' },
};

const state = {
  filter: 'all',
  query: '',
  activeId: null,
  selectMode: false,
  selected: new Set(),
};

export function render(container, ctx) {
  if (!ctx?._internal) {
    state.activeId = ctx?.params?.projectId || null;
  }
  if (state.activeId) {
    const p = store.getById('projects', state.activeId);
    if (p) {
      renderDetail(container, ctx, p);
      return;
    }
    state.activeId = null;
  }

  const all = store.getAll('projects');
  const todos = store.getAll('todos');
  const q = state.query.trim().toLowerCase();
  const list = all
    .filter(p => state.filter === 'all' || p.status === state.filter)
    .filter(p => !q || `${p.name} ${p.category || ''} ${p.description || ''}`.toLowerCase().includes(q))
    .sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));

  container.innerHTML = `
    ${header({
      title: 'Progetti',
      subtitle: `${all.filter(p => p.status === 'active').length} attivi · ${all.length} totali`,
      back: ctx.canGoBack,
      initial: ctx.initial,
      right: `
        <button type="button" class="m-link" id="mp-sel-toggle">${state.selectMode ? 'Fine' : 'Seleziona'}</button>
        <button type="button" class="m-icon-btn" id="mp-add" aria-label="Nuovo progetto">${mi('plus', 20)}</button>`,
    })}
    <div class="m-page">
      ${state.selectMode ? `
        <div class="m-card m-card-compact m-mb-3" style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
          <span class="m-small"><strong>${state.selected.size}</strong> selezionati</span>
          <button type="button" class="m-btn m-btn-danger m-btn-auto" id="mp-bulk-del" ${state.selected.size === 0 ? 'disabled' : ''}>Elimina (${state.selected.size})</button>
        </div>` : ''}

      <label class="m-search">
        ${mi('search', 18)}
        <input type="search" id="mp-q" placeholder="Cerca progetto…" value="${esc(state.query)}" />
      </label>

      <div class="m-pills" role="group">
        ${[['all', 'Tutti'], ['active', 'Attivi'], ['idea', 'Idee'], ['paused', 'In pausa']].map(([k, l]) => `
          <button type="button" class="m-pill" data-mp-filter="${k}" aria-pressed="${state.filter === k}">${l}</button>`).join('')}
      </div>

      <div class="m-list">
        ${list.length ? list.map(p => {
          const m = STATUS_META[p.status] || STATUS_META.active;
          const openTodos = todos.filter(t => t.project_id === p.id && !t.is_completed).length;
          const picked = state.selected.has(p.id);
          return `
            <button type="button" class="m-row" data-open-proj="${esc(p.id)}">
              ${state.selectMode
                ? `<span class="m-icon-badge ${picked ? 'green' : 'subtle'}">${picked ? mi('check', 18) : ''}</span>`
                : `<span class="m-icon-badge">${mi('folder', 19)}</span>`}
              <span class="m-row-main">
                <span class="m-row-title">${esc(p.name)}</span>
                <span class="m-row-sub">${esc([p.category || 'personale', `${openTodos} to-do aperti`, p.description].filter(Boolean).join(' · '))}</span>
              </span>
              <span class="m-row-end"><span class="m-tag ${m.tone}">${esc(m.label)}</span>${mi('chevron', 18)}</span>
            </button>`;
        }).join('') : '<div class="m-empty">Nessun progetto trovato. Tocca "+" per crearne uno.</div>'}
      </div>
    </div>`;

  const rerender = () => render(container, { ...ctx, _internal: true });
  container.querySelector('#mp-q').addEventListener('input', (e) => { state.query = e.target.value; rerender(); });
  container.querySelectorAll('[data-mp-filter]').forEach(b => b.addEventListener('click', () => { state.filter = b.dataset.mpFilter; rerender(); }));
  container.querySelector('#mp-add').addEventListener('click', () => openProjectSheet(null, { onChange: rerender }));
  container.querySelector('#mp-sel-toggle').addEventListener('click', () => {
    state.selectMode = !state.selectMode;
    if (!state.selectMode) state.selected.clear();
    rerender();
  });
  container.querySelector('#mp-bulk-del')?.addEventListener('click', () => {
    const ids = [...state.selected];
    if (!ids.length) return;
    store.runBatch(() => { for (const id of ids) store.moveToTrash('projects', id); });
    state.selected.clear();
    state.selectMode = false;
    showToastWithAction(`${ids.length} progetti spostati nel cestino.`, 'Annulla', () => {
      store.runBatch(() => { for (const id of ids) store.restoreFromTrash('projects', id); });
      rerender();
    }, { durationMs: 6000 });
    rerender();
  });
  container.querySelectorAll('[data-open-proj]').forEach(b => b.addEventListener('click', () => {
    const id = b.dataset.openProj;
    if (state.selectMode) {
      if (state.selected.has(id)) state.selected.delete(id);
      else state.selected.add(id);
      rerender();
      return;
    }
    state.activeId = id;
    rerender();
  }));
}

function renderDetail(container, ctx, p) {
  const m = STATUS_META[p.status] || STATUS_META.active;
  const todos = store.getAll('todos').filter(t => t.project_id === p.id);
  const links = Array.isArray(p.links) ? p.links : [];
  const rerender = () => render(container, { ...ctx, _internal: true });

  container.innerHTML = `
    ${header({
      title: p.name,
      subtitle: `${m.label} · ${p.category || 'personale'}`,
      back: true,
      backLabel: 'Progetti',
      right: `<button type="button" class="m-link" id="mp-edit">Modifica</button>`,
      initial: ctx.initial,
    })}
    <div class="m-page">
      ${p.description || p.notes ? `
        <div class="m-card m-mb-3">
          ${p.description ? `<p class="m-card-title m-mb-2">${esc(p.description)}</p>` : ''}
          ${p.notes ? `<p class="m-small" style="white-space:pre-wrap;">${esc(p.notes)}</p>` : ''}
        </div>` : ''}

      ${links.length ? `
        <section class="m-section">
          <div class="m-section-head"><h2>Link rapidi</h2></div>
          <div class="m-list">
            ${links.map(l => `
              <a class="m-row" href="${esc(l.url)}" target="_blank" rel="noopener noreferrer">
                <span class="m-row-main"><span class="m-row-title">${esc(l.label || l.url)}</span></span>
                <span class="m-row-end">${mi('chevron', 18)}</span>
              </a>`).join('')}
          </div>
        </section>` : ''}

      <section class="m-section">
        <div class="m-section-head">
          <h2>To-do (${todos.filter(t => !t.is_completed).length} aperti)</h2>
          <button type="button" class="m-link" id="mp-add-todo">+ To-do</button>
        </div>
        <div class="m-list">
          ${todos.length ? todos.map(t => `
            <div class="m-row">
              ${checkButton(t.is_completed, `data-mp-toggle="${esc(t.id)}"`)}
              <button type="button" class="m-row-main-btn" data-mp-edit-todo="${esc(t.id)}">
                <span class="m-row-title ${t.is_completed ? 'm-done' : ''}">${esc(t.title)}</span>
                ${dueLabel(t) ? `<span class="m-row-sub">${esc(dueLabel(t))}</span>` : ''}
              </button>
            </div>`).join('') : '<div class="m-empty">Nessun to-do collegato a questo progetto.</div>'}
        </div>
      </section>
    </div>`;

  container.querySelector('[data-m-back]')?.addEventListener('click', (e) => {
    if (!ctx.canGoBack) {
      e.stopPropagation();
      state.activeId = null;
      rerender();
    }
  });
  container.querySelector('#mp-edit').addEventListener('click', () => openProjectSheet(p, { onChange: rerender }));
  container.querySelector('#mp-add-todo').addEventListener('click', () => openTodoSheet(null, { onChange: rerender, defaults: { project_id: p.id } }));
  container.querySelectorAll('[data-mp-toggle]').forEach(b => b.addEventListener('click', () => toggleTodo(b.dataset.mpToggle, rerender)));
  container.querySelectorAll('[data-mp-edit-todo]').forEach(b => b.addEventListener('click', () => openTodoSheet(store.getById('todos', b.dataset.mpEditTodo), { onChange: rerender })));
}
