// src/mobile/nav-config.js
// Registro centrale della navigazione mobile a 4 tab principali, sottomenu a scomparsa,
// Push-over Drawer "Account & Archivi" e catalogo Quick Add personalizzabili per Home.
// Struttura dati dichiarativa predisposta per la personalizzazione gerarchica di P5.

export const DEFAULT_HOME_QUICK_ADDS = ['meal', 'todo', 'expense', 'workout'];
export const MAX_HOME_QUICK_ADDS = 4;

export const MAIN_TABS = [
  {
    id: 'home',
    label: 'Home',
    icon: 'home',
    defaultRoute: 'home',
    defaultParams: {},
    subTabs: [],
  },
  {
    id: 'work',
    label: 'Lavoro',
    icon: 'briefcase',
    defaultRoute: 'projects',
    defaultParams: {},
    subTabs: [
      { id: 'projects', label: 'Progetti', route: 'projects', params: {}, icon: 'folder' },
      { id: 'clients', label: 'Clienti', route: 'clients', params: {}, icon: 'user' },
      { id: 'quotes', label: 'Preventivi', route: 'quotes', params: {}, icon: 'doc' },
      { id: 'services', label: 'Servizi', route: 'services', params: {}, icon: 'package' },
      { id: 'finances', label: 'Soldi', route: 'finances', params: { section: 'finances' }, icon: 'wallet' },
      { id: 'trading', label: 'Compravendita', route: 'finances', params: { section: 'trading' }, icon: 'arrowUpRight' },
      { id: 'subscriptions', label: 'Abbonamenti', route: 'subscriptions', params: {}, icon: 'refresh' },
    ],
  },
  {
    id: 'body',
    label: 'Corpo',
    icon: 'body',
    defaultRoute: 'body',
    defaultParams: { subTab: 'workout' },
    subTabs: [
      { id: 'workout', label: 'Allenamento', route: 'body', params: { subTab: 'workout' }, icon: 'flame' },
      { id: 'biometrics', label: 'Biometrie', route: 'body', params: { subTab: 'biometrics' }, icon: 'scale' },
      { id: 'nutrition', label: 'Nutrizione', route: 'body', params: { subTab: 'nutrition' }, icon: 'bolt' },
    ],
  },
  {
    id: 'agenda',
    label: 'Agenda',
    icon: 'calendar',
    defaultRoute: 'calendar',
    defaultParams: {},
    subTabs: [
      { id: 'calendar', label: 'Calendario', route: 'calendar', params: {}, icon: 'calendar' },
      { id: 'tasks', label: 'To-do', route: 'tasks', params: {}, icon: 'tasks' },
    ],
  },
];

export const PROFILE_FAN_ITEMS = [
  { id: 'search', label: 'Cerca', route: 'search', params: {}, icon: 'search' },
  { id: 'settings', label: 'Impostazioni', route: 'profile', params: { section: 'menu' }, icon: 'settings' },
  { id: 'collections', label: 'Raccolte', route: 'collections', params: {}, icon: 'folder' },
  { id: 'notes', label: 'Note', route: 'notes', params: { tab: 'notes' }, icon: 'note' },
  { id: 'trash', label: 'Cestino', route: 'trash', params: {}, icon: 'trash' },
  { id: 'account', label: 'Account', route: 'profile', params: { section: 'account' }, icon: 'user' },
];

export const DRAWER_ITEMS = [
  { id: 'notes', label: 'Note & Inbox', subtitle: 'Appunti rapidi, coda e archivio Brain', route: 'notes', icon: 'note', tone: 'purple' },
  { id: 'collections', label: 'Raccolte', subtitle: 'Alimenti, librerie e lookup 1-tap', route: 'collections', icon: 'folder', tone: '' },
  { id: 'trash', label: 'Cestino', subtitle: 'Elementi eliminati e ripristino', route: 'trash', icon: 'trash', tone: 'amber' },
  { id: 'profile', label: 'Impostazioni', subtitle: 'Sync cloud, scorciatoie Home e profilo', route: 'profile', icon: 'settings', tone: 'dark' },
];

export const QUICK_ADD_CATALOG = [
  { id: 'meal', label: 'Pasto', icon: 'flame', tone: 'green', description: 'Registra alimento o kcal/macro' },
  { id: 'todo', label: 'To-do', icon: 'tasks', tone: '', description: 'Aggiungi attività o scadenza' },
  { id: 'expense', label: 'Spesa', icon: 'wallet', tone: 'red', description: 'Registra uscita veloce' },
  { id: 'workout', label: 'Allenamento', icon: 'body', tone: 'amber', description: 'Serie, carico o biometria' },
  { id: 'income', label: 'Entrata', icon: 'wallet', tone: 'green', description: 'Registra un incasso' },
  { id: 'event', label: 'Evento', icon: 'calendar', tone: '', description: 'Nuovo appuntamento in agenda' },
  { id: 'note', label: 'Nota', icon: 'note', tone: 'purple', description: 'Appunto veloce nel Brain' },
  { id: 'client', label: 'Cliente', icon: 'userPlus', tone: 'amber', description: 'Nuova scheda cliente' },
  { id: 'project', label: 'Progetto', icon: 'folder', tone: '', description: 'Avvia un nuovo progetto' },
];

const QUICK_ADD_MAP = new Map(QUICK_ADD_CATALOG.map(item => [item.id, item]));
const MAIN_TAB_MAP = new Map(MAIN_TABS.map(tab => [tab.id, tab]));

const ROOT_ROUTE_TO_TAB = new Map();
for (const tab of MAIN_TABS) {
  ROOT_ROUTE_TO_TAB.set(tab.defaultRoute, tab.id);
  for (const sub of tab.subTabs) {
    ROOT_ROUTE_TO_TAB.set(sub.route, tab.id);
  }
}

export function getMainTabById(tabId) {
  return MAIN_TAB_MAP.get(tabId) || null;
}

export function isRootTabRoute(route) {
  return ROOT_ROUTE_TO_TAB.has(route);
}

export function getMainTabForRoute(route) {
  return ROOT_ROUTE_TO_TAB.get(route) || null;
}

export function getSubTabForRoute(route, params = {}) {
  const tabId = getMainTabForRoute(route);
  const tab = tabId ? MAIN_TAB_MAP.get(tabId) : null;
  if (!tab || !tab.subTabs.length) return null;

  if (route === 'body') {
    const wanted = params?.subTab || 'workout';
    return tab.subTabs.find(s => s.params?.subTab === wanted) || tab.subTabs[0];
  }
  if (route === 'finances') {
    const wanted = params?.section === 'trading' ? 'trading' : 'finances';
    return tab.subTabs.find(s => s.id === wanted) || tab.subTabs.find(s => s.route === 'finances') || null;
  }
  return tab.subTabs.find(s => s.route === route) || null;
}

export function getAdjacentMainTab(currentTabId, direction) {
  const idx = MAIN_TABS.findIndex(t => t.id === currentTabId);
  if (idx < 0) return null;
  const nextIdx = idx + (direction >= 0 ? 1 : -1);
  if (nextIdx < 0 || nextIdx >= MAIN_TABS.length) return null;
  return MAIN_TABS[nextIdx];
}

export function resolveHomeQuickAdds(ids) {
  const raw = Array.isArray(ids) ? ids : DEFAULT_HOME_QUICK_ADDS;
  const unique = [];
  for (const id of raw) {
    const key = String(id || '').trim();
    if (!QUICK_ADD_MAP.has(key) || unique.includes(key)) continue;
    unique.push(key);
    if (unique.length >= MAX_HOME_QUICK_ADDS) break;
  }
  const finalIds = unique.length ? unique : DEFAULT_HOME_QUICK_ADDS;
  return finalIds.map(id => QUICK_ADD_MAP.get(id)).filter(Boolean);
}
