// src/services/theme.js
// Sistema 6 temi globali (Auth, Splash, Mobile e Desktop — ogni tab e sottotab):
// - alabaster: Chiaro (default)
// - obsidian: Scuro (dark mode)
// - niolab: Niolab (#800020, #27303F, #18181B, #F7F6F2)
// - nioflow: Nioflow (#0F1115, #0066FF, #00D5FF, #FFFFFF)
// - jade: Jade Horizon (#B7E5BA, #5CA87C, #288760, #1A5140)
// - arctic: Arctic Depths (#0DB8D3, #1B7FDC, #065B98, #193546)

export const THEME_STORAGE_KEY = 'gestionale_theme_v1';

export const APP_THEMES = [
  {
    id: 'alabaster',
    name: 'Chiaro',
    subtitle: 'Minimalista avorio e antracite',
    metaColor: '#F7F6F3',
    swatches: ['#FFFFFF', '#E7E5E4', '#57534E', '#1C1917'],
    isDark: false,
  },
  {
    id: 'obsidian',
    name: 'Scuro',
    subtitle: 'Dark mode ad alto contrasto',
    metaColor: '#0C1014',
    swatches: ['#34D399', '#1E293B', '#151B22', '#0C1014'],
    isDark: true,
  },
  {
    id: 'niolab',
    name: 'Niolab',
    subtitle: 'Borgogna, ardesia e avorio',
    metaColor: '#800020',
    swatches: ['#800020', '#27303F', '#18181B', '#F7F6F2'],
    isDark: false,
  },
  {
    id: 'nioflow',
    name: 'Nioflow',
    subtitle: 'Flow Blue, ciano e nero Niolab',
    metaColor: '#0066FF',
    swatches: ['#0F1115', '#0066FF', '#00D5FF', '#FFFFFF'],
    isDark: false,
  },
  {
    id: 'jade',
    name: 'Jade Horizon',
    subtitle: 'Verde botanico equilibrato',
    metaColor: '#288760',
    swatches: ['#B7E5BA', '#5CA87C', '#288760', '#1A5140'],
    isDark: false,
  },
  {
    id: 'arctic',
    name: 'Arctic Depths',
    subtitle: 'Blu oceanico profondo',
    metaColor: '#065B98',
    swatches: ['#0DB8D3', '#1B7FDC', '#065B98', '#193546'],
    isDark: false,
  },
];

const VALID_IDS = new Set(APP_THEMES.map(t => t.id));

export function getStoredTheme() {
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    if (saved && VALID_IDS.has(saved)) return saved;
  } catch {
    /* ignore storage errors */
  }
  return 'alabaster';
}

export function getThemeMeta(themeId) {
  return APP_THEMES.find(t => t.id === themeId) || APP_THEMES[0];
}

export function applyTheme(themeId, { persist = true } = {}) {
  const id = VALID_IDS.has(themeId) ? themeId : 'alabaster';
  const meta = getThemeMeta(id);
  if (typeof document !== 'undefined') {
    document.documentElement.dataset.theme = id;
    document.documentElement.classList.toggle('is-dark-theme', Boolean(meta.isDark));
    const metaTag = document.querySelector('meta[name="theme-color"]');
    if (metaTag) metaTag.setAttribute('content', meta.metaColor);
  }
  if (persist) {
    try {
      localStorage.setItem(THEME_STORAGE_KEY, id);
    } catch {
      /* ignore */
    }
  }
  return id;
}

export function initTheme() {
  return applyTheme(getStoredTheme(), { persist: false });
}
