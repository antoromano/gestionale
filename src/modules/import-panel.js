// src/modules/import-panel.js
// Pannello "Importa File (CSV / Excel)": drag & drop, auto-detection del template, anteprima
// e Wizard di Mapping Visivo di fallback. Tutto client-side e deterministico (zero token IA).

import { store } from '../services/store.js';
import {
  readSpreadsheetFile,
  analyzeRows,
  buildImportPlan,
  buildWizardPlan,
  suggestWizardMapping,
  commitImportPlan,
  ensureBodyHistoryForImport,
  rollbackImportBatch,
  describeImportResult,
  estimateDuplicates,
  IMPORT_TEMPLATES,
  WIZARD_FIELDS,
} from '../utils/csv-importer.js';
import { TRADING_STATUS_LABELS } from '../services/finances.js';
import { formatCurrency, formatDate, escapeHtml } from '../utils/formatters.js';
import { showToast, showToastWithAction } from '../utils/toast.js';
import { icon } from '../utils/icons.js';

const FIELD_LABELS = {
  date: 'Data', description: 'Descrizione', income: 'Entrata', expense: 'Uscita', amount: 'Importo', type: 'Tipo',
  category: 'Categoria', payment_method: 'Metodo pagamento',
  title: 'Oggetto', purchase_price: 'Prezzo acquisto', sale_price: 'Prezzo vendita', platform: 'Piattaforma',
  extra_costs: 'Spese extra', platform_fees: 'Commissioni', sale_date: 'Data vendita', purchase_date: 'Data acquisto',
  status: 'Stato', hours_spent: 'Ore', notes: 'Note',
  meal: 'Pasto', calories: 'Calorie', protein: 'Proteine', carbs: 'Carboidrati', fat: 'Grassi', weight: 'Peso', sleep: 'Sonno',
};

const cellToText = (v) => (v === null || v === undefined ? '' : String(v));

function previewRecordsTable(plan) {
  if (!plan.records.length) return '';
  const rows = plan.preview;

  if (plan.target === 'finance_transactions') {
    return `
      <table class="data-table">
        <thead><tr><th>Data</th><th>Tipo</th><th>Descrizione</th><th>Categoria</th><th class="col-right">Importo</th></tr></thead>
        <tbody>${rows.map(r => `
          <tr>
            <td class="mono">${formatDate(r.date)}</td>
            <td><span class="badge ${r.type === 'income' ? 'badge-green' : 'badge-red'}">${r.type === 'income' ? 'Entrata' : 'Uscita'}</span></td>
            <td>${escapeHtml(r.description)}</td>
            <td>${escapeHtml(r.category)}</td>
            <td class="col-right mono font-semibold ${r.type === 'income' ? 'text-success' : 'text-danger'}">${r.type === 'income' ? '+' : '-'}${formatCurrency(r.amount)}</td>
          </tr>`).join('')}</tbody>
      </table>`;
  }
  if (plan.target === 'trading_items') {
    return `
      <table class="data-table">
        <thead><tr><th>Oggetto</th><th>Acquisto</th><th>Vendita</th><th>Stato</th><th class="col-right">Costo</th><th class="col-right">Ricavo</th><th class="col-right">Netto</th></tr></thead>
        <tbody>${rows.map(r => `
          <tr>
            <td>${escapeHtml(r.title)}</td>
            <td class="mono">${r.purchase_date ? formatDate(r.purchase_date) : '—'}</td>
            <td class="mono">${r.sale_date ? formatDate(r.sale_date) : '—'}</td>
            <td><span class="badge badge-gray">${escapeHtml(TRADING_STATUS_LABELS[r.status] || r.status)}</span></td>
            <td class="col-right mono">${formatCurrency(r.purchase_price)}</td>
            <td class="col-right mono">${r.sale_price != null ? formatCurrency(r.sale_price) : '—'}</td>
            <td class="col-right mono">${r.net_profit != null ? formatCurrency(r.net_profit) : '—'}</td>
          </tr>`).join('')}</tbody>
      </table>`;
  }
  return `
    <table class="data-table">
      <thead><tr><th>Data</th><th class="col-right">kcal</th><th class="col-right">Prot</th><th class="col-right">Carbo</th><th class="col-right">Grassi</th><th class="col-right">Peso</th><th class="col-right">Sonno</th></tr></thead>
      <tbody>${rows.map(r => `
        <tr>
          <td class="mono">${formatDate(r.date)}</td>
          <td class="col-right mono">${r.calories_kcal ?? '—'}</td>
          <td class="col-right mono">${r.protein_g ?? '—'}</td>
          <td class="col-right mono">${r.carbs_g ?? '—'}</td>
          <td class="col-right mono">${r.fat_g ?? '—'}</td>
          <td class="col-right mono">${r.body_weight_kg ?? '—'}</td>
          <td class="col-right mono">${r.sleep_hours ?? '—'}</td>
        </tr>`).join('')}</tbody>
    </table>`;
}

function sourcePreviewTable(table) {
  const rows = table.rows.slice(0, 3);
  return `
    <div class="data-table-wrapper import-preview-scroll">
      <table class="data-table">
        <thead><tr>${table.headers.map(h => `<th>${escapeHtml(h) || '<span class="text-tertiary">(vuota)</span>'}</th>`).join('')}</tr></thead>
        <tbody>${rows.map(r => `<tr>${table.headers.map((_, i) => `<td>${escapeHtml(cellToText(r[i]))}</td>`).join('')}</tr>`).join('')}</tbody>
      </table>
    </div>`;
}

function errorsBlock(plan) {
  if (!plan.errors.length && !plan.warnings.length) return '';
  const shown = plan.errors.slice(0, 8);
  return `
    <details class="ux-guide-callout mt-3 mb-0">
      <summary>
        <span class="${plan.errors.length ? 'text-danger' : 'text-secondary'}">
          ${plan.errors.length ? (plan.errors.every(e => !e.row) ? 'Mappatura incompleta' : `${plan.errors.length} righe scartate`) : ''}${plan.errors.length && plan.warnings.length ? ' · ' : ''}${plan.warnings.length ? `${plan.warnings.length} avvisi` : ''}
        </span>
      </summary>
      <div class="callout-body">
        <ul class="stack-xs text-sm text-secondary">
          ${shown.map(e => `<li>${e.row ? `Riga ${e.row}: ` : ''}${escapeHtml(e.message)}</li>`).join('')}
          ${plan.errors.length > shown.length ? `<li>… e altre ${plan.errors.length - shown.length}</li>` : ''}
          ${plan.warnings.map(w => `<li>${escapeHtml(w)}</li>`).join('')}
        </ul>
      </div>
    </details>`;
}

export function mountImportPanel(host, { onImported = null } = {}) {
  if (!host) return;

  let state = {
    stage: 'idle',
    file: null,
    source: null,
    table: null,
    detection: null,
    plan: null,
    wizard: null,
    wizardOptions: { destination: 'auto', positiveAs: 'income' },
    positiveAs: 'income',
    lastResult: null,
    lastBatch: null,
  };

  function render() {
    if (state.stage === 'idle') host.innerHTML = idleHtml();
    else if (state.stage === 'detected') host.innerHTML = detectedHtml();
    else host.innerHTML = wizardHtml();
    bind();
  }

  function idleHtml() {
    return `
      <div class="card">
        <div class="card-header">
          <div class="card-title">${icon('upload', 15)} <span>Importa File (CSV / Excel)</span></div>
          <span class="badge badge-green">100% locale • zero token IA</span>
        </div>
        ${state.lastResult ? `
          <div class="notice ok row-between">
            <span class="font-semibold">${escapeHtml(state.lastResult)}</span>
            ${state.lastBatch?.batchId && state.lastBatch?.count > 0 ? `
              <button type="button" class="btn btn-sm btn-secondary" id="import-rollback-btn">Annulla importazione (${state.lastBatch.count})</button>
            ` : ''}
          </div>` : ''}
        <label class="dropzone" id="import-dropzone" for="import-file-input" tabindex="0">
          ${icon('upload', 26)}
          <div class="font-semibold text-primary mt-2">Trascina qui un file .csv o .xlsx</div>
          <div class="text-sm text-tertiary mt-1">oppure clicca per scegliere dal computer</div>
          <input type="file" id="import-file-input" accept=".csv,.tsv,.txt,.xlsx,.xlsm,text/csv" class="sr-only" />
        </label>
        <div class="grid-3 mt-4">
          ${Object.values(IMPORT_TEMPLATES).map(t => `
            <div class="surface-box">
              <div class="font-semibold text-base text-primary">${escapeHtml(t.label)}</div>
              <div class="text-xs text-tertiary mt-1">
                Riconosciuto da: ${Object.entries(t.fields).filter(([k]) => t.required.includes(k) || (t.anyOf || []).includes(k)).slice(0, 4).map(([k]) => FIELD_LABELS[k] || k).join(', ')}
              </div>
              <div class="text-xs text-secondary mt-1">→ ${escapeHtml(t.targetLabel)}</div>
            </div>`).join('')}
        </div>
        <div class="text-xs text-tertiary mt-3">
          Se le intestazioni non corrispondono a nessun template si apre il <strong>wizard di mapping</strong> con anteprima delle prime righe.
          Reimportare lo stesso file non crea duplicati.
        </div>
      </div>`;
  }

  function detectedHtml() {
    const { detection, plan, table } = state;
    const dup = estimateDuplicates(plan, store);
    const mappingChips = Object.entries(detection.mapping)
      .map(([field, idx]) => `<span class="badge badge-gray" title="Colonna ${idx + 1}">${escapeHtml(FIELD_LABELS[field] || field)} ← ${escapeHtml(table.headers[idx])}</span>`)
      .join(' ');
    const needsSign = plan.template === 'finance' && 'amount' in detection.mapping && !('type' in detection.mapping);
    const toImport = Math.max(0, plan.records.length - dup);

    return `
      <div class="card">
        <div class="card-header">
          <div class="card-title">${icon('check', 15)} <span>Template riconosciuto: ${escapeHtml(detection.label)}</span></div>
          <span class="badge badge-green mono">${Object.keys(detection.mapping).length} colonne riconosciute</span>
        </div>
        <div class="text-sm text-secondary mb-2">
          <strong class="text-primary">${escapeHtml(state.file.name)}</strong> · <span class="mono">${table.rows.length}</span> righe${state.source === 'xlsx' ? ' · Excel' : ''} → scrive in <strong class="text-primary">${escapeHtml(plan.targetLabel)}</strong>
        </div>
        <div class="cluster-sm mb-3">${mappingChips}</div>

        ${needsSign ? `
          <div class="row-center mb-3">
            <label class="form-label mb-0" for="import-positive-as">Gli importi positivi sono</label>
            <select id="import-positive-as" class="form-select max-w-input">
              <option value="income" ${state.positiveAs === 'income' ? 'selected' : ''}>Entrate (i negativi sono uscite)</option>
              <option value="expense" ${state.positiveAs === 'expense' ? 'selected' : ''}>Uscite (es. elenco spese)</option>
            </select>
          </div>` : ''}

        <div class="font-semibold text-sm mb-2">Anteprima record convertiti (<span class="mono">${plan.records.length}</span> validi${dup ? `, <span class="mono">${dup}</span> già presenti → ignorati` : ''})</div>
        <div class="data-table-wrapper">${previewRecordsTable(plan) || '<div class="empty-state empty-state-compact">Nessun record valido.</div>'}</div>
        ${errorsBlock(plan)}

        <div class="row-end mt-4">
          <button type="button" class="btn btn-secondary" id="import-cancel-btn">Annulla</button>
          <button type="button" class="btn btn-secondary" id="import-manual-btn">Mappa manualmente</button>
          <button type="button" class="btn btn-primary" id="import-confirm-btn" ${toImport === 0 && plan.target !== 'body_daily_logs' ? 'disabled' : ''}>
            Importa ${plan.target === 'body_daily_logs' ? plan.records.length : toImport} record
          </button>
        </div>
      </div>`;
  }

  function wizardHtml() {
    const { table, wizard, plan } = state;
    const opt = (selected) => `
      <option value="">— nessuna —</option>
      ${table.headers.map((h, i) => `<option value="${i}" ${selected === i ? 'selected' : ''}>${i + 1}. ${escapeHtml(h) || '(vuota)'}</option>`).join('')}`;

    const hasPlan = plan && plan.target;
    const dup = hasPlan ? estimateDuplicates(plan, store) : 0;
    const toImport = hasPlan ? Math.max(0, plan.records.length - dup) : 0;

    return `
      <div class="card">
        <div class="card-header">
          <div class="card-title">${icon('sliders', 15)} <span>Wizard di mapping colonne</span></div>
          <span class="badge badge-yellow">Template non riconosciuto</span>
        </div>
        <div class="text-sm text-secondary mb-2">
          <strong class="text-primary">${escapeHtml(state.file.name)}</strong> · <span class="mono">${table.rows.length}</span> righe. Anteprima delle prime 3 righe:
        </div>
        ${sourcePreviewTable(table)}

        <div class="grid-4 mt-4">
          ${WIZARD_FIELDS.map(f => `
            <div class="form-group form-group-last">
              <label class="form-label">${escapeHtml(f.label)}</label>
              <select class="form-select wizard-select" data-field="${f.key}">${opt(wizard[f.key])}</select>
            </div>`).join('')}
        </div>
        ${state.wizardOptions.destination === 'trading' ? `
          <div class="grid-4 mt-3">
            ${[
              { key: 'sale_price', label: 'Prezzo vendita (opz.)' },
              { key: 'sale_date', label: 'Data vendita (opz.)' },
              { key: 'platform', label: 'Piattaforma (opz.)' },
              { key: 'status', label: 'Stato (opz.)' },
            ].map(f => `
              <div class="form-group form-group-last">
                <label class="form-label">${escapeHtml(f.label)}</label>
                <select class="form-select wizard-select" data-field="${f.key}">${opt(wizard[f.key])}</select>
              </div>`).join('')}
          </div>` : ''}
        <div class="grid-2 mt-3">
          <div class="form-group form-group-last">
            <label class="form-label" for="wizard-destination">Destinazione</label>
            <select id="wizard-destination" class="form-select">
              <option value="auto" ${state.wizardOptions.destination === 'auto' ? 'selected' : ''}>Automatica (dal campo Tipo)</option>
              <option value="finance" ${state.wizardOptions.destination === 'finance' ? 'selected' : ''}>Finanze (Entrate / Uscite)</option>
              <option value="trading" ${state.wizardOptions.destination === 'trading' ? 'selected' : ''}>Compravendita (Acquisto / Vendita)</option>
            </select>
          </div>
          <div class="form-group form-group-last">
            <label class="form-label" for="wizard-positive-as">Importi positivi senza tipo sono</label>
            <select id="wizard-positive-as" class="form-select">
              <option value="income" ${state.wizardOptions.positiveAs === 'income' ? 'selected' : ''}>Entrate (negativi = uscite)</option>
              <option value="expense" ${state.wizardOptions.positiveAs === 'expense' ? 'selected' : ''}>Uscite</option>
            </select>
          </div>
        </div>

        <div class="mt-4">
          ${hasPlan && plan.records.length ? `
            <div class="font-semibold text-sm mb-2">Anteprima → ${escapeHtml(plan.targetLabel)} (<span class="mono">${plan.records.length}</span> validi${dup ? `, <span class="mono">${dup}</span> già presenti` : ''})</div>
            <div class="data-table-wrapper">${previewRecordsTable(plan)}</div>` : ''}
          ${plan ? errorsBlock(plan) : ''}
        </div>

        <div class="row-end mt-4">
          <button type="button" class="btn btn-secondary" id="import-cancel-btn">Annulla</button>
          <button type="button" class="btn btn-primary" id="import-confirm-btn" ${hasPlan && toImport > 0 ? '' : 'disabled'}>Importa ${toImport} record</button>
        </div>
      </div>`;
  }

  function recomputeWizardPlan() {
    state.plan = buildWizardPlan(state.table, state.wizard, state.wizardOptions);
  }

  async function handleFile(file) {
    if (!file) return;
    try {
      const { rows, source } = await readSpreadsheetFile(file);
      if (!rows.length) throw new Error('Il file è vuoto.');
      const { table, detection } = analyzeRows(rows);
      state = { ...state, file, source, table, detection, lastResult: null };
      if (detection.template) {
        state.positiveAs = 'income';
        state.plan = buildImportPlan(table, detection.template, detection.mapping, { positiveAs: state.positiveAs });
        state.stage = 'detected';
      } else {
        state.wizard = suggestWizardMapping(table);
        recomputeWizardPlan();
        state.stage = 'wizard';
      }
      render();
    } catch (err) {
      showToast(err.message || 'Impossibile leggere il file.', 'error', 6000);
    }
  }

  async function finishImport() {
    await ensureBodyHistoryForImport(state.plan);
    const result = commitImportPlan(state.plan, store);
    const message = describeImportResult(result);
    const canRollback = Boolean(result.batchId && result.imported > 0 && (result.target === 'finance_transactions' || result.target === 'trading_items'));
    if (canRollback) {
      showToastWithAction(message, 'Annulla import', () => {
        const rb = rollbackImportBatch(result.batchId, result.target, store);
        if (rb.rolledBack > 0) {
          showToast(`Annullata importazione: ${rb.rolledBack} record spostati nel cestino.`, 'info', 4000);
          if (onImported) onImported(rb);
          else render();
        }
      }, { durationMs: 10000 });
    } else {
      showToast(message, 'success');
    }
    state = {
      ...state,
      stage: 'idle',
      file: null,
      table: null,
      detection: null,
      plan: null,
      lastResult: message,
      lastBatch: canRollback ? { batchId: result.batchId, target: result.target, count: result.imported } : null,
    };
    if (onImported) onImported(result);
    else render();
  }

  function bind() {
    const dropzone = host.querySelector('#import-dropzone');
    const input = host.querySelector('#import-file-input');
    if (dropzone && input) {
      input.addEventListener('change', () => handleFile(input.files[0]));
      ['dragenter', 'dragover'].forEach(evt => dropzone.addEventListener(evt, (e) => {
        e.preventDefault();
        dropzone.classList.add('dragover');
      }));
      ['dragleave', 'drop'].forEach(evt => dropzone.addEventListener(evt, (e) => {
        e.preventDefault();
        dropzone.classList.remove('dragover');
      }));
      dropzone.addEventListener('drop', (e) => handleFile(e.dataTransfer?.files?.[0]));
      dropzone.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          input.click();
        }
      });
    }

    host.querySelector('#import-rollback-btn')?.addEventListener('click', () => {
      if (!state.lastBatch?.batchId) return;
      const rb = rollbackImportBatch(state.lastBatch.batchId, state.lastBatch.target, store);
      state.lastBatch = null;
      state.lastResult = `Importazione annullata (${rb.rolledBack} record spostati nel cestino).`;
      showToast(state.lastResult, 'info', 4000);
      if (onImported) onImported(rb);
      else render();
    });

    host.querySelector('#import-cancel-btn')?.addEventListener('click', () => {
      state = { ...state, stage: 'idle', file: null, table: null, plan: null };
      render();
    });

    host.querySelector('#import-confirm-btn')?.addEventListener('click', finishImport);

    host.querySelector('#import-manual-btn')?.addEventListener('click', () => {
      state.wizard = suggestWizardMapping(state.table);
      recomputeWizardPlan();
      state.stage = 'wizard';
      render();
    });

    host.querySelector('#import-positive-as')?.addEventListener('change', (e) => {
      state.positiveAs = e.target.value;
      state.plan = buildImportPlan(state.table, state.detection.template, state.detection.mapping, { positiveAs: state.positiveAs });
      render();
    });

    host.querySelectorAll('.wizard-select').forEach(sel => {
      sel.addEventListener('change', () => {
        state.wizard = { ...state.wizard, [sel.dataset.field]: sel.value === '' ? null : Number(sel.value) };
        recomputeWizardPlan();
        render();
      });
    });
    host.querySelector('#wizard-destination')?.addEventListener('change', (e) => {
      state.wizardOptions = { ...state.wizardOptions, destination: e.target.value };
      recomputeWizardPlan();
      render();
    });
    host.querySelector('#wizard-positive-as')?.addEventListener('change', (e) => {
      state.wizardOptions = { ...state.wizardOptions, positiveAs: e.target.value };
      recomputeWizardPlan();
      render();
    });
  }

  render();
}
