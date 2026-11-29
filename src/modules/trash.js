// src/modules/trash.js
// Sezione Cestino: Visualizzazione elementi eliminati, ripristino ed eliminazione definitiva

import { store } from '../services/store.js';
import { formatDateTime, escapeHtml } from '../utils/formatters.js';
import { icon } from '../utils/icons.js';

export function renderTrash(container, router) {
  const trashItems = store.getAllTrash();

  const collectionLabels = {
    clients: 'Cliente',
    quotes: 'Preventivo',
    todos: 'To-do',
    appointments: 'Appuntamento / Shooting',
    expenses: 'Spesa',
    finance_transactions: 'Transazione Finanziaria',
    trading_items: 'Articolo Compravendita',
    services_catalog: 'Servizio Catalogo',
    payments: 'Pagamento',
    brain_memories: 'Nota Second Brain',
  };

  container.innerHTML = `
    <div class="card filter-bar-card">
      <div class="row-between">
        <div>
          <div class="card-title">
            ${icon('trash', 16)}
            <span>Cestino</span>
            <span class="badge badge-gray mono">${trashItems.length}</span>
          </div>
          <div class="text-xs text-tertiary mt-1">
            Gli elementi eliminati rimangono qui e possono essere ripristinati in qualsiasi momento.
          </div>
        </div>

        ${trashItems.length > 0 ? `
          <button type="button" id="empty-trash-btn" class="btn btn-danger">
            ${icon('trash', 14)}
            <span>Svuota Cestino Definitivamente</span>
          </button>
        ` : ''}
      </div>
    </div>

    ${trashItems.length === 0 ? `
      <div class="card empty-state">
        Il cestino è vuoto.
      </div>
    ` : `
      <div class="card card-flush">
        <div class="data-table-wrapper">
          <table class="data-table mobile-cards-table">
            <thead>
              <tr>
                <th>Tipo Elemento</th>
                <th>Descrizione / Titolo</th>
                <th>Data Eliminazione</th>
                <th class="col-right">Azioni</th>
              </tr>
            </thead>
            <tbody>
              ${trashItems.map(item => {
                const typeLabel = collectionLabels[item.collection] || item.collection;
                const title = item.title || item.name || item.description || item.company_name || `${item.first_name || ''} ${item.last_name || ''}`.trim() || 'Elemento';

                return `
                  <tr>
                    <td data-label="Tipo"><span class="badge badge-gray">${escapeHtml(typeLabel)}</span></td>
                    <td data-label="Descrizione" class="font-semibold">${escapeHtml(title)}</td>
                    <td data-label="Eliminato il" class="mono text-secondary">${formatDateTime(item.deleted_at)}</td>
                    <td data-label="Azioni" class="col-actions">
                      <div class="row-actions row-actions-end">
                        <button type="button" class="btn btn-sm btn-primary restore-trash-btn" data-col="${escapeHtml(item.collection)}" data-id="${escapeHtml(item.id)}">
                          Ripristina
                        </button>
                        <button type="button" class="btn btn-sm btn-danger perm-delete-btn" data-col="${escapeHtml(item.collection)}" data-id="${escapeHtml(item.id)}">
                          Elimina Definitivamente
                        </button>
                      </div>
                    </td>
                  </tr>
                `;
              }).join('')}
            </tbody>
          </table>
        </div>
      </div>
    `}
  `;

  container.querySelector('#empty-trash-btn')?.addEventListener('click', () => {
    if (confirm('Sei sicuro di voler eliminare DEFINITIVAMENTE tutti gli elementi nel cestino? Questa operazione non può essere annullata.')) {
      store.emptyTrash();
      renderTrash(container, router);
    }
  });

  container.querySelectorAll('.restore-trash-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const col = btn.getAttribute('data-col');
      const id = btn.getAttribute('data-id');
      store.restoreFromTrash(col, id);
      renderTrash(container, router);
    });
  });

  container.querySelectorAll('.perm-delete-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const col = btn.getAttribute('data-col');
      const id = btn.getAttribute('data-id');
      if (confirm('Eliminare definitivamente questo record?')) {
        store.permanentDelete(col, id);
        renderTrash(container, router);
      }
    });
  });
}
