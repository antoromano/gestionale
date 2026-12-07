// src/mobile/ui.js
// Componenti UI nativi iOS per la vista Mobile: icone vettoriali coerenti,
// header Large Title / Inline, Bottom Sheet con curva iOS 260ms e swipe-to-dismiss,
// formSheet con iOS UISwitch e formattatori data/valuta.

import { escapeHtml } from '../utils/formatters.js';
import { localTodayIso } from '../services/finances.js';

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
  trash: '<path d="M3 6h18M8 6V4h8v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>',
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
// Header iOS (Large Title per Tab, Inline per Sottoviste)
// ---------------------------------------------------------------------------

export function header({ title, subtitle = '', back = false, right = '', profile = true, initial = 'G' }) {
  return `
    <header class="m-header ${back ? 'm-header-sub' : ''}">
      ${back ? `<button type="button" class="m-icon-btn m-back-btn" data-m-back aria-label="Indietro">${mi('back', 24, 2.1)}</button>` : ''}
      <div class="m-header-text">
        <h1>${esc(title)}</h1>
        ${subtitle ? `<div class="m-sub">${esc(subtitle)}</div>` : ''}
      </div>
      <div class="m-header-actions">
        ${right}
        ${profile ? `<button type="button" class="m-avatar" data-m-nav="profile" aria-label="Profilo e sincronizzazione">${esc(initial)}<span class="m-sync-dot" data-m-sync></span></button>` : ''}
      </div>
    </header>`;
}

// ---------------------------------------------------------------------------
// Bottom Sheet iOS Autentico (un solo sheet attivo, swipe-to-dismiss + velocity)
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

  const controller = { el: wrap, close };
  activeSheetController = controller;

  const onKey = (e) => {
    if (e.key === 'Escape') close();
  };
  document.addEventListener('keydown', onKey);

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

/**
 * Bottom Sheet con modulo strutturato iOS.
 */
export function formSheet({ title, intro = '', fields, submitLabel = 'Salva', onSubmit, danger = null, extraHtml = '' }) {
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
            ${(f.options || []).map(o => `<button type="button" class="m-pill" data-value="${esc(o.value)}" aria-pressed="${String(o.value) === String(f.value) ? 'true' : 'false'}">${esc(o.label)}</button>`).join('')}
          </div>
          ${hint}
        </div>`;
    }

    let control;
    if (f.type === 'textarea') {
      control = `<textarea id="${id}" class="m-textarea" rows="${f.rows || 4}" ${req} ${ph}>${esc(f.value ?? '')}</textarea>`;
    } else if (f.type === 'select') {
      control = `<select id="${id}" class="m-select">${(f.options || []).map(o => `<option value="${esc(o.value)}" ${String(o.value) === String(f.value ?? '') ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select>`;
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

  return openSheet({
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
      const form = el.querySelector('[data-msf]');
      const errorBox = el.querySelector('[data-msf-error]');
      const submitBtn = el.querySelector('[data-msf-submit]');

      el.querySelectorAll('[data-choice]').forEach(group => {
        group.addEventListener('click', (e) => {
          const b = e.target.closest('[data-value]');
          if (!b) return;
          group.querySelectorAll('[data-value]').forEach(x => x.setAttribute('aria-pressed', x === b ? 'true' : 'false'));
        });
      });

      const read = () => {
        const v = {};
        for (const f of fields) {
          if (f.type === 'choice') {
            v[f.id] = el.querySelector(`[data-choice="${f.id}"] [aria-pressed="true"]`)?.dataset.value ?? '';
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
          el.querySelector(`#msf-${missing.id}`)?.focus();
          return;
        }
        errorBox.hidden = true;
        submitBtn.disabled = true;
        try {
          const keepOpen = await onSubmit(values, close);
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
}
