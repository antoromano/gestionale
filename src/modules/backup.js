// src/modules/backup.js
// Backup & Ripristino Completo: Esportazione JSON con immagini embedded e Importazione sicura

import { store } from '../services/store.js';
import { formatDate, escapeHtml } from '../utils/formatters.js';
import { icon } from '../utils/icons.js';

export function exportFullBackup() {
  const exportData = {
    version: '1.0',
    exported_at: new Date().toISOString(),
    store: store.data,
  };

  const jsonStr = JSON.stringify(exportData, null, 2);
  const blob = new Blob([jsonStr], { type: 'application/json' });
  const url = URL.createObjectURL(blob);

  const a = document.createElement('a');
  a.href = url;
  const appName = store.getSettings().app_name || 'Gestionale';
  a.download = `Backup-${appName}-${formatDate(new Date()).replace(/\//g, '-')}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function openImportModal(parentContainer, router, onRestored) {
  const modalContainer = parentContainer.querySelector('#backup-modal-container') || document.body;

  const modalHtml = `
    <div class="modal-overlay" id="import-backup-overlay">
      <div class="modal-dialog modal-md">
        <div class="modal-header">
          <div class="modal-title">Ripristina Backup Gestionale</div>
          <button type="button" class="btn btn-sm btn-secondary btn-icon" id="close-import-modal-btn" aria-label="Chiudi">${icon('close', 14)}</button>
        </div>

        <div class="modal-body">
          <p class="muted mb-3">
            Seleziona un file JSON di backup precedentemente esportato. Il sistema controllerà il formato prima del ripristino.
          </p>

          <div class="form-group">
            <label class="form-label" for="backup-file-input">File di backup (.json)</label>
            <input type="file" id="backup-file-input" accept="application/json,.json" class="form-input" />
          </div>

          <div id="import-preview-box" class="surface-box mt-3" hidden>
            <div class="font-semibold text-base text-primary mb-2">Anteprima Dati Rilevati nel Backup</div>
            <div id="import-preview-content" class="stack-xs text-sm text-secondary"></div>
          </div>
        </div>

        <div class="modal-footer">
          <button type="button" class="btn btn-secondary" id="cancel-import-btn">Annulla</button>
          <button type="button" class="btn btn-primary" id="confirm-restore-btn" disabled>Conferma e Ripristina</button>
        </div>
      </div>
    </div>
  `;

  const div = document.createElement('div');
  div.innerHTML = modalHtml;
  modalContainer.appendChild(div);

  const overlay = div.querySelector('#import-backup-overlay');
  const fileInput = div.querySelector('#backup-file-input');
  const previewBox = div.querySelector('#import-preview-box');
  const previewContent = div.querySelector('#import-preview-content');
  const confirmBtn = div.querySelector('#confirm-restore-btn');

  let parsedBackupData = null;

  fileInput.addEventListener('change', (e) => {
    const file = e.target.files[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = () => {
      try {
        const json = JSON.parse(reader.result);
        if (!json.store || !json.version) {
          throw new Error('Formato backup non riconosciuto.');
        }

        parsedBackupData = json.store;
        const s = json.store;

        previewContent.innerHTML = `
          <div class="row-between"><span>Data esportazione</span><strong class="mono text-primary">${json.exported_at ? escapeHtml(new Date(json.exported_at).toLocaleString()) : 'N.D.'}</strong></div>
          <div class="row-between"><span>Nome attività</span><strong class="text-primary">${escapeHtml(s.settings?.business_name || s.settings?.app_name || 'Standard')}</strong></div>
          <div class="row-between"><span>Clienti</span><strong class="mono text-primary">${(s.clients || []).length}</strong></div>
          <div class="row-between"><span>Preventivi</span><strong class="mono text-primary">${(s.quotes || []).length}</strong></div>
          <div class="row-between"><span>To-do</span><strong class="mono text-primary">${(s.todos || []).length}</strong></div>
          <div class="row-between"><span>Appuntamenti</span><strong class="mono text-primary">${(s.appointments || []).length}</strong></div>
          <div class="row-between"><span>Uscite</span><strong class="mono text-primary">${(s.expenses || []).length + (s.finance_transactions || []).filter(t => t.type === 'expense').length}</strong></div>
          <div class="row-between"><span>Entrate</span><strong class="mono text-primary">${(s.finance_transactions || []).filter(t => t.type === 'income').length}</strong></div>
          <div class="row-between"><span>Articoli compravendita</span><strong class="mono text-primary">${(s.trading_items || []).length}</strong></div>
        `;
        previewBox.hidden = false;
        confirmBtn.disabled = false;
      } catch (err) {
        alert('File di backup non valido o danneggiato: ' + err.message);
        confirmBtn.disabled = true;
        previewBox.hidden = true;
      }
    };
    reader.readAsText(file);
  });

  const closeModal = () => div.remove();
  div.querySelector('#close-import-modal-btn').addEventListener('click', closeModal);
  div.querySelector('#cancel-import-btn').addEventListener('click', closeModal);

  let mouseDownOnBackdrop = false;
  overlay.addEventListener('mousedown', (e) => {
    mouseDownOnBackdrop = (e.target === overlay);
  });
  overlay.addEventListener('mouseup', (e) => {
    if (mouseDownOnBackdrop && e.target === overlay) closeModal();
    mouseDownOnBackdrop = false;
  });

  confirmBtn.addEventListener('click', () => {
    if (!parsedBackupData) return;
    if (confirm('Il ripristino sostituirà o integrerà i dati correnti. Procedere?')) {
      store.data = {
        ...store.data,
        ...parsedBackupData,
        settings: { ...store.data.settings, ...(parsedBackupData.settings || {}) },
      };
      store.migrateLegacyExpenses();
      store.allowBulkDelete();
      store.save();
      alert('Ripristino completato con successo!');
      closeModal();
      if (onRestored) onRestored();
      else location.reload();
    }
  });
}
