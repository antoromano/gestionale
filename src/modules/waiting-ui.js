// src/modules/waiting-ui.js
// Vista "Waiting" dentro Second Brain: coda persistente per approvazioni asincrone/batch
// (coda appunti, log raccolte con voci stimate, importazioni, nuove raccolte emergenti, regole, azioni MCP).

import { escapeHtml, formatDateTime } from '../utils/formatters.js';
import { icon } from '../utils/icons.js';
import { showToast } from '../utils/toast.js';
import {
  WAITING_KINDS,
  listWaitingItems,
  updateWaitingItem,
  approveWaitingItem,
  rejectWaitingItem,
  deleteWaitingItem,
} from '../services/waiting.js';
import { listFolders } from '../services/collections.js';
import { discoverEmergentCollections } from '../services/collection-discovery.js';

let statusFilter = 'pending';

function renderPayloadPreview(item) {
  const payload = item.payload || {};

  if (item.kind === 'batch_extraction') {
    const ext = payload.extraction || payload;
    const rows = [];
    if (ext.body_log) {
      const bl = ext.body_log;
      rows.push(`<div><strong>🏋️ Diario Corpo (${escapeHtml(bl.date || '')}):</strong> ${[
        bl.calories_kcal ? `${bl.calories_kcal} kcal` : '',
        bl.protein_g ? `P:${bl.protein_g}g` : '',
        bl.body_weight_kg ? `${bl.body_weight_kg} kg` : '',
        bl.sleep_hours ? `${bl.sleep_hours}h sonno` : '',
        (bl.workout_entries || []).length ? `${bl.workout_entries.length} esercizi` : '',
      ].filter(Boolean).join(' · ') || 'aggiornamento'}</div>`);
    }
    if ((ext.finance_transactions || []).length) {
      rows.push(`<div><strong>💶 Movimenti (${ext.finance_transactions.length}):</strong> ${ext.finance_transactions.slice(0, 3).map(t => `${t.type === 'income' ? '+' : '-'}${t.amount}€ ${escapeHtml(t.description)}`).join(', ')}</div>`);
    }
    if ((ext.todos || []).length) {
      rows.push(`<div><strong>✅ To-do (${ext.todos.length}):</strong> ${ext.todos.slice(0, 3).map(t => escapeHtml(t.title)).join(', ')}</div>`);
    }
    if ((ext.appointments || []).length) {
      rows.push(`<div><strong>📅 Eventi (${ext.appointments.length}):</strong> ${ext.appointments.slice(0, 3).map(a => escapeHtml(a.title)).join(', ')}</div>`);
    }
    if ((ext.trading_items || []).length) {
      rows.push(`<div><strong>📦 Compravendita (${ext.trading_items.length}):</strong> ${ext.trading_items.slice(0, 3).map(t => escapeHtml(t.title)).join(', ')}</div>`);
    }
    if ((ext.clients_to_create || []).length) {
      rows.push(`<div><strong>🏢 Nuovi clienti (${ext.clients_to_create.length}):</strong> ${ext.clients_to_create.map(c => escapeHtml(c.company_name)).join(', ')}</div>`);
    }
    return rows.length
      ? `<div class="stack-xs text-sm mt-2">${rows.join('')}</div>`
      : '<div class="text-xs text-tertiary mt-2">Nessuna azione strutturata rilevata.</div>';
  }

  if (item.kind === 'collection_log') {
    const draft = payload.draft || payload;
    const matched = draft.matched || [];
    const estimated = draft.estimated || [];
    return `
      <div class="stack-xs text-sm mt-2">
        ${matched.length ? `<div><strong>✓ Trovati in raccolta (${matched.length}):</strong> ${matched.map(m => `${escapeHtml(m.entry?.quantity ?? 1)}${escapeHtml(m.entry?.unit || '')} ${escapeHtml(m.item?.title || '')}`).join(', ')}</div>` : ''}
        ${estimated.length ? `
          <div><strong>✨ Stimati da IA (${estimated.length}):</strong></div>
          ${estimated.map((e, idx) => `
            <div class="surface-box-white row-between text-xs">
              <span><strong>${escapeHtml(e.proposedItem?.title || e.entry?.name || '')}</strong> (${escapeHtml(e.entry?.quantity ?? 1)} ${escapeHtml(e.entry?.unit || '')})</span>
              ${e.computedValues ? `<span class="mono">${e.computedValues.calories_kcal} kcal · P:${e.computedValues.protein_g}g C:${e.computedValues.carbs_g}g G:${e.computedValues.fat_g}g</span>` : ''}
              ${item.status === 'pending' ? `
                <label class="checkbox-label">
                  <input type="checkbox" class="waiting-save-new-cb" data-id="${escapeHtml(item.id)}" data-idx="${idx}" ${e.saveToCollection !== false ? 'checked' : ''} />
                  <span>Salva in raccolta</span>
                </label>` : ''}
            </div>`).join('')}
        ` : ''}
      </div>`;
  }

  if (item.kind === 'rule_suggestion') {
    const rule = payload.rule || payload;
    return `
      <div class="surface-box-white text-sm mt-2">
        <strong>[${escapeHtml(rule.subject || 'Io')}]</strong>
        <code class="code-key-chip">${escapeHtml(rule.fact_key || '')}</code> =
        <strong>${escapeHtml(rule.fact_value || '')}</strong>
      </div>`;
  }

  if (item.kind === 'emergent_collection' || item.kind === 'collection_import') {
    const cfg = payload.collectionConfig || payload;
    const fields = Array.isArray(cfg.schema_fields) ? cfg.schema_fields : [];
    const folders = listFolders();
    const samples = Array.isArray(payload.sampleTitles) ? payload.sampleTitles : [];
    const memCount = Array.isArray(payload.memoryIds) ? payload.memoryIds.length : 0;
    const selectedFolderId = cfg.folder_id || '';
    const suggestedFolder = payload.suggestedFolder || '';
    return `
      <div class="surface-box-white text-xs mt-2 stack-xs">
        <div><strong>Raccolta:</strong> ${escapeHtml(cfg.icon || '🗂️')} ${escapeHtml(cfg.name || 'Nuova Raccolta')} (${escapeHtml(cfg.domain || 'personal')})</div>
        <div><strong>Campi (${fields.length}):</strong> ${fields.map(f => `${escapeHtml(f.label || f.key)}${f.unit ? ` (${escapeHtml(f.unit)})` : ''}`).join(', ') || 'nessuno'}</div>
        ${memCount > 0 ? `<div><strong>Appunti pronti da organizzare:</strong> <span class="mono">${memCount}</span>${samples.length ? ` — es. ${samples.slice(0, 3).map(escapeHtml).join(', ')}` : ''}</div>` : ''}
        ${Array.isArray(payload.rows) ? `<div><strong>Righe pronte:</strong> <span class="mono">${payload.rows.length}</span></div>` : ''}
        ${item.status === 'pending' && item.kind === 'emergent_collection' ? `
          <div class="form-row align-center mt-1">
            <label class="text-xs text-secondary" for="waiting-folder-${escapeHtml(item.id)}">Cartella in Raccolte:</label>
            <select id="waiting-folder-${escapeHtml(item.id)}" class="form-select form-select-sm w-auto waiting-folder-select" data-id="${escapeHtml(item.id)}">
              <option value="">Senza cartella (radice)</option>
              ${suggestedFolder ? `<option value="__suggested__" ${payload.createSuggestedFolder ? 'selected' : ''}>+ Crea cartella "${escapeHtml(suggestedFolder)}"</option>` : ''}
              ${folders.map(f => `<option value="${escapeHtml(f.id)}" ${selectedFolderId === f.id ? 'selected' : ''}>${escapeHtml(f.icon || '📁')} ${escapeHtml(f.name)}</option>`).join('')}
            </select>
          </div>` : ''}
      </div>`;
  }

  return `<pre class="text-xs mono surface-box-white mt-2">${escapeHtml(JSON.stringify(payload, null, 2).slice(0, 600))}</pre>`;
}

export function mountWaitingTab(host, router, onChanged = null) {
  if (!host) return;

  const paint = () => {
    const pendingItems = listWaitingItems({ status: 'pending' });
    const items = listWaitingItems({ status: statusFilter });

    host.innerHTML = `
      <div class="card filter-bar-card">
        <div class="row-between">
          <div class="cluster-sm">
            <button type="button" class="btn btn-sm ${statusFilter === 'pending' ? 'btn-primary' : 'btn-secondary'} waiting-filter-btn" data-status="pending">
              In attesa <span class="badge badge-sm mono">${pendingItems.length}</span>
            </button>
            <button type="button" class="btn btn-sm ${statusFilter === 'approved' ? 'btn-primary' : 'btn-secondary'} waiting-filter-btn" data-status="approved">
              Approvati
            </button>
            <button type="button" class="btn btn-sm ${statusFilter === 'rejected' ? 'btn-primary' : 'btn-secondary'} waiting-filter-btn" data-status="rejected">
              Rifiutati
            </button>
          </div>
          <div class="cluster-sm">
            <button type="button" class="btn btn-sm btn-secondary" id="waiting-discover-btn" title="Analizza gli appunti in Archivio per proporre nuove raccolte">
              ${icon('sparkles', 13)} <span>Cerca nuovi pattern nell'Archivio</span>
            </button>
          </div>
        </div>
      </div>

      ${items.length === 0 ? `
        <div class="card empty-state">
          ${statusFilter === 'pending'
            ? 'Nessun elemento in attesa di approvazione. Le elaborazioni batch della coda appunti e le stime IA spostate in Waiting compariranno qui.'
            : 'Nessun elemento in questo stato.'}
        </div>
      ` : `
        <div class="stack-sm">
          ${items.map(item => {
            const meta = WAITING_KINDS[item.kind] || { label: item.kind, icon: '⏳', badge: 'badge-gray' };
            const statusBadge = item.status === 'pending'
              ? '<span class="badge badge-yellow badge-sm">In attesa</span>'
              : item.status === 'approved'
                ? '<span class="badge badge-green badge-sm">Approvato</span>'
                : '<span class="badge badge-gray badge-sm">Rifiutato</span>';

            return `
              <div class="card card-mb-0 waiting-card" data-id="${escapeHtml(item.id)}">
                <div class="row-between-start">
                  <div class="min-w-0 flex-1">
                    <div class="cluster-sm mb-1">
                      <span class="badge ${meta.badge} badge-sm">${meta.icon} ${escapeHtml(meta.label)}</span>
                      ${statusBadge}
                      <span class="text-xs text-tertiary mono">${formatDateTime(item.created_at)}</span>
                      ${item.source && item.source !== 'app' ? `<span class="badge badge-gray badge-sm">${escapeHtml(item.source)}</span>` : ''}
                    </div>
                    <div class="font-semibold text-md text-primary">${escapeHtml(item.title)}</div>
                    ${item.summary ? `<div class="text-sm text-secondary mt-1">${escapeHtml(item.summary)}</div>` : ''}
                  </div>
                  <div class="row-actions">
                    ${item.status === 'pending' ? `
                      <button type="button" class="btn btn-sm btn-primary waiting-approve-btn" data-id="${escapeHtml(item.id)}">
                        ${icon('check', 13)} <span>Approva e Applica</span>
                      </button>
                      <button type="button" class="btn btn-sm btn-secondary waiting-reject-btn" data-id="${escapeHtml(item.id)}">
                        Rifiuta
                      </button>
                    ` : `
                      <button type="button" class="btn btn-sm btn-danger btn-icon waiting-delete-btn" data-id="${escapeHtml(item.id)}" title="Rimuovi">${icon('trash', 13)}</button>
                    `}
                  </div>
                </div>
                ${renderPayloadPreview(item)}
              </div>`;
          }).join('')}
        </div>
      `}
    `;

    bind();
  };

  function bind() {
    host.querySelectorAll('.waiting-filter-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        statusFilter = btn.dataset.status;
        paint();
      });
    });

    host.querySelector('#waiting-discover-btn')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      try {
        const res = await discoverEmergentCollections({ fallbackToHeuristic: true, source: 'app' });
        if (res.proposalsCreated > 0) {
          showToast(`Trovati ${res.proposalsCreated} nuovi pattern: controlla le proposte qui sotto.`, 'success', 5000);
          statusFilter = 'pending';
          onChanged?.();
          paint();
        } else {
          showToast('Nessun nuovo pattern maturo trovato nell\'Archivio (servono almeno 10 appunti simili).', 'info', 4500);
          btn.disabled = false;
        }
      } catch (err) {
        btn.disabled = false;
        showToast(`Analisi non riuscita: ${err.message}`, 'error');
      }
    });

    host.querySelectorAll('.waiting-folder-select').forEach(sel => {
      sel.addEventListener('change', () => {
        const id = sel.dataset.id;
        const target = listWaitingItems({ status: 'all' }).find(i => i.id === id);
        if (!target) return;
        const val = sel.value;
        const cfg = { ...(target.payload?.collectionConfig || {}) };
        let createSuggestedFolder = false;
        if (val === '__suggested__') {
          cfg.folder_id = null;
          createSuggestedFolder = true;
        } else {
          cfg.folder_id = val || null;
        }
        updateWaitingItem(id, {
          payload: {
            ...(target.payload || {}),
            createSuggestedFolder,
            collectionConfig: cfg,
          },
        });
      });
    });

    host.querySelectorAll('.waiting-save-new-cb').forEach(cb => {
      cb.addEventListener('change', () => {
        const id = cb.dataset.id;
        const idx = Number(cb.dataset.idx);
        const target = listWaitingItems({ status: 'all' }).find(i => i.id === id);
        if (!target?.payload?.draft?.estimated?.[idx]) return;
        const nextEstimated = target.payload.draft.estimated.map((e, i) =>
          i === idx ? { ...e, saveToCollection: cb.checked } : e,
        );
        updateWaitingItem(id, {
          payload: {
            ...target.payload,
            draft: { ...target.payload.draft, estimated: nextEstimated },
          },
        });
      });
    });

    host.querySelectorAll('.waiting-approve-btn').forEach(btn => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.id;
        btn.disabled = true;
        try {
          await approveWaitingItem(id, { saveNewItems: true });
          showToast('Voce approvata e applicata con successo.', 'success');
          onChanged?.();
          paint();
        } catch (err) {
          btn.disabled = false;
          showToast(`Errore durante l'approvazione: ${err.message}`, 'error');
        }
      });
    });

    host.querySelectorAll('.waiting-reject-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        rejectWaitingItem(btn.dataset.id);
        showToast('Voce rifiutata.', 'info');
        onChanged?.();
        paint();
      });
    });

    host.querySelectorAll('.waiting-delete-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        deleteWaitingItem(btn.dataset.id);
        onChanged?.();
        paint();
      });
    });
  }

  paint();
}
