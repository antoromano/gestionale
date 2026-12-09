// src/modules/todos.js
// Gestione To-do con scadenze rapide, raggruppamento per mese, compensi autonomi e collegati (macOS Native Productivity Craft)

import { store } from '../services/store.js';
import { formatDateTime, formatCurrency, formatMonthYear } from '../utils/formatters.js';
import { showToast, showToastWithAction } from '../utils/toast.js';
import { icon } from '../utils/icons.js';

let currentFilter = 'all'; // 'all' | 'open' | 'completed' | 'urgent'
let searchQuery = '';
let clientFilter = '';
let projectFilter = '';
let selectMode = false;
const selectedTodoIds = new Set();

const esc = (v) => String(v ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');

export function renderTodos(container, router) {
  const allTodos = store.getAll('todos');
  const clients = store.getAll('clients');
  const projects = store.getAll('projects');
  const quotes = store.getAll('quotes');

  // Preserve search focus across live keystrokes
  const activeEl = document.activeElement;
  const restoreSearchFocus = activeEl?.id === 'todos-search-input';
  const selStart = restoreSearchFocus ? activeEl.selectionStart : null;
  const selEnd = restoreSearchFocus ? activeEl.selectionEnd : null;

  const filteredTodos = allTodos.filter(t => {
    if (currentFilter === 'open' && t.is_completed) return false;
    if (currentFilter === 'completed' && !t.is_completed) return false;
    if (currentFilter === 'urgent' && (t.is_completed || (t.priority !== 'urgente' && t.priority !== 'alta'))) return false;
    if (clientFilter && t.client_id !== clientFilter) return false;
    if (projectFilter && t.project_id !== projectFilter) return false;
    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      const titleMatch = (t.title || '').toLowerCase().includes(q);
      const notesMatch = (t.notes || '').toLowerCase().includes(q);
      return titleMatch || notesMatch;
    }
    return true;
  });

  const visibleIds = new Set(filteredTodos.map(t => t.id));
  for (const id of [...selectedTodoIds]) {
    if (!visibleIds.has(id)) selectedTodoIds.delete(id);
  }

  const groupedByMonth = {};
  filteredTodos.forEach(t => {
    const key = formatMonthYear(t.due_date || t.created_at);
    if (!groupedByMonth[key]) {
      groupedByMonth[key] = { pending: [], completed: [] };
    }
    if (t.is_completed) groupedByMonth[key].completed.push(t);
    else groupedByMonth[key].pending.push(t);
  });

  container.innerHTML = `
    <div class="card filter-bar-card">
      <div class="filter-toolbar">
        <div class="filter-toolbar-left">
          <input
            type="search"
            id="todos-search-input"
            class="form-input max-w-input"
            placeholder="Cerca to-do..."
            value="${esc(searchQuery)}"
            aria-label="Cerca to-do"
          />
          <select id="todos-client-filter" class="form-select max-w-input" aria-label="Filtra per cliente">
            <option value="">Tutti i clienti</option>
            ${clients.map(c => `<option value="${esc(c.id)}" ${clientFilter === c.id ? 'selected' : ''}>${esc(c.company_name || `${c.first_name || ''} ${c.last_name || ''}`.trim())}</option>`).join('')}
          </select>
          <select id="todos-project-filter" class="form-select max-w-input" aria-label="Filtra per progetto">
            <option value="">Tutti i progetti</option>
            ${projects.map(p => `<option value="${esc(p.id)}" ${projectFilter === p.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}
          </select>
          <select id="todos-status-filter" class="form-select max-w-narrow" aria-label="Filtra per stato">
            <option value="all" ${currentFilter === 'all' ? 'selected' : ''}>Tutti</option>
            <option value="open" ${currentFilter === 'open' ? 'selected' : ''}>Da fare</option>
            <option value="completed" ${currentFilter === 'completed' ? 'selected' : ''}>Completati</option>
            <option value="urgent" ${currentFilter === 'urgent' ? 'selected' : ''}>Urgenti</option>
          </select>
        </div>

        <div class="filter-toolbar-right">
          <button type="button" id="todos-select-mode-btn" class="btn btn-secondary">
            ${selectMode ? 'Fine selezione' : 'Seleziona'}
          </button>
          <button type="button" id="todos-new-btn" class="btn btn-primary">
            ${icon('plus', 14)}
            <span>Nuovo To-do</span>
          </button>
        </div>
      </div>
    </div>

    ${selectMode ? `
      <div class="card card-compact row-between mb-3" style="background:var(--surface-subtle, #f5f5f7);">
        <div class="cluster-sm">
          <button type="button" id="todos-select-all-btn" class="btn btn-sm btn-secondary">
            ${selectedTodoIds.size === filteredTodos.length && filteredTodos.length > 0 ? 'Deseleziona tutti' : `Seleziona tutti (${filteredTodos.length})`}
          </button>
          <span class="text-sm font-semibold">${selectedTodoIds.size} selezionati</span>
        </div>
        ${selectedTodoIds.size > 0 ? `
          <div class="cluster-sm">
            <button type="button" id="todos-bulk-complete-btn" class="btn btn-sm btn-secondary">${icon('check', 13)} <span>Completa (${selectedTodoIds.size})</span></button>
            <button type="button" id="todos-bulk-trash-btn" class="btn btn-sm btn-danger">${icon('trash', 13)} <span>Sposta nel cestino (${selectedTodoIds.size})</span></button>
          </div>
        ` : ''}
      </div>` : ''}

    ${Object.keys(groupedByMonth).length === 0 ? `
      <div class="card empty-state">
        Nessun to-do trovato con i criteri selezionati.
      </div>
    ` : Object.entries(groupedByMonth).map(([monthYear, group]) => `
      <div class="card">
        <div class="card-header card-header-bordered">
          <div class="card-title">
            ${icon('calendar', 15)}
            <span>${esc(monthYear)}</span>
          </div>
          <div class="text-xs text-tertiary mono">
            ${group.pending.length} da fare • ${group.completed.length} completati
          </div>
        </div>

        <div>
          <div class="section-h section-h-first">Da fare (${group.pending.length})</div>

          ${group.pending.length === 0 ? `
            <div class="text-sm text-tertiary italic mb-3">Nessuna attività in sospeso</div>
          ` : `
            <div class="stack-sm mb-3">
              ${group.pending.map(t => renderTodoRow(t, clients, quotes, projects)).join('')}
            </div>
          `}
        </div>

        ${group.completed.length > 0 ? `
          <div class="pt-3 border-top-subtle">
            <div class="section-h section-h-first text-success">Completati (${group.completed.length})</div>
            <div class="stack-sm">
              ${group.completed.map(t => renderTodoRow(t, clients, quotes, projects)).join('')}
            </div>
          </div>
        ` : ''}
      </div>
    `).join('')}

    <div id="todo-modal-container"></div>
  `;

  const searchInput = container.querySelector('#todos-search-input');
  if (restoreSearchFocus && searchInput) {
    searchInput.focus();
    if (selStart !== null && selEnd !== null) {
      try { searchInput.setSelectionRange(selStart, selEnd); } catch (_) { /* ignore */ }
    }
  }

  searchInput?.addEventListener('input', (e) => {
    searchQuery = e.target.value;
    renderTodos(container, router);
  });
  container.querySelector('#todos-client-filter')?.addEventListener('change', (e) => {
    clientFilter = e.target.value;
    renderTodos(container, router);
  });
  container.querySelector('#todos-project-filter')?.addEventListener('change', (e) => {
    projectFilter = e.target.value;
    renderTodos(container, router);
  });
  container.querySelector('#todos-status-filter')?.addEventListener('change', (e) => {
    currentFilter = e.target.value;
    renderTodos(container, router);
  });

  container.querySelector('#todos-select-mode-btn')?.addEventListener('click', () => {
    selectMode = !selectMode;
    if (!selectMode) selectedTodoIds.clear();
    renderTodos(container, router);
  });

  container.querySelector('#todos-select-all-btn')?.addEventListener('click', () => {
    if (selectedTodoIds.size === filteredTodos.length) selectedTodoIds.clear();
    else filteredTodos.forEach(t => selectedTodoIds.add(t.id));
    renderTodos(container, router);
  });

  container.querySelector('#todos-bulk-complete-btn')?.addEventListener('click', () => {
    const ids = [...selectedTodoIds];
    if (!ids.length) return;
    const nowIso = new Date().toISOString();
    store.runBatch(() => {
      for (const id of ids) store.update('todos', id, { is_completed: true, completed_at: nowIso });
    });
    selectedTodoIds.clear();
    selectMode = false;
    showToast(`${ids.length} to-do completati.`, 'success', 2500);
    renderTodos(container, router);
  });

  container.querySelector('#todos-bulk-trash-btn')?.addEventListener('click', () => {
    const ids = [...selectedTodoIds];
    if (!ids.length) return;
    store.runBatch(() => {
      for (const id of ids) store.moveToTrash('todos', id);
    });
    selectedTodoIds.clear();
    selectMode = false;
    showToastWithAction(`${ids.length} to-do spostati nel cestino.`, 'Annulla', () => {
      store.runBatch(() => {
        for (const id of ids) store.restoreFromTrash('todos', id);
      });
      renderTodos(container, router);
    }, { durationMs: 6000 });
    renderTodos(container, router);
  });

  container.querySelector('#todos-new-btn')?.addEventListener('click', () => {
    openTodoModal(null, container, router);
  });

  container.querySelectorAll('.todo-select-check').forEach(cb => {
    cb.addEventListener('change', (e) => {
      const id = e.target.getAttribute('data-id');
      if (e.target.checked) selectedTodoIds.add(id);
      else selectedTodoIds.delete(id);
      renderTodos(container, router);
    });
  });

  container.querySelectorAll('.todo-checkbox').forEach(cb => {
    cb.addEventListener('change', (e) => {
      const todoId = e.target.getAttribute('data-id');
      const isCompleted = e.target.checked;
      store.update('todos', todoId, {
        is_completed: isCompleted,
        completed_at: isCompleted ? new Date().toISOString() : null,
      });
      renderTodos(container, router);
    });
  });

  container.querySelectorAll('.todo-edit-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      const todoId = e.currentTarget.getAttribute('data-id');
      const todo = store.getById('todos', todoId);
      openTodoModal(todo, container, router);
    });
  });

  container.querySelectorAll('.todo-trash-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      const todoId = e.currentTarget.getAttribute('data-id');
      store.moveToTrash('todos', todoId);
      showToastWithAction('To-do spostato nel cestino.', 'Annulla', () => {
        store.restoreFromTrash('todos', todoId);
        renderTodos(container, router);
      }, { durationMs: 5000 });
      renderTodos(container, router);
    });
  });
}

function renderTodoRow(t, clients, quotes, projects = []) {
  const client = t.client_id ? clients.find(c => c.id === t.client_id) : null;
  const clientLabel = client ? (client.company_name || `${client.first_name || ''} ${client.last_name || ''}`.trim()) : '';
  const project = t.project_id ? projects.find(p => p.id === t.project_id) : null;
  const quote = t.quote_id ? quotes.find(q => q.id === t.quote_id) : null;
  const isOverdue = !t.is_completed && t.due_date && t.due_date < new Date().toISOString();

  let compBadge = '';
  if (t.compensation_mode === 'autonomous' && t.compensation_amount > 0) {
    compBadge = `<span class="badge badge-green mono">${formatCurrency(t.compensation_amount)} (Autonomo)</span>`;
  } else if (t.compensation_mode === 'included_in_quote') {
    compBadge = `<span class="badge badge-blue">Incluso in prev. N. ${esc(quote?.quote_number || '')}</span>`;
  } else if (t.compensation_mode === 'extra' && t.compensation_amount > 0) {
    compBadge = `<span class="badge badge-yellow mono">Extra: ${formatCurrency(t.compensation_amount)}</span>`;
  }

  return `
    <div class="list-row ${t.is_completed ? 'list-row-completed' : ''}">
      <div class="cluster-md min-w-0 flex-1">
        ${selectMode ? `
          <input
            type="checkbox"
            data-id="${esc(t.id)}"
            class="todo-select-check"
            ${selectedTodoIds.has(t.id) ? 'checked' : ''}
            aria-label="Seleziona ${esc(t.title)}"
          />` : `
          <input
            type="checkbox"
            data-id="${esc(t.id)}"
            class="todo-checkbox"
            ${t.is_completed ? 'checked' : ''}
            aria-label="${esc(t.title)}"
          />`}
        <div class="min-w-0 flex-1">
          <div class="font-semibold text-base ${t.is_completed ? 'line-through text-tertiary' : 'text-primary'}">
            ${esc(t.title)}
          </div>
          ${t.notes ? `<div class="text-sm text-secondary mt-1">${esc(t.notes)}</div>` : ''}
          <div class="cluster-sm text-xs text-tertiary mt-1">
            ${clientLabel ? `<span class="font-medium text-secondary">${esc(clientLabel)}</span>` : ''}
            ${project ? `<span class="badge badge-blue badge-sm">${esc(project.name)}</span>` : ''}
            ${t.due_date ? `<span class="mono ${isOverdue ? 'text-danger font-semibold' : ''}">${formatDateTime(t.due_date)}</span>` : ''}
            ${compBadge}
            ${t.source === 'ai' ? `<span class="badge badge-purple badge-sm">${icon('sparkles', 10)} <span>IA</span></span>` : ''}
          </div>
        </div>
      </div>

      <div class="row-actions">
        <span class="badge ${t.priority === 'urgente' ? 'badge-red' : t.priority === 'alta' ? 'badge-yellow' : 'badge-gray'}">
          ${esc(t.priority)}
        </span>
        <button type="button" class="btn btn-sm btn-secondary btn-icon todo-edit-btn" data-id="${esc(t.id)}" title="Modifica" aria-label="Modifica">${icon('edit', 13)}</button>
        <button type="button" class="btn btn-sm btn-danger btn-icon todo-trash-btn" data-id="${esc(t.id)}" title="Cestina" aria-label="Cestina">${icon('trash', 13)}</button>
      </div>
    </div>
  `;
}

export function openTodoModal(todo, parentContainer, router, initialClientId = null, initialProjectId = null) {
  const modalContainer = parentContainer.querySelector('#todo-modal-container') || document.body;
  const clients = store.getAll('clients');
  const projects = store.getAll('projects');
  const quotes = store.getAll('quotes');

  const isEdit = Boolean(todo);
  const now = new Date();

  const getDateOffset = (hours = 0, days = 0) => {
    const d = new Date(now.getTime() + (hours * 3600 + days * 86400) * 1000);
    return d.toISOString().slice(0, 16);
  };

  const hasComp = todo?.compensation_mode === 'autonomous' || todo?.compensation_mode === 'extra';

  const modalHtml = `
    <div class="modal-overlay" id="todo-modal-overlay">
      <div class="modal-dialog">
        <div class="modal-header">
          <div class="modal-title">${isEdit ? 'Modifica To-do' : 'Nuovo To-do'}</div>
          <button type="button" class="btn btn-sm btn-secondary btn-icon" id="close-todo-modal-btn" aria-label="Chiudi">${icon('close', 14)}</button>
        </div>

        <form id="todo-modal-form">
          <div class="modal-body">
            <div class="form-group">
              <label class="form-label" for="m-todo-title">Titolo To-do *</label>
              <input type="text" id="m-todo-title" class="form-input" value="${esc(todo?.title || '')}" required placeholder="es. Inviare revisione bozze" />
            </div>

            <div class="form-row">
              <div class="form-group flex-1">
                <label class="form-label" for="m-todo-client">Cliente</label>
                <select id="m-todo-client" class="form-select">
                  <option value="">Nessun cliente</option>
                  ${clients.map(c => `
                    <option value="${esc(c.id)}" ${(todo?.client_id || initialClientId) === c.id ? 'selected' : ''}>
                      ${esc(c.company_name || `${c.first_name || ''} ${c.last_name || ''}`.trim())}
                    </option>
                  `).join('')}
                </select>
              </div>

              <div class="form-group flex-1">
                <label class="form-label" for="m-todo-project">Progetto</label>
                <select id="m-todo-project" class="form-select">
                  <option value="">Nessun progetto</option>
                  ${projects.map(p => `
                    <option value="${esc(p.id)}" ${(todo?.project_id || initialProjectId) === p.id ? 'selected' : ''}>
                      ${esc(p.name)}
                    </option>
                  `).join('')}
                </select>
              </div>

              <div class="form-group flex-1">
                <label class="form-label" for="m-todo-quote">Preventivo / Lavoro collegato</label>
                <select id="m-todo-quote" class="form-select">
                  <option value="">Nessun preventivo</option>
                  ${quotes.map(q => `
                    <option value="${esc(q.id)}" ${todo?.quote_id === q.id ? 'selected' : ''}>
                      N. ${esc(q.quote_number)} - ${esc(q.title)}
                    </option>
                  `).join('')}
                </select>
              </div>
            </div>

            <div class="form-group">
              <label class="form-label" for="m-todo-due">Scadenza</label>
              <div class="cluster-sm mb-2">
                <button type="button" class="btn btn-sm btn-secondary quick-date-btn" data-val="${getDateOffset(0, 0)}">Oggi</button>
                <button type="button" class="btn btn-sm btn-secondary quick-date-btn" data-val="${getDateOffset(0, 1)}">Domani</button>
                <button type="button" class="btn btn-sm btn-secondary quick-date-btn" data-val="${getDateOffset(1, 0)}">Fra 1 ora</button>
                <button type="button" class="btn btn-sm btn-secondary quick-date-btn" data-val="${getDateOffset(0, 3)}">Tra 3 giorni</button>
                <button type="button" class="btn btn-sm btn-secondary quick-date-btn" data-val="${getDateOffset(0, 7)}">Tra 1 settimana</button>
                <button type="button" class="btn btn-sm btn-secondary quick-date-btn" data-val="">Nessuna</button>
              </div>
              <input type="datetime-local" id="m-todo-due" class="form-input mono" value="${esc(todo?.due_date ? todo.due_date.slice(0, 16) : '')}" />
            </div>

            <div class="form-row">
              <div class="form-group flex-1">
                <label class="form-label" for="m-todo-priority">Priorità</label>
                <select id="m-todo-priority" class="form-select">
                  <option value="bassa" ${todo?.priority === 'bassa' ? 'selected' : ''}>Bassa</option>
                  <option value="media" ${!todo || todo?.priority === 'media' ? 'selected' : ''}>Media</option>
                  <option value="alta" ${todo?.priority === 'alta' ? 'selected' : ''}>Alta</option>
                  <option value="urgente" ${todo?.priority === 'urgente' ? 'selected' : ''}>Urgente</option>
                </select>
              </div>

              <div class="form-group flex-1">
                <label class="form-label" for="m-todo-comp-mode">Regime Compenso</label>
                <select id="m-todo-comp-mode" class="form-select">
                  <option value="none" ${!todo || todo.compensation_mode === 'none' ? 'selected' : ''}>Senza compenso</option>
                  <option value="autonomous" ${todo?.compensation_mode === 'autonomous' ? 'selected' : ''}>Compenso autonomo</option>
                  <option value="included_in_quote" ${todo?.compensation_mode === 'included_in_quote' ? 'selected' : ''}>Incluso nel preventivo</option>
                  <option value="extra" ${todo?.compensation_mode === 'extra' ? 'selected' : ''}>Compenso aggiuntivo (Extra)</option>
                </select>
              </div>
            </div>

            <div id="m-todo-comp-fields" ${hasComp ? '' : 'hidden'}>
              <div class="form-row">
                <div class="form-group flex-1">
                  <label class="form-label" for="m-todo-comp-amt">Importo Compenso (€)</label>
                  <input type="number" id="m-todo-comp-amt" class="form-input mono" step="0.01" value="${todo?.compensation_amount || ''}" />
                </div>
                <div class="form-group flex-1">
                  <label class="form-label" for="m-todo-deposit">Acconto ricevuto (€)</label>
                  <input type="number" id="m-todo-deposit" class="form-input mono" step="0.01" value="${todo?.deposit_received || ''}" />
                </div>
                <div class="form-group flex-1">
                  <label class="form-label" for="m-todo-balance">Saldo ricevuto (€)</label>
                  <input type="number" id="m-todo-balance" class="form-input mono" step="0.01" value="${todo?.balance_received || ''}" />
                </div>
              </div>
            </div>

            <div class="form-group form-group-last">
              <label class="form-label" for="m-todo-notes">Note Operative</label>
              <textarea id="m-todo-notes" class="form-textarea" rows="3" placeholder="Informazioni dettagliate...">${esc(todo?.notes || '')}</textarea>
            </div>
          </div>

          <div class="modal-footer">
            <button type="button" class="btn btn-secondary" id="cancel-todo-modal-btn">Annulla</button>
            <button type="submit" class="btn btn-primary">${isEdit ? 'Salva Modifiche' : 'Crea To-do'}</button>
          </div>
        </form>
      </div>
    </div>
  `;

  const div = document.createElement('div');
  div.innerHTML = modalHtml;
  modalContainer.appendChild(div);

  const overlay = div.querySelector('#todo-modal-overlay');
  const form = div.querySelector('#todo-modal-form');
  const compModeSelect = div.querySelector('#m-todo-comp-mode');
  const compFields = div.querySelector('#m-todo-comp-fields');

  compModeSelect.addEventListener('change', () => {
    const isComp = compModeSelect.value === 'autonomous' || compModeSelect.value === 'extra';
    compFields.hidden = !isComp;
  });

  div.querySelectorAll('.quick-date-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      div.querySelector('#m-todo-due').value = btn.getAttribute('data-val');
    });
  });

  const closeModal = () => div.remove();
  div.querySelector('#close-todo-modal-btn').addEventListener('click', closeModal);
  div.querySelector('#cancel-todo-modal-btn').addEventListener('click', closeModal);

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
    const title = div.querySelector('#m-todo-title').value.trim();
    if (!title) return;

    const payload = {
      title,
      client_id: div.querySelector('#m-todo-client').value || null,
      project_id: div.querySelector('#m-todo-project')?.value || null,
      quote_id: div.querySelector('#m-todo-quote').value || null,
      due_date: div.querySelector('#m-todo-due').value || null,
      priority: div.querySelector('#m-todo-priority').value || 'media',
      compensation_mode: compModeSelect.value,
      compensation_amount: parseFloat(div.querySelector('#m-todo-comp-amt')?.value) || 0,
      deposit_received: parseFloat(div.querySelector('#m-todo-deposit')?.value) || 0,
      balance_received: parseFloat(div.querySelector('#m-todo-balance')?.value) || 0,
      notes: div.querySelector('#m-todo-notes').value.trim(),
    };

    if (isEdit) {
      store.update('todos', todo.id, payload);
    } else {
      store.create('todos', { ...payload, is_completed: false, source: 'manual' });
    }

    closeModal();
    if (router?.refresh) router.refresh();
    else renderTodos(parentContainer, router);
  });
}
