// src/modules/finances.js
// Finanze & Cash Flow — Centro finanziario macOS Native Productivity Craft:
//   Tab 1 · Panoramica Cash Flow   — KPI mensili + tabella unificata Entrate/Uscite
//   Tab 2 · Compravendita          — Flipping online con Margine Netto e ROI % automatici
//   Tab 3 · Uscite & Abbonamenti   — Abbonamenti e costi fissi con generazione idempotente
//   Tab 4 · Importa File           — CSV / Excel deterministico (zero token IA)

import { store } from '../services/store.js';
import {
  EXPENSE_CATEGORIES,
  INCOME_CATEGORIES,
  PAYMENT_METHODS,
  TRADING_PLATFORMS,
  TRADING_STATUS_LABELS,
  FREQUENCY_LABELS,
  computeTradingMetrics,
  getRecurrenceDates,
  getRecurrenceStart,
  isRecurringParent,
  addDaysIso,
  localTodayIso,
  normalizeFrequency,
  toNumber,
} from '../services/finances.js';
import { formatCurrency, formatDate, formatMonthYear, escapeHtml } from '../utils/formatters.js';
import { icon } from '../utils/icons.js';
import { showToast, showToastWithAction } from '../utils/toast.js';
import { mountImportPanel } from './import-panel.js';
import { getDevHourlyRate } from '../services/devils-advocate.js';

const TABS = [
  { id: 'overview', label: 'Panoramica Cash Flow', icon: 'reports' },
  { id: 'trading', label: 'Compravendita', icon: 'catalog' },
  { id: 'recurring', label: 'Uscite & Abbonamenti', icon: 'clock' },
  { id: 'import', label: 'Importa File', icon: 'upload' },
];

const now = new Date();
const state = {
  tab: 'overview',
  month: now.getMonth() + 1,
  year: now.getFullYear(),
  allMonths: false,
  txType: 'all',
  txCategory: 'all',
  txSearch: '',
  tradeStatus: 'all',
  tradeSearch: '',
  selectedTxIds: new Set(),
  selectedTradeIds: new Set(),
};

const STATUS_BADGES = {
  in_stock: 'badge-blue',
  sold: 'badge-green',
  reserved: 'badge-yellow',
  returned: 'badge-gray',
};

function clientName(clientId) {
  const c = clientId ? store.getById('clients', clientId) : null;
  if (!c) return '';
  return c.company_name || `${c.first_name || ''} ${c.last_name || ''}`.trim();
}

function signedAmount(type, amount) {
  return `${type === 'income' ? '+' : '-'}${formatCurrency(amount)}`;
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

export function renderFinances(container, router, params = {}) {
  if (params && TABS.some(t => t.id === params.tab)) state.tab = params.tab;

  const generated = store.generateRecurringTransactions();
  if (generated > 0) {
    showToast(`${generated} ${generated === 1 ? 'transazione ricorrente generata' : 'transazioni ricorrenti generate'}`, 'info');
  }

  const rerender = () => renderFinances(container, router);

  container.innerHTML = `
    <div class="mb-4">
      <div class="segmented-tabs" role="tablist" aria-label="Sezioni Finanze">
        ${TABS.map(t => `
          <button type="button" role="tab" aria-selected="${state.tab === t.id}" class="segmented-tab-btn ${state.tab === t.id ? 'active' : ''}" data-fin-tab="${t.id}">
            ${icon(t.icon, 14)}
            <span>${t.label}</span>
          </button>`).join('')}
      </div>
    </div>
    <div id="fin-tab-content"></div>
    <div id="fin-modal-container"></div>
  `;

  container.querySelectorAll('[data-fin-tab]').forEach(btn => {
    btn.addEventListener('click', () => {
      state.tab = btn.dataset.finTab;
      rerender();
    });
  });

  const content = container.querySelector('#fin-tab-content');
  const modalHost = container.querySelector('#fin-modal-container');
  const ctx = { content, modalHost, rerender };

  if (state.tab === 'overview') renderOverviewTab(ctx);
  else if (state.tab === 'trading') renderTradingTab(ctx);
  else if (state.tab === 'recurring') renderRecurringTab(ctx);
  else mountImportPanel(content, { onImported: rerender });
}

export function renderExpenses(container, router) {
  return renderFinances(container, router);
}

// ---------------------------------------------------------------------------
// TAB 1 · PANORAMICA CASH FLOW
// ---------------------------------------------------------------------------

function renderOverviewTab({ content, modalHost, rerender }) {
  const summary = store.getFinancialSummary(state.month, state.year);
  const monthLabel = formatMonthYear(new Date(state.year, state.month - 1, 1));
  const net = summary.netCashflow;
  const netClass = net > 0 ? 'positive' : (net < 0 ? 'negative' : '');

  const allTx = store.getAll('finance_transactions');
  const categories = Array.from(new Set(allTx.map(t => t.category).filter(Boolean))).sort();
  const q = state.txSearch.trim().toLowerCase();

  const currentYear = new Date().getFullYear();
  const anomalousTx = allTx.filter(t => {
    const y = Number(String(t.date || '').slice(0, 4));
    return Number.isFinite(y) && (y < 2010 || y > currentYear + 1);
  });
  const outsideMonthCount = allTx.filter(t => t.date < summary.periodStart || t.date > summary.periodEnd).length;

  const rows = allTx
    .filter(t => {
      if (!state.allMonths && (t.date < summary.periodStart || t.date > summary.periodEnd)) return false;
      if (state.txType !== 'all' && t.type !== state.txType) return false;
      if (state.txCategory !== 'all' && t.category !== state.txCategory) return false;
      if (q) {
        const hay = `${t.description} ${t.category} ${clientName(t.client_id)} ${t.notes || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    })
    .sort((a, b) => String(b.date).localeCompare(String(a.date)) || String(b.created_at).localeCompare(String(a.created_at)));

  const visibleTxIds = new Set(rows.map(r => r.id));
  for (const id of [...state.selectedTxIds]) {
    if (!visibleTxIds.has(id)) state.selectedTxIds.delete(id);
  }
  const allTxSelected = rows.length > 0 && rows.every(r => state.selectedTxIds.has(r.id));

  const filteredIncome = rows.filter(r => r.type === 'income').reduce((s, r) => s + Number(r.amount), 0);
  const filteredExpense = rows.filter(r => r.type === 'expense').reduce((s, r) => s + Number(r.amount), 0);

  const topExpenseCats = summary.byCategory.expense.slice(0, 5);
  const maxCat = topExpenseCats.length > 0 ? topExpenseCats[0].total : 0;

  content.innerHTML = `
    <div class="row-between mb-3">
      <div class="cluster-sm">
        <button type="button" class="btn btn-sm btn-secondary btn-icon" id="fin-prev-month" aria-label="Mese precedente">‹</button>
        <div class="cal-month-heading">${monthLabel}</div>
        <button type="button" class="btn btn-sm btn-secondary btn-icon" id="fin-next-month" aria-label="Mese successivo">›</button>
        <button type="button" class="btn btn-sm btn-secondary" id="fin-this-month">Oggi</button>
      </div>
      <div class="text-xs text-tertiary">Ledger Entrate/Uscite del periodo selezionato</div>
    </div>

    <div class="kpi-grid fin-kpis">
      <div class="kpi-card">
        <div class="kpi-label">${icon('download', 13)} <span>Entrate Mese</span></div>
        <div class="kpi-value positive" id="kpi-income">+${formatCurrency(summary.totalIncome)}</div>
        <div class="kpi-sub">${summary.incomeCount} ${summary.incomeCount === 1 ? 'movimento' : 'movimenti'}</div>
      </div>

      <div class="kpi-card">
        <div class="kpi-label">${icon('upload', 13)} <span>Uscite Mese</span></div>
        <div class="kpi-value negative" id="kpi-expense">-${formatCurrency(summary.totalExpenses)}</div>
        <div class="kpi-sub">${summary.expenseCount} ${summary.expenseCount === 1 ? 'movimento' : 'movimenti'}</div>
      </div>

      <div class="kpi-card ${net >= 0 ? 'kpi-card-positive' : 'kpi-card-negative'}">
        <div class="kpi-label">${icon('activity', 13)} <span>Cash Flow Netto</span></div>
        <div class="kpi-value ${netClass}" id="kpi-net">${net > 0 ? '+' : net < 0 ? '-' : ''}${formatCurrency(Math.abs(net))}</div>
        <div class="kpi-sub">
          ${net > 0 ? 'Utile del mese' : net < 0 ? 'Perdita del mese' : 'In pareggio'}
          ${summary.recurringPendingExpenses > 0 ? ` · previsto a fine mese ${formatCurrency(summary.projectedNetCashflow)}` : ''}
        </div>
      </div>

      <div class="kpi-card">
        <div class="kpi-label">${icon('clock', 13)} <span>Costi Fissi Ricorrenti</span></div>
        <div class="kpi-value" id="kpi-recurring">${formatCurrency(summary.forecastRecurringExpenses)}</div>
        <div class="kpi-sub">
          ${summary.recurringItemsCount} ${summary.recurringItemsCount === 1 ? 'abbonamento/server' : 'abbonamenti/server'}
          ${summary.recurringPendingExpenses > 0 ? ` · ${formatCurrency(summary.recurringPendingExpenses)} da addebitare` : ''}
        </div>
      </div>
    </div>

    ${topExpenseCats.length > 0 ? `
      <div class="card card-compact">
        <div class="font-semibold text-sm mb-2">Uscite per categoria — ${monthLabel}</div>
        <div class="cat-breakdown-list">
          ${topExpenseCats.map(c => {
            const pct = maxCat > 0 ? Math.max(3, Math.round((c.total / maxCat) * 100)) : 0;
            return `
              <div class="cat-breakdown-row">
                <span class="truncate text-secondary">${escapeHtml(c.category)}</span>
                <div class="cat-bar"><div class="cat-bar-fill" data-bar-pct="${pct}"></div></div>
                <span class="mono font-semibold">${formatCurrency(c.total)}</span>
              </div>`;
          }).join('')}
        </div>
      </div>` : ''}

    <div class="card filter-bar-card">
      <div class="filter-toolbar">
        <div class="filter-toolbar-left">
          <input type="search" id="fin-search" class="form-input max-w-input" placeholder="Cerca transazione..." value="${escapeHtml(state.txSearch)}" aria-label="Cerca transazione" />
          <select id="fin-type-filter" class="form-select max-w-narrow" aria-label="Filtra tipo">
            <option value="all" ${state.txType === 'all' ? 'selected' : ''}>Entrate e Uscite</option>
            <option value="income" ${state.txType === 'income' ? 'selected' : ''}>Solo Entrate</option>
            <option value="expense" ${state.txType === 'expense' ? 'selected' : ''}>Solo Uscite</option>
          </select>
          <select id="fin-cat-filter" class="form-select max-w-input" aria-label="Filtra categoria">
            <option value="all">Tutte le categorie</option>
            ${categories.map(c => `<option value="${escapeHtml(c)}" ${state.txCategory === c ? 'selected' : ''}>${escapeHtml(c)}</option>`).join('')}
          </select>
          <label class="checkbox-label text-sm">
            <input type="checkbox" id="fin-all-months" ${state.allMonths ? 'checked' : ''} />
            <span>Tutti i mesi</span>
          </label>
        </div>
        <button type="button" id="fin-new-tx-btn" class="btn btn-primary">${icon('plus', 14)} <span>Nuova Transazione</span></button>
      </div>
    </div>

    ${anomalousTx.length > 0 && !state.allMonths ? `
      <div class="notice warn row-between mb-3">
        <span>
          <strong>Attenzione:</strong> ${anomalousTx.length === 1
            ? `trovata 1 transazione con data anomala (${formatDate(anomalousTx[0].date)} — ${escapeHtml(anomalousTx[0].description || anomalousTx[0].category)}).`
            : `trovate ${anomalousTx.length} transazioni con data fuori intervallo (es. ${formatDate(anomalousTx[0].date)}).`}
        </span>
        <button type="button" class="btn btn-sm btn-secondary" id="fin-show-all-anomalous">Mostra tutti i mesi</button>
      </div>` : ''}

    ${state.selectedTxIds.size > 0 ? `
      <div class="card card-compact row-between mb-3" style="background:var(--surface-subtle, #f5f5f7);">
        <span class="font-semibold text-sm">${state.selectedTxIds.size} ${state.selectedTxIds.size === 1 ? 'transazione selezionata' : 'transazioni selezionate'}</span>
        <div class="cluster-sm">
          <button type="button" class="btn btn-sm btn-secondary" id="fin-tx-clear-sel">Deseleziona</button>
          <button type="button" class="btn btn-sm btn-danger" id="fin-tx-bulk-trash">${icon('trash', 13)} <span>Sposta nel cestino (${state.selectedTxIds.size})</span></button>
        </div>
      </div>` : ''}

    <div class="card card-flush">
      ${rows.length === 0 ? `
        <div class="empty-state">
          <div>Nessuna transazione ${state.allMonths ? '' : `in ${monthLabel}`}. Registra la prima con “Nuova Transazione” o importa un estratto conto.</div>
          ${!state.allMonths && outsideMonthCount > 0 ? `<button type="button" class="btn btn-sm btn-secondary mt-3" id="fin-show-other-months">Mostra tutti i mesi (${outsideMonthCount} movimenti in altri periodi)</button>` : ''}
        </div>` : `
        <div class="data-table-wrapper">
          <table class="data-table mobile-cards-table">
            <thead>
              <tr>
                <th style="width:36px;"><input type="checkbox" id="fin-tx-select-all" ${allTxSelected ? 'checked' : ''} aria-label="Seleziona tutte le transazioni" /></th>
                <th>Data</th>
                <th>Descrizione</th>
                <th>Categoria</th>
                <th>Cliente</th>
                <th class="col-right">Importo</th>
                <th class="col-right">Azioni</th>
              </tr>
            </thead>
            <tbody>
              ${rows.map(t => {
                const yr = Number(String(t.date || '').slice(0, 4));
                const isAnomalous = Number.isFinite(yr) && (yr < 2010 || yr > currentYear + 1);
                return `
                <tr>
                  <td><input type="checkbox" class="tx-row-check" data-id="${t.id}" ${state.selectedTxIds.has(t.id) ? 'checked' : ''} aria-label="Seleziona ${escapeHtml(t.description)}" /></td>
                  <td data-label="Data" class="mono ${isAnomalous ? 'text-danger font-semibold' : 'text-secondary'}">${formatDate(t.date)}${isAnomalous ? ' ⚠' : ''}</td>
                  <td data-label="Descrizione" class="font-semibold">
                    <div class="cluster-sm">
                      <span>${escapeHtml(t.description)}</span>
                      ${t.is_recurring ? `<span class="badge badge-blue">${icon('clock', 11)} <span>${FREQUENCY_LABELS[normalizeFrequency(t.recurrence_frequency)] || 'Ricorrente'}</span></span>` : ''}
                    </div>
                  </td>
                  <td data-label="Categoria"><span class="badge badge-gray">${escapeHtml(t.category)}</span></td>
                  <td data-label="Cliente">${escapeHtml(clientName(t.client_id)) || '—'}</td>
                  <td data-label="Importo" class="col-right mono font-bold ${t.type === 'income' ? 'text-success' : 'text-danger'}">${signedAmount(t.type, t.amount)}</td>
                  <td data-label="Azioni" class="col-actions">
                    <div class="row-actions row-actions-end">
                      <button type="button" class="btn btn-sm btn-secondary btn-icon tx-edit-btn" data-id="${t.id}" aria-label="Modifica">${icon('edit', 13)}</button>
                      <button type="button" class="btn btn-sm btn-danger btn-icon tx-trash-btn" data-id="${t.id}" aria-label="Sposta nel cestino">${icon('trash', 13)}</button>
                    </div>
                  </td>
                </tr>`;
              }).join('')}
            </tbody>
            <tfoot>
              <tr>
                <td colspan="5">Totale filtrato</td>
                <td class="col-right mono">
                  <span class="text-success">+${formatCurrency(filteredIncome)}</span> /
                  <span class="text-danger">-${formatCurrency(filteredExpense)}</span>
                </td>
                <td></td>
              </tr>
            </tfoot>
          </table>
        </div>`}
    </div>
  `;

  content.querySelectorAll('[data-bar-pct]').forEach(bar => {
    bar.style.width = `${bar.dataset.barPct}%`;
  });

  const shiftMonth = (delta) => {
    let m = state.month + delta;
    let y = state.year;
    if (m < 1) { m = 12; y--; }
    if (m > 12) { m = 1; y++; }
    state.month = m;
    state.year = y;
    rerender();
  };
  content.querySelector('#fin-prev-month').addEventListener('click', () => shiftMonth(-1));
  content.querySelector('#fin-next-month').addEventListener('click', () => shiftMonth(1));
  content.querySelector('#fin-this-month').addEventListener('click', () => {
    const d = new Date();
    state.month = d.getMonth() + 1;
    state.year = d.getFullYear();
    rerender();
  });

  const searchInput = content.querySelector('#fin-search');
  searchInput.addEventListener('input', (e) => {
    const pos = e.target.selectionStart;
    state.txSearch = e.target.value;
    rerender();
    const el = document.querySelector('#fin-search');
    if (el) {
      el.focus();
      const idx = pos ?? el.value.length;
      try { el.setSelectionRange(idx, idx); } catch (_) { /* ignore */ }
    }
  });
  content.querySelector('#fin-type-filter').addEventListener('change', (e) => { state.txType = e.target.value; rerender(); });
  content.querySelector('#fin-cat-filter').addEventListener('change', (e) => { state.txCategory = e.target.value; rerender(); });
  content.querySelector('#fin-all-months').addEventListener('change', (e) => { state.allMonths = e.target.checked; rerender(); });
  content.querySelector('#fin-show-all-anomalous')?.addEventListener('click', () => { state.allMonths = true; rerender(); });
  content.querySelector('#fin-show-other-months')?.addEventListener('click', () => { state.allMonths = true; rerender(); });

  content.querySelector('#fin-tx-select-all')?.addEventListener('change', (e) => {
    if (e.target.checked) rows.forEach(r => state.selectedTxIds.add(r.id));
    else state.selectedTxIds.clear();
    rerender();
  });
  content.querySelectorAll('.tx-row-check').forEach(chk => {
    chk.addEventListener('change', () => {
      if (chk.checked) state.selectedTxIds.add(chk.dataset.id);
      else state.selectedTxIds.delete(chk.dataset.id);
      rerender();
    });
  });
  content.querySelector('#fin-tx-clear-sel')?.addEventListener('click', () => {
    state.selectedTxIds.clear();
    rerender();
  });
  content.querySelector('#fin-tx-bulk-trash')?.addEventListener('click', () => {
    const ids = [...state.selectedTxIds];
    if (!ids.length) return;
    store.runBatch(() => {
      for (const id of ids) store.moveToTrash('finance_transactions', id);
    });
    state.selectedTxIds.clear();
    showToastWithAction(`${ids.length} ${ids.length === 1 ? 'transazione spostata' : 'transazioni spostate'} nel cestino.`, 'Annulla', () => {
      store.runBatch(() => {
        for (const id of ids) store.restoreFromTrash('finance_transactions', id);
      });
      rerender();
    }, { durationMs: 6000 });
    rerender();
  });

  content.querySelector('#fin-new-tx-btn').addEventListener('click', () => openTransactionModal({ modalHost, rerender }));
  content.querySelectorAll('.tx-edit-btn').forEach(btn => btn.addEventListener('click', () => {
    openTransactionModal({ tx: store.getById('finance_transactions', btn.dataset.id), modalHost, rerender });
  }));
  content.querySelectorAll('.tx-trash-btn').forEach(btn => btn.addEventListener('click', () => {
    const id = btn.dataset.id;
    store.moveToTrash('finance_transactions', id);
    state.selectedTxIds.delete(id);
    showToastWithAction('Transazione spostata nel cestino.', 'Annulla', () => {
      store.restoreFromTrash('finance_transactions', id);
      rerender();
    }, { durationMs: 5000 });
    rerender();
  }));
}

// ---------------------------------------------------------------------------
// TAB 2 · COMPRAVENDITA / FLIPPING ONLINE
// ---------------------------------------------------------------------------

function renderTradingTab({ content, modalHost, rerender }) {
  const stats = store.getTradingStats();
  const items = store.getAll('trading_items');
  const q = state.tradeSearch.trim().toLowerCase();

  const rows = items
    .filter(i => (state.tradeStatus === 'all' || i.status === state.tradeStatus)
      && (!q || `${i.title} ${i.platform} ${i.notes || ''}`.toLowerCase().includes(q)))
    .sort((a, b) => String(b.purchase_date).localeCompare(String(a.purchase_date)));

  const visibleTradeIds = new Set(rows.map(r => r.id));
  for (const id of [...state.selectedTradeIds]) {
    if (!visibleTradeIds.has(id)) state.selectedTradeIds.delete(id);
  }
  const allTradeSelected = rows.length > 0 && rows.every(r => state.selectedTradeIds.has(r.id));

  content.innerHTML = `
    <div class="kpi-grid fin-kpis">
      <div class="kpi-card">
        <div class="kpi-label">${icon('catalog', 13)} <span>Capitale Attivo in Giacenza</span></div>
        <div class="kpi-value" id="kpi-stock">${formatCurrency(stats.activeCapital)}</div>
        <div class="kpi-sub">${stats.inStockCount} in vendita${stats.reservedCount ? ` · ${stats.reservedCount} riservati (${formatCurrency(stats.reservedCapital)})` : ''}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">${icon('check', 13)} <span>Utile Netto Realizzato</span></div>
        <div class="kpi-value ${stats.realizedProfit >= 0 ? 'positive' : 'negative'}" id="kpi-profit">${stats.realizedProfit > 0 ? '+' : ''}${formatCurrency(stats.realizedProfit)}</div>
        <div class="kpi-sub">${stats.soldCount} ${stats.soldCount === 1 ? 'articolo venduto' : 'articoli venduti'} · incasso ${formatCurrency(stats.soldRevenue)}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">${icon('target', 13)} <span>ROI Medio</span></div>
        <div class="kpi-value" id="kpi-roi">${stats.avgRoiPercent}%</div>
        <div class="kpi-sub">Utile netto / (acquisto + extra), media sui venduti</div>
      </div>
    </div>

    <div class="card filter-bar-card">
      <div class="filter-toolbar">
        <div class="filter-toolbar-left">
          <input type="search" id="trade-search" class="form-input max-w-input" placeholder="Cerca articolo..." value="${escapeHtml(state.tradeSearch)}" aria-label="Cerca articolo" />
          <select id="trade-status-filter" class="form-select max-w-narrow" aria-label="Filtra stato articolo">
            <option value="all">Tutti gli stati</option>
            ${Object.entries(TRADING_STATUS_LABELS).map(([k, v]) => `<option value="${k}" ${state.tradeStatus === k ? 'selected' : ''}>${v}</option>`).join('')}
          </select>
        </div>
        <button type="button" id="trade-new-btn" class="btn btn-primary">${icon('plus', 14)} <span>Nuovo Articolo</span></button>
      </div>
    </div>

    ${state.selectedTradeIds.size > 0 ? `
      <div class="card card-compact row-between mb-3" style="background:var(--surface-subtle, #f5f5f7);">
        <span class="font-semibold text-sm">${state.selectedTradeIds.size} ${state.selectedTradeIds.size === 1 ? 'articolo selezionato' : 'articoli selezionati'}</span>
        <div class="cluster-sm flex-wrap">
          <button type="button" class="btn btn-sm btn-secondary" id="trade-bulk-instock">Segna In Vendita</button>
          <button type="button" class="btn btn-sm btn-secondary" id="trade-bulk-sold">Segna Venduti</button>
          <button type="button" class="btn btn-sm btn-secondary" id="trade-clear-sel">Deseleziona</button>
          <button type="button" class="btn btn-sm btn-danger" id="trade-bulk-trash">${icon('trash', 13)} <span>Sposta nel cestino (${state.selectedTradeIds.size})</span></button>
        </div>
      </div>` : ''}

    <div class="card card-flush">
      ${rows.length === 0 ? `
        <div class="empty-state">
          Nessun articolo. Aggiungi il primo acquisto con “Nuovo Articolo” o importa il tuo foglio di compravendita.
        </div>` : `
        <div class="data-table-wrapper">
          <table class="data-table mobile-cards-table">
            <thead>
              <tr>
                <th style="width:36px;"><input type="checkbox" id="trade-select-all" ${allTradeSelected ? 'checked' : ''} aria-label="Seleziona tutti gli articoli" /></th>
                <th>Oggetto</th>
                <th>Piattaforma</th>
                <th class="col-right">Costo</th>
                <th class="col-right">Vendita</th>
                <th class="col-right">Margine Netto</th>
                <th class="col-right">ROI</th>
                <th>Stato</th>
                <th class="col-right">Azioni</th>
              </tr>
            </thead>
            <tbody>
              ${rows.map(i => {
                const m = computeTradingMetrics(i);
                const sold = m.net_profit !== null;
                return `
                  <tr>
                    <td><input type="checkbox" class="trade-row-check" data-id="${i.id}" ${state.selectedTradeIds.has(i.id) ? 'checked' : ''} aria-label="Seleziona ${escapeHtml(i.title)}" /></td>
                    <td data-label="Oggetto">
                      <div class="font-semibold">${escapeHtml(i.title)}</div>
                      <div class="text-xs text-tertiary">
                        Acquistato ${formatDate(i.purchase_date)}${i.sale_date ? ` · Venduto ${formatDate(i.sale_date)}` : ''}
                      </div>
                    </td>
                    <td data-label="Piattaforma">${escapeHtml(i.platform)}</td>
                    <td data-label="Costo" class="col-right mono">
                      ${formatCurrency(m.total_cost)}
                      ${toNumber(i.extra_costs) > 0 ? `<div class="text-xs text-tertiary">incl. ${formatCurrency(i.extra_costs)} extra</div>` : ''}
                    </td>
                    <td data-label="Vendita" class="col-right mono">
                      ${sold ? formatCurrency(i.sale_price) : '—'}
                      ${sold && toNumber(i.platform_fees) > 0 ? `<div class="text-xs text-tertiary">- ${formatCurrency(i.platform_fees)} comm.</div>` : ''}
                    </td>
                    <td data-label="Margine Netto" class="col-right mono font-bold ${sold ? (m.net_profit >= 0 ? 'text-success' : 'text-danger') : 'text-tertiary'}">
                      ${sold ? `${m.net_profit > 0 ? '+' : ''}${formatCurrency(m.net_profit)}` : '—'}
                    </td>
                    <td data-label="ROI" class="col-right mono font-semibold">${m.roi_percent !== null ? `${m.roi_percent}%` : '—'}</td>
                    <td data-label="Stato"><span class="badge ${STATUS_BADGES[i.status] || 'badge-gray'}">${TRADING_STATUS_LABELS[i.status] || i.status}</span></td>
                    <td data-label="Azioni" class="col-actions">
                      <div class="row-actions row-actions-end">
                        ${i.status === 'in_stock' || i.status === 'reserved' ? `<button type="button" class="btn btn-sm btn-success trade-sold-btn" data-id="${i.id}" title="Registra la vendita">Venduto</button>` : ''}
                        <button type="button" class="btn btn-sm btn-secondary btn-icon trade-edit-btn" data-id="${i.id}" aria-label="Modifica">${icon('edit', 13)}</button>
                        <button type="button" class="btn btn-sm btn-danger btn-icon trade-trash-btn" data-id="${i.id}" aria-label="Sposta nel cestino">${icon('trash', 13)}</button>
                      </div>
                    </td>
                  </tr>`;
              }).join('')}
            </tbody>
          </table>
        </div>`}
    </div>
  `;

  const search = content.querySelector('#trade-search');
  search.addEventListener('input', (e) => {
    const pos = e.target.selectionStart;
    state.tradeSearch = e.target.value;
    rerender();
    const el = document.querySelector('#trade-search');
    if (el) {
      el.focus();
      const idx = pos ?? el.value.length;
      try { el.setSelectionRange(idx, idx); } catch (_) { /* ignore */ }
    }
  });
  content.querySelector('#trade-status-filter').addEventListener('change', (e) => { state.tradeStatus = e.target.value; rerender(); });
  content.querySelector('#trade-select-all')?.addEventListener('change', (e) => {
    if (e.target.checked) rows.forEach(r => state.selectedTradeIds.add(r.id));
    else state.selectedTradeIds.clear();
    rerender();
  });
  content.querySelectorAll('.trade-row-check').forEach(chk => {
    chk.addEventListener('change', () => {
      if (chk.checked) state.selectedTradeIds.add(chk.dataset.id);
      else state.selectedTradeIds.delete(chk.dataset.id);
      rerender();
    });
  });
  content.querySelector('#trade-clear-sel')?.addEventListener('click', () => {
    state.selectedTradeIds.clear();
    rerender();
  });
  content.querySelector('#trade-bulk-instock')?.addEventListener('click', () => {
    const ids = [...state.selectedTradeIds];
    if (!ids.length) return;
    store.runBatch(() => {
      for (const id of ids) store.update('trading_items', id, { status: 'in_stock' });
    });
    state.selectedTradeIds.clear();
    showToast(`${ids.length} articoli segnati In Vendita.`, 'success', 2500);
    rerender();
  });
  content.querySelector('#trade-bulk-sold')?.addEventListener('click', () => {
    const ids = [...state.selectedTradeIds];
    if (!ids.length) return;
    store.runBatch(() => {
      for (const id of ids) store.update('trading_items', id, { status: 'sold' });
    });
    state.selectedTradeIds.clear();
    showToast(`${ids.length} articoli segnati Venduti.`, 'success', 2500);
    rerender();
  });
  content.querySelector('#trade-bulk-trash')?.addEventListener('click', () => {
    const ids = [...state.selectedTradeIds];
    if (!ids.length) return;
    store.runBatch(() => {
      for (const id of ids) store.moveToTrash('trading_items', id);
    });
    state.selectedTradeIds.clear();
    showToastWithAction(`${ids.length} ${ids.length === 1 ? 'articolo spostato' : 'articoli spostati'} nel cestino.`, 'Annulla', () => {
      store.runBatch(() => {
        for (const id of ids) store.restoreFromTrash('trading_items', id);
      });
      rerender();
    }, { durationMs: 6000 });
    rerender();
  });
  content.querySelector('#trade-new-btn').addEventListener('click', () => openTradingModal({ modalHost, rerender }));
  content.querySelectorAll('.trade-edit-btn').forEach(b => b.addEventListener('click', () => {
    openTradingModal({ item: store.getById('trading_items', b.dataset.id), modalHost, rerender });
  }));
  content.querySelectorAll('.trade-sold-btn').forEach(b => b.addEventListener('click', () => {
    openTradingModal({ item: store.getById('trading_items', b.dataset.id), markSold: true, modalHost, rerender });
  }));
  content.querySelectorAll('.trade-trash-btn').forEach(b => b.addEventListener('click', () => {
    const id = b.dataset.id;
    store.moveToTrash('trading_items', id);
    state.selectedTradeIds.delete(id);
    showToastWithAction('Articolo spostato nel cestino.', 'Annulla', () => {
      store.restoreFromTrash('trading_items', id);
      rerender();
    }, { durationMs: 5000 });
    rerender();
  }));
}

// ---------------------------------------------------------------------------
// TAB 3 · USCITE & ABBONAMENTI RICORRENTI
// ---------------------------------------------------------------------------

function monthlyEquivalent(parent) {
  const amount = Math.abs(toNumber(parent.amount));
  const f = normalizeFrequency(parent.recurrence_frequency);
  if (f === 'weekly') return (amount * 52) / 12;
  if (f === 'yearly') return amount / 12;
  return amount;
}

function renderRecurringTab({ content, modalHost, rerender }) {
  const all = store.getAll('finance_transactions');
  const parents = all.filter(isRecurringParent).sort((a, b) => String(a.description).localeCompare(String(b.description)));
  const today = localTodayIso();

  const activeExpenses = parents.filter(p => p.type === 'expense' && !p.is_suspended);
  const monthlyFixed = activeExpenses.reduce((s, p) => s + monthlyEquivalent(p), 0);

  content.innerHTML = `
    <div class="kpi-grid fin-kpis">
      <div class="kpi-card">
        <div class="kpi-label">${icon('clock', 13)} <span>Costo Fisso Mensile</span></div>
        <div class="kpi-value negative">${formatCurrency(monthlyFixed)}</div>
        <div class="kpi-sub">Equivalente mensile di ${activeExpenses.length} ${activeExpenses.length === 1 ? 'uscita attiva' : 'uscite attive'}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">${icon('calendar', 13)} <span>Proiezione Annua</span></div>
        <div class="kpi-value">${formatCurrency(monthlyFixed * 12)}</div>
        <div class="kpi-sub">Costo annuale di server, licenze e abbonamenti</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">${icon('info', 13)} <span>Generazione automatica</span></div>
        <div class="font-semibold text-md text-primary mt-2">Idempotente</div>
        <div class="kpi-sub">Le scadenze maturate vengono create una sola volta, anche riaprendo la pagina.</div>
      </div>
    </div>

    <div class="card filter-bar-card">
      <div class="row-between">
        <div class="text-sm text-secondary">Abbonamenti, server, licenze e incassi periodici (mensili, settimanali, annuali).</div>
        <button type="button" id="rec-new-btn" class="btn btn-primary">${icon('plus', 14)} <span>Nuova Ricorrenza</span></button>
      </div>
    </div>

    <div class="card card-flush">
      ${parents.length === 0 ? `
        <div class="empty-state">
          Nessuna ricorrenza. Aggiungi ad esempio “Hosting Vercel — 20 € / mese” o “Dominio — 15 € / anno”.
        </div>` : `
        <div class="data-table-wrapper">
          <table class="data-table mobile-cards-table">
            <thead>
              <tr>
                <th>Descrizione</th>
                <th>Tipo</th>
                <th>Categoria</th>
                <th class="col-right">Importo</th>
                <th>Frequenza</th>
                <th>Prossima scadenza</th>
                <th class="col-right">Eq. mensile</th>
                <th>Stato</th>
                <th class="col-right">Azioni</th>
              </tr>
            </thead>
            <tbody>
              ${parents.map(p => {
                const f = normalizeFrequency(p.recurrence_frequency);
                const next = getRecurrenceDates(
                  { start: getRecurrenceStart(p), frequency: f, end: p.recurrence_end_date },
                  addDaysIso(today, 1),
                  addDaysIso(today, 800),
                )[0];
                const generatedCount = all.filter(t => t.recurrence_parent_id === p.id).length;
                return `
                  <tr class="${p.is_suspended ? 'row-muted' : ''}">
                    <td data-label="Descrizione">
                      <div class="font-semibold">${escapeHtml(p.description)}</div>
                      <div class="text-xs text-tertiary">dal ${formatDate(getRecurrenceStart(p))} · ${generatedCount} generate</div>
                    </td>
                    <td data-label="Tipo"><span class="badge ${p.type === 'income' ? 'badge-green' : 'badge-red'}">${p.type === 'income' ? 'Entrata' : 'Uscita'}</span></td>
                    <td data-label="Categoria"><span class="badge badge-gray">${escapeHtml(p.category)}</span></td>
                    <td data-label="Importo" class="col-right mono font-bold">${formatCurrency(p.amount)}</td>
                    <td data-label="Frequenza"><span class="badge badge-blue">${FREQUENCY_LABELS[f]}</span></td>
                    <td data-label="Prossima scadenza" class="mono text-secondary">${p.is_suspended ? '—' : next ? formatDate(next) : 'Terminata'}</td>
                    <td data-label="Eq. mensile" class="col-right mono">${formatCurrency(monthlyEquivalent(p))}</td>
                    <td data-label="Stato"><span class="badge ${p.is_suspended ? 'badge-yellow' : 'badge-green'}">${p.is_suspended ? 'Sospesa' : 'Attiva'}</span></td>
                    <td data-label="Azioni" class="col-actions">
                      <div class="row-actions row-actions-end">
                        <button type="button" class="btn btn-sm btn-secondary rec-toggle-btn" data-id="${p.id}">${p.is_suspended ? 'Riattiva' : 'Sospendi'}</button>
                        <button type="button" class="btn btn-sm btn-secondary btn-icon rec-edit-btn" data-id="${p.id}" aria-label="Modifica">${icon('edit', 13)}</button>
                        <button type="button" class="btn btn-sm btn-danger btn-icon rec-trash-btn" data-id="${p.id}" aria-label="Sposta nel cestino">${icon('trash', 13)}</button>
                      </div>
                    </td>
                  </tr>`;
              }).join('')}
            </tbody>
          </table>
        </div>`}
    </div>
  `;

  content.querySelector('#rec-new-btn').addEventListener('click', () => {
    openTransactionModal({ modalHost, rerender, defaults: { type: 'expense', is_recurring: true, recurrence_frequency: 'monthly', category: 'Software & Abbonamenti' } });
  });
  content.querySelectorAll('.rec-edit-btn').forEach(b => b.addEventListener('click', () => {
    openTransactionModal({ tx: store.getById('finance_transactions', b.dataset.id), modalHost, rerender });
  }));
  content.querySelectorAll('.rec-toggle-btn').forEach(b => b.addEventListener('click', () => {
    const p = store.getById('finance_transactions', b.dataset.id);
    store.update('finance_transactions', b.dataset.id, { is_suspended: !p.is_suspended });
    rerender();
  }));
  content.querySelectorAll('.rec-trash-btn').forEach(b => b.addEventListener('click', () => {
    if (confirm('Spostare questa ricorrenza nel cestino? Le occorrenze già generate restano nel ledger.')) {
      store.moveToTrash('finance_transactions', b.dataset.id);
      rerender();
    }
  }));
}

// ---------------------------------------------------------------------------
// MODALI
// ---------------------------------------------------------------------------

function mountModal(host, html) {
  const wrapper = document.createElement('div');
  wrapper.innerHTML = html;
  host.appendChild(wrapper);
  const overlay = wrapper.querySelector('.modal-overlay');

  const close = () => wrapper.remove();

  let downOnBackdrop = false;
  overlay.addEventListener('mousedown', (e) => { downOnBackdrop = e.target === overlay; });
  overlay.addEventListener('mouseup', (e) => {
    if (downOnBackdrop && e.target === overlay) close();
    downOnBackdrop = false;
  });
  wrapper.querySelectorAll('[data-close-modal]').forEach(b => b.addEventListener('click', close));
  return { el: wrapper, close };
}

function openTransactionModal({ tx = null, defaults = {}, modalHost, rerender }) {
  const isEdit = Boolean(tx);
  const base = tx || { type: 'expense', date: localTodayIso(), category: 'Generale', payment_method: 'bonifico', ...defaults };
  const clients = store.getAll('clients');
  const recurring = Boolean(base.is_recurring);
  const freq = normalizeFrequency(base.recurrence_frequency) || 'monthly';

  const { el, close } = mountModal(modalHost, `
    <div class="modal-overlay">
      <div class="modal-dialog" role="dialog" aria-modal="true" aria-label="${isEdit ? 'Modifica transazione' : 'Nuova transazione'}">
        <div class="modal-header">
          <div class="modal-title">${isEdit ? 'Modifica Transazione' : 'Nuova Transazione'}</div>
          <button type="button" class="btn btn-sm btn-secondary btn-icon" data-close-modal aria-label="Chiudi">${icon('close', 14)}</button>
        </div>
        <form id="tx-form">
          <div class="modal-body">
            <div class="segmented-tabs mb-3" id="tx-type-toggle">
              <button type="button" class="segmented-tab-btn is-income ${base.type === 'income' ? 'active' : ''}" data-type="income">+ Entrata</button>
              <button type="button" class="segmented-tab-btn is-expense ${base.type !== 'income' ? 'active' : ''}" data-type="expense">− Uscita</button>
            </div>

            <div class="form-row">
              <div class="form-group flex-2">
                <label class="form-label" for="tx-desc">Descrizione *</label>
                <input type="text" id="tx-desc" class="form-input" required value="${escapeHtml(base.description || '')}" placeholder="es. Hosting Vercel, Saldo progetto sito" />
              </div>
              <div class="form-group flex-1">
                <label class="form-label" for="tx-amount">Importo (€) *</label>
                <input type="number" id="tx-amount" class="form-input mono" step="0.01" min="0.01" required value="${base.amount ?? ''}" placeholder="0.00" />
              </div>
            </div>

            <div class="form-row">
              <div class="form-group flex-1">
                <label class="form-label" for="tx-cat">Categoria</label>
                <input type="text" id="tx-cat" class="form-input" list="tx-cat-list" value="${escapeHtml(base.category || 'Generale')}" />
                <datalist id="tx-cat-list"></datalist>
              </div>
              <div class="form-group flex-1">
                <label class="form-label" for="tx-date">Data *</label>
                <input type="date" id="tx-date" class="form-input mono" required value="${String(base.date).slice(0, 10)}" />
              </div>
              <div class="form-group flex-1">
                <label class="form-label" for="tx-method">Metodo</label>
                <select id="tx-method" class="form-select">
                  ${PAYMENT_METHODS.map(m => `<option value="${m}" ${base.payment_method === m ? 'selected' : ''}>${m.charAt(0).toUpperCase() + m.slice(1)}</option>`).join('')}
                </select>
              </div>
            </div>

            <div class="form-group">
              <label class="form-label" for="tx-client">Cliente collegato (opzionale)</label>
              <select id="tx-client" class="form-select">
                <option value="">Nessuno</option>
                ${clients.map(c => `<option value="${c.id}" ${base.client_id === c.id ? 'selected' : ''}>${escapeHtml(c.company_name || `${c.first_name || ''} ${c.last_name || ''}`.trim())}</option>`).join('')}
              </select>
            </div>

            <div class="surface-box mb-3">
              <label class="checkbox-label">
                <input type="checkbox" id="tx-recurring" ${recurring ? 'checked' : ''} />
                ${icon('clock', 14)}
                <span>Rendi ricorrente (generazione automatica)</span>
              </label>
              <div id="tx-recurring-pane" class="mt-3" ${recurring ? '' : 'hidden'}>
                <div class="form-row row-center">
                  <div class="form-group flex-1 form-group-last">
                    <label class="form-label" for="tx-freq">Frequenza</label>
                    <select id="tx-freq" class="form-select">
                      <option value="monthly" ${freq === 'monthly' ? 'selected' : ''}>Mensile</option>
                      <option value="weekly" ${freq === 'weekly' ? 'selected' : ''}>Settimanale</option>
                      <option value="yearly" ${freq === 'yearly' ? 'selected' : ''}>Annuale</option>
                    </select>
                  </div>
                  <div class="form-group flex-1 form-group-last">
                    <label class="form-label" for="tx-end">Data fine (opzionale)</label>
                    <input type="date" id="tx-end" class="form-input mono" value="${base.recurrence_end_date || ''}" />
                  </div>
                  <div class="flex-1 mt-3">
                    <label class="checkbox-label text-sm">
                      <input type="checkbox" id="tx-suspended" ${base.is_suspended ? 'checked' : ''} />
                      <span>Sospendi generazione</span>
                    </label>
                  </div>
                </div>
                <div class="form-hint">La data della transazione è la prima scadenza; le successive vengono create una sola volta.</div>
              </div>
            </div>

            <div class="form-group form-group-last">
              <label class="form-label" for="tx-notes">Note</label>
              <textarea id="tx-notes" class="form-textarea" rows="2" placeholder="Riferimento fattura, ricevuta...">${escapeHtml(base.notes || '')}</textarea>
            </div>
          </div>
          <div class="modal-footer">
            <button type="button" class="btn btn-secondary" data-close-modal>Annulla</button>
            <button type="submit" class="btn btn-primary">${isEdit ? 'Salva Modifiche' : 'Salva Transazione'}</button>
          </div>
        </form>
      </div>
    </div>`);

  let type = base.type === 'income' ? 'income' : 'expense';
  const catList = el.querySelector('#tx-cat-list');
  const refreshCategories = () => {
    catList.innerHTML = (type === 'income' ? INCOME_CATEGORIES : EXPENSE_CATEGORIES).map(c => `<option value="${escapeHtml(c)}"></option>`).join('');
  };
  refreshCategories();

  el.querySelectorAll('#tx-type-toggle [data-type]').forEach(btn => btn.addEventListener('click', () => {
    type = btn.dataset.type;
    el.querySelectorAll('#tx-type-toggle [data-type]').forEach(b => {
      b.classList.toggle('active', b.dataset.type === type);
    });
    refreshCategories();
  }));

  const recurCb = el.querySelector('#tx-recurring');
  const recurPane = el.querySelector('#tx-recurring-pane');
  recurCb.addEventListener('change', () => {
    recurPane.hidden = !recurCb.checked;
  });

  el.querySelector('#tx-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const description = el.querySelector('#tx-desc').value.trim();
    const amount = parseFloat(el.querySelector('#tx-amount').value);
    if (!description || !Number.isFinite(amount) || amount <= 0) {
      alert('Inserisci una descrizione e un importo maggiore di zero.');
      return;
    }
    const date = el.querySelector('#tx-date').value;
    const isRecurring = recurCb.checked;

    const payload = {
      type,
      description,
      amount,
      category: el.querySelector('#tx-cat').value.trim() || 'Generale',
      date,
      payment_method: el.querySelector('#tx-method').value,
      client_id: el.querySelector('#tx-client').value || null,
      notes: el.querySelector('#tx-notes').value.trim(),
      is_recurring: isRecurring,
      recurrence_frequency: isRecurring ? el.querySelector('#tx-freq').value : null,
      recurrence_start_date: isRecurring ? date : null,
      recurrence_end_date: isRecurring ? (el.querySelector('#tx-end').value || null) : null,
      is_suspended: isRecurring ? el.querySelector('#tx-suspended').checked : false,
    };

    if (isEdit) store.update('finance_transactions', tx.id, payload);
    else store.create('finance_transactions', payload);

    close();
    showToast(isEdit ? 'Transazione aggiornata' : 'Transazione registrata', 'success');
    rerender();
  });
}

function openTradingModal({ item = null, markSold = false, modalHost, rerender }) {
  const isEdit = Boolean(item);
  const base = item || { platform: 'Vinted', purchase_date: localTodayIso(), status: 'in_stock' };
  const startSold = markSold || base.status === 'sold';
  const rate = getDevHourlyRate();

  const { el, close } = mountModal(modalHost, `
    <div class="modal-overlay">
      <div class="modal-dialog" role="dialog" aria-modal="true" aria-label="${isEdit ? 'Modifica articolo' : 'Nuovo articolo'}">
        <div class="modal-header">
          <div class="modal-title">${markSold ? 'Registra Vendita' : isEdit ? 'Modifica Articolo' : 'Nuovo Articolo'}</div>
          <button type="button" class="btn btn-sm btn-secondary btn-icon" data-close-modal aria-label="Chiudi">${icon('close', 14)}</button>
        </div>
        <form id="trade-form">
          <div class="modal-body">
            <div class="form-row">
              <div class="form-group flex-2">
                <label class="form-label" for="tr-title">Oggetto *</label>
                <input type="text" id="tr-title" class="form-input" required value="${escapeHtml(base.title || '')}" placeholder="es. GoPro Hero 9 da riparare" />
              </div>
              <div class="form-group flex-1">
                <label class="form-label" for="tr-platform">Piattaforma</label>
                <select id="tr-platform" class="form-select">
                  ${TRADING_PLATFORMS.map(p => `<option value="${p}" ${base.platform === p ? 'selected' : ''}>${p}</option>`).join('')}
                </select>
              </div>
            </div>

            <div class="form-row">
              <div class="form-group">
                <label class="form-label" for="tr-purchase">Prezzo Acquisto (€) *</label>
                <input type="number" id="tr-purchase" class="form-input mono" step="0.01" min="0" required value="${base.purchase_price ?? ''}" />
              </div>
              <div class="form-group">
                <label class="form-label" for="tr-extra">Spese Extra / Riparazione (€)</label>
                <input type="number" id="tr-extra" class="form-input mono" step="0.01" min="0" value="${base.extra_costs ?? 0}" />
              </div>
              <div class="form-group">
                <label class="form-label" for="tr-purchase-date">Data Acquisto</label>
                <input type="date" id="tr-purchase-date" class="form-input mono" value="${String(base.purchase_date).slice(0, 10)}" />
              </div>
            </div>

            <div class="form-row">
              <div class="form-group">
                <label class="form-label" for="tr-sale">Prezzo Vendita (€)</label>
                <input type="number" id="tr-sale" class="form-input mono" step="0.01" min="0" value="${base.sale_price ?? ''}" placeholder="vuoto = non venduto" />
              </div>
              <div class="form-group">
                <label class="form-label" for="tr-fees">Commissioni piattaforma (€)</label>
                <input type="number" id="tr-fees" class="form-input mono" step="0.01" min="0" value="${base.platform_fees ?? 0}" />
              </div>
              <div class="form-group">
                <label class="form-label" for="tr-sale-date">Data Vendita</label>
                <input type="date" id="tr-sale-date" class="form-input mono" value="${base.sale_date ? String(base.sale_date).slice(0, 10) : (markSold ? localTodayIso() : '')}" />
              </div>
            </div>

            <div class="form-row">
              <div class="form-group">
                <label class="form-label" for="tr-status">Stato</label>
                <select id="tr-status" class="form-select">
                  ${Object.entries(TRADING_STATUS_LABELS).map(([k, v]) => `<option value="${k}" ${(markSold ? 'sold' : base.status) === k ? 'selected' : ''}>${v}</option>`).join('')}
                </select>
              </div>
              <div class="form-group">
                <label class="form-label" for="tr-hours">Ore impiegate (opz.)</label>
                <input type="number" id="tr-hours" class="form-input mono" step="0.25" min="0" value="${base.hours_spent ?? ''}" placeholder="ricerca, foto, spedizione" />
              </div>
            </div>

            <div id="tr-preview" class="trade-preview mb-3" aria-live="polite"></div>

            <div class="form-group form-group-last">
              <label class="form-label" for="tr-notes">Note</label>
              <textarea id="tr-notes" class="form-textarea" rows="2">${escapeHtml(base.notes || '')}</textarea>
            </div>
          </div>
          <div class="modal-footer">
            <button type="button" class="btn btn-secondary" data-close-modal>Annulla</button>
            <button type="submit" class="btn btn-primary">${isEdit ? 'Salva Modifiche' : 'Salva Articolo'}</button>
          </div>
        </form>
      </div>
    </div>`);

  const $ = (sel) => el.querySelector(sel);
  const statusSel = $('#tr-status');

  const readValues = () => ({
    purchase_price: $('#tr-purchase').value,
    extra_costs: $('#tr-extra').value,
    platform_fees: $('#tr-fees').value,
    sale_price: $('#tr-sale').value,
  });

  const refreshPreview = () => {
    const v = readValues();
    const m = computeTradingMetrics(v);
    const hours = toNumber($('#tr-hours').value, 0);
    const box = $('#tr-preview');
    if (m.net_profit === null) {
      box.innerHTML = `
        <div class="trade-preview-row"><span>Costo totale</span><strong class="mono">${formatCurrency(m.total_cost)}</strong></div>
        <div class="text-xs text-tertiary">Inserisci il prezzo di vendita per calcolare Margine Netto e ROI %.</div>`;
      return;
    }
    const tone = m.net_profit >= 0 ? 'text-success' : 'text-danger';
    const hourly = hours > 0 ? m.net_profit / hours : null;
    box.innerHTML = `
      <div class="trade-preview-row"><span>Costo totale (acquisto + extra)</span><strong class="mono">${formatCurrency(m.total_cost)}</strong></div>
      <div class="trade-preview-row"><span>Margine Netto</span><strong class="mono ${tone}">${m.net_profit > 0 ? '+' : ''}${formatCurrency(m.net_profit)}</strong></div>
      <div class="trade-preview-row"><span>ROI</span><strong class="mono ${tone}">${m.roi_percent !== null ? `${m.roi_percent}%` : '—'}</strong></div>
      ${hourly !== null ? `
        <div class="trade-preview-row"><span>Profitto orario reale</span><strong class="mono ${hourly >= rate ? 'text-success' : 'text-danger'}">${formatCurrency(hourly)}/h</strong></div>
        <div class="text-xs text-tertiary">${hourly >= rate ? 'Sopra' : 'Sotto'} la tua tariffa dev di ${formatCurrency(rate)}/h.</div>` : ''}`;
  };

  ['#tr-purchase', '#tr-extra', '#tr-fees', '#tr-sale', '#tr-hours'].forEach(sel => $(sel).addEventListener('input', () => {
    if (sel === '#tr-sale') {
      if ($('#tr-sale').value !== '' && statusSel.value === 'in_stock') statusSel.value = 'sold';
      if ($('#tr-sale').value !== '' && !$('#tr-sale-date').value) $('#tr-sale-date').value = localTodayIso();
    }
    refreshPreview();
  }));
  refreshPreview();
  if (startSold) setTimeout(() => $('#tr-sale')?.focus(), 30);

  $('#trade-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const title = $('#tr-title').value.trim();
    const purchase = parseFloat($('#tr-purchase').value);
    if (!title || !Number.isFinite(purchase) || purchase < 0) {
      alert('Inserisci l’oggetto e un prezzo di acquisto valido.');
      return;
    }
    const salePriceRaw = $('#tr-sale').value;
    const payload = {
      title,
      platform: $('#tr-platform').value,
      purchase_date: $('#tr-purchase-date').value || localTodayIso(),
      purchase_price: purchase,
      extra_costs: parseFloat($('#tr-extra').value) || 0,
      platform_fees: parseFloat($('#tr-fees').value) || 0,
      sale_price: salePriceRaw === '' ? null : parseFloat(salePriceRaw),
      sale_date: $('#tr-sale-date').value || null,
      status: statusSel.value,
      hours_spent: $('#tr-hours').value === '' ? null : parseFloat($('#tr-hours').value),
      notes: $('#tr-notes').value.trim(),
    };
    if (payload.status === 'sold' && payload.sale_price === null) {
      alert('Per segnare l’articolo come venduto inserisci il prezzo di vendita.');
      return;
    }

    if (isEdit) store.update('trading_items', item.id, payload);
    else store.create('trading_items', payload);

    close();
    showToast(isEdit ? 'Articolo aggiornato' : 'Articolo aggiunto', 'success');
    rerender();
  });
}
