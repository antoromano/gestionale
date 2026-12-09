// src/mobile/mobile-app.js
// Shell Mobile nativa stile iOS: Bottom Tab Bar frosted-glass (5 tab + FAB blu "+"),
// pila di navigazione con barra "← Torna a Home" nelle sottoviste, edge-swipe back
// e sincronizzazione reattiva non intrusiva con cloud/store.

import './mobile.css';
import { store } from '../services/store.js';
import { cloud } from '../services/cloud.js';
import { showToastWithAction } from '../utils/toast.js';
import { mi, esc, isSheetOpen } from './ui.js';
import { initNativeIos } from './native-ios.js';
import * as home from './views/m-home.js';
import * as add from './views/m-add.js';
import * as calendar from './views/m-calendar.js';
import * as tasks from './views/m-tasks.js';
import * as body from './views/m-body.js';
import * as finances from './views/m-finances.js';
import * as notes from './views/m-notes.js';
import * as clients from './views/m-clients.js';
import * as projects from './views/m-projects.js';
import * as search from './views/m-search.js';
import * as profile from './views/m-profile.js';
import * as collections from './views/m-collections.js';

const TABS = [
  { route: 'home', label: 'Home', icon: 'home' },
  { route: 'calendar', label: 'Agenda', icon: 'calendar' },
  { route: 'tasks', label: 'To-do', icon: 'tasks' },
  { route: 'body', label: 'Corpo', icon: 'body' },
  { route: 'finances', label: 'Soldi', icon: 'wallet' },
];

const VIEWS = {
  home,
  calendar,
  tasks,
  body,
  add,
  finances,
  notes,
  clients,
  client: clients,
  projects,
  search,
  profile,
  collections,
};

const TAB_ROUTES = new Set(TABS.map(t => t.route));

class MobileApp {
  constructor(root, { session }) {
    this.root = root;
    this.session = session;
    this.stack = [{ route: 'home', params: {} }];
    this.cleanup = null;
    this.refreshTimer = null;
    this.lastAlertedSyncError = null;

    root.innerHTML = `
      <div class="m-shell">
        <main id="m-view" tabindex="-1"></main>
      </div>
      <nav class="m-bottom-nav" id="m-nav" aria-label="Navigazione principale">
        ${TABS.map(t => `
          <button type="button" class="m-tab" data-m-tab="${t.route}">
            ${mi(t.icon, 22)}
            <span>${esc(t.label)}</span>
          </button>`).join('')}
        <div class="m-fab-slot">
          <button type="button" class="m-fab" data-m-nav="add" aria-label="Cattura rapida e creazione">${mi('plus', 25, 2.4)}</button>
        </div>
      </nav>
      <div class="m-return-home-bar" id="m-return" hidden>
        <button type="button" class="m-return-home" data-m-home aria-label="Torna a Home">
          ${mi('arrowLeft', 19, 2.2)}
          <span>Torna a Home</span>
        </button>
      </div>`;

    this.view = root.querySelector('#m-view');
    this.nav = root.querySelector('#m-nav');
    this.returnBar = root.querySelector('#m-return');

    // Delegazione unica dei click di navigazione
    root.addEventListener('click', (e) => {
      const tab = e.target.closest('[data-m-tab]');
      if (tab) {
        this.go(tab.dataset.mTab);
        return;
      }
      const nav = e.target.closest('[data-m-nav]');
      if (nav) {
        let params = {};
        try {
          params = nav.dataset.mParams ? JSON.parse(nav.dataset.mParams) : {};
        } catch {
          params = {};
        }
        this.navigate(nav.dataset.mNav, params);
        return;
      }
      if (e.target.closest('[data-m-back]')) {
        this.back();
        return;
      }
      if (e.target.closest('[data-m-home]')) {
        this.go('home');
      }
    });

    // Edge-swipe sinistro stile iOS per tornare indietro nelle sottoviste
    this.wireEdgeSwipeBack();

    // Cronologia browser / tasto Indietro nativo
    window.addEventListener('popstate', (e) => {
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

  wireEdgeSwipeBack() {
    let startX = 0;
    let startY = 0;
    let tracking = false;

    this.root.addEventListener('touchstart', (e) => {
      if (e.touches.length !== 1 || this.stack.length <= 1 || isSheetOpen()) {
        tracking = false;
        return;
      }
      const t = e.touches[0];
      if (t.clientX <= 24) {
        startX = t.clientX;
        startY = t.clientY;
        tracking = true;
      } else {
        tracking = false;
      }
    }, { passive: true });

    this.root.addEventListener('touchend', (e) => {
      if (!tracking) return;
      tracking = false;
      const t = e.changedTouches?.[0];
      if (!t) return;
      const dx = t.clientX - startX;
      const dy = Math.abs(t.clientY - startY);
      if (dx > 72 && dy < 48) {
        this.back();
      }
    }, { passive: true });

    this.root.addEventListener('touchcancel', () => {
      tracking = false;
    }, { passive: true });
  }

  get current() {
    return this.stack[this.stack.length - 1];
  }

  /** Scheda principale: azzera la pila di navigazione. */
  go(route, params = {}) {
    const r = VIEWS[route] ? route : 'home';
    if (this.stack.length === 1 && this.current.route === r && !Object.keys(params).length) {
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    this.stack = [{ route: r, params }];
    history.pushState({ mStack: this.stack }, '');
    this.render();
  }

  /** Sottovista secondaria (o scheda principale se appartiene ai 5 tab). */
  navigate(route, params = {}) {
    if (!VIEWS[route]) return;
    if (TAB_ROUTES.has(route)) {
      this.go(route, params);
      return;
    }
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
      if (typing || isSheetOpen() || document.querySelector('.modal-overlay')) return;
      if (this.current.route === 'search') return;
      this.refresh();
    }, 280);
  }

  render({ keepScroll = false } = {}) {
    const { route, params } = this.current;
    const isTab = TAB_ROUTES.has(route) && this.stack.length === 1;
    this.nav.hidden = !isTab;
    this.returnBar.hidden = isTab;

    this.nav.querySelectorAll('[data-m-tab]').forEach(b => {
      if (b.dataset.mTab === route) b.setAttribute('aria-current', 'page');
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
      initial: (this.session?.user?.email || store.getSettings()?.owner_name || 'G').charAt(0).toUpperCase(),
    };

    const view = VIEWS[route] || home;
    const out = view.render(this.view, ctx, route);
    if (typeof out === 'function') this.cleanup = out;

    this.paintSync();
    if (!keepScroll) window.scrollTo(0, 0);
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
