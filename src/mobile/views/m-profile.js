// src/mobile/views/m-profile.js
// Profilo & Impostazioni Mobile: stato Cloud Sync live, switch Vista Desktop e Logout.

import { store } from '../../services/store.js';
import { cloud } from '../../services/cloud.js';
import { signOut } from '../../services/auth.js';
import { setUiMode, getUiMode } from '../../utils/device.js';
import { header, mi, esc, confirmSheet } from '../ui.js';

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

export function render(container, ctx) {
  const email = ctx.session?.user?.email || '';
  const settings = store.getSettings();
  const mode = getUiMode();

  container.innerHTML = `
    ${header({ title: 'Profilo', subtitle: email || 'Account e preferenze', back: true, profile: false })}
    <div class="m-page">
      <section class="m-section">
        <div class="m-section-head"><h2>Cloud Sync</h2></div>
        <div class="m-list" id="pf-sync">${syncCard()}</div>
      </section>

      <section class="m-section">
        <div class="m-section-head"><h2>Interfaccia</h2></div>
        <div class="m-list">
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
        <div class="m-section-head"><h2>Account</h2></div>
        <div class="m-list">
          <div class="m-row">
            <span class="m-icon-badge">${mi('user', 20)}</span>
            <span class="m-row-main">
              <span class="m-row-title">${esc(settings.owner_name || settings.business_name || 'Account attivo')}</span>
              <span class="m-row-sub">${esc(email)}</span>
            </span>
          </div>
          <button type="button" class="m-row" id="pf-logout">
            <span class="m-icon-badge red">${mi('logout', 20)}</span>
            <span class="m-row-main">
              <span class="m-row-title m-tone-red">Esci dall'account</span>
            </span>
          </button>
        </div>
      </section>
    </div>`;

  const bindRetry = () => container.querySelector('#pf-retry')?.addEventListener('click', async () => {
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

  container.querySelector('#pf-desktop').addEventListener('click', () => setUiMode('desktop'));
  container.querySelector('#pf-auto')?.addEventListener('click', () => setUiMode('auto'));
  container.querySelector('#pf-logout').addEventListener('click', () => {
    confirmSheet({
      title: 'Esci dall\'account',
      message: 'Vuoi disconnettere questo dispositivo? I tuoi dati restano sincronizzati nel cloud.',
      confirmLabel: 'Esci',
      danger: true,
      onConfirm: async () => {
        cloud.stop();
        await signOut();
        location.reload();
      },
    });
  });

  return () => unsub();
}
