// src/mobile/views/m-profile.js
// Impostazioni & Profilo Mobile: stato Cloud Sync live, profilo & target nutrizionali,
// configuratore Scorciatoie Quick Add Home (user_profiles.extra.ui_preferences.homeQuickAdds),
// switch Vista Desktop, Logout pulito ed Eliminazione Account.

import { store } from '../../services/store.js';
import { cloud } from '../../services/cloud.js';
import { deleteAccount, performCleanSignOut } from '../../services/auth.js';
import { setUiMode, getUiMode } from '../../utils/device.js';
import { showToast } from '../../utils/toast.js';
import { hapticLight, hapticSuccess, hapticWarning } from '../haptics.js';
import { QUICK_ADD_CATALOG, MAX_HOME_QUICK_ADDS, resolveHomeQuickAdds } from '../nav-config.js';
import { APP_THEMES, applyTheme, getStoredTheme } from '../../services/theme.js';
import { header, mi, esc, confirmSheet, openSheet } from '../ui.js';

const PROFILE_MENU_ITEMS = [
  { id: 'theme', label: 'Tema & Palette', icon: 'sliders' },
  { id: 'nutrition', label: 'Obiettivi Nutrizionali', icon: 'flame' },
  { id: 'identity', label: 'Identità & Grafica', icon: 'edit' },
  { id: 'fiscal', label: 'Dati Fiscali Emittente', icon: 'doc' },
  { id: 'economic', label: 'Parametri Economici & Fiscali', icon: 'wallet' },
  { id: 'ops', label: 'Operativi & Integrazioni', icon: 'settings' },
  { id: 'sync', label: 'Cloud Sync', icon: 'refresh' },
  { id: 'account', label: 'Account & Sicurezza', icon: 'user' },
];

let activeProfileTab = 'menu';
let lastRouteSection = null;

const STATE_TEXT = {
  idle: { text: 'Sincronizzato con il cloud', tone: 'green' },
  syncing: { text: 'Sincronizzazione in corso…', tone: 'amber' },
  offline: { text: 'Offline: invio automatico appena torna la rete', tone: '' },
  error: { text: 'Errore di sincronizzazione', tone: 'red' },
  stopped: { text: 'Cloud non collegato', tone: '' },
};

function syncCard() {
  const s = cloud.getStatus();
  const st = STATE_TEXT[s.state] || STATE_TEXT.stopped;
  const when = s.lastSyncAt
    ? new Date(s.lastSyncAt).toLocaleString('it-IT', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' })
    : null;

  return `
    <div class="m-row">
      <span class="m-dot ${st.tone}" aria-hidden="true"></span>
      <span class="m-row-main">
        <span class="m-row-title">${esc(st.text)}</span>
        <span class="m-row-sub">${esc([
          when ? `Ultimo invio ${when}` : '',
          s.pending ? `${s.pending} modifiche in coda` : '',
          s.failedRows ? `${s.failedRows} righe rifiutate` : '',
        ].filter(Boolean).join(' · ') || 'Dati allineati tra i tuoi dispositivi.')}</span>
        ${s.lastError && s.state === 'error' ? `<span class="m-row-sub m-late">${esc(s.lastError)}</span>` : ''}
      </span>
      <button type="button" class="m-icon-btn" id="pf-retry" aria-label="Sincronizza adesso">${mi('refresh', 18)}</button>
    </div>`;
}

/** Configuratore fino a 4 scorciatoie Quick Add per la Home (salvato in user_profiles.extra.ui_preferences). */
export function openQuickAddsConfigSheet(onSaved = null) {
  const current = resolveHomeQuickAdds(store.getUserProfile().extra?.ui_preferences?.homeQuickAdds).map(x => x.id);
  const selected = [...current];

  return openSheet({
    title: 'Scorciatoie Home',
    body: `
      <p class="m-muted m-mb-3">Scegli fino a <strong>${MAX_HOME_QUICK_ADDS} azioni rapide</strong> da mostrare nella barra Quick Add della Home (sincronizzate nel tuo profilo cloud).</p>
      <div class="m-small m-mb-2" id="qa-cfg-count"></div>
      <div class="m-list" id="qa-cfg-list"></div>`,
    footer: `
      <button type="button" class="m-btn m-btn-auto" data-sheet-close>Annulla</button>
      <button type="button" class="m-btn m-btn-primary" id="qa-cfg-save">Salva scorciatoie</button>`,
    onMount(el, close) {
      const listEl = el.querySelector('#qa-cfg-list');
      const countEl = el.querySelector('#qa-cfg-count');
      const saveBtn = el.querySelector('#qa-cfg-save');

      const paint = () => {
        countEl.textContent = `${selected.length} di ${MAX_HOME_QUICK_ADDS} selezionate`;
        saveBtn.disabled = selected.length === 0;
        listEl.innerHTML = QUICK_ADD_CATALOG.map(item => {
          const idx = selected.indexOf(item.id);
          const on = idx >= 0;
          const maxed = !on && selected.length >= MAX_HOME_QUICK_ADDS;
          return `
            <button type="button" class="m-row" data-qa-pick="${esc(item.id)}" aria-pressed="${on ? 'true' : 'false'}" ${maxed ? 'aria-disabled="true"' : ''}>
              <span class="m-icon-badge ${item.tone}">${mi(item.icon, 18)}</span>
              <span class="m-row-main">
                <span class="m-row-title">${esc(item.label)}</span>
                <span class="m-row-sub">${esc(item.description)}</span>
              </span>
              <span class="m-row-end">
                ${on ? `<span class="m-tag blue">#${idx + 1}</span>` : '<span class="m-small">Aggiungi</span>'}
              </span>
            </button>`;
        }).join('');
      };

      paint();

      listEl.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-qa-pick]');
        if (!btn) return;
        const id = btn.dataset.qaPick;
        const idx = selected.indexOf(id);
        if (idx >= 0) {
          selected.splice(idx, 1);
          hapticLight();
          paint();
        } else if (selected.length < MAX_HOME_QUICK_ADDS) {
          selected.push(id);
          hapticLight();
          paint();
        } else {
          hapticWarning();
          showToast(`Puoi scegliere al massimo ${MAX_HOME_QUICK_ADDS} scorciatoie. Rimuovine una prima.`, 'info', 2600);
        }
      });

      saveBtn.addEventListener('click', () => {
        if (!selected.length) return;
        store.updateUserProfile({
          extra: {
            ui_preferences: {
              homeQuickAdds: [...selected],
            },
          },
        });
        hapticSuccess();
        close();
        showToast('Scorciatoie Home salvate.', 'success', 2400);
        onSaved?.();
      });
    },
  });
}

function parseIntMetric(raw, fallback) {
  const n = Math.round(Number(String(raw ?? '').trim().replace(',', '.')));
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function openProfileEditSheet(onSaved) {
  const profile = store.getUserProfile();
  const t = profile.nutrition_targets;
  openSheet({
    title: 'Profilo & Obiettivi Nutrizionali',
    body: `
      <form id="pf-edit-form">
        <div class="m-field">
          <label for="pf-name">Nome visualizzato</label>
          <input id="pf-name" class="m-input" type="text" value="${esc(profile.display_name || '')}" placeholder="es. Mario" autocomplete="off" />
        </div>

        <div class="m-field">
          <label for="pf-kcal">Target Calorie (kcal)</label>
          <input id="pf-kcal" class="m-input" type="text" inputmode="decimal" pattern="[0-9]*[.,]?[0-9]*" value="${esc(String(t.calories))}" autocomplete="off" />
        </div>

        <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;">
          <div class="m-field">
            <label for="pf-pro">Proteine (g)</label>
            <input id="pf-pro" class="m-input" type="text" inputmode="decimal" pattern="[0-9]*[.,]?[0-9]*" value="${esc(String(t.protein))}" autocomplete="off" />
          </div>
          <div class="m-field">
            <label for="pf-carb">Carbo (g)</label>
            <input id="pf-carb" class="m-input" type="text" inputmode="decimal" pattern="[0-9]*[.,]?[0-9]*" value="${esc(String(t.carbs))}" autocomplete="off" />
          </div>
          <div class="m-field">
            <label for="pf-fat">Grassi (g)</label>
            <input id="pf-fat" class="m-input" type="text" inputmode="decimal" pattern="[0-9]*[.,]?[0-9]*" value="${esc(String(t.fat))}" autocomplete="off" />
          </div>
        </div>
      </form>`,
    footer: `
      <button type="button" class="m-btn m-btn-auto" data-sheet-close>Annulla</button>
      <button type="button" class="m-btn m-btn-primary" id="pf-edit-save">Salva</button>`,
    onMount(el, close) {
      el.querySelector('#pf-edit-save').addEventListener('click', () => {
        store.updateUserProfile({
          display_name: el.querySelector('#pf-name').value.trim(),
          nutrition_targets: {
            calories: parseIntMetric(el.querySelector('#pf-kcal').value, 2200),
            protein: parseIntMetric(el.querySelector('#pf-pro').value, 150),
            carbs: parseIntMetric(el.querySelector('#pf-carb').value, 220),
            fat: parseIntMetric(el.querySelector('#pf-fat').value, 70),
          },
        });
        hapticSuccess();
        close();
        showToast('Profilo e obiettivi aggiornati.', 'success');
        onSaved?.();
      });
    },
  });
}

function openDeleteAccountFinalSheet() {
  openSheet({
    title: 'Conferma finale eliminazione',
    body: `
      <p class="m-small m-mb-2">
        Questa azione è <strong>irreversibile</strong>: il tuo account, tutti i dati cloud, la cache locale e gli allegati verranno eliminati per sempre.
      </p>
      <div class="m-field">
        <label for="pf-del-confirm">Scrivi <strong>ELIMINA</strong> per confermare</label>
        <input id="pf-del-confirm" class="m-input" type="text" autocomplete="off" autocapitalize="characters" placeholder="ELIMINA" />
      </div>
      <p id="pf-del-err" class="m-small m-tone-red" hidden></p>`,
    footer: `
      <button type="button" class="m-btn m-btn-auto" data-sheet-close>Annulla</button>
      <button type="button" class="m-btn m-btn-danger" id="pf-del-exec" disabled>Elimina per sempre</button>`,
    onMount(el, close) {
      const input = el.querySelector('#pf-del-confirm');
      const execBtn = el.querySelector('#pf-del-exec');
      const errEl = el.querySelector('#pf-del-err');
      input.addEventListener('input', () => {
        execBtn.disabled = input.value.trim().toUpperCase() !== 'ELIMINA';
      });
      execBtn.addEventListener('click', async () => {
        if (input.value.trim().toUpperCase() !== 'ELIMINA') return;
        execBtn.disabled = true;
        execBtn.textContent = 'Eliminazione…';
        errEl.hidden = true;
        try {
          hapticWarning();
          await deleteAccount();
          await performCleanSignOut({ clearUserCache: true });
          close();
          location.reload();
        } catch (err) {
          execBtn.disabled = false;
          execBtn.textContent = 'Elimina per sempre';
          errEl.textContent = err?.message || 'Impossibile eliminare l\'account.';
          errEl.hidden = false;
        }
      });
    },
  });
}

/** Flusso completo a doppia conferma per l'eliminazione account (usato da Impostazioni e Push-over Drawer). */
export function openDeleteAccountFlow() {
  confirmSheet({
    title: 'Elimina account',
    message: 'Stai per eliminare definitivamente il tuo account e tutti i dati associati. Vuoi continuare alla conferma finale?',
    confirmLabel: 'Continua',
    danger: true,
    onConfirm: () => openDeleteAccountFinalSheet(),
  });
}

function renderThemeSelector(currentTheme) {
  return `
    <div class="m-theme-grid">
      ${APP_THEMES.map(th => `
        <button type="button" class="m-theme-card ${currentTheme === th.id ? 'is-active' : ''}" data-pick-theme="${esc(th.id)}" aria-pressed="${currentTheme === th.id ? 'true' : 'false'}">
          <div class="m-theme-swatches" aria-hidden="true">
            ${th.swatches.map(c => `<span style="background:${c}"></span>`).join('')}
          </div>
          <span class="m-theme-name">${esc(th.name)}</span>
          <span class="m-theme-sub">${esc(th.subtitle)}</span>
        </button>`).join('')}
    </div>`;
}

export function render(container, ctx) {
  const email = ctx.session?.user?.email || '';
  const settings = store.getSettings();
  const profile = store.getUserProfile();
  const t = profile.nutrition_targets || {};
  const quickAdds = resolveHomeQuickAdds(profile.extra?.ui_preferences?.homeQuickAdds);
  const mode = getUiMode();
  const currentTheme = profile.extra?.ui_preferences?.theme || getStoredTheme();
  const displayName = profile.display_name || settings.owner_name || settings.business_name || 'Profilo';
  const initial = String(displayName || email || 'N').trim().charAt(0).toUpperCase() || 'N';

  // Sincronizza con il parametro di ingresso solo quando cambia esplicitamente
  const incomingSection = ctx.params?.section || null;
  if (incomingSection && incomingSection !== lastRouteSection) {
    lastRouteSection = incomingSection;
    if (incomingSection === 'account') activeProfileTab = 'account';
    else activeProfileTab = 'menu';
  }

  // Vista principale: Profilo & Lista Impostazioni (design pulito con card utente + righe minimali)
  if (activeProfileTab === 'menu') {
    container.innerHTML = `
      ${header({
        title: 'Profilo',
        subtitle: '',
        back: false,
        profile: false,
      })}
      <div class="m-page m-profile-menu-page">
        <div class="m-profile-hero-card">
          <div class="m-profile-hero-avatar" aria-hidden="true">${esc(initial)}</div>
          <div class="m-profile-hero-info">
            <div class="m-profile-hero-name">${esc(displayName)}</div>
            <div class="m-profile-hero-email">${esc(email || 'Account attivo')}</div>
          </div>
        </div>

        <nav class="m-settings-menu" aria-label="Menu impostazioni">
          ${PROFILE_MENU_ITEMS.map(item => `
            <button type="button" class="m-settings-menu-row" data-pf-open="${esc(item.id)}">
              <span class="m-settings-menu-icon" aria-hidden="true">${mi(item.icon, 20, 1.75)}</span>
              <span class="m-settings-menu-label">${esc(item.label)}</span>
              <span class="m-settings-menu-arrow" aria-hidden="true">→</span>
            </button>`).join('')}
        </nav>
      </div>`;

    container.querySelectorAll('[data-pf-open]').forEach(btn => {
      btn.addEventListener('click', () => {
        activeProfileTab = btn.dataset.pfOpen;
        hapticLight();
        ctx.refresh();
      });
    });
    return;
  }

  const currentItem = PROFILE_MENU_ITEMS.find(x => x.id === activeProfileTab);
  const subTitle = currentItem?.label || 'Impostazioni';
  let bodyHtml = '';

  if (activeProfileTab === 'theme') {
    bodyHtml = `
      <section class="m-section">
        ${renderThemeSelector(currentTheme)}
      </section>`;
  } else if (activeProfileTab === 'nutrition') {
    bodyHtml = `
      <form class="m-section" id="pf-form-nutrition">
        <div class="m-card m-card-pad">
          <div class="m-field">
            <label for="pn-kcal">Calorie giornaliere (kcal)</label>
            <input id="pn-kcal" class="m-input" type="number" inputmode="numeric" value="${esc(t.calories ?? 2200)}" />
          </div>
          <div class="m-grid-3">
            <div class="m-field">
              <label for="pn-p">Proteine (g)</label>
              <input id="pn-p" class="m-input" type="number" inputmode="numeric" value="${esc(t.protein ?? 150)}" />
            </div>
            <div class="m-field">
              <label for="pn-c">Carbo (g)</label>
              <input id="pn-c" class="m-input" type="number" inputmode="numeric" value="${esc(t.carbs ?? 240)}" />
            </div>
            <div class="m-field">
              <label for="pn-f">Grassi (g)</label>
              <input id="pn-f" class="m-input" type="number" inputmode="numeric" value="${esc(t.fat ?? 70)}" />
            </div>
          </div>
          <button type="submit" class="m-btn m-btn-primary m-btn-block m-mt-2">Salva obiettivi</button>
        </div>
      </form>`;
  } else if (activeProfileTab === 'identity') {
    bodyHtml = `
      <form class="m-section" id="pf-form-identity">
        <div class="m-card m-card-pad">
          <div class="m-field">
            <label for="pi-app">Nome applicazione</label>
            <input id="pi-app" class="m-input" type="text" value="${esc(settings.app_name || 'Nioflow')}" placeholder="Nioflow" />
          </div>
          <div class="m-field">
            <label for="pi-brand">Nome attività / Brand</label>
            <input id="pi-brand" class="m-input" type="text" value="${esc(settings.business_name || '')}" placeholder="Es. Niolab" />
          </div>
          <div class="m-field">
            <label for="pi-owner">Nome titolare</label>
            <input id="pi-owner" class="m-input" type="text" value="${esc(profile.display_name || settings.owner_name || '')}" placeholder="Il tuo nome" />
          </div>
          <div class="m-field">
            <label for="pi-logo">URL Logo (opzionale)</label>
            <input id="pi-logo" class="m-input" type="url" value="${esc(settings.logo_url || '')}" placeholder="https://…" />
          </div>
          <button type="submit" class="m-btn m-btn-primary m-btn-block m-mt-2">Salva identità</button>
        </div>
      </form>

      <section class="m-section">
        <div class="m-list">
          <button type="button" class="m-row" id="pf-quick-adds">
            <span class="m-icon-badge">${mi('sliders', 19)}</span>
            <span class="m-row-main">
              <span class="m-row-title">Azioni rapide Home</span>
              <span class="m-row-sub">${esc(quickAdds.map(x => x.label).join(' · '))}</span>
            </span>
            <span class="m-row-end">${mi('chevron', 18)}</span>
          </button>
        </div>
      </section>`;
  } else if (activeProfileTab === 'fiscal') {
    bodyHtml = `
      <form class="m-section" id="pf-form-fiscal">
        <div class="m-card m-card-pad">
          <div class="m-field">
            <label for="pf-bname">Ragione sociale / Intestazione</label>
            <input id="pf-bname" class="m-input" type="text" value="${esc(settings.business_name || '')}" />
          </div>
          <div class="m-grid-2">
            <div class="m-field">
              <label for="pf-vat">Partita IVA</label>
              <input id="pf-vat" class="m-input" type="text" value="${esc(settings.vat_number || '')}" />
            </div>
            <div class="m-field">
              <label for="pf-cf">Codice Fiscale</label>
              <input id="pf-cf" class="m-input" type="text" value="${esc(settings.fiscal_code || '')}" />
            </div>
          </div>
          <div class="m-field">
            <label for="pf-addr">Indirizzo</label>
            <input id="pf-addr" class="m-input" type="text" value="${esc(settings.address || '')}" />
          </div>
          <div class="m-grid-2">
            <div class="m-field">
              <label for="pf-cap">CAP</label>
              <input id="pf-cap" class="m-input" type="text" value="${esc(settings.postal_code || '')}" />
            </div>
            <div class="m-field">
              <label for="pf-city">Città</label>
              <input id="pf-city" class="m-input" type="text" value="${esc(settings.city || '')}" />
            </div>
          </div>
          <div class="m-grid-2">
            <div class="m-field">
              <label for="pf-email">Email emittente</label>
              <input id="pf-email" class="m-input" type="email" value="${esc(settings.email || '')}" />
            </div>
            <div class="m-field">
              <label for="pf-phone">Telefono</label>
              <input id="pf-phone" class="m-input" type="tel" value="${esc(settings.phone || '')}" />
            </div>
          </div>
          <div class="m-grid-2">
            <div class="m-field">
              <label for="pf-pec">PEC</label>
              <input id="pf-pec" class="m-input" type="email" value="${esc(settings.pec || '')}" />
            </div>
            <div class="m-field">
              <label for="pf-sdi">Codice SDI</label>
              <input id="pf-sdi" class="m-input" type="text" value="${esc(settings.sdi_code || '')}" />
            </div>
          </div>
          <button type="submit" class="m-btn m-btn-primary m-btn-block m-mt-2">Salva dati fiscali</button>
        </div>
      </form>`;
  } else if (activeProfileTab === 'economic') {
    bodyHtml = `
      <form class="m-section" id="pf-form-economic">
        <div class="m-card m-card-pad">
          <div class="m-grid-2">
            <div class="m-field">
              <label for="pe-curr">Valuta</label>
              <input id="pe-curr" class="m-input" type="text" value="${esc(settings.currency || 'EUR')}" />
            </div>
            <div class="m-field">
              <label for="pe-rate">Tariffa oraria (€)</label>
              <input id="pe-rate" class="m-input" type="number" step="0.5" value="${esc(settings.dev_hourly_rate ?? 50)}" />
            </div>
          </div>
          <label class="m-switch-row m-field" for="pe-vat-on">
            <span class="m-switch-title">Applica IVA predefinita</span>
            <input id="pe-vat-on" type="checkbox" class="m-ios-switch" ${settings.vat_enabled ? 'checked' : ''} />
          </label>
          <div class="m-field">
            <label for="pe-vat-pct">Aliquota IVA (%)</label>
            <input id="pe-vat-pct" class="m-input" type="number" step="0.5" value="${esc(settings.vat_percent ?? 22)}" />
          </div>
          <label class="m-switch-row m-field" for="pe-levy-on">
            <span class="m-switch-title">Contributo / Cassa previdenziale</span>
            <input id="pe-levy-on" type="checkbox" class="m-ios-switch" ${settings.fiscal_levy_enabled ? 'checked' : ''} />
          </label>
          <div class="m-grid-2">
            <div class="m-field">
              <label for="pe-levy-name">Nome contributo</label>
              <input id="pe-levy-name" class="m-input" type="text" value="${esc(settings.fiscal_levy_name || 'Rivalsa INPS')}" />
            </div>
            <div class="m-field">
              <label for="pe-levy-pct">Aliquota (%)</label>
              <input id="pe-levy-pct" class="m-input" type="number" step="0.5" value="${esc(settings.fiscal_levy_percent ?? 4)}" />
            </div>
          </div>
          <div class="m-field">
            <label for="pe-val-days">Validità preventivi (giorni)</label>
            <input id="pe-val-days" class="m-input" type="number" value="${esc(settings.quote_default_validity_days ?? 30)}" />
          </div>
          <div class="m-field">
            <label for="pe-cond">Condizioni predefinite preventivi</label>
            <textarea id="pe-cond" class="m-textarea" rows="3">${esc(settings.quote_default_conditions || '')}</textarea>
          </div>
          <button type="submit" class="m-btn m-btn-primary m-btn-block m-mt-2">Salva parametri economici</button>
        </div>
      </form>`;
  } else if (activeProfileTab === 'ops') {
    bodyHtml = `
      <form class="m-section" id="pf-form-ops">
        <div class="m-card m-card-pad">
          <div class="m-field">
            <label for="po-tz">Fuso orario</label>
            <input id="po-tz" class="m-input" type="text" value="${esc(settings.timezone || 'Europe/Rome')}" />
          </div>
          <div class="m-field">
            <label for="po-tg-token">Telegram Bot Token</label>
            <input id="po-tg-token" class="m-input" type="password" value="${esc(settings.telegram_bot_token || '')}" placeholder="Opzionale" />
          </div>
          <div class="m-field">
            <label for="po-tg-uid">Telegram User ID autorizzato</label>
            <input id="po-tg-uid" class="m-input" type="text" value="${esc(settings.telegram_allowed_user_id || '')}" placeholder="Opzionale" />
          </div>
          <div class="m-field">
            <label for="po-gh">GitHub Token</label>
            <input id="po-gh" class="m-input" type="password" value="${esc(settings.github_token || '')}" placeholder="Opzionale" />
          </div>
          <button type="submit" class="m-btn m-btn-primary m-btn-block m-mt-2">Salva integrazioni</button>
        </div>
      </form>

      <section class="m-section">
        <div class="m-list">
          <button type="button" class="m-row" id="pf-desktop">
            <span class="m-icon-badge dark">${mi('monitor', 20)}</span>
            <span class="m-row-main">
              <span class="m-row-title">Passa a Vista Desktop</span>
              <span class="m-row-sub">Editor PDF, report e importazioni</span>
            </span>
            <span class="m-row-end">${mi('chevron', 18)}</span>
          </button>
          ${mode !== 'auto' ? `
            <button type="button" class="m-row" id="pf-auto">
              <span class="m-icon-badge subtle">${mi('refresh', 19)}</span>
              <span class="m-row-main">
                <span class="m-row-title">Modalità schermo automatica</span>
              </span>
            </button>` : ''}
        </div>
      </section>`;
  } else if (activeProfileTab === 'sync') {
    bodyHtml = `
      <section class="m-section">
        <div class="m-list" id="pf-sync">${syncCard()}</div>
      </section>`;
  } else {
    // activeProfileTab === 'account'
    bodyHtml = `
      <section class="m-section">
        <div class="m-list">
          <button type="button" class="m-row" id="pf-logout">
            <span class="m-icon-badge red">${mi('logout', 20)}</span>
            <span class="m-row-main">
              <span class="m-row-title m-tone-red">Esci dall'account</span>
            </span>
          </button>
          <button type="button" class="m-row" id="pf-delete-account">
            <span class="m-icon-badge red">${mi('trash', 20)}</span>
            <span class="m-row-main">
              <span class="m-row-title m-tone-red">Elimina account</span>
              <span class="m-row-sub">Rimuove profilo, dati cloud e allegati</span>
            </span>
          </button>
        </div>
      </section>`;
  }

  container.innerHTML = `
    <header class="m-header m-header-sub m-header-centered" data-m-header>
      <div class="m-header-sub-top">
        <button type="button" class="m-back-pill" id="pf-back-menu" aria-label="Torna a Profilo">
          ${mi('back', 20, 2.2)}
          <span>Profilo</span>
        </button>
        <div class="m-header-actions"></div>
      </div>
      <div class="m-header-title-wrap">
        <div class="m-header-title-row">
          <h1>${esc(subTitle)}</h1>
        </div>
      </div>
    </header>
    <div class="m-page">
      ${bodyHtml}
    </div>`;

  container.querySelector('#pf-back-menu')?.addEventListener('click', () => {
    activeProfileTab = 'menu';
    hapticLight();
    ctx.refresh();
  });

  // Selettore 4 temi (live + persistito su cloud)
  container.querySelectorAll('[data-pick-theme]').forEach(btn => {
    btn.addEventListener('click', () => {
      const nextTheme = btn.dataset.pickTheme;
      applyTheme(nextTheme);
      store.updateUserProfile({
        extra: {
          ui_preferences: {
            ...(store.getUserProfile()?.extra?.ui_preferences || {}),
            theme: nextTheme,
          },
        },
      });
      hapticSuccess();
      ctx.refresh();
    });
  });

  // Form Obiettivi Nutrizionali
  container.querySelector('#pf-form-nutrition')?.addEventListener('submit', (e) => {
    e.preventDefault();
    store.updateUserProfile({
      nutrition_targets: {
        calories: Math.max(800, parseInt(container.querySelector('#pn-kcal').value, 10) || 2200),
        protein: Math.max(0, parseInt(container.querySelector('#pn-p').value, 10) || 150),
        carbs: Math.max(0, parseInt(container.querySelector('#pn-c').value, 10) || 240),
        fat: Math.max(0, parseInt(container.querySelector('#pn-f').value, 10) || 70),
      },
    });
    hapticSuccess();
    showToast('Obiettivi nutrizionali salvati.', 'success', 2200);
  });

  // Form Identità & Personalizzazione Grafica
  container.querySelector('#pf-form-identity')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const owner = container.querySelector('#pi-owner').value.trim();
    store.updateSettings({
      app_name: container.querySelector('#pi-app').value.trim() || 'Gestionale',
      business_name: container.querySelector('#pi-brand').value.trim(),
      owner_name: owner,
      logo_url: container.querySelector('#pi-logo').value.trim(),
    });
    if (owner) store.updateUserProfile({ display_name: owner });
    hapticSuccess();
    showToast('Identità salvata.', 'success', 2200);
  });

  // Form Dati Fiscali Emittente
  container.querySelector('#pf-form-fiscal')?.addEventListener('submit', (e) => {
    e.preventDefault();
    store.updateSettings({
      business_name: container.querySelector('#pf-bname').value.trim(),
      vat_number: container.querySelector('#pf-vat').value.trim(),
      fiscal_code: container.querySelector('#pf-cf').value.trim(),
      address: container.querySelector('#pf-addr').value.trim(),
      postal_code: container.querySelector('#pf-cap').value.trim(),
      city: container.querySelector('#pf-city').value.trim(),
      email: container.querySelector('#pf-email').value.trim(),
      phone: container.querySelector('#pf-phone').value.trim(),
      pec: container.querySelector('#pf-pec').value.trim(),
      sdi_code: container.querySelector('#pf-sdi').value.trim(),
    });
    hapticSuccess();
    showToast('Dati fiscali salvati.', 'success', 2200);
  });

  // Form Parametri Economici & Fiscali
  container.querySelector('#pf-form-economic')?.addEventListener('submit', (e) => {
    e.preventDefault();
    store.updateSettings({
      currency: container.querySelector('#pe-curr').value.trim() || 'EUR',
      dev_hourly_rate: parseFloat(container.querySelector('#pe-rate').value) || 0,
      vat_enabled: Boolean(container.querySelector('#pe-vat-on').checked),
      vat_percent: parseFloat(container.querySelector('#pe-vat-pct').value) || 22,
      fiscal_levy_enabled: Boolean(container.querySelector('#pe-levy-on').checked),
      fiscal_levy_name: container.querySelector('#pe-levy-name').value.trim() || 'Rivalsa INPS',
      fiscal_levy_percent: parseFloat(container.querySelector('#pe-levy-pct').value) || 4,
      quote_default_validity_days: parseInt(container.querySelector('#pe-val-days').value, 10) || 30,
      quote_default_conditions: container.querySelector('#pe-cond').value.trim(),
    });
    hapticSuccess();
    showToast('Parametri economici salvati.', 'success', 2200);
  });

  // Form Parametri Operativi & Integrazioni
  container.querySelector('#pf-form-ops')?.addEventListener('submit', (e) => {
    e.preventDefault();
    store.updateSettings({
      timezone: container.querySelector('#po-tz').value.trim() || 'Europe/Rome',
      telegram_bot_token: container.querySelector('#po-tg-token').value.trim(),
      telegram_allowed_user_id: container.querySelector('#po-tg-uid').value.trim(),
      github_token: container.querySelector('#po-gh').value.trim(),
    });
    hapticSuccess();
    showToast('Parametri operativi salvati.', 'success', 2200);
  });

  const bindRetry = () => container.querySelector('#pf-retry')?.addEventListener('click', async () => {
    hapticLight();
    try {
      await cloud.retryNow();
    } catch {
      /* lo stato cloud riflette già l'errore */
    }
  });
  bindRetry();

  const unsub = cloud.subscribe(() => {
    const host = container.querySelector('#pf-sync');
    if (host) {
      host.innerHTML = syncCard();
      bindRetry();
    }
  });

  container.querySelector('#pf-quick-adds')?.addEventListener('click', () => {
    hapticLight();
    openQuickAddsConfigSheet(() => ctx.refresh());
  });
  container.querySelector('#pf-desktop')?.addEventListener('click', () => setUiMode('desktop'));
  container.querySelector('#pf-auto')?.addEventListener('click', () => setUiMode('auto'));
  container.querySelector('#pf-logout')?.addEventListener('click', () => {
    confirmSheet({
      title: 'Esci dall\'account',
      message: 'Vuoi disconnettere questo dispositivo? I tuoi dati restano sincronizzati nel cloud.',
      confirmLabel: 'Esci',
      danger: true,
      onConfirm: async () => {
        hapticWarning();
        await performCleanSignOut();
        location.reload();
      },
    });
  });
  container.querySelector('#pf-delete-account')?.addEventListener('click', () => openDeleteAccountFlow());

  return () => unsub();
}
