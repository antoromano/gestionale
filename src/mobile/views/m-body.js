// src/mobile/views/m-body.js
// Corpo Mobile-First con supporto diretto alle 3 sotto-tab del sottomenu "Corpo":
// - workout (Allenamento: semaforo recupero & esercizi 1-tap)
// - biometrics (Biometrie: sonno, peso 7gg, passi, riposo)
// - nutrition (Nutrizione: calorie, macro vs target profilo, + Aggiungi pasto da forms.js)

import { store } from '../../services/store.js';
import { cloud } from '../../services/cloud.js';
import { calculateBodyTrends, calculateColumnRecoveryStatus } from '../../utils/body-parser.js';
import { setUiMode } from '../../utils/device.js';
import { showToast } from '../../utils/toast.js';
import { hapticLight, hapticSuccess } from '../haptics.js';
import { header, openSheet, mi, esc, todayIso, addDays, relativeDay, longDate, num } from '../ui.js';
import {
  BODY_METRICS,
  openMetricSheet,
  openDailyLogSheet,
  openWorkoutSheet,
  openMobileMealSheet,
} from '../forms.js';
import * as nutritionView from './m-nutrition.js';

let selectedDate = null;
let activeSubTab = 'workout';
let showRecoveryExercises = true;

const STATUS_ORDER = { optimal: 0, overdue: 1, recovery: 2 };
const STATUS_TAG = {
  optimal: { cls: 'green', text: 'Pronto' },
  overdue: { cls: 'red', text: 'Da allenare' },
  recovery: { cls: 'blue', text: 'Recupero' },
};

const SUBTAB_TITLES = {
  workout: 'Allenamento',
  biometrics: 'Biometrie',
  nutrition: 'Nutrizione',
};

const BIO_KEYS = ['sleep_hours', 'body_weight_kg', 'steps'];
const NUTRITION_KEYS = ['calories_kcal', 'protein_g', 'carbs_g', 'fat_g'];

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

function metricCell(key, log, targetByMetric) {
  const m = BODY_METRICS[key];
  const v = log[key];
  const has = v !== null && v !== undefined && v !== '';
  const target = targetByMetric[key];
  return `
    <button type="button" class="m-stat" data-metric="${key}" aria-label="${esc(m.label)}: ${has ? esc(num(v, m.decimals)) : 'non registrato'}">
      <span class="m-stat-label">${esc(m.label)}</span>
      <span class="m-stat-value">${has ? `${esc(num(v, m.decimals))}${m.unit && m.unit !== 'kcal' ? `<small>${esc(m.unit)}</small>` : ''}` : '<span class="m-stat-empty">+ Registra</span>'}${target ? `<small style="display:block;font-size:11px;font-weight:500;color:var(--m-text-sec,#6b7280);">/ ${target}${m.unit && m.unit !== 'kcal' ? esc(m.unit) : ''}</small>` : ''}</span>
    </button>`;
}

function openColumnEditorSheet(col, onDone) {
  const isNew = !col;
  openSheet({
    title: isNew ? 'Nuovo esercizio' : `Modifica · ${col.name}`,
    body: `
      <div class="m-field">
        <label class="m-label" for="mcol-name">Nome esercizio</label>
        <input type="text" id="mcol-name" class="m-input" value="${esc(col?.name || '')}" placeholder="Es. Panca piana, Trazioni…" />
      </div>
      <div class="m-field">
        <label class="m-label" for="mcol-freq">Frequenza recupero (giorni)</label>
        <input type="number" id="mcol-freq" class="m-input" min="1" max="14" value="${esc(col?.target_frequency_days ?? 3)}" />
      </div>
      <div class="m-field">
        <label class="m-label" for="mcol-vars">Varianti (separate da virgola)</label>
        <input type="text" id="mcol-vars" class="m-input" value="${esc((col?.available_variants || ['Standard']).join(', '))}" placeholder="Standard, Inclinata, Manubri" />
      </div>`,
    footer: `<button type="button" class="m-btn m-btn-primary" id="mcol-save">${isNew ? 'Aggiungi' : 'Salva'}</button>`,
    onMount(el, close) {
      el.querySelector('#mcol-name')?.focus();
      el.querySelector('#mcol-save').addEventListener('click', () => {
        const name = el.querySelector('#mcol-name').value.trim();
        if (!name) {
          showToast('Inserisci il nome dell\'esercizio.', 'error', 2400);
          return;
        }
        const freq = Math.max(1, parseInt(el.querySelector('#mcol-freq').value, 10) || 3);
        const variantsRaw = el.querySelector('#mcol-vars').value;
        const variants = variantsRaw
          ? variantsRaw.split(',').map(s => s.trim()).filter(Boolean)
          : ['Standard'];
        if (!variants.includes('Standard')) variants.unshift('Standard');

        if (isNew) {
          const cols = store.getBodyColumns();
          store.create('body_exercise_columns', {
            name,
            slug: name.toLowerCase().replace(/[^a-z0-9]+/g, '_'),
            category: 'strength',
            target_frequency_days: freq,
            available_variants: [...new Set(variants)],
            position: cols.length,
            is_active: true,
          });
        } else {
          store.updateBodyColumn(col.id, {
            name,
            target_frequency_days: freq,
            available_variants: [...new Set(variants)],
          });
        }
        hapticSuccess();
        close();
        onDone();
      });
    },
  });
}

function openColumnsManagerSheet(onChange) {
  const renderManager = () => {
    const cols = store.getBodyColumns();
    openSheet({
      title: 'Colonne allenamento',
      body: `
        <div class="m-list">
          ${cols.length ? cols.map((c, idx) => `
            <div class="m-col-manage-row">
              <div class="m-row-main">
                <div class="m-row-title">${esc(c.name)}</div>
                <div class="m-row-sub">Ogni ${c.target_frequency_days || 3}g · ${(c.available_variants || ['Standard']).length} varianti</div>
              </div>
              <div class="m-col-manage-actions">
                <button type="button" class="m-col-mini-btn" data-col-move="-1" data-col-id="${esc(c.id)}" ${idx === 0 ? 'disabled' : ''} aria-label="Sposta su">↑</button>
                <button type="button" class="m-col-mini-btn" data-col-move="1" data-col-id="${esc(c.id)}" ${idx === cols.length - 1 ? 'disabled' : ''} aria-label="Sposta giù">↓</button>
                <button type="button" class="m-col-mini-btn" data-col-edit="${esc(c.id)}" aria-label="Modifica ${esc(c.name)}">✎</button>
                <button type="button" class="m-col-mini-btn is-danger" data-col-del="${esc(c.id)}" aria-label="Archivia ${esc(c.name)}">✕</button>
              </div>
            </div>`).join('') : '<div class="m-empty">Nessun esercizio configurato.</div>'}
        </div>`,
      footer: '<button type="button" class="m-btn m-btn-primary" id="mcol-add">+ Nuovo esercizio</button>',
      onMount(el, close) {
        el.querySelectorAll('[data-col-move]').forEach(btn => {
          btn.addEventListener('click', () => {
            store.moveBodyColumn(btn.dataset.colId, Number(btn.dataset.colMove));
            hapticLight();
            close();
            onChange();
            setTimeout(renderManager, 80);
          });
        });
        el.querySelectorAll('[data-col-edit]').forEach(btn => {
          btn.addEventListener('click', () => {
            const target = store.getBodyColumns().find(c => c.id === btn.dataset.colEdit);
            if (!target) return;
            close();
            setTimeout(() => openColumnEditorSheet(target, () => {
              onChange();
              setTimeout(renderManager, 80);
            }), 80);
          });
        });
        el.querySelectorAll('[data-col-del]').forEach(btn => {
          btn.addEventListener('click', () => {
            const target = store.getBodyColumns().find(c => c.id === btn.dataset.colDel);
            if (!target) return;
            store.archiveBodyColumn(target.id);
            hapticSuccess();
            showToast(`"${target.name}" archiviato.`, 'info', 2200);
            close();
            onChange();
            setTimeout(renderManager, 80);
          });
        });
        el.querySelector('#mcol-add')?.addEventListener('click', () => {
          close();
          setTimeout(() => openColumnEditorSheet(null, () => {
            onChange();
            setTimeout(renderManager, 80);
          }), 80);
        });
      },
    });
  };
  renderManager();
}

export function render(container, ctx) {
  const today = todayIso();
  if (!selectedDate || selectedDate > today) selectedDate = today;
  if (ctx?.params?.subTab && SUBTAB_TITLES[ctx.params.subTab]) {
    activeSubTab = ctx.params.subTab;
  }

  // Sotto-tab Nutrizione delegata al modulo completo P3 (Diario Giorno/Settimana/Mese + Catalogo Comunitario + Barcode + Foto IA BYOK)
  if (activeSubTab === 'nutrition') {
    return nutritionView.render(container, ctx);
  }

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
  const kcalPct = targets.calories > 0 ? Math.min(100, Math.round(((Number(log.calories_kcal) || 0) / targets.calories) * 100)) : 0;

  const headerRight = activeSubTab === 'nutrition'
    ? `<button type="button" class="m-icon-btn" id="body-add-meal-top" aria-label="Aggiungi pasto">${mi('plus', 20)}</button>`
    : `
      <button type="button" class="m-icon-btn" id="body-settings" aria-label="Impostazioni ${esc(SUBTAB_TITLES[activeSubTab])}">${mi('settings', 19)}</button>
      <button type="button" class="m-icon-btn" id="body-log" aria-label="Modifica biometria giornata">${mi('edit', 19)}</button>`;

  let sectionHtml = '';
  if (activeSubTab === 'biometrics') {
    sectionHtml = `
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
          <h2>Parametri giornalieri</h2>
          <button type="button" class="m-link" id="body-log-link">Modifica tutto</button>
        </div>
        <div class="m-stat-grid">
          ${BIO_KEYS.map(key => metricCell(key, log, targetByMetric)).join('')}
        </div>
        ${log.is_rest_day ? '<div class="m-ok">Giornata contrassegnata come riposo attivo.</div>' : ''}
        ${log.general_notes ? `<div class="m-card m-card-compact"><div class="m-small">${esc(log.general_notes)}</div></div>` : ''}
      </section>`;
  } else if (activeSubTab === 'nutrition') {
    sectionHtml = `
      <div class="m-hero-grid">
        <button type="button" class="m-hero" data-metric="calories_kcal">
          <div>
            <span class="m-hero-label">Calorie · ${relativeDay(selectedDate)}</span>
            <span class="m-hero-value">${log.calories_kcal ? num(log.calories_kcal, 0) : '0'} <span class="m-hero-unit">kcal</span></span>
          </div>
          <div>
            <span class="m-hero-foot">Target ${targets.calories} kcal (${kcalPct}%)</span>
            <span class="m-progress"><span style="width:${kcalPct}%"></span></span>
          </div>
        </button>

        <button type="button" class="m-hero m-light" id="body-add-meal-hero">
          <div>
            <span class="m-hero-label">Pasto veloce</span>
            <span class="m-hero-value" style="font-size:21px;">+ Pasto</span>
          </div>
          <span class="m-hero-foot">Alimenti o kcal/macro</span>
        </button>
      </div>

      <section class="m-section">
        <div class="m-section-head">
          <h2>Macro di giornata</h2>
          <button type="button" class="m-link" id="body-add-meal">+ Aggiungi pasto</button>
        </div>
        <div class="m-stat-grid" style="grid-template-columns:repeat(2,minmax(0,1fr));">
          ${NUTRITION_KEYS.map(key => metricCell(key, log, targetByMetric)).join('')}
        </div>
      </section>`;
  } else {
    const visibleExercises = ranked.filter(x => showRecoveryExercises || x.dayEntry || x.rec.status !== 'recovery');
    const doneCount = ranked.filter(x => x.dayEntry).length;
    const readyList = visibleExercises.filter(x => x.dayEntry || x.rec.status !== 'recovery');
    const recoveryList = visibleExercises.filter(x => !x.dayEntry && x.rec.status === 'recovery');

    const renderExerciseRow = ({ col, rec, dayEntry }) => {
      const tag = dayEntry
        ? { cls: 'green', text: selectedDate === today ? 'Fatto' : 'Svolto' }
        : (STATUS_TAG[rec.status] || STATUS_TAG.overdue);
      const sub = dayEntry
        ? dayEntry.raw_notation
        : rec.lastTrainedDate
          ? `${relativeDay(rec.lastTrainedDate)}${rec.daysSinceLast > 1 ? ` · ${rec.daysSinceLast}g fa` : ''}`
          : '';
      const dotCls = dayEntry || rec.status === 'optimal' ? 'is-green' : rec.status === 'recovery' ? 'is-blue' : 'is-amber';
      return `
        <button type="button" class="m-row m-ex-row" data-col="${esc(col.id)}">
          <span class="m-status-dot ${dotCls}" aria-hidden="true"></span>
          <span class="m-row-main">
            <span class="m-row-title">${esc(col.name)}</span>
            ${sub ? `<span class="m-row-sub">${esc(sub)}</span>` : ''}
          </span>
          <span class="m-row-end"><span class="m-tag ${tag.cls}">${tag.text}</span></span>
        </button>`;
    };

    sectionHtml = `
      <section class="m-section">
        <div class="m-section-head">
          <h2>Pronti oggi · ${doneCount}/${columns.length}</h2>
          <button type="button" class="m-link" id="wk-manage-cols">Modifica colonne</button>
        </div>
        <div class="m-list">
          ${readyList.length ? readyList.map(renderExerciseRow).join('') : '<div class="m-empty">Tutti i gruppi sono in recupero.</div>'}
        </div>
      </section>

      ${recoveryList.length ? `
        <section class="m-section">
          <div class="m-section-head">
            <h2>In recupero</h2>
          </div>
          <div class="m-list m-list-muted">
            ${recoveryList.map(renderExerciseRow).join('')}
          </div>
        </section>` : ''}`;
  }

  container.innerHTML = `
    ${header({
      title: SUBTAB_TITLES[activeSubTab] || 'Corpo',
      subtitle: `${longDate(selectedDate).replace(/^./, c => c.toUpperCase())}`,
      back: ctx.canGoBack,
      initial: ctx.initial,
      right: headerRight,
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

      ${sectionHtml}
    </div>`;

  const onChange = () => ctx.refresh();
  const openLog = () => openDailyLogSheet({ date: selectedDate, onChange });
  const openMeal = () => openMobileMealSheet({ date: selectedDate, onChange });

  container.querySelector('#body-log')?.addEventListener('click', openLog);
  container.querySelector('#body-settings')?.addEventListener('click', () => {
    hapticLight();
    if (activeSubTab === 'biometrics') {
      const logNow = store.getAll('body_daily_logs').find(l => l.date === selectedDate) || {};
      openSheet({
        title: 'Impostazioni Biometrie',
        body: `
          <label class="m-switch-row m-field" for="bio-set-rest">
            <span>
              <span class="m-switch-title">Giorno di riposo attivo (${esc(relativeDay(selectedDate))})</span>
              <span class="m-hint">Contrassegna questa giornata come riposo nel diario corpo.</span>
            </span>
            <input type="checkbox" class="m-ios-switch" id="bio-set-rest" ${logNow.is_rest_day ? 'checked' : ''} />
          </label>
          <div class="m-field m-mt-2">
            <button type="button" class="m-btn m-btn-block m-mb-2" id="bio-load-history">${mi('refresh', 18)} Carica tutto lo storico cloud</button>
            <button type="button" class="m-btn m-btn-block" id="bio-open-profile">${mi('user', 18)} Modifica target calorie & macro</button>
          </div>`,
        footer: '<button type="button" class="m-btn m-btn-primary" id="bio-set-save">Salva</button>',
        onMount(el, close) {
          el.querySelector('#bio-load-history')?.addEventListener('click', async (ev) => {
            ev.currentTarget.disabled = true;
            try {
              await cloud.loadAllBodyHistory();
              hapticSuccess();
              showToast('Storico completo corpo caricato.', 'success', 2600);
              onChange();
            } catch (err) {
              showToast(err?.message || 'Impossibile caricare lo storico.', 'error', 3500);
            } finally {
              ev.currentTarget.disabled = false;
            }
          });
          el.querySelector('#bio-open-profile')?.addEventListener('click', () => {
            close();
            ctx.navigate('profile');
          });
          el.querySelector('#bio-set-save').addEventListener('click', () => {
            store.upsertBodyDailyLog({ date: selectedDate, is_rest_day: Boolean(el.querySelector('#bio-set-rest').checked) });
            hapticSuccess();
            close();
            onChange();
          });
        },
      });
    } else {
      openSheet({
        title: 'Impostazioni Allenamento',
        body: `
          <label class="m-switch-row m-field" for="wk-set-rec">
            <span>
              <span class="m-switch-title">Mostra esercizi in recupero</span>
              <span class="m-hint">Nascondi gli esercizi allenati nelle ultime 48h per focalizzarti solo sui gruppi pronti.</span>
            </span>
            <input type="checkbox" class="m-ios-switch" id="wk-set-rec" ${showRecoveryExercises ? 'checked' : ''} />
          </label>
          <div class="m-field m-mt-2">
            <button type="button" class="m-btn m-btn-block m-mb-2" id="wk-open-cols">${mi('settings', 18)} Modifica colonne esercizi</button>
            <button type="button" class="m-btn m-btn-block" id="wk-load-history">${mi('refresh', 18)} Carica tutto lo storico allenamenti</button>
          </div>`,
        footer: '<button type="button" class="m-btn m-btn-primary" id="wk-set-save">Applica</button>',
        onMount(el, close) {
          el.querySelector('#wk-open-cols')?.addEventListener('click', () => {
            close();
            setTimeout(() => openColumnsManagerSheet(onChange), 80);
          });
          el.querySelector('#wk-load-history')?.addEventListener('click', async (ev) => {
            ev.currentTarget.disabled = true;
            try {
              await cloud.loadAllBodyHistory();
              hapticSuccess();
              showToast('Storico completo allenamenti caricato.', 'success', 2600);
              onChange();
            } catch (err) {
              showToast(err?.message || 'Impossibile caricare lo storico.', 'error', 3500);
            } finally {
              ev.currentTarget.disabled = false;
            }
          });
          el.querySelector('#wk-set-save').addEventListener('click', () => {
            showRecoveryExercises = Boolean(el.querySelector('#wk-set-rec').checked);
            hapticSuccess();
            close();
            onChange();
          });
        },
      });
    }
  });
  container.querySelector('#wk-manage-cols')?.addEventListener('click', () => openColumnsManagerSheet(onChange));
  container.querySelector('#body-log-link')?.addEventListener('click', openLog);
  container.querySelector('#body-add-meal')?.addEventListener('click', openMeal);
  container.querySelector('#body-add-meal-top')?.addEventListener('click', openMeal);
  container.querySelector('#body-add-meal-hero')?.addEventListener('click', openMeal);

  container.querySelectorAll('[data-day-shift]').forEach(b => b.addEventListener('click', () => {
    const next = addDays(selectedDate, Number(b.dataset.dayShift));
    if (next <= today) {
      hapticLight();
      selectedDate = next;
      ctx.refresh();
    }
  }));
  container.querySelector('#body-today')?.addEventListener('click', () => {
    hapticLight();
    selectedDate = today;
    ctx.refresh();
  });
  container.querySelectorAll('[data-metric]').forEach(b => b.addEventListener('click', () => openMetricSheet(b.dataset.metric, { date: selectedDate, onChange })));
  container.querySelectorAll('[data-col]').forEach(b => b.addEventListener('click', () => {
    const col = columns.find(c => c.id === b.dataset.col);
    if (col) openWorkoutSheet(col, { date: selectedDate, onChange });
  }));
}
