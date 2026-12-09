// src/modules/projects.js
// Sezione dedicata "Progetti" (progetti personali/interni separati dai Clienti):
// stato, obiettivi, link rapidi, note, to-do/eventi/movimenti collegati, menu Apple e selezione multipla.

import { store } from '../services/store.js';
import { formatCurrency, formatDate, escapeHtml } from '../utils/formatters.js';
import { icon } from '../utils/icons.js';
import { showToast, showToastWithAction } from '../utils/toast.js';
import { renderAppleMenu, closeAppleMenus } from '../utils/apple-menu.js';
import { openTodoModal } from './todos.js';

export const PROJECT_STATUSES = {
  idea: { label: 'Idea', badge: 'badge-gray' },
  active: { label: 'Attivo', badge: 'badge-green' },
  paused: { label: 'In pausa', badge: 'badge-yellow' },
  completed: { label: 'Completato', badge: 'badge-blue' },
  archived: { label: 'Archiviato', badge: 'badge-gray' },
};

const state = {
  activeProjectId: null,
  statusFilter: 'all',
  sortBy: 'name', // 'name' | 'recent' | 'todos'
  search: '',
  selectMode: false,
  selectedIds: new Set(),
};

function parseLinksText(raw) {
  return String(raw || '')
    .split('\n')
    .map(l => l.trim())
    .filter(Boolean)
    .map(line => {
      const idx = line.indexOf('|');
      if (idx > 0) {
        return { label: line.slice(0, idx).trim(), url: line.slice(idx + 1).trim() };
      }
      return { label: line.replace(/^https?:\/\//i, '').slice(0, 32), url: line };
    });
}

function formatLinksText(links) {
  if (!Array.isArray(links)) return '';
  return links.map(l => (l?.label && l?.url ? `${l.label} | ${l.url}` : l?.url || '')).filter(Boolean).join('\n');
}

export function renderProjects(container, router, params = {}) {
  if (params?.projectId) state.activeProjectId = params.projectId;
  if (state.activeProjectId) {
    const exists = store.getById('projects', state.activeProjectId);
    if (exists) {
      renderProjectDetail(container, router, exists);
      return;
    }
    state.activeProjectId = null;
  }

  router?.setBack?.(null);

  const allProjects = store.getAll('projects');
  const allTodos = store.getAll('todos');
  const allTx = store.getAll('finance_transactions');
  const q = state.search.trim().toLowerCase();

  const todosByProject = new Map();
  for (const t of allTodos) {
    if (!t.project_id) continue;
    if (!todosByProject.has(t.project_id)) todosByProject.set(t.project_id, { open: 0, total: 0 });
    const g = todosByProject.get(t.project_id);
    g.total++;
    if (!t.is_completed) g.open++;
  }

  const netByProject = new Map();
  for (const tx of allTx) {
    if (!tx.project_id) continue;
    const prev = netByProject.get(tx.project_id) || 0;
    netByProject.set(tx.project_id, prev + (tx.type === 'income' ? Number(tx.amount || 0) : -Number(tx.amount || 0)));
  }

  const filtered = allProjects
    .filter(p => state.statusFilter === 'all' || p.status === state.statusFilter)
    .filter(p => !q || `${p.name} ${p.category || ''} ${p.description || ''} ${p.notes || ''}`.toLowerCase().includes(q))
    .sort((a, b) => {
      if (state.sortBy === 'recent') return String(b.updated_at || b.created_at || '').localeCompare(String(a.updated_at || a.created_at || ''));
      if (state.sortBy === 'todos') return (todosByProject.get(b.id)?.open || 0) - (todosByProject.get(a.id)?.open || 0);
      return String(a.name || '').localeCompare(String(b.name || ''));
    });

  const visibleIds = new Set(filtered.map(p => p.id));
  for (const id of [...state.selectedIds]) {
    if (!visibleIds.has(id)) state.selectedIds.delete(id);
  }

  const activeFiltersCount = (state.statusFilter !== 'all' ? 1 : 0) + (state.sortBy !== 'name' ? 1 : 0);

  const filterMenu = renderAppleMenu({
    label: 'Filtra & Ordina',
    badge: activeFiltersCount || '',
    align: 'right',
    bodyHtml: `
      <div class="apple-menu-section">Stato</div>
      <select id="proj-status-filter" class="form-select">
        <option value="all" ${state.statusFilter === 'all' ? 'selected' : ''}>Tutti gli stati</option>
        ${Object.entries(PROJECT_STATUSES).map(([k, v]) => `<option value="${k}" ${state.statusFilter === k ? 'selected' : ''}>${v.label}</option>`).join('')}
      </select>
      <div class="apple-menu-sep"></div>
      <div class="apple-menu-section">Ordina per</div>
      <select id="proj-sort-select" class="form-select">
        <option value="name" ${state.sortBy === 'name' ? 'selected' : ''}>Nome (A → Z)</option>
        <option value="recent" ${state.sortBy === 'recent' ? 'selected' : ''}>Aggiornati di recente</option>
        <option value="todos" ${state.sortBy === 'todos' ? 'selected' : ''}>Più to-do aperti</option>
      </select>
      ${activeFiltersCount ? '<button type="button" class="apple-menu-item" id="proj-reset-filters">Ripristina filtri</button>' : ''}
    `,
  });

  const actionsMenu = renderAppleMenu({
    label: 'Azioni',
    align: 'right',
    bodyHtml: `
      <button type="button" class="apple-menu-item" id="proj-toggle-select">
        <span>${state.selectMode ? 'Esci da selezione multipla' : 'Selezione multipla'}</span>
      </button>
    `,
  });

  container.innerHTML = `
    <div class="stack-md">
      <div class="card filter-bar-card">
        <div class="filter-toolbar">
          <div class="filter-toolbar-left">
            <input type="search" id="proj-search" class="form-input max-w-input" placeholder="Cerca progetto..." value="${escapeHtml(state.search)}" aria-label="Cerca progetto" />
            <span class="text-xs text-tertiary">${filtered.length} ${filtered.length === 1 ? 'progetto' : 'progetti'}</span>
          </div>
          <div class="filter-toolbar-right cluster-sm">
            ${filterMenu}
            ${actionsMenu}
            <button type="button" id="proj-new-btn" class="btn btn-primary">${icon('plus', 14)} <span>Nuovo Progetto</span></button>
          </div>
        </div>
      </div>

      ${state.selectMode ? `
        <div class="card card-compact row-between" style="background:var(--surface-subtle, #f5f5f7);">
          <div class="cluster-sm">
            <button type="button" class="btn btn-sm btn-secondary" id="proj-sel-all">
              ${state.selectedIds.size === filtered.length && filtered.length > 0 ? 'Deseleziona tutti' : `Seleziona tutti (${filtered.length})`}
            </button>
            <span class="text-sm font-semibold">${state.selectedIds.size} selezionati</span>
          </div>
          ${state.selectedIds.size > 0 ? `
            <div class="cluster-sm flex-wrap">
              <button type="button" class="btn btn-sm btn-secondary" data-proj-bulk-status="active">Segna Attivi</button>
              <button type="button" class="btn btn-sm btn-secondary" data-proj-bulk-status="paused">Metti in pausa</button>
              <button type="button" class="btn btn-sm btn-danger" id="proj-bulk-trash">${icon('trash', 13)} <span>Sposta nel cestino (${state.selectedIds.size})</span></button>
            </div>
          ` : ''}
        </div>` : ''}

      ${filtered.length === 0 ? `
        <div class="card empty-state">
          <div class="empty-state-title">Nessun progetto trovato</div>
          <div class="empty-state-subtitle">Crea il tuo primo progetto personale o interno (es. app, canale YouTube, studio) separato dai Clienti.</div>
        </div>
      ` : `
        <div class="grid-3">
          ${filtered.map(p => {
            const meta = PROJECT_STATUSES[p.status] || PROJECT_STATUSES.active;
            const todoStats = todosByProject.get(p.id) || { open: 0, total: 0 };
            const net = netByProject.get(p.id);
            const links = Array.isArray(p.links) ? p.links : [];
            const checked = state.selectedIds.has(p.id);
            return `
              <div class="card proj-card" data-open-proj="${escapeHtml(p.id)}" style="cursor:pointer;border-top:3px solid ${escapeHtml(p.color || '#0066CC')};">
                <div class="row-between mb-2">
                  <div class="cluster-sm min-w-0">
                    ${state.selectMode ? `<input type="checkbox" class="proj-check" data-id="${escapeHtml(p.id)}" ${checked ? 'checked' : ''} />` : ''}
                    <div class="font-semibold text-base truncate">${escapeHtml(p.name)}</div>
                  </div>
                  <span class="badge ${meta.badge}">${meta.label}</span>
                </div>
                ${p.description ? `<p class="text-sm text-secondary mb-2">${escapeHtml(p.description)}</p>` : ''}
                <div class="cluster-sm flex-wrap text-xs text-tertiary mt-2">
                  ${p.category ? `<span class="badge badge-gray badge-sm">${escapeHtml(p.category)}</span>` : ''}
                  <span>${todoStats.open} to-do aperti</span>
                  ${links.length ? `<span>· ${links.length} link</span>` : ''}
                  ${net !== undefined ? `· <span class="mono ${net >= 0 ? 'text-success' : 'text-danger'}">${net >= 0 ? '+' : ''}${formatCurrency(net)}</span>` : ''}
                </div>
              </div>`;
          }).join('')}
        </div>
      `}
    </div>

    <div id="proj-modal-host"></div>
  `;

  const searchInp = container.querySelector('#proj-search');
  searchInp?.addEventListener('input', (e) => {
    const pos = e.target.selectionStart;
    state.search = e.target.value;
    renderProjects(container, router);
    const el = container.querySelector('#proj-search');
    if (el) {
      el.focus();
      try { el.setSelectionRange(pos ?? el.value.length, pos ?? el.value.length); } catch { /* ignore */ }
    }
  });

  container.querySelector('#proj-status-filter')?.addEventListener('change', (e) => {
    state.statusFilter = e.target.value;
    renderProjects(container, router);
  });
  container.querySelector('#proj-sort-select')?.addEventListener('change', (e) => {
    state.sortBy = e.target.value;
    renderProjects(container, router);
  });
  container.querySelector('#proj-reset-filters')?.addEventListener('click', () => {
    state.statusFilter = 'all';
    state.sortBy = 'name';
    closeAppleMenus();
    renderProjects(container, router);
  });

  container.querySelector('#proj-toggle-select')?.addEventListener('click', () => {
    state.selectMode = !state.selectMode;
    if (!state.selectMode) state.selectedIds.clear();
    closeAppleMenus();
    renderProjects(container, router);
  });

  container.querySelector('#proj-sel-all')?.addEventListener('click', () => {
    if (state.selectedIds.size === filtered.length) state.selectedIds.clear();
    else filtered.forEach(p => state.selectedIds.add(p.id));
    renderProjects(container, router);
  });

  container.querySelectorAll('[data-proj-bulk-status]').forEach(btn => {
    btn.addEventListener('click', () => {
      const nextStatus = btn.dataset.projBulkStatus;
      const ids = [...state.selectedIds];
      if (!ids.length) return;
      store.runBatch(() => {
        for (const id of ids) store.update('projects', id, { status: nextStatus });
      });
      state.selectedIds.clear();
      state.selectMode = false;
      showToast(`${ids.length} progetti aggiornati.`, 'success', 2500);
      renderProjects(container, router);
    });
  });

  container.querySelector('#proj-bulk-trash')?.addEventListener('click', () => {
    const ids = [...state.selectedIds];
    if (!ids.length) return;
    store.runBatch(() => {
      for (const id of ids) store.moveToTrash('projects', id);
    });
    state.selectedIds.clear();
    state.selectMode = false;
    showToastWithAction(`${ids.length} progetti spostati nel cestino.`, 'Annulla', () => {
      store.runBatch(() => {
        for (const id of ids) store.restoreFromTrash('projects', id);
      });
      renderProjects(container, router);
    }, { durationMs: 6000 });
    renderProjects(container, router);
  });

  container.querySelector('#proj-new-btn')?.addEventListener('click', () => {
    openProjectModal(null, container, router);
  });

  container.querySelectorAll('.proj-card').forEach(card => {
    card.addEventListener('click', (e) => {
      if (e.target.closest('input.proj-check')) {
        const chk = e.target.closest('input.proj-check');
        if (chk.checked) state.selectedIds.add(chk.dataset.id);
        else state.selectedIds.delete(chk.dataset.id);
        renderProjects(container, router);
        return;
      }
      if (state.selectMode) {
        const id = card.dataset.openProj;
        if (state.selectedIds.has(id)) state.selectedIds.delete(id);
        else state.selectedIds.add(id);
        renderProjects(container, router);
        return;
      }
      state.activeProjectId = card.dataset.openProj;
      renderProjects(container, router);
    });
  });
}

function renderProjectDetail(container, router, project) {
  router?.setBack?.(() => {
    state.activeProjectId = null;
    renderProjects(container, router);
  });

  const meta = PROJECT_STATUSES[project.status] || PROJECT_STATUSES.active;
  const todos = store.getAll('todos').filter(t => t.project_id === project.id);
  const openTodos = todos.filter(t => !t.is_completed);
  const doneTodos = todos.filter(t => t.is_completed);
  const appts = store.getAll('appointments').filter(a => a.project_id === project.id);
  const txs = store.getAll('finance_transactions').filter(tx => tx.project_id === project.id);
  const links = Array.isArray(project.links) ? project.links : [];

  container.innerHTML = `
    <div class="stack-md">
      <div class="card" style="border-top:4px solid ${escapeHtml(project.color || '#0066CC')};">
        <div class="row-between flex-wrap gap-3">
          <div>
            <div class="cluster-sm mb-1">
              <h2 class="text-xl font-bold">${escapeHtml(project.name)}</h2>
              <span class="badge ${meta.badge}">${meta.label}</span>
              ${project.category ? `<span class="badge badge-gray">${escapeHtml(project.category)}</span>` : ''}
            </div>
            ${project.description ? `<p class="text-sm text-secondary">${escapeHtml(project.description)}</p>` : ''}
          </div>
          <div class="cluster-sm">
            <button type="button" id="proj-detail-back" class="btn btn-sm btn-secondary">← Tutti i progetti</button>
            <button type="button" id="proj-detail-edit" class="btn btn-sm btn-secondary">${icon('edit', 13)} <span>Modifica</span></button>
            <button type="button" id="proj-detail-trash" class="btn btn-sm btn-danger">${icon('trash', 13)}</button>
          </div>
        </div>

        ${links.length > 0 ? `
          <div class="cluster-sm flex-wrap mt-3 pt-3 border-top-subtle">
            ${links.map(l => `
              <a href="${escapeHtml(l.url)}" target="_blank" rel="noopener noreferrer" class="btn btn-sm btn-secondary">
                ${icon('external', 12)} <span>${escapeHtml(l.label || l.url)}</span>
              </a>`).join('')}
          </div>` : ''}

        ${project.notes ? `
          <div class="surface-box mt-3 text-sm pre-wrap">${escapeHtml(project.notes)}</div>` : ''}
      </div>

      <div class="card">
        <div class="card-header">
          <div class="card-title">${icon('todos', 15)} <span>To-do del progetto (${openTodos.length} aperti)</span></div>
          <button type="button" id="proj-add-todo" class="btn btn-sm btn-primary">${icon('plus', 13)} <span>Nuovo To-do</span></button>
        </div>
        ${todos.length === 0 ? '<div class="text-sm text-tertiary">Nessun to-do collegato a questo progetto.</div>' : `
          <div class="stack-xs">
            ${[...openTodos, ...doneTodos].map(t => `
              <div class="list-row ${t.is_completed ? 'list-row-completed' : ''}">
                <label class="cluster-sm flex-1 min-w-0" style="cursor:pointer;">
                  <input type="checkbox" class="proj-todo-toggle" data-id="${escapeHtml(t.id)}" ${t.is_completed ? 'checked' : ''} />
                  <span class="${t.is_completed ? 'line-through text-tertiary' : 'font-medium'}">${escapeHtml(t.title)}</span>
                </label>
                ${t.due_date ? `<span class="mono text-xs text-tertiary">${formatDate(t.due_date)}</span>` : ''}
                <span class="badge ${t.priority === 'urgente' ? 'badge-red' : t.priority === 'alta' ? 'badge-yellow' : 'badge-gray'}">${escapeHtml(t.priority)}</span>
              </div>`).join('')}
          </div>`}
      </div>

      ${(appts.length > 0 || txs.length > 0) ? `
        <div class="grid-2">
          <div class="card">
            <div class="card-header"><div class="card-title">${icon('calendar', 15)} <span>Eventi (${appts.length})</span></div></div>
            ${appts.length === 0 ? '<div class="text-sm text-tertiary">Nessun evento collegato.</div>' : `
              <div class="stack-xs">
                ${appts.map(a => `<div class="row-between text-sm"><span>${escapeHtml(a.title)}</span><span class="mono text-xs text-tertiary">${formatDate(a.start_time)}</span></div>`).join('')}
              </div>`}
          </div>
          <div class="card">
            <div class="card-header"><div class="card-title">${icon('expenses', 15)} <span>Movimenti (${txs.length})</span></div></div>
            ${txs.length === 0 ? '<div class="text-sm text-tertiary">Nessun movimento collegato.</div>' : `
              <div class="stack-xs">
                ${txs.map(tx => `<div class="row-between text-sm"><span>${escapeHtml(tx.description || tx.category)}</span><span class="mono font-semibold ${tx.type === 'income' ? 'text-success' : 'text-danger'}">${tx.type === 'income' ? '+' : '-'}${formatCurrency(tx.amount)}</span></div>`).join('')}
              </div>`}
          </div>
        </div>` : ''}
    </div>

    <div id="proj-modal-host"></div>
    <div id="todo-modal-container"></div>
  `;

  container.querySelector('#proj-detail-back')?.addEventListener('click', () => {
    state.activeProjectId = null;
    renderProjects(container, router);
  });
  container.querySelector('#proj-detail-edit')?.addEventListener('click', () => {
    openProjectModal(project, container, router);
  });
  container.querySelector('#proj-detail-trash')?.addEventListener('click', () => {
    store.moveToTrash('projects', project.id);
    state.activeProjectId = null;
    showToastWithAction(`Progetto "${project.name}" spostato nel cestino.`, 'Annulla', () => {
      store.restoreFromTrash('projects', project.id);
      renderProjects(container, router);
    }, { durationMs: 5000 });
    renderProjects(container, router);
  });
  container.querySelector('#proj-add-todo')?.addEventListener('click', () => {
    openTodoModal(null, container, router, null, project.id);
  });
  container.querySelectorAll('.proj-todo-toggle').forEach(chk => {
    chk.addEventListener('change', () => {
      const done = chk.checked;
      store.update('todos', chk.dataset.id, { is_completed: done, completed_at: done ? new Date().toISOString() : null });
      renderProjects(container, router);
    });
  });
}

export function openProjectModal(project, container, router) {
  const host = container.querySelector('#proj-modal-host') || document.body;
  const isEdit = Boolean(project);
  host.innerHTML = `
    <div class="modal-overlay">
      <div class="modal-dialog">
        <div class="modal-header">
          <div class="modal-title">${isEdit ? 'Modifica Progetto' : 'Nuovo Progetto'}</div>
          <button type="button" class="btn btn-sm btn-secondary btn-icon" data-close-modal aria-label="Chiudi">${icon('close', 14)}</button>
        </div>
        <form id="proj-form">
          <div class="modal-body stack-sm">
            <div class="form-row">
              <div class="form-group flex-2 mb-0">
                <label class="form-label" for="pf-name">Nome Progetto *</label>
                <input type="text" id="pf-name" class="form-input" required value="${escapeHtml(project?.name || '')}" placeholder="es. Niolab YouTube, Niobase..." />
              </div>
              <div class="form-group flex-1 mb-0">
                <label class="form-label" for="pf-status">Stato</label>
                <select id="pf-status" class="form-select">
                  ${Object.entries(PROJECT_STATUSES).map(([k, v]) => `<option value="${k}" ${(project?.status || 'active') === k ? 'selected' : ''}>${v.label}</option>`).join('')}
                </select>
              </div>
            </div>
            <div class="form-row">
              <div class="form-group flex-2 mb-0">
                <label class="form-label" for="pf-cat">Categoria</label>
                <input type="text" id="pf-cat" class="form-input" value="${escapeHtml(project?.category || 'personale')}" placeholder="es. prodotto, contenuti, studio" />
              </div>
              <div class="form-group flex-1 mb-0">
                <label class="form-label" for="pf-color">Colore</label>
                <input type="color" id="pf-color" class="form-input" value="${escapeHtml(project?.color || '#0066CC')}" style="height:38px;padding:4px;" />
              </div>
            </div>
            <div class="form-group mb-0">
              <label class="form-label" for="pf-desc">Obiettivo / Descrizione breve</label>
              <input type="text" id="pf-desc" class="form-input" value="${escapeHtml(project?.description || '')}" placeholder="Cosa stai costruendo?" />
            </div>
            <div class="form-group mb-0">
              <label class="form-label" for="pf-links">Link rapidi (uno per riga, formato opzionale: Etichetta | URL)</label>
              <textarea id="pf-links" class="form-textarea mono" rows="2" placeholder="GitHub | https://github.com/...">${escapeHtml(formatLinksText(project?.links))}</textarea>
            </div>
            <div class="form-group mb-0">
              <label class="form-label" for="pf-notes">Note</label>
              <textarea id="pf-notes" class="form-textarea" rows="3">${escapeHtml(project?.notes || '')}</textarea>
            </div>
          </div>
          <div class="modal-footer">
            <button type="button" class="btn btn-secondary" data-close-modal>Annulla</button>
            <button type="submit" class="btn btn-primary">${isEdit ? 'Salva modifiche' : 'Crea Progetto'}</button>
          </div>
        </form>
      </div>
    </div>`;

  const close = () => { host.innerHTML = ''; };
  host.querySelectorAll('[data-close-modal]').forEach(b => b.addEventListener('click', close));
  host.querySelector('#proj-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const name = host.querySelector('#pf-name').value.trim();
    if (!name) return;
    const payload = {
      name,
      status: host.querySelector('#pf-status').value || 'active',
      category: host.querySelector('#pf-cat').value.trim() || 'personale',
      color: host.querySelector('#pf-color').value || '#0066CC',
      description: host.querySelector('#pf-desc').value.trim(),
      links: parseLinksText(host.querySelector('#pf-links').value),
      notes: host.querySelector('#pf-notes').value.trim(),
    };
    if (isEdit) {
      store.update('projects', project.id, payload);
      showToast('Progetto aggiornato.', 'success', 2200);
    } else {
      store.create('projects', payload);
      showToast('Progetto creato.', 'success', 2200);
    }
    close();
    renderProjects(container, router);
  });
}
