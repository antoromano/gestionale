// src/mobile/views/m-body.js
// Corpo Mobile-First: sostituisce integralmente la matrice desktop a 14 colonne!
// Mostra Recovery/Sonno + Peso 7gg, griglia 3×2 biometria/macro editabile con 1 tap,
// e lista esercizi (store.getBodyColumns()) ordinata per semaforo di recupero con
// inserimento serie/carico in bottom-sheet (parseWorkoutNotation + upsertBodyWorkoutEntry).

import { store } from '../../services/store.js';
import { calculateBodyTrends, calculateColumnRecoveryStatus } from '../../utils/body-parser.js';
import { header, mi, esc, todayIso, addDays, relativeDay, longDate, num } from '../ui.js';
import { BODY_METRICS, openMetricSheet, openDailyLogSheet, openWorkoutSheet } from '../forms.js';

let selectedDate = null;

const STATUS_ORDER = { optimal: 0, overdue: 1, recovery: 2 };
const STATUS_TAG = {
  optimal: { cls: 'green', text: 'Pronto' },
  overdue: { cls: 'red', text: 'Da allenare' },
  recovery: { cls: 'blue', text: 'Recupero' },
};

function bodyInsight(trends, ranked, log) {
  const ready = ranked.filter(x => x.rec.status === 'optimal').map(x => x.col.name);
  const late = ranked.filter(x => x.rec.status === 'overdue' && x.rec.daysSinceLast !== null).map(x => x.col.name);
  const parts = [];
  if (log.sleep_hours && Number(log.sleep_hours) < 6.5) {
    parts.push(`Sonno ridotto (${num(log.sleep_hours)} h): consigliato RPE contenuto.`);
  }
  if (ready.length) {
    parts.push(`Finestra ottimale (48–72h): ${ready.slice(0, 3).join(', ')}.`);
  } else if (late.length) {
    parts.push(`Da riprendere: ${late.slice(0, 3).join(', ')}.`);
  }
  if (trends.weightDelta7d !== null && trends.weightDelta7d !== undefined && Math.abs(trends.weightDelta7d) >= 0.3) {
    parts.push(`Peso 7gg ${trends.weightDelta7d > 0 ? 'in aumento' : 'in calo'} di ${num(Math.abs(trends.weightDelta7d))} kg.`);
  }
  return parts.slice(0, 2).join(' ') || 'Tocca una cella biometrica o un esercizio per registrare la giornata.';
}

export function render(container, ctx) {
  const today = todayIso();
  if (!selectedDate || selectedDate > today) selectedDate = today;

  const logs = store.getAll('body_daily_logs');
  const entries = store.getAll('body_workout_entries');
  const columns = store.getBodyColumns();
  const log = logs.find(l => l.date === selectedDate) || {};
  const trends = calculateBodyTrends(logs, entries, columns);

  const ranked = columns
    .map(col => ({
      col,
      rec: calculateColumnRecoveryStatus(col, entries, selectedDate),
      dayEntry: entries.find(e => e.column_id === col.id && e.date === selectedDate && e.raw_notation),
    }))
    .sort((a, b) =>
      (a.dayEntry ? -1 : 0) - (b.dayEntry ? -1 : 0) ||
      STATUS_ORDER[a.rec.status] - STATUS_ORDER[b.rec.status] ||
      (b.rec.daysSinceLast ?? 99) - (a.rec.daysSinceLast ?? 99)
    );

  const readyCount = ranked.filter(x => x.rec.status !== 'recovery').length;
  const delta = trends.weightDelta7d;
  const deltaClass = delta > 0 ? 'm-tone-amber' : delta < 0 ? 'm-tone-green' : 'm-tone-sec';

  container.innerHTML = `
    ${header({
      title: 'Corpo',
      subtitle: `${longDate(selectedDate).replace(/^./, c => c.toUpperCase())}`,
      initial: ctx.initial,
      right: `<button type="button" class="m-icon-btn" id="body-log" aria-label="Modifica biometria giornata">${mi('edit', 19)}</button>`,
    })}
    <div class="m-page">
      <div class="m-period-bar">
        <button type="button" class="m-icon-btn" data-day-shift="-1" aria-label="Giorno precedente">${mi('back', 20)}</button>
        <div class="m-period-title">
          <span>${esc(relativeDay(selectedDate))}</span>
          ${selectedDate !== today ? '<button type="button" class="m-link" id="body-today">Torna a oggi</button>' : ''}
        </div>
        <button type="button" class="m-icon-btn" data-day-shift="1" aria-label="Giorno successivo" ${selectedDate >= today ? 'disabled' : ''}>${mi('chevron', 20)}</button>
      </div>

      <div class="m-insight">
        <span class="m-icon-badge m-insight-icon">${mi('body', 20)}</span>
        <div class="m-insight-body">
          <div class="m-insight-title">Recovery & Stato</div>
          <p>${esc(bodyInsight(trends, ranked, log))}</p>
        </div>
      </div>

      <div class="m-hero-grid">
        <button type="button" class="m-hero" data-metric="sleep_hours">
          <div>
            <span class="m-hero-label">Recovery · Sonno 7gg</span>
            <span class="m-hero-value">${trends.avgSleep7d ? `${num(trends.avgSleep7d)} <span class="m-hero-unit">h</span>` : '—'}</span>
          </div>
          <span class="m-hero-foot">${readyCount}/${columns.length} gruppi allenabili</span>
        </button>

        <button type="button" class="m-hero m-light" data-metric="body_weight_kg">
          <div>
            <span class="m-hero-label">Peso medio 7gg</span>
            <span class="m-hero-value">${trends.avgWeight7d ? `${num(trends.avgWeight7d)} <span class="m-hero-unit">kg</span>` : '—'}</span>
          </div>
          <span class="m-hero-foot ${deltaClass}">${delta !== null && delta !== undefined ? `${delta > 0 ? '+' : delta < 0 ? '−' : '±'}${num(Math.abs(delta))} kg vs 7gg prima` : 'Aggiungi pesate'}</span>
        </button>
      </div>

      <section class="m-section">
        <div class="m-section-head">
          <h2>Biometria & Macro</h2>
          <span class="m-small">tocca per aggiornare</span>
        </div>
        <div class="m-stat-grid">
          ${Object.entries(BODY_METRICS).map(([key, m]) => {
            const v = log[key];
            const has = v !== null && v !== undefined && v !== '';
            return `
              <button type="button" class="m-stat" data-metric="${key}" aria-label="${esc(m.label)}: ${has ? esc(num(v, m.decimals)) : 'non registrato'}">
                <span class="m-stat-label">${esc(m.label)}</span>
                <span class="m-stat-value">${has ? `${esc(num(v, m.decimals))}${m.unit && m.unit !== 'kcal' ? `<small>${esc(m.unit)}</small>` : ''}` : '<span class="m-stat-empty">+ Registra</span>'}</span>
              </button>`;
          }).join('')}
        </div>
        ${log.is_rest_day ? '<div class="m-ok">Giornata contrassegnata come riposo attivo.</div>' : ''}
      </section>

      <section class="m-section">
        <div class="m-section-head">
          <h2>Esercizi & Semaforo</h2>
          <span class="m-small">${ranked.filter(x => x.dayEntry).length}/${columns.length} svolti</span>
        </div>
        <div class="m-list">
          ${ranked.map(({ col, rec, dayEntry }) => {
            const tag = dayEntry
              ? { cls: 'green', text: selectedDate === today ? 'Fatto oggi' : 'Svolto' }
              : (STATUS_TAG[rec.status] || STATUS_TAG.overdue);
            const sub = dayEntry
              ? dayEntry.raw_notation
              : rec.lastTrainedDate
                ? `Ultima: ${relativeDay(rec.lastTrainedDate).toLowerCase()}${rec.daysSinceLast > 1 ? ` (${rec.daysSinceLast} gg fa)` : ''}`
                : 'Mai registrato · tocca per iniziare';
            const badgeTone = dayEntry || rec.status === 'optimal' ? 'green' : rec.status === 'recovery' ? '' : 'red';
            return `
              <button type="button" class="m-row" data-col="${esc(col.id)}">
                <span class="m-icon-badge ${badgeTone}">${mi('flame', 19)}</span>
                <span class="m-row-main">
                  <span class="m-row-title">${esc(col.name)}</span>
                  <span class="m-row-sub">${esc(sub)}</span>
                </span>
                <span class="m-row-end"><span class="m-tag ${tag.cls}">${tag.text}</span></span>
              </button>`;
          }).join('')}
        </div>
        <p class="m-small">Configurazione colonne e matrice multi-settimana disponibili nella Vista Desktop.</p>
      </section>
    </div>`;

  const onChange = () => ctx.refresh();
  container.querySelector('#body-log').addEventListener('click', () => openDailyLogSheet({ date: selectedDate, onChange }));
  container.querySelectorAll('[data-day-shift]').forEach(b => b.addEventListener('click', () => {
    const next = addDays(selectedDate, Number(b.dataset.dayShift));
    if (next <= today) {
      selectedDate = next;
      ctx.refresh();
    }
  }));
  container.querySelector('#body-today')?.addEventListener('click', () => {
    selectedDate = today;
    ctx.refresh();
  });
  container.querySelectorAll('[data-metric]').forEach(b => b.addEventListener('click', () => openMetricSheet(b.dataset.metric, { date: selectedDate, onChange })));
  container.querySelectorAll('[data-col]').forEach(b => b.addEventListener('click', () => {
    const col = columns.find(c => c.id === b.dataset.col);
    if (col) openWorkoutSheet(col, { date: selectedDate, onChange });
  }));
}
