// src/mobile/time-scope.js
// Motore Temporale Unificato (Giorno | Settimana | Mese + opzione allTime)
// condiviso tra Agenda, Soldi, Compravendita e Abbonamenti.
// Aritmetica 100% UTC-safe su stringhe ISO YYYY-MM-DD (zero bug di fuso orario).

import {
  localTodayIso,
  parseIsoDate,
  daysInMonth,
  addDaysIso,
  addMonthsClampedIso,
} from '../services/finances.js';
import { hapticLight } from './haptics.js';
import { mi, esc } from './ui.js';

export const TIME_SCOPES = ['day', 'week', 'month'];

const MONTHS_FULL = [
  'gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno',
  'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre',
];
const MONTHS_SHORT = ['gen', 'feb', 'mar', 'apr', 'mag', 'giu', 'lug', 'ago', 'set', 'ott', 'nov', 'dic'];
const WEEKDAYS_SHORT = ['dom', 'lun', 'mar', 'mer', 'gio', 'ven', 'sab'];

const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : '');

function formatIso(y, m, d) {
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

export function normalizeScope(scope, { allowAllTime = false } = {}) {
  if (allowAllTime && scope === 'allTime') return 'allTime';
  return TIME_SCOPES.includes(scope) ? scope : 'month';
}

export function getMondayIso(iso = localTodayIso()) {
  const p = parseIsoDate(iso) || parseIsoDate(localTodayIso());
  const wd = new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay();
  const diff = wd === 0 ? -6 : 1 - wd;
  return addDaysIso(formatIso(p.y, p.m, p.d), diff);
}

/**
 * Calcola l'intervallo [startIso, endIso], l'etichetta leggibile e l'elenco giorni[]
 * per uno scope ('day' | 'week' | 'month' | 'allTime') centrato su anchorIso.
 */
export function getPeriodRange(scope = 'month', anchorIso = localTodayIso()) {
  const safeAnchor = parseIsoDate(anchorIso) ? String(anchorIso).slice(0, 10) : localTodayIso();
  const p = parseIsoDate(safeAnchor);

  if (scope === 'allTime') {
    return {
      scope: 'allTime',
      anchorIso: safeAnchor,
      startIso: '0000-01-01',
      endIso: '9999-12-31',
      label: 'Tutti i mesi',
      days: [],
    };
  }

  if (scope === 'day') {
    const wd = WEEKDAYS_SHORT[new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay()];
    return {
      scope: 'day',
      anchorIso: safeAnchor,
      startIso: safeAnchor,
      endIso: safeAnchor,
      label: `${cap(wd)} ${p.d} ${MONTHS_SHORT[p.m - 1]} ${p.y}`,
      days: [safeAnchor],
    };
  }

  if (scope === 'week') {
    const startIso = getMondayIso(safeAnchor);
    const days = Array.from({ length: 7 }, (_, i) => addDaysIso(startIso, i));
    const endIso = days[6];
    const sp = parseIsoDate(startIso);
    const ep = parseIsoDate(endIso);

    let label;
    if (sp.y === ep.y && sp.m === ep.m) {
      label = `${sp.d}–${ep.d} ${MONTHS_SHORT[sp.m - 1]} ${sp.y}`;
    } else if (sp.y === ep.y) {
      label = `${sp.d} ${MONTHS_SHORT[sp.m - 1]} – ${ep.d} ${MONTHS_SHORT[ep.m - 1]} ${ep.y}`;
    } else {
      label = `${sp.d} ${MONTHS_SHORT[sp.m - 1]} ${sp.y} – ${ep.d} ${MONTHS_SHORT[ep.m - 1]} ${ep.y}`;
    }

    return {
      scope: 'week',
      anchorIso: safeAnchor,
      startIso,
      endIso,
      label,
      days,
    };
  }

  // Default: 'month'
  const totalDays = daysInMonth(p.y, p.m);
  const startIso = formatIso(p.y, p.m, 1);
  const endIso = formatIso(p.y, p.m, totalDays);
  const days = Array.from({ length: totalDays }, (_, i) => formatIso(p.y, p.m, i + 1));

  return {
    scope: 'month',
    anchorIso: safeAnchor,
    startIso,
    endIso,
    label: `${cap(MONTHS_FULL[p.m - 1])} ${p.y}`,
    days,
  };
}

/** Sposta anchorIso avanti/indietro di delta periodi in base allo scope. */
export function shiftPeriod(scope = 'month', anchorIso = localTodayIso(), delta = 0) {
  const safeAnchor = parseIsoDate(anchorIso) ? String(anchorIso).slice(0, 10) : localTodayIso();
  const n = Number(delta) || 0;
  if (!n || scope === 'allTime') return safeAnchor;
  if (scope === 'day') return addDaysIso(safeAnchor, n);
  if (scope === 'week') return addDaysIso(safeAnchor, n * 7);
  return addMonthsClampedIso(safeAnchor, n);
}

/** Verifica se una data/timestamp ISO cade dentro [startIso, endIso] (estremi inclusi). */
export function isDateInRange(iso, startIso, endIso) {
  if (!iso) return false;
  const d = String(iso).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
  return d >= startIso && d <= endIso;
}

/** Renderizza il selettore compatto `Giorno | Settimana | Mese` + barra `< periodo >` + `Oggi`. */
export function renderTimeScopeBar({
  scope = 'month',
  anchorIso = localTodayIso(),
  allTime = false,
  allTimeLabel = 'Tutti i mesi',
  idPrefix = 'ts',
} = {}) {
  const today = localTodayIso();
  const effectiveScope = allTime ? 'allTime' : normalizeScope(scope);
  const range = getPeriodRange(effectiveScope, anchorIso);
  const containsToday = !allTime && isDateInRange(today, range.startIso, range.endIso);

  return `
    <div class="m-time-scope" data-ts-root="${esc(idPrefix)}">
      <div class="m-seg m-ts-seg" role="group" aria-label="Intervallo temporale">
        ${[
          ['day', 'Giorno'],
          ['week', 'Settimana'],
          ['month', 'Mese'],
        ].map(([key, label]) => `
          <button type="button" data-ts-scope="${key}" aria-pressed="${!allTime && effectiveScope === key ? 'true' : 'false'}">${label}</button>`).join('')}
      </div>

      <div class="m-period-bar m-ts-period">
        <button type="button" class="m-icon-btn m-icon-btn-sm" data-ts-shift="-1" aria-label="Periodo precedente" ${allTime ? 'disabled' : ''}>${mi('back', 18)}</button>
        <div class="m-period-title">
          <span>${esc(allTime ? allTimeLabel : range.label)}</span>
          ${allTime
            ? '<button type="button" class="m-link m-ts-today" data-ts-exit-all>Torna al mese</button>'
            : (!containsToday ? '<button type="button" class="m-link m-ts-today" data-ts-today>Oggi</button>' : '')}
        </div>
        <button type="button" class="m-icon-btn m-icon-btn-sm" data-ts-shift="1" aria-label="Periodo successivo" ${allTime ? 'disabled' : ''}>${mi('chevron', 18)}</button>
      </div>
    </div>`;
}

/** Collega i listener del selettore temporale. */
export function bindTimeScopeBar(container, { scope = 'month', anchorIso = localTodayIso(), allTime = false, idPrefix = 'ts', onChange } = {}) {
  const root = container.querySelector(`[data-ts-root="${idPrefix}"]`);
  if (!root) return;

  root.querySelectorAll('[data-ts-scope]').forEach(btn => {
    btn.addEventListener('click', () => {
      const nextScope = btn.dataset.tsScope;
      hapticLight();
      onChange?.({ scope: nextScope, anchorIso, allTime: false });
    });
  });

  root.querySelectorAll('[data-ts-shift]').forEach(btn => {
    btn.addEventListener('click', () => {
      if (allTime) return;
      const delta = Number(btn.dataset.tsShift) || 0;
      hapticLight();
      onChange?.({ scope, anchorIso: shiftPeriod(scope, anchorIso, delta), allTime: false });
    });
  });

  root.querySelector('[data-ts-today]')?.addEventListener('click', () => {
    hapticLight();
    onChange?.({ scope, anchorIso: localTodayIso(), allTime: false });
  });

  root.querySelector('[data-ts-exit-all]')?.addEventListener('click', () => {
    hapticLight();
    onChange?.({ scope: 'month', anchorIso: localTodayIso(), allTime: false });
  });
}
