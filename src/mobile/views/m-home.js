// src/mobile/views/m-home.js
// Home ("Oggi"): saluto dinamico, Search pill + Avatar Drawer in header leggero,
// barra Quick Add personalizzabile (fino a 4 azioni salvate in user_profiles.extra.ui_preferences),
// riepilogo del giorno, 2 Hero KPI, strip 4 mini-statistiche, To-do spuntabili al volo e Prossimi eventi.

import { store } from '../../services/store.js';
import { calculateColumnRecoveryStatus } from '../../utils/body-parser.js';
import { resolveHomeQuickAdds } from '../nav-config.js';
import { hapticLight } from '../haptics.js';
import {
  header, mi, esc, todayIso, dayOf, timeOf, relativeDay, longDate, greeting, eur, num,
  prioBadge, isOverdue, dueLabel, checkButton, clientName,
} from '../ui.js';
import {
  openTodoSheet,
  toggleTodo,
  openAppointmentSheet,
  openTransactionSheet,
  openQuickBodyPickerSheet,
  openMobileMealSheet,
  openNoteSheet,
  openClientQuickSheet,
  openProjectSheet,
} from '../forms.js';
import { openQuickAddsConfigSheet } from './m-profile.js';

export function todayTodos(today = todayIso()) {
  const all = store.getAll('todos');
  const open = all.filter(t => !t.is_completed && t.due_date && dayOf(t.due_date) <= today);
  const doneToday = all.filter(t => t.is_completed && dayOf(t.completed_at) === today);
  const byDue = (a, b) => String(a.due_date || '9999').localeCompare(String(b.due_date || '9999'));
  return { open: open.sort(byDue), doneToday, total: open.length + doneToday.length };
}

export function upcomingAppointments(limit = 3, fromDay = todayIso()) {
  const nowTime = `${fromDay}T${new Date().toTimeString().slice(0, 5)}`;
  return store.getAll('appointments')
    .filter(a => a.start_time && (
      dayOf(a.start_time) > fromDay ||
      (dayOf(a.start_time) === fromDay && `${dayOf(a.start_time)}T${timeOf(a.start_time) || '23:59'}` >= nowTime)
    ))
    .sort((a, b) => `${dayOf(a.start_time)}T${timeOf(a.start_time)}`.localeCompare(`${dayOf(b.start_time)}T${timeOf(b.start_time)}`))
    .slice(0, limit);
}

export function trainingStatus(today = todayIso()) {
  const entries = store.getAll('body_workout_entries');
  return store.getBodyColumns().map(col => ({
    col,
    rec: calculateColumnRecoveryStatus(col, entries, today),
  }));
}

export function dayInsight(today = todayIso()) {
  const tips = [];
  const log = store.getAll('body_daily_logs').find(l => l.date === today);
  const sleep = Number(log?.sleep_hours) || null;
  if (sleep !== null && sleep < 6.5) {
    tips.push(`Hai dormito ${num(sleep)} h: privilegia lavoro ad alta resa al mattino e volume ridotto.`);
  } else if (sleep !== null && sleep >= 7.5) {
    tips.push(`Ottimo recupero (${num(sleep)} h di sonno): energia piena per task complessi e allenamento.`);
  }

  const overdue = store.getAll('todos').filter(t => isOverdue(t) && dayOf(t.due_date) < today).length;
  const { open } = todayTodos(today);
  if (overdue > 0) {
    tips.push(`${overdue} ${overdue === 1 ? 'attività scaduta richiede' : 'attività scadute richiedono'} attenzione.`);
  } else if (open.length > 0) {
    tips.push(`${open.length} ${open.length === 1 ? 'attività prevista' : 'attività previste'} per oggi.`);
  }

  const ready = trainingStatus(today).filter(x => x.rec.status === 'optimal').map(x => x.col.name);
  if (ready.length && tips.length < 2) {
    tips.push(`Pronti da allenare: ${ready.slice(0, 3).join(', ')}.`);
  }

  const next = upcomingAppointments(1, today)[0];
  if (next && dayOf(next.start_time) === today && tips.length < 2) {
    tips.push(`Prossimo impegno alle ${timeOf(next.start_time)}: ${next.title}.`);
  }

  if (tips.length === 0) {
    tips.push('Nessuna urgenza per oggi. Usa le scorciatoie Quick Add qui sotto per registrare al volo pasti, spese o to-do.');
  }
  return tips.slice(0, 2).join(' ');
}

function todoRow(t) {
  const late = isOverdue(t);
  const client = t.client_id ? store.getById('clients', t.client_id) : null;
  return `
    <div class="m-row">
      ${checkButton(t.is_completed, `data-toggle="${esc(t.id)}" aria-label="Segna come completato: ${esc(t.title)}"`)}
      <button type="button" class="m-row-main-btn" data-edit-todo="${esc(t.id)}">
        <span class="m-row-title ${t.is_completed ? 'm-done' : ''}">${esc(t.title)}</span>
        <span class="m-row-sub ${late ? 'm-late' : ''}">${esc([late ? 'Scaduto' : '', dueLabel(t), clientName(client)].filter(Boolean).join(' · ') || 'Senza scadenza')}</span>
      </button>
      <span class="m-row-end">${prioBadge(t.priority)}</span>
    </div>`;
}

function eventRow(a) {
  const client = a.client_id ? store.getById('clients', a.client_id) : null;
  const day = dayOf(a.start_time);
  const tone = a.activity_type === 'server_deadline' ? 'red' : a.activity_type === 'call' ? 'amber' : '';
  return `
    <button type="button" class="m-row" data-edit-appt="${esc(a.id)}">
      <span class="m-icon-badge ${tone}">${mi('calendar', 19)}</span>
      <span class="m-row-main">
        <span class="m-row-title">${esc(a.title)}</span>
        <span class="m-row-sub">${esc([`${relativeDay(day)}${timeOf(a.start_time) ? ` · ${timeOf(a.start_time)}` : ''}`, a.location, clientName(client)].filter(Boolean).join(' · '))}</span>
      </span>
      <span class="m-row-end">${mi('chevron', 18)}</span>
    </button>`;
}

function runQuickAdd(actionId, today, onChange) {
  hapticLight();
  switch (actionId) {
    case 'meal':
      openMobileMealSheet({ date: today, onChange });
      break;
    case 'todo':
      openTodoSheet(null, { onChange, defaults: { date: today } });
      break;
    case 'expense':
      openTransactionSheet(null, { type: 'expense', onChange });
      break;
    case 'income':
      openTransactionSheet(null, { type: 'income', onChange });
      break;
    case 'workout':
      openQuickBodyPickerSheet({ date: today, onChange });
      break;
    case 'event':
      openAppointmentSheet(null, { onChange, defaults: { date: today } });
      break;
    case 'note':
      openNoteSheet({ onChange });
      break;
    case 'client':
      openClientQuickSheet(null, { onChange });
      break;
    case 'project':
      openProjectSheet(null, { onChange });
      break;
    default:
      openTodoSheet(null, { onChange, defaults: { date: today } });
  }
}

export function render(container, ctx) {
  const today = todayIso();
  const { open, doneToday, total } = todayTodos(today);
  const allOpen = store.getAll('todos').filter(t => !t.is_completed).length;
  const log = store.getAll('body_daily_logs').find(l => l.date === today) || {};
  const weights = store.getAll('body_daily_logs')
    .filter(l => Number(l.body_weight_kg) > 0)
    .sort((a, b) => String(b.date).localeCompare(String(a.date)));
  const lastWeight = weights[0];
  const readyCount = trainingStatus(today).filter(x => x.rec.status === 'optimal').length;
  const [y, m] = today.split('-').map(Number);
  const fin = store.getFinancialSummary(m, y);
  const events = upcomingAppointments(3, today);
  const pct = total > 0 ? Math.round((doneToday.length / total) * 100) : 0;
  const shownTodos = open.length
    ? open.slice(0, 5)
    : store.getAll('todos').filter(t => !t.is_completed && !t.due_date).slice(0, 3);
  const quickAdds = resolveHomeQuickAdds(store.getUserProfile().extra?.ui_preferences?.homeQuickAdds);

  const bodyFoot = [
    readyCount > 0 ? `${readyCount} pronti oggi` : '',
    lastWeight ? `peso ${relativeDay(lastWeight.date).toLowerCase()}` : 'tocca per registrare',
  ].filter(Boolean).join(' · ');

  container.innerHTML = `
    ${header({
      title: greeting(),
      subtitle: longDate(today).replace(/^./, c => c.toUpperCase()),
      initial: ctx.initial,
    })}
    <div class="m-page">
      <section class="m-section">
        <div class="m-section-head">
          <h2>Quick Add</h2>
          <button type="button" class="m-link" id="home-qa-edit">Personalizza</button>
        </div>
        <div class="m-qa-grid" style="grid-template-columns:repeat(${Math.min(4, Math.max(2, quickAdds.length))},minmax(0,1fr));">
          ${quickAdds.map(item => `
            <button type="button" class="m-qa-btn" data-home-qa="${esc(item.id)}" aria-label="Aggiungi ${esc(item.label)}">
              <span class="m-qa-icon ${item.tone}">${mi(item.icon, 19)}</span>
              <span class="m-qa-label">${esc(item.label)}</span>
            </button>`).join('')}
        </div>
      </section>

      <button type="button" class="m-insight" data-m-tab="tasks">
        <span class="m-icon-badge m-insight-icon">${mi('tasks', 20)}</span>
        <span class="m-insight-body">
          <span class="m-insight-title">Riepilogo di oggi</span>
          <p>${esc(dayInsight(today))}</p>
        </span>
      </button>

      <div class="m-hero-grid">
        <button type="button" class="m-hero" data-m-tab="tasks">
          <div>
            <span class="m-hero-label">Focus di oggi</span>
            <span class="m-hero-value">${doneToday.length}/${total}</span>
          </div>
          <div>
            <span class="m-hero-foot">${total === 0 ? 'Nessuna scadenza oggi' : `${open.length} da completare`}</span>
            <span class="m-progress"><span style="width:${pct}%"></span></span>
          </div>
        </button>

        <button type="button" class="m-hero m-light" data-m-tab="body" data-m-params='{"subTab":"workout"}'>
          <div>
            <span class="m-hero-label">Corpo & Recovery</span>
            <span class="m-hero-value">${lastWeight ? `${num(lastWeight.body_weight_kg)} <span class="m-hero-unit">kg</span>` : (log.sleep_hours ? `${num(log.sleep_hours)} <span class="m-hero-unit">h</span>` : '—')}</span>
          </div>
          <span class="m-hero-foot">${esc(bodyFoot)}</span>
        </button>
      </div>

      <div class="m-mini-grid">
        <button type="button" class="m-mini" data-m-tab="body" data-m-params='{"subTab":"biometrics"}' aria-label="Sonno di oggi">
          <span class="m-mini-value">${log.sleep_hours ? `${num(log.sleep_hours)}h` : '—'}</span>
          <span class="m-mini-label">Sonno</span>
        </button>
        <button type="button" class="m-mini" data-m-tab="body" data-m-params='{"subTab":"nutrition"}' aria-label="Calorie di oggi">
          <span class="m-mini-value">${log.calories_kcal ? num(log.calories_kcal, 0) : '—'}</span>
          <span class="m-mini-label">Kcal</span>
        </button>
        <button type="button" class="m-mini" data-m-tab="tasks" aria-label="To-do aperti">
          <span class="m-mini-value">${allOpen}</span>
          <span class="m-mini-label">Da fare</span>
        </button>
        <button type="button" class="m-mini" data-m-tab="finances" data-m-params='{"section":"finances"}' aria-label="Saldo del mese">
          <span class="m-mini-value ${fin.netCashflow < 0 ? 'm-tone-red' : 'm-tone-green'}">${eur(fin.netCashflow)}</span>
          <span class="m-mini-label">Saldo mese</span>
        </button>
      </div>

      <section class="m-section">
        <div class="m-section-head">
          <h2>${open.length ? 'To-do di oggi' : 'Attività aperte'}</h2>
          <button type="button" class="m-link" data-m-tab="tasks">Vedi tutti ›</button>
        </div>
        <div class="m-list">
          ${shownTodos.length ? shownTodos.map(todoRow).join('') : '<div class="m-empty">Nessun to-do aperto per oggi.</div>'}
        </div>
      </section>

      <section class="m-section">
        <div class="m-section-head">
          <h2>Prossimi eventi</h2>
          <button type="button" class="m-link" data-m-tab="calendar">Agenda ›</button>
        </div>
        <div class="m-list">
          ${events.length ? events.map(eventRow).join('') : '<div class="m-empty">Nessun appuntamento in programma.</div>'}
        </div>
      </section>
    </div>`;

  const onChange = () => ctx.refresh();
  container.querySelector('#home-qa-edit')?.addEventListener('click', () => {
    hapticLight();
    openQuickAddsConfigSheet(onChange);
  });
  container.querySelectorAll('[data-home-qa]').forEach(btn => {
    btn.addEventListener('click', () => runQuickAdd(btn.dataset.homeQa, today, onChange));
  });
  container.querySelectorAll('[data-toggle]').forEach(b => b.addEventListener('click', () => toggleTodo(b.dataset.toggle, onChange)));
  container.querySelectorAll('[data-edit-todo]').forEach(b => b.addEventListener('click', () => openTodoSheet(store.getById('todos', b.dataset.editTodo), { onChange })));
  container.querySelectorAll('[data-edit-appt]').forEach(b => b.addEventListener('click', () => openAppointmentSheet(store.getById('appointments', b.dataset.editAppt), { onChange })));
}
