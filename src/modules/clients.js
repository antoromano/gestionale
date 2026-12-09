// src/modules/clients.js
// Gestione Anagrafica Clienti e Scheda Cliente Master-Detail (macOS Native Productivity Craft)

import { store } from '../services/store.js';
import { formatCurrency, formatDate, formatDateTime, formatMonthYear } from '../utils/formatters.js';
import { openTodoModal } from './todos.js';
import { openAppointmentModal } from './calendar.js';
import { openQuoteEditorModal, openPdfChoiceModal } from './quotes.js';
import { openQuoteManagerModal } from './quote-manager.js';
import { showToastWithAction } from '../utils/toast.js';
import { renderAppleMenu, closeAppleMenus } from '../utils/apple-menu.js';
import { icon } from '../utils/icons.js';

let activeClientId = null;
let clientSearchQuery = '';
let clientTypeFilter = 'all'; // 'all' | 'company' | 'person'
let clientSortBy = 'name'; // 'name' | 'recent'
let clientSelectMode = false;
const selectedClientIds = new Set();
let activeClientTab = 'all'; // 'all' | 'todos' | 'tech' | 'billing' | 'events'

const esc = (v) => String(v ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');

export function renderClients(container, router) {
  if (activeClientId) {
    renderClientProfile(container, activeClientId, router);
    return;
  }

  router?.setBack?.(null);
  const clients = store.getAll('clients');

  // Preserve search focus across live keystrokes
  const activeEl = document.activeElement;
  const restoreSearchFocus = activeEl?.id === 'clients-search-input';
  const selStart = restoreSearchFocus ? activeEl.selectionStart : null;
  const selEnd = restoreSearchFocus ? activeEl.selectionEnd : null;

  const filtered = clients.filter(c => {
    if (clientTypeFilter !== 'all' && c.type !== clientTypeFilter) return false;
    if (!clientSearchQuery) return true;
    const q = clientSearchQuery.toLowerCase();
    const nameMatch = `${c.first_name || ''} ${c.last_name || ''}`.toLowerCase().includes(q);
    const companyMatch = (c.company_name || '').toLowerCase().includes(q);
    const vatMatch = (c.vat_number || '').toLowerCase().includes(q);
    const emailMatch = (c.email || '').toLowerCase().includes(q);
    return nameMatch || companyMatch || vatMatch || emailMatch;
  }).sort((a, b) => {
    if (clientSortBy === 'recent') return String(b.updated_at || b.created_at || '').localeCompare(String(a.updated_at || a.created_at || ''));
    const na = a.company_name || `${a.first_name || ''} ${a.last_name || ''}`.trim();
    const nb = b.company_name || `${b.first_name || ''} ${b.last_name || ''}`.trim();
    return na.localeCompare(nb);
  });

  const visibleIds = new Set(filtered.map(c => c.id));
  for (const id of [...selectedClientIds]) {
    if (!visibleIds.has(id)) selectedClientIds.delete(id);
  }
  const activeFilters = (clientTypeFilter !== 'all' ? 1 : 0) + (clientSortBy !== 'name' ? 1 : 0);

  const filterMenu = renderAppleMenu({
    label: 'Filtra & Ordina',
    badge: activeFilters || '',
    bodyHtml: `
      <div class="apple-menu-section">Tipologia</div>
      <select id="clients-type-filter" class="form-select">
        <option value="all" ${clientTypeFilter === 'all' ? 'selected' : ''}>Tutti (Aziende e Privati)</option>
        <option value="company" ${clientTypeFilter === 'company' ? 'selected' : ''}>Solo Aziende</option>
        <option value="person" ${clientTypeFilter === 'person' ? 'selected' : ''}>Solo Privati</option>
      </select>
      <div class="apple-menu-sep"></div>
      <div class="apple-menu-section">Ordina per</div>
      <select id="clients-sort-select" class="form-select">
        <option value="name" ${clientSortBy === 'name' ? 'selected' : ''}>Nome (A → Z)</option>
        <option value="recent" ${clientSortBy === 'recent' ? 'selected' : ''}>Più recenti</option>
      </select>
      ${activeFilters ? '<button type="button" class="apple-menu-item" id="clients-reset-filters">Ripristina filtri</button>' : ''}
    `,
  });

  const actionsMenu = renderAppleMenu({
    label: 'Azioni',
    bodyHtml: `
      <button type="button" class="apple-menu-item" id="clients-toggle-select">
        <span>${clientSelectMode ? 'Esci da selezione multipla' : 'Selezione multipla'}</span>
      </button>
    `,
  });

  container.innerHTML = `
    <div class="card filter-bar-card">
      <div class="filter-toolbar">
        <div class="filter-toolbar-left">
          <input
            type="search"
            id="clients-search-input"
            class="form-input max-w-search"
            placeholder="Cerca per nome, azienda, P.IVA, email..."
            value="${esc(clientSearchQuery)}"
            aria-label="Cerca clienti"
          />
          <span class="text-xs text-tertiary mono">${filtered.length} ${filtered.length === 1 ? 'cliente' : 'clienti'}</span>
        </div>
        <div class="filter-toolbar-right cluster-sm">
          ${filterMenu}
          ${actionsMenu}
          <button type="button" id="new-client-btn" class="btn btn-primary">
            ${icon('plus', 14)}
            <span>Nuovo Cliente</span>
          </button>
        </div>
      </div>
    </div>

    ${clientSelectMode ? `
      <div class="card card-compact row-between mb-3" style="background:var(--surface-subtle, #f5f5f7);">
        <div class="cluster-sm">
          <button type="button" class="btn btn-sm btn-secondary" id="clients-sel-all">
            ${selectedClientIds.size === filtered.length && filtered.length > 0 ? 'Deseleziona tutti' : `Seleziona tutti (${filtered.length})`}
          </button>
          <span class="text-sm font-semibold">${selectedClientIds.size} selezionati</span>
        </div>
        ${selectedClientIds.size > 0 ? `
          <button type="button" class="btn btn-sm btn-danger" id="clients-bulk-trash">${icon('trash', 13)} <span>Sposta nel cestino (${selectedClientIds.size})</span></button>
        ` : ''}
      </div>` : ''}

    ${filtered.length === 0 ? `
      <div class="card empty-state">
        ${clientSearchQuery ? 'Nessun cliente corrisponde ai criteri di ricerca.' : 'Nessun cliente registrato. Inizia creandone uno.'}
      </div>
    ` : `
      <div class="grid-3">
        ${filtered.map(c => {
          const isCompany = c.type === 'company';
          const title = isCompany
            ? (c.company_name || 'Azienda senza nome')
            : (`${c.first_name || ''} ${c.last_name || ''}`.trim() || 'Senza nome');
          const sub = isCompany && c.contact_person
            ? `Ref: ${c.contact_person}`
            : (!isCompany && c.company_name ? c.company_name : '');

          return `
            <div class="card client-card" data-id="${esc(c.id)}">
              <div>
                <div class="row-between-start mb-2">
                  <div class="cluster-xs">
                    ${clientSelectMode ? `<input type="checkbox" class="client-sel-check" data-id="${esc(c.id)}" ${selectedClientIds.has(c.id) ? 'checked' : ''} />` : ''}
                    <span class="badge ${isCompany ? 'badge-blue' : 'badge-gray'}">
                      ${isCompany ? icon('building', 12) : icon('user', 12)}
                      <span>${isCompany ? 'Azienda' : 'Persona'}</span>
                    </span>
                  </div>
                  <div class="row-actions">
                    <button type="button" class="btn btn-sm btn-secondary btn-icon client-quick-edit-btn" data-id="${esc(c.id)}" title="Modifica cliente" aria-label="Modifica cliente">
                      ${icon('edit', 13)}
                    </button>
                    <button type="button" class="btn btn-sm btn-danger btn-icon client-quick-trash-btn" data-id="${esc(c.id)}" title="Sposta nel cestino" aria-label="Sposta nel cestino">
                      ${icon('trash', 13)}
                    </button>
                  </div>
                </div>

                <div class="font-semibold text-md text-primary">${esc(title)}</div>
                ${sub ? `<div class="text-sm text-secondary mt-1">${esc(sub)}</div>` : ''}

                <div class="stack-xs text-sm text-tertiary mt-2">
                  ${c.email ? `<div class="truncate">${esc(c.email)}</div>` : ''}
                  ${c.phone ? `<div class="mono">${esc(c.phone)}</div>` : ''}
                  ${c.city ? `<div>${esc(c.city)}</div>` : ''}
                </div>
              </div>

              ${c.tags && c.tags.length > 0 ? `
                <div class="cluster-xs mt-3 pt-3 border-top-subtle">
                  ${c.tags.map(t => `<span class="badge badge-gray badge-sm">${esc(t)}</span>`).join('')}
                </div>
              ` : ''}
            </div>
          `;
        }).join('')}
      </div>
    `}

    <div id="client-modal-container"></div>
  `;

  const searchInput = container.querySelector('#clients-search-input');
  if (restoreSearchFocus && searchInput) {
    searchInput.focus();
    if (selStart !== null && selEnd !== null) {
      try { searchInput.setSelectionRange(selStart, selEnd); } catch (_) { /* ignore */ }
    }
  }

  searchInput?.addEventListener('input', (e) => {
    clientSearchQuery = e.target.value;
    renderClients(container, router);
  });

  container.querySelector('#clients-type-filter')?.addEventListener('change', (e) => {
    clientTypeFilter = e.target.value;
    renderClients(container, router);
  });
  container.querySelector('#clients-sort-select')?.addEventListener('change', (e) => {
    clientSortBy = e.target.value;
    renderClients(container, router);
  });
  container.querySelector('#clients-reset-filters')?.addEventListener('click', () => {
    clientTypeFilter = 'all';
    clientSortBy = 'name';
    closeAppleMenus();
    renderClients(container, router);
  });
  container.querySelector('#clients-toggle-select')?.addEventListener('click', () => {
    clientSelectMode = !clientSelectMode;
    if (!clientSelectMode) selectedClientIds.clear();
    closeAppleMenus();
    renderClients(container, router);
  });
  container.querySelector('#clients-sel-all')?.addEventListener('click', () => {
    if (selectedClientIds.size === filtered.length) selectedClientIds.clear();
    else filtered.forEach(c => selectedClientIds.add(c.id));
    renderClients(container, router);
  });
  container.querySelector('#clients-bulk-trash')?.addEventListener('click', () => {
    const ids = [...selectedClientIds];
    if (!ids.length) return;
    store.runBatch(() => { for (const id of ids) store.moveToTrash('clients', id); });
    selectedClientIds.clear();
    clientSelectMode = false;
    showToastWithAction(`${ids.length} clienti spostati nel cestino.`, 'Annulla', () => {
      store.runBatch(() => { for (const id of ids) store.restoreFromTrash('clients', id); });
      renderClients(container, router);
    }, { durationMs: 6000 });
    renderClients(container, router);
  });

  // Apri scheda cliente
  container.querySelectorAll('.client-card').forEach(card => {
    card.addEventListener('click', (e) => {
      if (e.target.closest('.client-quick-edit-btn, .client-quick-trash-btn')) return;
      if (e.target.closest('.client-sel-check')) {
        const chk = e.target.closest('.client-sel-check');
        if (chk.checked) selectedClientIds.add(chk.dataset.id);
        else selectedClientIds.delete(chk.dataset.id);
        renderClients(container, router);
        return;
      }
      if (clientSelectMode) {
        const id = card.getAttribute('data-id');
        if (selectedClientIds.has(id)) selectedClientIds.delete(id);
        else selectedClientIds.add(id);
        renderClients(container, router);
        return;
      }
      activeClientId = card.getAttribute('data-id');
      renderClients(container, router);
    });
  });

  // Edit rapido
  container.querySelectorAll('.client-quick-edit-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = btn.getAttribute('data-id');
      const client = store.getById('clients', id);
      openClientModal(client, container, router);
    });
  });

  // Cestino rapido
  container.querySelectorAll('.client-quick-trash-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = btn.getAttribute('data-id');
      const c = store.getById('clients', id);
      const name = c?.company_name || `${c?.first_name || ''} ${c?.last_name || ''}`.trim() || 'questo cliente';
      if (confirm(`Spostare ${name} nel cestino? Potrai ripristinarlo dal Cestino.`)) {
        store.moveToTrash('clients', id);
        renderClients(container, router);
      }
    });
  });

  // Nuovo cliente
  container.querySelector('#new-client-btn')?.addEventListener('click', () => {
    openClientModal(null, container, router);
  });
}

/**
 * Scheda Dettagliata Cliente (Master-Detail Operativo)
 */
function renderClientProfile(container, clientId, router) {
  const profile = store.getClientFullProfile(clientId);
  if (!profile || !profile.client) {
    activeClientId = null;
    renderClients(container, router);
    return;
  }

  const { client, todos, appointments, quotes, payments, maintenance_contracts = [], activeMRR = 0 } = profile;
  const isCompany = client.type === 'company';
  const displayName = isCompany
    ? (client.company_name || 'Azienda')
    : (`${client.first_name || ''} ${client.last_name || ''}`.trim() || 'Cliente');

  // Calcolo finanziario totale cliente
  let totalAgreed = 0;
  let totalPaid = 0;

  quotes.forEach(q => {
    if (q.status !== 'rifiutato') {
      totalAgreed += Number(q.agreed_total) || 0;
    }
  });

  todos.forEach(t => {
    if (t.compensation_mode === 'autonomous' || t.compensation_mode === 'extra') {
      totalAgreed += Number(t.compensation_amount) || 0;
    }
  });

  payments.forEach(p => {
    if (p.status === 'incassato') {
      if (p.type === 'rimborso') {
        totalPaid -= Number(p.amount) || 0;
      } else {
        totalPaid += Number(p.amount) || 0;
      }
    }
  });

  const residualClient = Math.max(0, totalAgreed - totalPaid);

  // Raggruppamento to-do per mese
  const groupedTodos = {};
  todos.forEach(t => {
    const m = formatMonthYear(t.due_date || t.created_at);
    if (!groupedTodos[m]) groupedTodos[m] = { pending: [], completed: [] };
    if (t.is_completed) groupedTodos[m].completed.push(t);
    else groupedTodos[m].pending.push(t);
  });

  const showTopRow = activeClientTab === 'all' || activeClientTab === 'tech' || activeClientTab === 'billing';
  const showTechCard = activeClientTab === 'all' || activeClientTab === 'tech';
  const showBillingCard = activeClientTab === 'all' || activeClientTab === 'billing';
  const showOpsGrid = activeClientTab !== 'tech';
  const showTodosCard = activeClientTab === 'all' || activeClientTab === 'todos';
  const showEventsCard = activeClientTab === 'all' || activeClientTab === 'events';

  container.innerHTML = `
    <!-- Intestazione Scheda Cliente + Sintesi Economica Tabulare -->
    <div class="card">
      <div class="row-between-start">
        <div class="min-w-0 flex-1">
          <div class="mb-2">
            <button type="button" id="back-to-clients-btn" class="btn btn-sm btn-secondary">
              ${icon('arrowLeft', 14)}
              <span>Clienti</span>
            </button>
          </div>
          <div class="cluster-sm">
            <h2 class="text-lg font-bold text-primary">${esc(displayName)}</h2>
            <span class="badge ${isCompany ? 'badge-blue' : 'badge-gray'}">${isCompany ? 'Azienda' : 'Privato'}</span>
            ${client.staging_url ? `<a href="${esc(client.staging_url)}" target="_blank" rel="noopener" class="badge badge-gray">Staging ${icon('external', 11)}</a>` : ''}
            ${client.production_url ? `<a href="${esc(client.production_url)}" target="_blank" rel="noopener" class="badge badge-blue">Produzione ${icon('external', 11)}</a>` : ''}
          </div>
          <div class="client-meta-strip">
            ${client.contact_person ? `<span>Ref: <strong class="text-secondary">${esc(client.contact_person)}</strong></span>` : ''}
            ${client.email ? `<span>${esc(client.email)}</span>` : ''}
            ${client.phone ? `<span class="mono">${esc(client.phone)}</span>` : ''}
            ${client.address ? `<span>${esc(client.address)}${client.postal_code || client.city ? `, ${esc(client.postal_code || '')} ${esc(client.city || '')}` : ''}</span>` : ''}
            ${client.vat_number ? `<span class="mono">P.IVA: ${esc(client.vat_number)}</span>` : ''}
            ${client.fiscal_code ? `<span class="mono">C.F.: ${esc(client.fiscal_code)}</span>` : ''}
            ${client.sdi_code ? `<span class="mono">SDI: ${esc(client.sdi_code)}</span>` : ''}
          </div>
        </div>

        <div class="cluster-sm">
          <button type="button" id="client-edit-profile-btn" class="btn btn-sm btn-secondary">
            ${icon('edit', 14)}
            <span>Modifica</span>
          </button>
          <button type="button" id="client-trash-btn" class="btn btn-sm btn-danger">
            ${icon('trash', 14)}
            <span>Cestina</span>
          </button>
        </div>
      </div>

      <div class="kpi-grid mt-4 pt-3 border-top-subtle mb-0">
        <div class="kpi-card kpi-card-subtle">
          <div class="kpi-label">Totale Concordato</div>
          <div class="kpi-value kpi-value-sm">${formatCurrency(totalAgreed)}</div>
        </div>
        <div class="kpi-card kpi-card-subtle">
          <div class="kpi-label">Incassato Effettivo</div>
          <div class="kpi-value kpi-value-sm positive">${formatCurrency(totalPaid)}</div>
        </div>
        <div class="kpi-card kpi-card-subtle">
          <div class="kpi-label">Residuo da Incassare</div>
          <div class="kpi-value kpi-value-sm ${residualClient > 0 ? 'negative' : ''}">${formatCurrency(residualClient)}</div>
        </div>
        <div class="kpi-card kpi-card-highlight">
          <div class="kpi-label">Canone Ricorrente (MRR)</div>
          <div class="kpi-value kpi-value-sm">${formatCurrency(activeMRR)}/mese</div>
        </div>
      </div>
    </div>

    <!-- Segmented Control -->
    <div class="row-between mb-4">
      <div class="segmented-tabs" role="tablist" aria-label="Sezioni scheda cliente">
        <button type="button" class="segmented-tab-btn client-tab-btn ${activeClientTab === 'all' ? 'active' : ''}" data-client-tab="all">
          Vista Completa
        </button>
        <button type="button" class="segmented-tab-btn client-tab-btn ${activeClientTab === 'todos' ? 'active' : ''}" data-client-tab="todos">
          Attività & To-do <span class="badge badge-gray badge-sm mono">${todos.length}</span>
        </button>
        <button type="button" class="segmented-tab-btn client-tab-btn ${activeClientTab === 'tech' ? 'active' : ''}" data-client-tab="tech">
          Ambienti & GitHub
        </button>
        <button type="button" class="segmented-tab-btn client-tab-btn ${activeClientTab === 'billing' ? 'active' : ''}" data-client-tab="billing">
          Preventivi & Canoni MRR <span class="badge badge-gray badge-sm mono">${quotes.length + maintenance_contracts.length}</span>
        </button>
        <button type="button" class="segmented-tab-btn client-tab-btn ${activeClientTab === 'events' ? 'active' : ''}" data-client-tab="events">
          Agenda & Rilasci <span class="badge badge-gray badge-sm mono">${appointments.length}</span>
        </button>
      </div>
    </div>

    <!-- Ambienti, Git & Manutenzioni -->
    <div class="${activeClientTab === 'all' ? 'grid-2' : 'stack-lg'} mb-4" ${showTopRow ? '' : 'hidden'}>
      <!-- Ambienti Dev & GitHub -->
      <div class="card card-mb-0" ${showTechCard ? '' : 'hidden'}>
        <div class="card-header">
          <div class="card-title">${icon('git', 15)} <span>Ambienti & Repository Git</span></div>
          <button type="button" id="edit-tech-btn" class="btn btn-sm btn-secondary">Modifica</button>
        </div>

        <div class="cluster-sm mb-3">
          ${client.staging_url ? `
            <a href="${esc(client.staging_url)}" target="_blank" rel="noopener" class="btn btn-sm btn-secondary">
              <span>Apri Staging</span>
              ${icon('external', 12)}
            </a>
          ` : '<span class="text-sm text-tertiary">Nessun URL Staging</span>'}

          ${client.production_url ? `
            <a href="${esc(client.production_url)}" target="_blank" rel="noopener" class="btn btn-sm btn-primary">
              <span>Apri Produzione</span>
              ${icon('external', 12)}
            </a>
          ` : '<span class="text-sm text-tertiary">Nessun URL Produzione</span>'}
        </div>

        ${client.stack ? `
          <div class="mb-3">
            <div class="section-h section-h-first">Stack Tecnologico</div>
            <div class="cluster-xs">
              ${client.stack.split(',').map(s => `<span class="badge badge-blue">${esc(s.trim())}</span>`).join('')}
            </div>
          </div>
        ` : ''}

        ${client.infra_notes ? `
          <div class="surface-box text-sm text-secondary mb-3">
            <strong class="text-primary">Infrastruttura:</strong> ${esc(client.infra_notes)}
          </div>
        ` : ''}

        <!-- GitHub Live Widget -->
        <div id="github-widget-container" class="surface-box">
          ${client.github_repo ? `
            <div id="github-widget-content" data-repo="${esc(client.github_repo)}">
              <div class="text-xs text-tertiary">Caricamento commits GitHub...</div>
            </div>
          ` : `
            <div class="text-sm text-tertiary text-center">
              Nessun repository GitHub collegato. Aggiungi il repository (es. <code class="mono">owner/repo</code>) per visualizzare commit e PR aperte.
            </div>
          `}
        </div>
      </div>

      <!-- Canoni di Manutenzione Ricorrenti (MRR) -->
      <div class="card card-mb-0" ${showBillingCard ? '' : 'hidden'}>
        <div class="card-header">
          <div class="card-title">
            <span>Canoni di Manutenzione & SLA</span>
            <span class="badge badge-gray mono">${maintenance_contracts.length}</span>
          </div>
          <button type="button" id="add-contract-btn" class="btn btn-sm btn-primary">${icon('plus', 13)} <span>Aggiungi Canone</span></button>
        </div>

        ${maintenance_contracts.length === 0 ? `
          <div class="empty-state empty-state-compact">
            Nessun canone di manutenzione o SLA registrato.<br />
            <span class="text-xs text-tertiary">Aggiungi un canone per tracciare il fatturato ricorrente mensile (MRR).</span>
          </div>
        ` : `
          <div class="stack-sm">
            ${maintenance_contracts.map((c, idx) => `
              <div class="list-row list-row-subtle">
                <div class="min-w-0 flex-1">
                  <div class="font-semibold text-base text-primary">${esc(c.title || 'Canone Manutenzione')}</div>
                  <div class="text-xs text-tertiary mt-1">
                    <span class="mono font-semibold text-primary">${formatCurrency(c.amount)}</span> / ${c.frequency === 'annual' ? 'anno' : (c.frequency === 'quarterly' ? 'trimestre' : 'mese')}
                    ${c.billing_day ? ` • Fatturazione il <span class="mono">${esc(c.billing_day)}</span> del mese` : ''}
                  </div>
                </div>
                <div class="row-actions">
                  <button type="button" class="badge ${c.status === 'active' ? 'badge-green' : 'badge-gray'} toggle-contract-btn row-click" data-index="${idx}" title="${c.status === 'active' ? 'Clicca per mettere in pausa' : 'Clicca per riattivare'}">
                    ${c.status === 'active' ? 'Attivo' : 'In pausa'}
                  </button>
                  <button type="button" class="btn btn-sm btn-secondary btn-icon edit-contract-btn" data-index="${idx}" title="Modifica canone" aria-label="Modifica canone">
                    ${icon('edit', 13)}
                  </button>
                  <button type="button" class="btn btn-sm btn-danger btn-icon delete-contract-btn" data-index="${idx}" title="Elimina canone" aria-label="Elimina canone">
                    ${icon('trash', 13)}
                  </button>
                </div>
              </div>
            `).join('')}
          </div>
        `}
      </div>
    </div>

    <!-- Griglia Operativa Cliente -->
    <div class="${activeClientTab === 'all' ? 'grid-2' : 'stack-lg'}" ${showOpsGrid ? '' : 'hidden'}>
      <!-- Colonna To-do del Cliente raggruppati per Mese -->
      <div class="card card-mb-0" ${showTodosCard ? '' : 'hidden'}>
        <div class="card-header">
          <div class="card-title">
            ${icon('todos', 15)}
            <span>To-do & Lavori del Cliente</span>
            <span class="badge badge-gray mono">${todos.length}</span>
          </div>
          <button type="button" id="client-add-todo-btn" class="btn btn-sm btn-primary">${icon('plus', 13)} <span>Aggiungi To-do</span></button>
        </div>

        ${Object.keys(groupedTodos).length === 0 ? `
          <div class="empty-state">
            Nessun to-do registrato per questo cliente.
          </div>
        ` : `
          <div class="stack-lg">
            ${Object.entries(groupedTodos).map(([month, group]) => `
              <div>
                <div class="section-h section-h-first">${esc(month)}</div>

                ${group.pending.length > 0 ? `
                  <div class="stack-sm mb-2">
                    ${group.pending.map(t => `
                      <div class="list-row">
                        <div class="cluster-md min-w-0 flex-1">
                          <input type="checkbox" class="client-todo-check" data-id="${esc(t.id)}" title="Segna come fatto" aria-label="Segna come fatto" />
                          <div class="min-w-0 flex-1">
                            <div class="font-semibold text-base text-primary">${esc(t.title)}</div>
                            <div class="text-xs text-tertiary mt-1">
                              ${t.due_date ? `Scadenza: <span class="mono">${formatDateTime(t.due_date)}</span> ` : ''}
                              ${t.compensation_amount > 0 ? `• Compenso: <span class="mono font-semibold text-primary">${formatCurrency(t.compensation_amount)}</span>` : ''}
                            </div>
                          </div>
                        </div>
                        <div class="row-actions">
                          <span class="badge ${t.priority === 'urgente' ? 'badge-red' : (t.priority === 'alta' ? 'badge-yellow' : 'badge-gray')}">${esc(t.priority)}</span>
                          <button type="button" class="btn btn-sm btn-secondary btn-icon client-todo-edit" data-id="${esc(t.id)}" title="Modifica" aria-label="Modifica">${icon('edit', 13)}</button>
                          <button type="button" class="btn btn-sm btn-danger btn-icon client-todo-trash" data-id="${esc(t.id)}" title="Sposta nel cestino" aria-label="Sposta nel cestino">${icon('trash', 13)}</button>
                        </div>
                      </div>
                    `).join('')}
                  </div>
                ` : '<div class="text-xs text-tertiary mb-2">Nessuna attività pendente</div>'}

                ${group.completed.length > 0 ? `
                  <div class="stack-sm">
                    ${group.completed.map(t => `
                      <div class="list-row list-row-completed">
                        <div class="cluster-md min-w-0 flex-1">
                          <input type="checkbox" class="client-todo-check" data-id="${esc(t.id)}" checked title="Riapri" aria-label="Riapri attività" />
                          <div class="font-medium text-base line-through truncate flex-1">${esc(t.title)}</div>
                        </div>
                        <div class="row-actions">
                          <span class="badge badge-green">Fatto</span>
                          <button type="button" class="btn btn-sm btn-secondary btn-icon client-todo-edit" data-id="${esc(t.id)}" title="Modifica" aria-label="Modifica">${icon('edit', 13)}</button>
                          <button type="button" class="btn btn-sm btn-danger btn-icon client-todo-trash" data-id="${esc(t.id)}" title="Sposta nel cestino" aria-label="Sposta nel cestino">${icon('trash', 13)}</button>
                        </div>
                      </div>
                    `).join('')}
                  </div>
                ` : ''}
              </div>
            `).join('')}
          </div>
        `}
      </div>

      <!-- Colonna Preventivi & Appuntamenti -->
      <div class="stack-lg">
        <!-- Preventivi del Cliente -->
        <div class="card card-mb-0" ${showBillingCard ? '' : 'hidden'}>
          <div class="card-header">
            <div class="card-title">
              ${icon('quotes', 15)}
              <span>Preventivi</span>
              <span class="badge badge-gray mono">${quotes.length}</span>
            </div>
            <button type="button" id="client-create-quote-btn" class="btn btn-sm btn-primary">${icon('plus', 13)} <span>Nuovo Preventivo</span></button>
          </div>

          ${quotes.length === 0 ? `
            <div class="empty-state empty-state-compact">
              Nessun preventivo creato.
            </div>
          ` : `
            <div class="stack-sm">
              ${quotes.map(q => `
                <div class="list-row list-row-subtle">
                  <div class="min-w-0 flex-1">
                    <div class="cluster-sm">
                      <span class="font-semibold text-base text-primary"><span class="mono text-accent">N. ${esc(q.quote_number)}</span> — ${esc(q.title)}</span>
                      <span class="badge ${q.status === 'accettato' ? 'badge-green' : (q.status === 'rifiutato' ? 'badge-red' : 'badge-blue')}">${esc(q.status)}</span>
                    </div>
                    <div class="text-xs text-tertiary mt-1">
                      Data: <span class="mono">${formatDate(q.issue_date)}</span> • Totale: <strong class="mono text-primary">${formatCurrency(q.agreed_total || 0)}</strong>
                    </div>
                  </div>
                  <div class="row-actions">
                    <button type="button" class="btn btn-sm btn-primary client-quote-manage" data-id="${esc(q.id)}" title="Pagamenti e lavori del preventivo">Gestisci</button>
                    <button type="button" class="btn btn-sm btn-secondary btn-icon client-quote-edit" data-id="${esc(q.id)}" title="Modifica preventivo" aria-label="Modifica preventivo">${icon('edit', 13)}</button>
                    <button type="button" class="btn btn-sm btn-secondary client-quote-pdf" data-id="${esc(q.id)}" title="Stampa o salva PDF">PDF</button>
                  </div>
                </div>
              `).join('')}
            </div>
          `}
        </div>

        <!-- Appuntamenti, Rilasci & Scadenze -->
        <div class="card card-mb-0" ${showEventsCard ? '' : 'hidden'}>
          <div class="card-header">
            <div class="card-title">
              ${icon('calendar', 15)}
              <span>Appuntamenti, Rilasci & Scadenze</span>
              <span class="badge badge-gray mono">${appointments.length}</span>
            </div>
            <button type="button" id="client-add-appt-btn" class="btn btn-sm btn-primary">${icon('plus', 13)} <span>Nuovo Evento</span></button>
          </div>

          ${appointments.length === 0 ? `
            <div class="empty-state empty-state-compact">
              Nessun evento in agenda.
            </div>
          ` : `
            <div class="stack-sm">
              ${appointments.map(a => {
                let badgeHtml = '<span class="badge badge-gray">Incontro</span>';
                if (a.activity_type === 'deploy') badgeHtml = '<span class="badge badge-blue">Deploy</span>';
                else if (a.activity_type === 'demo') badgeHtml = '<span class="badge badge-green">Demo Sprint</span>';
                else if (a.activity_type === 'call') badgeHtml = '<span class="badge badge-yellow">Call Tecnica</span>';
                else if (a.activity_type === 'server_deadline') badgeHtml = '<span class="badge badge-red">Scadenza Server</span>';
                else if (a.is_shooting) badgeHtml = '<span class="badge badge-blue">Shooting</span>';

                return `
                  <div class="client-appt-row surface-box-interactive" data-id="${esc(a.id)}" title="Clicca per modificare">
                    <div class="row-between">
                      <div class="font-semibold text-base text-primary">${esc(a.title)}</div>
                      ${badgeHtml}
                    </div>
                    <div class="text-xs text-tertiary mt-1">
                      <span class="mono">${formatDateTime(a.start_time)}</span> ${a.location ? `• ${esc(a.location)}` : ''}
                    </div>
                  </div>
                `;
              }).join('')}
            </div>
          `}
        </div>
      </div>
    </div>

    <div id="client-modal-container"></div>
  `;

  // Segmented Control (Tab)
  container.querySelectorAll('.client-tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      activeClientTab = btn.getAttribute('data-client-tab') || 'all';
      renderClientProfile(container, clientId, router);
    });
  });

  // Caricamento asincrono GitHub Widget
  const ghWidgetContent = container.querySelector('#github-widget-content');
  if (ghWidgetContent && client.github_repo) {
    loadGithubWidget(client.github_repo, ghWidgetContent);
  }

  // Modifica Dati Tecnici
  container.querySelector('#edit-tech-btn')?.addEventListener('click', () => {
    openClientModal(client, container, router);
  });

  const rerender = () => renderClientProfile(container, clientId, router);

  // Canoni: crea, modifica, sospendi/riattiva, elimina
  container.querySelector('#add-contract-btn')?.addEventListener('click', () => {
    openContractModal(clientId, null, container, rerender);
  });
  container.querySelectorAll('.edit-contract-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      openContractModal(clientId, parseInt(btn.getAttribute('data-index'), 10), container, rerender);
    });
  });
  container.querySelectorAll('.toggle-contract-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      store.toggleClientContract(clientId, parseInt(btn.getAttribute('data-index'), 10));
      rerender();
    });
  });
  container.querySelectorAll('.delete-contract-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const idx = parseInt(btn.getAttribute('data-index'), 10);
      if (confirm('Vuoi rimuovere questo canone di manutenzione?')) {
        const contracts = [...(client.maintenance_contracts || [])];
        contracts.splice(idx, 1);
        store.update('clients', clientId, { maintenance_contracts: contracts });
        rerender();
      }
    });
  });

  // To-do: fatto / riapri, modifica, cestina
  container.querySelectorAll('.client-todo-check').forEach(cb => {
    cb.addEventListener('change', () => {
      store.update('todos', cb.getAttribute('data-id'), {
        is_completed: cb.checked,
        completed_at: cb.checked ? new Date().toISOString() : null,
      });
      rerender();
    });
  });
  container.querySelectorAll('.client-todo-edit').forEach(btn => {
    btn.addEventListener('click', () => {
      const todo = store.getById('todos', btn.getAttribute('data-id'));
      if (todo) openTodoModal(todo, container, router);
    });
  });
  container.querySelectorAll('.client-todo-trash').forEach(btn => {
    btn.addEventListener('click', () => {
      if (confirm('Spostare questo to-do nel cestino?')) {
        store.moveToTrash('todos', btn.getAttribute('data-id'));
        rerender();
      }
    });
  });

  // Preventivi: gestisci, modifica, PDF
  container.querySelectorAll('.client-quote-manage').forEach(btn => {
    btn.addEventListener('click', () => openQuoteManagerModal(btn.getAttribute('data-id'), container, router, rerender));
  });
  container.querySelectorAll('.client-quote-edit').forEach(btn => {
    btn.addEventListener('click', () => {
      const details = store.getQuoteWithDetails(btn.getAttribute('data-id'));
      if (details) openQuoteEditorModal(details, container, router);
    });
  });
  container.querySelectorAll('.client-quote-pdf').forEach(btn => {
    btn.addEventListener('click', () => {
      const details = store.getQuoteWithDetails(btn.getAttribute('data-id'));
      if (details) openPdfChoiceModal(details, container);
    });
  });

  // Appuntamenti
  container.querySelectorAll('.client-appt-row').forEach(row => {
    row.addEventListener('click', () => {
      const appt = store.getById('appointments', row.getAttribute('data-id'));
      if (appt) openAppointmentModal(appt, container, router);
    });
  });
  container.querySelector('#client-add-appt-btn')?.addEventListener('click', () => {
    openAppointmentModal({ client_id: clientId, title: '' }, container, router);
  });

  // Torna alla lista
  const backToList = () => {
    activeClientId = null;
    renderClients(container, router);
  };
  router?.setBack?.(backToList);
  container.querySelector('#back-to-clients-btn')?.addEventListener('click', backToList);

  // Edit cliente
  container.querySelector('#client-edit-profile-btn')?.addEventListener('click', () => {
    openClientModal(client, container, router);
  });

  // Cestina cliente
  container.querySelector('#client-trash-btn')?.addEventListener('click', () => {
    if (confirm(`Sei sicuro di voler spostare ${displayName} nel cestino?`)) {
      store.moveToTrash('clients', clientId);
      activeClientId = null;
      renderClients(container, router);
    }
  });

  // Aggiungi To-do per questo cliente
  container.querySelector('#client-add-todo-btn')?.addEventListener('click', () => {
    openTodoModal(null, container, router, clientId);
  });

  // Nuovo preventivo
  container.querySelector('#client-create-quote-btn')?.addEventListener('click', () => {
    router.navigate('quotes', { newForClient: clientId });
  });
}

export function openClientModal(client, parentContainer, router) {
  const modalContainer = parentContainer.querySelector('#client-modal-container') || document.body;
  const isEdit = Boolean(client);

  const modalHtml = `
    <div class="modal-overlay" id="client-modal-overlay">
      <div class="modal-dialog modal-lg">
        <div class="modal-header">
          <div class="modal-title">${isEdit ? 'Modifica Cliente' : 'Nuovo Cliente'}</div>
          <button type="button" class="btn btn-sm btn-secondary btn-icon" id="close-client-modal-btn" aria-label="Chiudi">${icon('close', 14)}</button>
        </div>

        <form id="client-modal-form">
          <div class="modal-body">
            <div class="form-row">
              <div class="form-group flex-1">
                <label class="form-label" for="c-type">Tipologia Cliente *</label>
                <select id="c-type" class="form-select">
                  <option value="company" ${client?.type === 'company' ? 'selected' : ''}>Azienda / Società</option>
                  <option value="person" ${client?.type === 'person' ? 'selected' : ''}>Persona Fisica / Privato</option>
                </select>
              </div>

              <div class="form-group flex-2">
                <label class="form-label" id="c-company-label" for="c-company-name">Ragione Sociale</label>
                <input type="text" id="c-company-name" class="form-input" value="${esc(client?.company_name || '')}" placeholder="Nome Azienda o Studio" />
              </div>
            </div>

            <div class="form-row">
              <div class="form-group flex-1">
                <label class="form-label" for="c-first-name">Nome</label>
                <input type="text" id="c-first-name" class="form-input" value="${esc(client?.first_name || '')}" placeholder="Mario" />
              </div>
              <div class="form-group flex-1">
                <label class="form-label" for="c-last-name">Cognome</label>
                <input type="text" id="c-last-name" class="form-input" value="${esc(client?.last_name || '')}" placeholder="Rossi" />
              </div>
              <div class="form-group flex-1">
                <label class="form-label" for="c-contact-person">Referente Interno</label>
                <input type="text" id="c-contact-person" class="form-input" value="${esc(client?.contact_person || '')}" placeholder="es. Dott.ssa Bianchi" />
              </div>
            </div>

            <div class="form-row">
              <div class="form-group flex-1">
                <label class="form-label" for="c-email">Email</label>
                <input type="email" id="c-email" class="form-input" value="${esc(client?.email || '')}" placeholder="cliente@esempio.it" />
              </div>
              <div class="form-group flex-1">
                <label class="form-label" for="c-phone">Telefono</label>
                <input type="tel" id="c-phone" class="form-input mono" value="${esc(client?.phone || '')}" placeholder="+39 333 1234567" />
              </div>
            </div>

            <div class="form-row">
              <div class="form-group flex-2">
                <label class="form-label" for="c-address">Indirizzo</label>
                <input type="text" id="c-address" class="form-input" value="${esc(client?.address || '')}" placeholder="Via Roma 10" />
              </div>
              <div class="form-group flex-1">
                <label class="form-label" for="c-cap">CAP</label>
                <input type="text" id="c-cap" class="form-input mono" value="${esc(client?.postal_code || '')}" placeholder="00100" />
              </div>
              <div class="form-group flex-1">
                <label class="form-label" for="c-city">Città</label>
                <input type="text" id="c-city" class="form-input" value="${esc(client?.city || '')}" placeholder="Roma" />
              </div>
            </div>

            <div class="form-row">
              <div class="form-group flex-1">
                <label class="form-label" for="c-vat">Partita IVA</label>
                <input type="text" id="c-vat" class="form-input mono" value="${esc(client?.vat_number || '')}" placeholder="IT12345678901" />
              </div>
              <div class="form-group flex-1">
                <label class="form-label" for="c-fiscal-code">Codice Fiscale</label>
                <input type="text" id="c-fiscal-code" class="form-input mono" value="${esc(client?.fiscal_code || '')}" placeholder="RSSMRA80A01H501U" />
              </div>
              <div class="form-group flex-1">
                <label class="form-label" for="c-pec">PEC</label>
                <input type="email" id="c-pec" class="form-input" value="${esc(client?.pec || '')}" placeholder="azienda@pec.it" />
              </div>
              <div class="form-group flex-1">
                <label class="form-label" for="c-sdi">Codice Destinatario (SDI)</label>
                <input type="text" id="c-sdi" class="form-input mono" value="${esc(client?.sdi_code || '')}" placeholder="M5UXCR1" />
              </div>
            </div>

            <div class="form-row">
              <div class="form-group flex-1">
                <label class="form-label" for="c-tags">Tag (separati da virgola)</label>
                <input type="text" id="c-tags" class="form-input" value="${esc((client?.tags || []).join(', '))}" placeholder="SaaS, E-Commerce, Mobile App, VIP" />
              </div>
              <div class="form-group flex-1">
                <label class="form-label" for="c-origin">Provenienza / Origine</label>
                <input type="text" id="c-origin" class="form-input" value="${esc(client?.origin || '')}" placeholder="Passaparola, LinkedIn, GitHub, Referral" />
              </div>
            </div>

            <!-- Dati Tecnici & Ambienti Dev -->
            <div class="surface-box mb-3">
              <div class="cluster-sm font-semibold text-base text-accent mb-3">
                ${icon('git', 15)}
                <span>Ambienti & Repository Git</span>
              </div>

              <div class="form-row">
                <div class="form-group flex-1">
                  <label class="form-label" for="c-staging-url">Ambiente Staging / Test (URL)</label>
                  <input type="url" id="c-staging-url" class="form-input" value="${esc(client?.staging_url || '')}" placeholder="https://staging.tuocliente.it" />
                </div>
                <div class="form-group flex-1">
                  <label class="form-label" for="c-production-url">Ambiente Produzione (URL)</label>
                  <input type="url" id="c-production-url" class="form-input" value="${esc(client?.production_url || '')}" placeholder="https://www.tuocliente.it" />
                </div>
              </div>

              <div class="form-row">
                <div class="form-group flex-1">
                  <label class="form-label" for="c-github-repo">Repository GitHub (owner/repo)</label>
                  <input type="text" id="c-github-repo" class="form-input mono" value="${esc(client?.github_repo || '')}" placeholder="es. antoromano/nome-progetto" />
                </div>
                <div class="form-group flex-1">
                  <label class="form-label" for="c-stack">Stack Tecnologico</label>
                  <input type="text" id="c-stack" class="form-input" value="${esc(client?.stack || '')}" placeholder="es. Next.js, Supabase, Tailwind, Vercel" />
                </div>
              </div>

              <div class="form-group form-group-last">
                <label class="form-label" for="c-infra-notes">Note Infrastruttura & Hosting</label>
                <input type="text" id="c-infra-notes" class="form-input" value="${esc(client?.infra_notes || '')}" placeholder="es. Vercel Pro + Supabase, DNS su Cloudflare" />
              </div>
            </div>

            <div class="form-group form-group-last">
              <label class="form-label" for="c-notes">Note Generali</label>
              <textarea id="c-notes" class="form-textarea" rows="2" placeholder="Note operative, preferenze o accordi contrattuali...">${esc(client?.notes || '')}</textarea>
            </div>
          </div>

          <div class="modal-footer">
            <button type="button" class="btn btn-secondary" id="cancel-client-modal-btn">Annulla</button>
            <button type="submit" class="btn btn-primary">${isEdit ? 'Salva Modifiche' : 'Registra Cliente'}</button>
          </div>
        </form>
      </div>
    </div>
  `;

  const div = document.createElement('div');
  div.innerHTML = modalHtml;
  modalContainer.appendChild(div);

  const overlay = div.querySelector('#client-modal-overlay');
  const form = div.querySelector('#client-modal-form');

  const closeModal = () => div.remove();
  div.querySelector('#close-client-modal-btn').addEventListener('click', closeModal);
  div.querySelector('#cancel-client-modal-btn').addEventListener('click', closeModal);

  let mouseDownOnBackdrop = false;
  overlay.addEventListener('mousedown', (e) => {
    mouseDownOnBackdrop = (e.target === overlay);
  });
  overlay.addEventListener('mouseup', (e) => {
    if (mouseDownOnBackdrop && e.target === overlay) closeModal();
    mouseDownOnBackdrop = false;
  });

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const type = div.querySelector('#c-type').value;
    const company_name = div.querySelector('#c-company-name').value.trim();
    const first_name = div.querySelector('#c-first-name').value.trim();
    const last_name = div.querySelector('#c-last-name').value.trim();

    if (type === 'company' && !company_name && !first_name && !last_name) {
      alert('Inserisci almeno la Ragione Sociale o un Referente.');
      return;
    }

    const tagsRaw = div.querySelector('#c-tags').value;
    const tags = tagsRaw.split(',').map(s => s.trim()).filter(Boolean);

    const payload = {
      type,
      company_name,
      first_name,
      last_name,
      contact_person: div.querySelector('#c-contact-person').value.trim(),
      email: div.querySelector('#c-email').value.trim(),
      phone: div.querySelector('#c-phone').value.trim(),
      address: div.querySelector('#c-address').value.trim(),
      postal_code: div.querySelector('#c-cap').value.trim(),
      city: div.querySelector('#c-city').value.trim(),
      vat_number: div.querySelector('#c-vat').value.trim(),
      fiscal_code: div.querySelector('#c-fiscal-code').value.trim(),
      pec: div.querySelector('#c-pec').value.trim(),
      sdi_code: div.querySelector('#c-sdi').value.trim(),
      tags,
      origin: div.querySelector('#c-origin').value.trim(),
      staging_url: div.querySelector('#c-staging-url').value.trim(),
      production_url: div.querySelector('#c-production-url').value.trim(),
      github_repo: div.querySelector('#c-github-repo').value.trim(),
      stack: div.querySelector('#c-stack').value.trim(),
      infra_notes: div.querySelector('#c-infra-notes').value.trim(),
      notes: div.querySelector('#c-notes').value.trim(),
    };

    if (isEdit) {
      store.update('clients', client.id, payload);
    } else {
      store.create('clients', payload);
    }

    closeModal();
    renderClients(parentContainer, router);
  });
}

function openContractModal(clientId, index, parentContainer, onSaved) {
  const client = store.getById('clients', clientId);
  const existing = index !== null ? (client?.maintenance_contracts || [])[index] : null;
  const isEdit = Boolean(existing);

  const div = document.createElement('div');
  div.innerHTML = `
    <div class="modal-overlay" id="contract-modal-overlay">
      <div class="modal-dialog modal-md">
        <div class="modal-header">
          <div class="modal-title">${isEdit ? 'Modifica Canone' : 'Nuovo Canone'}</div>
          <button type="button" class="btn btn-sm btn-secondary btn-icon" id="close-contract-modal" aria-label="Chiudi">${icon('close', 14)}</button>
        </div>
        <form id="contract-modal-form">
          <div class="modal-body">
            <div class="form-group">
              <label class="form-label" for="ct-title">Nome del canone *</label>
              <input type="text" id="ct-title" class="form-input" required value="${esc(existing?.title || 'Canone Assistenza & Manutenzione')}" />
            </div>
            <div class="form-row">
              <div class="form-group flex-1">
                <label class="form-label" for="ct-amount">Importo (€) *</label>
                <input type="number" id="ct-amount" class="form-input mono" min="0" step="0.01" required value="${existing?.amount ?? 300}" />
              </div>
              <div class="form-group flex-1">
                <label class="form-label" for="ct-frequency">Ogni quanto</label>
                <select id="ct-frequency" class="form-select">
                  <option value="monthly" ${existing?.frequency === 'monthly' || !existing ? 'selected' : ''}>Ogni mese</option>
                  <option value="quarterly" ${existing?.frequency === 'quarterly' ? 'selected' : ''}>Ogni trimestre</option>
                  <option value="annual" ${existing?.frequency === 'annual' ? 'selected' : ''}>Ogni anno</option>
                </select>
              </div>
            </div>
            <div class="form-row">
              <div class="form-group flex-1">
                <label class="form-label" for="ct-billing-day">Giorno di fatturazione (1-31)</label>
                <input type="number" id="ct-billing-day" class="form-input mono" min="1" max="31" value="${esc(existing?.billing_day ?? '')}" placeholder="facoltativo" />
              </div>
              <div class="form-group flex-1">
                <label class="form-label" for="ct-status">Stato</label>
                <select id="ct-status" class="form-select">
                  <option value="active" ${existing?.status !== 'paused' ? 'selected' : ''}>Attivo</option>
                  <option value="paused" ${existing?.status === 'paused' ? 'selected' : ''}>In pausa</option>
                </select>
              </div>
            </div>
            <div class="form-group form-group-last">
              <label class="form-label" for="ct-notes">Note</label>
              <textarea id="ct-notes" class="form-textarea" rows="2" placeholder="es. include hosting e 2 ore di assistenza">${esc(existing?.notes || '')}</textarea>
            </div>
          </div>
          <div class="modal-footer">
            <button type="button" class="btn btn-secondary" id="cancel-contract-modal">Annulla</button>
            <button type="submit" class="btn btn-primary">${isEdit ? 'Salva Modifiche' : 'Aggiungi Canone'}</button>
          </div>
        </form>
      </div>
    </div>
  `;
  (parentContainer.querySelector('#client-modal-container') || document.body).appendChild(div);

  const overlay = div.querySelector('#contract-modal-overlay');
  const close = () => div.remove();
  div.querySelector('#close-contract-modal').addEventListener('click', close);
  div.querySelector('#cancel-contract-modal').addEventListener('click', close);

  let mouseDownOnBackdrop = false;
  overlay.addEventListener('mousedown', (e) => { mouseDownOnBackdrop = (e.target === overlay); });
  overlay.addEventListener('mouseup', (e) => {
    if (mouseDownOnBackdrop && e.target === overlay) close();
    mouseDownOnBackdrop = false;
  });

  div.querySelector('#contract-modal-form').addEventListener('submit', (e) => {
    e.preventDefault();
    store.saveClientContract(clientId, {
      title: div.querySelector('#ct-title').value,
      amount: div.querySelector('#ct-amount').value,
      frequency: div.querySelector('#ct-frequency').value,
      billing_day: div.querySelector('#ct-billing-day').value,
      status: div.querySelector('#ct-status').value,
      notes: div.querySelector('#ct-notes').value,
    }, index);
    close();
    onSaved?.();
  });
}

async function loadGithubWidget(repoString, containerEl) {
  if (!containerEl || !repoString) return;
  const clean = repoString.replace(/^https?:\/\/github\.com\//, '').replace(/\.git$/, '').trim();
  if (!clean.includes('/')) return;

  containerEl.innerHTML = `<div class="text-xs text-tertiary">Caricamento dati GitHub (${esc(clean)})...</div>`;
  try {
    const settings = store.getSettings();
    const headers = { Accept: 'application/vnd.github.v3+json' };
    if (settings.github_token) {
      headers.Authorization = `token ${settings.github_token}`;
    }

    const [commitsRes, pullsRes] = await Promise.all([
      fetch(`https://api.github.com/repos/${clean}/commits?per_page=3`, { headers }),
      fetch(`https://api.github.com/repos/${clean}/pulls?state=open&per_page=3`, { headers }),
    ]);

    if (!commitsRes.ok && (commitsRes.status === 404 || commitsRes.status === 403)) {
      containerEl.innerHTML = `
        <div class="row-between text-sm text-tertiary">
          <span>Repo: <a href="https://github.com/${esc(clean)}" target="_blank" rel="noopener" class="font-semibold text-accent mono">${esc(clean)}</a></span>
          <span class="badge badge-gray">${commitsRes.status === 403 ? 'Rate limit o privato' : 'Repo non trovato'}</span>
        </div>
      `;
      return;
    }

    const commits = commitsRes.ok ? await commitsRes.json() : [];
    const pulls = pullsRes.ok ? await pullsRes.json() : [];

    let commitsHtml = '';
    if (Array.isArray(commits) && commits.length > 0) {
      commitsHtml = `
        <div class="mt-2">
          <div class="section-h section-h-first">Ultimi commit</div>
          <div class="stack-xs">
            ${commits.map(c => `
              <div class="github-commit-row">
                <div class="truncate flex-1">
                  <span class="mono text-xs text-accent font-semibold">${esc(c.sha ? c.sha.substring(0, 7) : '')}</span>
                  <span>${esc(c.commit?.message?.split('\n')[0] || 'Commit')}</span>
                </div>
                <span class="text-xs text-tertiary">${esc(c.commit?.author?.name || '')}</span>
              </div>
            `).join('')}
          </div>
        </div>
      `;
    }

    let pullsHtml = '';
    if (Array.isArray(pulls) && pulls.length > 0) {
      pullsHtml = `
        <div class="mt-2">
          <div class="section-h section-h-first">Pull request aperte (${pulls.length})</div>
          <div class="stack-xs">
            ${pulls.map(p => `
              <div class="github-commit-row">
                <a href="${esc(p.html_url)}" target="_blank" rel="noopener" class="text-accent font-semibold truncate flex-1">
                  #${esc(p.number)} ${esc(p.title)}
                </a>
                <span class="badge badge-green badge-sm">Aperta</span>
              </div>
            `).join('')}
          </div>
        </div>
      `;
    }

    containerEl.innerHTML = `
      <div class="row-between mb-2">
        <div class="cluster-xs text-sm font-semibold">
          ${icon('git', 14)}
          <a href="https://github.com/${esc(clean)}" target="_blank" rel="noopener" class="text-primary mono">${esc(clean)}</a>
        </div>
        <a href="https://github.com/${esc(clean)}" target="_blank" rel="noopener" class="btn btn-sm btn-secondary">
          <span>GitHub</span>
          ${icon('external', 11)}
        </a>
      </div>
      ${commitsHtml || '<div class="text-xs text-tertiary">Nessun commit recente recuperabile.</div>'}
      ${pullsHtml}
    `;
  } catch (_) {
    containerEl.innerHTML = `
      <div class="text-sm text-tertiary">
        Repo: <a href="https://github.com/${esc(clean)}" target="_blank" rel="noopener" class="text-accent mono">${esc(clean)}</a> (Non raggiungibile al momento)
      </div>
    `;
  }
}
