// src/mobile/views/m-finances.js
// Finanze & Compravendita Mobile: KPI mensili, movimenti rapidi e
// riepilogo/gestione rapida Compravendita (getTradingStats).

import { store } from '../../services/store.js';
import { TRADING_STATUS_LABELS, computeTradingMetrics } from '../../services/finances.js';
import { header, mi, esc, todayIso, relativeDay, eur } from '../ui.js';
import { openTransactionSheet, openTradingItemSheet } from '../forms.js';

const state = { filter: 'all', offset: 0 };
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
  const tradingItems = store.getAll('trading_items').slice(0, 12);
  const prefix = `${year}-${String(month).padStart(2, '0')}`;
  const tx = store.getAll('finance_transactions')
    .filter(t => String(t.date || '').startsWith(prefix))
    .filter(t => state.filter === 'all' || t.type === state.filter)
    .sort((a, b) => String(b.date).localeCompare(String(a.date)) || String(b.created_at || '').localeCompare(String(a.created_at || '')));

  container.innerHTML = `
    ${header({
      title: 'Finanze',
      subtitle: `${MONTHS[month - 1]} ${year}`.replace(/^./, c => c.toUpperCase()),
      back: true,
      initial: ctx.initial,
      right: `<button type="button" class="m-icon-btn" id="fin-add" aria-label="Nuovo movimento">${mi('plus', 20)}</button>`,
    })}
    <div class="m-page">
      <div class="m-period-bar">
        <button type="button" class="m-icon-btn" data-month="-1" aria-label="Mese precedente">${mi('back', 20)}</button>
        <div class="m-period-title">${MONTHS[month - 1]} ${year}</div>
        <button type="button" class="m-icon-btn" data-month="1" aria-label="Mese successivo" ${state.offset >= 0 ? 'disabled' : ''}>${mi('chevron', 20)}</button>
      </div>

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
          <h2>Movimenti del mese</h2>
          <span class="m-small">${tx.length}</span>
        </div>
        <div class="m-seg" role="group" aria-label="Filtro movimenti">
          ${[['all', 'Tutti'], ['expense', 'Uscite'], ['income', 'Entrate']].map(([k, l]) => `<button type="button" data-filter="${k}" aria-pressed="${state.filter === k}">${l}</button>`).join('')}
        </div>
        <div class="m-list">
          ${tx.length ? tx.slice(0, 100).map(t => `
            <button type="button" class="m-row" data-tx="${esc(t.id)}">
              <span class="m-icon-badge ${t.type === 'income' ? 'green' : ''}">${mi(t.type === 'income' ? 'plus' : 'wallet', 18)}</span>
              <span class="m-row-main">
                <span class="m-row-title">${esc(t.description || t.category || 'Movimento')}</span>
                <span class="m-row-sub">${esc(relativeDay(String(t.date).slice(0, 10)))} · ${esc(t.category || 'Generale')}${t.recurrence_frequency && !t.recurrence_parent_id ? ' · ricorrente' : ''}</span>
              </span>
              <span class="m-row-end"><span class="m-amount ${t.type === 'income' ? 'm-in' : 'm-out'}">${t.type === 'income' ? '+' : '−'}${eur(t.amount, { decimals: 2 })}</span></span>
            </button>`).join('') : '<div class="m-empty">Nessun movimento registrato in questo mese.</div>'}
        </div>
      </section>

      <section class="m-section">
        <div class="m-section-head">
          <h2>Compravendita</h2>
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
              return `
                <button type="button" class="m-row" data-trading="${esc(item.id)}">
                  <span class="m-icon-badge subtle">${mi('package', 18)}</span>
                  <span class="m-row-main">
                    <span class="m-row-title">${esc(item.title)}</span>
                    <span class="m-row-sub">${esc(item.platform || 'Vinted')} · costo ${eur(m.total_cost)}${m.net_profit !== null ? ` · utile ${eur(m.net_profit, { sign: true })}` : ''}</span>
                  </span>
                  <span class="m-row-end"><span class="m-tag ${tagTone}">${esc(TRADING_STATUS_LABELS[item.status] || item.status)}</span></span>
                </button>`;
            }).join('')}
          </div>` : ''}
      </section>
    </div>`;

  const onChange = () => ctx.refresh();
  container.querySelectorAll('[data-month]').forEach(b => b.addEventListener('click', () => {
    state.offset = Math.min(0, state.offset + Number(b.dataset.month));
    ctx.refresh();
  }));
  container.querySelectorAll('[data-filter]').forEach(b => b.addEventListener('click', () => {
    state.filter = b.dataset.filter;
    ctx.refresh();
  }));
  container.querySelector('#fin-add').addEventListener('click', () => openTransactionSheet(null, { onChange }));
  container.querySelectorAll('[data-new]').forEach(b => b.addEventListener('click', () => openTransactionSheet(null, { onChange, type: b.dataset.new })));
  container.querySelectorAll('[data-tx]').forEach(b => b.addEventListener('click', () => openTransactionSheet(store.getById('finance_transactions', b.dataset.tx), { onChange })));
  container.querySelector('#fin-add-trading').addEventListener('click', () => openTradingItemSheet(null, { onChange }));
  container.querySelectorAll('[data-trading]').forEach(b => b.addEventListener('click', () => openTradingItemSheet(store.getById('trading_items', b.dataset.trading), { onChange })));
}
