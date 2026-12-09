// src/modules/quotes.js
// Gestione Preventivi: Elenco Tabulare, Editor Completo con Bozza IndexedDB e Generazione PDF (macOS Native Productivity Craft)

import { store } from '../services/store.js';
import { formatCurrency, formatDate } from '../utils/formatters.js';
import { calculateItemTotal, calculateQuoteTotals } from '../utils/calculations.js';
import { generateId } from '../utils/id.js';
import { saveQuoteDraft, getQuoteDraft, deleteQuoteDraft } from '../utils/indexed-db.js';
import { openPdfPrintWindow } from '../services/pdf.js';
import { openQuoteManagerModal } from './quote-manager.js';
import { showToast, showToastWithAction } from '../utils/toast.js';
import { renderAppleMenu, closeAppleMenus } from '../utils/apple-menu.js';
import { icon } from '../utils/icons.js';

let quotesSearchQuery = '';
let quotesStatusFilter = 'all';
let quotesSortBy = 'date_desc'; // 'date_desc' | 'total_desc' | 'number'
const selectedQuoteIds = new Set();

const esc = (v) => String(v ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');

export function renderQuotes(container, router, options = {}) {
  if (options?.newForClient) {
    openQuoteEditorModal({ client_id: options.newForClient }, container, router);
  }

  const quotes = store.getAll('quotes');
  const clients = store.getAll('clients');

  // Preserve search focus across live keystrokes
  const activeEl = document.activeElement;
  const restoreSearchFocus = activeEl?.id === 'quotes-search-input';
  const selStart = restoreSearchFocus ? activeEl.selectionStart : null;
  const selEnd = restoreSearchFocus ? activeEl.selectionEnd : null;

  const filteredQuotes = quotes.filter(q => {
    if (quotesStatusFilter !== 'all' && q.status !== quotesStatusFilter) return false;
    if (quotesSearchQuery) {
      const query = quotesSearchQuery.toLowerCase();
      const numMatch = (q.quote_number || '').toLowerCase().includes(query);
      const titleMatch = (q.title || '').toLowerCase().includes(query);
      const client = clients.find(c => c.id === q.client_id);
      const clientMatch = client && `${client.first_name || ''} ${client.last_name || ''} ${client.company_name || ''}`.toLowerCase().includes(query);
      return numMatch || titleMatch || clientMatch;
    }
    return true;
  }).sort((a, b) => {
    if (quotesSortBy === 'total_desc') return (Number(b.agreed_total) || 0) - (Number(a.agreed_total) || 0);
    if (quotesSortBy === 'number') return String(b.quote_number || '').localeCompare(String(a.quote_number || ''));
    return String(b.issue_date || b.created_at || '').localeCompare(String(a.issue_date || a.created_at || ''));
  });

  const visibleQuoteIds = new Set(filteredQuotes.map(q => q.id));
  for (const id of [...selectedQuoteIds]) {
    if (!visibleQuoteIds.has(id)) selectedQuoteIds.delete(id);
  }
  const allQuotesSelected = filteredQuotes.length > 0 && filteredQuotes.every(q => selectedQuoteIds.has(q.id));
  const activeQuoteFilters = (quotesStatusFilter !== 'all' ? 1 : 0) + (quotesSortBy !== 'date_desc' ? 1 : 0);

  const filterMenu = renderAppleMenu({
    label: 'Filtra & Ordina',
    badge: activeQuoteFilters || '',
    bodyHtml: `
      <div class="apple-menu-section">Stato</div>
      <select id="quotes-status-filter" class="form-select" aria-label="Filtra per stato">
        <option value="all" ${quotesStatusFilter === 'all' ? 'selected' : ''}>Tutti gli stati</option>
        <option value="bozza" ${quotesStatusFilter === 'bozza' ? 'selected' : ''}>Bozza</option>
        <option value="inviato" ${quotesStatusFilter === 'inviato' ? 'selected' : ''}>Inviato</option>
        <option value="accettato" ${quotesStatusFilter === 'accettato' ? 'selected' : ''}>Accettato</option>
        <option value="rifiutato" ${quotesStatusFilter === 'rifiutato' ? 'selected' : ''}>Rifiutato</option>
        <option value="scaduto" ${quotesStatusFilter === 'scaduto' ? 'selected' : ''}>Scaduto</option>
      </select>
      <div class="apple-menu-sep"></div>
      <div class="apple-menu-section">Ordina per</div>
      <select id="quotes-sort-select" class="form-select">
        <option value="date_desc" ${quotesSortBy === 'date_desc' ? 'selected' : ''}>Più recenti</option>
        <option value="total_desc" ${quotesSortBy === 'total_desc' ? 'selected' : ''}>Importo decrescente</option>
        <option value="number" ${quotesSortBy === 'number' ? 'selected' : ''}>Numero preventivo</option>
      </select>
      ${activeQuoteFilters ? '<button type="button" class="apple-menu-item" id="quotes-reset-filters">Ripristina filtri</button>' : ''}
    `,
  });

  container.innerHTML = `
    <div class="card filter-bar-card">
      <div class="filter-toolbar">
        <div class="filter-toolbar-left">
          <input
            type="search"
            id="quotes-search-input"
            class="form-input max-w-search"
            placeholder="Cerca per numero, titolo, cliente..."
            value="${esc(quotesSearchQuery)}"
            aria-label="Cerca preventivi"
          />
        </div>

        <div class="filter-toolbar-right cluster-sm">
          ${filterMenu}
          <button type="button" id="new-quote-btn" class="btn btn-primary">
            ${icon('plus', 14)}
            <span>Nuovo Preventivo</span>
          </button>
        </div>
      </div>
    </div>

    ${selectedQuoteIds.size > 0 ? `
      <div class="card card-compact row-between mb-3" style="background:var(--surface-subtle, #f5f5f7);">
        <span class="text-sm font-semibold">${selectedQuoteIds.size} preventivi selezionati</span>
        <div class="cluster-sm">
          <button type="button" class="btn btn-sm btn-secondary" id="quotes-clear-sel">Deseleziona</button>
          <button type="button" class="btn btn-sm btn-danger" id="quotes-bulk-trash">${icon('trash', 13)} <span>Sposta nel cestino (${selectedQuoteIds.size})</span></button>
        </div>
      </div>` : ''}

    <div class="card card-flush">
      ${filteredQuotes.length === 0 ? `
        <div class="empty-state">
          Nessun preventivo trovato.
        </div>
      ` : `
        <div class="data-table-wrapper">
          <table class="data-table mobile-cards-table">
            <thead>
              <tr>
                <th style="width:36px;"><input type="checkbox" id="quotes-select-all" ${allQuotesSelected ? 'checked' : ''} aria-label="Seleziona tutti i preventivi" /></th>
                <th>Numero</th>
                <th>Titolo</th>
                <th>Cliente / Destinatario</th>
                <th>Data</th>
                <th class="col-right">Totale</th>
                <th>Stato</th>
                <th>Lavoro</th>
                <th class="col-right">Azioni</th>
              </tr>
            </thead>
            <tbody>
              ${filteredQuotes.map(q => {
                const client = q.client_id ? clients.find(c => c.id === q.client_id) : null;
                const recipientText = client
                  ? (client.company_name || `${client.first_name || ''} ${client.last_name || ''}`.trim())
                  : (q.recipient_manual?.company_name || `${q.recipient_manual?.first_name || ''} ${q.recipient_manual?.last_name || ''}`.trim() || 'Destinatario manuale');

                let statusBadge = 'badge-gray';
                if (q.status === 'accettato') statusBadge = 'badge-green';
                else if (q.status === 'inviato') statusBadge = 'badge-blue';
                else if (q.status === 'rifiutato') statusBadge = 'badge-red';
                else if (q.status === 'scaduto') statusBadge = 'badge-yellow';

                return `
                  <tr>
                    <td><input type="checkbox" class="quote-row-check" data-id="${esc(q.id)}" ${selectedQuoteIds.has(q.id) ? 'checked' : ''} aria-label="Seleziona preventivo ${esc(q.quote_number)}" /></td>
                    <td data-label="Numero" class="mono font-semibold text-accent">N. ${esc(q.quote_number)}</td>
                    <td data-label="Titolo" class="font-semibold">${esc(q.title)}</td>
                    <td data-label="Destinatario">${esc(recipientText)}</td>
                    <td data-label="Data" class="mono text-secondary">${formatDate(q.issue_date)}</td>
                    <td data-label="Totale" class="col-right mono font-semibold">${formatCurrency(q.agreed_total || 0)}</td>
                    <td data-label="Stato"><span class="badge ${statusBadge}">${esc(q.status)}</span></td>
                    <td data-label="Lavoro"><span class="badge badge-gray">${esc(q.work_status || 'Da iniziare')}</span></td>
                    <td data-label="Azioni" class="col-actions">
                      <div class="row-actions row-actions-end">
                        <button type="button" class="btn btn-sm btn-primary quote-manage-btn" data-id="${esc(q.id)}" title="Pannello Gestione Economica">
                          Gestisci
                        </button>
                        <button type="button" class="btn btn-sm btn-secondary btn-icon quote-edit-btn" data-id="${esc(q.id)}" title="Modifica Preventivo" aria-label="Modifica Preventivo">
                          ${icon('edit', 13)}
                        </button>
                        <button type="button" class="btn btn-sm btn-secondary btn-icon quote-pdf-btn" data-id="${esc(q.id)}" title="Stampa o Salva PDF" aria-label="Stampa o Salva PDF">
                          ${icon('download', 13)}
                        </button>
                        <button type="button" class="btn btn-sm btn-secondary btn-icon quote-duplicate-btn" data-id="${esc(q.id)}" title="Duplica Preventivo" aria-label="Duplica Preventivo">
                          ${icon('quotes', 13)}
                        </button>
                        <button type="button" class="btn btn-sm btn-danger btn-icon quote-trash-btn" data-id="${esc(q.id)}" title="Sposta nel cestino" aria-label="Sposta nel cestino">
                          ${icon('trash', 13)}
                        </button>
                      </div>
                    </td>
                  </tr>
                `;
              }).join('')}
            </tbody>
          </table>
        </div>
      `}
    </div>

    <div id="quotes-modal-container"></div>
  `;

  const searchInput = container.querySelector('#quotes-search-input');
  if (restoreSearchFocus && searchInput) {
    searchInput.focus();
    if (selStart !== null && selEnd !== null) {
      try { searchInput.setSelectionRange(selStart, selEnd); } catch (_) { /* ignore */ }
    }
  }

  searchInput?.addEventListener('input', (e) => {
    quotesSearchQuery = e.target.value;
    renderQuotes(container, router);
  });
  container.querySelector('#quotes-status-filter')?.addEventListener('change', (e) => {
    quotesStatusFilter = e.target.value;
    renderQuotes(container, router);
  });
  container.querySelector('#quotes-sort-select')?.addEventListener('change', (e) => {
    quotesSortBy = e.target.value;
    renderQuotes(container, router);
  });
  container.querySelector('#quotes-reset-filters')?.addEventListener('click', () => {
    quotesStatusFilter = 'all';
    quotesSortBy = 'date_desc';
    closeAppleMenus();
    renderQuotes(container, router);
  });
  container.querySelector('#quotes-select-all')?.addEventListener('change', (e) => {
    if (e.target.checked) filteredQuotes.forEach(q => selectedQuoteIds.add(q.id));
    else selectedQuoteIds.clear();
    renderQuotes(container, router);
  });
  container.querySelectorAll('.quote-row-check').forEach(chk => {
    chk.addEventListener('change', () => {
      if (chk.checked) selectedQuoteIds.add(chk.dataset.id);
      else selectedQuoteIds.delete(chk.dataset.id);
      renderQuotes(container, router);
    });
  });
  container.querySelector('#quotes-clear-sel')?.addEventListener('click', () => {
    selectedQuoteIds.clear();
    renderQuotes(container, router);
  });
  container.querySelector('#quotes-bulk-trash')?.addEventListener('click', () => {
    const ids = [...selectedQuoteIds];
    if (!ids.length) return;
    store.runBatch(() => { for (const id of ids) store.moveToTrash('quotes', id); });
    selectedQuoteIds.clear();
    showToastWithAction(`${ids.length} preventivi spostati nel cestino.`, 'Annulla', () => {
      store.runBatch(() => { for (const id of ids) store.restoreFromTrash('quotes', id); });
      renderQuotes(container, router);
    }, { durationMs: 6000 });
    renderQuotes(container, router);
  });

  // Nuovo preventivo
  container.querySelector('#new-quote-btn')?.addEventListener('click', () => {
    openQuoteEditorModal(null, container, router);
  });

  // Gestisci
  container.querySelectorAll('.quote-manage-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const qId = btn.getAttribute('data-id');
      openQuoteManagerModal(qId, container, router, () => renderQuotes(container, router));
    });
  });

  // Modifica
  container.querySelectorAll('.quote-edit-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const qId = btn.getAttribute('data-id');
      const details = store.getQuoteWithDetails(qId);
      if (details) openQuoteEditorModal(details, container, router);
    });
  });

  // PDF Rapido
  container.querySelectorAll('.quote-pdf-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const qId = btn.getAttribute('data-id');
      const details = store.getQuoteWithDetails(qId);
      if (details) openPdfChoiceModal(details, container);
    });
  });

  // Duplica
  container.querySelectorAll('.quote-duplicate-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const copy = store.duplicateQuote(btn.getAttribute('data-id'));
      if (copy) showToast(`Copia creata: N. ${copy.quote.quote_number} (bozza)`, 'success');
      renderQuotes(container, router);
    });
  });

  // Cestina
  container.querySelectorAll('.quote-trash-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const qId = btn.getAttribute('data-id');
      if (confirm('Vuoi spostare questo preventivo nel cestino?')) {
        store.moveToTrash('quotes', qId);
        renderQuotes(container, router);
      }
    });
  });
}

function rerenderAfterQuoteChange(parentContainer, router) {
  if (router?.refresh) router.refresh();
  else renderQuotes(parentContainer, router);
}

export function openPdfChoiceModal(details, parentContainer) {
  const modalContainer = parentContainer.querySelector('#quotes-modal-container') || document.body;
  const div = document.createElement('div');
  div.innerHTML = `
    <div class="modal-overlay" id="pdf-choice-overlay">
      <div class="modal-dialog modal-sm">
        <div class="modal-header">
          <div class="modal-title">Genera Preventivo PDF</div>
          <button type="button" class="btn btn-sm btn-secondary btn-icon" id="close-pdf-choice" aria-label="Chiudi">${icon('close', 14)}</button>
        </div>
        <div class="modal-body stack-md">
          <p class="text-sm text-secondary">Scegli il formato di esportazione per il documento:</p>
          <button type="button" id="pdf-btn-print" class="btn btn-primary btn-lg w-full">
            ${icon('download', 15)}
            <span>Versione Stampa (sfondo chiaro)</span>
          </button>
          <button type="button" id="pdf-btn-digital" class="btn btn-secondary btn-lg w-full">
            ${icon('external', 15)}
            <span>Versione Digitale (tema colore studio)</span>
          </button>
        </div>
      </div>
    </div>
  `;
  modalContainer.appendChild(div);

  const overlay = div.querySelector('#pdf-choice-overlay');
  const close = () => div.remove();
  div.querySelector('#close-pdf-choice').addEventListener('click', close);

  let mouseDownOnBackdrop = false;
  overlay.addEventListener('mousedown', (e) => { mouseDownOnBackdrop = (e.target === overlay); });
  overlay.addEventListener('mouseup', (e) => {
    if (mouseDownOnBackdrop && e.target === overlay) close();
    mouseDownOnBackdrop = false;
  });

  div.querySelector('#pdf-btn-print').addEventListener('click', () => {
    close();
    openPdfPrintWindow({ ...details, mode: 'stampa' });
  });
  div.querySelector('#pdf-btn-digital').addEventListener('click', () => {
    close();
    openPdfPrintWindow({ ...details, mode: 'digitale' });
  });
}

/**
 * Editor Preventivo Completo
 */
export async function openQuoteEditorModal(initialData, parentContainer, router) {
  const modalContainer = parentContainer.querySelector('#quotes-modal-container') || document.body;
  const settings = store.getSettings();
  const clients = store.getAll('clients');

  const isEdit = Boolean(initialData?.quote?.id || initialData?.id);
  const quoteId = initialData?.quote?.id || initialData?.id || generateId();
  const draftKey = `quote_draft_${quoteId}`;

  const localDraft = await getQuoteDraft(draftKey);
  const hasDraft = Boolean(localDraft);

  const quote = (hasDraft ? localDraft.quote : (initialData?.quote || initialData)) || {
    id: quoteId,
    quote_number: store.nextQuoteNumber(),
    title: '',
    issue_date: new Date().toISOString().split('T')[0],
    valid_until: new Date(Date.now() + 30 * 86400000).toISOString().split('T')[0],
    client_id: initialData?.client_id || '',
    status: 'bozza',
    show_total_in_pdf: true,
    global_discount_percent: 0,
    agreed_total: '',
    fiscal_levy_enabled: settings.fiscal_levy_enabled || false,
    fiscal_levy_name: settings.fiscal_levy_name || 'Cassa Previdenziale',
    fiscal_levy_percent: settings.fiscal_levy_percent || 4.0,
    vat_enabled: settings.vat_enabled || false,
    vat_percent: settings.vat_percent || 22.0,
    conditions: settings.quote_default_conditions || '',
    internal_notes: '',
    work_status: 'Da iniziare',
  };

  let items = (hasDraft ? localDraft.items : (initialData?.items || []));
  if (items.length === 0) {
    items = [{
      id: generateId(),
      description: 'Prestazione professionale',
      quantity: 1,
      unit: 'pz',
      unit_price: 0,
      discount_percent: 0,
      is_freebie: false,
      visible_details: '',
      internal_notes: '',
      images: [],
    }];
  }

  const modalHtml = `
    <div class="modal-overlay" id="quote-editor-overlay">
      <div class="modal-dialog modal-xl">
        <div class="modal-header">
          <div class="cluster-md">
            <div class="modal-title">${isEdit ? 'Modifica Preventivo' : 'Nuovo Preventivo'}</div>
            <span id="draft-autosave-indicator" class="badge ${hasDraft ? 'badge-yellow' : 'badge-gray'}">
              ${hasDraft ? 'Bozza locale ripristinata' : 'Bozza pronta'}
            </span>
          </div>
          <div class="cluster-sm">
            ${hasDraft ? `<button type="button" id="discard-draft-btn" class="btn btn-sm btn-danger">Scarta bozza</button>` : ''}
            <button type="button" class="btn btn-sm btn-secondary btn-icon" id="close-quote-editor-btn" aria-label="Chiudi">${icon('close', 14)}</button>
          </div>
        </div>

        <form id="quote-editor-form">
          <div class="modal-body">

            <!-- Testata Documento -->
            <div class="card card-compact">
              <div class="form-row">
                <div class="form-group flex-1">
                  <label class="form-label" for="qe-number">Numero Preventivo *</label>
                  <input type="text" id="qe-number" class="form-input mono" value="${esc(quote.quote_number || '')}" required />
                </div>
                <div class="form-group flex-2">
                  <label class="form-label" for="qe-title">Titolo / Oggetto *</label>
                  <input type="text" id="qe-title" class="form-input" value="${esc(quote.title || '')}" placeholder="es. Sviluppo piattaforma web e API" required />
                </div>
                <div class="form-group flex-1">
                  <label class="form-label" for="qe-status">Stato</label>
                  <select id="qe-status" class="form-select">
                    <option value="bozza" ${quote.status === 'bozza' ? 'selected' : ''}>Bozza</option>
                    <option value="inviato" ${quote.status === 'inviato' ? 'selected' : ''}>Inviato</option>
                    <option value="accettato" ${quote.status === 'accettato' ? 'selected' : ''}>Accettato</option>
                    <option value="rifiutato" ${quote.status === 'rifiutato' ? 'selected' : ''}>Rifiutato</option>
                    <option value="scaduto" ${quote.status === 'scaduto' ? 'selected' : ''}>Scaduto</option>
                  </select>
                </div>
              </div>

              <div class="form-row">
                <div class="form-group flex-1 form-group-last">
                  <label class="form-label" for="qe-date">Data Emissione</label>
                  <input type="date" id="qe-date" class="form-input mono" value="${esc(quote.issue_date || '')}" required />
                </div>
                <div class="form-group flex-1 form-group-last">
                  <label class="form-label" for="qe-valid">Validità Fino al</label>
                  <input type="date" id="qe-valid" class="form-input mono" value="${esc(quote.valid_until || '')}" />
                </div>
                <div class="form-group flex-2 form-group-last">
                  <label class="form-label" for="qe-client">Cliente Selezionato</label>
                  <select id="qe-client" class="form-select">
                    <option value="">Destinatario manuale</option>
                    ${clients.map(c => `
                      <option value="${esc(c.id)}" ${quote.client_id === c.id ? 'selected' : ''}>
                        ${esc(c.company_name || `${c.first_name || ''} ${c.last_name || ''}`.trim())}
                      </option>
                    `).join('')}
                  </select>
                </div>
              </div>

              <!-- Destinatario Manuale -->
              <div id="qe-manual-recipient-pane" class="surface-box mt-3" ${quote.client_id ? 'hidden' : ''}>
                <div class="section-h section-h-first">Dati Destinatario Manuale (per PDF)</div>
                <div class="form-row">
                  <input type="text" id="qe-m-company" class="form-input flex-2" placeholder="Azienda / Ragione Sociale" value="${esc(quote.recipient_manual?.company_name || '')}" />
                  <input type="text" id="qe-m-name" class="form-input flex-2" placeholder="Nome e Cognome Referente" value="${esc(quote.recipient_manual?.first_name || '')}" />
                  <input type="text" id="qe-m-city" class="form-input flex-2" placeholder="Città e Indirizzo" value="${esc(quote.recipient_manual?.city || '')}" />
                  <input type="text" id="qe-m-vat" class="form-input mono flex-1" placeholder="P.IVA o Cod. Fiscale" value="${esc(quote.recipient_manual?.vat_number || '')}" />
                </div>
              </div>
            </div>

            <!-- Voci del Preventivo -->
            <div class="card card-compact">
              <div class="card-header">
                <div class="card-title">Voci di Preventivo</div>
                <button type="button" id="qe-add-item-btn" class="btn btn-sm btn-secondary">${icon('plus', 13)} <span>Aggiungi Voce</span></button>
              </div>

              <div id="qe-items-container" class="stack-md"></div>
            </div>

            <!-- Opzioni Economiche, Oneri Fiscali e Totali -->
            <div class="grid-2 mb-4">
              <div class="card card-compact card-mb-0">
                <div class="card-title mb-3">Oneri Fiscali & Opzioni PDF</div>

                <div class="form-group">
                  <label class="checkbox-label">
                    <input type="checkbox" id="qe-show-total-pdf" ${quote.show_total_in_pdf !== false ? 'checked' : ''} />
                    <span>Mostra totale nel PDF (attivo di default)</span>
                  </label>
                  <div class="form-hint">Se disattivato, il PDF mostra le singole voci e i prezzi senza il riepilogo totale finale.</div>
                </div>

                <div class="form-row">
                  <div class="form-group flex-1">
                    <label class="form-label" for="qe-global-discount">Sconto Globale (%)</label>
                    <input type="number" id="qe-global-discount" class="form-input mono" min="0" max="100" step="0.1" value="${quote.global_discount_percent || 0}" />
                  </div>
                  <div class="form-group flex-1">
                    <label class="form-label" for="qe-agreed-total">Totale Concordato (€)</label>
                    <input type="number" id="qe-agreed-total" class="form-input mono" step="0.01" placeholder="Opzionale (sovrascrive)" value="${quote.agreed_total !== undefined && quote.agreed_total !== null ? esc(quote.agreed_total) : ''}" />
                  </div>
                </div>

                <div class="form-row row-center mb-2">
                  <div class="flex-1">
                    <label class="checkbox-label text-sm">
                      <input type="checkbox" id="qe-levy-enabled" ${quote.fiscal_levy_enabled ? 'checked' : ''} />
                      <span>Applica Oneri / Cassa</span>
                    </label>
                  </div>
                  <div class="flex-2">
                    <input type="text" id="qe-levy-name" class="form-input" value="${esc(quote.fiscal_levy_name || 'Cassa Previdenziale')}" aria-label="Nome cassa previdenziale" />
                  </div>
                  <div class="flex-1">
                    <input type="number" id="qe-levy-percent" class="form-input mono" step="0.1" value="${quote.fiscal_levy_percent || 4.0}" aria-label="Percentuale cassa" />
                  </div>
                </div>

                <div class="form-row row-center">
                  <div class="flex-1">
                    <label class="checkbox-label text-sm">
                      <input type="checkbox" id="qe-vat-enabled" ${quote.vat_enabled ? 'checked' : ''} />
                      <span>Applica IVA</span>
                    </label>
                  </div>
                  <div class="flex-1">
                    <input type="number" id="qe-vat-percent" class="form-input mono" step="0.1" value="${quote.vat_percent || 22.0}" aria-label="Percentuale IVA" />
                  </div>
                </div>
              </div>

              <!-- Riepilogo Economico Live -->
              <div class="card card-compact card-mb-0 kpi-card-subtle">
                <div class="card-title mb-3">Riepilogo Calcoli Live</div>
                <div id="qe-live-summary"></div>
              </div>
            </div>

            <!-- Condizioni Contrattuali e Note Interne -->
            <div class="card card-compact card-mb-0">
              <div class="form-group">
                <label class="form-label" for="qe-conditions">Condizioni Contrattuali e di Pagamento (visibili nel PDF)</label>
                <textarea id="qe-conditions" class="form-textarea" rows="2">${esc(quote.conditions || '')}</textarea>
              </div>
              <div class="form-group form-group-last">
                <label class="form-label" for="qe-internal-notes">Note Interne (escluse dal PDF)</label>
                <textarea id="qe-internal-notes" class="form-textarea" rows="2" placeholder="Accordi verbali, dettagli riservati...">${esc(quote.internal_notes || '')}</textarea>
              </div>
            </div>
          </div>

          <div class="modal-footer modal-footer-split">
            <div class="cluster-sm">
              <button type="button" id="qe-print-preview-btn" class="btn btn-secondary">${icon('download', 14)} <span>Stampa PDF</span></button>
              <button type="button" id="qe-digital-preview-btn" class="btn btn-secondary">${icon('external', 14)} <span>PDF Digitale</span></button>
            </div>
            <div class="cluster-sm">
              <button type="button" class="btn btn-secondary" id="qe-cancel-btn">Annulla</button>
              <button type="submit" class="btn btn-primary" id="qe-save-btn">Salva Preventivo</button>
            </div>
          </div>
        </form>
      </div>
    </div>
  `;

  const div = document.createElement('div');
  div.innerHTML = modalHtml;
  modalContainer.appendChild(div);

  const overlay = div.querySelector('#quote-editor-overlay');
  const form = div.querySelector('#quote-editor-form');
  const itemsContainer = div.querySelector('#qe-items-container');
  const clientSelect = div.querySelector('#qe-client');
  const manualRecipientPane = div.querySelector('#qe-manual-recipient-pane');
  const autosaveIndicator = div.querySelector('#draft-autosave-indicator');

  clientSelect.addEventListener('change', () => {
    manualRecipientPane.hidden = Boolean(clientSelect.value);
    triggerAutosave();
  });

  function renderItemTotalHtml(item) {
    const itemTotal = calculateItemTotal(item);
    const grossVal = (Number(item.quantity) || 1) * (Number(item.unit_price) || 0);
    return `
      <span class="mono font-bold text-md ${item.is_freebie ? 'text-success' : 'text-primary'}">
        ${item.is_freebie ? 'Omaggio (0,00 €)' : formatCurrency(itemTotal)}
      </span>
      ${(!item.is_freebie && item.discount_percent > 0) ? `
        <div class="text-xs text-danger mono">Sconto ${item.discount_percent}% su ${formatCurrency(grossVal)}</div>
      ` : ''}
    `;
  }

  function renderItemsList() {
    itemsContainer.innerHTML = '';
    items.forEach((item, index) => {
      const itemEl = document.createElement('div');
      itemEl.className = 'quote-item-editor-card';

      itemEl.innerHTML = `
        <div class="row-between mb-2">
          <span class="font-semibold text-sm text-accent mono">Voce #${index + 1}</span>
          <div class="cluster-sm">
            <button type="button" class="btn btn-sm btn-secondary qe-duplicate-item" data-index="${index}" title="Duplica voce">
              Duplica
            </button>
            <button type="button" class="btn btn-sm btn-danger btn-icon qe-remove-item" data-index="${index}" title="Elimina voce" aria-label="Elimina voce">
              ${icon('close', 13)}
            </button>
          </div>
        </div>

        <div class="form-row">
          <div class="form-group flex-3">
            <label class="form-label">Descrizione *</label>
            <input type="text" class="form-input it-desc" data-index="${index}" value="${esc(item.description || '')}" required placeholder="Nome del servizio o prodotto" />
          </div>
          <div class="form-group flex-1">
            <label class="form-label">Q.tà</label>
            <input type="number" class="form-input mono it-qty" data-index="${index}" step="0.5" min="0.1" value="${item.quantity ?? 1}" />
          </div>
          <div class="form-group flex-1">
            <label class="form-label">U.M.</label>
            <input type="text" class="form-input it-unit" data-index="${index}" value="${esc(item.unit || 'pz')}" />
          </div>
          <div class="form-group flex-1">
            <label class="form-label">Prezzo Unit. (€)</label>
            <input type="number" class="form-input mono it-price" data-index="${index}" step="0.01" value="${item.unit_price ?? 0}" />
          </div>
          <div class="form-group flex-1">
            <label class="form-label">Sconto (%)</label>
            <input type="number" class="form-input mono it-discount" data-index="${index}" min="0" max="100" value="${item.discount_percent ?? 0}" />
          </div>
        </div>

        <div class="quote-item-total-bar">
          <label class="checkbox-label text-sm">
            <input type="checkbox" class="it-freebie" data-index="${index}" ${item.is_freebie ? 'checked' : ''} />
            <span>Voce omaggio</span>
          </label>
          <div class="text-right it-total-readout" data-total-index="${index}">
            ${renderItemTotalHtml(item)}
          </div>
        </div>

        <div class="form-row">
          <div class="form-group flex-1 form-group-last">
            <label class="form-label">Dettagli visibili nel PDF</label>
            <textarea class="form-textarea it-details" data-index="${index}" rows="1" placeholder="Specifiche tecniche visibili al cliente">${esc(item.visible_details || '')}</textarea>
          </div>
          <div class="form-group flex-1 form-group-last">
            <label class="form-label">Note interne (escluse dal PDF)</label>
            <textarea class="form-textarea it-notes" data-index="${index}" rows="1" placeholder="Appunti privati o fornitore">${esc(item.internal_notes || '')}</textarea>
          </div>
        </div>

        <div class="quote-attachments-bar">
          <div class="row-between mb-2">
            <span class="text-xs font-semibold text-tertiary">Allegati Tecnici / Mockup (${(item.images || []).length})</span>
            <label class="btn btn-sm btn-secondary row-click">
              ${icon('upload', 13)}
              <span>Aggiungi Allegato</span>
              <input type="file" class="it-img-upload sr-only" data-index="${index}" accept="image/jpeg,image/png,image/webp" multiple />
            </label>
          </div>

          <div class="it-images-gallery cluster-sm">
            ${(item.images || []).map((img, imgIdx) => `
              <div class="quote-thumb-card">
                <img src="${esc(img.file_url)}" alt="Allegato voce" />
                <input type="text" class="form-input quote-thumb-caption it-img-caption" data-item-idx="${index}" data-img-idx="${imgIdx}" value="${esc(img.caption || '')}" placeholder="Didascalia" />
                <button type="button" class="btn btn-sm btn-danger quote-thumb-del it-img-delete" data-item-idx="${index}" data-img-idx="${imgIdx}">Rimuovi</button>
              </div>
            `).join('')}
          </div>
        </div>
      `;

      itemsContainer.appendChild(itemEl);
    });

    attachItemsEvents();
    updateLiveSummary();
  }

  function refreshItemTotalInPlace(idx) {
    const readout = itemsContainer.querySelector(`[data-total-index="${idx}"]`);
    if (readout && items[idx]) {
      readout.innerHTML = renderItemTotalHtml(items[idx]);
    }
    updateLiveSummary();
    triggerAutosave();
  }

  function attachItemsEvents() {
    itemsContainer.querySelectorAll('.it-desc').forEach(el => {
      el.addEventListener('input', (e) => {
        items[e.target.dataset.index].description = e.target.value;
        triggerAutosave();
      });
    });
    itemsContainer.querySelectorAll('.it-qty').forEach(el => {
      el.addEventListener('input', (e) => {
        const idx = Number(e.target.dataset.index);
        items[idx].quantity = parseFloat(e.target.value) || 1;
        refreshItemTotalInPlace(idx);
      });
    });
    itemsContainer.querySelectorAll('.it-unit').forEach(el => {
      el.addEventListener('input', (e) => {
        items[e.target.dataset.index].unit = e.target.value;
        triggerAutosave();
      });
    });
    itemsContainer.querySelectorAll('.it-price').forEach(el => {
      el.addEventListener('input', (e) => {
        const idx = Number(e.target.dataset.index);
        items[idx].unit_price = parseFloat(e.target.value) || 0;
        refreshItemTotalInPlace(idx);
      });
    });
    itemsContainer.querySelectorAll('.it-discount').forEach(el => {
      el.addEventListener('input', (e) => {
        const idx = Number(e.target.dataset.index);
        items[idx].discount_percent = parseFloat(e.target.value) || 0;
        refreshItemTotalInPlace(idx);
      });
    });
    itemsContainer.querySelectorAll('.it-freebie').forEach(el => {
      el.addEventListener('change', (e) => {
        const idx = Number(e.target.dataset.index);
        items[idx].is_freebie = e.target.checked;
        refreshItemTotalInPlace(idx);
      });
    });
    itemsContainer.querySelectorAll('.it-details').forEach(el => {
      el.addEventListener('input', (e) => {
        items[e.target.dataset.index].visible_details = e.target.value;
        triggerAutosave();
      });
    });
    itemsContainer.querySelectorAll('.it-notes').forEach(el => {
      el.addEventListener('input', (e) => {
        items[e.target.dataset.index].internal_notes = e.target.value;
        triggerAutosave();
      });
    });

    // Duplica voce
    itemsContainer.querySelectorAll('.qe-duplicate-item').forEach(btn => {
      btn.addEventListener('click', (e) => {
        const idx = parseInt(e.currentTarget.dataset.index, 10);
        const source = items[idx];
        const clone = {
          ...source,
          id: generateId(),
          description: `${source.description} (Copia)`,
          images: (source.images || []).map(img => ({ ...img, id: generateId() })),
        };
        items.splice(idx + 1, 0, clone);
        renderItemsList();
        triggerAutosave();
      });
    });

    // Elimina voce
    itemsContainer.querySelectorAll('.qe-remove-item').forEach(btn => {
      btn.addEventListener('click', (e) => {
        const idx = parseInt(e.currentTarget.dataset.index, 10);
        if (items.length <= 1) {
          alert('Il preventivo deve contenere almeno una voce.');
          return;
        }
        items.splice(idx, 1);
        renderItemsList();
        triggerAutosave();
      });
    });

    // Caricamento immagini voce (JPG, PNG, WebP max 5MB)
    itemsContainer.querySelectorAll('.it-img-upload').forEach(input => {
      input.addEventListener('change', async (e) => {
        const idx = parseInt(e.target.dataset.index, 10);
        const files = Array.from(e.target.files);

        for (const file of files) {
          if (file.size > 5 * 1024 * 1024) {
            alert(`Il file ${file.name} supera il limite massimo di 5 MB.`);
            continue;
          }
          if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
            alert(`Formato non supportato per ${file.name}. Usa JPG, PNG o WebP.`);
            continue;
          }

          const reader = new FileReader();
          reader.onload = () => {
            if (!items[idx].images) items[idx].images = [];
            items[idx].images.push({
              id: generateId(),
              file_url: reader.result,
              caption: '',
              file_name: file.name,
              file_size: file.size,
            });
            renderItemsList();
            triggerAutosave();
          };
          reader.readAsDataURL(file);
        }
      });
    });

    itemsContainer.querySelectorAll('.it-img-caption').forEach(input => {
      input.addEventListener('input', (e) => {
        const itemIdx = e.target.dataset.itemIdx;
        const imgIdx = e.target.dataset.imgIdx;
        items[itemIdx].images[imgIdx].caption = e.target.value;
        triggerAutosave();
      });
    });

    itemsContainer.querySelectorAll('.it-img-delete').forEach(btn => {
      btn.addEventListener('click', (e) => {
        const itemIdx = e.target.dataset.itemIdx;
        const imgIdx = e.target.dataset.imgIdx;
        items[itemIdx].images.splice(imgIdx, 1);
        renderItemsList();
        triggerAutosave();
      });
    });
  }

  function updateLiveSummary() {
    const summaryContainer = div.querySelector('#qe-live-summary');
    const dummyQuote = collectFormData();
    const totals = calculateQuoteTotals(dummyQuote, items);

    summaryContainer.innerHTML = `
      <div class="stack-xs">
        <div class="row-between text-base">
          <span class="text-secondary">Subtotale voci:</span>
          <strong class="mono">${formatCurrency(totals.itemsSubtotal)}</strong>
        </div>
        ${dummyQuote.global_discount_percent > 0 ? `
          <div class="row-between text-base text-danger">
            <span>Sconto Globale (${dummyQuote.global_discount_percent}%):</span>
            <strong class="mono">-${formatCurrency(totals.globalDiscountAmount)}</strong>
          </div>
        ` : ''}
        ${totals.fiscalLevyAmount > 0 ? `
          <div class="row-between text-base">
            <span class="text-secondary">${esc(dummyQuote.fiscal_levy_name)} (${dummyQuote.fiscal_levy_percent}%):</span>
            <strong class="mono">+${formatCurrency(totals.fiscalLevyAmount)}</strong>
          </div>
        ` : ''}
        ${totals.vatAmount > 0 ? `
          <div class="row-between text-base">
            <span class="text-secondary">IVA (${dummyQuote.vat_percent}%):</span>
            <strong class="mono">+${formatCurrency(totals.vatAmount)}</strong>
          </div>
        ` : ''}
        <div class="quote-calc-total-row">
          <span>${totals.hasManualAgreedTotal ? 'Totale Concordato:' : 'Totale Calcolato:'}</span>
          <span class="mono">${formatCurrency(totals.agreedBaseTotal)}</span>
        </div>
      </div>
    `;
  }

  function collectFormData() {
    const agreedVal = div.querySelector('#qe-agreed-total').value;
    return {
      id: quoteId,
      quote_number: div.querySelector('#qe-number').value.trim(),
      title: div.querySelector('#qe-title').value.trim(),
      issue_date: div.querySelector('#qe-date').value,
      valid_until: div.querySelector('#qe-valid').value || null,
      client_id: clientSelect.value || null,
      recipient_manual: {
        company_name: div.querySelector('#qe-m-company').value.trim(),
        first_name: div.querySelector('#qe-m-name').value.trim(),
        city: div.querySelector('#qe-m-city').value.trim(),
        vat_number: div.querySelector('#qe-m-vat').value.trim(),
      },
      status: div.querySelector('#qe-status').value,
      show_total_in_pdf: div.querySelector('#qe-show-total-pdf').checked,
      global_discount_percent: parseFloat(div.querySelector('#qe-global-discount').value) || 0,
      agreed_total: agreedVal !== '' ? parseFloat(agreedVal) : null,
      fiscal_levy_enabled: div.querySelector('#qe-levy-enabled').checked,
      fiscal_levy_name: div.querySelector('#qe-levy-name').value.trim(),
      fiscal_levy_percent: parseFloat(div.querySelector('#qe-levy-percent').value) || 0,
      vat_enabled: div.querySelector('#qe-vat-enabled').checked,
      vat_percent: parseFloat(div.querySelector('#qe-vat-percent').value) || 0,
      conditions: div.querySelector('#qe-conditions').value.trim(),
      internal_notes: div.querySelector('#qe-internal-notes').value.trim(),
      work_status: quote.work_status || 'Da iniziare',
    };
  }

  let autosaveTimeout = null;
  function triggerAutosave() {
    if (autosaveIndicator) autosaveIndicator.textContent = 'Salvataggio bozza...';
    clearTimeout(autosaveTimeout);
    autosaveTimeout = setTimeout(async () => {
      const currentQuoteData = collectFormData();
      await saveQuoteDraft(draftKey, { quote: currentQuoteData, items });
      if (autosaveIndicator) {
        autosaveIndicator.textContent = `Bozza salvata ${new Date().toLocaleTimeString()}`;
        autosaveIndicator.className = 'badge badge-green mono';
      }
    }, 600);
  }

  div.querySelectorAll('#qe-global-discount, #qe-agreed-total, #qe-levy-enabled, #qe-levy-name, #qe-levy-percent, #qe-vat-enabled, #qe-vat-percent, #qe-show-total-pdf').forEach(el => {
    el.addEventListener('input', () => {
      updateLiveSummary();
      triggerAutosave();
    });
    el.addEventListener('change', () => {
      updateLiveSummary();
      triggerAutosave();
    });
  });

  div.querySelector('#qe-add-item-btn').addEventListener('click', () => {
    items.push({
      id: generateId(),
      description: 'Nuova voce',
      quantity: 1,
      unit: 'pz',
      unit_price: 0,
      discount_percent: 0,
      is_freebie: false,
      visible_details: '',
      internal_notes: '',
      images: [],
    });
    renderItemsList();
    triggerAutosave();
  });

  div.querySelector('#discard-draft-btn')?.addEventListener('click', async () => {
    if (confirm('Vuoi davvero scartare la bozza locale e ripristinare i dati originali?')) {
      await deleteQuoteDraft(draftKey);
      div.remove();
      rerenderAfterQuoteChange(parentContainer, router);
    }
  });

  const closeModal = () => div.remove();
  div.querySelector('#close-quote-editor-btn').addEventListener('click', closeModal);
  div.querySelector('#qe-cancel-btn').addEventListener('click', closeModal);

  let mouseDownOnBackdrop = false;
  overlay.addEventListener('mousedown', (e) => {
    mouseDownOnBackdrop = (e.target === overlay);
  });
  overlay.addEventListener('mouseup', (e) => {
    if (mouseDownOnBackdrop && e.target === overlay) closeModal();
    mouseDownOnBackdrop = false;
  });

  div.querySelector('#qe-print-preview-btn').addEventListener('click', () => {
    const qData = collectFormData();
    const cl = qData.client_id ? store.getById('clients', qData.client_id) : null;
    openPdfPrintWindow({ quote: qData, items, extraServices: [], client: cl, mode: 'stampa' });
  });

  div.querySelector('#qe-digital-preview-btn').addEventListener('click', () => {
    const qData = collectFormData();
    const cl = qData.client_id ? store.getById('clients', qData.client_id) : null;
    openPdfPrintWindow({ quote: qData, items, extraServices: [], client: cl, mode: 'digitale' });
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const finalQuoteData = collectFormData();
    if (!finalQuoteData.quote_number || !finalQuoteData.title) {
      alert('Compila il numero e il titolo del preventivo.');
      return;
    }

    if (finalQuoteData.agreed_total === null || isNaN(finalQuoteData.agreed_total)) {
      const computed = calculateQuoteTotals(finalQuoteData, items);
      finalQuoteData.agreed_total = computed.computedMathematicalTotal;
    }

    try {
      store.saveFullQuote({
        quote: finalQuoteData,
        items,
        extraServices: initialData?.extraServices || [],
      });

      await deleteQuoteDraft(draftKey);
      closeModal();
      rerenderAfterQuoteChange(parentContainer, router);
    } catch (err) {
      alert('Errore durante il salvataggio. La bozza locale è stata preservata.');
      console.error(err);
    }
  });

  renderItemsList();
}
