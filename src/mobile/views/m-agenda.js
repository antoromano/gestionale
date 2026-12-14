// src/mobile/views/m-agenda.js
// Nuova Agenda stile Google Calendar + To-do unificati (BLOCCO P2B):
// - Motore temporale unificato (Giorno | Settimana | Mese)
// - Vista Giornaliera: fascia "Tutto il giorno" in 2 gruppi distinti (To-do / Spese & Abbonamenti)
//   con anti-overflow (max 3 righe + "Mostra altri (N)") + griglia oraria 00:00–23:59 (scroll auto 07:00)
//   con rettangoli proporzionali, fallback 60 min, collisioni orarie affiancate e tap su slot vuoto
// - Vista Settimanale: striscia 7 giorni ([data-no-tab-swipe]) con indicatori + elenco compatto
// - Vista Mensile: calendario mensile con pallini distinti + dettaglio giorno selezionato
// - Modalità To-do completa (Oggi / In arrivo / Fatti + selezione multipla) + ⚙ Impostazioni Agenda.

import { store } from '../../services/store.js';
import {
  isRecurringParent,
  getRecurrenceStart,
  getRecurrenceDates,
  parseIsoDate,
} from '../../services/finances.js';
import { showToast, showToastWithAction } from '../../utils/toast.js';
import { hapticLight, hapticSuccess, hapticWarning } from '../haptics.js';
import {
  getPeriodRange,
  renderTimeScopeBar,
  bindTimeScopeBar,
} from '../time-scope.js';
import {
  header,
  openSheet,
  mi,
  esc,
  todayIso,
  dayOf,
  timeOf,
  weekdayShort,
  relativeDay,
  longDate,
  eur,
  prioBadge,
  isOverdue,
  dueLabel,
  checkButton,
  clientName,
} from '../ui.js';
import {
  openAppointmentSheet,
  openTodoSheet,
  toggleTodo,
  openTransactionSheet,
} from '../forms.js';

const HOUR_HEIGHT = 56;
const ALLDAY_MAX_ROWS = 3;

const TYPE_TONE = {
  deploy: 'blue',
  shooting: 'blue',
  demo: 'green',
  call: 'amber',
  general: 'amber',
  server_deadline: 'red',
};

const TYPE_LABEL = {
  deploy: 'Rilascio',
  shooting: 'Shooting',
  demo: 'Demo',
  call: 'Chiamata',
  general: 'Incontro',
  server_deadline: 'Scadenza',
};

const state = {
  mode: 'calendar', // 'calendar' | 'todos'
  scope: 'day',     // 'day' | 'week' | 'month'
  anchorIso: null,
  expandedAllDayTodos: false,
  expandedAllDayFinance: false,
  didInitialScrollForKey: null,
  // Impostazioni pragmatiche Agenda (⚙)
  showFinance: true,
  showCompleted: true,
  defaultScrollHour: 7,
  // Stato modalità To-do
  todoFilter: 'today',
  todoQuery: '',
  selectMode: false,
  selectedIds: new Set(),
};

// ---------------------------------------------------------------------------
// Logica PURA: parsing orari & layout collisioni orarie (testabile unitariamente)
// ---------------------------------------------------------------------------

export function timeToMinutes(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.max(0, Math.min(1440, Math.round(value)));
  }
  const t = typeof value === 'string' && /^\d{2}:\d{2}/.test(value) ? value.slice(0, 5) : timeOf(value);
  if (!t) return null;
  const [h, m] = t.split(':').map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
  return Math.max(0, Math.min(1440, h * 60 + m));
}

/**
 * Posiziona eventi sovrapposti in colonne affiancate senza mai nasconderne uno sotto l'altro.
 * Se `endMin` / `end_time` manca o è <= `startMin`, applica durata fallback di `fallbackDurationMin` (default 60 min).
 * Restituisce un array di oggetti `{ ...ev, startMin, endMin, col, cols }`.
 */
export function layoutOverlappingEvents(events = [], { fallbackDurationMin = 60 } = {}) {
  const normalized = (events || [])
    .map((ev, idx) => {
      const startMin = ev.startMin !== undefined ? timeToMinutes(ev.startMin) : timeToMinutes(ev.start_time);
      if (startMin === null) return null;
      const rawEnd = ev.endMin !== undefined ? timeToMinutes(ev.endMin) : timeToMinutes(ev.end_time);
      const defaultDur = Number(ev.defaultDurationMin) || fallbackDurationMin;
      const endMin = rawEnd !== null && rawEnd > startMin
        ? Math.min(1440, rawEnd)
        : Math.min(1440, startMin + defaultDur);
      return { ...ev, _origIdx: idx, startMin, endMin };
    })
    .filter(Boolean)
    .sort((a, b) => a.startMin - b.startMin || (b.endMin - b.startMin) - (a.endMin - a.startMin) || a._origIdx - b._origIdx);

  if (!normalized.length) return [];

  // Raggruppa in cluster di eventi connessi per sovrapposizione
  const clusters = [];
  let currentCluster = [];
  let clusterEnd = -1;

  for (const ev of normalized) {
    if (!currentCluster.length || ev.startMin < clusterEnd) {
      currentCluster.push(ev);
      clusterEnd = Math.max(clusterEnd, ev.endMin);
    } else {
      clusters.push(currentCluster);
      currentCluster = [ev];
      clusterEnd = ev.endMin;
    }
  }
  if (currentCluster.length) clusters.push(currentCluster);

  const result = [];
  for (const cluster of clusters) {
    const colEnds = [];
    const placed = [];

    for (const ev of cluster) {
      let col = colEnds.findIndex(end => end <= ev.startMin);
      if (col === -1) {
        col = colEnds.length;
        colEnds.push(ev.endMin);
      } else {
        colEnds[col] = ev.endMin;
      }
      placed.push({ ev, col });
    }

    const totalCols = Math.max(1, colEnds.length);
    for (const { ev, col } of placed) {
      const { _origIdx, ...clean } = ev;
      result.push({ ...clean, col, cols: totalCols });
    }
  }

  return result;
}

// ---------------------------------------------------------------------------
// Aggregazione dati per giorno (Appuntamenti, To-do, Movimenti & Abbonamenti)
// ---------------------------------------------------------------------------

function getFinanceItemsOnDay(iso) {
  const allTx = store.getAll('finance_transactions');
  const out = [];
  const materializedKeys = new Set();

  for (const tx of allTx) {
    const txDay = String(tx.date || '').slice(0, 10);
    if (tx.recurrence_parent_id) {
      materializedKeys.add(`${tx.recurrence_parent_id}|${txDay}`);
    }
    if (txDay === iso) {
      out.push({
        id: tx.id,
        tx,
        title: tx.description || tx.category || (tx.type === 'income' ? 'Entrata' : 'Spesa'),
        amount: Number(tx.amount) || 0,
        type: tx.type === 'income' ? 'income' : 'expense',
        isSubscription: Boolean(tx.is_recurring || tx.recurrence_parent_id),
      });
      if (isRecurringParent(tx)) {
        materializedKeys.add(`${tx.id}|${txDay}`);
      }
    }
  }

  // Abbonamenti / ricorrenze in scadenza quel giorno non ancora materializzati
  for (const parent of allTx) {
    if (!isRecurringParent(parent) || parent.is_suspended) continue;
    if (materializedKeys.has(`${parent.id}|${iso}`)) continue;
    const dates = getRecurrenceDates(
      {
        start: getRecurrenceStart(parent),
        frequency: parent.recurrence_frequency,
        end: parent.recurrence_end_date,
      },
      iso,
      iso,
    );
    if (dates.length) {
      out.push({
        id: parent.id,
        tx: parent,
        title: parent.description || parent.category || 'Abbonamento',
        amount: Number(parent.amount) || 0,
        type: parent.type === 'income' ? 'income' : 'expense',
        isSubscription: true,
        isForecast: true,
      });
    }
  }

  return out;
}

function getDayBundle(iso) {
  const appointments = store.getAll('appointments')
    .filter(a => a.start_time && dayOf(a.start_time) === iso)
    .sort((a, b) => (timeOf(a.start_time) || '00:00').localeCompare(timeOf(b.start_time) || '00:00'));

  const allDayTodos = [];
  const timedTodos = [];
  for (const t of store.getAll('todos')) {
    if (!t.due_date || dayOf(t.due_date) !== iso) continue;
    if (!state.showCompleted && t.is_completed) continue;
    const tm = timeOf(t.due_date);
    if (tm && tm !== '00:00') timedTodos.push(t);
    else allDayTodos.push(t);
  }
  allDayTodos.sort((a, b) => Number(Boolean(a.is_completed)) - Number(Boolean(b.is_completed)));
  timedTodos.sort((a, b) => (timeOf(a.due_date) || '00:00').localeCompare(timeOf(b.due_date) || '00:00'));

  const finances = state.showFinance ? getFinanceItemsOnDay(iso) : [];

  return { appointments, allDayTodos, timedTodos, finances };
}

function minutesLabel(min) {
  const h = Math.floor(min / 60);
  const m = min % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

// ---------------------------------------------------------------------------
// ⚙ Impostazioni Agenda (foglio pragmatico)
// ---------------------------------------------------------------------------

function openAgendaSettingsSheet(onChange) {
  openSheet({
    title: 'Impostazioni Agenda',
    body: `
      <label class="m-switch-row m-field" for="ag-set-fin">
        <span>
          <span class="m-switch-title">Spese & abbonamenti in scadenza</span>
          <span class="m-hint">Mostra movimenti e ricorrenze nella fascia "Tutto il giorno" e nei pallini del calendario.</span>
        </span>
        <input type="checkbox" class="m-ios-switch" id="ag-set-fin" ${state.showFinance ? 'checked' : ''} />
      </label>

      <label class="m-switch-row m-field" for="ag-set-done">
        <span>
          <span class="m-switch-title">Mostra to-do completati</span>
          <span class="m-hint">Mantieni visibili i to-do già spuntati nella vista Calendario.</span>
        </span>
        <input type="checkbox" class="m-ios-switch" id="ag-set-done" ${state.showCompleted ? 'checked' : ''} />
      </label>

      <div class="m-field">
        <span class="m-label">Ora di apertura griglia giornaliera</span>
        <div class="m-choice-row" id="ag-set-hour">
          ${[6, 7, 8, 9].map(h => `
            <button type="button" class="m-pill" data-ag-hour="${h}" aria-pressed="${state.defaultScrollHour === h ? 'true' : 'false'}">0${h}:00</button>`).join('')}
        </div>
      </div>`,
    footer: '<button type="button" class="m-btn m-btn-primary" id="ag-set-save">Applica</button>',
    onMount(el, close) {
      let pickedHour = state.defaultScrollHour;
      el.querySelectorAll('[data-ag-hour]').forEach(btn => {
        btn.addEventListener('click', () => {
          pickedHour = Number(btn.dataset.agHour);
          hapticLight();
          el.querySelectorAll('[data-ag-hour]').forEach(x => x.setAttribute('aria-pressed', x === btn ? 'true' : 'false'));
        });
      });

      el.querySelector('#ag-set-save').addEventListener('click', () => {
        state.showFinance = Boolean(el.querySelector('#ag-set-fin').checked);
        state.showCompleted = Boolean(el.querySelector('#ag-set-done').checked);
        state.defaultScrollHour = pickedHour;
        state.didInitialScrollForKey = null;
        hapticSuccess();
        close();
        onChange?.();
      });
    },
  });
}

// ---------------------------------------------------------------------------
// Rendering Vista Giornaliera (Tutto il giorno + Griglia Google Calendar 00–24)
// ---------------------------------------------------------------------------

function renderAllDaySection(bundle) {
  const { allDayTodos, finances } = bundle;
  if (!allDayTodos.length && !finances.length) return '';

  const shownTodos = state.expandedAllDayTodos ? allDayTodos : allDayTodos.slice(0, ALLDAY_MAX_ROWS);
  const hiddenTodos = Math.max(0, allDayTodos.length - shownTodos.length);

  const shownFin = state.expandedAllDayFinance ? finances : finances.slice(0, ALLDAY_MAX_ROWS);
  const hiddenFin = Math.max(0, finances.length - shownFin.length);

  return `
    <section class="m-allday-card" aria-label="Tutto il giorno">
      <div class="m-allday-header">Tutto il giorno</div>

      ${allDayTodos.length ? `
        <div class="m-allday-group is-todo">
          <div class="m-allday-group-label">${mi('tasks', 14)} To-do (${allDayTodos.length})</div>
          <div class="m-allday-rows">
            ${shownTodos.map(t => `
              <div class="m-allday-row">
                ${checkButton(t.is_completed, `data-ag-toggle="${esc(t.id)}" aria-label="Segna completato: ${esc(t.title)}"`)}
                <button type="button" class="m-allday-main" data-ag-todo="${esc(t.id)}">
                  <span class="m-allday-title ${t.is_completed ? 'm-done' : ''}">${esc(t.title)}</span>
                </button>
                ${prioBadge(t.priority)}
              </div>`).join('')}
          </div>
          ${allDayTodos.length > ALLDAY_MAX_ROWS ? `
            <button type="button" class="m-allday-more" id="ag-more-todos">
              ${state.expandedAllDayTodos ? 'Mostra meno' : `Mostra altri (${hiddenTodos})`}
            </button>` : ''}
        </div>` : ''}

      ${finances.length ? `
        <div class="m-allday-group is-finance">
          <div class="m-allday-group-label">${mi('wallet', 14)} Spese, entrate & abbonamenti (${finances.length})</div>
          <div class="m-allday-rows">
            ${shownFin.map(f => {
              const isInc = f.type === 'income';
              return `
                <button type="button" class="m-allday-row m-allday-fin-row" data-ag-tx="${esc(f.id)}">
                  <span class="m-allday-eur-badge ${isInc ? 'is-in' : 'is-out'}">€</span>
                  <span class="m-allday-main">
                    <span class="m-allday-title">${esc(f.title)}</span>
                    ${f.isSubscription ? '<span class="m-allday-sub">Abbonamento</span>' : ''}
                  </span>
                  <span class="m-amount ${isInc ? 'm-in' : ''}">${isInc ? '+' : '−'}${eur(f.amount, { decimals: 2 })}</span>
                </button>`;
            }).join('')}
          </div>
          ${finances.length > ALLDAY_MAX_ROWS ? `
            <button type="button" class="m-allday-more" id="ag-more-fin">
              ${state.expandedAllDayFinance ? 'Mostra meno' : `Mostra altri (${hiddenFin})`}
            </button>` : ''}
        </div>` : ''}
    </section>`;
}

function renderDayGrid(iso, bundle) {
  const today = todayIso();
  const rawItems = [
    ...bundle.appointments.map(a => ({
      kind: 'appt',
      id: a.id,
      item: a,
      start_time: a.start_time,
      end_time: a.end_time,
      defaultDurationMin: 60,
    })),
    ...bundle.timedTodos.map(t => ({
      kind: 'todo',
      id: t.id,
      item: t,
      start_time: t.due_date,
      end_time: null,
      defaultDurationMin: 30,
    })),
  ];

  const laidOut = layoutOverlappingEvents(rawItems, { fallbackDurationMin: 60 });

  const now = new Date();
  const nowMinutes = now.getHours() * 60 + now.getMinutes();
  const nowTop = (nowMinutes / 60) * HOUR_HEIGHT;

  return `
    ${renderAllDaySection(bundle)}

    <section class="m-gcal-wrap" aria-label="Griglia oraria giornata">
      <div class="m-gcal-scroll" id="ag-gcal-scroll">
        <div class="m-gcal-canvas" style="height:${24 * HOUR_HEIGHT}px;">
          ${Array.from({ length: 24 }, (_, hour) => {
            const hh = String(hour).padStart(2, '0');
            return `
              <button type="button" class="m-gcal-hour" style="top:${hour * HOUR_HEIGHT}px;height:${HOUR_HEIGHT}px;" data-slot-hour="${hh}" aria-label="Nuovo evento alle ${hh}:00">
                <span class="m-gcal-hour-label">${hh}:00</span>
                <span class="m-gcal-hour-line" aria-hidden="true"></span>
              </button>`;
          }).join('')}

          ${iso === today ? `<div class="m-gcal-now" style="top:${nowTop.toFixed(1)}px;" aria-hidden="true"><span></span></div>` : ''}

          <div class="m-gcal-events">
            ${laidOut.map(ev => {
              const topPx = (ev.startMin / 60) * HOUR_HEIGHT;
              const heightPx = Math.max(30, ((ev.endMin - ev.startMin) / 60) * HOUR_HEIGHT - 2);
              const widthPct = 100 / ev.cols;
              const leftPct = ev.col * widthPct;
              const style = `top:${topPx.toFixed(1)}px;height:${heightPx.toFixed(1)}px;left:calc(${leftPct.toFixed(3)}% + 2px);width:calc(${widthPct.toFixed(3)}% - 4px);`;

              if (ev.kind === 'todo') {
                const t = ev.item;
                return `
                  <button type="button" class="m-gcal-item is-todo ${t.is_completed ? 'is-done' : ''}" style="${style}" data-ag-todo="${esc(t.id)}">
                    <span class="m-gcal-item-title">${t.is_completed ? '✓ ' : '○ '}${esc(t.title)}</span>
                    <span class="m-gcal-item-meta">${esc(minutesLabel(ev.startMin))} · To-do</span>
                  </button>`;
              }

              const a = ev.item;
              const type = a.is_shooting ? 'shooting' : (a.activity_type || 'general');
              const tone = TYPE_TONE[type] || 'blue';
              const client = a.client_id ? store.getById('clients', a.client_id) : null;
              return `
                <button type="button" class="m-gcal-item is-appt tone-${tone}" style="${style}" data-ag-appt="${esc(a.id)}">
                  <span class="m-gcal-item-title">${esc(a.title)}</span>
                  <span class="m-gcal-item-meta">${esc([`${minutesLabel(ev.startMin)}–${minutesLabel(ev.endMin)}`, a.location || clientName(client) || TYPE_LABEL[type]].filter(Boolean).join(' · '))}</span>
                </button>`;
            }).join('')}
          </div>
        </div>
      </div>
    </section>`;
}

// ---------------------------------------------------------------------------
// Rendering Vista Settimanale & Vista Mensile
// ---------------------------------------------------------------------------

function renderDaySummaryRows(iso, bundle) {
  const rows = [];

  for (const a of bundle.appointments) {
    const type = a.is_shooting ? 'shooting' : (a.activity_type || 'general');
    const client = a.client_id ? store.getById('clients', a.client_id) : null;
    const span = [timeOf(a.start_time), timeOf(a.end_time)].filter(Boolean).join('–');
    rows.push(`
      <button type="button" class="m-row" data-ag-appt="${esc(a.id)}">
        <span class="m-icon-badge ${TYPE_TONE[type] === 'red' ? 'red' : TYPE_TONE[type] === 'amber' ? 'amber' : TYPE_TONE[type] === 'green' ? 'green' : ''}">${mi('calendar', 18)}</span>
        <span class="m-row-main">
          <span class="m-row-title">${esc(a.title)}</span>
          <span class="m-row-sub">${esc([span || 'Tutto il giorno', a.location, clientName(client)].filter(Boolean).join(' · '))}</span>
        </span>
        <span class="m-row-end">${mi('chevron', 17)}</span>
      </button>`);
  }

  for (const t of [...bundle.timedTodos, ...bundle.allDayTodos]) {
    const tm = timeOf(t.due_date);
    rows.push(`
      <div class="m-row">
        ${checkButton(t.is_completed, `data-ag-toggle="${esc(t.id)}" aria-label="Completa ${esc(t.title)}"`)}
        <button type="button" class="m-row-main-btn" data-ag-todo="${esc(t.id)}">
          <span class="m-row-title ${t.is_completed ? 'm-done' : ''}">${esc(t.title)}</span>
          <span class="m-row-sub">${esc(tm && tm !== '00:00' ? `${tm} · To-do` : 'To-do')}</span>
        </button>
        <span class="m-row-end">${prioBadge(t.priority)}</span>
      </div>`);
  }

  for (const f of bundle.finances) {
    const isInc = f.type === 'income';
    rows.push(`
      <button type="button" class="m-row" data-ag-tx="${esc(f.id)}">
        <span class="m-allday-eur-badge ${isInc ? 'is-in' : 'is-out'}">€</span>
        <span class="m-row-main">
          <span class="m-row-title">${esc(f.title)}</span>
          <span class="m-row-sub">${esc(f.isSubscription ? 'Abbonamento in scadenza' : (isInc ? 'Entrata' : 'Spesa'))}</span>
        </span>
        <span class="m-row-end"><span class="m-amount ${isInc ? 'm-in' : ''}">${isInc ? '+' : '−'}${eur(f.amount, { decimals: 2 })}</span></span>
      </button>`);
  }

  return rows.length
    ? `<div class="m-list">${rows.join('')}</div>`
    : '<div class="m-card m-empty">Nessun impegno per questa giornata.</div>';
}

function renderWeekView(range) {
  const today = todayIso();
  const bundles = range.days.map(d => ({ iso: d, bundle: getDayBundle(d) }));

  return `
    <div class="m-days" data-no-tab-swipe role="group" aria-label="Giorni della settimana">
      ${bundles.map(({ iso, bundle }) => {
        const hasAppt = bundle.appointments.length > 0;
        const hasTodo = (bundle.allDayTodos.length + bundle.timedTodos.length) > 0;
        const hasFin = bundle.finances.length > 0;
        return `
          <button type="button" class="m-day ${iso === today ? 'm-today' : ''}" data-pick-day="${iso}" aria-pressed="${iso === state.anchorIso}">
            <span class="m-day-name">${weekdayShort(iso)}</span>
            <span class="m-day-num">${Number(iso.slice(8))}</span>
            <span class="m-day-dots" aria-hidden="true">
              ${hasAppt ? '<span class="m-dot-sm is-blue"></span>' : ''}
              ${hasTodo ? '<span class="m-dot-sm is-amber"></span>' : ''}
              ${hasFin ? '<span class="m-dot-sm is-green"></span>' : ''}
            </span>
          </button>`;
      }).join('')}
    </div>

    <div class="m-week-list">
      ${bundles.map(({ iso, bundle }) => {
        const count = bundle.appointments.length + bundle.allDayTodos.length + bundle.timedTodos.length + bundle.finances.length;
        return `
          <section class="m-section">
            <div class="m-section-head">
              <h2>${esc(relativeDay(iso))}</h2>
              <button type="button" class="m-link" data-open-day="${iso}">Griglia ›</button>
            </div>
            ${count > 0 ? renderDaySummaryRows(iso, bundle) : '<div class="m-day-free">Giornata libera</div>'}
          </section>`;
      }).join('')}
    </div>`;
}

function renderMonthView(range) {
  const today = todayIso();
  const firstP = parseIsoDate(range.startIso);
  const firstWd = new Date(Date.UTC(firstP.y, firstP.m - 1, 1)).getUTCDay();
  const leadingBlanks = firstWd === 0 ? 6 : firstWd - 1; // Settimana da Lunedì
  const selectedBundle = getDayBundle(state.anchorIso);

  return `
    <div class="m-month-card">
      <div class="m-month-weekdays" aria-hidden="true">
        ${['Lun', 'Mar', 'Mer', 'Gio', 'Ven', 'Sab', 'Dom'].map(w => `<span>${w}</span>`).join('')}
      </div>
      <div class="m-month-grid">
        ${Array.from({ length: leadingBlanks }, () => '<span class="m-month-blank"></span>').join('')}
        ${range.days.map(iso => {
          const b = getDayBundle(iso);
          const hasAppt = b.appointments.length > 0;
          const hasTodo = (b.allDayTodos.length + b.timedTodos.length) > 0;
          const hasFin = b.finances.length > 0;
          const isSelected = iso === state.anchorIso;
          return `
            <button type="button" class="m-month-cell ${iso === today ? 'is-today' : ''} ${isSelected ? 'is-selected' : ''}" data-pick-day="${iso}" aria-pressed="${isSelected}">
              <span class="m-month-num">${Number(iso.slice(8))}</span>
              <span class="m-day-dots" aria-hidden="true">
                ${hasAppt ? '<span class="m-dot-sm is-blue"></span>' : ''}
                ${hasTodo ? '<span class="m-dot-sm is-amber"></span>' : ''}
                ${hasFin ? '<span class="m-dot-sm is-green"></span>' : ''}
              </span>
            </button>`;
        }).join('')}
      </div>
    </div>

    <section class="m-section">
      <div class="m-section-head">
        <h2>${esc(longDate(state.anchorIso).replace(/^./, c => c.toUpperCase()))}</h2>
        <button type="button" class="m-link" data-open-day="${state.anchorIso}">Apri giornata ›</button>
      </div>
      ${renderDaySummaryRows(state.anchorIso, selectedBundle)}
    </section>`;
}

// ---------------------------------------------------------------------------
// Modalità To-do completa dentro Agenda (Oggi / In arrivo / Fatti + bulk)
// ---------------------------------------------------------------------------

function todoGroups(today = todayIso()) {
  const all = store.getAll('todos');
  const open = all.filter(t => !t.is_completed);
  const byDue = (a, b) => String(a.due_date || '9999').localeCompare(String(b.due_date || '9999'));
  return {
    today: open.filter(t => t.due_date && dayOf(t.due_date) <= today).sort(byDue),
    upcoming: open.filter(t => !t.due_date || dayOf(t.due_date) > today).sort(byDue),
    done: all.filter(t => t.is_completed).sort((a, b) => String(b.completed_at || '').localeCompare(String(a.completed_at || ''))),
  };
}

function renderTodoModeBody() {
  const g = todoGroups();
  const q = state.todoQuery.trim().toLowerCase();
  let list = g[state.todoFilter] || [];
  if (q) {
    list = [...g.today, ...g.upcoming, ...g.done].filter(t => {
      const cName = clientName(t.client_id ? store.getById('clients', t.client_id) : null);
      return `${t.title} ${t.notes || ''} ${cName}`.toLowerCase().includes(q);
    });
  }

  return `
    ${state.selectMode ? `
      <div class="m-card m-card-compact" style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
        <span class="m-small"><strong>${state.selectedIds.size}</strong> selezionati</span>
        <div style="display:flex;gap:8px;">
          <button type="button" class="m-btn m-btn-sm m-btn-auto" id="ag-todo-bulk-done" ${state.selectedIds.size === 0 ? 'disabled' : ''}>Completa</button>
          <button type="button" class="m-btn m-btn-sm m-btn-danger m-btn-auto" id="ag-todo-bulk-del" ${state.selectedIds.size === 0 ? 'disabled' : ''}>Elimina (${state.selectedIds.size})</button>
        </div>
      </div>` : ''}

    <label class="m-search">
      ${mi('search', 18)}
      <input type="search" id="ag-todo-q" placeholder="Cerca nei to-do…" value="${esc(state.todoQuery)}" aria-label="Cerca to-do" />
    </label>

    <div class="m-seg" role="group" aria-label="Filtro to-do">
      ${[
        ['today', 'Oggi', g.today.length],
        ['upcoming', 'In arrivo', g.upcoming.length],
        ['done', 'Fatti', g.done.length],
      ].map(([k, l, cnt]) => `
        <button type="button" data-todo-filter="${k}" aria-pressed="${!q && state.todoFilter === k}">${l} <span class="m-count">(${cnt})</span></button>`).join('')}
    </div>

    <div id="ag-todo-list">
      ${list.length ? `
        <div class="m-list">
          ${list.slice(0, 200).map(t => {
            const client = t.client_id ? store.getById('clients', t.client_id) : null;
            const late = isOverdue(t);
            const picked = state.selectedIds.has(t.id);
            return `
              <div class="m-row">
                ${state.selectMode
                  ? `<button type="button" class="m-icon-badge ${picked ? 'green' : 'subtle'}" data-ag-pick="${esc(t.id)}" aria-label="Seleziona">${picked ? mi('check', 17) : ''}</button>`
                  : checkButton(t.is_completed, `data-ag-toggle="${esc(t.id)}" aria-label="${t.is_completed ? 'Riapri' : 'Completa'}: ${esc(t.title)}"`)}
                <button type="button" class="m-row-main-btn" data-${state.selectMode ? 'ag-pick' : 'ag-todo'}="${esc(t.id)}">
                  <span class="m-row-title ${t.is_completed ? 'm-done' : ''}">${esc(t.title)}</span>
                  ${([late ? 'Scaduto' : '', dueLabel(t), clientName(client)].filter(Boolean).length
                    ? `<span class="m-row-sub ${late ? 'm-late' : ''}">${esc([late ? 'Scaduto' : '', dueLabel(t), clientName(client)].filter(Boolean).join(' · '))}</span>`
                    : '')}
                </button>
                <span class="m-row-end">${prioBadge(t.priority)}</span>
              </div>`;
          }).join('')}
        </div>` : `<div class="m-card m-empty">${q ? 'Nessun to-do corrisponde alla ricerca.' : 'Nessun to-do in questa sezione.'}</div>`}
    </div>`;
}

// ---------------------------------------------------------------------------
// Entrypoint principale
// ---------------------------------------------------------------------------

export function render(container, ctx, route) {
  const today = todayIso();
  if (!state.anchorIso) state.anchorIso = today;

  // Sincronizza la modalità quando si entra da route 'tasks' o 'calendar'
  if (!ctx?._internal) {
    if (route === 'tasks' || ctx?.params?.mode === 'todos') {
      state.mode = 'todos';
    } else if (route === 'calendar' || ctx?.params?.mode === 'calendar') {
      state.mode = 'calendar';
    }
    if (ctx?.params?.scope) state.scope = ctx.params.scope;
    if (ctx?.params?.date) state.anchorIso = ctx.params.date;
  }

  const openTodosCount = store.getAll('todos').filter(t => !t.is_completed).length;
  const range = getPeriodRange(state.scope, state.anchorIso);
  const isTodos = state.mode === 'todos';

  const subtitle = isTodos
    ? `${openTodosCount} ${openTodosCount === 1 ? 'aperto' : 'aperti'}`
    : range.label;

  const headerRight = isTodos
    ? `
      <button type="button" class="m-link" id="ag-sel-toggle">${state.selectMode ? 'Fine' : 'Seleziona'}</button>
      <button type="button" class="m-icon-btn" id="ag-add" aria-label="Nuovo to-do">${mi('plus', 20)}</button>`
    : `
      <button type="button" class="m-icon-btn" id="ag-settings" aria-label="Impostazioni Agenda">${mi('settings', 19)}</button>
      <button type="button" class="m-icon-btn" id="ag-add" aria-label="Nuovo evento">${mi('plus', 20)}</button>`;

  container.innerHTML = `
    ${header({
      title: isTodos ? 'To-do' : 'Agenda',
      subtitle,
      back: ctx.canGoBack,
      initial: ctx.initial,
      right: headerRight,
    })}
    <div class="m-page">
      <div class="m-seg m-agenda-mode-seg" role="group" aria-label="Sezione Agenda">
        <button type="button" data-ag-mode="calendar" aria-pressed="${!isTodos}">Calendario</button>
        <button type="button" data-ag-mode="todos" aria-pressed="${isTodos}">To-do (${openTodosCount})</button>
      </div>

      ${isTodos ? renderTodoModeBody() : `
        ${renderTimeScopeBar({ scope: state.scope, anchorIso: state.anchorIso, idPrefix: 'agenda' })}
        ${state.scope === 'day'
          ? renderDayGrid(state.anchorIso, getDayBundle(state.anchorIso))
          : state.scope === 'week'
            ? renderWeekView(range)
            : renderMonthView(range)}
      `}
    </div>`;

  const rerender = () => render(container, { ...ctx, _internal: true }, route);

  // Scroll iniziale automatico della griglia giornaliera alle 07:00 (o ora scelta in ⚙)
  if (!isTodos && state.scope === 'day') {
    const scrollEl = container.querySelector('#ag-gcal-scroll');
    const scrollKey = `${state.anchorIso}|${state.defaultScrollHour}`;
    if (scrollEl && state.didInitialScrollForKey !== scrollKey) {
      state.didInitialScrollForKey = scrollKey;
      scrollEl.scrollTop = Math.max(0, state.defaultScrollHour * HOUR_HEIGHT - 12);
    }
  }

  // Switch Calendario / To-do
  container.querySelectorAll('[data-ag-mode]').forEach(btn => {
    btn.addEventListener('click', () => {
      const next = btn.dataset.agMode;
      if (next === state.mode) return;
      hapticLight();
      state.mode = next;
      state.selectMode = false;
      state.selectedIds.clear();
      rerender();
    });
  });

  // Azioni Header
  container.querySelector('#ag-settings')?.addEventListener('click', () => {
    hapticLight();
    openAgendaSettingsSheet(rerender);
  });

  container.querySelector('#ag-add')?.addEventListener('click', () => {
    hapticLight();
    if (isTodos) {
      openTodoSheet(null, { onChange: rerender, defaults: { date: today } });
    } else {
      openAppointmentSheet(null, { onChange: rerender, defaults: { date: state.anchorIso } });
    }
  });

  // Motore temporale (modalità Calendario)
  if (!isTodos) {
    bindTimeScopeBar(container, {
      scope: state.scope,
      anchorIso: state.anchorIso,
      idPrefix: 'agenda',
      onChange: ({ scope, anchorIso }) => {
        state.scope = scope;
        state.anchorIso = anchorIso;
        state.expandedAllDayTodos = false;
        state.expandedAllDayFinance = false;
        rerender();
      },
    });
  }

  // Anti-overflow "Mostra altri (N)"
  container.querySelector('#ag-more-todos')?.addEventListener('click', () => {
    hapticLight();
    state.expandedAllDayTodos = !state.expandedAllDayTodos;
    rerender();
  });
  container.querySelector('#ag-more-fin')?.addEventListener('click', () => {
    hapticLight();
    state.expandedAllDayFinance = !state.expandedAllDayFinance;
    rerender();
  });

  // Tap su fascia oraria vuota -> Nuovo evento precompilato
  container.querySelectorAll('[data-slot-hour]').forEach(slot => {
    slot.addEventListener('click', () => {
      const hh = slot.dataset.slotHour;
      hapticLight();
      openAppointmentSheet(null, {
        onChange: rerender,
        defaults: { date: state.anchorIso, start_time: `${state.anchorIso}T${hh}:00` },
      });
    });
  });

  // Selezione giorno (Settimana / Mese)
  container.querySelectorAll('[data-pick-day]').forEach(btn => {
    btn.addEventListener('click', () => {
      hapticLight();
      state.anchorIso = btn.dataset.pickDay;
      rerender();
    });
  });
  container.querySelectorAll('[data-open-day]').forEach(btn => {
    btn.addEventListener('click', () => {
      hapticLight();
      state.anchorIso = btn.dataset.openDay;
      state.scope = 'day';
      state.didInitialScrollForKey = null;
      rerender();
    });
  });

  // Interazione su eventi, to-do e movimenti
  container.querySelectorAll('[data-ag-appt]').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const appt = store.getById('appointments', btn.dataset.agAppt);
      if (appt) openAppointmentSheet(appt, { onChange: rerender });
    });
  });
  container.querySelectorAll('[data-ag-todo]').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const todo = store.getById('todos', btn.dataset.agTodo);
      if (todo) openTodoSheet(todo, { onChange: rerender });
    });
  });
  container.querySelectorAll('[data-ag-toggle]').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleTodo(btn.dataset.agToggle, rerender);
    });
  });
  container.querySelectorAll('[data-ag-tx]').forEach(btn => {
    btn.addEventListener('click', () => {
      const tx = store.getById('finance_transactions', btn.dataset.agTx);
      if (tx) openTransactionSheet(tx, { onChange: rerender });
    });
  });

  // Controlli modalità To-do
  if (isTodos) {
    const qInput = container.querySelector('#ag-todo-q');
    qInput?.addEventListener('input', (e) => {
      state.todoQuery = e.target.value;
      rerender();
      const nextInput = container.querySelector('#ag-todo-q');
      if (nextInput) {
        nextInput.focus();
        try { nextInput.setSelectionRange(nextInput.value.length, nextInput.value.length); } catch { /* ignore */ }
      }
    });

    container.querySelectorAll('[data-todo-filter]').forEach(btn => {
      btn.addEventListener('click', () => {
        hapticLight();
        state.todoFilter = btn.dataset.todoFilter;
        state.todoQuery = '';
        rerender();
      });
    });

    container.querySelector('#ag-sel-toggle')?.addEventListener('click', () => {
      hapticLight();
      state.selectMode = !state.selectMode;
      if (!state.selectMode) state.selectedIds.clear();
      rerender();
    });

    container.querySelectorAll('[data-ag-pick]').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.agPick;
        hapticLight();
        if (state.selectedIds.has(id)) state.selectedIds.delete(id);
        else state.selectedIds.add(id);
        rerender();
      });
    });

    container.querySelector('#ag-todo-bulk-done')?.addEventListener('click', () => {
      const ids = [...state.selectedIds];
      if (!ids.length) return;
      const nowIso = new Date().toISOString();
      store.runBatch(() => {
        for (const id of ids) store.update('todos', id, { is_completed: true, completed_at: nowIso });
      });
      state.selectedIds.clear();
      state.selectMode = false;
      hapticSuccess();
      showToast(`${ids.length} to-do completati.`, 'success', 2500);
      rerender();
    });

    container.querySelector('#ag-todo-bulk-del')?.addEventListener('click', () => {
      const ids = [...state.selectedIds];
      if (!ids.length) return;
      store.runBatch(() => {
        for (const id of ids) store.moveToTrash('todos', id);
      });
      state.selectedIds.clear();
      state.selectMode = false;
      hapticWarning();
      showToastWithAction(`${ids.length} to-do spostati nel cestino.`, 'Annulla', () => {
        store.runBatch(() => {
          for (const id of ids) store.restoreFromTrash('todos', id);
        });
        hapticSuccess();
        rerender();
      }, { durationMs: 6000 });
      rerender();
    });
  }
}
