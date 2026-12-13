// src/mobile/views/m-body.js
// Corpo Mobile-First: sostituisce integralmente la matrice desktop a 14 colonne!
// Mostra Recovery/Sonno + Peso 7gg, griglia 3×2 biometria/macro editabile con 1 tap,
// e lista esercizi (store.getBodyColumns()) ordinata per semaforo di recupero con
// inserimento serie/carico in bottom-sheet (parseWorkoutNotation + upsertBodyWorkoutEntry).

import { store } from '../../services/store.js';
import { calculateBodyTrends, calculateColumnRecoveryStatus } from '../../utils/body-parser.js';
import { header, mi, esc, todayIso, addDays, relativeDay, longDate, num, openSheet } from '../ui.js';
import { BODY_METRICS, openMetricSheet, openDailyLogSheet, openWorkoutSheet } from '../forms.js';
import { resolveItemBaseServing } from '../../services/collections-core.js';
import {
  listCollections,
  getCollectionSummary,
  listCollectionItems,
  logCollectionUsage,
  undoCollectionLogActions,
} from '../../services/collections.js';
import { showToast, showToastWithAction } from '../../utils/toast.js';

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
  const targets = store.getUserProfile().nutrition_targets;
  const targetByMetric = {
    calories_kcal: targets.calories,
    protein_g: targets.protein,
    carbs_g: targets.carbs,
    fat_g: targets.fat,
  };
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
          <button type="button" class="m-link" id="body-add-meal">+ Aggiungi pasto</button>
        </div>
        <div class="m-stat-grid">
          ${Object.entries(BODY_METRICS).map(([key, m]) => {
            const v = log[key];
            const has = v !== null && v !== undefined && v !== '';
            const target = targetByMetric[key];
            return `
              <button type="button" class="m-stat" data-metric="${key}" aria-label="${esc(m.label)}: ${has ? esc(num(v, m.decimals)) : 'non registrato'}">
                <span class="m-stat-label">${esc(m.label)}</span>
                <span class="m-stat-value">${has ? `${esc(num(v, m.decimals))}${m.unit && m.unit !== 'kcal' ? `<small>${esc(m.unit)}</small>` : ''}` : '<span class="m-stat-empty">+ Registra</span>'}${target ? `<small style="display:block;font-size:11px;font-weight:500;color:var(--m-text-sec,#6b7280);">/ ${target}${m.unit && m.unit !== 'kcal' ? esc(m.unit) : ''}</small>` : ''}</span>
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
  container.querySelector('#body-add-meal')?.addEventListener('click', () => openMobileMealSheet(selectedDate, onChange));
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

async function openMobileMealSheet(logDate, onChange) {
  const col = listCollections().find(c => c.bridge_config?.type === 'scale_and_sum_to_body');
  if (!col) {
    showToast('Nessuna raccolta Alimenti collegata a Corpo.', 'info', 3500);
    return;
  }
  const summary = await getCollectionSummary(col.id, { topN: 6 });
  let items = (await listCollectionItems(col.id, { search: '', page: 1, pageSize: 20 })).items || [];
  let picked = null;

  openSheet({
    title: 'Aggiungi Pasto',
    body: `
      <input type="search" id="mm-search" class="m-input m-mb-2" placeholder="Cerca alimento (es. riso, pollo)…" autocomplete="off" />
      <div id="mm-pick-box"></div>
      <div id="mm-top" class="m-choice-row m-mb-2" style="flex-wrap:wrap;">
        ${summary.topUsed.map(it => `<button type="button" class="m-pill" data-mm-id="${esc(it.id)}">+ ${esc(it.title)}</button>`).join('')}
      </div>
      <div class="m-list" id="mm-list"></div>`,
    footer: '<button type="button" class="m-btn" data-sheet-close>Chiudi</button>',
    onMount(el, close) {
      const map = new Map();
      const paintList = () => {
        map.clear();
        [...summary.topUsed, ...items].forEach(it => map.set(it.id, it));
        const host = el.querySelector('#mm-list');
        host.innerHTML = items.length ? items.map(it => {
          const srv = resolveItemBaseServing(it, col.bridge_config);
          const kcal = it.data?.kcal_per_100g ?? it.data?.kcal ?? it.data?.calories ?? '—';
          return `
            <button type="button" class="m-row" data-mm-id="${esc(it.id)}">
              <span class="m-row-main">
                <span class="m-row-title">${esc(it.title)}</span>
                <span class="m-row-sub">${esc(String(kcal))} kcal / ${srv.quantity}${esc(srv.unit)}</span>
              </span>
              <span class="m-row-end"><span class="m-tag green">Scegli</span></span>
            </button>`;
        }).join('') : '<div class="m-empty">Nessun alimento trovato.</div>';
      };

      const paintPick = () => {
        const box = el.querySelector('#mm-pick-box');
        if (!picked) { box.innerHTML = ''; return; }
        const srv = resolveItemBaseServing(picked, col.bridge_config);
        box.innerHTML = `
          <div class="m-card m-card-compact m-mb-2">
            <div class="m-row-title m-mb-2">${esc(picked.title)}</div>
            <div style="display:flex;gap:8px;align-items:center;">
              <input type="number" id="mm-qty" class="m-input" style="flex:1;" min="1" step="1" value="${srv.quantity || 100}" />
              <span class="m-small">${esc(srv.unit || 'g')}</span>
              <button type="button" class="m-btn m-btn-primary m-btn-auto" id="mm-save">Aggiungi</button>
            </div>
          </div>`;
        box.querySelector('#mm-save').addEventListener('click', async (ev) => {
          const qty = Number(box.querySelector('#mm-qty').value) || 0;
          if (qty <= 0) return;
          ev.currentTarget.disabled = true;
          try {
            const res = await logCollectionUsage({
              collectionId: col.id,
              item: picked,
              quantity: qty,
              unit: srv.unit || 'g',
              logDate,
            });
            close();
            onChange?.();
            showToastWithAction(`Aggiunto: ${picked.title} (${qty} ${srv.unit || 'g'})`, 'Annulla', async () => {
              await undoCollectionLogActions([res.undoToken]);
              onChange?.();
            }, { durationMs: 6000 });
          } catch (err) {
            ev.currentTarget.disabled = false;
            showToast(err.message, 'error', 4000);
          }
        });
      };

      paintList();

      let timer = null;
      el.querySelector('#mm-search').addEventListener('input', (e) => {
        const q = e.target.value;
        clearTimeout(timer);
        timer = setTimeout(async () => {
          items = (await listCollectionItems(col.id, { search: q, page: 1, pageSize: 20 })).items || [];
          paintList();
        }, 160);
      });

      el.addEventListener('click', (e) => {
        const b = e.target.closest('[data-mm-id]');
        if (!b) return;
        const found = map.get(b.dataset.mmId);
        if (found) {
          picked = found;
          paintPick();
        }
      });
    },
  });
}
