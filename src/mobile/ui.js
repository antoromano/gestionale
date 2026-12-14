// src/mobile/ui.js
// Componenti UI nativi iOS per la vista Mobile: icone vettoriali coerenti,
// header leggero con Search bar compatta + Avatar Drawer + Collapsing Title,
// Bottom Sheet con curva iOS 260ms, swipe-to-dismiss, fix tastiera iOS e
// formSheet con iOS Action Sheet / Picker ricercabile e API reattiva setFieldOptions().

import { escapeHtml } from '../utils/formatters.js';
import { localTodayIso } from '../services/finances.js';
import { hapticLight, hapticSuccess } from './haptics.js';

export const esc = escapeHtml;

// ---------------------------------------------------------------------------
// Sistema Icone Vettoriali Lineari/iOS (tratto coerente, zero emoji nei controlli)
// ---------------------------------------------------------------------------
const P = {
  home: '<path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V21h14V9.5"/><path d="M10 21v-6h4v6"/>',
  calendar: '<rect x="3" y="4.5" width="18" height="16.5" rx="2.5"/><path d="M16 2.5v4M8 2.5v4M3 10h18"/>',
  tasks: '<rect x="3" y="3" width="18" height="18" rx="4.5"/><path d="m8 12.2 2.8 2.8 5.2-6"/>',
  body: '<path d="M22 12h-4l-3 9L9 3l-3 9H2"/>',
  ai: '<path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z"/><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  chevron: '<path d="m9 6 6 6-6 6"/>',
  chevronDown: '<path d="m6 9 6 6 6-6"/>',
  back: '<path d="m15 6-6 6 6 6"/>',
  arrowLeft: '<path d="M19 12H5"/><path d="m12 19-7-7 7-7"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  close: '<path d="M18 6 6 18M6 6l12 12"/>',
  wallet: '<rect x="3" y="6" width="18" height="14" rx="3"/><path d="M3 10h18"/><path d="M16 15h2"/><path d="M6 6V5a2 2 0 0 1 2-2h9"/>',
  note: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6"/><path d="M8 13h8M8 17h5"/>',
  briefcase: '<rect x="3" y="7" width="18" height="13" rx="2.5"/><path d="M9 7V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2"/><path d="M3 13h18"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4.4 3.6-7 8-7s8 2.6 8 7"/>',
  userPlus: '<circle cx="9" cy="8" r="4"/><path d="M2 21c0-4 3.1-6.5 7-6.5s7 2.5 7 6.5"/><path d="M19 8v6M16 11h6"/>',
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',
  camera: '<path d="M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z"/><circle cx="12" cy="13.5" r="3.5"/>',
  send: '<path d="M4 12 20 4l-6 16-3-7z"/><path d="m11 13 9-9"/>',
  inbox: '<path d="M3 13h5l1.5 3h5L16 13h5"/><path d="M5 5h14l2 8v6a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-6z"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  moon: '<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/>',
  scale: '<rect x="3" y="3" width="18" height="18" rx="4"/><path d="M8 9a5 5 0 0 1 8 0l-3 3"/>',
  flame: '<path d="M12 22c4 0 7-2.7 7-6.7 0-3.7-2.6-6.4-4.4-8.3-.3 2.2-1.4 3.6-2.6 4.3C12.5 8 11 5 8.5 2.5 8.5 6 5 9 5 15.3 5 19.3 8 22 12 22z"/>',
  bolt: '<path d="M13 2 4 14h7l-1 8 9-12h-7z"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  sliders: '<path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6"/>',
  trash: '<path d="M3 6h18M8 6V4h8v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>',
  restore: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/>',
  edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
  refresh: '<path d="M21 12a9 9 0 1 1-2.6-6.4L21 8"/><path d="M21 3v5h-5"/>',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5M21 12H9"/>',
  monitor: '<rect x="2" y="4" width="20" height="13" rx="2"/><path d="M8 21h8M12 17v4"/>',
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
  devil: '<path d="M4 4c0 3 1.5 5 3.5 6M20 4c0 3-1.5 5-3.5 6"/><circle cx="12" cy="14" r="7"/><path d="M9.5 13h.01M14.5 13h.01M9.5 16.5c1.5 1 3.5 1 5 0"/>',
  doc: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6"/>',
  pin: '<path d="M12 17v5"/><path d="M9 3h6l-1 6 3 3v2H7v-2l3-3z"/>',
  phone: '<path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.4 2.1L8.1 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.8.7A2 2 0 0 1 22 16.9z"/>',
  mail: '<rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="m3 7 9 6 9-6"/>',
  alert: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/>',
  package: '<path d="m16.5 9.4-9-5.2"/><path d="M21 16V8a2 2 0 0 0-1-1.7l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.7l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><path d="M3.3 7 12 12l8.7-5M12 22V12"/>',
  arrowUpRight: '<path d="M7 17 17 7"/><path d="M7 7h10v10"/>',
  folder: '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
};

export function mi(name, size = 22, sw = 1.85) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${P[name] || P.note}</svg>`;
}

// ---------------------------------------------------------------------------
// Date e Numeri
// ---------------------------------------------------------------------------

export const todayIso = () => localTodayIso();

export function addDays(iso, n) {
  const [y, m, d] = String(iso).slice(0, 10).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  return dt.toISOString().slice(0, 10);
}

export function dayOf(value) {
  if (!value) return '';
  const s = String(value);
  if (/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2})?)?$/.test(s)) return s.slice(0, 10);
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return s.slice(0, 10);
  return localTodayIso(d);
}

export function timeOf(value) {
  if (!value) return '';
  const s = String(value);
  const local = s.match(/^\d{4}-\d{2}-\d{2}T(\d{2}:\d{2})/);
  if (local && !/[zZ]|[+-]\d{2}:?\d{2}$/.test(s)) return local[1];
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return '';
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

const WEEKDAYS = ['dom', 'lun', 'mar', 'mer', 'gio', 'ven', 'sab'];
const WEEKDAYS_LONG = ['domenica', 'lunedì', 'martedì', 'mercoledì', 'giovedì', 'venerdì', 'sabato'];
const MONTHS = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];

export function weekdayShort(iso) {
  const [y, m, d] = String(iso).split('-').map(Number);
  return WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
}

export function longDate(iso = todayIso()) {
  const [y, m, d] = String(iso).split('-').map(Number);
  const wd = WEEKDAYS_LONG[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  return `${wd} ${d} ${MONTHS[m - 1]}`;
}

export function relativeDay(iso) {
  const t = todayIso();
  if (iso === t) return 'Oggi';
  if (iso === addDays(t, 1)) return 'Domani';
  if (iso === addDays(t, -1)) return 'Ieri';
  const [, m, d] = String(iso).split('-').map(Number);
  return `${weekdayShort(iso)} ${d} ${(MONTHS[m - 1] || '').slice(0, 3)}`;
}

export function greeting(now = new Date()) {
  const h = now.getHours();
  if (h < 5) return 'Buonanotte';
  if (h < 13) return 'Buongiorno';
  if (h < 18) return 'Buon pomeriggio';
  return 'Buonasera';
}

export function eur(value, { sign = false, decimals = 0 } = {}) {
  const n = Number(value) || 0;
  const abs = Math.abs(n).toLocaleString('it-IT', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
  const prefix = n < 0 ? '−' : (sign && n > 0 ? '+' : '');
  return `${prefix}${abs} €`;
}

export function num(value, decimals = 1) {
  if (value === null || value === undefined || value === '' || Number.isNaN(Number(value))) return null;
  return Number(value).toLocaleString('it-IT', { maximumFractionDigits: decimals });
}

// ---------------------------------------------------------------------------
// To-do & Clienti
// ---------------------------------------------------------------------------

export function prioBadge(priority) {
  const p = String(priority || 'media');
  if (p === 'urgente' || p === 'alta') return `<span class="m-prio h" title="Priorità ${esc(p)}">H</span>`;
  if (p === 'bassa') return '<span class="m-prio l" title="Priorità bassa">L</span>';
  return '<span class="m-prio m" title="Priorità media">M</span>';
}

export function isOverdue(todo, now = new Date()) {
  if (!todo || todo.is_completed || !todo.due_date) return false;
  const day = dayOf(todo.due_date);
  const t = todayIso();
  if (day < t) return true;
  if (day > t) return false;
  const time = timeOf(todo.due_date);
  if (!time || time === '00:00') return false;
  const [h, m] = time.split(':').map(Number);
  return h * 60 + m < now.getHours() * 60 + now.getMinutes();
}

export function dueLabel(todo) {
  if (!todo?.due_date) return '';
  const day = dayOf(todo.due_date);
  const time = timeOf(todo.due_date);
  return `${relativeDay(day)}${time && time !== '00:00' ? ` · ${time}` : ''}`;
}

export function clientName(c) {
  if (!c) return '';
  return c.company_name || `${c.first_name || ''} ${c.last_name || ''}`.trim() || 'Cliente';
}

export function checkButton(checked, attrs = '') {
  return `<button type="button" class="m-check" role="checkbox" aria-checked="${checked ? 'true' : 'false'}" ${attrs}>${mi('check', 15, 3)}</button>`;
}

// ---------------------------------------------------------------------------
// Header iOS Leggero: Search Pill + Avatar Drawer + Collapsing Title (root)
// oppure < Indietro + Titolo compatto (sottoviste di dettaglio)
// ---------------------------------------------------------------------------

function renderHeaderSignals(subtitle) {
  if (!subtitle) return '';
  const parts = String(subtitle)
    .split(/\s*[·•]\s*/)
    .map(s => s.trim())
    .filter(Boolean);
  if (!parts.length) return '';
  return `
    <div class="m-header-signals" aria-label="Indicatori sezione">
      ${parts.map((part, idx) => {
        let tone = '';
        if (/scadut|ritardo|errore|negativ/i.test(part)) tone = 'is-danger';
        else if (/attiv|pront|svolt|incassat|oggi/i.test(part)) tone = 'is-accent';
        else if (idx === 0 && /\d/.test(part)) tone = 'is-accent';
        return `<span class="m-signal-pill ${tone}"><span class="m-signal-dot" aria-hidden="true"></span>${esc(part)}</span>`;
      }).join('')}
    </div>`;
}

export function header({
  title,
  subtitle = '',
  back = false,
  backLabel = 'Indietro',
  right = '',
  profile = true,
  search = true,
  initial = 'G',
}) {
  if (back) {
    return `
      <header class="m-header m-header-sub m-header-centered" data-m-header>
        <div class="m-header-sub-top">
          <button type="button" class="m-back-pill" data-m-back aria-label="${esc(backLabel)}">
            ${mi('back', 20, 2.2)}
            <span>${esc(backLabel)}</span>
          </button>
          <div class="m-header-actions">
            ${right}
          </div>
        </div>
        <div class="m-header-title-wrap">
          <div class="m-header-title-row">
            <h1>${esc(title)}</h1>
            <span class="m-header-inline-settings" data-m-title-settings></span>
          </div>
          ${renderHeaderSignals(subtitle)}
        </div>
      </header>`;
  }

  return `
    <header class="m-header m-header-root m-header-centered" data-m-header>
      <div class="m-header-top">
        <span class="m-header-spacer"></span>
        <span class="m-header-collapsed-title" aria-hidden="true">${esc(title)}</span>
        <div class="m-header-actions">
          ${right}
        </div>
      </div>
      <div class="m-header-title-wrap">
        <div class="m-header-title-row">
          <h1>${esc(title)}</h1>
          <span class="m-header-inline-settings" data-m-title-settings></span>
        </div>
        ${renderHeaderSignals(subtitle)}
      </div>
    </header>`;
}

// ---------------------------------------------------------------------------
// Bottom Sheet iOS Autentico (un solo sheet attivo, swipe-to-dismiss + velocity,
// auto-scroll input sopra tastiera e tap-to-blur sicuro fuori da elementi interattivi)
// ---------------------------------------------------------------------------

let activeSheetController = null;
export const isSheetOpen = () => Boolean(activeSheetController);

const prefersReducedMotion = () =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export function openSheet({ title, body, footer = '', onMount = null, onClose = null }) {
  // Apple HIG (sheets.md): mai sovrapporre due sheet; chiudi subito l'eventuale sheet precedente
  if (activeSheetController) {
    activeSheetController.close({ immediate: true });
  }

  const wrap = document.createElement('div');
  wrap.className = 'm-sheet-backdrop';
  wrap.innerHTML = `
    <div class="m-sheet" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      <div class="m-sheet-grabber-zone" data-sheet-drag aria-hidden="true">
        <div class="m-sheet-handle"></div>
      </div>
      <div class="m-sheet-head" data-sheet-drag>
        <h3>${esc(title)}</h3>
        <button type="button" class="m-icon-btn" data-sheet-close aria-label="Chiudi">${mi('close', 19)}</button>
      </div>
      <div class="m-sheet-body">${body}</div>
      ${footer ? `<div class="m-sheet-foot">${footer}</div>` : ''}
    </div>`;

  document.body.appendChild(wrap);
  const sheetEl = wrap.querySelector('.m-sheet');
  const bodyEl = wrap.querySelector('.m-sheet-body');
  const prevOverflow = document.body.style.overflow;
  document.body.style.overflow = 'hidden';

  if (prefersReducedMotion()) {
    wrap.classList.add('is-open');
  } else {
    requestAnimationFrame(() => {
      wrap.classList.add('is-open');
    });
  }

  let closed = false;
  const finalizeRemove = () => {
    if (!wrap.isConnected) return;
    wrap.remove();
  };

  const close = ({ immediate = false } = {}) => {
    if (closed) return;
    closed = true;
    if (activeSheetController?.el === wrap) {
      activeSheetController = null;
    }
    document.body.style.overflow = prevOverflow;
    document.removeEventListener('keydown', onKey);
    window.removeEventListener('blur', cancelDrag);
    detachWindowDrag();

    if (immediate || prefersReducedMotion()) {
      finalizeRemove();
      onClose?.();
      return;
    }

    sheetEl.classList.remove('is-dragging');
    sheetEl.style.transform = '';
    wrap.classList.remove('is-open');
    wrap.classList.add('is-closing');
    setTimeout(() => {
      finalizeRemove();
      onClose?.();
    }, 205);
  };

  const controller = { el: wrap, sheetEl, close };
  activeSheetController = controller;

  const onKey = (e) => {
    if (e.key === 'Escape') {
      const openPicker = sheetEl.querySelector('.m-picker-overlay');
      if (openPicker) {
        openPicker.remove();
        return;
      }
      close();
    }
  };
  document.addEventListener('keydown', onKey);

  // Chiusura tastiera sicura: blur() SOLO su backdrop, drag handle o elementi NON interattivi
  // (mai su button/a/input/textarea/select/label per non perdere mai il click su "Salva").
  wrap.addEventListener('pointerdown', (e) => {
    const active = document.activeElement;
    if (!active || !/^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName)) return;
    if (e.target.closest('button, a, input, textarea, select, label')) return;
    active.blur();
  });

  // Auto-scroll dell'input focalizzato dentro .m-sheet-body quando si apre la tastiera iOS
  bodyEl?.addEventListener('focusin', (e) => {
    const target = e.target;
    if (!target || !/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
    setTimeout(() => {
      if (closed || !target.isConnected) return;
      try {
        target.scrollIntoView({ block: 'center', behavior: 'smooth' });
      } catch {
        /* jsdom / ambienti senza scrollIntoView options */
      }
    }, 120);
  });

  wrap.addEventListener('click', (e) => {
    if (e.target === wrap) close();
  });
  wrap.querySelectorAll('[data-sheet-close]').forEach(b => b.addEventListener('click', () => close()));

  // Swipe-to-dismiss con inerzia/velocità e smorzamento verso l'alto (Emil Kowalski + iOS HIG)
  let dragPointerId = null;
  let startY = 0;
  let startTime = 0;
  let currentDy = 0;

  const detachWindowDrag = () => {
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', onPointerUp);
    window.removeEventListener('pointercancel', cancelDrag);
  };

  const cancelDrag = () => {
    if (dragPointerId === null) return;
    dragPointerId = null;
    currentDy = 0;
    detachWindowDrag();
    sheetEl.classList.remove('is-dragging');
    sheetEl.style.transform = '';
  };

  const onPointerMove = (e) => {
    if (e.pointerId !== dragPointerId) return;
    const rawDy = e.clientY - startY;
    // Smorzamento elastico (rubber-band) se trascinato verso l'alto
    currentDy = rawDy >= 0 ? rawDy : rawDy * 0.18;
    sheetEl.style.transform = `translate3d(0, ${currentDy.toFixed(1)}px, 0)`;
  };

  const onPointerUp = (e) => {
    if (e.pointerId !== dragPointerId) return;
    const elapsed = Math.max(1, performance.now() - startTime);
    const velocity = currentDy / elapsed;
    const shouldDismiss = currentDy >= 84 || (currentDy > 20 && velocity > 0.15);
    dragPointerId = null;
    detachWindowDrag();
    sheetEl.classList.remove('is-dragging');
    if (shouldDismiss) {
      close();
    } else {
      currentDy = 0;
      sheetEl.style.transform = '';
    }
  };

  wrap.querySelectorAll('[data-sheet-drag]').forEach(zone => {
    zone.addEventListener('pointerdown', (e) => {
      if (dragPointerId !== null) return; // Protezione multi-touch
      if (e.target.closest('button, input, textarea, select, a')) return;
      dragPointerId = e.pointerId;
      startY = e.clientY;
      startTime = performance.now();
      currentDy = 0;
      sheetEl.classList.add('is-dragging');
      window.addEventListener('pointermove', onPointerMove);
      window.addEventListener('pointerup', onPointerUp);
      window.addEventListener('pointercancel', cancelDrag);
    });
  });

  window.addEventListener('blur', cancelDrag);

  onMount?.(wrap, () => close());
  return controller;
}

/** Sheet di sola lettura per fonti AI, note lunghe o documenti. */
export function textSheet(title, text, meta = '') {
  return openSheet({
    title,
    body: `${meta ? `<p class="m-muted m-mb-3">${esc(meta)}</p>` : ''}<div class="m-sheet-text">${esc(text || '(testo non disponibile)')}</div>`,
    footer: '<button type="button" class="m-btn m-btn-primary" data-sheet-close>Chiudi</button>',
  });
}

/** Action Sheet iOS per conferme esplicite (es. Logout). */
export function confirmSheet({ title, message = '', confirmLabel = 'Conferma', danger = false, onConfirm }) {
  return openSheet({
    title,
    body: message ? `<p class="m-muted">${esc(message)}</p>` : '',
    footer: `
      <button type="button" class="m-btn" data-sheet-close>Annulla</button>
      <button type="button" class="m-btn ${danger ? 'm-btn-danger' : 'm-btn-primary'}" data-confirm-ok>${esc(confirmLabel)}</button>`,
    onMount(el, close) {
      el.querySelector('[data-confirm-ok]').addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        btn.disabled = true;
        await onConfirm?.();
        close();
      });
    },
  });
}

function normalizeOptions(options) {
  return (Array.isArray(options) ? options : []).map(o =>
    typeof o === 'string' ? { value: o, label: o } : { value: String(o.value ?? ''), label: String(o.label ?? o.value ?? '') },
  );
}

/**
 * Bottom Sheet con modulo strutturato iOS.
 * I campi `select` usano un iOS Action Sheet / Picker ricercabile integrato nello sheet
 * e supportano l'API reattiva `sheet.setFieldOptions(fieldId, newOptions, newValue)`.
 */
export function formSheet({ title, intro = '', fields, submitLabel = 'Salva', onSubmit, danger = null, extraHtml = '' }) {
  const selectState = new Map();

  for (const f of fields) {
    if (f.type === 'select') {
      const opts = normalizeOptions(f.options);
      const val = String(f.value ?? opts[0]?.value ?? '');
      selectState.set(f.id, { field: f, options: opts, value: val });
    }
  }

  const labelForSelect = (fieldId) => {
    const st = selectState.get(fieldId);
    if (!st) return '';
    const match = st.options.find(o => o.value === st.value);
    return match ? match.label : (st.options[0]?.label || 'Seleziona…');
  };

  const fieldHtml = (f) => {
    const id = `msf-${f.id}`;
    const req = f.required ? 'required' : '';
    const ph = f.placeholder ? `placeholder="${esc(f.placeholder)}"` : '';
    const hint = f.hint ? `<div class="m-hint">${esc(f.hint)}</div>` : '';

    if (f.type === 'checkbox') {
      return `
        <label class="m-switch-row m-field" for="${id}">
          <span>
            <span class="m-switch-title">${esc(f.label)}</span>
            ${hint}
          </span>
          <input type="checkbox" class="m-ios-switch" id="${id}" ${f.value ? 'checked' : ''} />
        </label>`;
    }

    if (f.type === 'choice') {
      return `
        <div class="m-field">
          <span class="m-label">${esc(f.label)}</span>
          <div class="m-choice-row" data-choice="${f.id}" role="group" aria-label="${esc(f.label)}">
            ${normalizeOptions(f.options).map(o => `<button type="button" class="m-pill" data-value="${esc(o.value)}" aria-pressed="${o.value === String(f.value ?? '') ? 'true' : 'false'}">${esc(o.label)}</button>`).join('')}
          </div>
          ${hint}
        </div>`;
    }

    let control;
    if (f.type === 'textarea') {
      control = `<textarea id="${id}" class="m-textarea" rows="${f.rows || 4}" ${req} ${ph}>${esc(f.value ?? '')}</textarea>`;
    } else if (f.type === 'select') {
      const st = selectState.get(f.id);
      control = `
        <input type="hidden" id="${id}" value="${esc(st?.value ?? '')}" />
        <button type="button" class="m-picker-btn" data-picker-open="${esc(f.id)}" aria-haspopup="listbox" aria-expanded="false">
          <span class="m-picker-label" data-picker-label="${esc(f.id)}">${esc(labelForSelect(f.id))}</span>
          <span class="m-picker-caret" aria-hidden="true">${mi('chevronDown', 17)}</span>
        </button>`;
    } else {
      const isNum = f.type === 'number';
      const extra = isNum ? `inputmode="${f.inputmode || 'decimal'}" pattern="[0-9]*[.,]?[0-9]*"` : '';
      const value = isNum && f.value !== '' && f.value !== null && f.value !== undefined
        ? String(f.value).replace('.', ',')
        : (f.value ?? '');
      control = `<input type="${isNum ? 'text' : (f.type || 'text')}" id="${id}" class="m-input" value="${esc(value)}" ${req} ${ph} ${extra} autocomplete="off" />`;
    }
    return `<div class="m-field"><label for="${id}">${esc(f.label)}${f.required ? ' *' : ''}</label>${control}${hint}</div>`;
  };

  const rows = [];
  for (let i = 0; i < fields.length; i++) {
    const f = fields[i];
    if (f.half && fields[i + 1]?.half) {
      rows.push(`<div class="m-row2">${fieldHtml(f)}${fieldHtml(fields[i + 1])}</div>`);
      i++;
    } else {
      rows.push(fieldHtml(f));
    }
  }

  let mountEl = null;

  const controller = openSheet({
    title,
    body: `
      <form data-msf novalidate>
        ${intro ? `<p class="m-muted m-mb-3">${esc(intro)}</p>` : ''}
        <div class="m-error" data-msf-error hidden></div>
        ${rows.join('')}
        ${extraHtml}
        <button type="submit" hidden></button>
      </form>`,
    footer: `
      ${danger
        ? `<button type="button" class="m-btn m-btn-danger m-btn-auto" data-msf-danger>${esc(danger.label)}</button>`
        : '<button type="button" class="m-btn m-btn-auto" data-sheet-close>Annulla</button>'}
      <button type="button" class="m-btn m-btn-primary" data-msf-submit>${esc(submitLabel)}</button>`,
    onMount(el, close) {
      mountEl = el;
      const sheetEl = el.querySelector('.m-sheet');
      const form = el.querySelector('[data-msf]');
      const errorBox = el.querySelector('[data-msf-error]');
      const submitBtn = el.querySelector('[data-msf-submit]');

      const openSelectPicker = (fieldId) => {
        const st = selectState.get(fieldId);
        if (!st) return;
        const active = document.activeElement;
        if (active && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName)) active.blur();
        hapticLight();

        sheetEl.querySelector('.m-picker-overlay')?.remove();

        const showSearch = st.field.searchable === true || st.options.length > 5;
        const overlay = document.createElement('div');
        overlay.className = 'm-picker-overlay';
        overlay.setAttribute('role', 'dialog');
        overlay.setAttribute('aria-label', st.field.label);
        overlay.innerHTML = `
          <div class="m-picker-head">
            <button type="button" class="m-back-pill" data-picker-close aria-label="Torna al modulo">${mi('back', 18, 2.2)}<span>Indietro</span></button>
            <h4>${esc(st.field.label)}</h4>
            <span class="m-picker-head-spacer"></span>
          </div>
          ${showSearch ? `
            <div class="m-picker-search-wrap">
              <label class="m-search">
                ${mi('search', 17)}
                <input type="search" class="m-picker-search" placeholder="Cerca ${esc(st.field.label.toLowerCase())}…" autocomplete="off" />
              </label>
            </div>` : ''}
          <div class="m-picker-list" role="listbox"></div>`;

        const listEl = overlay.querySelector('.m-picker-list');
        const renderOptions = (query = '') => {
          const q = query.trim().toLowerCase();
          const filtered = q ? st.options.filter(o => o.label.toLowerCase().includes(q)) : st.options;
          if (!filtered.length) {
            listEl.innerHTML = '<div class="m-empty">Nessuna opzione trovata.</div>';
            return;
          }
          listEl.innerHTML = filtered.map(o => {
            const selected = o.value === st.value;
            return `
              <button type="button" class="m-picker-option ${selected ? 'is-selected' : ''}" role="option" aria-selected="${selected ? 'true' : 'false'}" data-opt-value="${esc(o.value)}">
                <span class="m-picker-option-label">${esc(o.label)}</span>
                <span class="m-picker-option-check" aria-hidden="true">${selected ? mi('check', 18, 2.4) : ''}</span>
              </button>`;
          }).join('');
        };

        renderOptions();

        overlay.querySelector('[data-picker-close]').addEventListener('click', () => {
          overlay.remove();
        });

        overlay.querySelector('.m-picker-search')?.addEventListener('input', (e) => {
          renderOptions(e.target.value);
        });

        listEl.addEventListener('click', (e) => {
          const btn = e.target.closest('[data-opt-value]');
          if (!btn) return;
          const nextVal = btn.dataset.optValue;
          st.value = nextVal;
          const hidden = el.querySelector(`#msf-${fieldId}`);
          if (hidden) {
            hidden.value = nextVal;
            hidden.dispatchEvent(new Event('change', { bubbles: true }));
          }
          const lbl = el.querySelector(`[data-picker-label="${fieldId}"]`);
          if (lbl) lbl.textContent = labelForSelect(fieldId);
          hapticLight();
          overlay.remove();
        });

        sheetEl.appendChild(overlay);
      };

      el.querySelectorAll('[data-picker-open]').forEach(btn => {
        btn.addEventListener('click', () => openSelectPicker(btn.dataset.pickerOpen));
      });

      el.querySelectorAll('[data-choice]').forEach(group => {
        group.addEventListener('click', (e) => {
          const b = e.target.closest('[data-value]');
          if (!b) return;
          group.querySelectorAll('[data-value]').forEach(x => x.setAttribute('aria-pressed', x === b ? 'true' : 'false'));
          hapticLight();
        });
      });

      const read = () => {
        const v = {};
        for (const f of fields) {
          if (f.type === 'choice') {
            v[f.id] = el.querySelector(`[data-choice="${f.id}"] [aria-pressed="true"]`)?.dataset.value ?? '';
          } else if (f.type === 'select') {
            v[f.id] = selectState.get(f.id)?.value ?? el.querySelector(`#msf-${f.id}`)?.value ?? '';
          } else {
            const input = el.querySelector(`#msf-${f.id}`);
            v[f.id] = f.type === 'checkbox' ? input.checked : input.value;
          }
        }
        return v;
      };

      const submit = async () => {
        const values = read();
        const missing = fields.find(f => f.required && f.type !== 'checkbox' && !String(values[f.id] ?? '').trim());
        if (missing) {
          errorBox.textContent = `Compila il campo "${missing.label}".`;
          errorBox.hidden = false;
          const focusTarget = missing.type === 'select'
            ? el.querySelector(`[data-picker-open="${missing.id}"]`)
            : el.querySelector(`#msf-${missing.id}`);
          focusTarget?.focus();
          return;
        }
        errorBox.hidden = true;
        submitBtn.disabled = true;
        try {
          const keepOpen = await onSubmit(values, close);
          hapticSuccess();
          if (keepOpen !== 'keep') close();
        } catch (err) {
          errorBox.textContent = err?.message || String(err);
          errorBox.hidden = false;
          submitBtn.disabled = false;
        }
      };

      submitBtn.addEventListener('click', submit);
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        submit();
      });
      el.querySelector('[data-msf-danger]')?.addEventListener('click', () => danger.onClick(close));
    },
  });

  // API reattiva sul controller dello sheet (usata es. da openTransactionSheet)
  controller.setFieldOptions = (fieldId, newOptions, newValue) => {
    const opts = normalizeOptions(newOptions);
    const st = selectState.get(fieldId);
    if (st) {
      st.options = opts;
      let resolved;
      if (newValue !== undefined) {
        resolved = String(newValue);
      } else if (opts.some(o => o.value === st.value)) {
        resolved = st.value;
      } else {
        resolved = opts[0]?.value ?? '';
      }
      st.value = resolved;
      if (mountEl) {
        const hidden = mountEl.querySelector(`#msf-${fieldId}`);
        if (hidden) hidden.value = resolved;
        const lbl = mountEl.querySelector(`[data-picker-label="${fieldId}"]`);
        if (lbl) lbl.textContent = labelForSelect(fieldId);
      }
      return;
    }

    // Supporto opzionale anche per campi `choice`
    const group = mountEl?.querySelector(`[data-choice="${fieldId}"]`);
    if (group) {
      const current = group.querySelector('[aria-pressed="true"]')?.dataset.value ?? '';
      const resolved = newValue !== undefined
        ? String(newValue)
        : (opts.some(o => o.value === current) ? current : (opts[0]?.value ?? ''));
      group.innerHTML = opts.map(o => `<button type="button" class="m-pill" data-value="${esc(o.value)}" aria-pressed="${o.value === resolved ? 'true' : 'false'}">${esc(o.label)}</button>`).join('');
    }
  };

  controller.getFieldValue = (fieldId) => {
    if (selectState.has(fieldId)) return selectState.get(fieldId).value;
    const choice = mountEl?.querySelector(`[data-choice="${fieldId}"] [aria-pressed="true"]`);
    if (choice) return choice.dataset.value ?? '';
    const input = mountEl?.querySelector(`#msf-${fieldId}`);
    if (!input) return '';
    return input.type === 'checkbox' ? input.checked : input.value;
  };

  controller.setFieldValue = (fieldId, value) => {
    const st = selectState.get(fieldId);
    if (st) {
      st.value = String(value ?? '');
      const hidden = mountEl?.querySelector(`#msf-${fieldId}`);
      if (hidden) hidden.value = st.value;
      const lbl = mountEl?.querySelector(`[data-picker-label="${fieldId}"]`);
      if (lbl) lbl.textContent = labelForSelect(fieldId);
      return;
    }
    const input = mountEl?.querySelector(`#msf-${fieldId}`);
    if (input) {
      if (input.type === 'checkbox') input.checked = Boolean(value);
      else input.value = String(value ?? '');
    }
  };

  return controller;
}
