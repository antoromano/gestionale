// src/modules/reports.js
// Report Economico e Finanziario: Valore concordato, Incassi reali, Residuo, Spese e Margine stimato

import { store } from '../services/store.js';
import { formatCurrency } from '../utils/formatters.js';
import { calculateFinancialReport } from '../utils/calculations.js';
import { icon } from '../utils/icons.js';

let reportClientId = '';
let reportStartDate = '';
let reportEndDate = '';

const esc = (v) => String(v ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');

export function renderReports(container, router) {
  const clients = store.getAll('clients');
  const quotes = store.getAll('quotes');
  const payments = store.getAll('payments');
  const todos = store.getAll('todos');
  const expenses = store.getAll('expenses');

  const report = calculateFinancialReport({
    clients,
    quotes,
    payments,
    todos,
    expenses,
    filterClientId: reportClientId || null,
    startDate: reportStartDate || null,
    endDate: reportEndDate || null,
  });

  container.innerHTML = `
    <div class="card filter-bar-card">
      <div class="font-semibold text-base mb-2">Filtri Periodo e Cliente</div>
      <div class="form-row row-center">
        <div class="form-group flex-1 form-group-last">
          <label class="form-label" for="report-client-filter">Cliente</label>
          <select id="report-client-filter" class="form-select">
            <option value="">Tutti i clienti</option>
            ${clients.map(c => `
              <option value="${esc(c.id)}" ${reportClientId === c.id ? 'selected' : ''}>
                ${esc(c.company_name || `${c.first_name || ''} ${c.last_name || ''}`.trim())}
              </option>
            `).join('')}
          </select>
        </div>

        <div class="form-group flex-1 form-group-last">
          <label class="form-label" for="report-start-date">Data Inizio</label>
          <input type="date" id="report-start-date" class="form-input mono" value="${esc(reportStartDate)}" />
        </div>

        <div class="form-group flex-1 form-group-last">
          <label class="form-label" for="report-end-date">Data Fine</label>
          <input type="date" id="report-end-date" class="form-input mono" value="${esc(reportEndDate)}" />
        </div>

        <div class="cluster-sm mt-3">
          <button type="button" id="report-preset-ytd" class="btn btn-sm btn-secondary">Anno in Corso</button>
          <button type="button" id="report-reset-filters" class="btn btn-sm btn-secondary">Azzera Filtri</button>
        </div>
      </div>
    </div>

    <!-- Canoni Ricorrenti MRR / ARR -->
    <div class="card kpi-card kpi-card-highlight mb-4">
      <div class="row-between">
        <div>
          <div class="kpi-label">${icon('activity', 13)} <span>Canoni Ricorrenti di Manutenzione & Hosting (MRR / ARR)</span></div>
          <div class="kpi-value kpi-value-lg">
            ${formatCurrency(report.mrr || 0)} <span class="text-sm font-semibold">/ mese</span>
          </div>
          <div class="kpi-sub">
            Fatturato Ricorrente Annuo Previsto (ARR): <strong class="mono">${formatCurrency((report.mrr || 0) * 12)}</strong>
          </div>
        </div>
        <div>
          <span class="badge badge-green badge-lg mono">
            ${report.activeContractsCount || 0} canoni attivi
          </span>
        </div>
      </div>
    </div>

    <!-- Schede KPI Principali -->
    <div class="kpi-grid">
      <div class="kpi-card">
        <div class="kpi-label">Valore Concordato</div>
        <div class="kpi-value">${formatCurrency(report.agreedRevenue)}</div>
        <div class="kpi-sub">Preventivi attivi + to-do autonomi</div>
      </div>

      <div class="kpi-card">
        <div class="kpi-label">Incassi Effettivi</div>
        <div class="kpi-value positive">${formatCurrency(report.collectedCash)}</div>
        <div class="kpi-sub">Denaro incassato (al netto di rimborsi)</div>
      </div>

      <div class="kpi-card">
        <div class="kpi-label">Crediti Residui</div>
        <div class="kpi-value ${report.residualReceivables > 0 ? 'negative' : ''}">${formatCurrency(report.residualReceivables)}</div>
        <div class="kpi-sub">Importi ancora da incassare</div>
      </div>

      <div class="kpi-card">
        <div class="kpi-label">Spese Totali</div>
        <div class="kpi-value warning">${formatCurrency(report.totalExpenses)}</div>
        <div class="kpi-sub"><span class="mono">${report.expensesCount}</span> spese registrate</div>
      </div>
    </div>

    <!-- Analisi dei Margini Operativi -->
    <div class="grid-2">
      <div class="card card-mb-0">
        <div class="card-header">
          <div class="card-title">${icon('reports', 16)} <span>Margine Reale di Cassa</span></div>
          <span class="badge ${report.estimatedCashMargin >= 0 ? 'badge-green' : 'badge-red'}">
            ${report.estimatedCashMargin >= 0 ? 'In Utile' : 'Disavanzo'}
          </span>
        </div>
        <div class="kpi-value kpi-value-lg ${report.estimatedCashMargin >= 0 ? 'positive' : 'negative'} mb-2">
          ${formatCurrency(report.estimatedCashMargin)}
        </div>
        <div class="text-base text-secondary">
          Calcolato come <strong class="text-primary">Incassi Effettivi (<span class="mono">${formatCurrency(report.collectedCash)}</span>)</strong> meno <strong class="text-primary">Spese Totali (<span class="mono">${formatCurrency(report.totalExpenses)}</span>)</strong>.
          Rappresenta la liquidità netta generata dalla gestione.
        </div>
      </div>

      <div class="card card-mb-0">
        <div class="card-header">
          <div class="card-title">${icon('target', 16)} <span>Margine Stimato sul Pattuito</span></div>
          <span class="badge badge-blue">Previsionale</span>
        </div>
        <div class="kpi-value kpi-value-lg accent mb-2">
          ${formatCurrency(report.estimatedAgreedMargin)}
        </div>
        <div class="text-base text-secondary">
          Calcolato come <strong class="text-primary">Valore Concordato (<span class="mono">${formatCurrency(report.agreedRevenue)}</span>)</strong> meno <strong class="text-primary">Spese Totali (<span class="mono">${formatCurrency(report.totalExpenses)}</span>)</strong>.
          Rappresenta il margine atteso al saldo completo di tutti i lavori.
        </div>
      </div>
    </div>
  `;

  container.querySelector('#report-client-filter')?.addEventListener('change', (e) => {
    reportClientId = e.target.value;
    renderReports(container, router);
  });

  container.querySelector('#report-start-date')?.addEventListener('change', (e) => {
    reportStartDate = e.target.value;
    renderReports(container, router);
  });

  container.querySelector('#report-end-date')?.addEventListener('change', (e) => {
    reportEndDate = e.target.value;
    renderReports(container, router);
  });

  container.querySelector('#report-preset-ytd')?.addEventListener('click', () => {
    const curYear = new Date().getFullYear();
    reportStartDate = `${curYear}-01-01`;
    reportEndDate = `${curYear}-12-31`;
    renderReports(container, router);
  });

  container.querySelector('#report-reset-filters')?.addEventListener('click', () => {
    reportClientId = '';
    reportStartDate = '';
    reportEndDate = '';
    renderReports(container, router);
  });
}
