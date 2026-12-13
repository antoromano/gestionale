// src/mobile/mobile-app.js
// Shell Mobile nativa stile iOS (BLOCCO P2A):
// - Floating Pill inferiore a 4 tab principali (Home, Lavoro, Corpo, Agenda) con icone animate
//   e compattazione automatica allo scroll (shrinks on scroll)
// - Sottomenu a scomparsa sopra la pillola al tap / long-press / swipe-up (zero barre chip fisse in header)
// - Push-over Drawer da destra "Account & Archivi" (Note & Inbox, Raccolte, Cestino, Impostazioni, Elimina Account)
// - Gesti senza conflitti: swipe-back nelle viste dettaglio (stack > 1) e swipe tra le 4 tab (stack === 1)
// - Nessuna barra .m-return-home-bar ("← Torna a Home"): le sottoviste usano < Indietro nell'header.
// (Nota: m-ai.js resta archiviato e non importato.)

import './mobile.css';
import { store } from '../services/store.js';
import { cloud } from '../services/cloud.js';
import { showToastWithAction } from '../utils/toast.js';
import { mi, esc, isSheetOpen } from './ui.js';
import { initNativeIos } from './native-ios.js';
import { hapticLight, hapticWarning } from './haptics.js';
import {
  MAIN_TABS,
  DRAWER_ITEMS,
  getMainTabById,
  getMainTabForRoute,
  getSubTabForRoute,
  getAdjacentMainTab,
  isRootTabRoute,
} from './nav-config.js';
import * as home from './views/m-home.js';
import * as add from './views/m-add.js';
import * as agenda from './views/m-agenda.js';
import * as body from './views/m-body.js';
import * as finances from './views/m-finances.js';
import * as notes from './views/m-notes.js';
import * as clients from './views/m-clients.js';
import * as projects from './views/m-projects.js';
import * as services from './views/m-services.js';
import * as quotes from './views/m-quotes.js';
import * as subscriptions from './views/m-subscriptions.js';
import * as search from './views/m-search.js';
import * as profile from './views/m-profile.js';
import * as collections from './views/m-collections.js';
import * as trash from './views/m-trash.js';

const VIEWS = {
  home,
  agenda,
  calendar: agenda,
  tasks: agenda,
  body,
  add,
  finances,
  notes,
  clients,
  client: clients,
  projects,
  quotes,
  services,
  subscriptions,
  search,
  profile,
  collections,
  trash,
};

function hasHorizontalScrollAncestor(el, stopAt) {
  let cur = el;
  while (cur && cur !== stopAt && cur !== document.body) {
    if (cur.scrollWidth > cur.clientWidth + 6) {
      const style = window.getComputedStyle(cur);
      const ox = style.overflowX;
      if (ox === 'auto' || ox === 'scroll') return true;
    }
    cur = cur.parentElement;
  }
  return false;
}

class MobileApp {
  constructor(root, { session }) {
    this.root = root;
    this.session = session;
    this.stack = [{ route: 'home', params: {} }];
    this.cleanup = null;
    this.refreshTimer = null;
    this.lastAlertedSyncError = null;
    this.openSubmenuTabId = null;
    this.drawerOpen = false;
    this.lastSubTabByMain = {};
    this.lastScrollY = 0;

    root.innerHTML = `
      <div class="m-shell">
        <main id="m-view" tabindex="-1"></main>
      </div>

      <div class="m-submenu-scrim" id="m-submenu-scrim" hidden></div>

      <div class="m-pill-dock" id="m-nav">
        <div class="m-tab-submenu" id="m-submenu" role="menu" aria-label="Sottomenu sezione" hidden></div>
        <nav class="m-pill-nav" id="m-pill-nav" aria-label="Navigazione principale">
          ${MAIN_TABS.map(t => `
            <button type="button" class="m-pill-tab" data-m-pill-tab="${t.id}" aria-haspopup="${t.subTabs.length ? 'menu' : 'false'}" aria-expanded="false">
              <span class="m-pill-icon" aria-hidden="true">${mi(t.icon, 21, 1.95)}</span>
              <span class="m-pill-label">${esc(t.label)}</span>
              ${t.subTabs.length ? '<span class="m-pill-dot" aria-hidden="true"></span>' : ''}
            </button>`).join('')}
        </nav>
      </div>

      <div class="m-drawer-backdrop" id="m-drawer-backdrop" hidden>
        <aside class="m-drawer" id="m-drawer" role="dialog" aria-modal="true" aria-label="Account e archivi"></aside>
      </div>`;

    this.view = root.querySelector('#m-view');
    this.dock = root.querySelector('#m-nav');
    this.pillNav = root.querySelector('#m-pill-nav');
    this.submenuEl = root.querySelector('#m-submenu');
    this.submenuScrim = root.querySelector('#m-submenu-scrim');
    this.drawerBackdrop = root.querySelector('#m-drawer-backdrop');
    this.drawerEl = root.querySelector('#m-drawer');

    this.wireNavigationEvents();
    this.wirePillGestures();
    this.wireSwipeNavigation();
    this.wireScrollEffects();
    this.wireDrawerGestures();

    window.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (this.drawerOpen) this.closeDrawer();
      else if (this.openSubmenuTabId) this.closeSubmenu();
    });

    // Cronologia browser / tasto Indietro nativo
    window.addEventListener('popstate', (e) => {
      this.closeSubmenu({ silent: true });
      this.closeDrawer({ immediate: true });
      const stack = e.state?.mStack;
      this.stack = Array.isArray(stack) && stack.length ? stack : [{ route: 'home', params: {} }];
      this.render();
    });
    history.replaceState({ mStack: this.stack }, '');

    // Aggiornamenti realtime/cloud senza interrompere digitazione o bottom sheet aperti
    store.subscribe(() => this.scheduleRefresh());
    cloud.subscribe(() => this.paintSync());

    this.render();
  }

  get userInitial() {
    const profileName = store.getUserProfile?.()?.display_name;
    const raw = profileName || this.session?.user?.email || store.getSettings()?.owner_name || 'G';
    return String(raw).trim().charAt(0).toUpperCase() || 'G';
  }

  wireNavigationEvents() {
    this.submenuScrim.addEventListener('click', () => this.closeSubmenu());

    this.drawerBackdrop.addEventListener('click', (e) => {
      if (e.target === this.drawerBackdrop) this.closeDrawer();
    });

    this.root.addEventListener('click', (e) => {
      // Submenu item selezionato
      const subBtn = e.target.closest('[data-m-subtab]');
      if (subBtn) {
        const tabId = subBtn.dataset.mParentTab;
        const subId = subBtn.dataset.mSubtab;
        const tab = getMainTabById(tabId);
        const sub = tab?.subTabs.find(s => s.id === subId);
        this.closeSubmenu({ silent: true });
        if (sub) {
          hapticLight();
          this.lastSubTabByMain[tabId] = { route: sub.route, params: { ...(sub.params || {}) } };
          this.go(sub.route, { ...(sub.params || {}) });
        }
        return;
      }

      // Click su una delle 4 tab della Floating Pill
      const pillTab = e.target.closest('[data-m-pill-tab]');
      if (pillTab) {
        if (pillTab.dataset.longPressHandled === '1') {
          pillTab.dataset.longPressHandled = '';
          return;
        }
        const tabId = pillTab.dataset.mPillTab;
        this.handlePillTabTap(tabId);
        return;
      }

      // Apertura / chiusura Push-over Drawer dal profilo
      if (e.target.closest('[data-m-drawer]')) {
        hapticLight();
        this.openDrawer();
        return;
      }
      if (e.target.closest('[data-m-drawer-close]')) {
        this.closeDrawer();
        return;
      }
      const drawerNav = e.target.closest('[data-m-drawer-nav]');
      if (drawerNav) {
        const target = drawerNav.dataset.mDrawerNav;
        hapticLight();
        this.closeDrawer();
        this.navigate(target);
        return;
      }
      if (e.target.closest('[data-m-drawer-delete]')) {
        hapticWarning();
        this.closeDrawer();
        setTimeout(() => profile.openDeleteAccountFlow(), 160);
        return;
      }

      // Link interni verso una route tab radice (es. da Home cards)
      const tab = e.target.closest('[data-m-tab]');
      if (tab) {
        let params = {};
        try {
          params = tab.dataset.mParams ? JSON.parse(tab.dataset.mParams) : {};
        } catch {
          params = {};
        }
        hapticLight();
        this.go(tab.dataset.mTab, params);
        return;
      }

      // Link interni verso sottoviste / dettagli
      const nav = e.target.closest('[data-m-nav]');
      if (nav) {
        let params = {};
        try {
          params = nav.dataset.mParams ? JSON.parse(nav.dataset.mParams) : {};
        } catch {
          params = {};
        }
        hapticLight();
        this.navigate(nav.dataset.mNav, params);
        return;
      }

      if (e.target.closest('[data-m-back]')) {
        hapticLight();
        this.back();
        return;
      }

      if (e.target.closest('[data-m-home]')) {
        hapticLight();
        this.go('home');
      }
    });
  }

  /**
   * Hold for shortcuts + Swipe-up sulla Floating Pill:
   * tenere premuto (>= 320ms) o trascinare verso l'alto su una tab con sotto-tab
   * apre immediatamente il pannello compatto sopra la pillola.
   */
  wirePillGestures() {
    let holdTimer = null;
    let startY = 0;
    let activeBtn = null;

    const clearHold = () => {
      if (holdTimer) {
        clearTimeout(holdTimer);
        holdTimer = null;
      }
    };

    this.pillNav.addEventListener('touchstart', (e) => {
      if (e.touches.length !== 1) return;
      const btn = e.target.closest('[data-m-pill-tab]');
      if (!btn) return;
      const tab = getMainTabById(btn.dataset.mPillTab);
      if (!tab?.subTabs.length) return;
      activeBtn = btn;
      startY = e.touches[0].clientY;
      clearHold();
      holdTimer = setTimeout(() => {
        btn.dataset.longPressHandled = '1';
        this.openSubmenu(tab.id);
      }, 320);
    }, { passive: true });

    this.pillNav.addEventListener('touchmove', (e) => {
      if (!activeBtn || e.touches.length !== 1) return;
      const dy = e.touches[0].clientY - startY;
      if (dy < -22) {
        clearHold();
        const tabId = activeBtn.dataset.mPillTab;
        activeBtn.dataset.longPressHandled = '1';
        activeBtn = null;
        this.openSubmenu(tabId);
      } else if (Math.abs(dy) > 14) {
        clearHold();
      }
    }, { passive: true });

    const onEnd = () => {
      clearHold();
      activeBtn = null;
    };
    this.pillNav.addEventListener('touchend', onEnd, { passive: true });
    this.pillNav.addEventListener('touchcancel', onEnd, { passive: true });
  }

  handlePillTabTap(tabId) {
    const tab = getMainTabById(tabId);
    if (!tab) return;

    // Tab senza sotto-tab (Home): naviga direttamente
    if (!tab.subTabs.length) {
      this.closeSubmenu({ silent: true });
      hapticLight();
      this.go(tab.defaultRoute, tab.defaultParams || {});
      return;
    }

    // Tab con sotto-tab: apri o chiudi il sottomenu a scomparsa sopra la pillola
    if (this.openSubmenuTabId === tabId) {
      this.closeSubmenu();
    } else {
      this.openSubmenu(tabId);
    }
  }

  openSubmenu(tabId) {
    const tab = getMainTabById(tabId);
    if (!tab || !tab.subTabs.length) return;
    this.openSubmenuTabId = tabId;
    this.pillNav.classList.remove('is-shrunk');
    hapticLight();

    const activeSub = getSubTabForRoute(this.current.route, this.current.params);
    this.submenuEl.innerHTML = `
      <div class="m-submenu-head">
        <span class="m-submenu-title">${esc(tab.label)}</span>
        <span class="m-submenu-hint">Scegli sezione</span>
      </div>
      <div class="m-submenu-grid ${tab.subTabs.length <= 3 ? 'is-compact' : ''}">
        ${tab.subTabs.map(sub => {
          const isActive = activeSub?.id === sub.id && getMainTabForRoute(this.current.route) === tab.id;
          return `
            <button type="button" class="m-submenu-item ${isActive ? 'is-active' : ''}" role="menuitem" data-m-parent-tab="${esc(tab.id)}" data-m-subtab="${esc(sub.id)}">
              <span class="m-submenu-item-icon">${mi(sub.icon, 18, 1.95)}</span>
              <span class="m-submenu-item-label">${esc(sub.label)}</span>
            </button>`;
        }).join('')}
      </div>`;

    this.submenuScrim.hidden = false;
    this.submenuEl.hidden = false;
    requestAnimationFrame(() => {
      this.submenuScrim.classList.add('is-open');
      this.submenuEl.classList.add('is-open');
    });

    this.pillNav.querySelectorAll('[data-m-pill-tab]').forEach(btn => {
      btn.setAttribute('aria-expanded', btn.dataset.mPillTab === tabId ? 'true' : 'false');
    });
  }

  closeSubmenu({ silent = false } = {}) {
    if (!this.openSubmenuTabId && this.submenuEl.hidden) return;
    this.openSubmenuTabId = null;
    this.submenuScrim.classList.remove('is-open');
    this.submenuEl.classList.remove('is-open');
    this.pillNav.querySelectorAll('[data-m-pill-tab]').forEach(btn => {
      btn.setAttribute('aria-expanded', 'false');
    });
    if (silent) {
      this.submenuScrim.hidden = true;
      this.submenuEl.hidden = true;
      return;
    }
    setTimeout(() => {
      if (!this.openSubmenuTabId) {
        this.submenuScrim.hidden = true;
        this.submenuEl.hidden = true;
      }
    }, 170);
  }

  paintDrawer() {
    const email = this.session?.user?.email || '';
    const userProfile = store.getUserProfile();
    const settings = store.getSettings();
    const displayName = userProfile.display_name || settings.owner_name || settings.business_name || 'Account attivo';
    const trashCount = store.getAllTrash().length;
    const queuedCount = store.getQueuedNotes().length;

    this.drawerEl.innerHTML = `
      <div class="m-drawer-head">
        <div class="m-drawer-user">
          <span class="m-avatar m-avatar-sm" aria-hidden="true">
            ${esc(this.userInitial)}
            <span class="m-sync-dot" data-m-sync></span>
          </span>
          <div class="m-drawer-user-text">
            <div class="m-drawer-name">${esc(displayName)}</div>
            <div class="m-drawer-email">${esc(email || 'Account & Archivi')}</div>
          </div>
        </div>
        <button type="button" class="m-icon-btn" data-m-drawer-close aria-label="Chiudi menu">${mi('close', 19)}</button>
      </div>

      <div class="m-drawer-body">
        <div class="m-drawer-section-label">Account & Archivi</div>
        <div class="m-list">
          ${DRAWER_ITEMS.map(item => {
            const badge = item.id === 'trash' && trashCount > 0
              ? `<span class="m-tag amber">${trashCount}</span>`
              : item.id === 'notes' && queuedCount > 0
                ? `<span class="m-tag">${queuedCount}</span>`
                : '';
            return `
              <button type="button" class="m-row" data-m-drawer-nav="${esc(item.route)}">
                <span class="m-icon-badge ${item.tone}">${mi(item.icon, 19)}</span>
                <span class="m-row-main">
                  <span class="m-row-title">${esc(item.label)}</span>
                  <span class="m-row-sub">${esc(item.subtitle)}</span>
                </span>
                <span class="m-row-end">${badge}${mi('chevron', 17)}</span>
              </button>`;
          }).join('')}
        </div>
      </div>

      <div class="m-drawer-foot">
        <button type="button" class="m-btn m-btn-danger m-btn-block" data-m-drawer-delete>
          ${mi('trash', 18)} Elimina Account
        </button>
      </div>`;

    this.paintSync();
  }

  openDrawer() {
    this.closeSubmenu({ silent: true });
    this.paintDrawer();
    this.drawerOpen = true;
    this.drawerBackdrop.hidden = false;
    document.body.classList.add('m-drawer-open');
    requestAnimationFrame(() => {
      this.drawerBackdrop.classList.add('is-open');
    });
  }

  closeDrawer({ immediate = false } = {}) {
    if (!this.drawerOpen && this.drawerBackdrop.hidden) return;
    this.drawerOpen = false;
    document.body.classList.remove('m-drawer-open');
    this.drawerBackdrop.classList.remove('is-open');
    if (immediate) {
      this.drawerBackdrop.hidden = true;
      return;
    }
    setTimeout(() => {
      if (!this.drawerOpen) {
        this.drawerBackdrop.hidden = true;
      }
    }, 230);
  }

  wireDrawerGestures() {
    let startX = 0;
    let startY = 0;
    let tracking = false;

    this.drawerEl.addEventListener('touchstart', (e) => {
      if (!this.drawerOpen || e.touches.length !== 1) return;
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
      tracking = true;
    }, { passive: true });

    this.drawerEl.addEventListener('touchend', (e) => {
      if (!tracking) return;
      tracking = false;
      const t = e.changedTouches?.[0];
      if (!t) return;
      const dx = t.clientX - startX;
      const dy = Math.abs(t.clientY - startY);
      if (dx > 56 && dy < 52) {
        this.closeDrawer();
      }
    }, { passive: true });

    this.drawerEl.addEventListener('touchcancel', () => {
      tracking = false;
    }, { passive: true });
  }

  /**
   * Gestione unificata e priva di conflitti dei gesti orizzontali:
   * - stack.length > 1 (vista dettaglio): Swipe-back orizzontale (ovunque tranne [data-no-swipe])
   * - stack.length === 1 (livello tab radice): Swipe tra le 4 tab principali
   *   (ignora [data-no-tab-swipe], aree a scroll orizzontale, sheet, drawer e sottomenu aperti)
   */
  wireSwipeNavigation() {
    let startX = 0;
    let startY = 0;
    let mode = null; // 'back' | 'tab' | null

    this.root.addEventListener('touchstart', (e) => {
      mode = null;
      if (e.touches.length !== 1 || isSheetOpen() || this.drawerOpen || this.openSubmenuTabId) return;
      if (e.target.closest('input, textarea, select, [contenteditable="true"]')) return;

      const t = e.touches[0];
      startX = t.clientX;
      startY = t.clientY;

      if (this.stack.length > 1) {
        if (e.target.closest('[data-no-swipe]')) return;
        mode = 'back';
      } else {
        if (e.target.closest('[data-no-tab-swipe], .m-pills, .m-days, .m-pill-dock')) return;
        if (hasHorizontalScrollAncestor(e.target, this.root)) return;
        mode = 'tab';
      }
    }, { passive: true });

    this.root.addEventListener('touchend', (e) => {
      if (!mode) return;
      const currentMode = mode;
      mode = null;
      const t = e.changedTouches?.[0];
      if (!t) return;

      const dx = t.clientX - startX;
      const dy = Math.abs(t.clientY - startY);
      if (Math.abs(dx) < 64 || Math.abs(dx) < dy * 1.45 || dy > 56) return;

      if (currentMode === 'back') {
        if (dx > 64) {
          hapticLight();
          this.back();
        }
        return;
      }

      if (currentMode === 'tab') {
        const activeTabId = getMainTabForRoute(this.current.route);
        if (!activeTabId) return;
        const direction = dx < 0 ? 1 : -1;
        const nextTab = getAdjacentMainTab(activeTabId, direction);
        if (!nextTab) return;
        hapticLight();
        const remembered = this.lastSubTabByMain[nextTab.id];
        if (remembered) {
          this.go(remembered.route, { ...(remembered.params || {}) });
        } else {
          this.go(nextTab.defaultRoute, { ...(nextTab.defaultParams || {}) });
        }
      }
    }, { passive: true });

    this.root.addEventListener('touchcancel', () => {
      mode = null;
    }, { passive: true });
  }

  /**
   * Effetti scroll:
   * 1. Shrinks on scroll sulla Floating Pill (si compatta scorrendo verso il basso)
   * 2. Collapsing Title nell'header radice
   */
  wireScrollEffects() {
    let ticking = false;
    const onScroll = () => {
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(() => {
        ticking = false;
        const y = window.scrollY || 0;
        const delta = y - this.lastScrollY;
        this.lastScrollY = y;

        const headerEl = this.view.querySelector('[data-m-header]');
        if (headerEl) {
          headerEl.classList.toggle('is-scrolled', y > 46);
        }

        if (!this.openSubmenuTabId && !this.dock.hidden) {
          if (y > 42 && delta > 6) {
            this.pillNav.classList.add('is-shrunk');
          } else if (delta < -6 || y < 24) {
            this.pillNav.classList.remove('is-shrunk');
          }
        }
      });
    };
    window.addEventListener('scroll', onScroll, { passive: true });
  }

  get current() {
    return this.stack[this.stack.length - 1];
  }

  /** Scheda principale (o sotto-tab di una delle 4 tab): azzera la pila di navigazione. */
  go(route, params = {}) {
    const r = VIEWS[route] ? route : 'home';
    const mainTabId = getMainTabForRoute(r);
    if (mainTabId) {
      this.lastSubTabByMain[mainTabId] = { route: r, params: { ...params } };
    }
    const sameParams = JSON.stringify(this.current.params || {}) === JSON.stringify(params || {});
    if (this.stack.length === 1 && this.current.route === r && sameParams) {
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    this.closeSubmenu({ silent: true });
    this.pillNav.classList.remove('is-shrunk');
    this.stack = [{ route: r, params }];
    history.pushState({ mStack: this.stack }, '');
    this.render();
  }

  /** Sottovista secondaria (o cambio diretto verso una scheda tab radice). */
  navigate(route, params = {}) {
    if (!VIEWS[route]) return;
    if (isRootTabRoute(route)) {
      this.go(route, params);
      return;
    }
    this.closeSubmenu({ silent: true });
    this.stack = [...this.stack, { route, params }];
    history.pushState({ mStack: this.stack }, '');
    this.render();
  }

  back() {
    if (this.stack.length > 1) history.back();
    else this.go('home');
  }

  refresh() {
    const y = window.scrollY;
    this.render({ keepScroll: true });
    window.scrollTo(0, y);
  }

  scheduleRefresh() {
    clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => {
      const active = document.activeElement;
      const typing = active && this.view.contains(active) && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName);
      if (typing || isSheetOpen() || this.drawerOpen || document.querySelector('.modal-overlay')) return;
      if (this.current.route === 'search') return;
      this.refresh();
    }, 280);
  }

  render({ keepScroll = false } = {}) {
    const { route, params } = this.current;
    const activeMainTab = getMainTabForRoute(route);
    const isRootLevel = Boolean(activeMainTab) && this.stack.length === 1;

    this.dock.hidden = !isRootLevel;
    if (!isRootLevel) {
      this.closeSubmenu({ silent: true });
    }

    this.pillNav.querySelectorAll('[data-m-pill-tab]').forEach(b => {
      const active = b.dataset.mPillTab === activeMainTab;
      if (active) b.setAttribute('aria-current', 'page');
      else b.removeAttribute('aria-current');
    });

    try {
      this.cleanup?.();
    } catch {
      /* nessun cleanup pendente */
    }
    this.cleanup = null;

    const ctx = {
      app: this,
      session: this.session,
      params,
      canGoBack: this.stack.length > 1,
      navigate: (r, p) => this.navigate(r, p),
      go: (r, p) => this.go(r, p),
      back: () => this.back(),
      refresh: () => this.refresh(),
      openDrawer: () => this.openDrawer(),
      initial: this.userInitial,
    };

    const view = VIEWS[route] || home;
    const out = view.render(this.view, ctx, route);
    if (typeof out === 'function') this.cleanup = out;

    this.paintSync();
    if (!keepScroll) {
      this.lastScrollY = 0;
      window.scrollTo(0, 0);
    }
  }

  paintSync() {
    const s = cloud.getStatus();
    const state = s.state === 'stopped' ? 'offline' : s.state;
    this.root.querySelectorAll('[data-m-sync]').forEach(el => {
      el.dataset.state = state;
    });
    if (s.state === 'error' || s.failedRows > 0) {
      const sig = `${s.failedRows}|${s.lastError || 'err'}`;
      if (this.lastAlertedSyncError !== sig) {
        this.lastAlertedSyncError = sig;
        const msg = s.failedRows > 0
          ? `Sync: ${s.failedRows} ${s.failedRows === 1 ? 'modifica non salvata' : 'modifiche non salvate'} nel cloud.`
          : `Sync cloud fallita: ${s.lastError || 'controlla la connessione'}`;
        showToastWithAction(msg, 'Riprova', () => {
          this.lastAlertedSyncError = null;
          cloud.retryNow().catch(() => {});
        }, { type: 'error', durationMs: 10000 });
      }
    } else if (s.state === 'idle' && s.failedRows === 0) {
      this.lastAlertedSyncError = null;
    }
  }
}

export function startMobileApp({ session } = {}) {
  let root = document.getElementById('mobile-app-root');
  if (!root) {
    root = document.createElement('div');
    root.id = 'mobile-app-root';
    document.body.insertBefore(root, document.body.firstChild);
  }
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', '#F2F2F7');
  initNativeIos();
  const app = new MobileApp(root, { session });
  window.mobileApp = app;
  return app;
}
