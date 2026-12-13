// src/mobile/views/m-finances.js
// Sotto-tab Lavoro -> Soldi & Compravendita (BLOCCO P2B):
// - Integrata con Motore Temporale Unificato (Giorno | Settimana | Mese)
// - "Tutti i mesi" accessibile da ⚙ Impostazioni Soldi + alert date anomale
// - Compravendita: KPI "In stock" atemporali, acquisti filtrati su purchase_date
//   e vendite / utile netto filtrati su sale_date + ⚙ Impostazioni Compravendita.

import { store } from '../../services/store.js';
import {
  TRADING_PLATFORMS,
  TRADING_STATUS_LABELS,
  computeTradingMetrics,
  roundHalfAway,
  toCents,
} from '../../services/finances.js';
import { showToast, showToastWithAction } from '../../utils/toast.js';
import { hapticLight, hapticSuccess, hapticWarning } from '../haptics.js';
import {
  getPeriodRange,
  isDateInRange,
  renderTimeScopeBar,
  bindTimeScopeBar,
} from '../time-scope.js';
import { header, openSheet, mi, esc, todayIso, relativeDay, eur } from '../ui.js';
import { openTransactionSheet, openTradingItemSheet } from '../forms.js';

const state = {
  // Soldi
  scope: 'month',
  anchorIso: null,
  allMonths: false,
  filter: 'all',
  selectMode: false,
  selectedTx: new Set(),
  // Compravendita
  tradeScope: 'month',
  tradeAnchorIso: null,
  tradeAllTime: false,
  tradePlatform: 'all',
  showReturned: false,
  selectedTrade: new Set(),
};

// ---------------------------------------------------------------------------
// Logica PURA testabile: aggregazione Compravendita (In stock atemporale,
// acquisti su purchase_date, vendite / utile netto su sale_date)
// ---------------------------------------------------------------------------

export function summarizeTradingForPeriod(items = [], { startIso, endIso, allTime = false } = {}) {
  const live = (items || []).filter(i => i && !i.is_deleted && i.status !== 'returned');

  // 1. In stock / Riservato: SEMPRE atemporali (fotografia dell'inventario attuale)
  let stockCents = 0;
  let reservedCents = 0;
  let inStockCount = 0;
  let reservedCount = 0;

  // 2. Acquisti nel periodo (filtrati su purchase_date)
  let purchasedCount = 0;
  let purchasedSpendCents = 0;
  const purchasedItems = [];

  // 3. Vendite & Utile netto nel periodo (filtrati su sale_date)
  let soldCount = 0;
  let soldRevenueCents = 0;
  let realizedProfitCents = 0;
  let roiSum = 0;
  let roiCount = 0;
  const soldItems = [];

  for (const raw of live) {
    const metrics = computeTradingMetrics(raw);
    const costCents = Math.round(metrics.total_cost * 100);

    if (raw.status === 'in_stock') {
      stockCents += costCents;
      inStockCount++;
    } else if (raw.status === 'reserved') {
      reservedCents += costCents;
      reservedCount++;
    }

    const inPurchasePeriod = allTime || isDateInRange(raw.purchase_date, startIso, endIso);
    if (inPurchasePeriod) {
      purchasedCount++;
      purchasedSpendCents += costCents;
      purchasedItems.push(raw);
    }

    if (raw.status === 'sold') {
      const inSalePeriod = allTime || isDateInRange(raw.sale_date, startIso, endIso);
      if (inSalePeriod) {
        soldCount++;
        soldRevenueCents += toCents(raw.sale_price);
        if (metrics.net_profit !== null) realizedProfitCents += Math.round(metrics.net_profit * 100);
        if (metrics.roi_percent !== null) {
          roiSum += metrics.roi_percent;
          roiCount++;
        }
        soldItems.push(raw);
      }
    }
  }

  return {
    // Atemporali
    stockCapital: stockCents / 100,
    reservedCapital: reservedCents / 100,
    activeCapital: (stockCents + reservedCents) / 100,
    inStockCount,
    reservedCount,
    // Acquisti del periodo (purchase_date)
    purchasedCount,
    purchasedSpend: purchasedSpendCents / 100,
    purchasedItems,
    // Vendite del periodo (sale_date)
    soldCount,
    soldRevenue: soldRevenueCents / 100,
    realizedProfit: realizedProfitCents / 100,
    avgRoiPercent: roiCount > 0 ? roundHalfAway(roiSum / roiCount, 2) : 0,
    soldItems,
    totalItems: live.length,
  };
}

function summarizeCashflowForRange(transactions, { startIso, endIso, allTime = false }) {
  let incomeCents = 0;
  let expenseCents = 0;
  let incomeCount = 0;
  let expenseCount = 0;
  const expByCat = new Map();

  for (const t of transactions) {
    if (!allTime && !isDateInRange(t.date, startIso, endIso)) continue;
    const cents = Math.abs(toCents(t.amount));
    if (t.type === 'income') {
      incomeCents += cents;
      incomeCount++;
    } else {
      expenseCents += cents;
      expenseCount++;
      const cat = t.category || 'Generale';
      expByCat.set(cat, (expByCat.get(cat) || 0) + cents);
    }
  }

  let topExpenseCat = null;
  let topCents = 0;
  for (const [cat, c] of expByCat.entries()) {
    if (c > topCents) {
      topCents = c;
      topExpenseCat = cat;
    }
  }

  return {
    totalIncome: incomeCents / 100,
    totalExpenses: expenseCents / 100,
    netCashflow: (incomeCents - expenseCents) / 100,
    incomeCount,
    expenseCount,
    topExpenseCat,
  };
}

// ---------------------------------------------------------------------------
// Fogli pragmatici ⚙ Impostazioni Soldi & ⚙ Impostazioni Compravendita
// ---------------------------------------------------------------------------

function openFinancesSettingsSheet(ctx, onChange) {
  openSheet({
    title: 'Impostazioni Soldi',
    body: `
      <label class="m-switch-row m-field" for="fin-set-all">
        <span>
          <span class="m-switch-title">Mostra tutti i mesi</span>
          <span class="m-hint">Disattiva il filtro periodo per ispezionare tutto lo storico o trovare date anomale.</span>
        </span>
        <input type="checkbox" class="m-ios-switch" id="fin-set-all" ${state.allMonths ? 'checked' : ''} />
      </label>

      <div class="m-field m-mt-2">
        <button type="button" class="m-btn m-btn-block m-mb-2" id="fin-set-gen">${mi('refresh', 18)} Genera abbonamenti maturati</button>
        <button type="button" class="m-btn m-btn-block" id="fin-set-subs">${mi('wallet', 18)} Apri vista Abbonamenti</button>
      </div>`,
    footer: '<button type="button" class="m-btn m-btn-primary" id="fin-set-save">Applica</button>',
    onMount(el, close) {
      el.querySelector('#fin-set-gen')?.addEventListener('click', () => {
        const created = store.generateDueRecurrences?.() || 0;
        hapticSuccess();
        showToast(
          created > 0
            ? `Generate ${created} ${created === 1 ? 'scadenza' : 'scadenze'}.`
            : 'Nessuna nuova scadenza da generare.',
          'success',
          2600,
        );
        onChange?.();
      });

      el.querySelector('#fin-set-subs')?.addEventListener('click', () => {
        hapticLight();
        close();
        ctx.go('subscriptions');
      });

      el.querySelector('#fin-set-save').addEventListener('click', () => {
        state.allMonths = Boolean(el.querySelector('#fin-set-all').checked);
        hapticSuccess();
        close();
        onChange?.();
      });
    },
  });
}

function openTradingSettingsSheet(onChange) {
  openSheet({
    title: 'Impostazioni Compravendita',
    body: `
      <label class="m-switch-row m-field" for="tr-set-all">
        <span>
          <span class="m-switch-title">Tutto lo storico vendite & acquisti</span>
          <span class="m-hint">I KPI "In stock" restano sempre attuali; questo switch rimuove il filtro periodo su vendite e acquisti.</span>
        </span>
        <input type="checkbox" class="m-ios-switch" id="tr-set-all" ${state.tradeAllTime ? 'checked' : ''} />
      </label>

      <label class="m-switch-row m-field" for="tr-set-ret">
        <span>
          <span class="m-switch-title">Mostra articoli resi</span>
          <span class="m-hint">Includi in elenco anche gli articoli con stato "Reso".</span>
        </span>
        <input type="checkbox" class="m-ios-switch" id="tr-set-ret" ${state.showReturned ? 'checked' : ''} />
      </label>

      <div class="m-field">
        <span class="m-label">Filtra per piattaforma</span>
        <div class="m-pills m-pills-wrap">
          <button type="button" class="m-pill" data-tr-plat="all" aria-pressed="${state.tradePlatform === 'all' ? 'true' : 'false'}">Tutte</button>
          ${TRADING_PLATFORMS.map(p => `
            <button type="button" class="m-pill" data-tr-plat="${esc(p)}" aria-pressed="${state.tradePlatform === p ? 'true' : 'false'}">${esc(p)}</button>`).join('')}
        </div>
      </div>`,
    footer: '<button type="button" class="m-btn m-btn-primary" id="tr-set-save">Applica</button>',
    onMount(el, close) {
      let pickedPlat = state.tradePlatform;
      el.querySelectorAll('[data-tr-plat]').forEach(btn => {
        btn.addEventListener('click', () => {
          pickedPlat = btn.dataset.trPlat;
          hapticLight();
          el.querySelectorAll('[data-tr-plat]').forEach(x => x.setAttribute('aria-pressed', x === btn ? 'true' : 'false'));
        });
      });

      el.querySelector('#tr-set-save').addEventListener('click', () => {
        state.tradeAllTime = Boolean(el.querySelector('#tr-set-all').checked);
        state.showReturned = Boolean(el.querySelector('#tr-set-ret').checked);
        state.tradePlatform = pickedPlat;
        hapticSuccess();
        close();
        onChange?.();
      });
    },
  });
}

// ---------------------------------------------------------------------------
// Vista dedicata Compravendita
// ---------------------------------------------------------------------------

function renderTradingView(container, ctx) {
  const today = todayIso();
  if (!state.tradeAnchorIso) state.tradeAnchorIso = today;

  const range = getPeriodRange(state.tradeAllTime ? 'allTime' : state.tradeScope, state.tradeAnchorIso);
  const allItems = store.getAll('trading_items')
    .filter(i => state.tradePlatform === 'all' || (i.platform || 'Vinted') === state.tradePlatform);

  const stats = summarizeTradingForPeriod(allItems, {
    startIso: range.startIso,
    endIso: range.endIso,
    allTime: state.tradeAllTime,
  });

  // Lista visibile: articoli attivi (in_stock/reserved) + articoli con acquisto o vendita nel periodo
  const visibleItems = allItems
    .filter(i => state.showReturned || i.status !== 'returned')
    .filter(i =>
      state.tradeAllTime
      || i.status === 'in_stock'
      || i.status === 'reserved'
      || isDateInRange(i.purchase_date, range.startIso, range.endIso)
      || (i.status === 'sold' && isDateInRange(i.sale_date, range.startIso, range.endIso)),
    )
    .sort((a, b) => String(b.sale_date || b.purchase_date || '').localeCompare(String(a.sale_date || a.purchase_date || '')));

  const selectedCount = state.selectedTrade.size;

  container.innerHTML = `
    ${header({
      title: 'Compravendita',
      subtitle: state.tradeAllTime ? 'Tutto lo storico' : range.label,
      back: ctx.canGoBack,
      initial: ctx.initial,
      right: `
        <button type="button" class="m-link" id="fin-select-toggle">${state.selectMode ? 'Fine' : 'Seleziona'}</button>
        <button type="button" class="m-icon-btn" id="tr-settings" aria-label="Impostazioni Compravendita">${mi('settings', 19)}</button>
        <button type="button" class="m-icon-btn" id="fin-add-trading-top" aria-label="Nuovo articolo">${mi('plus', 20)}</button>`,
    })}
    <div class="m-page">
      ${state.selectMode ? `
        <div class="m-card m-card-compact" style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
          <span class="m-small"><strong>${selectedCount}</strong> selezionati</span>
          <div style="display:flex;gap:8px;">
            <button type="button" class="m-btn m-btn-sm m-btn-auto" id="fin-sel-clear">Azzera</button>
            <button type="button" class="m-btn m-btn-sm m-btn-danger m-btn-auto" id="fin-sel-delete" ${selectedCount === 0 ? 'disabled' : ''}>Elimina (${selectedCount})</button>
          </div>
        </div>` : ''}

      ${renderTimeScopeBar({
        scope: state.tradeScope,
        anchorIso: state.tradeAnchorIso,
        allTime: state.tradeAllTime,
        allTimeLabel: 'Tutto lo storico',
        idPrefix: 'trading',
      })}

      <div class="m-hero-grid">
        <div class="m-hero ${stats.realizedProfit < 0 ? 'm-hero-dark' : ''}">
          <div>
            <span class="m-hero-label">Utile netto periodo</span>
            <span class="m-hero-value">${eur(stats.realizedProfit, { sign: true })}</span>
          </div>
          <span class="m-hero-foot">${stats.soldCount} ${stats.soldCount === 1 ? 'vendita' : 'vendite'} · ROI ${stats.avgRoiPercent}%</span>
        </div>

        <div class="m-hero m-light">
          <div>
            <span class="m-hero-label">In stock (attuale)</span>
            <span class="m-hero-value">${eur(stats.stockCapital)}</span>
          </div>
          <span class="m-hero-foot">${stats.inStockCount} in vendita${stats.reservedCount ? ` · ${stats.reservedCount} riservati` : ''}</span>
        </div>
      </div>

      <div class="m-stat-grid">
        <div class="m-stat">
          <span class="m-stat-label">Acquisti periodo</span>
          <span class="m-stat-value m-stat-value-sm">${eur(stats.purchasedSpend)}</span>
        </div>
        <div class="m-stat">
          <span class="m-stat-label">Pezzi acq.</span>
          <span class="m-stat-value m-stat-value-sm">${stats.purchasedCount}</span>
        </div>
        <div class="m-stat">
          <span class="m-stat-label">Ricavi vendite</span>
          <span class="m-stat-value m-stat-value-sm m-tone-green">${eur(stats.soldRevenue)}</span>
        </div>
      </div>

      <section class="m-section">
        <div class="m-section-head">
          <h2>Articoli (${visibleItems.length})</h2>
          <button type="button" class="m-link" id="fin-add-trading">+ Articolo</button>
        </div>
        <div class="m-list">
          ${visibleItems.length ? visibleItems.map(item => {
            const m = computeTradingMetrics(item);
            const tagTone = item.status === 'sold' ? 'green' : item.status === 'reserved' ? 'amber' : item.status === 'returned' ? 'red' : 'blue';
            const checked = state.selectedTrade.has(item.id);
            return `
              <button type="button" class="m-row" data-trading="${esc(item.id)}">
                ${state.selectMode
                  ? `<span class="m-icon-badge ${checked ? 'green' : 'subtle'}">${checked ? mi('check', 18) : ''}</span>`
                  : `<span class="m-icon-badge subtle">${mi('package', 18)}</span>`}
                <span class="m-row-main">
                  <span class="m-row-title">${esc(item.title)}</span>
                  <span class="m-row-sub">${esc([
                    item.platform || 'Vinted',
                    `acq. ${String(item.purchase_date || '').slice(0, 10) || '—'} (${eur(m.total_cost)})`,
                    m.net_profit !== null ? `utile ${eur(m.net_profit, { sign: true })}` : '',
                    item.sale_date ? `vend. ${String(item.sale_date).slice(0, 10)}` : '',
                  ].filter(Boolean).join(' · '))}</span>
                </span>
                <span class="m-row-end"><span class="m-tag ${tagTone}">${esc(TRADING_STATUS_LABELS[item.status] || item.status)}</span></span>
              </button>`;
          }).join('') : '<div class="m-empty">Nessun articolo in stock o movimentato in questo periodo.</div>'}
        </div>
      </section>
    </div>`;

  const onChange = () => ctx.refresh();

  bindTimeScopeBar(container, {
    scope: state.tradeScope,
    anchorIso: state.tradeAnchorIso,
    allTime: state.tradeAllTime,
    idPrefix: 'trading',
    onChange: ({ scope, anchorIso, allTime }) => {
      state.tradeScope = scope;
      state.tradeAnchorIso = anchorIso;
      state.tradeAllTime = Boolean(allTime);
      ctx.refresh();
    },
  });

  container.querySelector('#tr-settings')?.addEventListener('click', () => {
    hapticLight();
    openTradingSettingsSheet(onChange);
  });
  container.querySelector('#fin-select-toggle')?.addEventListener('click', () => {
    hapticLight();
    state.selectMode = !state.selectMode;
    if (!state.selectMode) state.selectedTrade.clear();
    ctx.refresh();
  });
  container.querySelector('#fin-sel-clear')?.addEventListener('click', () => {
    state.selectedTrade.clear();
    ctx.refresh();
  });
  container.querySelector('#fin-sel-delete')?.addEventListener('click', () => {
    const ids = [...state.selectedTrade];
    if (!ids.length) return;
    store.runBatch(() => { for (const id of ids) store.moveToTrash('trading_items', id); });
    state.selectedTrade.clear();
    state.selectMode = false;
    hapticWarning();
    showToastWithAction(`${ids.length} articoli spostati nel cestino.`, 'Annulla', () => {
      store.runBatch(() => { for (const id of ids) store.restoreFromTrash('trading_items', id); });
      hapticSuccess();
      ctx.refresh();
    }, { durationMs: 6000 });
    ctx.refresh();
  });
  container.querySelector('#fin-add-trading-top')?.addEventListener('click', () => openTradingItemSheet(null, { onChange }));
  container.querySelector('#fin-add-trading')?.addEventListener('click', () => openTradingItemSheet(null, { onChange }));
  container.querySelectorAll('[data-trading]').forEach(b => b.addEventListener('click', () => {
    const id = b.dataset.trading;
    if (state.selectMode) {
      hapticLight();
      if (state.selectedTrade.has(id)) state.selectedTrade.delete(id);
      else state.selectedTrade.add(id);
      ctx.refresh();
      return;
    }
    openTradingItemSheet(store.getById('trading_items', id), { onChange });
  }));
}

// ---------------------------------------------------------------------------
// Vista principale Soldi (Entrate & Uscite con Motore Temporale Unificato)
// ---------------------------------------------------------------------------

export function render(container, ctx) {
  if (ctx?.params?.section === 'trading') {
    return renderTradingView(container, ctx);
  }

  const today = todayIso();
  if (!state.anchorIso) state.anchorIso = today;

  const range = getPeriodRange(state.allMonths ? 'allTime' : state.scope, state.anchorIso);
  const allTx = store.getAll('finance_transactions');
  const currentYear = new Date().getFullYear();
  const anomalousTx = allTx.filter(t => {
    const y = Number(String(t.date || '').slice(0, 4));
    return Number.isFinite(y) && (y < 2010 || y > currentYear + 1);
  });

  const summary = summarizeCashflowForRange(allTx, {
    startIso: range.startIso,
    endIso: range.endIso,
    allTime: state.allMonths,
  });

  const tx = allTx
    .filter(t => state.allMonths || isDateInRange(t.date, range.startIso, range.endIso))
    .filter(t => state.filter === 'all' || t.type === state.filter)
    .sort((a, b) => String(b.date).localeCompare(String(a.date)) || String(b.created_at || '').localeCompare(String(a.created_at || '')));

  const selectedTotal = state.selectedTx.size;

  container.innerHTML = `
    ${header({
      title: 'Soldi',
      subtitle: state.allMonths ? 'Tutti i mesi' : range.label,
      back: ctx.canGoBack,
      initial: ctx.initial,
      right: `
        <button type="button" class="m-link" id="fin-select-toggle">${state.selectMode ? 'Fine' : 'Seleziona'}</button>
        <button type="button" class="m-icon-btn" id="fin-settings" aria-label="Impostazioni Soldi">${mi('settings', 19)}</button>
        <button type="button" class="m-icon-btn" id="fin-add" aria-label="Nuovo movimento">${mi('plus', 20)}</button>`,
    })}
    <div class="m-page">
      ${state.selectMode ? `
        <div class="m-card m-card-compact" style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
          <span class="m-small"><strong>${selectedTotal}</strong> selezionati</span>
          <div style="display:flex;gap:8px;">
            <button type="button" class="m-btn m-btn-sm m-btn-auto" id="fin-sel-clear">Azzera</button>
            <button type="button" class="m-btn m-btn-sm m-btn-danger m-btn-auto" id="fin-sel-delete" ${selectedTotal === 0 ? 'disabled' : ''}>Elimina (${selectedTotal})</button>
          </div>
        </div>` : ''}

      ${renderTimeScopeBar({
        scope: state.scope,
        anchorIso: state.anchorIso,
        allTime: state.allMonths,
        allTimeLabel: 'Tutti i mesi',
        idPrefix: 'finances',
      })}

      ${anomalousTx.length > 0 && !state.allMonths ? `
        <button type="button" class="m-card m-card-compact m-row" id="fin-show-anomalous" style="width:100%;text-align:left;">
          <span class="m-icon-badge amber">${mi('alert', 18)}</span>
          <span class="m-row-main">
            <span class="m-row-title">${anomalousTx.length} ${anomalousTx.length === 1 ? 'movimento con data anomala' : 'movimenti con data anomala'}</span>
            <span class="m-row-sub">Es. ${esc(String(anomalousTx[0].date).slice(0, 10))} · tocca per mostrare tutti i mesi</span>
          </span>
          <span class="m-row-end">${mi('chevron', 18)}</span>
        </button>` : ''}

      <div class="m-hero-grid">
        <div class="m-hero ${summary.netCashflow < 0 ? 'm-hero-dark' : ''}">
          <div>
            <span class="m-hero-label">Saldo netto</span>
            <span class="m-hero-value">${eur(summary.netCashflow, { sign: true })}</span>
          </div>
          <span class="m-hero-foot">${summary.incomeCount + summary.expenseCount} movimenti</span>
        </div>

        <div class="m-hero m-light">
          <div class="m-hero-split">
            <div class="m-hero-line"><span class="m-tone-sec">Entrate</span><span class="m-tone-green">+${eur(summary.totalIncome)}</span></div>
            <div class="m-hero-line"><span class="m-tone-sec">Uscite</span><span>−${eur(summary.totalExpenses)}</span></div>
          </div>
          <span class="m-hero-foot">${summary.topExpenseCat ? `Top: ${esc(summary.topExpenseCat)}` : 'Nessuna uscita'}</span>
        </div>
      </div>

      <div class="m-btn-row">
        <button type="button" class="m-btn" data-new="expense">${mi('wallet', 18)} Nuova spesa</button>
        <button type="button" class="m-btn m-btn-primary" data-new="income">${mi('plus', 18)} Nuova entrata</button>
      </div>

      <section class="m-section">
        <div class="m-section-head">
          <h2>${state.allMonths ? 'Tutti i movimenti' : 'Movimenti nel periodo'}</h2>
          <button type="button" class="m-link" id="fin-all-months-link">${state.allMonths ? 'Torna al periodo' : 'Tutti i mesi'}</button>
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
                  <span class="m-row-sub">${esc(state.allMonths ? String(t.date).slice(0, 10) : relativeDay(String(t.date).slice(0, 10)))} · ${esc(t.category || 'Generale')}${t.is_recurring && !t.recurrence_parent_id ? ' · abbonamento' : ''}</span>
                </span>
                <span class="m-row-end"><span class="m-amount ${t.type === 'income' ? 'm-in' : 'm-out'}">${t.type === 'income' ? '+' : '−'}${eur(t.amount, { decimals: 2 })}</span></span>
              </button>`;
          }).join('') : '<div class="m-empty">Nessun movimento registrato in questo periodo.</div>'}
        </div>
      </section>
    </div>`;

  const onChange = () => ctx.refresh();

  bindTimeScopeBar(container, {
    scope: state.scope,
    anchorIso: state.anchorIso,
    allTime: state.allMonths,
    idPrefix: 'finances',
    onChange: ({ scope, anchorIso, allTime }) => {
      state.scope = scope;
      state.anchorIso = anchorIso;
      state.allMonths = Boolean(allTime);
      ctx.refresh();
    },
  });

  container.querySelector('#fin-settings')?.addEventListener('click', () => {
    hapticLight();
    openFinancesSettingsSheet(ctx, onChange);
  });

  container.querySelector('#fin-select-toggle')?.addEventListener('click', () => {
    hapticLight();
    state.selectMode = !state.selectMode;
    if (!state.selectMode) state.selectedTx.clear();
    ctx.refresh();
  });

  container.querySelector('#fin-sel-clear')?.addEventListener('click', () => {
    state.selectedTx.clear();
    ctx.refresh();
  });

  container.querySelector('#fin-sel-delete')?.addEventListener('click', () => {
    const txIds = [...state.selectedTx];
    if (!txIds.length) return;
    store.runBatch(() => { for (const id of txIds) store.moveToTrash('finance_transactions', id); });
    state.selectedTx.clear();
    state.selectMode = false;
    hapticWarning();
    showToastWithAction(`${txIds.length} movimenti spostati nel cestino.`, 'Annulla', () => {
      store.runBatch(() => { for (const id of txIds) store.restoreFromTrash('finance_transactions', id); });
      hapticSuccess();
      ctx.refresh();
    }, { durationMs: 6000 });
    ctx.refresh();
  });

  container.querySelector('#fin-all-months-link')?.addEventListener('click', () => {
    hapticLight();
    state.allMonths = !state.allMonths;
    ctx.refresh();
  });

  container.querySelector('#fin-show-anomalous')?.addEventListener('click', () => {
    hapticLight();
    state.allMonths = true;
    ctx.refresh();
  });

  container.querySelectorAll('[data-filter]').forEach(b => b.addEventListener('click', () => {
    hapticLight();
    state.filter = b.dataset.filter;
    ctx.refresh();
  }));

  container.querySelector('#fin-add')?.addEventListener('click', () => openTransactionSheet(null, { onChange }));
  container.querySelectorAll('[data-new]').forEach(b => b.addEventListener('click', () => openTransactionSheet(null, { onChange, type: b.dataset.new })));
  container.querySelectorAll('[data-tx]').forEach(b => b.addEventListener('click', () => {
    const id = b.dataset.tx;
    if (state.selectMode) {
      hapticLight();
      if (state.selectedTx.has(id)) state.selectedTx.delete(id);
      else state.selectedTx.add(id);
      ctx.refresh();
      return;
    }
    openTransactionSheet(store.getById('finance_transactions', id), { onChange });
  }));
}
