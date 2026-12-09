// src/modules/sync-status.js
// Indicatore discreto dello stato di sincronizzazione Cloud nella toolbar macOS.

import { cloud } from '../services/cloud.js';
import { escapeHtml } from '../utils/formatters.js';
import { showToastWithAction } from '../utils/toast.js';

const LABELS = {
  idle: { dot: 'ok', text: 'Cloud ok' },
  syncing: { dot: 'busy', text: 'Sincronizzo…' },
  offline: { dot: 'warn', text: 'Offline' },
  error: { dot: 'err', text: 'Errore sync' },
  stopped: { dot: 'warn', text: 'Non connesso' },
};

const FULL_LABELS = {
  idle: 'Sincronizzato con il cloud',
  syncing: 'Sincronizzazione in corso…',
  offline: 'Modalità offline (modifiche salvate in locale)',
  error: 'Errore di sincronizzazione',
  stopped: 'Non connesso al cloud',
};

export function mountSyncStatus(host) {
  if (!host || host.querySelector('#sync-chip')) return;
  const wrap = document.createElement('div');
  wrap.className = 'sync-wrap';
  wrap.innerHTML = `
    <button type="button" class="sync-chip" id="sync-chip" aria-haspopup="true" aria-expanded="false" title="Stato sincronizzazione Cloud">
      <span class="sync-dot" id="sync-dot"></span><span id="sync-text"></span>
    </button>
    <div class="sync-pop" id="sync-pop" hidden></div>`;
  host.insertBefore(wrap, host.querySelector('#top-ai-inspector-btn') || null);

  const chip = wrap.querySelector('#sync-chip');
  const pop = wrap.querySelector('#sync-pop');

  let lastAlertedErr = null;
  const paint = (status = cloud.getStatus()) => {
    const l = LABELS[status.state] || LABELS.stopped;
    const full = FULL_LABELS[status.state] || l.text;
    wrap.querySelector('#sync-dot').className = `sync-dot ${l.dot}`;
    const extra = status.pending > 0 && status.state !== 'idle' ? ` · ${status.pending}` : '';
    wrap.querySelector('#sync-text').textContent = l.text + extra;

    if ((status.state === 'error' || status.failedRows > 0) && status.lastError && status.lastError !== lastAlertedErr) {
      lastAlertedErr = status.lastError;
      showToastWithAction(
        `Attenzione — errore sync cloud: ${status.lastError}`,
        'Riprova',
        () => cloud.retryNow(),
        { type: 'error', durationMs: 10000 },
      );
    } else if (status.state === 'idle' && status.failedRows === 0) {
      lastAlertedErr = null;
    }

    const when = status.lastSyncAt
      ? new Date(status.lastSyncAt).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })
      : '—';
    pop.innerHTML = `
      <div class="font-semibold text-primary">${full}</div>
      <div class="muted">Ultima sincronizzazione: <span class="mono">${when}</span></div>
      ${status.pending ? `<div class="muted">Modifiche in attesa: <span class="mono">${status.pending}</span></div>` : ''}
      ${status.lastError ? `<div class="sync-pop-error">${escapeHtml(status.lastError)}</div>` : ''}
      <div class="pt-3 border-top-subtle row-end">
        <button type="button" class="btn btn-sm btn-secondary" id="sync-retry">Sincronizza ora</button>
      </div>`;
    pop.querySelector('#sync-retry')?.addEventListener('click', async () => {
      await cloud.retryNow();
    });
  };

  chip.addEventListener('click', () => {
    pop.hidden = !pop.hidden;
    chip.setAttribute('aria-expanded', String(!pop.hidden));
  });
  document.addEventListener('click', (e) => {
    if (!wrap.contains(e.target)) {
      pop.hidden = true;
      chip.setAttribute('aria-expanded', 'false');
    }
  });

  cloud.subscribe(paint);
  paint();
}
