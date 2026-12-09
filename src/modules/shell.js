// src/modules/shell.js
// Struttura di navigazione unica macOS: sidebar traslucida, barra rapida Note & Inbox (⌘K),
// scorciatoie tastiera globali (⌘K, ⌘\, Esc) e barra mobile di fallback.

import { icon } from '../utils/icons.js';
import { store } from '../services/store.js';
import { showToast, showToastWithAction } from '../utils/toast.js';

const SIDEBAR_COLLAPSED_KEY = 'gestionale_sidebar_collapsed_v1';

export const NAV = [
  { route: 'dashboard', label: 'Oggi', icon: 'dashboard' },
  { group: 'Lavoro' },
  { route: 'clients', label: 'Clienti', icon: 'clients' },
  { route: 'projects', label: 'Progetti', icon: 'folder' },
  { route: 'quotes', label: 'Preventivi', icon: 'quotes' },
  { route: 'todos', label: 'Cose da fare', icon: 'todos', badge: 'nav-todos-badge' },
  { route: 'calendar', label: 'Calendario', icon: 'calendar' },
  { route: 'catalog', label: 'Listino servizi', icon: 'catalog' },
  { group: 'Soldi' },
  { route: 'finances', label: 'Entrate e uscite', icon: 'expenses' },
  { route: 'reports', label: 'Report', icon: 'reports' },
  { group: 'Persona' },
  { route: 'body', label: 'Corpo', icon: 'body' },
  { route: 'collections', label: 'Raccolte', icon: 'collections' },
  { route: 'notes', label: 'Note & Inbox', icon: 'note', badge: 'nav-notes-badge' },
];

export const PAGE_TITLES = {
  dashboard: 'Oggi',
  clients: 'Clienti',
  projects: 'Progetti',
  quotes: 'Preventivi',
  todos: 'Cose da fare',
  calendar: 'Calendario',
  catalog: 'Listino servizi',
  finances: 'Entrate e uscite',
  reports: 'Report',
  body: 'Corpo',
  collections: 'Raccolte',
  notes: 'Note & Inbox',
  settings: 'Impostazioni',
  help: 'Guida',
  trash: 'Cestino',
};

const FOOTER = [
  { route: 'settings', label: 'Impostazioni', icon: 'settings' },
  { route: 'trash', label: 'Cestino', icon: 'trash', badge: 'nav-trash-badge' },
  { route: 'help', label: 'Guida', icon: 'help' },
];

const BOTTOM = [
  { route: 'dashboard', label: 'Oggi', icon: 'dashboard' },
  { route: 'clients', label: 'Lavoro', icon: 'clients' },
  { action: 'add', label: 'Appunto', icon: 'plus' },
  { route: 'finances', label: 'Soldi', icon: 'expenses' },
  { action: 'menu', label: 'Altro', icon: 'sliders' },
];

const navItem = (n) => `
  <a class="nav-item" data-route="${n.route}" href="#${n.route}">
    ${icon(n.icon, 15, 'ui-icon')}<span>${n.label}</span>
    ${n.badge ? `<span class="badge" id="${n.badge}" hidden>0</span>` : ''}
  </a>`;

export function buildShell() {
  const main = document.getElementById('nav-main');
  if (main) {
    main.innerHTML = NAV.map(n => n.group
      ? `<div class="nav-section-label">${n.group}</div>`
      : navItem(n)).join('');
  }
  const footer = document.getElementById('nav-footer');
  if (footer) {
    footer.innerHTML = `
      <div class="footer-links">${FOOTER.map(navItem).join('')}</div>
      <div class="footer-row">
        <button type="button" id="quick-backup-export" class="link-btn" title="Salva una copia di tutti i dati sul tuo dispositivo">Backup</button>
        <button type="button" id="quick-backup-import" class="link-btn" title="Ripristina da una copia di sicurezza">Ripristina</button>
        <button type="button" id="logout-btn" class="link-btn">Esci</button>
      </div>`;
  }
  const bottom = document.getElementById('nav-bottom');
  if (bottom) {
    bottom.innerHTML = BOTTOM.map(b => b.route
      ? `<button type="button" class="bottom-nav-item" data-route="${b.route}">${icon(b.icon, 19, 'ui-icon')}<span>${b.label}</span></button>`
      : `<button type="button" class="bottom-nav-item ${b.action === 'add' ? 'add-center' : ''}" data-action="${b.action}">
           ${b.action === 'add' ? `<div class="ai-circle">${icon(b.icon, 20, 'ui-icon')}</div>` : icon(b.icon, 19, 'ui-icon')}<span>${b.label}</span>
         </button>`).join('');
  }

  // Ripristina stato sidebar collassata su desktop
  try {
    if (localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === '1' && window.innerWidth >= 1024) {
      document.body.classList.add('sidebar-collapsed');
    }
  } catch {
    /* ignore storage unavailable */
  }

  // Adatta etichette scorciatoie tastiera se l'utente non è su macOS
  const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '');
  if (!isMac) {
    const inboxKbd = document.getElementById('inbox-kbd-hint');
    if (inboxKbd) inboxKbd.textContent = 'Ctrl+K';
  }
}

/**
 * Salva deterministico di un appunto rapido nella tabella ai_note_queue (0 chiamate IA).
 */
export function runInbox(text, router) {
  const clean = String(text || '').trim();
  if (!clean) return;
  const created = store.addQueuedNote(clean, 'web');
  if (router?.currentRoute === 'notes') router.refresh();
  showToastWithAction('Appunto salvato in Note & Inbox.', 'Annulla', () => {
    if (created?.id) store.moveToTrash('ai_note_queue', created.id);
    if (router?.currentRoute === 'notes') router.refresh();
    showToast('Appunto annullato.', 'info', 2200);
  }, { durationMs: 5000 });
}

function toggleDesktopSidebar() {
  const collapsed = document.body.classList.toggle('sidebar-collapsed');
  try {
    localStorage.setItem(SIDEBAR_COLLAPSED_KEY, collapsed ? '1' : '0');
  } catch {
    /* ignore */
  }
}

/** Chiude il livello modale / popover più esterno quando si preme Esc. */
function dismissTopOverlay(inboxInput) {
  const syncPop = document.getElementById('sync-pop');
  if (syncPop && !syncPop.hidden) {
    syncPop.hidden = true;
    document.getElementById('sync-chip')?.setAttribute('aria-expanded', 'false');
    return true;
  }

  const regularModals = [...document.querySelectorAll('.modal-overlay')];
  if (regularModals.length > 0) {
    const topModal = regularModals[regularModals.length - 1];
    const closeTrigger = topModal.querySelector(
      '[data-close-modal], [data-fm="close"], [data-bp-close], [data-so="close"], [data-pv="close"], [data-im="close"], [data-ap="close"], ' +
      '#close-quote-editor-btn, #close-quote-mgr-btn, #close-client-modal-btn, #close-contract-modal, #close-todo-modal-btn, ' +
      '#close-appt-modal-btn, #close-cat-modal-btn, #close-cell-modal-btn, #close-bio-modal-btn, #close-cols-modal-btn, ' +
      '#close-import-modal-btn, #close-pdf-choice'
    );
    if (closeTrigger) closeTrigger.click();
    else topModal.parentElement?.remove();
    return true;
  }

  const mobileSidebar = document.getElementById('app-sidebar');
  if (mobileSidebar && mobileSidebar.classList.contains('open')) {
    mobileSidebar.classList.remove('open');
    return true;
  }

  if (inboxInput && document.activeElement === inboxInput) {
    inboxInput.blur();
    return true;
  }

  return false;
}

let shortcutsBound = false;

/**
 * Collega la Quick Inbox deterministica, il toggle sidebar e le scorciatoie tastiera globali.
 */
export function wireInbox(router) {
  const form = document.getElementById('inbox-form');
  const input = document.getElementById('inbox-input');
  const sidebarCollapseBtn = document.getElementById('sidebar-collapse-toggle');

  form?.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) {
      router.navigate('notes');
      return;
    }
    input.value = '';
    runInbox(text, router);
  });

  sidebarCollapseBtn?.addEventListener('click', () => {
    toggleDesktopSidebar();
  });

  document.getElementById('nav-bottom')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    if (btn.dataset.action === 'add') router.navigate('notes');
    if (btn.dataset.action === 'menu') document.getElementById('app-sidebar')?.classList.toggle('open');
  });

  if (!shortcutsBound) {
    shortcutsBound = true;
    document.addEventListener('keydown', (e) => {
      if (document.body.classList.contains('is-locked')) return;
      const mod = e.metaKey || e.ctrlKey;
      const key = e.key.toLowerCase();

      // ⌘K / Ctrl+K → Focus istantaneo Quick Inbox
      if (mod && !e.shiftKey && !e.altKey && key === 'k') {
        e.preventDefault();
        if (input) {
          input.focus();
          input.select();
        }
        return;
      }

      // ⌘\ / Ctrl+\ → Mostra / Nascondi Sidebar su Desktop
      if (mod && !e.shiftKey && !e.altKey && e.key === '\\') {
        if (window.innerWidth >= 1024) {
          e.preventDefault();
          toggleDesktopSidebar();
        }
        return;
      }

      // Esc → Chiude il livello attivo
      if (e.key === 'Escape') {
        if (dismissTopOverlay(input)) {
          e.preventDefault();
        }
      }
    });
  }
}
