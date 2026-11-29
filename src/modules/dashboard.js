// src/modules/dashboard.js
// Vista "Oggi" — macOS Native Productivity Craft:
// Quick-Add Bar, Sintesi KPI Tabulare, Attività Prioritarie, Prossimi Appuntamenti e Lavori in Corso.

import { store } from '../services/store.js';
import { formatDate, formatDateTime, formatCurrency } from '../utils/formatters.js';
import { icon } from '../utils/icons.js';
import { openTodoModal } from './todos.js';
import { openAppointmentModal } from './calendar.js';
import { openQuoteManagerModal } from './quote-manager.js';

const esc = (v) => String(v ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');

export function renderDashboard(container, router) {
  const todos = store.getAll('todos');
  const appointments = store.getAll('appointments');
  const quotes = store.getAll('quotes');
  const clients = store.getAll('clients');

  const now = new Date();
  const nowIso = now.toISOString();
  const todayStr = nowIso.split('T')[0];

  // 1. To-do aperti, urgenti e scaduti
  const openTodos = todos.filter(t => !t.is_completed);
  const urgentTodos = openTodos.filter(t => t.priority === 'urgente' || t.priority === 'alta');
  const overdueTodos = openTodos.filter(t => t.due_date && t.due_date < nowIso);

  // 2. Scadenze e appuntamenti futuri o di oggi
  const allUpcomingAppointments = appointments
    .filter(a => a.start_time >= todayStr)
    .sort((a, b) => new Date(a.start_time) - new Date(b.start_time));
  const upcomingAppointments = allUpcomingAppointments.slice(0, 6);

  // 3. Lavori aperti collegati ai clienti o ai preventivi
  const allOpenJobs = quotes
    .filter(q => q.status === 'accettato' || q.status === 'inviato')
    .filter(q => q.work_status !== 'Completato' && q.work_status !== 'Consegnato');
  const openJobs = allOpenJobs.slice(0, 6);

  container.innerHTML = `
    <!-- Quick-Add Bar Attività Operativa -->
    <div class="quick-todo-card">
      <div class="quick-todo-header">
        <span class="cluster-sm text-primary">
          ${icon('todos', 15)}
          <span>Nuova attività rapida</span>
        </span>
        <span class="text-xs text-tertiary">Invio rapido nella lista operativa</span>
      </div>

      <form id="quick-todo-form">
        <div class="quick-todo-main">
          <input
            type="text"
            id="quick-todo-title"
            class="form-input flex-3"
            placeholder="Cosa devi fare? (es. Revisionare contratto, deploy produzione, inviare bozza...)"
            required
            autocomplete="off"
          />
          <select id="quick-todo-client" class="form-select flex-1 max-w-input" aria-label="Cliente associato">
            <option value="">Nessun cliente</option>
            ${clients.map(c => `<option value="${esc(c.id)}">${esc(c.company_name || `${c.first_name || ''} ${c.last_name || ''}`.trim())}</option>`).join('')}
          </select>
          <button type="button" id="quick-todo-toggle-details" class="btn btn-secondary" aria-expanded="false" aria-controls="quick-todo-details-pane" title="Opzioni avanzate">
            ${icon('sliders', 14)}
            <span>Dettagli</span>
          </button>
          <button type="submit" class="btn btn-primary">
            ${icon('plus', 14)}
            <span>Aggiungi</span>
          </button>
        </div>

        <div id="quick-todo-details-pane" class="quick-todo-expandable" hidden>
          <div>
            <label class="form-label" for="quick-todo-due">Scadenza</label>
            <input type="datetime-local" id="quick-todo-due" class="form-input mono" />
          </div>
          <div>
            <label class="form-label" for="quick-todo-priority">Priorità</label>
            <select id="quick-todo-priority" class="form-select">
              <option value="bassa">Bassa</option>
              <option value="media" selected>Media</option>
              <option value="alta">Alta</option>
              <option value="urgente">Urgente</option>
            </select>
          </div>
          <div>
            <label class="form-label" for="quick-todo-compensation">Compenso autonomo (€)</label>
            <input type="number" id="quick-todo-compensation" class="form-input mono" placeholder="0.00" step="0.01" />
          </div>
          <div class="grid-span-full">
            <label class="form-label" for="quick-todo-notes">Note</label>
            <textarea id="quick-todo-notes" class="form-textarea" rows="2" placeholder="Note operative aggiuntive..."></textarea>
          </div>
        </div>
      </form>
    </div>

    <!-- Sintesi Giornaliera KPI -->
    <div class="kpi-grid">
      <div class="kpi-card">
        <div class="kpi-label">${icon('todos', 13)} <span>Da fare aperte</span></div>
        <div class="kpi-value">${openTodos.length}</div>
        <div class="kpi-sub">${urgentTodos.length > 0 ? `${urgentTodos.length} ad alta priorità` : 'Priorità sotto controllo'}</div>
      </div>
      <div class="kpi-card ${overdueTodos.length > 0 ? 'kpi-card-negative' : ''}">
        <div class="kpi-label">${icon('clock', 13)} <span>Scadute</span></div>
        <div class="kpi-value ${overdueTodos.length > 0 ? 'negative' : ''}">${overdueTodos.length}</div>
        <div class="kpi-sub">${overdueTodos.length > 0 ? 'Richiedono attenzione immediata' : 'Nessuna scadenza superata'}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">${icon('calendar', 13)} <span>Eventi in arrivo</span></div>
        <div class="kpi-value accent">${allUpcomingAppointments.length}</div>
        <div class="kpi-sub">${upcomingAppointments[0] ? formatDateTime(upcomingAppointments[0].start_time) : 'Agenda libera'}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">${icon('quotes', 13)} <span>Lavori attivi</span></div>
        <div class="kpi-value">${allOpenJobs.length}</div>
        <div class="kpi-sub">Preventivi inviati o in lavorazione</div>
      </div>
    </div>

    <!-- Griglia Operativa Principale -->
    <div class="grid-2 mb-4">
      <!-- Colonna To-do Operativi -->
      <div class="card card-mb-0">
        <div class="card-header">
          <div class="card-title">
            ${icon('todos', 16)}
            <span>Da fare</span>
            <span class="badge badge-gray mono">${openTodos.length}</span>
          </div>
          <div class="cluster-sm">
            ${overdueTodos.length > 0 ? `<span class="badge badge-red mono">${overdueTodos.length} Scaduti</span>` : ''}
            ${urgentTodos.length > 0 ? `<span class="badge badge-yellow mono">${urgentTodos.length} Urgenti</span>` : ''}
          </div>
        </div>

        ${openTodos.length === 0 ? `
          <div class="empty-state">
            Nessun to-do aperto. Tutto in ordine.
          </div>
        ` : `
          <div class="stack-sm">
            ${openTodos.slice(0, 8).map(t => {
              const client = t.client_id ? store.getById('clients', t.client_id) : null;
              const clientLabel = client ? (client.company_name || `${client.first_name || ''} ${client.last_name || ''}`.trim()) : '';
              const isOverdue = t.due_date && t.due_date < nowIso;
              return `
                <div class="list-row">
                  <div class="cluster-md min-w-0 flex-1">
                    <input type="checkbox" data-todo-id="${esc(t.id)}" class="dashboard-complete-todo" aria-label="Completa ${esc(t.title)}" />
                    <div class="min-w-0 flex-1">
                      <div class="font-semibold text-base truncate text-primary">${esc(t.title)}</div>
                      <div class="cluster-md text-xs text-tertiary mt-1">
                        ${clientLabel ? `<span>${esc(clientLabel)}</span>` : ''}
                        ${t.due_date ? `<span class="mono ${isOverdue ? 'text-danger font-semibold' : ''}">${formatDateTime(t.due_date)}</span>` : ''}
                        ${t.compensation_amount > 0 ? `<span class="mono text-success font-semibold">${formatCurrency(t.compensation_amount)}</span>` : ''}
                      </div>
                    </div>
                  </div>
                  <div class="row-actions">
                    <span class="badge ${t.priority === 'urgente' ? 'badge-red' : t.priority === 'alta' ? 'badge-yellow' : 'badge-gray'}">
                      ${esc(t.priority)}
                    </span>
                    <button type="button" class="btn btn-sm btn-secondary btn-icon dashboard-edit-todo" data-todo-id="${esc(t.id)}" title="Modifica attività" aria-label="Modifica attività">
                      ${icon('edit', 13)}
                    </button>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        `}
      </div>

      <!-- Colonna Appuntamenti e Scadenze Imminenti -->
      <div class="card card-mb-0">
        <div class="card-header">
          <div class="card-title">
            ${icon('calendar', 16)}
            <span>Prossimi appuntamenti</span>
          </div>
          <button type="button" class="btn btn-sm btn-secondary" id="go-to-calendar-btn">Vedi Agenda</button>
        </div>

        ${upcomingAppointments.length === 0 ? `
          <div class="empty-state">
            Nessun appuntamento o rilascio imminente.
          </div>
        ` : `
          <div class="stack-sm">
            ${upcomingAppointments.map(a => {
              const client = a.client_id ? store.getById('clients', a.client_id) : null;
              const clientLabel = client ? (client.company_name || `${client.first_name || ''} ${client.last_name || ''}`.trim()) : '';
              return `
                <div class="dashboard-appt-row surface-box-interactive" data-id="${esc(a.id)}" title="Clicca per modificare">
                  <div class="row-between-start">
                    <div class="font-semibold text-base text-primary">${esc(a.title)}</div>
                    <span class="badge ${a.is_shooting || a.activity_type === 'deploy' ? 'badge-blue' : 'badge-gray'}">
                      ${esc(a.activity_type === 'deploy' ? 'Deploy' : (a.is_shooting ? (a.shooting_type || 'Shooting') : 'Incontro'))}
                    </span>
                  </div>
                  <div class="cluster-md text-xs text-tertiary mt-1">
                    <span class="mono">${formatDateTime(a.start_time)}</span>
                    ${a.location ? `<span>${esc(a.location)}</span>` : ''}
                    ${clientLabel ? `<span class="font-medium text-primary">${esc(clientLabel)}</span>` : ''}
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        `}
      </div>
    </div>

    <!-- Lavori Aperti Collegati ai Clienti -->
    <div class="card card-mb-0">
      <div class="card-header">
        <div class="card-title">
          ${icon('quotes', 16)}
          <span>Lavori in corso</span>
          <span class="badge badge-gray mono">${openJobs.length}</span>
        </div>
        <button type="button" class="btn btn-sm btn-secondary" id="go-to-quotes-btn">Vedi Preventivi</button>
      </div>

      ${openJobs.length === 0 ? `
        <div class="empty-state empty-state-compact">
          Nessun lavoro attualmente in lavorazione.
        </div>
      ` : `
        <div class="grid-3">
          ${openJobs.map(q => {
            const client = q.client_id ? store.getById('clients', q.client_id) : null;
            const clientLabel = client ? (client.company_name || `${client.first_name || ''} ${client.last_name || ''}`.trim()) : 'Cliente manuale';
            return `
              <div class="dashboard-job-card surface-box-interactive stack-xs" data-id="${esc(q.id)}" title="Apri gestione pagamenti e stato lavori">
                <div class="row-between">
                  <span class="mono text-xs font-semibold text-accent">#${esc(q.quote_number)}</span>
                  <span class="badge badge-blue">${esc(q.work_status || 'In corso')}</span>
                </div>
                <div class="font-semibold text-base text-primary">${esc(q.title)}</div>
                <div class="text-sm text-secondary">${esc(clientLabel)}</div>
                ${q.expected_delivery ? `
                  <div class="text-xs text-tertiary mt-1">
                    Consegna prevista: <strong class="mono text-secondary">${formatDate(q.expected_delivery)}</strong>
                  </div>
                ` : ''}
              </div>
            `;
          }).join('')}
        </div>
      `}
    </div>
  `;

  // Toggle dettagli quick-add
  const toggleDetailsBtn = container.querySelector('#quick-todo-toggle-details');
  const detailsPane = container.querySelector('#quick-todo-details-pane');
  if (toggleDetailsBtn && detailsPane) {
    toggleDetailsBtn.addEventListener('click', () => {
      detailsPane.hidden = !detailsPane.hidden;
      toggleDetailsBtn.setAttribute('aria-expanded', String(!detailsPane.hidden));
    });
  }

  // Modulo rapido submit
  const quickForm = container.querySelector('#quick-todo-form');
  if (quickForm) {
    quickForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const titleInput = container.querySelector('#quick-todo-title');
      const clientSelect = container.querySelector('#quick-todo-client');
      const dueInput = container.querySelector('#quick-todo-due');
      const prioritySelect = container.querySelector('#quick-todo-priority');
      const compInput = container.querySelector('#quick-todo-compensation');
      const notesInput = container.querySelector('#quick-todo-notes');

      const title = titleInput.value.trim();
      if (!title) return;

      const compVal = parseFloat(compInput.value) || 0;

      store.create('todos', {
        title,
        client_id: clientSelect.value || null,
        due_date: dueInput.value || null,
        priority: prioritySelect.value || 'media',
        compensation_mode: compVal > 0 ? 'autonomous' : 'none',
        compensation_amount: compVal,
        notes: notesInput.value.trim(),
        is_completed: false,
        source: 'manual',
      });

      titleInput.value = '';
      compInput.value = '';
      notesInput.value = '';
      if (detailsPane) detailsPane.hidden = true;

      renderDashboard(container, router);
    });
  }

  // Checkbox completamento rapido to-do
  container.querySelectorAll('.dashboard-complete-todo').forEach(cb => {
    cb.addEventListener('change', (e) => {
      const todoId = e.target.getAttribute('data-todo-id');
      store.update('todos', todoId, {
        is_completed: true,
        completed_at: new Date().toISOString(),
      });
      renderDashboard(container, router);
    });
  });

  // Modifica rapida dei to-do, appuntamenti e lavori senza cambiare vista
  container.querySelectorAll('.dashboard-edit-todo').forEach(btn => {
    btn.addEventListener('click', () => {
      const todo = store.getById('todos', btn.getAttribute('data-todo-id'));
      if (todo) openTodoModal(todo, container, router);
    });
  });
  container.querySelectorAll('.dashboard-appt-row').forEach(row => {
    row.addEventListener('click', () => {
      const appt = store.getById('appointments', row.getAttribute('data-id'));
      if (appt) openAppointmentModal(appt, container, router);
    });
  });
  container.querySelectorAll('.dashboard-job-card').forEach(card => {
    card.addEventListener('click', () => {
      openQuoteManagerModal(card.getAttribute('data-id'), container, router, () => renderDashboard(container, router));
    });
  });

  // Navigazione pulsanti
  container.querySelector('#go-to-calendar-btn')?.addEventListener('click', () => router.navigate('calendar'));
  container.querySelector('#go-to-quotes-btn')?.addEventListener('click', () => router.navigate('quotes'));
}
