// src/mobile/views/m-quotes.js
// Sotto-tab Lavoro -> Preventivi (`quotes`):
// filtro stato (Tutti | Bozza | Inviato | Accettato | Rifiutato | Scaduto),
// KPI concordato / incassato / residuo, ricerca, tap su openQuotePaymentSheet e selezione multipla.
// (Nessun pulsante ⚙ superfluo su Preventivi.)

import { store } from '../../services/store.js';
import { calculateQuoteTotals, calculatePaymentBalance } from '../../utils/calculations.js';
import { setUiMode } from '../../utils/device.js';
import { showToastWithAction } from '../../utils/toast.js';
import { hapticLight, hapticSuccess, hapticWarning } from '../haptics.js';
import { header, mi, esc, eur, clientName } from '../ui.js';
import { openQuotePaymentSheet } from '../forms.js';

const STATUS_FILTERS = [
  ['all', 'Tutti'],
  ['bozza', 'Bozza'],
  ['inviato', 'Inviato'],
  ['accettato', 'Accettato'],
  ['rifiutato', 'Rifiutato'],
  ['scaduto', 'Scaduto'],
];

const QUOTE_TONE = {
  accettato: 'green',
  inviato: 'blue',
  bozza: '',
  rifiutato: 'red',
  scaduto: 'amber',
};

const state = {
  status: 'all',
  query: '',
  selectMode: false,
  selected: new Set(),
};

function quoteRecipient(q, clientsById) {
  const client = q.client_id ? clientsById.get(q.client_id) : null;
  if (client) return clientName(client);
  const manual = q.recipient_manual;
  if (manual) {
    return manual.company_name || `${manual.first_name || ''} ${manual.last_name || ''}`.trim() || '';
  }
  return '';
}

export function render(container, ctx) {
  const quotes = store.getAll('quotes');
  const clientsById = new Map(store.getAll('clients').map(c => [c.id, c]));

  // Calcola totali & incassi reali per ciascun preventivo
  const enriched = quotes.map(q => {
    const details = store.getQuoteWithDetails(q.id);
    const totals = details
      ? calculateQuoteTotals(details.quote, details.items, details.extraServices)
      : { finalEffectiveTotal: Number(q.agreed_total) || 0 };
    const balance = calculatePaymentBalance(totals.finalEffectiveTotal, details?.payments || []);
    return {
      q,
      recipient: quoteRecipient(q, clientsById),
      effectiveTotal: totals.finalEffectiveTotal,
      collected: balance.collectedAmount,
      residual: balance.residualAmount,
    };
  });

  // KPI economici (escludono i preventivi rifiutati)
  const activeQuotes = enriched.filter(x => x.q.status !== 'rifiutato');
  const totalAgreed = activeQuotes.reduce((sum, x) => sum + x.effectiveTotal, 0);
  const totalCollected = activeQuotes.reduce((sum, x) => sum + x.collected, 0);
  const totalResidual = Math.max(0, totalAgreed - totalCollected);

  const qSearch = state.query.trim().toLowerCase();
  const filtered = enriched
    .filter(x => state.status === 'all' || (x.q.status || 'bozza') === state.status)
    .filter(x => !qSearch || `${x.q.quote_number || ''} ${x.q.title || ''} ${x.recipient} ${x.q.work_status || ''}`.toLowerCase().includes(qSearch))
    .sort((a, b) => String(b.q.issue_date || b.q.created_at || '').localeCompare(String(a.q.issue_date || a.q.created_at || '')));

  const visibleIds = new Set(filtered.map(x => x.q.id));
  for (const id of [...state.selected]) {
    if (!visibleIds.has(id)) state.selected.delete(id);
  }

  container.innerHTML = `
    ${header({
      title: 'Preventivi',
      subtitle: `${quotes.length} in archivio · ${eur(totalCollected)} incassati`,
      back: ctx.canGoBack,
      initial: ctx.initial,
      right: `<button type="button" class="m-link" id="mq-sel-toggle">${state.selectMode ? 'Fine' : 'Seleziona'}</button>`,
    })}
    <div class="m-page">
      ${state.selectMode ? `
        <div class="m-card m-card-compact" style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
          <span class="m-small"><strong>${state.selected.size}</strong> selezionati</span>
          <button type="button" class="m-btn m-btn-sm m-btn-danger m-btn-auto" id="mq-bulk-del" ${state.selected.size === 0 ? 'disabled' : ''}>Elimina (${state.selected.size})</button>
        </div>` : ''}

      <div class="m-hero-grid">
        <div class="m-hero">
          <div>
            <span class="m-hero-label">Concordato attivo</span>
            <span class="m-hero-value">${eur(totalAgreed)}</span>
          </div>
          <span class="m-hero-foot">${activeQuotes.length} ${activeQuotes.length === 1 ? 'preventivo' : 'preventivi'}</span>
        </div>

        <div class="m-hero m-light">
          <div class="m-hero-split">
            <div class="m-hero-line"><span class="m-tone-sec">Incassato</span><span class="m-tone-green">${eur(totalCollected)}</span></div>
            <div class="m-hero-line"><span class="m-tone-sec">Residuo</span><span class="${totalResidual > 0 ? 'm-tone-amber' : 'm-tone-sec'}">${eur(totalResidual)}</span></div>
          </div>
          <span class="m-hero-foot">${totalAgreed > 0 ? `${Math.round((totalCollected / totalAgreed) * 100)}% incassato` : 'Nessun importo'}</span>
        </div>
      </div>

      <label class="m-search">
        ${mi('search', 18)}
        <input type="search" id="mq-q" placeholder="Cerca numero, titolo o cliente…" value="${esc(state.query)}" aria-label="Cerca preventivi" />
      </label>

      <div class="m-pills" data-no-tab-swipe role="group" aria-label="Filtra per stato">
        ${STATUS_FILTERS.map(([key, label]) => {
          const count = key === 'all' ? quotes.length : quotes.filter(q => (q.status || 'bozza') === key).length;
          return `<button type="button" class="m-pill" data-mq-status="${key}" aria-pressed="${state.status === key}">${label} (${count})</button>`;
        }).join('')}
      </div>

      <div class="m-list">
        ${filtered.length ? filtered.map(({ q, recipient, effectiveTotal, collected, residual }) => {
          const tone = QUOTE_TONE[q.status || 'bozza'] || '';
          const picked = state.selected.has(q.id);
          return `
            <button type="button" class="m-row" data-mq-open="${esc(q.id)}">
              ${state.selectMode
                ? `<span class="m-icon-badge ${picked ? 'green' : 'subtle'}">${picked ? mi('check', 18) : ''}</span>`
                : `<span class="m-icon-badge ${tone}">${mi('doc', 19)}</span>`}
              <span class="m-row-main">
                <span class="m-row-title">${esc(q.quote_number ? `${q.quote_number} · ` : '')}${esc(q.title || 'Preventivo')}</span>
                <span class="m-row-sub">${esc([
                  recipient,
                  q.work_status || '',
                  collected > 0 ? `incassato ${eur(collected)}` : '',
                  residual > 0 && q.status !== 'rifiutato' ? `residuo ${eur(residual)}` : '',
                ].filter(Boolean).join(' · ') || 'Tocca per stato e incassi')}</span>
              </span>
              <span class="m-row-end m-row-end-stack">
                <span class="m-amount">${eur(effectiveTotal)}</span>
                <span class="m-tag ${tone}">${esc(q.status || 'bozza')}</span>
              </span>
            </button>`;
        }).join('') : `<div class="m-empty">${qSearch || state.status !== 'all' ? 'Nessun preventivo trovato con questi filtri.' : 'Nessun preventivo in archivio.'}</div>`}
      </div>

      <div class="m-card m-card-compact">
        <p class="m-small m-mb-2">Tocca un preventivo per aggiornare stato, avanzamento e incassi. Per creare o esportare il PDF completo usa la Vista Desktop.</p>
        <button type="button" class="m-btn m-btn-sm m-btn-block" id="mq-open-desktop">${mi('monitor', 17)} Editor PDF su Desktop</button>
      </div>
    </div>`;

  container.querySelector('#mq-q')?.addEventListener('input', (e) => {
    state.query = e.target.value;
    ctx.refresh();
    const inp = container.querySelector('#mq-q');
    if (inp) {
      inp.focus();
      try { inp.setSelectionRange(inp.value.length, inp.value.length); } catch { /* ignore */ }
    }
  });

  container.querySelectorAll('[data-mq-status]').forEach(btn => {
    btn.addEventListener('click', () => {
      hapticLight();
      state.status = btn.dataset.mqStatus;
      ctx.refresh();
    });
  });

  container.querySelector('#mq-sel-toggle')?.addEventListener('click', () => {
    hapticLight();
    state.selectMode = !state.selectMode;
    if (!state.selectMode) state.selected.clear();
    ctx.refresh();
  });

  container.querySelector('#mq-bulk-del')?.addEventListener('click', () => {
    const ids = [...state.selected];
    if (!ids.length) return;
    store.runBatch(() => { for (const id of ids) store.moveToTrash('quotes', id); });
    state.selected.clear();
    state.selectMode = false;
    hapticWarning();
    showToastWithAction(`${ids.length} preventivi spostati nel cestino.`, 'Annulla', () => {
      store.runBatch(() => { for (const id of ids) store.restoreFromTrash('quotes', id); });
      hapticSuccess();
      ctx.refresh();
    }, { durationMs: 6000 });
    ctx.refresh();
  });

  container.querySelectorAll('[data-mq-open]').forEach(btn => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.mqOpen;
      if (state.selectMode) {
        hapticLight();
        if (state.selected.has(id)) state.selected.delete(id);
        else state.selected.add(id);
        ctx.refresh();
        return;
      }
      hapticLight();
      openQuotePaymentSheet(id, { onChange: () => ctx.refresh() });
    });
  });

  container.querySelector('#mq-open-desktop')?.addEventListener('click', () => setUiMode('desktop'));
}
