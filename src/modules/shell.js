// src/modules/shell.js
// Struttura di navigazione unica macOS: sidebar traslucida, toolbar Spotlight Quick Inbox,
// scorciatoie tastiera globali (⌘K, ⌘J, ⌘\, Esc) e barra mobile di fallback.

import { icon } from '../utils/icons.js';
import { store } from '../services/store.js';
import { showToast, showToastWithAction } from '../utils/toast.js';
import { openAiModal, toggleAiModal, closeAiModal } from './ai-assistant.js';
import { escapeHtml } from '../utils/formatters.js';
import {
  processUnifiedEntry,
  undoUnifiedEntry,
  commitProposedRule,
  sendProposedRuleToWaiting,
  confirmPendingConfirmation,
  sendPendingConfirmationToWaiting,
} from '../services/unified-entry.js';

const SIDEBAR_COLLAPSED_KEY = 'gestionale_sidebar_collapsed_v1';

export const NAV = [
  { route: 'dashboard', label: 'Oggi', icon: 'dashboard' },
  { group: 'Lavoro' },
  { route: 'clients', label: 'Clienti', icon: 'clients' },
  { route: 'quotes', label: 'Preventivi', icon: 'quotes' },
  { route: 'todos', label: 'Cose da fare', icon: 'todos', badge: 'nav-todos-badge' },
  { route: 'calendar', label: 'Calendario', icon: 'calendar' },
  { route: 'catalog', label: 'Listino servizi', icon: 'catalog' },
  { group: 'Soldi' },
  { route: 'finances', label: 'Entrate e uscite', icon: 'expenses' },
  { route: 'reports', label: 'Report', icon: 'reports' },
  { group: 'Persona' },
  { route: 'body', label: 'Corpo', icon: 'body' },
  { route: 'brain', label: 'Second Brain', icon: 'brain', badge: 'nav-brain-badge' },
  { route: 'collections', label: 'Raccolte', icon: 'collections' },
];

export const PAGE_TITLES = {
  dashboard: 'Oggi',
  clients: 'Clienti',
  quotes: 'Preventivi',
  todos: 'Cose da fare',
  calendar: 'Calendario',
  catalog: 'Listino servizi',
  finances: 'Entrate e uscite',
  reports: 'Report',
  body: 'Corpo',
  brain: 'Second Brain',
  collections: 'Raccolte',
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
  { action: 'add', label: 'Aggiungi', icon: 'plus' },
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
    const aiBtnKbd = document.querySelector('#top-ai-inspector-btn .kbd-hint');
    if (aiBtnKbd) aiBtnKbd.textContent = 'Ctrl+J';
  }
}

function openSpotlightResultModal(text, res, router) {
  document.getElementById('spotlight-result-overlay')?.parentElement?.remove();
  const wrap = document.createElement('div');
  const hasUndo = (res.undoSteps?.length || 0) > 0 || (res.collectionUndoTokens?.length || 0) > 0 || (res.createdCollectionItems?.length || 0) > 0;
  wrap.innerHTML = `
    <div class="modal-overlay" id="spotlight-result-overlay">
      <div class="modal-dialog">
        <div class="modal-header">
          <div class="modal-title">${res.answer ? 'Risposta rapida' : 'Conferma azione'}</div>
          <button type="button" class="btn btn-sm btn-secondary btn-icon" data-close-modal aria-label="Chiudi">${icon('close', 14)}</button>
        </div>
        <div class="modal-body stack-sm">
          <div class="text-xs text-tertiary">Hai scritto: “${escapeHtml(text)}”</div>
          ${res.appliedSummaries?.length ? `
            <div class="callout-box callout-success row-between text-sm">
              <span><strong>✓ Salvato:</strong> ${escapeHtml(res.appliedSummaries.join(' · '))}</span>
              ${hasUndo ? '<button type="button" class="btn btn-sm btn-secondary" id="spot-undo-btn">Annulla</button>' : ''}
            </div>` : ''}
          ${res.answer ? `<div class="surface-box pre-wrap text-base text-primary">${escapeHtml(res.answer)}</div>` : ''}
          ${res.sources?.length ? `
            <div class="cluster-xs flex-wrap">
              <span class="text-xs text-tertiary font-semibold">Fonti:</span>
              ${res.sources.map(s => `<span class="badge badge-blue badge-sm">${escapeHtml(s.label)}</span>`).join('')}
            </div>` : ''}
          ${res.pendingConfirmations?.length ? `
            <div class="stack-xs">
              ${res.pendingConfirmations.map((pc, idx) => `
                <div class="surface-box-white row-between text-xs">
                  <span>${escapeHtml(pc.title || pc.draft?.summary || 'Proposta')}</span>
                  <div class="cluster-xs">
                    <button type="button" class="btn btn-sm btn-primary spot-pc-ok" data-idx="${idx}">Conferma</button>
                    <button type="button" class="btn btn-sm btn-secondary spot-pc-wait" data-idx="${idx}">Waiting</button>
                  </div>
                </div>`).join('')}
            </div>` : ''}
          ${res.proposedRules?.length ? `
            <div class="stack-xs">
              <div class="text-xs text-secondary font-semibold">Regola/preferenza rilevata (richiede conferma):</div>
              ${res.proposedRules.map((pr, idx) => `
                <div class="surface-box-white row-between text-xs">
                  <span><strong>${escapeHtml(pr.fact_key || 'Regola')}:</strong> ${escapeHtml(pr.fact_value)}</span>
                  <div class="cluster-xs">
                    <button type="button" class="btn btn-sm btn-primary spot-rule-ok" data-idx="${idx}">Salva regola</button>
                    <button type="button" class="btn btn-sm btn-secondary spot-rule-wait" data-idx="${idx}">Waiting</button>
                  </div>
                </div>`).join('')}
            </div>` : ''}
        </div>
        <div class="modal-footer">
          <button type="button" class="btn btn-secondary" id="spot-open-brain">Apri in Chiedi</button>
          <button type="button" class="btn btn-primary" data-close-modal>Chiudi</button>
        </div>
      </div>
    </div>`;
  document.body.appendChild(wrap);
  const close = () => wrap.remove();
  wrap.querySelectorAll('[data-close-modal]').forEach(b => b.addEventListener('click', close));
  wrap.querySelector('#spot-open-brain')?.addEventListener('click', () => {
    close();
    router?.navigate?.('brain', { tab: 'ask' });
  });
  wrap.querySelector('#spot-undo-btn')?.addEventListener('click', async (e) => {
    await undoUnifiedEntry(res);
    e.currentTarget.disabled = true;
    e.currentTarget.textContent = 'Annullato';
    router?.refresh?.();
    showToast('Operazione annullata.', 'info', 2500);
  });
  wrap.querySelectorAll('.spot-pc-ok').forEach(btn => btn.addEventListener('click', async () => {
    const pc = res.pendingConfirmations[Number(btn.dataset.idx)];
    if (!pc) return;
    btn.disabled = true;
    try {
      await confirmPendingConfirmation(pc, { saveNewItems: true });
      btn.textContent = 'Salvato';
      const waitBtn = btn.parentElement?.querySelector('.spot-pc-wait');
      if (waitBtn) waitBtn.disabled = true;
      router?.refresh?.();
    } catch (err) {
      btn.disabled = false;
      showToast(`Errore salvataggio: ${err.message}`, 'error');
    }
  }));
  wrap.querySelectorAll('.spot-pc-wait').forEach(btn => btn.addEventListener('click', () => {
    const pc = res.pendingConfirmations[Number(btn.dataset.idx)];
    if (!pc) return;
    try {
      sendPendingConfirmationToWaiting(pc, { source: 'spotlight' });
      btn.disabled = true;
      btn.textContent = 'In Waiting';
      const okBtn = btn.parentElement?.querySelector('.spot-pc-ok');
      if (okBtn) okBtn.disabled = true;
      showToast('Spostato in Waiting.', 'success');
      router?.refresh?.();
    } catch (err) {
      showToast(`Impossibile spostare in Waiting: ${err.message}`, 'error');
    }
  }));
  wrap.querySelectorAll('.spot-rule-ok').forEach(btn => btn.addEventListener('click', () => {
    commitProposedRule(res.proposedRules[Number(btn.dataset.idx)]);
    btn.disabled = true;
    btn.textContent = 'Salvata';
    showToast('Regola salvata permanentemente.', 'success');
    router?.refresh?.();
  }));
  wrap.querySelectorAll('.spot-rule-wait').forEach(btn => btn.addEventListener('click', () => {
    sendProposedRuleToWaiting(res.proposedRules[Number(btn.dataset.idx)], { source: 'spotlight' });
    btn.disabled = true;
    btn.textContent = 'In Waiting';
    showToast('Spostata in Waiting.', 'success');
    router?.refresh?.();
  }));
}

/**
 * Ingresso Unico da Spotlight (⌘K): domande, log lookup-first a 0 token, appunti, cattura multi-intento.
 */
export async function runInbox(text, router) {
  const pending = showToast('Elaboro…', 'info', 60000);
  try {
    const res = await processUnifiedEntry({
      text,
      source: 'spotlight',
      activeModule: router?.currentRoute || null,
    });
    pending?.remove?.();
    router?.refresh?.();

    const hasModalContent = Boolean(
      res.answer
      || (res.pendingConfirmations && res.pendingConfirmations.length > 0)
      || (res.proposedRules && res.proposedRules.length > 0),
    );
    if (hasModalContent) {
      openSpotlightResultModal(text, res, router);
      return;
    }

    if (res.appliedSummaries?.length) {
      const prefix = res.aiCalls === 0 ? 'Salvato (0€)' : 'Salvato';
      showToastWithAction(`${prefix}: ${res.appliedSummaries.join(' · ')}`, 'Annulla', async () => {
        await undoUnifiedEntry(res);
        router?.refresh?.();
        showToast('Annullato.', 'info', 2500);
      }, { durationMs: 5000 });
      return;
    }

    showToast(`Non ho trovato azioni o risposte per: "${text.slice(0, 60)}".`, 'info', 5000);
  } catch (err) {
    pending?.remove?.();
    const inputEl = document.getElementById('inbox-input');
    if (inputEl && !inputEl.value) inputEl.value = text;
    showToastWithAction(`L'IA non ha risposto: ${err.message}`, 'Metti da parte', () => {
      store.addQueuedNote(text, 'web');
      if (inputEl && inputEl.value === text) inputEl.value = '';
      showToast('Messa da parte: la elaboro quando vuoi.', 'success', 3000);
    }, { type: 'error', durationMs: 12000 });
  }
}

function toggleDesktopSidebar() {
  const collapsed = document.body.classList.toggle('sidebar-collapsed');
  try {
    localStorage.setItem(SIDEBAR_COLLAPSED_KEY, collapsed ? '1' : '0');
  } catch {
    /* ignore */
  }
}

/** Chiude il livello modale / popover / drawer più esterno quando si preme Esc. */
function dismissTopOverlay(inboxInput) {
  const syncPop = document.getElementById('sync-pop');
  if (syncPop && !syncPop.hidden) {
    syncPop.hidden = true;
    document.getElementById('sync-chip')?.setAttribute('aria-expanded', 'false');
    return true;
  }

  const queuePanel = document.getElementById('queue-panel');
  if (queuePanel && !queuePanel.hidden) {
    document.getElementById('queue-fab')?.click();
    return true;
  }

  // Eventuali modali aperte sopra la pagina (escluse dall'AI Inspector che sta sotto le modali se aperte insieme)
  const regularModals = [...document.querySelectorAll('.modal-overlay:not(#ai-assistant-overlay)')];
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

  if (document.getElementById('ai-assistant-overlay')) {
    closeAiModal();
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
 * Collega la Quick Inbox, il pulsante Inspector AI, il toggle sidebar e le scorciatoie tastiera globali.
 */
export function wireInbox(router) {
  const form = document.getElementById('inbox-form');
  const input = document.getElementById('inbox-input');
  const queueBtn = document.getElementById('inbox-queue');
  const chip = document.getElementById('inbox-queue-chip');
  const aiBtn = document.getElementById('top-ai-inspector-btn');
  const sidebarCollapseBtn = document.getElementById('sidebar-collapse-toggle');
  const onSaved = () => router.refresh();

  form?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) { openAiModal({ onSaved }); return; }
    input.value = '';
    await runInbox(text, router);
  });

  queueBtn?.addEventListener('click', () => {
    const text = input.value.trim();
    if (!text) { input.focus(); return; }
    store.addQueuedNote(text, 'web');
    input.value = '';
    showToast('Nota messa in coda. Potrai elaborarle tutte in una sola chiamata.', 'success');
  });

  const paintChip = () => {
    const n = store.getQueuedNotes().length;
    if (chip) {
      chip.hidden = n === 0;
      chip.textContent = `${n} ${n === 1 ? 'nota in coda' : 'note in coda'}`;
    }
    if (input) {
      const archiveEmpty = store.getAll('brain_documents').length === 0 && store.getAll('brain_memories').length === 0;
      input.placeholder = archiveEmpty
        ? 'Scrivi chi sei, fai una domanda o annota la giornata (⌘K)'
        : 'Chiedi, registra un pasto, una spesa o una nota… (⌘K)';
    }
  };
  chip?.addEventListener('click', () => openAiModal({ autoProcessQueue: true, onSaved }));
  store.subscribe(paintChip);
  paintChip();

  aiBtn?.addEventListener('click', () => {
    toggleAiModal({ onSaved });
  });

  sidebarCollapseBtn?.addEventListener('click', () => {
    toggleDesktopSidebar();
  });

  document.getElementById('nav-bottom')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    if (btn.dataset.action === 'add') openAiModal({ onSaved });
    if (btn.dataset.action === 'menu') document.getElementById('app-sidebar')?.classList.toggle('open');
  });

  if (!shortcutsBound) {
    shortcutsBound = true;
    document.addEventListener('keydown', (e) => {
      if (document.body.classList.contains('is-locked')) return;
      const mod = e.metaKey || e.ctrlKey;
      const key = e.key.toLowerCase();

      // ⌘K / Ctrl+K → Focus istantaneo Quick Inbox (0ms animazione per azioni 100+/giorno)
      if (mod && !e.shiftKey && !e.altKey && key === 'k') {
        e.preventDefault();
        if (input) {
          input.focus();
          input.select();
        }
        return;
      }

      // ⌘J / Ctrl+J → Apri / Chiudi macOS Inspector AI
      if (mod && !e.shiftKey && !e.altKey && key === 'j') {
        e.preventDefault();
        toggleAiModal({ onSaved: () => window.appRouter?.refresh?.() });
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

      // Esc → Chiude il livello attivo (popover, modale, AI Inspector o sfoca Quick Inbox)
      if (e.key === 'Escape') {
        if (dismissTopOverlay(input)) {
          e.preventDefault();
        }
      }
    });
  }
}
