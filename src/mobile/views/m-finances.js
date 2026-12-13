// src/mobile/views/m-finances.js
// Finanze & Compravendita Mobile: KPI mensili, filtro tutti i mesi + alert date anomale,
// selezione multipla con eliminazione massiva + Undo e gestione Compravendita.

import { store } from '../../services/store.js';
import { TRADING_STATUS_LABELS, computeTradingMetrics } from '../../services/finances.js';
import { showToastWithAction } from '../../utils/toast.js';
import { header, mi, esc, todayIso, relativeDay, eur } from '../ui.js';
import { openTransactionSheet, openTradingItemSheet } from '../forms.js';

const state = {
  filter: 'all',
  offset: 0,
  allMonths: false,
  selectMode: false,
  selectedTx: new Set(),
  selectedTrade: new Set(),
};
const MONTHS = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];

function monthOf(offset) {
  const [y, m] = todayIso().split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + offset, 1));
  return { month: d.getUTCMonth() + 1, year: d.getUTCFullYear() };
}

export function render(container, ctx) {
  const { month, year } = monthOf(state.offset);
  const s = store.getFinancialSummary(month, year);
  const trading = store.getTradingStats();
  const tradingItems = store.getAll('trading_items')
    .sort((a, b) => String(b.purchase_date || '').localeCompare(String(a.purchase_date || '')))
    .slice(0, 100);
  const prefix = `${year}-${String(month).padStart(2, '0')}`;
  const allTx = store.getAll('finance_transactions');
  const currentYear = new Date().getFullYear();
  const anomalousTx = allTx.filter(t => {
    const y = Number(String(t.date || '').slice(0, 4));
    return Number.isFinite(y) && (y < 2010 || y > currentYear + 1);
  });

  const tx = allTx
    .filter(t => state.allMonths || String(t.date || '').startsWith(prefix))
    .filter(t => state.filter === 'all' || t.type === state.filter)
    .sort((a, b) => String(b.date).localeCompare(String(a.date)) || String(b.created_at || '').localeCompare(String(a.created_at || '')));

  const selectedTotal = state.selectedTx.size + state.selectedTrade.size;
  const tradingOnly = ctx?.params?.section === 'trading';

  const tradingSectionHtml = `
      <section class="m-section">
        <div class="m-section-head">
          <h2>Compravendita (${trading.totalItems})</h2>
          <button type="button" class="m-link" id="fin-add-trading">+ Articolo</button>
        </div>
        <div class="m-stat-grid">
          <div class="m-stat">
            <span class="m-stat-label">In stock (${trading.inStockCount})</span>
            <span class="m-stat-value m-stat-value-sm">${eur(trading.stockCapital)}</span>
          </div>
          <div class="m-stat">
            <span class="m-stat-label">Utile netto</span>
            <span class="m-stat-value m-stat-value-sm ${trading.realizedProfit < 0 ? 'm-tone-red' : 'm-tone-green'}">${eur(trading.realizedProfit, { sign: true })}</span>
          </div>
          <div class="m-stat">
            <span class="m-stat-label">ROI medio</span>
            <span class="m-stat-value m-stat-value-sm">${trading.avgRoiPercent}%</span>
          </div>
        </div>
        ${tradingItems.length ? `
          <div class="m-list">
            ${tradingItems.map(item => {
              const m = computeTradingMetrics(item);
              const tagTone = item.status === 'sold' ? 'green' : item.status === 'reserved' ? 'amber' : 'blue';
              const checked = state.selectedTrade.has(item.id);
              return `
                <button type="button" class="m-row" data-trading="${esc(item.id)}">
                  ${state.selectMode
                    ? `<span class="m-icon-badge ${checked ? 'green' : 'subtle'}">${checked ? mi('check', 18) : ''}</span>`
                    : `<span class="m-icon-badge subtle">${mi('package', 18)}</span>`}
                  <span class="m-row-main">
                    <span class="m-row-title">${esc(item.title)}</span>
                    <span class="m-row-sub">${esc(item.platform || 'Vinted')} · costo ${eur(m.total_cost)}${m.net_profit !== null ? ` · utile ${eur(m.net_profit, { sign: true })}` : ''}${item.sale_date ? ` · vend. ${esc(String(item.sale_date).slice(0, 10))}` : ''}</span>
                  </span>
                  <span class="m-row-end"><span class="m-tag ${tagTone}">${esc(TRADING_STATUS_LABELS[item.status] || item.status)}</span></span>
                </button>`;
            }).join('')}
          </div>` : '<div class="m-list"><div class="m-empty">Nessun articolo registrato. Tocca "+ Articolo" per iniziare.</div></div>'}
      </section>`;

  container.innerHTML = `
    ${header({
      title: tradingOnly ? 'Compravendita' : 'Soldi',
      subtitle: tradingOnly
        ? `${trading.totalItems} articoli · utile ${eur(trading.realizedProfit, { sign: true })}`
        : (state.allMonths ? 'Tutti i mesi' : `${MONTHS[month - 1]} ${year}`.replace(/^./, c => c.toUpperCase())),
      back: ctx.canGoBack,
      initial: ctx.initial,
      right: `
        <button type="button" class="m-link" id="fin-select-toggle">${state.selectMode ? 'Fine' : 'Seleziona'}</button>
        <button type="button" class="m-icon-btn" id="${tradingOnly ? 'fin-add-trading-top' : 'fin-add'}" aria-label="${tradingOnly ? 'Nuovo articolo' : 'Nuovo movimento'}">${mi('plus', 20)}</button>`,
    })}
    <div class="m-page">
      ${state.selectMode ? `
        <div class="m-card m-card-compact m-mb-3" style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
          <span class="m-small"><strong>${selectedTotal}</strong> selezionati</span>
          <div style="display:flex;gap:8px;">
            <button type="button" class="m-btn m-btn-auto" id="fin-sel-clear">Azzera</button>
            <button type="button" class="m-btn m-btn-danger m-btn-auto" id="fin-sel-delete" ${selectedTotal === 0 ? 'disabled' : ''}>Elimina (${selectedTotal})</button>
          </div>
        </div>` : ''}

      ${tradingOnly ? tradingSectionHtml : `
      <div class="m-period-bar">
        <button type="button" class="m-icon-btn" data-month="-1" aria-label="Mese precedente" ${state.allMonths ? 'disabled' : ''}>${mi('back', 20)}</button>
        <button type="button" class="m-period-title" id="fin-toggle-all-months" style="background:none;border:0;font:inherit;color:inherit;cursor:pointer;">
          ${state.allMonths ? 'Tutti i mesi (tocca per mese)' : `${MONTHS[month - 1]} ${year}`}
        </button>
        <button type="button" class="m-icon-btn" data-month="1" aria-label="Mese successivo" ${state.allMonths || state.offset >= 0 ? 'disabled' : ''}>${mi('chevron', 20)}</button>
      </div>

      ${anomalousTx.length > 0 && !state.allMonths ? `
        <button type="button" class="m-card m-card-compact m-row m-mb-3" id="fin-show-anomalous" style="width:100%;text-align:left;">
          <span class="m-row-main">
            <span class="m-row-title">⚠ ${anomalousTx.length} ${anomalousTx.length === 1 ? 'movimento con data anomala' : 'movimenti con data anomala'}</span>
            <span class="m-row-sub">Es. ${esc(String(anomalousTx[0].date).slice(0, 10))} · tocca per mostrare tutti i mesi</span>
          </span>
          <span class="m-row-end">${mi('chevron', 18)}</span>
        </button>` : ''}

      <div class="m-hero-grid">
        <div class="m-hero ${s.netCashflow < 0 ? 'm-hero-dark' : ''}">
          <div>
            <span class="m-hero-label">Saldo netto mese</span>
            <span class="m-hero-value">${eur(s.netCashflow, { sign: true })}</span>
          </div>
          <span class="m-hero-foot">${s.recurringPendingExpenses > 0 ? `Fine mese: ${eur(s.projectedNetCashflow, { sign: true })}` : `${s.incomeCount + s.expenseCount} movimenti`}</span>
        </div>

        <div class="m-hero m-light">
          <div class="m-hero-split">
            <div class="m-hero-line"><span class="m-tone-sec">Entrate</span><span class="m-tone-green">+${eur(s.totalIncome)}</span></div>
            <div class="m-hero-line"><span class="m-tone-sec">Uscite</span><span>−${eur(s.totalExpenses)}</span></div>
          </div>
          <span class="m-hero-foot">${s.byCategory.expense[0] ? `Top: ${esc(s.byCategory.expense[0].category)}` : 'Nessuna uscita'}</span>
        </div>
      </div>

      <div class="m-btn-row">
        <button type="button" class="m-btn" data-new="expense">${mi('wallet', 18)} Nuova spesa</button>
        <button type="button" class="m-btn m-btn-primary" data-new="income">${mi('plus', 18)} Nuova entrata</button>
      </div>

      <section class="m-section">
        <div class="m-section-head">
          <h2>${state.allMonths ? 'Tutti i movimenti' : 'Movimenti del mese'}</h2>
          <button type="button" class="m-link" id="fin-all-months-link">${state.allMonths ? 'Solo questo mese' : 'Tutti i mesi'}</button>
        </div>
        <div class="m-seg" role="group" aria-label="Filtro movimenti">
          ${[['all', 'Tutti'], ['expense', 'Uscite'], ['income', 'Entrate']].map(([k, l]) => `<button type="button" data-filter="${k}" aria-pressed="${state.filter === k}">${l}</button>`).join('')}
        </div>
        <div class="m-list">
          ${tx.length ? tx.slice(0, 150).map(t => {
            const checked = state.selectedTx.has(t.id);
            return `
            <button type="button" class="m-row" data-tx="${esc(t.id)}">
              ${state.selectMode
                ? `<span class="m-icon-badge ${checked ? 'green' : 'subtle'}">${checked ? mi('check', 18) : ''}</span>`
                : `<span class="m-icon-badge ${t.type === 'income' ? 'green' : ''}">${mi(t.type === 'income' ? 'plus' : 'wallet', 18)}</span>`}
              <span class="m-row-main">
                <span class="m-row-title">${esc(t.description || t.category || 'Movimento')}</span>
                <span class="m-row-sub">${esc(state.allMonths ? String(t.date).slice(0, 10) : relativeDay(String(t.date).slice(0, 10)))} · ${esc(t.category || 'Generale')}${t.recurrence_frequency && !t.recurrence_parent_id ? ' · ricorrente' : ''}</span>
              </span>
              <span class="m-row-end"><span class="m-amount ${t.type === 'income' ? 'm-in' : 'm-out'}">${t.type === 'income' ? '+' : '−'}${eur(t.amount, { decimals: 2 })}</span></span>
            </button>`;
          }).join('') : '<div class="m-empty">Nessun movimento registrato in questo periodo.</div>'}
        </div>
      </section>

      ${tradingSectionHtml}`}
    </div>`;

  const onChange = () => ctx.refresh();
  container.querySelector('#fin-select-toggle').addEventListener('click', () => {
    state.selectMode = !state.selectMode;
    if (!state.selectMode) {
      state.selectedTx.clear();
      state.selectedTrade.clear();
    }
    ctx.refresh();
  });
  container.querySelector('#fin-sel-clear')?.addEventListener('click', () => {
    state.selectedTx.clear();
    state.selectedTrade.clear();
    ctx.refresh();
  });
  container.querySelector('#fin-sel-delete')?.addEventListener('click', () => {
    const txIds = [...state.selectedTx];
    const tradeIds = [...state.selectedTrade];
    const total = txIds.length + tradeIds.length;
    if (!total) return;
    store.runBatch(() => {
      for (const id of txIds) store.moveToTrash('finance_transactions', id);
      for (const id of tradeIds) store.moveToTrash('trading_items', id);
    });
    state.selectedTx.clear();
    state.selectedTrade.clear();
    state.selectMode = false;
    showToastWithAction(`${total} elementi spostati nel cestino.`, 'Annulla', () => {
      store.runBatch(() => {
        for (const id of txIds) store.restoreFromTrash('finance_transactions', id);
        for (const id of tradeIds) store.restoreFromTrash('trading_items', id);
      });
      ctx.refresh();
    }, { durationMs: 6000 });
    ctx.refresh();
  });

  container.querySelectorAll('[data-month]').forEach(b => b.addEventListener('click', () => {
    state.offset = Math.min(0, state.offset + Number(b.dataset.month));
    ctx.refresh();
  }));
  const toggleAllMonths = () => {
    state.allMonths = !state.allMonths;
    ctx.refresh();
  };
  container.querySelector('#fin-toggle-all-months')?.addEventListener('click', toggleAllMonths);
  container.querySelector('#fin-all-months-link')?.addEventListener('click', toggleAllMonths);
  container.querySelector('#fin-show-anomalous')?.addEventListener('click', () => {
    state.allMonths = true;
    ctx.refresh();
  });

  container.querySelectorAll('[data-filter]').forEach(b => b.addEventListener('click', () => {
    state.filter = b.dataset.filter;
    ctx.refresh();
  }));
  container.querySelector('#fin-add')?.addEventListener('click', () => openTransactionSheet(null, { onChange }));
  container.querySelector('#fin-add-trading-top')?.addEventListener('click', () => openTradingItemSheet(null, { onChange }));
  container.querySelectorAll('[data-new]').forEach(b => b.addEventListener('click', () => openTransactionSheet(null, { onChange, type: b.dataset.new })));
  container.querySelectorAll('[data-tx]').forEach(b => b.addEventListener('click', () => {
    const id = b.dataset.tx;
    if (state.selectMode) {
      if (state.selectedTx.has(id)) state.selectedTx.delete(id);
      else state.selectedTx.add(id);
      ctx.refresh();
      return;
    }
    openTransactionSheet(store.getById('finance_transactions', id), { onChange });
  }));
  container.querySelector('#fin-add-trading')?.addEventListener('click', () => openTradingItemSheet(null, { onChange }));
  container.querySelectorAll('[data-trading]').forEach(b => b.addEventListener('click', () => {
    const id = b.dataset.trading;
    if (state.selectMode) {
      if (state.selectedTrade.has(id)) state.selectedTrade.delete(id);
      else state.selectedTrade.add(id);
      ctx.refresh();
      return;
    }
    openTradingItemSheet(store.getById('trading_items', id), { onChange });
  }));
}
