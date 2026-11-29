// src/modules/quote-manager.js
// Pannello "Gestisci" Preventivo: Servizi Extra, Pagamenti, Stato Lavoro, Consegna e To-do collegati

import { store } from '../services/store.js';
import { formatCurrency, formatDate } from '../utils/formatters.js';
import { calculateQuoteTotals, calculatePaymentBalance } from '../utils/calculations.js';
import { generateId } from '../utils/id.js';
import { openTodoModal } from './todos.js';
import { icon } from '../utils/icons.js';

const esc = (v) => String(v ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');

export function openQuoteManagerModal(quoteId, parentContainer, router, onUpdated) {
  const modalContainer = parentContainer.querySelector('#quotes-modal-container') || document.body;
  const quoteDetails = store.getQuoteWithDetails(quoteId);
  if (!quoteDetails || !quoteDetails.quote) return;

  const { quote, items, extraServices, payments, client } = quoteDetails;
  const linkedTodos = store.getAll('todos').filter(t => t.quote_id === quoteId);

  const quoteTotals = calculateQuoteTotals(quote, items, extraServices);
  const paymentBalance = calculatePaymentBalance(quoteTotals.finalEffectiveTotal, payments);

  const clientName = client
    ? (client.company_name || `${client.first_name || ''} ${client.last_name || ''}`.trim())
    : (quote.recipient_manual?.company_name || `${quote.recipient_manual?.first_name || ''} ${quote.recipient_manual?.last_name || ''}`.trim() || 'Destinatario');

  const modalHtml = `
    <div class="modal-overlay" id="quote-manager-overlay">
      <div class="modal-dialog modal-lg">
        <div class="modal-header">
          <div>
            <div class="modal-title">Gestisci Preventivo <span class="mono text-accent">N. ${esc(quote.quote_number)}</span></div>
            <div class="modal-subtitle">${esc(quote.title)} • Cliente: <strong class="text-secondary">${esc(clientName)}</strong></div>
          </div>
          <button type="button" class="btn btn-sm btn-secondary btn-icon" id="close-quote-mgr-btn" aria-label="Chiudi">${icon('close', 14)}</button>
        </div>

        <div class="modal-body">
          <!-- Schede Sintesi Economica -->
          <div class="kpi-grid">
            <div class="kpi-card kpi-card-subtle">
              <div class="kpi-label">Concordato Base</div>
              <div class="kpi-value kpi-value-sm">${formatCurrency(quoteTotals.agreedBaseTotal)}</div>
            </div>

            <div class="kpi-card kpi-card-subtle">
              <div class="kpi-label">Extra Approvati</div>
              <div class="kpi-value kpi-value-sm accent">+${formatCurrency(quoteTotals.extraApprovedTotal)}</div>
              ${quoteTotals.extraProposedTotal > 0 ? `<div class="kpi-sub text-warning mono">${formatCurrency(quoteTotals.extraProposedTotal)} proposti</div>` : ''}
            </div>

            <div class="kpi-card kpi-card-subtle">
              <div class="kpi-label">Totale Effettivo</div>
              <div class="kpi-value kpi-value-sm">${formatCurrency(quoteTotals.finalEffectiveTotal)}</div>
            </div>

            <div class="kpi-card kpi-card-subtle">
              <div class="kpi-label">Incassato Reale</div>
              <div class="kpi-value kpi-value-sm positive">${formatCurrency(paymentBalance.collectedAmount)}</div>
            </div>

            <div class="kpi-card kpi-card-subtle">
              <div class="kpi-label">Residuo</div>
              <div class="kpi-value kpi-value-sm ${paymentBalance.residualAmount > 0 ? 'negative' : ''}">
                ${formatCurrency(paymentBalance.residualAmount)}
              </div>
            </div>
          </div>

          <!-- Stato Lavoro e Consegna Prevista -->
          <div class="card card-compact">
            <div class="card-title mb-3">Avanzamento e Consegna Lavoro</div>
            <div class="form-row row-center">
              <div class="form-group flex-1 form-group-last">
                <label class="form-label" for="qm-work-status">Stato del Lavoro</label>
                <select id="qm-work-status" class="form-select">
                  <option value="Da iniziare" ${quote.work_status === 'Da iniziare' ? 'selected' : ''}>Da iniziare</option>
                  <option value="In lavorazione" ${quote.work_status === 'In lavorazione' ? 'selected' : ''}>In lavorazione</option>
                  <option value="In revisione" ${quote.work_status === 'In revisione' ? 'selected' : ''}>In revisione cliente</option>
                  <option value="Completato" ${quote.work_status === 'Completato' ? 'selected' : ''}>Completato</option>
                  <option value="Consegnato" ${quote.work_status === 'Consegnato' ? 'selected' : ''}>Consegnato</option>
                </select>
              </div>

              <div class="form-group flex-1 form-group-last">
                <label class="form-label" for="qm-expected-delivery">Consegna Prevista</label>
                <input type="date" id="qm-expected-delivery" class="form-input mono" value="${esc(quote.expected_delivery || '')}" />
              </div>

              <div class="mt-3">
                <button type="button" id="qm-save-status-btn" class="btn btn-secondary">Aggiorna Stato</button>
              </div>
            </div>
          </div>

          <!-- Sezione Pagamenti Registrati e Acconti -->
          <div class="card card-compact">
            <div class="card-header">
              <div class="card-title">Piano Pagamenti & Acconti</div>
              <button type="button" id="qm-add-payment-btn" class="btn btn-sm btn-primary">${icon('plus', 13)} <span>Registra Pagamento</span></button>
            </div>

            <div id="qm-payment-form-pane" class="surface-box mb-3" hidden>
              <div id="p-form-title" class="font-semibold text-base mb-2">Nuovo Movimento Pagamento</div>
              <div class="form-row">
                <div class="form-group flex-1">
                  <label class="form-label" for="p-type">Tipo Movimento *</label>
                  <select id="p-type" class="form-select">
                    <option value="acconto">Acconto</option>
                    <option value="saldo">Saldo</option>
                    <option value="extra">Extra / Integrazione</option>
                    <option value="rimborso">Rimborso (diminuisce incassato)</option>
                    <option value="altro">Altro</option>
                  </select>
                </div>
                <div class="form-group flex-1">
                  <label class="form-label" for="p-amount">Importo (€) *</label>
                  <input type="number" id="p-amount" class="form-input mono" step="0.01" placeholder="0.00" required />
                </div>
                <div class="form-group flex-1">
                  <label class="form-label" for="p-status">Stato Pagamento</label>
                  <select id="p-status" class="form-select">
                    <option value="incassato">Incassato (Effettivo)</option>
                    <option value="previsto">Previsto (Non aumenta incassato)</option>
                    <option value="annullato">Annullato</option>
                  </select>
                </div>
              </div>

              <div class="form-row">
                <div class="form-group flex-1">
                  <label class="form-label" for="p-date">Data Effettiva / Prevista</label>
                  <input type="date" id="p-date" class="form-input mono" value="${new Date().toISOString().split('T')[0]}" />
                </div>
                <div class="form-group flex-1">
                  <label class="form-label" for="p-method">Metodo di Pagamento</label>
                  <select id="p-method" class="form-select">
                    <option value="Bonifico">Bonifico Bancario</option>
                    <option value="Carta / POS">Carta / POS</option>
                    <option value="Contanti">Contanti</option>
                    <option value="PayPal / Stripe">PayPal / Stripe</option>
                    <option value="Altro">Altro</option>
                  </select>
                </div>
                <div class="form-group flex-1">
                  <label class="form-label" for="p-ref">Rif. Operazione / CRO</label>
                  <input type="text" id="p-ref" class="form-input mono" placeholder="TRN / CRO / ID Transazione" />
                </div>
              </div>

              <div class="form-group">
                <label class="form-label" for="p-notes">Note Pagamento</label>
                <input type="text" id="p-notes" class="form-input" placeholder="Dettagli ricevuta o note..." />
              </div>

              <div class="row-end">
                <button type="button" id="p-cancel-btn" class="btn btn-sm btn-secondary">Annulla</button>
                <button type="button" id="p-save-btn" class="btn btn-sm btn-primary">Salva Pagamento</button>
              </div>
            </div>

            ${payments.length === 0 ? `
              <div class="empty-state empty-state-compact">
                Nessun pagamento o acconto ancora registrato per questo preventivo.
              </div>
            ` : `
              <div class="stack-sm">
                ${payments.map(p => {
                  const isCollected = p.status === 'incassato';
                  const isRefund = p.type === 'rimborso';
                  return `
                    <div class="list-row">
                      <div class="min-w-0 flex-1">
                        <div class="cluster-sm">
                          <span class="font-semibold text-sm ${isRefund ? 'text-danger' : 'text-primary'}">
                            ${esc(isRefund ? 'Rimborso' : p.type)}
                          </span>
                          <span class="badge ${isCollected ? 'badge-green' : 'badge-yellow'}">${esc(p.status)}</span>
                          ${p.method ? `<span class="text-xs text-tertiary">via ${esc(p.method)}</span>` : ''}
                        </div>
                        <div class="text-xs text-tertiary mt-1">
                          Data: <span class="mono">${formatDate(p.payment_date || p.due_date)}</span>
                          ${p.reference_number ? ` • Rif: <span class="mono">${esc(p.reference_number)}</span>` : ''}
                          ${p.notes ? ` • ${esc(p.notes)}` : ''}
                        </div>
                      </div>

                      <div class="cluster-md">
                        <span class="mono font-bold text-md ${isRefund ? 'text-danger' : (isCollected ? 'text-success' : 'text-tertiary')}">
                          ${isRefund ? '-' : ''}${formatCurrency(p.amount)}
                        </span>
                        <div class="row-actions">
                          <button type="button" class="btn btn-sm btn-secondary btn-icon qm-edit-payment-btn" data-id="${esc(p.id)}" title="Modifica pagamento" aria-label="Modifica pagamento">${icon('edit', 13)}</button>
                          <button type="button" class="btn btn-sm btn-danger btn-icon qm-delete-payment-btn" data-id="${esc(p.id)}" title="Elimina pagamento" aria-label="Elimina pagamento">${icon('trash', 13)}</button>
                        </div>
                      </div>
                    </div>
                  `;
                }).join('')}
              </div>
            `}
          </div>

          <!-- Sezione Servizi Aggiuntivi (Extra) -->
          <div class="card card-compact">
            <div class="card-header">
              <div>
                <div class="card-title">Servizi Aggiuntivi / Extra</div>
                <div class="text-xs text-tertiary mt-1">Gli extra proposti non aumentano il totale; quelli approvati aggiornano totale e residuo.</div>
              </div>
              <button type="button" id="qm-add-extra-btn" class="btn btn-sm btn-primary">${icon('plus', 13)} <span>Proponi Extra</span></button>
            </div>

            <div id="qm-extra-form-pane" class="surface-box mb-3" hidden>
              <div class="form-row">
                <div class="form-group flex-3">
                  <label class="form-label" for="extra-desc">Descrizione Servizio Extra *</label>
                  <input type="text" id="extra-desc" class="form-input" placeholder="es. Sviluppo modulo extra, integrazione API..." />
                </div>
                <div class="form-group flex-1">
                  <label class="form-label" for="extra-amt">Importo (€) *</label>
                  <input type="number" id="extra-amt" class="form-input mono" step="0.01" placeholder="0.00" />
                </div>
                <div class="form-group flex-1">
                  <label class="form-label" for="extra-status">Stato Iniziale</label>
                  <select id="extra-status" class="form-select">
                    <option value="proposto">Proposto (In attesa)</option>
                    <option value="approvato">Approvato (Aggiorna totale)</option>
                  </select>
                </div>
              </div>

              <div class="row-end">
                <button type="button" id="extra-cancel-btn" class="btn btn-sm btn-secondary">Annulla</button>
                <button type="button" id="extra-save-btn" class="btn btn-sm btn-primary">Aggiungi Extra</button>
              </div>
            </div>

            ${extraServices.length === 0 ? `
              <div class="empty-state empty-state-compact">
                Nessun servizio aggiuntivo proposto.
              </div>
            ` : `
              <div class="stack-sm">
                ${extraServices.map(es => `
                  <div class="list-row">
                    <div class="min-w-0 flex-1">
                      <div class="font-semibold text-base text-primary">${esc(es.description)}</div>
                      <div class="text-xs text-tertiary mt-1">
                        Proposto il: <span class="mono">${formatDate(es.proposed_at)}</span>
                        ${es.approved_at ? ` • Approvato il: <span class="mono">${formatDate(es.approved_at)}</span>` : ''}
                      </div>
                    </div>

                    <div class="cluster-md">
                      <span class="mono font-bold text-md">${formatCurrency(es.amount)}</span>
                      <select class="form-select w-auto qm-extra-status-select" data-id="${esc(es.id)}" aria-label="Stato extra">
                        <option value="proposto" ${es.status === 'proposto' ? 'selected' : ''}>Proposto</option>
                        <option value="approvato" ${es.status === 'approvato' ? 'selected' : ''}>Approvato</option>
                        <option value="rifiutato" ${es.status === 'rifiutato' ? 'selected' : ''}>Rifiutato</option>
                      </select>
                      <button type="button" class="btn btn-sm btn-danger btn-icon qm-delete-extra-btn" data-id="${esc(es.id)}" title="Elimina extra" aria-label="Elimina extra">${icon('close', 13)}</button>
                    </div>
                  </div>
                `).join('')}
              </div>
            `}
          </div>

          <!-- Sezione To-do Collegati -->
          <div class="card card-compact card-mb-0">
            <div class="card-header">
              <div class="card-title">
                <span>To-do Collegati al Preventivo</span>
                <span class="badge badge-gray mono">${linkedTodos.length}</span>
              </div>
              <button type="button" id="qm-add-todo-btn" class="btn btn-sm btn-secondary">${icon('plus', 13)} <span>Nuovo To-do</span></button>
            </div>

            ${linkedTodos.length === 0 ? `
              <div class="empty-state empty-state-compact">
                Nessun to-do operativo collegato a questo preventivo.
              </div>
            ` : `
              <div class="stack-sm">
                ${linkedTodos.map(t => `
                  <div class="list-row ${t.is_completed ? 'list-row-completed' : 'list-row-subtle'}">
                    <div class="cluster-md min-w-0 flex-1">
                      <input type="checkbox" class="qm-todo-check" data-id="${esc(t.id)}" ${t.is_completed ? 'checked' : ''} title="${t.is_completed ? 'Riapri' : 'Segna come fatto'}" />
                      <div class="font-medium text-base flex-1 min-w-0 ${t.is_completed ? 'line-through' : ''}">
                        ${esc(t.title)}
                      </div>
                    </div>
                    <div class="row-actions">
                      <span class="badge ${t.is_completed ? 'badge-green' : 'badge-gray'}">${t.is_completed ? 'Fatto' : 'Da fare'}</span>
                      <button type="button" class="btn btn-sm btn-secondary btn-icon qm-edit-todo-btn" data-id="${esc(t.id)}" title="Modifica to-do" aria-label="Modifica to-do">${icon('edit', 13)}</button>
                    </div>
                  </div>
                `).join('')}
              </div>
            `}
          </div>
        </div>

        <div class="modal-footer">
          <button type="button" class="btn btn-secondary" id="qm-close-bottom-btn">Chiudi</button>
        </div>
      </div>
    </div>
  `;

  const div = document.createElement('div');
  div.innerHTML = modalHtml;
  modalContainer.appendChild(div);

  const overlay = div.querySelector('#quote-manager-overlay');
  const closeModal = () => {
    div.remove();
    if (onUpdated) onUpdated();
  };

  div.querySelector('#close-quote-mgr-btn').addEventListener('click', closeModal);
  div.querySelector('#qm-close-bottom-btn').addEventListener('click', closeModal);

  let mouseDownOnBackdrop = false;
  overlay.addEventListener('mousedown', (e) => {
    mouseDownOnBackdrop = (e.target === overlay);
  });
  overlay.addEventListener('mouseup', (e) => {
    if (mouseDownOnBackdrop && e.target === overlay) closeModal();
    mouseDownOnBackdrop = false;
  });

  const reopen = () => {
    div.remove();
    openQuoteManagerModal(quoteId, parentContainer, router, onUpdated);
  };

  div.querySelector('#qm-save-status-btn').addEventListener('click', () => {
    const work_status = div.querySelector('#qm-work-status').value;
    const expected_delivery = div.querySelector('#qm-expected-delivery').value || null;
    store.update('quotes', quoteId, { work_status, expected_delivery });
    reopen();
  });

  const payFormPane = div.querySelector('#qm-payment-form-pane');
  let editingPaymentId = null;

  div.querySelector('#qm-add-payment-btn').addEventListener('click', () => {
    editingPaymentId = null;
    div.querySelector('#p-form-title').textContent = 'Nuovo Movimento Pagamento';
    div.querySelector('#p-save-btn').textContent = 'Salva Pagamento';
    payFormPane.hidden = false;
  });
  div.querySelectorAll('.qm-edit-payment-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const p = payments.find(x => x.id === btn.getAttribute('data-id'));
      if (!p) return;
      editingPaymentId = p.id;
      div.querySelector('#p-form-title').textContent = 'Modifica Pagamento';
      div.querySelector('#p-save-btn').textContent = 'Salva Modifiche';
      div.querySelector('#p-type').value = p.type || 'acconto';
      div.querySelector('#p-amount').value = p.amount ?? '';
      div.querySelector('#p-status').value = p.status || 'incassato';
      div.querySelector('#p-date').value = String(p.payment_date || p.due_date || '').slice(0, 10);
      div.querySelector('#p-method').value = p.method || 'Bonifico';
      div.querySelector('#p-ref').value = p.reference_number || '';
      div.querySelector('#p-notes').value = p.notes || '';
      payFormPane.hidden = false;
      payFormPane.scrollIntoView({ behavior: 'auto', block: 'nearest' });
    });
  });

  div.querySelectorAll('.qm-todo-check').forEach(cb => {
    cb.addEventListener('change', () => {
      store.update('todos', cb.getAttribute('data-id'), {
        is_completed: cb.checked,
        completed_at: cb.checked ? new Date().toISOString() : null,
      });
      reopen();
    });
  });
  div.querySelectorAll('.qm-edit-todo-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const todo = store.getById('todos', btn.getAttribute('data-id'));
      if (!todo) return;
      div.remove();
      openTodoModal(todo, parentContainer, router);
    });
  });
  div.querySelector('#p-cancel-btn').addEventListener('click', () => {
    payFormPane.hidden = true;
  });

  div.querySelector('#p-save-btn').addEventListener('click', () => {
    const amt = parseFloat(div.querySelector('#p-amount').value);
    if (!amt || amt <= 0) {
      alert('Inserisci un importo valido.');
      return;
    }

    const type = div.querySelector('#p-type').value;
    const status = div.querySelector('#p-status').value;
    const dateVal = div.querySelector('#p-date').value;

    const paymentPayload = {
      quote_id: quoteId,
      client_id: quote.client_id || null,
      type,
      amount: amt,
      status,
      due_date: dateVal,
      payment_date: status === 'incassato' ? dateVal : null,
      method: div.querySelector('#p-method').value,
      reference_number: div.querySelector('#p-ref').value.trim(),
      notes: div.querySelector('#p-notes').value.trim(),
    };
    if (editingPaymentId) store.update('payments', editingPaymentId, paymentPayload);
    else store.create('payments', paymentPayload);

    reopen();
  });

  div.querySelectorAll('.qm-delete-payment-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const pid = btn.getAttribute('data-id');
      if (confirm('Eliminare questo pagamento?')) {
        store.permanentDelete('payments', pid);
        reopen();
      }
    });
  });

  const extraFormPane = div.querySelector('#qm-extra-form-pane');
  div.querySelector('#qm-add-extra-btn').addEventListener('click', () => {
    extraFormPane.hidden = false;
  });
  div.querySelector('#extra-cancel-btn').addEventListener('click', () => {
    extraFormPane.hidden = true;
  });

  div.querySelector('#extra-save-btn').addEventListener('click', () => {
    const desc = div.querySelector('#extra-desc').value.trim();
    const amt = parseFloat(div.querySelector('#extra-amt').value);
    if (!desc || !amt || amt <= 0) {
      alert('Compila descrizione e importo del servizio extra.');
      return;
    }

    const status = div.querySelector('#extra-status').value;
    const extraServicesList = store.data.quote_extra_services || [];
    extraServicesList.push({
      id: generateId(),
      quote_id: quoteId,
      description: desc,
      amount: amt,
      status,
      proposed_at: new Date().toISOString().split('T')[0],
      approved_at: status === 'approvato' ? new Date().toISOString().split('T')[0] : null,
    });
    store.save();
    reopen();
  });

  div.querySelectorAll('.qm-extra-status-select').forEach(sel => {
    sel.addEventListener('change', (e) => {
      const extraId = e.target.getAttribute('data-id');
      const newStatus = e.target.value;
      const extra = (store.data.quote_extra_services || []).find(es => es.id === extraId);
      if (extra) {
        extra.status = newStatus;
        extra.approved_at = newStatus === 'approvato' ? new Date().toISOString().split('T')[0] : null;
        store.save();
        reopen();
      }
    });
  });

  div.querySelectorAll('.qm-delete-extra-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const extraId = btn.getAttribute('data-id');
      store.data.quote_extra_services = (store.data.quote_extra_services || []).filter(es => es.id !== extraId);
      store.save();
      reopen();
    });
  });

  div.querySelector('#qm-add-todo-btn').addEventListener('click', () => {
    const title = prompt('Titolo della nuova attività operativa per questo lavoro:');
    if (title && title.trim()) {
      store.create('todos', {
        title: title.trim(),
        quote_id: quoteId,
        client_id: quote.client_id || null,
        compensation_mode: 'included_in_quote',
        priority: 'media',
        is_completed: false,
        source: 'manual',
      });
      reopen();
    }
  });
}
