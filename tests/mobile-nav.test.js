import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  MAIN_TABS,
  DRAWER_ITEMS,
  QUICK_ADD_CATALOG,
  DEFAULT_HOME_QUICK_ADDS,
  MAX_HOME_QUICK_ADDS,
  getMainTabById,
  isRootTabRoute,
  getMainTabForRoute,
  getSubTabForRoute,
  getAdjacentMainTab,
  resolveHomeQuickAdds,
} from '../src/mobile/nav-config.js';
import { header } from '../src/mobile/ui.js';

describe('Mobile nav-config (4-tab shell + sottomenu + Quick Add)', () => {
  it('definisce esattamente le 4 tab principali con le sotto-tab richieste', () => {
    expect(MAIN_TABS.map(t => t.id)).toEqual(['home', 'work', 'body', 'agenda']);

    expect(getMainTabById('home').subTabs).toEqual([]);
    expect(getMainTabById('work').subTabs.map(s => s.id)).toEqual([
      'projects',
      'clients',
      'quotes',
      'services',
      'finances',
      'trading',
      'subscriptions',
    ]);
    expect(getMainTabById('body').subTabs.map(s => s.id)).toEqual([
      'workout',
      'biometrics',
      'nutrition',
    ]);
    expect(getMainTabById('agenda').subTabs.map(s => s.id)).toEqual([
      'calendar',
      'tasks',
    ]);
  });

  it('risolve correttamente tab principale e sotto-tab per ogni route', () => {
    expect(getMainTabForRoute('home')).toBe('home');
    expect(getMainTabForRoute('projects')).toBe('work');
    expect(getMainTabForRoute('clients')).toBe('work');
    expect(getMainTabForRoute('quotes')).toBe('work');
    expect(getMainTabForRoute('services')).toBe('work');
    expect(getMainTabForRoute('finances')).toBe('work');
    expect(getMainTabForRoute('subscriptions')).toBe('work');
    expect(getMainTabForRoute('body')).toBe('body');
    expect(getMainTabForRoute('calendar')).toBe('agenda');
    expect(getMainTabForRoute('tasks')).toBe('agenda');

    // Le destinazioni del drawer e dei dettagli NON sono tab radice
    expect(isRootTabRoute('trash')).toBe(false);
    expect(isRootTabRoute('profile')).toBe(false);
    expect(isRootTabRoute('notes')).toBe(false);
    expect(isRootTabRoute('collections')).toBe(false);
    expect(isRootTabRoute('client')).toBe(false);
    expect(isRootTabRoute('search')).toBe(false);
    expect(getMainTabForRoute('trash')).toBeNull();

    // Sotto-tab con parametri
    expect(getSubTabForRoute('body', { subTab: 'nutrition' })?.id).toBe('nutrition');
    expect(getSubTabForRoute('body', {})?.id).toBe('workout');
    expect(getSubTabForRoute('finances', { section: 'trading' })?.id).toBe('trading');
    expect(getSubTabForRoute('finances', {})?.id).toBe('finances');
  });

  it('calcola correttamente le tab adiacenti per lo swipe orizzontale', () => {
    expect(getAdjacentMainTab('home', -1)).toBeNull();
    expect(getAdjacentMainTab('home', 1)?.id).toBe('work');
    expect(getAdjacentMainTab('work', 1)?.id).toBe('body');
    expect(getAdjacentMainTab('body', 1)?.id).toBe('agenda');
    expect(getAdjacentMainTab('agenda', 1)).toBeNull();
    expect(getAdjacentMainTab('agenda', -1)?.id).toBe('body');
  });

  it('include Note & Inbox, Raccolte, Cestino e Impostazioni nel Push-over Drawer', () => {
    expect(DRAWER_ITEMS.map(i => i.route)).toEqual(['notes', 'collections', 'trash', 'profile']);
  });

  it('normalizza e limita a 4 le scorciatoie Quick Add di Home', () => {
    const defaults = resolveHomeQuickAdds(undefined);
    expect(defaults.map(x => x.id)).toEqual(DEFAULT_HOME_QUICK_ADDS);
    expect(defaults).toHaveLength(MAX_HOME_QUICK_ADDS);

    // Deduplica, ignora ID sconosciuti e tronca a 4
    const custom = resolveHomeQuickAdds(['note', 'note', 'invalid_id', 'meal', 'event', 'client', 'project']);
    expect(custom.map(x => x.id)).toEqual(['note', 'meal', 'event', 'client']);

    // Lista vuota o solo invalida torna ai default
    expect(resolveHomeQuickAdds([]).map(x => x.id)).toEqual(DEFAULT_HOME_QUICK_ADDS);
    expect(resolveHomeQuickAdds(['nope']).map(x => x.id)).toEqual(DEFAULT_HOME_QUICK_ADDS);
    expect(QUICK_ADD_CATALOG.length).toBeGreaterThanOrEqual(4);
  });

  it('genera header leggero (Search pill + Avatar drawer) sulle tab radice e < Indietro nelle sottoviste', () => {
    const rootHeader = header({ title: 'Buongiorno', subtitle: 'Oggi', initial: 'A' });
    expect(rootHeader).toContain('m-top-search-pill');
    expect(rootHeader).toContain('data-m-drawer');
    expect(rootHeader).toContain('m-header-collapsed-title');
    expect(rootHeader).not.toContain('data-m-back');

    const detailHeader = header({ title: 'Cestino', back: true, profile: false });
    expect(detailHeader).toContain('data-m-back');
    expect(detailHeader).toContain('Indietro');
    expect(detailHeader).not.toContain('m-top-search-pill');
  });

  it('rispetta i vincoli architetturali P2A (zero m-return-home-bar, zero m-ai importato, fix tastiera senza --ios-kb-h)', () => {
    const mobileAppSrc = readFileSync(resolve('src/mobile/mobile-app.js'), 'utf8');
    const mobileCssSrc = readFileSync(resolve('src/mobile/mobile.css'), 'utf8');
    const nativeIosSrc = readFileSync(resolve('src/mobile/native-ios.js'), 'utf8');
    const formsSrc = readFileSync(resolve('src/mobile/forms.js'), 'utf8');

    expect(mobileAppSrc).not.toMatch(/from\s+['"]\.\/views\/m-ai\.js['"]/);
    expect(mobileAppSrc).not.toMatch(/class="[^"]*m-return-home-bar/);
    expect(mobileCssSrc).not.toMatch(/\.m-return-home-bar\b/);

    // Fix tastiera iOS: usa --m-vv-h e mai --ios-kb-h sottratto a 100dvh
    expect(nativeIosSrc).toContain('--m-vv-h');
    expect(nativeIosSrc).toContain('setAccessoryBarVisible');
    expect(mobileCssSrc).toContain('var(--m-vv-h, 100dvh)');
    expect(mobileCssSrc).not.toMatch(/var\(--ios-kb-h/);

    // openTransactionSheet usa setFieldOptions invece di innerHTML su <select>
    expect(formsSrc).toContain("setFieldOptions('category'");
    expect(formsSrc).toContain('export async function openMobileMealSheet');
  });
});
