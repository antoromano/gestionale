// src/mobile/views/m-subscriptions.js
// Sotto-tab Lavoro -> Abbonamenti (`finance_transactions` filtrate con isRecurringParent):
// - Integrata con il Motore Temporale Unificato (Giorno | Settimana | Mese)
// - Mostra chiaramente SIA il Totale in scadenza nel periodo selezionato (getRecurrenceDates)
//   SIA il Costo equivalente normalizzato (giornaliero / settimanale / mensile / annuale)
// - Lista abbonamenti attivi e sospesi editabili con openTransactionSheet + ⚙ Impostazioni Abbonamenti.

import { store } from '../../services/store.js';
import {
  FREQUENCY_LABELS,
  isRecurringParent,
  getRecurrenceStart,
  getRecurrenceDates,
  normalizeFrequency,
  round2,
  toCents,
} from '../../services/finances.js';
import { showToast } from '../../utils/toast.js';
import { hapticLight, hapticSuccess } from '../haptics.js';
import {
  getPeriodRange,
  renderTimeScopeBar,
  bindTimeScopeBar,
} from '../time-scope.js';
import { header, openSheet, mi, esc, todayIso, relativeDay, eur } from '../ui.js';
import { openTransactionSheet } from '../forms.js';

const state = {
  scope: 'month', // 'day' | 'week' | 'month'
  anchorIso: null,
  showSuspended: true,
  includeIncome: false,
};

// ---------------------------------------------------------------------------
// Logica PURA testabile: scadenze nel periodo vs costo equivalente normalizzato
// ---------------------------------------------------------------------------

export function annualizedAmount(amount, frequency) {
  const f = normalizeFrequency(frequency);
  const val = Math.abs(Number(amount) || 0);
  if (f === 'weekly') return val * 52;
  if (f === 'monthly') return val * 12;
  if (f === 'yearly') return val;
  return 0;
}

/**
 * Calcola le metriche degli abbonamenti/ricorrenze (`finance_transactions` con `isRecurringParent`):
 * - `dueInPeriod`: somma esatta delle occorrenze che cadono tra [startIso, endIso] via `getRecurrenceDates`
 * - `normalizedDaily` / `normalizedWeekly` / `normalizedMonthly` / `normalizedYearly`:
 *   costo equivalente normalizzato dei soli abbonamenti attivi (non sospesi)
 * - `normalizedForScope`: equivalente coerente con lo scope attivo ('day' | 'week' | 'month')
 */
export function summarizeSubscriptionsForPeriod(
  transactions = [],
  { scope = 'month', startIso, endIso, includeIncome = false } = {},
) {
  const parents = (transactions || [])
    .filter(tx => isRecurringParent(tx))
    .filter(tx => includeIncome || tx.type !== 'income');

  let activeCount = 0;
  let suspendedCount = 0;
  let dueExpenseCents = 0;
  let dueIncomeCents = 0;
  let occurrencesCount = 0;
  let annualExpense = 0;
  let annualIncome = 0;

  const items = parents.map(tx => {
    const suspended = Boolean(tx.is_suspended);
    const freq = normalizeFrequency(tx.recurrence_frequency);
    const amount = Math.abs(Number(tx.amount) || 0);
    const cents = Math.abs(toCents(amount));
    const isInc = tx.type === 'income';
    const occurrences = !suspended && startIso && endIso
      ? getRecurrenceDates(
          { start: getRecurrenceStart(tx), frequency: freq, end: tx.recurrence_end_date },
          startIso,
          endIso,
        )
      : [];

    const dueTotal = (occurrences.length * cents) / 100;
    const annual = suspended ? 0 : annualizedAmount(amount, freq);
    const monthlyEq = round2(annual / 12);

    if (suspended) {
      suspendedCount++;
    } else {
      activeCount++;
      occurrencesCount += occurrences.length;
      if (isInc) {
        dueIncomeCents += occurrences.length * cents;
        annualIncome += annual;
      } else {
        dueExpenseCents += occurrences.length * cents;
        annualExpense += annual;
      }
    }

    return {
      tx,
      frequency: freq,
      suspended,
      isIncome: isInc,
      amount,
      occurrences,
      dueTotal,
      monthlyEquivalent: monthlyEq,
    };
  });

  const normalizedDaily = round2(annualExpense / 365);
  const normalizedWeekly = round2(annualExpense / 52);
  const normalizedMonthly = round2(annualExpense / 12);
  const normalizedYearly = round2(annualExpense);

  const normalizedForScope =
    scope === 'day'
      ? normalizedDaily
      : scope === 'week'
        ? normalizedWeekly
        : normalizedMonthly;

  return {
    items,
    activeCount,
    suspendedCount,
    occurrencesCount,
    dueExpenseInPeriod: dueExpenseCents / 100,
    dueIncomeInPeriod: dueIncomeCents / 100,
    dueInPeriod: dueExpenseCents / 100,
    normalizedDaily,
    normalizedWeekly,
    normalizedMonthly,
    normalizedYearly,
    normalizedIncomeMonthly: round2(annualIncome / 12),
    normalizedForScope,
  };
}

// ---------------------------------------------------------------------------
// ⚙ Impostazioni Abbonamenti
// ---------------------------------------------------------------------------

function openSubscriptionsSettingsSheet(onChange) {
  openSheet({
    title: 'Impostazioni Abbonamenti',
    body: `
      <label class="m-switch-row m-field" for="sub-set-susp">
        <span>
          <span class="m-switch-title">Mostra abbonamenti sospesi</span>
          <span class="m-hint">Visualizza in elenco anche le ricorrenze messe in pausa.</span>
        </span>
        <input type="checkbox" class="m-ios-switch" id="sub-set-susp" ${state.showSuspended ? 'checked' : ''} />
      </label>

      <label class="m-switch-row m-field" for="sub-set-inc">
        <span>
          <span class="m-switch-title">Includi entrate ricorrenti</span>
          <span class="m-hint">Mostra insieme alle uscite anche canoni e entrate mensili/annuali.</span>
        </span>
        <input type="checkbox" class="m-ios-switch" id="sub-set-inc" ${state.includeIncome ? 'checked' : ''} />
      </label>

      <div class="m-field m-mt-2">
        <button type="button" class="m-btn m-btn-block" id="sub-sync-due">${mi('refresh', 18)} Genera scadenze maturate ad oggi</button>
        <div class="m-hint">Crea i movimenti mancanti per gli abbonamenti già scaduti fino a oggi.</div>
      </div>`,
    footer: '<button type="button" class="m-btn m-btn-primary" id="sub-set-save">Applica</button>',
    onMount(el, close) {
      el.querySelector('#sub-sync-due')?.addEventListener('click', () => {
        const created = store.generateDueRecurrences?.() || 0;
        hapticSuccess();
        showToast(
          created > 0
            ? `Generate ${created} ${created === 1 ? 'scadenza maturata' : 'scadenze maturate'}.`
            : 'Tutte le scadenze fino a oggi sono già aggiornate.',
          'success',
          2800,
        );
        onChange?.();
      });

      el.querySelector('#sub-set-save').addEventListener('click', () => {
        state.showSuspended = Boolean(el.querySelector('#sub-set-susp').checked);
        state.includeIncome = Boolean(el.querySelector('#sub-set-inc').checked);
        hapticSuccess();
        close();
        onChange?.();
      });
    },
  });
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

export function render(container, ctx) {
  const today = todayIso();
  if (!state.anchorIso) state.anchorIso = today;

  const range = getPeriodRange(state.scope, state.anchorIso);
  const summary = summarizeSubscriptionsForPeriod(store.getAll('finance_transactions'), {
    scope: state.scope,
    startIso: range.startIso,
    endIso: range.endIso,
    includeIncome: state.includeIncome,
  });

  const activeItems = summary.items
    .filter(x => !x.suspended)
    .sort((a, b) => b.occurrences.length - a.occurrences.length || b.monthlyEquivalent - a.monthlyEquivalent);
  const suspendedItems = summary.items.filter(x => x.suspended);

  const scopeNormLabel =
    state.scope === 'day'
      ? 'Equivalente giornaliero'
      : state.scope === 'week'
        ? 'Equivalente settimanale'
        : 'Equivalente mensile';

  container.innerHTML = `
    ${header({
      title: 'Abbonamenti',
      subtitle: `${summary.activeCount} ${summary.activeCount === 1 ? 'attivo' : 'attivi'} · ${eur(summary.normalizedMonthly, { decimals: 2 })}/mese`,
      back: ctx.canGoBack,
      initial: ctx.initial,
      right: `
        <button type="button" class="m-icon-btn" id="msub-settings" aria-label="Impostazioni Abbonamenti">${mi('settings', 19)}</button>
        <button type="button" class="m-icon-btn" id="msub-add" aria-label="Nuovo abbonamento">${mi('plus', 20)}</button>`,
    })}
    <div class="m-page">
      ${renderTimeScopeBar({ scope: state.scope, anchorIso: state.anchorIso, idPrefix: 'subs' })}

      <div class="m-hero-grid">
        <div class="m-hero">
          <div>
            <span class="m-hero-label">In scadenza nel periodo</span>
            <span class="m-hero-value">${eur(summary.dueExpenseInPeriod, { decimals: 2 })}</span>
          </div>
          <span class="m-hero-foot">${summary.occurrencesCount} ${summary.occurrencesCount === 1 ? 'addebito previsto' : 'addebiti previsti'}</span>
        </div>

        <div class="m-hero m-light">
          <div>
            <span class="m-hero-label">${scopeNormLabel}</span>
            <span class="m-hero-value">${eur(summary.normalizedForScope, { decimals: 2 })}</span>
          </div>
          <span class="m-hero-foot">Anno: ${eur(summary.normalizedYearly)} · Mese: ${eur(summary.normalizedMonthly, { decimals: 2 })}</span>
        </div>
      </div>

      <div class="m-stat-grid">
        <div class="m-stat">
          <span class="m-stat-label">Settimanale</span>
          <span class="m-stat-value m-stat-value-sm">${eur(summary.normalizedWeekly, { decimals: 2 })}</span>
        </div>
        <div class="m-stat">
          <span class="m-stat-label">Mensile</span>
          <span class="m-stat-value m-stat-value-sm">${eur(summary.normalizedMonthly, { decimals: 2 })}</span>
        </div>
        <div class="m-stat">
          <span class="m-stat-label">Annuale</span>
          <span class="m-stat-value m-stat-value-sm">${eur(summary.normalizedYearly)}</span>
        </div>
      </div>

      <section class="m-section">
        <div class="m-section-head">
          <h2>Attivi (${activeItems.length})</h2>
          <button type="button" class="m-link" id="msub-add-inline">+ Nuovo</button>
        </div>
        <div class="m-list">
          ${activeItems.length ? activeItems.map(item => {
            const { tx, frequency, occurrences, monthlyEquivalent, isIncome } = item;
            const nextInPeriod = occurrences[0];
            return `
              <button type="button" class="m-row" data-msub-edit="${esc(tx.id)}">
                <span class="m-icon-badge ${isIncome ? 'green' : (occurrences.length ? 'amber' : '')}">${mi('refresh', 18)}</span>
                <span class="m-row-main">
                  <span class="m-row-title">${esc(tx.description || tx.category || 'Abbonamento')}</span>
                  <span class="m-row-sub">${esc([
                    FREQUENCY_LABELS[frequency] || frequency,
                    tx.category || '',
                    nextInPeriod ? `scade ${relativeDay(nextInPeriod).toLowerCase()}` : 'nessuna scadenza nel periodo',
                  ].filter(Boolean).join(' · '))}</span>
                </span>
                <span class="m-row-end m-row-end-stack">
                  <span class="m-amount ${isIncome ? 'm-in' : ''}">${isIncome ? '+' : '−'}${eur(tx.amount, { decimals: 2 })}</span>
                  <span class="m-small">${eur(monthlyEquivalent, { decimals: 2 })}/m</span>
                </span>
              </button>`;
          }).join('') : '<div class="m-empty">Nessun abbonamento attivo. Tocca "+" per registrare un costo o canone ricorrente.</div>'}
        </div>
      </section>

      ${state.showSuspended && suspendedItems.length ? `
        <section class="m-section">
          <div class="m-section-head">
            <h2>Sospesi (${suspendedItems.length})</h2>
          </div>
          <div class="m-list">
            ${suspendedItems.map(({ tx, frequency, isIncome }) => `
              <button type="button" class="m-row" data-msub-edit="${esc(tx.id)}">
                <span class="m-icon-badge subtle">${mi('clock', 18)}</span>
                <span class="m-row-main">
                  <span class="m-row-title m-tone-sec">${esc(tx.description || tx.category || 'Abbonamento')}</span>
                  <span class="m-row-sub">${esc([FREQUENCY_LABELS[frequency] || frequency, 'In pausa'].join(' · '))}</span>
                </span>
                <span class="m-row-end">
                  <span class="m-tag">Sospeso</span>
                  <span class="m-amount ${isIncome ? 'm-in' : ''}">${eur(tx.amount, { decimals: 2 })}</span>
                </span>
              </button>`).join('')}
          </div>
        </section>` : ''}
    </div>`;

  const onChange = () => ctx.refresh();

  bindTimeScopeBar(container, {
    scope: state.scope,
    anchorIso: state.anchorIso,
    idPrefix: 'subs',
    onChange: ({ scope, anchorIso }) => {
      state.scope = scope;
      state.anchorIso = anchorIso;
      ctx.refresh();
    },
  });

  const openNew = () => {
    hapticLight();
    openTransactionSheet(null, {
      type: 'expense',
      defaults: { is_recurring: true, recurrence_frequency: 'monthly', category: 'Software & Abbonamenti' },
      onChange,
    });
  };

  container.querySelector('#msub-add')?.addEventListener('click', openNew);
  container.querySelector('#msub-add-inline')?.addEventListener('click', openNew);
  container.querySelector('#msub-settings')?.addEventListener('click', () => {
    hapticLight();
    openSubscriptionsSettingsSheet(onChange);
  });
  container.querySelectorAll('[data-msub-edit]').forEach(btn => {
    btn.addEventListener('click', () => {
      const tx = store.getById('finance_transactions', btn.dataset.msubEdit);
      if (tx) openTransactionSheet(tx, { onChange });
    });
  });
}
