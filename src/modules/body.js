// src/modules/body.js
// Sezione "Body" — Matrice Diario Intelligente (Spreadsheet-grade sticky headers), Biometria, Kcal & Macronutrienti,
// Semaforo Frequenza 2-3 Giorni, Varianti a Parole Complete, Dettagli RPE e Integrazione Second Brain.

import { showToast } from '../utils/toast.js';
import { openBodyMealPickerModal } from './body-meal-picker.js';
import { renderNutritionDesktop } from './nutrition.js';
import { store } from '../services/store.js';
import { cloud } from '../services/cloud.js';
import {
  parseWorkoutNotation,
  calculateColumnRecoveryStatus,
  calculateBodyTrends,
} from '../utils/body-parser.js';
import { analyzeBodyWithSecondBrain, ingestKnowledge } from '../services/brain.js';
import {
  listCollectionLogsByDate,
  updateCollectionLog,
  deleteCollectionLog,
} from '../services/collections.js';
import { icon } from '../utils/icons.js';
import { mountBodyRecoveryCore3D } from '../utils/three-scenes.js';

let activeSubView = 'matrix'; // 'matrix' | 'progressions'
let activeBody3DInstance = null;
let selectedProgressionColumnId = null;
let selectedProgressionVariant = 'all';
let daysWindowLimit = 14;
let brainInsightReport = null;

const FEELING_META = {
  ottimo: { label: 'Ottimo / Esplosivo', badge: 'badge-green', short: 'Ottimo' },
  buono: { label: 'Buono', badge: 'badge-blue', short: 'Buono' },
  normale: { label: 'Normale', badge: 'badge-gray', short: 'Normale' },
  faticoso: { label: 'Faticoso / Pesante', badge: 'badge-yellow', short: 'Faticoso' },
  dolore_fastidio: { label: 'Fastidio / Tensione', badge: 'badge-red', short: 'Fastidio' },
};

const esc = (v) => String(v ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');

export function renderBody(container, router) {
  const columns = store.getBodyColumns();
  const dailyLogs = store.getAll('body_daily_logs');
  const workoutEntries = store.getAll('body_workout_entries');
  const nutritionTargets = store.getUserProfile().nutrition_targets;

  if (!selectedProgressionColumnId && columns.length > 0) {
    selectedProgressionColumnId = columns[0].id;
  }

  const trends = calculateBodyTrends(dailyLogs, workoutEntries, columns);
  const recoveryByCol = {};
  const recommendedTodayCols = [];

  for (const col of columns) {
    const rec = calculateColumnRecoveryStatus(col.id, workoutEntries, col.target_frequency_days || 3);
    recoveryByCol[col.id] = rec;
    if (rec.isRecommendedToday) {
      recommendedTodayCols.push({ col, rec });
    }
  }

  const matrixDates = buildMatrixDateRows(dailyLogs, workoutEntries, daysWindowLimit);

  container.innerHTML = `
    <details class="ux-guide-callout">
      <summary>
        <span>${icon('info', 14)} <span>Come funziona la Matrice Diario Intelligente & Notazione Rapida</span></span>
        <span class="badge badge-gray mono">Frequenza 2-3gg • Parole Complete</span>
      </summary>
      <div class="callout-body">
        La <strong>Matrice Diario</strong> unisce la rapidità del quaderno a colonne con il calcolo automatico dei volumi:
        digita le serie in formato compatto (es. <code class="code-inline">20(10,10,10,10)</code> per 4 serie da 10 con 20 kg) e usa i pulsanti rapidi per aggiungere varianti a <strong>parole complete</strong> (<em>Presa Larga</em>, <em>Anelli</em>, <em>Pseudo Planche</em>, <em>Singolo Arto</em>). Il badge su ogni colonna indica i gruppi muscolari pronti nella finestra di <strong>2-3 giorni</strong>.
      </div>
    </details>

    <!-- 1. Dashboard Biometrica Sintetica -->
    <div class="kpi-grid">
      <div class="kpi-card">
        <div class="kpi-label">${icon('scale', 13)} <span>Peso Medio 7gg</span></div>
        <div class="cluster-sm mt-1">
          <div class="kpi-value">
            ${trends.avgWeight7d !== null ? `${trends.avgWeight7d} kg` : '—'}
          </div>
          ${trends.weightDelta7d !== 0 ? `
            <span class="badge badge-sm mono ${trends.weightDelta7d > 0 ? 'badge-blue' : 'badge-green'}">
              ${trends.weightDelta7d > 0 ? `+${trends.weightDelta7d}` : trends.weightDelta7d} kg
            </span>
          ` : ''}
        </div>
        <div class="kpi-sub">Media mobile anti-oscillazione idrica</div>
      </div>

      <div class="kpi-card">
        <div class="kpi-label">${icon('moon', 13)} <span>Media Sonno (7gg)</span></div>
        <div class="kpi-value purple">
          ${trends.avgSleep7d !== null ? `${trends.avgSleep7d} h` : '—'}
        </div>
        <div class="kpi-sub">
          ${trends.avgSleep7d && trends.avgSleep7d >= 7.5 ? 'Recupero neurale ottimale' : 'Target consigliato: 7.5 - 8.0 h'}
        </div>
      </div>

      <div class="kpi-card">
        <div class="kpi-label">${icon('flame', 13)} <span>Media Kcal & Macro (7gg)</span></div>
        <div class="kpi-value positive">
          ${trends.avgCalories7d !== null ? `${trends.avgCalories7d} kcal` : '—'}
          <span class="text-xs text-tertiary mono" style="font-weight:500;">/ ${nutritionTargets.calories}</span>
        </div>
        <div class="cluster-xs mt-1 mono">
          <span class="badge badge-blue badge-sm" title="Target proteine: ${nutritionTargets.protein}g">P: ${trends.avgProtein7d ?? '—'}/${nutritionTargets.protein}g</span>
          <span class="badge badge-yellow badge-sm" title="Target carboidrati: ${nutritionTargets.carbs}g">C: ${trends.avgCarbs7d ?? '—'}/${nutritionTargets.carbs}g</span>
          <span class="badge badge-gray badge-sm" title="Target grassi: ${nutritionTargets.fat}g">G: ${trends.avgFat7d ?? '—'}/${nutritionTargets.fat}g</span>
        </div>
      </div>

      <div class="kpi-card body-recovery-card">
        <div id="body-recovery-3d-canvas" class="body-recovery-canvas" title="Stato Recupero Muscolare — Clicca su un satellite per registrare"></div>
        <div class="min-w-0 flex-1">
          <div class="kpi-label">${icon('target', 12)} <span>Target 2-3gg Oggi</span></div>
          <div class="cluster-xs mt-2">
            ${recommendedTodayCols.length === 0 ? `
              <span class="text-xs text-success font-semibold">Tutti i gruppi in recupero attivo</span>
            ` : recommendedTodayCols.slice(0, 4).map(({ col, rec }) => `
              <button
                type="button"
                class="badge ${rec.badgeClass} badge-sm row-click quick-train-recommended-btn"
                data-col="${esc(col.id)}"
                title="${esc(rec.label)} — Clicca per registrare sessione oggi"
              >
                ${esc(col.name)} (<span class="mono">${rec.daysSinceLast !== null ? `${rec.daysSinceLast}gg` : 'Nuovo'}</span>)
              </button>
            `).join('')}
          </div>
        </div>
      </div>
    </div>

    <!-- 2. Barra Comandi & Segmented Control -->
    <div class="row-between mb-4">
      <div class="segmented-tabs" role="tablist" aria-label="Viste Body">
        <button
          type="button"
          class="segmented-tab-btn body-view-switch-btn ${activeSubView === 'matrix' ? 'active' : ''}"
          data-view="matrix"
        >
          ${icon('body', 14)}
          <span>Matrice Diario Intelligente</span>
        </button>
        <button
          type="button"
          class="segmented-tab-btn body-view-switch-btn ${activeSubView === 'nutrition' ? 'active' : ''}"
          data-view="nutrition"
        >
          ${icon('flame', 14)}
          <span>Nutrizione</span>
        </button>
        <button
          type="button"
          class="segmented-tab-btn body-view-switch-btn ${activeSubView === 'progressions' ? 'active' : ''}"
          data-view="progressions"
        >
          ${icon('reports', 14)}
          <span>Progressioni & Record</span>
        </button>
      </div>

      <div class="cluster-sm">
        <button type="button" id="body-log-today-btn" class="btn btn-sm btn-primary">
          ${icon('plus', 13)}
          <span>Registra Oggi</span>
        </button>
        <button type="button" id="body-add-meal-btn" class="btn btn-sm btn-secondary">
          ${icon('plus', 13)}
          <span>Aggiungi Pasto</span>
        </button>
        <button type="button" id="body-manage-cols-btn" class="btn btn-sm btn-secondary">
          ${icon('sliders', 14)}
          <span>Colonne & Varianti</span>
        </button>
        ${dailyLogs.length === 0 && workoutEntries.length === 0 ? `
          <button type="button" id="body-seed-demo-btn" class="btn btn-sm btn-secondary" title="Carica giorni di esempio">
            Carica Esempio Diario
          </button>
        ` : ''}
      </div>
    </div>

    ${brainInsightReport ? `<div class="mb-4">${renderBrainInsightBox(brainInsightReport)}</div>` : ''}

    <!-- 3. Contenuto Principale -->
    <div id="body-main-view-container">
      ${activeSubView === 'matrix'
        ? renderMatrixDiaryView(matrixDates, columns, dailyLogs, workoutEntries, recoveryByCol, trends)
        : activeSubView === 'nutrition'
          ? '<div class="card"><div class="text-sm text-secondary">Caricamento Nutrizione…</div></div>'
          : renderProgressionsView(columns, workoutEntries, trends)}
    </div>

    <div id="body-modal-container"></div>
  `;

  bindBodyEvents(container, router, columns);
  if (activeSubView === 'nutrition') {
    const host = container.querySelector('#body-main-view-container');
    if (host) renderNutritionDesktop(host);
  }
}

function renderBrainInsightBox(report) {
  return `
    <div class="callout-box callout-ai">
      <div class="row-between mb-2">
        <div class="cluster-sm font-semibold text-base text-ai">
          ${icon('brain', 15)}
          <span>Report Cognitivo Second Brain (Sonno • Nutrizione • Progressioni)</span>
        </div>
        <div class="cluster-sm">
          <button type="button" id="save-body-insight-to-brain-btn" class="btn btn-sm btn-primary">
            Salva nel Second Brain
          </button>
          <button type="button" id="close-body-insight-btn" class="btn btn-sm btn-secondary btn-icon" aria-label="Chiudi report">${icon('close', 13)}</button>
        </div>
      </div>
      <div class="stack-xs">
        ${report.insights.map(line => `
          <div class="surface-box-white text-sm text-primary">
            ${line
              .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
              .replace(/`(.+?)`/g, '<code class="code-inline">$1</code>')}
          </div>
        `).join('')}
      </div>
    </div>
  `;
}

function renderMatrixDiaryView(matrixDates, columns, dailyLogs, workoutEntries, recoveryByCol, trends) {
  const logsByDate = new Map(dailyLogs.map(l => [String(l.date).split('T')[0], l]));
  const entriesByDateCol = new Map();
  workoutEntries.forEach(e => {
    const d = String(e.date).split('T')[0];
    entriesByDateCol.set(`${d}::${e.column_id}`, e);
  });

  const movingAvgByDate = new Map(
    (trends.weightMovingAverageSeries || []).map(item => [item.date, item.movingAvg7d])
  );

  const todayIso = new Date().toISOString().split('T')[0];

  return `
    <div class="card card-flush">
      <div class="body-matrix-bar">
        <div>
          <span class="font-semibold text-md text-primary">Matrice Diario Quotidiano</span>
          <span class="text-sm text-tertiary"> — Clicca una cella per inserire serie, varianti e note RPE.</span>
        </div>
        <div class="cluster-sm">
          <label class="text-sm text-secondary" for="body-days-window-select">Finestra:</label>
          <select id="body-days-window-select" class="form-select w-auto">
            <option value="7" ${daysWindowLimit === 7 ? 'selected' : ''}>Ultimi 7 giorni</option>
            <option value="14" ${daysWindowLimit === 14 ? 'selected' : ''}>Ultimi 14 giorni</option>
            <option value="30" ${daysWindowLimit === 30 ? 'selected' : ''}>Ultimi 30 giorni</option>
            <option value="90" ${daysWindowLimit === 90 ? 'selected' : ''}>Ultimi 90 giorni</option>
            <option value="3650" ${daysWindowLimit === 3650 ? 'selected' : ''}>Tutto lo storico</option>
          </select>
        </div>
      </div>

      <div class="body-matrix-scroll">
        <table class="data-table body-matrix-table">
          <thead>
            <tr>
              <th class="sticky-corner">DATA</th>
              <th class="bio-col-sleep">SONNO</th>
              <th class="bio-col-macro">KCAL & MACRO</th>
              <th class="bio-col-weight">PESO</th>
              <th class="bio-col-steps">PASSI</th>
              ${columns.map(col => {
                const rec = recoveryByCol[col.id];
                return `
                  <th class="exercise-col-th">
                    <div class="stack-xs">
                      <div
                        class="matrix-col-header-link"
                        data-col="${esc(col.id)}"
                        title="Apri storico e progressioni di ${esc(col.name)}"
                      >
                        <span>${esc(col.name)}</span>
                        <span class="text-accent">${icon('external', 11)}</span>
                      </div>
                      <div>
                        <span class="badge ${rec.badgeClass} badge-sm">${esc(rec.shortBadge)}</span>
                      </div>
                    </div>
                  </th>
                `;
              }).join('')}
            </tr>
          </thead>
          <tbody>
            ${matrixDates.map(dateStr => {
              const log = logsByDate.get(dateStr);
              const isToday = dateStr === todayIso;
              const isRest = Boolean(log?.is_rest_day);
              const movAvg = movingAvgByDate.get(dateStr);

              return `
                <tr class="${isToday ? 'is-today-row' : (isRest ? 'is-rest-row' : '')}">
                  <td
                    class="matrix-bio-cell sticky-date-cell mono"
                    data-date="${dateStr}"
                    title="Modifica Biometria, Sonno e Kcal del ${dateStr}"
                  >
                    <div>${formatShortItalianDate(dateStr)}</div>
                    ${isToday ? '<span class="badge badge-blue badge-sm mt-1">OGGI</span>' : ''}
                    ${isRest ? '<span class="badge badge-gray badge-sm mt-1">Riposo</span>' : ''}
                  </td>

                  <td class="matrix-bio-cell text-center mono" data-date="${dateStr}">
                    ${log?.sleep_hours ? `
                      <span class="font-semibold ${Number(log.sleep_hours) >= 7.5 ? 'text-success' : 'text-primary'}">
                        ${log.sleep_hours}h
                      </span>
                    ` : '<span class="text-tertiary">—</span>'}
                  </td>

                  <td class="matrix-bio-cell mono" data-date="${dateStr}">
                    ${log?.calories_kcal || log?.protein_g ? `
                      <div class="font-semibold text-primary">${log.calories_kcal ? `${log.calories_kcal} kcal` : ''}</div>
                      ${(log.protein_g || log.carbs_g || log.fat_g) ? `
                        <div class="text-xs text-tertiary">
                          P:${log.protein_g || 0}g • C:${log.carbs_g || 0}g • G:${log.fat_g || 0}g
                        </div>
                      ` : ''}
                    ` : '<span class="text-xs text-tertiary">+ Kcal</span>'}
                  </td>

                  <td class="matrix-bio-cell bio-weight-cell mono" data-date="${dateStr}">
                    ${log?.body_weight_kg ? `
                      <div class="font-bold text-primary">${Number(log.body_weight_kg).toFixed(1)} kg</div>
                      ${movAvg ? `<div class="text-xs text-tertiary">avg7: ${movAvg}</div>` : ''}
                    ` : '<span class="text-tertiary">—</span>'}
                  </td>

                  <td class="matrix-bio-cell bio-steps-cell mono" data-date="${dateStr}">
                    ${log?.steps != null ? `
                      <span class="font-semibold text-primary">${Number(log.steps).toLocaleString('it-IT')}</span>
                    ` : '<span class="text-tertiary">—</span>'}
                  </td>

                  ${columns.map(col => {
                    const entry = entriesByDateCol.get(`${dateStr}::${col.id}`);
                    return renderMatrixWorkoutCell(dateStr, col, entry);
                  }).join('')}
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

function renderMatrixWorkoutCell(dateStr, col, entry) {
  if (!entry || !entry.raw_notation) {
    return `
      <td
        class="matrix-workout-cell is-empty"
        data-date="${dateStr}"
        data-col="${esc(col.id)}"
        title="Inserisci ${esc(col.name)} (${dateStr})"
      >+</td>
    `;
  }

  const blocks = Array.isArray(entry.parsed_blocks) && entry.parsed_blocks.length > 0
    ? entry.parsed_blocks
    : parseWorkoutNotation(entry.raw_notation, col.category).blocks;

  const feelingMeta = FEELING_META[entry.feeling] || null;

  return `
    <td
      class="matrix-workout-cell is-filled"
      data-date="${dateStr}"
      data-col="${esc(col.id)}"
      title="Clicca per modificare o vedere i dettagli completi"
    >
      <div class="stack-xs">
        ${blocks.map(b => {
          if (b.type === 'cardio') {
            return `<div class="text-sm font-semibold text-accent">${esc(b.display_label)}</div>`;
          }
          return `
            <div>
              ${((b.variant_name && b.variant_name !== 'Standard') || b.unilateral) ? `
                <div class="cluster-xs mb-2">
                  ${b.variant_name && b.variant_name !== 'Standard' ? `
                    <span class="badge badge-purple badge-sm">${esc(b.variant_name)}</span>
                  ` : ''}
                  ${b.unilateral ? `
                    <span class="badge badge-yellow badge-sm">Singolo Arto</span>
                  ` : ''}
                </div>
              ` : ''}

              <div class="mono text-sm text-primary">
                ${b.load_kg > 0 ? `<strong class="text-success">${b.load_kg}kg</strong> ` : ''}<span>(${(b.sets || []).join(',')})</span>
              </div>
            </div>
          `;
        }).join('<div class="workout-block-sep"></div>')}

        ${(entry.rpe || entry.rest_seconds || entry.detailed_notes || entry.feeling === 'dolore_fastidio') ? `
          <div class="cluster-xs mono text-xs text-tertiary">
            ${entry.rpe ? `<span class="badge badge-gray badge-sm">RPE ${entry.rpe}</span>` : ''}
            ${entry.rest_seconds ? `<span>${entry.rest_seconds}s</span>` : ''}
            ${feelingMeta && entry.feeling === 'dolore_fastidio' ? `<span class="badge badge-red badge-sm">${feelingMeta.short}</span>` : ''}
            ${entry.detailed_notes ? `<span class="text-accent" title="${esc(entry.detailed_notes)}">nota</span>` : ''}
          </div>
        ` : ''}
      </div>
    </td>
  `;
}

function renderProgressionsView(columns, workoutEntries, trends) {
  const activeCol = columns.find(c => c.id === selectedProgressionColumnId) || columns[0];
  if (!activeCol) {
    return `<div class="card empty-state">Nessuna colonna esercizio configurata.</div>`;
  }

  const colProg = trends.exerciseProgressions[activeCol.id] || {
    sessions_count: 0,
    max_load_kg: 0,
    max_total_reps: 0,
    max_single_set_reps: 0,
    max_tonnage_kg: 0,
    history: [],
  };

  const filteredHistory = colProg.history.filter(item => {
    if (selectedProgressionVariant === 'all') return true;
    if (selectedProgressionVariant === 'Singolo Arto') {
      return item.blocks.some(b => b.unilateral);
    }
    return item.blocks.some(b => (b.variant_name || 'Standard') === selectedProgressionVariant);
  });

  const allVariantsUsed = Array.from(
    new Set([
      ...(activeCol.available_variants || ['Standard']),
      ...colProg.history.flatMap(h => h.blocks.map(b => b.variant_name || 'Standard')),
    ])
  );

  return `
    <div class="card filter-bar-card">
      <div class="row-between">
        <div class="cluster-sm">
          ${columns.map(c => `
            <button
              type="button"
              class="btn btn-sm ${c.id === activeCol.id ? 'btn-primary' : 'btn-secondary'} prog-col-select-btn"
              data-col="${esc(c.id)}"
            >
              ${esc(c.name)}
            </button>
          `).join('')}
        </div>

        <div class="cluster-sm">
          <label class="text-sm font-medium text-secondary" for="prog-variant-filter">Variante:</label>
          <select id="prog-variant-filter" class="form-select w-auto">
            <option value="all" ${selectedProgressionVariant === 'all' ? 'selected' : ''}>Tutte le varianti</option>
            <option value="Singolo Arto" ${selectedProgressionVariant === 'Singolo Arto' ? 'selected' : ''}>Solo Singolo Arto</option>
            ${allVariantsUsed.map(v => `
              <option value="${esc(v)}" ${selectedProgressionVariant === v ? 'selected' : ''}>${esc(v)}</option>
            `).join('')}
          </select>
        </div>
      </div>
    </div>

    <div class="kpi-grid">
      <div class="kpi-card">
        <div class="kpi-label">Massimo Sovraccarico</div>
        <div class="kpi-value positive">${colProg.max_load_kg} kg</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Miglior Serie Singola</div>
        <div class="kpi-value accent">${colProg.max_single_set_reps} rep</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Volume Max Sessione</div>
        <div class="kpi-value purple">${colProg.max_total_reps} rep</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Sessioni Registrate</div>
        <div class="kpi-value">${colProg.sessions_count}</div>
      </div>
    </div>

    <div class="card">
      <div class="card-header">
        <div class="card-title">
          ${icon('activity', 16)}
          <span>Evoluzione Storica • ${esc(activeCol.name)}</span>
          <span class="badge badge-gray mono">${filteredHistory.length} sessioni</span>
        </div>
      </div>

      ${filteredHistory.length === 0 ? `
        <div class="empty-state">
          Nessuna sessione registrata per <strong>${esc(activeCol.name)}</strong> con il filtro selezionato.
        </div>
      ` : `
        <div class="stack-sm">
          ${[...filteredHistory].reverse().map(sess => {
            const fMeta = FEELING_META[sess.feeling] || FEELING_META.buono;
            return `
              <div class="list-row list-row-interactive prog-session-row" data-date="${sess.date}" data-col="${esc(activeCol.id)}" title="Clicca per aprire e modificare questa sessione">
                <div class="min-w-0 flex-1">
                  <div class="cluster-sm">
                    <span class="font-semibold text-base text-primary mono">${formatShortItalianDate(sess.date)} (${sess.date})</span>
                    ${sess.blocks.map(b => `<span class="badge badge-blue mono">${esc(b.display_label)}</span>`).join('')}
                  </div>
                  ${sess.detailed_notes ? `
                    <div class="text-sm text-secondary italic mt-1">${esc(sess.detailed_notes)}</div>
                  ` : ''}
                </div>

                <div class="cluster-sm">
                  <span class="badge badge-gray mono">${sess.total_sets} serie • ${sess.total_reps} rep</span>
                  ${sess.rpe ? `<span class="badge badge-yellow mono">RPE ${sess.rpe}</span>` : ''}
                  ${sess.rest_seconds ? `<span class="badge badge-gray mono">${sess.rest_seconds}s</span>` : ''}
                  <span class="badge ${fMeta.badge}">${fMeta.short}</span>
                </div>
              </div>
            `;
          }).join('')}
        </div>
      `}
    </div>
  `;
}

export function openWorkoutCellModal(dateStr, col, existingEntry, parentContainer, router) {
  const modalContainer = parentContainer.querySelector('#body-modal-container') || document.body;
  const variants = Array.isArray(col.available_variants) && col.available_variants.length > 0
    ? col.available_variants
    : ['Standard'];

  const allColEntries = store.getAll('body_workout_entries')
    .filter(e => e.column_id === col.id && e.date !== dateStr && e.raw_notation)
    .sort((a, b) => String(b.date).localeCompare(String(a.date)));
  const previousSession = allColEntries[0] || null;

  const modalHtml = `
    <div class="modal-overlay" id="body-cell-modal-overlay">
      <div class="modal-dialog">
        <div class="modal-header">
          <div>
            <div class="modal-title">${esc(col.name)} — ${formatShortItalianDate(dateStr)}</div>
            <div class="modal-subtitle">
              ${previousSession ? `Ultima sessione (<span class="mono">${previousSession.date}</span>): <strong class="mono text-secondary">${esc(previousSession.raw_notation)}</strong>` : 'Prima sessione registrata per questa colonna'}
            </div>
          </div>
          <button type="button" class="btn btn-sm btn-secondary btn-icon" id="close-cell-modal-btn" aria-label="Chiudi">${icon('close', 14)}</button>
        </div>

        <form id="body-cell-form">
          <div class="modal-body">
            <div class="mb-3">
              <label class="form-label">1. Scegli Variante a Parole Complete (aggiunge alla notazione)</label>
              <div class="cluster-sm mb-2">
                ${variants.map(v => `
                  <button
                    type="button"
                    class="btn btn-sm btn-secondary variant-chip-btn"
                    data-variant="${esc(v)}"
                  >
                    ${esc(v)}
                  </button>
                `).join('')}
              </div>

              <label class="unilateral-toggle-pill">
                <input type="checkbox" id="cell-unilateral-toggle" />
                <span>Modalità Singolo Arto / Monopodalico</span>
              </label>
            </div>

            <div class="form-group">
              <label class="form-label" for="cell-raw-notation">
                2. Notazione Serie & Carico *
                <span class="text-tertiary font-medium">
                  (es. <code class="code-inline">20(10,10,10,10)</code> oppure <code class="code-inline">Presa Larga (15,15)</code>)
                </span>
              </label>
              <input
                type="text"
                id="cell-raw-notation"
                class="form-input mono font-bold text-md"
                placeholder="${col.category === 'cardio' ? 'es. 1h Basket oppure 30 min Plio Jump' : 'es. 20(10,10,10,10) + Presa Larga (15,15)'}"
                value="${esc(existingEntry?.raw_notation || '')}"
              />
            </div>

            <div id="cell-live-preview" class="callout-box callout-success mb-3">
              Digita la notazione per vedere l'interpretazione in tempo reale...
            </div>

            <div class="surface-box">
              <div class="font-semibold text-sm text-primary mb-2">Dettagli Tecnici & Sensazioni</div>

              <div class="form-row">
                <div class="form-group flex-1">
                  <label class="form-label" for="cell-rpe">RPE / Intensità (1-10)</label>
                  <input type="number" id="cell-rpe" class="form-input mono" step="0.5" min="1" max="10" placeholder="es. 8.5" value="${existingEntry?.rpe || ''}" />
                </div>

                <div class="form-group flex-1">
                  <label class="form-label" for="cell-rest">Recupero tra le serie (sec)</label>
                  <input type="number" id="cell-rest" class="form-input mono" step="15" placeholder="es. 120" value="${existingEntry?.rest_seconds || ''}" />
                </div>

                <div class="form-group flex-1">
                  <label class="form-label" for="cell-feeling">Sensazione Muscolare</label>
                  <select id="cell-feeling" class="form-select">
                    ${Object.entries(FEELING_META).map(([k, v]) => `
                      <option value="${k}" ${(existingEntry?.feeling || 'buono') === k ? 'selected' : ''}>${v.label}</option>
                    `).join('')}
                  </select>
                </div>
              </div>

              <div class="form-group form-group-last">
                <label class="form-label" for="cell-notes">Note Tecniche / Controllo / Articolazioni</label>
                <input
                  type="text"
                  id="cell-notes"
                  class="form-input"
                  placeholder="es. Ottima esplosività, fermo 1s in basso, nessun fastidio..."
                  value="${esc(existingEntry?.detailed_notes || '')}"
                />
              </div>
            </div>
          </div>

          <div class="modal-footer modal-footer-split">
            <div>
              ${existingEntry ? `
                <button type="button" id="delete-cell-entry-btn" class="btn btn-danger">${icon('trash', 14)} <span>Svuota Cella</span></button>
              ` : ''}
            </div>
            <div class="cluster-sm">
              <button type="button" class="btn btn-secondary" id="cancel-cell-modal-btn">Annulla</button>
              <button type="submit" class="btn btn-primary">Salva nella Matrice</button>
            </div>
          </div>
        </form>
      </div>
    </div>
  `;

  const div = document.createElement('div');
  div.innerHTML = modalHtml;
  modalContainer.appendChild(div);

  const overlay = div.querySelector('#body-cell-modal-overlay');
  const rawInput = div.querySelector('#cell-raw-notation');
  const previewBox = div.querySelector('#cell-live-preview');
  const uniToggle = div.querySelector('#cell-unilateral-toggle');

  const updatePreview = () => {
    const val = rawInput.value.trim();
    if (!val) {
      previewBox.innerHTML = 'Nessuna serie inserita.';
      return;
    }
    const parsed = parseWorkoutNotation(val, col.category);
    uniToggle.checked = parsed.has_unilateral;
    previewBox.innerHTML = `
      <div><strong>Interpretazione Parser:</strong> ${esc(parsed.summary_label || val)}</div>
      <div class="text-xs mt-1 mono">
        Serie: <strong>${parsed.total_sets}</strong> •
        Ripetizioni: <strong>${parsed.total_reps}</strong> •
        Carico max: <strong>${parsed.max_load_kg} kg</strong>
        ${parsed.tonnage_kg > 0 ? ` • Tonnellaggio: <strong>${parsed.tonnage_kg} kg</strong>` : ''}
        ${parsed.has_unilateral ? ' • <span class="badge badge-yellow badge-sm">Singolo Arto</span>' : ''}
      </div>
    `;
  };

  updatePreview();
  rawInput.addEventListener('input', updatePreview);

  div.querySelectorAll('.variant-chip-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const vName = btn.getAttribute('data-variant');
      const cur = rawInput.value.trim();
      if (!cur) {
        rawInput.value = vName === 'Standard' ? '(10,10,10)' : `${vName} (10,10,10)`;
      } else if (!cur.toLowerCase().includes(vName.toLowerCase())) {
        rawInput.value = `${cur} + ${vName === 'Standard' ? '(10,10,10)' : `${vName} (10,10,10)`}`;
      }
      rawInput.focus();
      updatePreview();
    });
  });

  uniToggle.addEventListener('change', () => {
    const cur = rawInput.value.trim();
    if (uniToggle.checked) {
      if (!/singolo arto|monopodalic|\d+s\(|^s\(/i.test(cur)) {
        rawInput.value = cur ? `Singolo Arto ${cur}` : 'Singolo Arto 10(10,10,10)';
      }
    } else {
      rawInput.value = cur
        .replace(/\bSingolo Arto\s*/gi, '')
        .replace(/(\d+)S\(/gi, '$1(')
        .replace(/^S\(/i, '(')
        .trim();
    }
    updatePreview();
  });

  const closeModal = () => div.remove();
  div.querySelector('#close-cell-modal-btn').addEventListener('click', closeModal);
  div.querySelector('#cancel-cell-modal-btn').addEventListener('click', closeModal);

  let mouseDownOnBackdrop = false;
  overlay.addEventListener('mousedown', (e) => { mouseDownOnBackdrop = (e.target === overlay); });
  overlay.addEventListener('mouseup', (e) => {
    if (mouseDownOnBackdrop && e.target === overlay) closeModal();
    mouseDownOnBackdrop = false;
  });

  div.querySelector('#delete-cell-entry-btn')?.addEventListener('click', () => {
    store.upsertBodyWorkoutEntry({ date: dateStr, column_id: col.id, raw_notation: '' });
    closeModal();
    renderBody(parentContainer, router);
  });

  div.querySelector('#body-cell-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const raw_notation = rawInput.value.trim();
    const rpe = parseFloat(div.querySelector('#cell-rpe').value) || null;
    const rest_seconds = parseInt(div.querySelector('#cell-rest').value, 10) || null;
    const feeling = div.querySelector('#cell-feeling').value || 'buono';
    const detailed_notes = div.querySelector('#cell-notes').value.trim();

    store.upsertBodyWorkoutEntry({
      date: dateStr,
      column_id: col.id,
      raw_notation,
      rpe,
      rest_seconds,
      feeling,
      detailed_notes,
    });

    closeModal();
    renderBody(parentContainer, router);
  });
}

export function openDailyBioModal(dateStr, parentContainer, router) {
  const modalContainer = parentContainer.querySelector('#body-modal-container') || document.body;
  const existing = store.getAll('body_daily_logs').find(l => l.date === dateStr) || null;

  const modalHtml = `
    <div class="modal-overlay" id="body-bio-modal-overlay">
      <div class="modal-dialog">
        <div class="modal-header">
          <div>
            <div class="modal-title">Biometria, Sonno & Nutrizione — ${formatShortItalianDate(dateStr)}</div>
            <div class="modal-subtitle">Salvato e sincronizzato nel cloud</div>
          </div>
          <button type="button" class="btn btn-sm btn-secondary btn-icon" id="close-bio-modal-btn" aria-label="Chiudi">${icon('close', 14)}</button>
        </div>

        <form id="body-bio-form">
          <div class="modal-body">
            <div class="form-row">
              <div class="form-group flex-1">
                <label class="form-label" for="bio-date">Data</label>
                <input type="date" id="bio-date" class="form-input mono" value="${esc(dateStr)}" required />
              </div>
              <div class="form-group flex-1">
                <label class="form-label" for="bio-weight">Peso Corporeo (kg)</label>
                <input type="number" id="bio-weight" class="form-input mono" step="0.1" placeholder="es. 75.2" value="${existing?.body_weight_kg || ''}" />
              </div>
              <div class="form-group flex-1">
                <label class="form-label" for="bio-sleep">Ore di Sonno (h)</label>
                <input type="number" id="bio-sleep" class="form-input mono" step="0.25" placeholder="es. 7.5" value="${existing?.sleep_hours || ''}" />
              </div>
              <div class="form-group flex-1">
                <label class="form-label" for="bio-steps">Passi</label>
                <input type="number" id="bio-steps" class="form-input mono" step="100" placeholder="es. 8500" value="${existing?.steps ?? ''}" />
              </div>
            </div>

            <div class="surface-box mb-3">
              <div class="font-semibold text-sm text-primary mb-2">Bilancio Calorico & Macronutrienti Giornalieri</div>
              <div class="form-row">
                <div class="form-group flex-1 form-group-last">
                  <label class="form-label" for="bio-kcal">Calorie (kcal)</label>
                  <input type="number" id="bio-kcal" class="form-input mono" step="10" placeholder="es. 2500" value="${existing?.calories_kcal || ''}" />
                </div>
                <div class="form-group flex-1 form-group-last">
                  <label class="form-label" for="bio-prot">Proteine (g)</label>
                  <input type="number" id="bio-prot" class="form-input mono" placeholder="es. 165" value="${existing?.protein_g || ''}" />
                </div>
                <div class="form-group flex-1 form-group-last">
                  <label class="form-label" for="bio-carbs">Carboidrati (g)</label>
                  <input type="number" id="bio-carbs" class="form-input mono" placeholder="es. 285" value="${existing?.carbs_g || ''}" />
                </div>
                <div class="form-group flex-1 form-group-last">
                  <label class="form-label" for="bio-fat">Grassi (g)</label>
                  <input type="number" id="bio-fat" class="form-input mono" placeholder="es. 75" value="${existing?.fat_g || ''}" />
                </div>
              </div>
            </div>

            <div class="form-group">
              <label class="checkbox-label">
                <input type="checkbox" id="bio-rest-day" ${existing?.is_rest_day ? 'checked' : ''} />
                <span>Segna come Giorno di Riposo (Rest Day)</span>
              </label>
            </div>

            <div class="form-group">
              <label class="form-label" for="bio-notes">Note Generali Giornata / Energia</label>
              <input type="text" id="bio-notes" class="form-input" placeholder="es. Ottima energia durante il giorno, idratazione 3L..." value="${esc(existing?.general_notes || '')}" />
            </div>

            <div id="bio-collection-logs-box" class="surface-box" hidden></div>
          </div>

          <div class="modal-footer modal-footer-split">
            <div>
              ${existing ? `<button type="button" class="btn btn-danger" id="delete-bio-log-btn" title="Rimuove peso, sonno e macro di questa data">${icon('trash', 14)} <span>Elimina Log</span></button>` : ''}
            </div>
            <div class="cluster-sm">
              <button type="button" class="btn btn-secondary" id="cancel-bio-modal-btn">Annulla</button>
              <button type="submit" class="btn btn-primary">Salva Biometria & Macro</button>
            </div>
          </div>
        </form>
      </div>
    </div>
  `;

  const div = document.createElement('div');
  div.innerHTML = modalHtml;
  modalContainer.appendChild(div);

  const overlay = div.querySelector('#body-bio-modal-overlay');
  const closeModal = () => div.remove();
  div.querySelector('#close-bio-modal-btn').addEventListener('click', closeModal);
  div.querySelector('#cancel-bio-modal-btn').addEventListener('click', closeModal);

  const logsBox = div.querySelector('#bio-collection-logs-box');
  const syncMacroInputsFromStore = (targetDate) => {
    const fresh = store.getAll('body_daily_logs').find(l => l.date === targetDate) || null;
    div.querySelector('#bio-kcal').value = fresh?.calories_kcal ?? '';
    div.querySelector('#bio-prot').value = fresh?.protein_g ?? '';
    div.querySelector('#bio-carbs').value = fresh?.carbs_g ?? '';
    div.querySelector('#bio-fat').value = fresh?.fat_g ?? '';
  };

  const renderDayCollectionLogs = async (targetDate) => {
    if (!logsBox) return;
    const dayLogs = await listCollectionLogsByDate(targetDate, { targetTable: 'body_daily_logs' });
    if (!dayLogs.length) {
      logsBox.hidden = true;
      logsBox.innerHTML = '';
      return;
    }
    logsBox.hidden = false;
    logsBox.innerHTML = `
      <div class="row-between mb-2">
        <div class="font-semibold text-sm text-primary">Pasti / Voci loggate dalle Raccolte (${dayLogs.length})</div>
        <span class="badge badge-green badge-sm">Ponte Corpo</span>
      </div>
      <div class="stack-xs">
        ${dayLogs.map(lg => {
          const cv = lg.computed_values || {};
          const title = cv.title || lg.raw_input || 'Voce';
          return `
            <div class="surface-box-white row-between text-xs" data-log-id="${esc(lg.id)}">
              <div class="min-w-0 flex-1">
                <div class="font-semibold text-primary">${esc(title)}</div>
                <div class="text-tertiary mono">
                  ${esc(lg.quantity)}${esc(lg.unit ? ` ${lg.unit}` : '')} ·
                  ${cv.calories_kcal ?? 0} kcal · P:${cv.protein_g ?? 0}g · C:${cv.carbs_g ?? 0}g · G:${cv.fat_g ?? 0}g
                </div>
              </div>
              <div class="row-actions">
                <button type="button" class="btn btn-sm btn-secondary btn-icon bio-col-log-edit" data-id="${esc(lg.id)}" data-qty="${esc(lg.quantity)}" data-unit="${esc(lg.unit || '')}" title="Modifica quantità">${icon('edit', 12)}</button>
                <button type="button" class="btn btn-sm btn-danger btn-icon bio-col-log-del" data-id="${esc(lg.id)}" title="Elimina voce e ricalcola totali">${icon('trash', 12)}</button>
              </div>
            </div>`;
        }).join('')}
      </div>`;

    logsBox.querySelectorAll('.bio-col-log-edit').forEach(btn => {
      btn.addEventListener('click', async () => {
        const nextQtyRaw = prompt(`Nuova quantità (${btn.dataset.unit || 'porzione'}):`, btn.dataset.qty || '1');
        if (nextQtyRaw === null) return;
        const nextQty = parseFloat(String(nextQtyRaw).replace(',', '.'));
        if (!Number.isFinite(nextQty) || nextQty <= 0) return;
        await updateCollectionLog(btn.dataset.id, { quantity: nextQty });
        syncMacroInputsFromStore(targetDate);
        await renderDayCollectionLogs(targetDate);
        showToast('Voce aggiornata e totali ricalcolati.', 'success');
      });
    });

    logsBox.querySelectorAll('.bio-col-log-del').forEach(btn => {
      btn.addEventListener('click', async () => {
        if (!confirm('Eliminare questa voce e ricalcolare i totali del giorno?')) return;
        await deleteCollectionLog(btn.dataset.id);
        syncMacroInputsFromStore(targetDate);
        await renderDayCollectionLogs(targetDate);
        showToast('Voce eliminata e totali ricalcolati.', 'success');
      });
    });
  };
  renderDayCollectionLogs(dateStr);
  div.querySelector('#bio-date')?.addEventListener('change', (e) => {
    renderDayCollectionLogs(e.target.value || dateStr);
  });

  let mouseDownOnBackdrop = false;
  overlay.addEventListener('mousedown', (e) => { mouseDownOnBackdrop = (e.target === overlay); });
  overlay.addEventListener('mouseup', (e) => {
    if (mouseDownOnBackdrop && e.target === overlay) closeModal();
    mouseDownOnBackdrop = false;
  });

  div.querySelector('#delete-bio-log-btn')?.addEventListener('click', () => {
    if (!confirm(`Eliminare peso, sonno e macro del ${formatShortItalianDate(dateStr)}?`)) return;
    const outcome = store.deleteBodyDailyLog(dateStr);
    closeModal();
    if (outcome === 'cleared') showToast('Dati del giorno svuotati. Gli allenamenti di quella data restano.', 'info', 5000);
    else if (outcome === 'deleted') showToast('Log giornaliero eliminato.', 'success');
    renderBody(parentContainer, router);
  });

  div.querySelector('#body-bio-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const targetDate = div.querySelector('#bio-date').value;
    store.upsertBodyDailyLog({
      date: targetDate,
      body_weight_kg: parseFloat(div.querySelector('#bio-weight').value) || null,
      sleep_hours: parseFloat(div.querySelector('#bio-sleep').value) || null,
      steps: parseInt(div.querySelector('#bio-steps').value, 10) || null,
      calories_kcal: parseInt(div.querySelector('#bio-kcal').value, 10) || null,
      protein_g: parseInt(div.querySelector('#bio-prot').value, 10) || null,
      carbs_g: parseInt(div.querySelector('#bio-carbs').value, 10) || null,
      fat_g: parseInt(div.querySelector('#bio-fat').value, 10) || null,
      is_rest_day: div.querySelector('#bio-rest-day').checked,
      general_notes: div.querySelector('#bio-notes').value.trim(),
    });
    closeModal();
    renderBody(parentContainer, router);
  });
}

function openManageColumnsModal(parentContainer, router) {
  const modalContainer = parentContainer.querySelector('#body-modal-container') || document.body;
  const columns = store.getBodyColumns();

  const modalHtml = `
    <div class="modal-overlay" id="body-cols-modal-overlay">
      <div class="modal-dialog modal-lg">
        <div class="modal-header">
          <div class="modal-title">Gestisci Colonne Esercizi & Varianti</div>
          <button type="button" class="btn btn-sm btn-secondary btn-icon" id="close-cols-modal-btn" aria-label="Chiudi">${icon('close', 14)}</button>
        </div>

        <div class="modal-body">
          <div class="text-sm text-secondary mb-3">
            Aggiungi una nuova colonna alla tua Matrice oppure personalizza le varianti a parole complete dei tuoi esercizi base.
          </div>

          <form id="add-body-col-form" class="surface-box mb-4">
            <div class="font-semibold text-sm mb-2">Nuova Colonna Esercizio</div>
            <div class="form-row">
              <div class="flex-2">
                <input type="text" id="new-col-name" class="form-input" required placeholder="Nome (es. Core / Addome o Military Press)" />
              </div>
              <div class="flex-1">
                <select id="new-col-cat" class="form-select">
                  <option value="pull">Tirata (Pull)</option>
                  <option value="push">Spinta (Push)</option>
                  <option value="legs_ant">Gambe Ant.</option>
                  <option value="legs_post">Catena Post.</option>
                  <option value="core">Core</option>
                  <option value="cardio">Cardio & Sport</option>
                </select>
              </div>
              <div>
                <button type="submit" class="btn btn-primary">Aggiungi</button>
              </div>
            </div>
            <div class="mt-2">
              <input type="text" id="new-col-variants" class="form-input" placeholder="Varianti separate da virgola (es. Standard, L-Sit, Dragon Flag, Plank)" />
            </div>
          </form>

          <div class="stack-sm">
            ${columns.map((col, idx) => `
              <div class="surface-box-white body-col-row" data-id="${esc(col.id)}">
                <div class="row-between">
                  <div class="min-w-0 flex-1">
                    <div class="cluster-sm">
                      <span class="font-semibold text-base text-primary">${esc(col.name)}</span>
                      <span class="badge badge-gray badge-sm mono">ogni ${col.target_frequency_days || 3}gg</span>
                    </div>
                    <div class="text-xs text-tertiary mt-1">
                      Varianti: ${esc((col.available_variants || []).join(', '))}
                    </div>
                  </div>
                  <div class="row-actions">
                    <button type="button" class="btn btn-sm btn-secondary btn-icon col-move-btn" data-id="${esc(col.id)}" data-dir="-1" title="Sposta su" ${idx === 0 ? 'disabled' : ''}>↑</button>
                    <button type="button" class="btn btn-sm btn-secondary btn-icon col-move-btn" data-id="${esc(col.id)}" data-dir="1" title="Sposta giù" ${idx === columns.length - 1 ? 'disabled' : ''}>↓</button>
                    <button type="button" class="btn btn-sm btn-secondary btn-icon col-edit-btn" data-id="${esc(col.id)}" title="Modifica nome, frequenza e varianti" aria-label="Modifica">${icon('edit', 13)}</button>
                    <button type="button" class="btn btn-sm btn-danger btn-icon col-archive-btn" data-id="${esc(col.id)}" title="Archivia colonna" aria-label="Archivia">${icon('trash', 13)}</button>
                  </div>
                </div>
                <form class="col-edit-form mt-3 pt-3 border-top-subtle" data-id="${esc(col.id)}" hidden>
                  <div class="form-row">
                    <div class="flex-2">
                      <label class="form-label">Nome</label>
                      <input type="text" class="form-input col-edit-name" required value="${esc(col.name || '')}" />
                    </div>
                    <div class="flex-1">
                      <label class="form-label">Ogni quanti giorni</label>
                      <input type="number" class="form-input mono col-edit-freq" min="1" max="60" value="${col.target_frequency_days || 3}" />
                    </div>
                  </div>
                  <div class="mt-2">
                    <label class="form-label">Varianti (separate da virgola)</label>
                    <input type="text" class="form-input col-edit-variants" value="${esc((col.available_variants || []).join(', '))}" />
                  </div>
                  <div class="row-end mt-2">
                    <button type="button" class="btn btn-sm btn-secondary col-edit-cancel">Annulla</button>
                    <button type="submit" class="btn btn-sm btn-primary">Salva</button>
                  </div>
                </form>
              </div>
            `).join('')}
          </div>
        </div>

        <div class="modal-footer">
          <button type="button" class="btn btn-secondary" id="done-cols-modal-btn">Chiudi</button>
        </div>
      </div>
    </div>
  `;

  const div = document.createElement('div');
  div.innerHTML = modalHtml;
  modalContainer.appendChild(div);

  const overlay = div.querySelector('#body-cols-modal-overlay');
  const closeModal = () => div.remove();
  div.querySelector('#close-cols-modal-btn').addEventListener('click', closeModal);
  div.querySelector('#done-cols-modal-btn').addEventListener('click', closeModal);

  let mouseDownOnBackdrop = false;
  overlay.addEventListener('mousedown', (e) => { mouseDownOnBackdrop = (e.target === overlay); });
  overlay.addEventListener('mouseup', (e) => {
    if (mouseDownOnBackdrop && e.target === overlay) closeModal();
    mouseDownOnBackdrop = false;
  });

  const reopen = () => {
    closeModal();
    renderBody(parentContainer, router);
    openManageColumnsModal(parentContainer, router);
  };

  div.querySelectorAll('.col-move-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      store.moveBodyColumn(btn.getAttribute('data-id'), parseInt(btn.getAttribute('data-dir'), 10));
      reopen();
    });
  });
  div.querySelectorAll('.col-edit-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const form = div.querySelector(`.col-edit-form[data-id="${btn.getAttribute('data-id')}"]`);
      if (form) form.hidden = !form.hidden;
    });
  });
  div.querySelectorAll('.col-edit-form').forEach(form => {
    form.querySelector('.col-edit-cancel').addEventListener('click', () => { form.hidden = true; });
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      store.updateBodyColumn(form.getAttribute('data-id'), {
        name: form.querySelector('.col-edit-name').value,
        target_frequency_days: form.querySelector('.col-edit-freq').value,
        available_variants: form.querySelector('.col-edit-variants').value,
      });
      reopen();
    });
  });
  div.querySelectorAll('.col-archive-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      if (columns.length <= 1) { alert('Deve restare almeno una colonna esercizio.'); return; }
      if (!confirm('Archiviare questa colonna? Sparisce dalla matrice; gli allenamenti già registrati non vengono cancellati.')) return;
      store.archiveBodyColumn(btn.getAttribute('data-id'));
      reopen();
    });
  });

  div.querySelector('#add-body-col-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const name = div.querySelector('#new-col-name').value.trim();
    const category = div.querySelector('#new-col-cat').value;
    const variantsRaw = div.querySelector('#new-col-variants').value;
    const variants = variantsRaw
      ? variantsRaw.split(',').map(s => s.trim()).filter(Boolean)
      : ['Standard'];

    if (!variants.includes('Standard')) variants.unshift('Standard');

    store.create('body_exercise_columns', {
      name,
      slug: name.toLowerCase().replace(/[^a-z0-9]+/g, '_'),
      category,
      target_frequency_days: 3,
      available_variants: variants,
      position: columns.length,
      is_active: true,
    });

    closeModal();
    renderBody(parentContainer, router);
  });
}

function bindBodyEvents(container, router, columns) {
  // Dispose previous WebGL instance properly (.dispose, not .destroy)
  activeBody3DInstance?.dispose?.();
  activeBody3DInstance = null;

  const recovery3DCanvas = container.querySelector('#body-recovery-3d-canvas');
  const reducedMotion = Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);

  if (recovery3DCanvas && !reducedMotion) {
    const workoutEntries = store.getAll('body_workout_entries');
    const recoveryByCol = {};
    for (const col of columns) {
      recoveryByCol[col.id] = calculateColumnRecoveryStatus(col.id, workoutEntries, col.target_frequency_days || 3);
    }
    activeBody3DInstance = mountBodyRecoveryCore3D(recovery3DCanvas, {
      columns,
      recoveryByCol,
      onSelectColumn: (colId) => {
        const col = columns.find(c => c.id === colId);
        if (!col) return;
        const todayIso = new Date().toISOString().split('T')[0];
        const existing = store.getAll('body_workout_entries').find(
          e => e.date === todayIso && e.column_id === colId
        );
        openWorkoutCellModal(todayIso, col, existing, container, router);
      },
    });
  } else if (recovery3DCanvas) {
    recovery3DCanvas.innerHTML = `<div class="row-center h-full text-tertiary justify-center">${icon('target', 22)}</div>`;
  }

  container.querySelectorAll('.body-view-switch-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      activeSubView = btn.getAttribute('data-view');
      renderBody(container, router);
      if (activeSubView === 'progressions' && cloud.started && !cloud.fullBodyHistoryLoaded) {
        cloud.loadAllBodyHistory().then(loaded => {
          if (loaded && activeSubView === 'progressions') renderBody(container, router);
        });
      }
    });
  });

  container.querySelector('#body-days-window-select')?.addEventListener('change', (e) => {
    daysWindowLimit = parseInt(e.target.value, 10) || 14;
    renderBody(container, router);
    if (daysWindowLimit > 90 && cloud.started && !cloud.fullBodyHistoryLoaded) {
      cloud.loadAllBodyHistory().then(loaded => {
        if (loaded) renderBody(container, router);
      });
    }
  });

  container.querySelectorAll('.matrix-bio-cell').forEach(cell => {
    cell.addEventListener('click', () => {
      const dateStr = cell.getAttribute('data-date');
      openDailyBioModal(dateStr, container, router);
    });
  });

  container.querySelectorAll('.matrix-workout-cell').forEach(cell => {
    cell.addEventListener('click', () => {
      const dateStr = cell.getAttribute('data-date');
      const colId = cell.getAttribute('data-col');
      const col = columns.find(c => c.id === colId);
      if (!col) return;
      const existing = store.getAll('body_workout_entries').find(
        e => e.date === dateStr && e.column_id === colId
      );
      openWorkoutCellModal(dateStr, col, existing, container, router);
    });
  });

  container.querySelectorAll('.matrix-col-header-link').forEach(el => {
    el.addEventListener('click', () => {
      selectedProgressionColumnId = el.getAttribute('data-col');
      activeSubView = 'progressions';
      renderBody(container, router);
      if (cloud.started && !cloud.fullBodyHistoryLoaded) {
        cloud.loadAllBodyHistory().then(loaded => {
          if (loaded && activeSubView === 'progressions') renderBody(container, router);
        });
      }
    });
  });

  container.querySelectorAll('.quick-train-recommended-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const colId = btn.getAttribute('data-col');
      const col = columns.find(c => c.id === colId);
      if (!col) return;
      const todayIso = new Date().toISOString().split('T')[0];
      const existing = store.getAll('body_workout_entries').find(
        e => e.date === todayIso && e.column_id === colId
      );
      openWorkoutCellModal(todayIso, col, existing, container, router);
    });
  });

  container.querySelector('#body-log-today-btn')?.addEventListener('click', () => {
    const todayIso = new Date().toISOString().split('T')[0];
    openDailyBioModal(todayIso, container, router);
  });

  container.querySelector('#body-add-meal-btn')?.addEventListener('click', () => {
    openBodyMealPickerModal({ onSaved: () => renderBody(container, router) });
  });

  container.querySelector('#body-brain-analyze-btn')?.addEventListener('click', () => {
    brainInsightReport = analyzeBodyWithSecondBrain();
    renderBody(container, router);
  });

  container.querySelector('#close-body-insight-btn')?.addEventListener('click', () => {
    brainInsightReport = null;
    renderBody(container, router);
  });

  container.querySelector('#save-body-insight-to-brain-btn')?.addEventListener('click', async () => {
    if (!brainInsightReport) return;
    await ingestKnowledge({
      title: `Report Body & Performance (${new Date().toISOString().split('T')[0]})`,
      text: brainInsightReport.summaryText.replace(/\*\*/g, ''),
      domain: 'body',
      sourceType: 'body_log',
      tags: ['body', 'performance', 'biometria'],
    });
    showToast('Report biometrico e di progressione salvato nel Second Brain.', 'success');
  });

  container.querySelector('#body-manage-cols-btn')?.addEventListener('click', () => {
    openManageColumnsModal(container, router);
  });

  container.querySelector('#body-seed-demo-btn')?.addEventListener('click', () => {
    seedNotebookSampleData();
    renderBody(container, router);
  });

  container.querySelectorAll('.prog-col-select-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      selectedProgressionColumnId = btn.getAttribute('data-col');
      selectedProgressionVariant = 'all';
      renderBody(container, router);
    });
  });

  container.querySelectorAll('.prog-session-row').forEach(row => {
    row.addEventListener('click', () => {
      const dateStr = row.getAttribute('data-date');
      const col = columns.find(c => c.id === row.getAttribute('data-col'));
      if (!col || !dateStr) return;
      const existing = store.getAll('body_workout_entries').find(e => e.date === dateStr && e.column_id === col.id) || null;
      openWorkoutCellModal(dateStr, col, existing, container, router);
    });
  });

  container.querySelector('#prog-variant-filter')?.addEventListener('change', (e) => {
    selectedProgressionVariant = e.target.value;
    renderBody(container, router);
  });
}

function buildMatrixDateRows(dailyLogs, workoutEntries, limitDays = 14) {
  const dateSet = new Set();
  const today = new Date();

  for (let i = 0; i < limitDays; i++) {
    const d = new Date(today);
    d.setDate(today.getDate() - i);
    dateSet.add(d.toISOString().split('T')[0]);
  }

  dailyLogs.forEach(l => {
    if (l.date) dateSet.add(String(l.date).split('T')[0]);
  });
  workoutEntries.forEach(e => {
    if (e.date) dateSet.add(String(e.date).split('T')[0]);
  });

  return Array.from(dateSet).sort((a, b) => b.localeCompare(a)).slice(0, Math.max(limitDays, 14));
}

function formatShortItalianDate(dateIso = '') {
  if (!dateIso) return '';
  const d = new Date(`${dateIso}T12:00:00`);
  if (isNaN(d.getTime())) return dateIso;
  const days = ['Dom', 'Lun', 'Mar', 'Mer', 'Gio', 'Ven', 'Sab'];
  const dayName = days[d.getDay()];
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  return `${dayName} ${dd}/${mm}`;
}

function seedNotebookSampleData() {
  const today = new Date();
  const getOffsetDate = (daysAgo) => {
    const d = new Date(today);
    d.setDate(today.getDate() - daysAgo);
    return d.toISOString().split('T')[0];
  };

  const cols = store.getBodyColumns();
  const colIdBySlug = (slug) => cols.find(c => c.slug === slug)?.id || slug;

  const d4 = getOffsetDate(4);
  const d3 = getOffsetDate(3);
  const d2 = getOffsetDate(2);
  const d1 = getOffsetDate(1);
  const d0 = getOffsetDate(0);

  store.upsertBodyDailyLog({ date: d4, sleep_hours: 7.5, body_weight_kg: 75.6, calories_kcal: 2450, protein_g: 165, carbs_g: 280, fat_g: 75 });
  store.upsertBodyWorkoutEntry({ date: d4, column_id: colIdBySlug('pull_up'), raw_notation: '20(10,10,10,10)', rpe: 8, rest_seconds: 120, feeling: 'buono' });
  store.upsertBodyWorkoutEntry({ date: d4, column_id: colIdBySlug('dips'), raw_notation: '20(10,10,12,12)', rpe: 8, rest_seconds: 120, feeling: 'ottimo' });
  store.upsertBodyWorkoutEntry({ date: d4, column_id: colIdBySlug('affondi'), raw_notation: '20(12,12,12,15)', rpe: 7.5, rest_seconds: 90 });

  store.upsertBodyDailyLog({ date: d3, sleep_hours: 7.0, body_weight_kg: 75.4, calories_kcal: 2600, protein_g: 170, carbs_g: 310, fat_g: 72 });
  store.upsertBodyWorkoutEntry({ date: d3, column_id: colIdBySlug('push_up'), raw_notation: 'Pseudo Planche (10,10,10)', rpe: 8, rest_seconds: 90 });
  store.upsertBodyWorkoutEntry({ date: d3, column_id: colIdBySlug('femo'), raw_notation: 'Singolo Arto (15,20,20)', rpe: 8 });
  store.upsertBodyWorkoutEntry({ date: d3, column_id: colIdBySlug('stacchi'), raw_notation: 'Singolo Arto 10(10,10,10)', rpe: 7.5 });
  store.upsertBodyWorkoutEntry({ date: d3, column_id: colIdBySlug('cardio_sport'), raw_notation: '1.5h Basket', feeling: 'ottimo' });

  store.upsertBodyDailyLog({ date: d2, sleep_hours: 8.0, body_weight_kg: 75.3, calories_kcal: 2400, protein_g: 160, carbs_g: 265, fat_g: 75, is_rest_day: true });

  store.upsertBodyDailyLog({ date: d1, sleep_hours: 7.5, body_weight_kg: 75.2, calories_kcal: 2520, protein_g: 168, carbs_g: 290, fat_g: 74 });
  store.upsertBodyWorkoutEntry({ date: d1, column_id: colIdBySlug('pull_up'), raw_notation: '20(11,11,11,11) + Presa Larga (15,15)', rpe: 8.5, rest_seconds: 120, feeling: 'ottimo', detailed_notes: 'Progressione +1 rep su tutte le 4 serie con 20kg!' });
  store.upsertBodyWorkoutEntry({ date: d1, column_id: colIdBySlug('dips'), raw_notation: '20(12,12,12,12)', rpe: 8, rest_seconds: 120, feeling: 'ottimo' });
  store.upsertBodyWorkoutEntry({ date: d1, column_id: colIdBySlug('squat_sissy'), raw_notation: 'Sissy Squat (10,10,10)', rpe: 8 });

  store.upsertBodyDailyLog({ date: d0, sleep_hours: 7.5, body_weight_kg: 75.1, calories_kcal: 2500, protein_g: 165, carbs_g: 285, fat_g: 75 });
}
