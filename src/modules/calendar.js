// src/modules/calendar.js
// Calendario Mensile & Agenda Cronologica stile macOS Calendar, Rilasci e Stato Google Calendar

import { store } from '../services/store.js';
import { formatDateTime, formatCurrency } from '../utils/formatters.js';
import { openTodoModal } from './todos.js';
import { icon } from '../utils/icons.js';

let currentCalendarMonth = new Date().getMonth();
let currentCalendarYear = new Date().getFullYear();
let currentViewMode = window.innerWidth < 768 ? 'agenda' : 'month'; // 'month' | 'agenda'

const esc = (v) => String(v ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');

const localDateIso = (y, mZeroBased, d) =>
  `${y}-${String(mZeroBased + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

export function renderCalendar(container, router) {
  const appointments = store.getAll('appointments');
  const todos = store.getAll('todos').filter(t => t.due_date && !t.is_completed);
  const clients = store.getAll('clients');
  const settings = store.getSettings();

  const monthNames = [
    'Gennaio', 'Febbraio', 'Marzo', 'Aprile', 'Maggio', 'Giugno',
    'Luglio', 'Agosto', 'Settembre', 'Ottobre', 'Novembre', 'Dicembre',
  ];

  const gcalConnected = settings.google_calendar_connected;
  const gcalStatusBadge = gcalConnected
    ? `<span class="badge badge-green">Google Calendar collegato</span>`
    : `<button type="button" class="badge badge-gray row-click" id="open-settings-gcal" title="Configura nelle Impostazioni">Google Calendar da collegare</button>`;

  container.innerHTML = `
    <div class="card filter-bar-card">
      <div class="row-between">
        <div class="cluster-sm">
          <button type="button" id="cal-prev-month-btn" class="btn btn-sm btn-secondary btn-icon" aria-label="Mese precedente">‹</button>
          <div class="cal-month-heading">
            ${monthNames[currentCalendarMonth]} <span class="mono">${currentCalendarYear}</span>
          </div>
          <button type="button" id="cal-next-month-btn" class="btn btn-sm btn-secondary btn-icon" aria-label="Mese successivo">›</button>
          <button type="button" id="cal-today-btn" class="btn btn-sm btn-secondary">Oggi</button>
        </div>

        <div class="cluster-md">
          <div class="segmented-tabs" role="tablist" aria-label="Modalità vista calendario">
            <button type="button" id="cal-toggle-month" class="segmented-tab-btn ${currentViewMode === 'month' ? 'active' : ''}">Mese</button>
            <button type="button" id="cal-toggle-agenda" class="segmented-tab-btn ${currentViewMode === 'agenda' ? 'active' : ''}">Agenda</button>
          </div>
          ${gcalStatusBadge}
          <button type="button" id="cal-new-appointment-btn" class="btn btn-primary">
            ${icon('plus', 14)}
            <span>Nuovo Evento</span>
          </button>
        </div>
      </div>
    </div>

    <div id="calendar-view-container">
      ${currentViewMode === 'month'
        ? renderMonthGrid(currentCalendarYear, currentCalendarMonth, appointments, todos)
        : renderAgendaList(appointments, clients)}
    </div>

    <div id="calendar-modal-container"></div>
  `;

  container.querySelector('#cal-prev-month-btn')?.addEventListener('click', () => {
    currentCalendarMonth--;
    if (currentCalendarMonth < 0) {
      currentCalendarMonth = 11;
      currentCalendarYear--;
    }
    renderCalendar(container, router);
  });

  container.querySelector('#cal-next-month-btn')?.addEventListener('click', () => {
    currentCalendarMonth++;
    if (currentCalendarMonth > 11) {
      currentCalendarMonth = 0;
      currentCalendarYear++;
    }
    renderCalendar(container, router);
  });

  container.querySelector('#cal-today-btn')?.addEventListener('click', () => {
    const now = new Date();
    currentCalendarMonth = now.getMonth();
    currentCalendarYear = now.getFullYear();
    renderCalendar(container, router);
  });

  container.querySelector('#cal-toggle-month')?.addEventListener('click', () => {
    currentViewMode = 'month';
    renderCalendar(container, router);
  });

  container.querySelector('#cal-toggle-agenda')?.addEventListener('click', () => {
    currentViewMode = 'agenda';
    renderCalendar(container, router);
  });

  container.querySelector('#cal-new-appointment-btn')?.addEventListener('click', () => {
    openAppointmentModal(null, container, router);
  });

  container.querySelector('#open-settings-gcal')?.addEventListener('click', () => {
    router.navigate('settings');
  });

  container.querySelectorAll('.cal-todo-pill').forEach(pill => {
    pill.addEventListener('click', (e) => {
      e.stopPropagation();
      const todo = store.getById('todos', pill.getAttribute('data-id'));
      if (todo) openTodoModal(todo, container, router);
    });
  });

  container.querySelectorAll('.cal-agenda-trash-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (confirm('Spostare questo evento nel cestino?')) {
        store.moveToTrash('appointments', btn.getAttribute('data-id'));
        renderCalendar(container, router);
      }
    });
  });

  container.querySelectorAll('.cal-event-pill').forEach(pill => {
    pill.addEventListener('click', (e) => {
      if (e.target.closest('.cal-agenda-trash-btn')) return;
      e.stopPropagation();
      const id = pill.getAttribute('data-id');
      const appt = store.getById('appointments', id);
      if (appt) openAppointmentModal(appt, container, router);
    });
  });
}

function renderMonthGrid(year, month, appointments, todos) {
  const firstDayIndex = new Date(year, month, 1).getDay();
  const startingDay = (firstDayIndex === 0) ? 6 : firstDayIndex - 1;
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const daysHeader = ['Lun', 'Mar', 'Mer', 'Gio', 'Ven', 'Sab', 'Dom'];

  let cellsHtml = '';

  for (let i = 0; i < startingDay; i++) {
    cellsHtml += `<div class="cal-cell is-outside" aria-hidden="true"></div>`;
  }

  const now = new Date();
  const todayStr = localDateIso(now.getFullYear(), now.getMonth(), now.getDate());

  for (let day = 1; day <= daysInMonth; day++) {
    const dateIso = localDateIso(year, month, day);
    const isToday = dateIso === todayStr;

    const dayAppts = appointments.filter(a => (a.start_time || '').startsWith(dateIso));
    const dayTodos = todos.filter(t => (t.due_date || '').startsWith(dateIso));

    cellsHtml += `
      <div class="cal-cell ${isToday ? 'is-today' : ''}">
        <div class="row-between">
          ${isToday ? '<span class="badge badge-blue badge-sm">Oggi</span>' : '<span></span>'}
          <span class="cal-day-num mono">${day}</span>
        </div>

        <div class="cal-cell-events">
          ${dayAppts.map(a => {
            let pillClass = 'cal-pill-general';
            if (a.activity_type === 'deploy' || a.is_shooting) pillClass = 'cal-pill-deploy';
            else if (a.activity_type === 'demo') pillClass = 'cal-pill-demo';
            else if (a.activity_type === 'call') pillClass = 'cal-pill-call';
            else if (a.activity_type === 'server_deadline') pillClass = 'cal-pill-deadline';

            return `
              <div
                class="cal-pill ${pillClass} cal-event-pill"
                data-id="${esc(a.id)}"
                title="${esc(a.title)}"
              >
                ${esc(a.title)}
              </div>
            `;
          }).join('')}

          ${dayTodos.map(t => `
            <div class="cal-pill cal-pill-todo ${t.is_completed ? 'is-done' : ''} cal-todo-pill" data-id="${esc(t.id)}" title="${esc(t.title)} — clicca per modificare">
              ✓ ${esc(t.title)}
            </div>
          `).join('')}
        </div>
      </div>
    `;
  }

  const trailing = (7 - ((startingDay + daysInMonth) % 7)) % 7;
  for (let i = 0; i < trailing; i++) {
    cellsHtml += `<div class="cal-cell is-outside" aria-hidden="true"></div>`;
  }

  return `
    <div class="card card-compact">
      <div class="cal-weekdays">
        ${daysHeader.map(d => `<div>${d}</div>`).join('')}
      </div>
      <div class="cal-grid">
        ${cellsHtml}
      </div>
    </div>
  `;
}

function renderAgendaList(appointments, clients) {
  const sortedAppts = [...appointments].sort((a, b) => new Date(a.start_time) - new Date(b.start_time));

  return `
    <div class="card">
      <div class="card-header">
        <div class="card-title">${icon('calendar', 16)} <span>Agenda Cronologica</span></div>
        <span class="badge badge-gray mono">${sortedAppts.length} eventi</span>
      </div>

      ${sortedAppts.length === 0 ? `
        <div class="empty-state">
          Nessun appuntamento in agenda.
        </div>
      ` : `
        <div class="stack-sm">
          ${sortedAppts.map(a => {
            const client = a.client_id ? clients.find(c => c.id === a.client_id) : null;
            const clientLabel = client ? (client.company_name || `${client.first_name || ''} ${client.last_name || ''}`.trim()) : '';
            let badgeText = 'Incontro';
            let badgeClass = 'badge-gray';

            if (a.activity_type === 'deploy') {
              badgeText = 'Deploy'; badgeClass = 'badge-blue';
            } else if (a.activity_type === 'demo') {
              badgeText = 'Sprint Demo'; badgeClass = 'badge-green';
            } else if (a.activity_type === 'call') {
              badgeText = 'Call Tecnica'; badgeClass = 'badge-yellow';
            } else if (a.activity_type === 'server_deadline') {
              badgeText = 'Scadenza Server/SSL'; badgeClass = 'badge-red';
            } else if (a.is_shooting) {
              badgeText = a.shooting_type || 'Shooting'; badgeClass = 'badge-blue';
            }

            return `
              <div class="list-row list-row-interactive cal-event-pill" data-id="${esc(a.id)}">
                <div class="min-w-0 flex-1">
                  <div class="cluster-sm">
                    <span class="font-semibold text-base text-primary">${esc(a.title)}</span>
                    <span class="badge ${badgeClass}">${esc(badgeText)}</span>
                  </div>

                  <div class="cluster-md text-xs text-tertiary mt-1">
                    <span class="mono">${formatDateTime(a.start_time)}</span>
                    ${a.location ? `<span>${esc(a.location)}</span>` : ''}
                    ${clientLabel ? `<span class="font-medium text-secondary">${esc(clientLabel)}</span>` : ''}
                    ${a.compensation_amount > 0 ? `<span class="mono text-success font-semibold">${formatCurrency(a.compensation_amount)}</span>` : ''}
                  </div>
                </div>

                <div class="row-actions">
                  <span class="text-xs text-accent font-semibold">Dettagli</span>
                  <button type="button" class="btn btn-sm btn-danger btn-icon cal-agenda-trash-btn" data-id="${esc(a.id)}" title="Sposta nel cestino" aria-label="Sposta nel cestino">${icon('trash', 13)}</button>
                </div>
              </div>
            `;
          }).join('')}
        </div>
      `}
    </div>
  `;
}

export function openAppointmentModal(appointment, parentContainer, router) {
  const modalContainer = parentContainer.querySelector('#calendar-modal-container') || document.body;
  const clients = store.getAll('clients');
  const isEdit = Boolean(appointment?.id);

  const now = new Date();
  const defaultStart = appointment?.start_time ? appointment.start_time.slice(0, 16) : now.toISOString().slice(0, 16);
  const defaultEnd = appointment?.end_time ? appointment.end_time.slice(0, 16) : new Date(now.getTime() + 3600000 * 2).toISOString().slice(0, 16);

  const modalHtml = `
    <div class="modal-overlay" id="appt-modal-overlay">
      <div class="modal-dialog">
        <div class="modal-header">
          <div class="modal-title">${isEdit ? 'Modifica Evento' : 'Nuovo Evento'}</div>
          <button type="button" class="btn btn-sm btn-secondary btn-icon" id="close-appt-modal-btn" aria-label="Chiudi">${icon('close', 14)}</button>
        </div>

        <form id="appt-modal-form">
          <div class="modal-body">
            <div class="form-group">
              <label class="form-label" for="a-title">Titolo Evento *</label>
              <input type="text" id="a-title" class="form-input" value="${esc(appointment?.title || '')}" required placeholder="es. Deploy v2.0 / Sprint Demo / Rinnovo Dominio" />
            </div>

            <div class="form-row">
              <div class="form-group flex-1">
                <label class="form-label" for="a-client">Cliente</label>
                <select id="a-client" class="form-select">
                  <option value="">Nessun cliente</option>
                  ${clients.map(c => `
                    <option value="${esc(c.id)}" ${appointment?.client_id === c.id ? 'selected' : ''}>
                      ${esc(c.company_name || `${c.first_name || ''} ${c.last_name || ''}`.trim())}
                    </option>
                  `).join('')}
                </select>
              </div>

              <div class="form-group flex-1">
                <label class="form-label" for="a-activity-type">Tipo Attività</label>
                <select id="a-activity-type" class="form-select">
                  <option value="deploy" ${appointment?.activity_type === 'deploy' ? 'selected' : ''}>Deploy / Rilascio</option>
                  <option value="demo" ${appointment?.activity_type === 'demo' ? 'selected' : ''}>Demo / Sprint Review</option>
                  <option value="call" ${appointment?.activity_type === 'call' ? 'selected' : ''}>Call Tecnica / Allineamento</option>
                  <option value="server_deadline" ${appointment?.activity_type === 'server_deadline' ? 'selected' : ''}>Scadenza Server / Dominio / SSL</option>
                  <option value="general" ${(!appointment?.activity_type || appointment?.activity_type === 'general') && !appointment?.is_shooting ? 'selected' : ''}>Incontro Generale</option>
                  <option value="shooting" ${appointment?.is_shooting || appointment?.activity_type === 'shooting' ? 'selected' : ''}>Shooting Fotografico</option>
                </select>
              </div>
            </div>

            <div class="form-row">
              <div class="form-group flex-1">
                <label class="form-label" for="a-start">Data e Ora Inizio *</label>
                <input type="datetime-local" id="a-start" class="form-input mono" value="${esc(defaultStart)}" required />
              </div>
              <div class="form-group flex-1">
                <label class="form-label" for="a-end">Data e Ora Fine</label>
                <input type="datetime-local" id="a-end" class="form-input mono" value="${esc(defaultEnd)}" />
              </div>
            </div>

            <div class="form-row">
              <div class="form-group flex-2">
                <label class="form-label" for="a-location">Luogo / Link Meeting</label>
                <input type="text" id="a-location" class="form-input" value="${esc(appointment?.location || '')}" placeholder="es. Google Meet, Zoom o Sede cliente" />
              </div>
              <div class="form-group flex-1">
                <label class="form-label" for="a-compensation">Compenso (€)</label>
                <input type="number" id="a-compensation" class="form-input mono" step="0.01" value="${appointment?.compensation_amount || ''}" placeholder="0.00" />
              </div>
            </div>

            <div class="form-group form-group-last">
              <label class="form-label" for="a-desc">Descrizione / Note operative</label>
              <textarea id="a-desc" class="form-textarea" rows="2" placeholder="Dettagli rilascio, checklist demo, link PR o credenziali...">${esc(appointment?.description || '')}</textarea>
            </div>
          </div>

          <div class="modal-footer modal-footer-split">
            <div>
              ${isEdit ? `<button type="button" class="btn btn-danger" id="delete-appt-btn">${icon('trash', 14)} <span>Elimina</span></button>` : ''}
            </div>
            <div class="cluster-sm">
              <button type="button" class="btn btn-secondary" id="cancel-appt-modal-btn">Annulla</button>
              <button type="submit" class="btn btn-primary">${isEdit ? 'Salva Modifiche' : 'Salva Evento'}</button>
            </div>
          </div>
        </form>
      </div>
    </div>
  `;

  const div = document.createElement('div');
  div.innerHTML = modalHtml;
  modalContainer.appendChild(div);

  const overlay = div.querySelector('#appt-modal-overlay');
  const form = div.querySelector('#appt-modal-form');

  const closeModal = () => div.remove();
  div.querySelector('#close-appt-modal-btn').addEventListener('click', closeModal);
  div.querySelector('#cancel-appt-modal-btn').addEventListener('click', closeModal);

  let mouseDownOnBackdrop = false;
  overlay.addEventListener('mousedown', (e) => {
    mouseDownOnBackdrop = (e.target === overlay);
  });
  overlay.addEventListener('mouseup', (e) => {
    if (mouseDownOnBackdrop && e.target === overlay) closeModal();
    mouseDownOnBackdrop = false;
  });

  div.querySelector('#delete-appt-btn')?.addEventListener('click', () => {
    if (confirm('Eliminare questo appuntamento?')) {
      store.moveToTrash('appointments', appointment.id);
      closeModal();
      if (router?.refresh) router.refresh();
      else renderCalendar(parentContainer, router);
    }
  });

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const title = div.querySelector('#a-title').value.trim();
    if (!title) return;

    const activityType = div.querySelector('#a-activity-type').value;

    const payload = {
      title,
      client_id: div.querySelector('#a-client').value || null,
      start_time: div.querySelector('#a-start').value,
      end_time: div.querySelector('#a-end').value || null,
      location: div.querySelector('#a-location').value.trim(),
      compensation_amount: parseFloat(div.querySelector('#a-compensation').value) || 0,
      description: div.querySelector('#a-desc').value.trim(),
      activity_type: activityType,
      is_shooting: activityType === 'shooting',
      shooting_type: activityType === 'shooting' ? 'Shooting' : '',
    };

    if (isEdit) {
      store.update('appointments', appointment.id, payload);
    } else {
      store.create('appointments', payload);
    }

    closeModal();
    if (router?.refresh) router.refresh();
    else renderCalendar(parentContainer, router);
  });
}
