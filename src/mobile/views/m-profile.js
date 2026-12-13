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
import { header, mi, esc, confirmSheet, openSheet } from '../ui.js';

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

export function render(container, ctx) {
  const email = ctx.session?.user?.email || '';
  const settings = store.getSettings();
  const profile = store.getUserProfile();
  const t = profile.nutrition_targets;
  const quickAdds = resolveHomeQuickAdds(profile.extra?.ui_preferences?.homeQuickAdds);
  const mode = getUiMode();

  container.innerHTML = `
    ${header({ title: 'Impostazioni', subtitle: email || 'Account e preferenze', back: true, profile: false })}
    <div class="m-page">
      <section class="m-section">
        <div class="m-section-head"><h2>Cloud Sync</h2></div>
        <div class="m-list" id="pf-sync">${syncCard()}</div>
      </section>

      <section class="m-section">
        <div class="m-section-head"><h2>Interfaccia & Home</h2></div>
        <div class="m-list">
          <button type="button" class="m-row" id="pf-quick-adds">
            <span class="m-icon-badge">${mi('sliders', 19)}</span>
            <span class="m-row-main">
              <span class="m-row-title">Scorciatoie Quick Add Home</span>
              <span class="m-row-sub">${esc(quickAdds.map(x => x.label).join(' · '))}</span>
            </span>
            <span class="m-row-end">${mi('chevron', 18)}</span>
          </button>
          <button type="button" class="m-row" id="pf-desktop">
            <span class="m-icon-badge dark">${mi('monitor', 20)}</span>
            <span class="m-row-main">
              <span class="m-row-title">Passa a Vista Desktop</span>
              <span class="m-row-sub">Apri editor PDF completo, matrice 14 colonne e importazioni</span>
            </span>
            <span class="m-row-end">${mi('chevron', 18)}</span>
          </button>
          ${mode !== 'auto' ? `
            <button type="button" class="m-row" id="pf-auto">
              <span class="m-icon-badge subtle">${mi('refresh', 19)}</span>
              <span class="m-row-main">
                <span class="m-row-title">Ripristina scelta automatica</span>
                <span class="m-row-sub">Attualmente forzata su mobile: torna a usare la larghezza schermo</span>
              </span>
            </button>` : ''}
        </div>
      </section>

      <section class="m-section">
        <div class="m-section-head"><h2>Account & Obiettivi</h2></div>
        <div class="m-list">
          <button type="button" class="m-row" id="pf-edit-profile">
            <span class="m-icon-badge">${mi('user', 20)}</span>
            <span class="m-row-main">
              <span class="m-row-title">${esc(profile.display_name || settings.owner_name || settings.business_name || 'Account attivo')}</span>
              <span class="m-row-sub">${esc(email)}${email ? ' · ' : ''}${t.calories} kcal (P${t.protein} C${t.carbs} G${t.fat})</span>
            </span>
            <span class="m-row-end">${mi('chevron', 18)}</span>
          </button>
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
              <span class="m-row-sub">Rimuove definitivamente profilo, dati cloud e allegati</span>
            </span>
          </button>
        </div>
      </section>
    </div>`;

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
  container.querySelector('#pf-desktop').addEventListener('click', () => setUiMode('desktop'));
  container.querySelector('#pf-auto')?.addEventListener('click', () => setUiMode('auto'));
  container.querySelector('#pf-edit-profile')?.addEventListener('click', () => openProfileEditSheet(() => ctx.refresh()));
  container.querySelector('#pf-logout').addEventListener('click', () => {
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
