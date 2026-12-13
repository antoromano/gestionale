// src/mobile/views/m-tasks.js
// To-do Mobile: ricerca istantanea + Segmented Control iOS "Oggi | In arrivo | Fatti"
// + selezione multipla (Completa / Elimina in blocco con Undo 6s).

import { store } from '../../services/store.js';
import { showToast, showToastWithAction } from '../../utils/toast.js';
import { header, mi, esc, todayIso, dayOf, prioBadge, isOverdue, dueLabel, checkButton, clientName } from '../ui.js';
import { openTodoSheet, toggleTodo } from '../forms.js';

const state = { filter: 'today', query: '', selectMode: false, selected: new Set() };

function groups(today = todayIso()) {
  const all = store.getAll('todos');
  const open = all.filter(t => !t.is_completed);
  const byDue = (a, b) => String(a.due_date || '9999').localeCompare(String(b.due_date || '9999'));
  return {
    today: open.filter(t => t.due_date && dayOf(t.due_date) <= today).sort(byDue),
    upcoming: open.filter(t => !t.due_date || dayOf(t.due_date) > today).sort(byDue),
    done: all.filter(t => t.is_completed).sort((a, b) => String(b.completed_at || '').localeCompare(String(a.completed_at || ''))),
  };
}

function row(t) {
  const client = t.client_id ? store.getById('clients', t.client_id) : null;
  const late = isOverdue(t);
  const picked = state.selected.has(t.id);
  return `
    <div class="m-row">
      ${state.selectMode
        ? `<button type="button" class="m-icon-badge ${picked ? 'green' : 'subtle'}" data-pick="${esc(t.id)}" aria-label="Seleziona ${esc(t.title)}">${picked ? mi('check', 17) : ''}</button>`
        : checkButton(t.is_completed, `data-toggle="${esc(t.id)}" aria-label="${t.is_completed ? 'Riapri' : 'Segna come completato'}: ${esc(t.title)}"`)}
      <button type="button" class="m-row-main-btn" data-${state.selectMode ? 'pick' : 'edit'}="${esc(t.id)}">
        <span class="m-row-title ${t.is_completed ? 'm-done' : ''}">${esc(t.title)}</span>
        <span class="m-row-sub ${late ? 'm-late' : ''}">${esc([late ? 'Scaduto' : '', dueLabel(t), clientName(client)].filter(Boolean).join(' · ') || 'Senza scadenza')}</span>
      </button>
      <span class="m-row-end">${prioBadge(t.priority)}</span>
    </div>`;
}

function paintList(container) {
  const g = groups();
  const q = state.query.trim().toLowerCase();
  let list = g[state.filter] || [];
  if (q) {
    list = [...g.today, ...g.upcoming, ...g.done].filter(t => {
      const cName = clientName(t.client_id ? store.getById('clients', t.client_id) : null);
      return `${t.title} ${t.notes || ''} ${cName}`.toLowerCase().includes(q);
    });
  }

  const bulkBar = container.querySelector('#tasks-bulk-bar');
  if (bulkBar) {
    bulkBar.hidden = !state.selectMode;
    const count = state.selected.size;
    bulkBar.innerHTML = state.selectMode ? `
      <span class="m-small"><strong>${count}</strong> selezionati</span>
      <div style="display:flex;gap:8px;">
        <button type="button" class="m-btn m-btn-auto" id="tasks-bulk-done" ${count === 0 ? 'disabled' : ''}>Completa</button>
        <button type="button" class="m-btn m-btn-danger m-btn-auto" id="tasks-bulk-del" ${count === 0 ? 'disabled' : ''}>Elimina (${count})</button>
      </div>` : '';
  }

  const host = container.querySelector('#tasks-list');
  host.innerHTML = list.length
    ? `<div class="m-list">${list.slice(0, 200).map(row).join('')}</div>`
    : `<div class="m-card m-empty">${q ? 'Nessun to-do corrisponde alla ricerca.' : state.filter === 'done' ? 'Nessun to-do completato.' : state.filter === 'today' ? 'Nessuna scadenza rimasta per oggi.' : 'Nessuna attività in arrivo.'}</div>`;

  container.querySelectorAll('[data-filter]').forEach(b => {
    const k = b.dataset.filter;
    b.setAttribute('aria-pressed', String(!q && state.filter === k));
    const cnt = b.querySelector('.m-count');
    if (cnt) cnt.textContent = `(${g[k].length})`;
  });

  const subEl = container.querySelector('.m-header .m-sub');
  if (subEl) {
    const openCount = g.today.length + g.upcoming.length;
    subEl.textContent = `${openCount} ${openCount === 1 ? 'aperto' : 'aperti'}`;
  }
}

export function render(container, ctx) {
  const openCount = store.getAll('todos').filter(t => !t.is_completed).length;

  container.innerHTML = `
    ${header({
      title: 'To-do',
      subtitle: `${openCount} ${openCount === 1 ? 'aperto' : 'aperti'}`,
      back: ctx.canGoBack,
      initial: ctx.initial,
      right: `
        <button type="button" class="m-link" id="tasks-select-toggle">${state.selectMode ? 'Fine' : 'Seleziona'}</button>
        <button type="button" class="m-icon-btn" id="tasks-add" aria-label="Nuovo to-do">${mi('plus', 20)}</button>`,
    })}
    <div class="m-page">
      <div id="tasks-bulk-bar" class="m-card m-card-compact m-mb-3" style="display:flex;justify-content:space-between;align-items:center;gap:8px;" ${state.selectMode ? '' : 'hidden'}></div>

      <label class="m-search">
        ${mi('search', 18)}
        <input type="search" id="tasks-q" placeholder="Cerca nei to-do…" value="${esc(state.query)}" aria-label="Cerca nei to-do" />
      </label>

      <div class="m-seg" role="group" aria-label="Filtra attività">
        <button type="button" data-filter="today" aria-pressed="${state.filter === 'today'}">Oggi<span class="m-count"></span></button>
        <button type="button" data-filter="upcoming" aria-pressed="${state.filter === 'upcoming'}">In arrivo<span class="m-count"></span></button>
        <button type="button" data-filter="done" aria-pressed="${state.filter === 'done'}">Fatti<span class="m-count"></span></button>
      </div>

      <div id="tasks-list"></div>
    </div>`;

  const onChange = () => paintList(container);
  paintList(container);

  container.querySelector('#tasks-select-toggle').addEventListener('click', () => {
    state.selectMode = !state.selectMode;
    if (!state.selectMode) state.selected.clear();
    ctx.refresh();
  });

  container.querySelector('#tasks-bulk-bar').addEventListener('click', (e) => {
    if (e.target.closest('#tasks-bulk-done')) {
      const ids = [...state.selected];
      if (!ids.length) return;
      const nowIso = new Date().toISOString();
      store.runBatch(() => {
        for (const id of ids) store.update('todos', id, { is_completed: true, completed_at: nowIso });
      });
      state.selected.clear();
      state.selectMode = false;
      showToast(`${ids.length} to-do completati.`, 'success', 2500);
      ctx.refresh();
      return;
    }
    if (e.target.closest('#tasks-bulk-del')) {
      const ids = [...state.selected];
      if (!ids.length) return;
      store.runBatch(() => {
        for (const id of ids) store.moveToTrash('todos', id);
      });
      state.selected.clear();
      state.selectMode = false;
      showToastWithAction(`${ids.length} to-do spostati nel cestino.`, 'Annulla', () => {
        store.runBatch(() => {
          for (const id of ids) store.restoreFromTrash('todos', id);
        });
        ctx.refresh();
      }, { durationMs: 6000 });
      ctx.refresh();
    }
  });

  container.querySelector('#tasks-q').addEventListener('input', (e) => {
    state.query = e.target.value;
    paintList(container);
  });

  container.querySelectorAll('[data-filter]').forEach(b => b.addEventListener('click', () => {
    state.filter = b.dataset.filter;
    state.query = '';
    container.querySelector('#tasks-q').value = '';
    paintList(container);
  }));

  container.querySelector('#tasks-add').addEventListener('click', () => {
    openTodoSheet(null, {
      onChange: () => paintList(container),
      defaults: state.filter === 'today' ? { date: todayIso() } : {},
    });
  });

  container.querySelector('#tasks-list').addEventListener('click', (e) => {
    const pk = e.target.closest('[data-pick]');
    if (pk) {
      const id = pk.dataset.pick;
      if (state.selected.has(id)) state.selected.delete(id);
      else state.selected.add(id);
      paintList(container);
      return;
    }
    const tg = e.target.closest('[data-toggle]');
    if (tg) {
      toggleTodo(tg.dataset.toggle, onChange);
      return;
    }
    const ed = e.target.closest('[data-edit]');
    if (ed) openTodoSheet(store.getById('todos', ed.dataset.edit), { onChange });
  });
}
