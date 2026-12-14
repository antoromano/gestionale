// src/main.js
// Application Bootstrap & Central Router

import { store } from './services/store.js';
import { renderDashboard } from './modules/dashboard.js';
import { renderNotesInbox } from './modules/notes-inbox.js';
import { renderBody } from './modules/body.js';
import { renderCollections } from './modules/collections.js';
import { renderTodos } from './modules/todos.js';
import { renderClients } from './modules/clients.js';
import { renderProjects } from './modules/projects.js';
import { renderCalendar } from './modules/calendar.js';
import { renderQuotes, openQuoteEditorModal } from './modules/quotes.js';
import { renderFinances } from './modules/finances.js';
import { renderReports } from './modules/reports.js';
import { renderCatalog } from './modules/catalog.js';
import { renderSettings } from './modules/settings.js';
import { renderHelp } from './modules/help.js';
import { renderTrash } from './modules/trash.js';
import { buildShell, wireInbox, PAGE_TITLES } from './modules/shell.js';
import { showAuthScreen, hideAuthScreen } from './modules/auth-screen.js';
import { initTheme, applyTheme } from './services/theme.js';

initTheme();

const SPLASH_CIRCUMFERENCE = 2 * Math.PI * 29;
function setSplash(percent, { show = true, appName = '' } = {}) {
  const el = document.getElementById('app-splash');
  if (!el) return;
  if (appName) {
    const nameEl = document.getElementById('app-splash-name');
    if (nameEl) nameEl.textContent = appName;
  }
  const pct = Math.max(0, Math.min(100, Math.round(percent)));
  const arc = document.getElementById('app-splash-arc');
  const label = document.getElementById('app-splash-pct');
  if (arc) {
    arc.style.strokeDasharray = String(SPLASH_CIRCUMFERENCE.toFixed(2));
    arc.style.strokeDashoffset = String((SPLASH_CIRCUMFERENCE * (1 - pct / 100)).toFixed(2));
  }
  if (label) label.textContent = `${pct}%`;
  el.classList.toggle('is-hidden', !show);
}
import { mountSyncStatus } from './modules/sync-status.js';
import { getSupabase } from './services/supabase.js';
import {
  getSession,
  onAuthChange,
  performCleanSignOut,
  handleAuthCallbackUrl,
} from './services/auth.js';
import { cloud } from './services/cloud.js';
import { localCache } from './services/local-cache.js';
import { exportFullBackup, openImportModal } from './modules/backup.js';
import { shouldUseMobileUi, isNativeApp } from './utils/device.js';

// Espone i moduli globalmente per interazioni rapide
window._appModules = {
  quotes: { openQuoteEditorModal },
};

// Alias di rotte legacy: il vecchio modulo Spese vive ora in Finanze & Spese, Second Brain in Note & Inbox
const ROUTE_ALIASES = {
  expenses: 'finances',
  brain: 'notes',
};

export class Router {
  constructor() {
    this.currentRoute = 'dashboard';
    this.routeParams = {};
    this.historyStack = [];
    this.subBack = null;
    this.container = document.getElementById('app-main-content');
    this.pageTitle = document.getElementById('page-title-text');
    this.sidebar = document.getElementById('app-sidebar');

    this.routes = {
      dashboard: { title: 'Oggi', render: renderDashboard },
      notes: { title: 'Note & Inbox', render: renderNotesInbox },
      body: { title: 'Corpo', render: renderBody },
      collections: { title: 'Raccolte', render: renderCollections },
      todos: { title: 'Cose da fare', render: renderTodos },
      clients: { title: 'Clienti', render: renderClients },
      projects: { title: 'Progetti', render: renderProjects },
      calendar: { title: 'Calendario', render: renderCalendar },
      quotes: { title: 'Preventivi', render: renderQuotes },
      finances: { title: 'Entrate e uscite', render: renderFinances },
      reports: { title: 'Report', render: renderReports },
      catalog: { title: 'Listino servizi', render: renderCatalog },
      settings: { title: 'Impostazioni', render: renderSettings },
      help: { title: 'Guida', render: renderHelp },
      trash: { title: 'Cestino', render: renderTrash },
    };

    this.init();
  }

  init() {
    document.querySelectorAll('[data-route]').forEach(el => {
      el.addEventListener('click', (e) => {
        e.preventDefault();
        const route = el.getAttribute('data-route');
        this.navigate(route);
        if (this.sidebar) this.sidebar.classList.remove('open');
      });
    });

    const menuToggle = document.getElementById('mobile-menu-toggle');
    if (menuToggle) {
      menuToggle.addEventListener('click', () => {
        this.sidebar?.classList.toggle('open');
      });
    }

    this.backBtn = document.getElementById('top-back-btn');
    this.backBtn?.addEventListener('click', () => this.goBack());

    document.getElementById('quick-backup-export')?.addEventListener('click', () => exportFullBackup());
    document.getElementById('quick-backup-import')?.addEventListener('click', () => openImportModal(document.body, this, () => this.refresh()));

    this.applyTheme();

    store.subscribe(() => {
      this.updateBadges();
      this.applyTheme();
    });

    this.updateBadges();
    this.navigate('dashboard');
  }

  navigate(route, params = {}, { fromBack = false } = {}) {
    route = ROUTE_ALIASES[route] || route;
    if (!this.routes[route]) route = 'dashboard';
    if (!fromBack && route !== this.currentRoute) {
      this.historyStack.push({ route: this.currentRoute, params: this.routeParams });
      if (this.historyStack.length > 50) this.historyStack.shift();
    }
    this.subBack = null;
    this.currentRoute = route;
    this.routeParams = params;

    if (this.pageTitle) {
      this.pageTitle.textContent = PAGE_TITLES[route] || this.routes[route].title;
    }

    document.querySelectorAll('[data-route]').forEach(el => {
      const isCurrent = el.getAttribute('data-route') === route;
      el.classList.toggle('active', isCurrent);
      if (isCurrent) el.setAttribute('aria-current', 'page');
      else el.removeAttribute('aria-current');
    });

    this.routes[route].render(this.container, this, params);
    document.body.dataset.route = route;
    this.updateBackButton();
    window.scrollTo(0, 0);
  }

  /** Una sottovista (es. Scheda Cliente) dichiara come tornare al proprio elenco. null = nessuna sottovista. */
  setBack(fn) {
    this.subBack = typeof fn === 'function' ? fn : null;
    this.updateBackButton();
  }

  canGoBack() {
    return Boolean(this.subBack) || this.historyStack.length > 0;
  }

  /** Torna indietro: prima esce dalla sottovista, poi risale la cronologia delle pagine. */
  goBack() {
    if (this.subBack) {
      const fn = this.subBack;
      this.subBack = null;
      fn();
      this.updateBackButton();
      return true;
    }
    const prev = this.historyStack.pop();
    if (!prev) { this.updateBackButton(); return false; }
    this.navigate(prev.route, prev.params || {}, { fromBack: true });
    return true;
  }

  updateBackButton() {
    if (this.backBtn) this.backBtn.hidden = !this.canGoBack();
  }

  refresh() {
    this.navigate(this.currentRoute, this.routeParams);
  }

  applyTheme() {
    const settings = store.getSettings();
    const rootStyle = document.documentElement.style;
    rootStyle.setProperty('--primary', settings.primary_color || '#1D1D1F');

    const rawAccent = (settings.accent_color || '').trim();
    const effectiveAccent = (!rawAccent || rawAccent.toLowerCase() === '#2563eb') ? '#0066CC' : rawAccent;
    rootStyle.setProperty('--accent', effectiveAccent);
    rootStyle.setProperty('--accent-primary', effectiveAccent);

    const appNameEl = document.getElementById('sidebar-app-name');
    if (appNameEl) appNameEl.textContent = settings.app_name || 'Gestionale';
    document.title = settings.app_name || 'Gestionale';

    const logoContainer = document.getElementById('sidebar-logo-container');
    if (logoContainer) {
      if (settings.logo_url) {
        logoContainer.innerHTML = `<img src="${settings.logo_url}" class="sidebar-logo" alt="Logo" />`;
      } else {
        const initial = (settings.app_name || 'G').charAt(0).toUpperCase();
        logoContainer.innerHTML = `<div class="sidebar-logo-placeholder">${initial}</div>`;
      }
    }
  }

  updateBadges() {
    const setBadge = (id, count) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.textContent = String(count);
      el.hidden = !(count > 0);
    };

    setBadge('nav-todos-badge', store.getAll('todos').filter(t => !t.is_completed).length);
    setBadge('nav-trash-badge', store.getAllTrash().length);
    setBadge('nav-notes-badge', store.getQueuedNotes().length);
  }
}

let appStarted = false;
let signingOut = false;

async function handleSignOut() {
  if (signingOut) return;
  signingOut = true;
  try {
    await performCleanSignOut();
  } finally {
    location.reload();
  }
}

async function startApp(session) {
  if (!session?.user?.id) return;
  if (appStarted && store.currentUserId === session.user.id) return;
  appStarted = true;

  hideAuthScreen();
  document.body.classList.remove('is-locked');
  document.body.classList.add('is-loading');
  setSplash(18, { show: true });

  const client = getSupabase();
  // Carica la cache IndexedDB isolata per `user_id` prima dell'avvio della sincronizzazione cloud
  await store.loadForUser(session.user.id);
  const cachedSettings = store.getSettings?.() || {};
  const savedTheme = store.getUserProfile?.()?.extra?.ui_preferences?.theme;
  if (savedTheme) applyTheme(savedTheme);
  setSplash(58, { show: true, appName: cachedSettings.app_name || cachedSettings.business_name || 'Nioflow' });

  await cloud.start(client, session.user.id);
  const syncedTheme = store.getUserProfile?.()?.extra?.ui_preferences?.theme;
  if (syncedTheme) applyTheme(syncedTheme);
  setSplash(92, { show: true, appName: store.getSettings?.()?.app_name || store.getSettings?.()?.business_name || 'Nioflow' });

  document.body.classList.remove('is-loading');

  // Telefono: interfaccia dedicata, caricata a parte (il computer non scarica né il suo codice né i suoi stili)
  if (shouldUseMobileUi()) {
    document.body.classList.add('is-mobile-ui');
    const desktopShell = document.getElementById('app-shell');
    if (desktopShell) {
      desktopShell.hidden = true;
      desktopShell.setAttribute('aria-hidden', 'true');
    }
    const { startMobileApp } = await import('./mobile/mobile-app.js');
    startMobileApp({ session });
    setSplash(100, { show: true });
    setTimeout(() => setSplash(100, { show: false }), 240);
    return;
  }

  buildShell();
  window.appRouter = new Router();
  wireInbox(window.appRouter);
  mountSyncStatus(document.querySelector('.top-actions'));
  setSplash(100, { show: true });
  setTimeout(() => setSplash(100, { show: false }), 240);

  document.getElementById('logout-btn')?.addEventListener('click', () => {
    handleSignOut();
  });
}

function showRecoveryScreen() {
  cloud.stop();
  appStarted = false;
  document.body.classList.remove('is-loading');
  document.body.classList.add('is-locked');
  showAuthScreen({
    initialMode: 'reset_password',
    onSuccess: async (session) => {
      const active = session || (await getSession());
      if (active) await startApp(active);
      else location.reload();
    },
  });
}

async function wireNativeAuthDeepLinks() {
  if (!isNativeApp()) return;
  try {
    const { App } = await import('@capacitor/app');
    App.addListener('appUrlOpen', async ({ url }) => {
      if (!url) return;
      try {
        const res = await handleAuthCallbackUrl(url);
        if (!res.handled) return;
        if (res.isRecovery) {
          showRecoveryScreen();
        } else if (res.session) {
          await startApp(res.session);
        }
      } catch (err) {
        console.warn('Errore callback Auth deep-link:', err?.message || err);
      }
    });
  } catch {
    /* Plugin @capacitor/app non disponibile */
  }
}

async function boot() {
  document.body.classList.add('is-locked');

  // Ascoltatore globale singolo per eventi Auth (PASSWORD_RECOVERY, SIGNED_OUT)
  onAuthChange((event) => {
    if (event === 'PASSWORD_RECOVERY') {
      showRecoveryScreen();
      return;
    }
    if (event === 'SIGNED_OUT' && !signingOut && appStarted) {
      signingOut = true;
      const uid = store.currentUserId || cloud.userId;
      cloud.stop();
      if (uid) localCache.cancelPending(uid);
      store.resetInMemory();
      location.reload();
    }
  });

  await wireNativeAuthDeepLinks();

  // Gestione link di recupero/conferma Web (PKCE `?code=` o hash `#type=recovery`)
  const href = typeof window !== 'undefined' ? window.location.href : '';
  const hasRecoveryHint = /type=recovery/i.test(href);
  if (/[?&]code=/.test(href) || /access_token=/.test(href)) {
    try {
      const res = await handleAuthCallbackUrl(href);
      if (res.handled && window.history?.replaceState) {
        window.history.replaceState({}, document.title, window.location.pathname || '/');
      }
      if (res.isRecovery || hasRecoveryHint) {
        showRecoveryScreen();
        return;
      }
      if (res.session) {
        await startApp(res.session);
        return;
      }
    } catch (err) {
      console.warn('Callback Auth Web non riuscito:', err?.message || err);
    }
  }

  if (hasRecoveryHint) {
    showRecoveryScreen();
    return;
  }

  const session = await getSession();
  if (!session) {
    showAuthScreen({ onSuccess: (s) => startApp(s) });
    return;
  }
  await startApp(session);
}

document.addEventListener('DOMContentLoaded', () => {
  boot();

  if ('serviceWorker' in navigator && (window.location.protocol === 'https:' || window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js').then((reg) => {
        console.log('PWA Service Worker registrato con successo, scope:', reg.scope);
      }).catch((err) => {
        console.warn('Registrazione Service Worker fallita:', err);
      });
    });
  }
});
