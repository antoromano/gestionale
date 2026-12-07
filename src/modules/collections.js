// src/modules/collections.js
// Vista Desktop "Raccolte Tipizzate ad Albero":
//  • Colonna sinistra: Albero Gerarchico Configurabile (cartelle max 3 livelli + raccolte + badge ponte)
//  • Colonna destra: Doppia Vista fissa — Panoramica / Schede (Mini-BI) ↔ Tabella tecnica (paginata 13k+ righe)
//  • Barra Lookup-First (0€ se match completo, conferma pop-up / Sposta in Waiting se stima IA)
//  • Wizard Nuova Raccolta (Da zero o Importa CSV/JSON a costo 0 per riga) + Configuratore Schema & 3 Ponti Sicuri

import { escapeHtml } from '../utils/formatters.js';
import { icon } from '../utils/icons.js';
import { showToast, showToastWithAction } from '../utils/toast.js';
import { CANONICAL_DOMAINS } from '../services/rag-core.js';
import { localTodayIso } from '../services/finances.js';
import {
  MAX_FOLDER_DEPTH,
  MAX_SCHEMA_FIELDS,
  FIELD_TYPES,
  FIELD_TYPE_META,
  BRIDGE_TYPES,
  parseTabularPreview,
  buildHeuristicSchemaProposal,
  resolveItemBaseServing,
} from '../services/collections-core.js';
import {
  listFolders,
  createFolder,
  updateFolder,
  moveFolderOrder,
  deleteFolder,
  listCollections,
  getCollection,
  getCollectionTree,
  createCollection,
  updateCollection,
  moveCollectionToFolder,
  deleteCollection,
  listCollectionItems,
  getCollectionSummary,
  createCollectionItem,
  updateCollectionItem,
  deleteCollectionItem,
  proposeCollectionSchemaFromSample,
  importCollectionRowsBatch,
  logCollectionUsage,
  undoCollectionLogActions,
  resolveCollectionInput,
  commitResolvedCollectionDraft,
} from '../services/collections.js';
import { enqueueCollectionDraftToWaiting } from '../services/waiting.js';
import { discoverEmergentCollections } from '../services/collection-discovery.js';

let selectedCollectionId = null;
let activeViewMode = 'cards'; // 'cards' | 'table'
let searchQuery = '';
let selectedTag = '';
let sortBy = 'usage_count';
let sortDir = 'desc';
let currentPage = 1;
const PAGE_SIZE = 50;

function bridgeBadgeHtml(bridgeConfig) {
  if (!bridgeConfig?.type || !BRIDGE_TYPES[bridgeConfig.type]) return '';
  const meta = BRIDGE_TYPES[bridgeConfig.type];
  return `<span class="badge ${meta.badgeClass} badge-sm">${escapeHtml(meta.shortBadge)}</span>`;
}

function formatFieldVal(val, field) {
  if (val === null || val === undefined || val === '') return '—';
  if (typeof val === 'boolean') return val ? 'Sì' : 'No';
  if (Array.isArray(val)) return val.join(', ') || '—';
  return `${val}${field?.unit ? ` ${field.unit}` : ''}`;
}

export function renderCollections(container, router, params = {}) {
  if (params?.collectionId) {
    selectedCollectionId = params.collectionId;
    currentPage = 1;
  }

  const collections = listCollections();
  if (selectedCollectionId && !getCollection(selectedCollectionId)) {
    selectedCollectionId = null;
  }
  if (!selectedCollectionId && collections.length > 0) {
    selectedCollectionId = collections[0].id;
  }

  const tree = getCollectionTree();
  const activeCol = selectedCollectionId ? getCollection(selectedCollectionId) : null;

  container.innerHTML = `
    <div class="collections-layout">
      <!-- COLONNA SINISTRA: ALBERO GERARCHICO CONFIGURABILE (MAX 3 LIVELLI) -->
      <aside class="collections-tree-panel card card-mb-0" aria-label="Albero delle Raccolte">
        <div class="row-between mb-3">
          <div class="font-semibold text-md text-primary">Raccolte</div>
          <div class="cluster-xs">
            <button type="button" class="btn btn-sm btn-secondary" id="col-new-folder-btn" title="Nuova cartella (max 3 livelli)">+ Cartella</button>
            <button type="button" class="btn btn-sm btn-primary" id="col-new-collection-btn">+ Nuova</button>
          </div>
        </div>

        <div class="collections-tree-list">
          ${tree.roots.length === 0 && tree.unassigned.length === 0 ? `
            <div class="empty-state empty-state-compact text-xs">
              Nessuna raccolta ancora.<br/>Crea una raccolta o importa un CSV/JSON (es. MyFitnessPal).
            </div>
          ` : `
            ${tree.roots.map(node => renderFolderTreeNode(node)).join('')}
            ${tree.unassigned.length > 0 ? `
              <div class="collections-unassigned-group ${tree.roots.length > 0 ? 'mt-3 pt-2 border-top-subtle' : ''}">
                ${tree.roots.length > 0 ? '<div class="text-xs text-tertiary font-semibold mb-1 px-1">Senza cartella</div>' : ''}
                ${tree.unassigned.map(col => renderCollectionTreeItem(col)).join('')}
              </div>
            ` : ''}
          `}
        </div>

        <div class="mt-3 pt-3 border-top-subtle">
          <button type="button" class="btn btn-sm btn-secondary w-full" id="col-discover-emergent-btn" title="Analizza gli appunti in Archivio per proporre nuove raccolte in Waiting">
            ${icon('sparkles', 13)} <span>Cerca nuovi pattern nell'Archivio</span>
          </button>
        </div>
      </aside>

      <!-- COLONNA DESTRA: DOPPIA VISTA FISSA (PANORAMICA/SCHEDE ↔ TABELLA TECNICA) -->
      <section class="collections-main-panel">
        ${!activeCol ? renderEmptyWorkspace() : `<div id="collections-workspace-root"><div class="card empty-state">Caricamento raccolta…</div></div>`}
      </section>
    </div>

    <div id="collections-modal-host"></div>
  `;

  bindTreeEvents(container, router);
  if (activeCol) {
    loadAndRenderWorkspace(container, router, activeCol);
  } else {
    container.querySelector('#col-empty-create-btn')?.addEventListener('click', () =>
      openNewCollectionModal(container, router, { initialMode: 'scratch' }),
    );
    container.querySelector('#col-empty-import-btn')?.addEventListener('click', () =>
      openNewCollectionModal(container, router, { initialMode: 'import' }),
    );
  }
}

function renderFolderTreeNode(node) {
  const canNest = node.depth < MAX_FOLDER_DEPTH;
  return `
    <div class="col-folder-node" data-folder-id="${escapeHtml(node.id)}" data-depth="${node.depth}">
      <div class="col-folder-row">
        <span class="col-folder-title">
          <span>${escapeHtml(node.icon || '📁')}</span>
          <span class="truncate font-semibold">${escapeHtml(node.name)}</span>
          <span class="text-xs text-tertiary mono">L${node.depth}</span>
        </span>
        <span class="col-tree-actions">
          ${canNest ? `<button type="button" class="col-tree-btn" data-folder-add-sub="${escapeHtml(node.id)}" title="Nuova sottocartella">+</button>` : ''}
          <button type="button" class="col-tree-btn" data-folder-move="${escapeHtml(node.id)}" data-dir="-1" title="Sposta su">↑</button>
          <button type="button" class="col-tree-btn" data-folder-move="${escapeHtml(node.id)}" data-dir="1" title="Sposta giù">↓</button>
          <button type="button" class="col-tree-btn" data-folder-rename="${escapeHtml(node.id)}" title="Rinomina">✎</button>
          <button type="button" class="col-tree-btn danger" data-folder-delete="${escapeHtml(node.id)}" title="Elimina cartella">×</button>
        </span>
      </div>
      <div class="col-folder-children">
        ${node.collections.map(col => renderCollectionTreeItem(col)).join('')}
        ${node.children.map(child => renderFolderTreeNode(child)).join('')}
      </div>
    </div>`;
}

function renderCollectionTreeItem(col) {
  const active = col.id === selectedCollectionId;
  return `
    <button type="button" class="col-tree-item ${active ? 'is-active' : ''}" data-select-col="${escapeHtml(col.id)}">
      <span class="cluster-xs min-w-0 flex-1">
        <span>${escapeHtml(col.icon || '🗂️')}</span>
        <span class="truncate">${escapeHtml(col.name)}</span>
      </span>
      ${bridgeBadgeHtml(col.bridge_config)}
    </button>`;
}

function renderEmptyWorkspace() {
  return `
    <div class="card empty-state">
      <div class="text-lg font-bold text-primary mb-2">Raccolte Tipizzate ad Albero</div>
      <p class="text-sm text-secondary mb-4">
        Organizza archivi strutturati (Alimenti MyFitnessPal, Ricette, Manutenzioni Auto, Abbonamenti, Libri)
        con schema tipizzato fino a 12 campi, vista Mini-BI a Schede e 3 Ponti Sicuri verso Corpo, Finanze e Agenda.
      </p>
      <div class="cluster-sm justify-center">
        <button type="button" class="btn btn-primary" id="col-empty-create-btn">+ Nuova Raccolta</button>
        <button type="button" class="btn btn-ai" id="col-empty-import-btn">${icon('upload', 14)} <span>Importa CSV / JSON</span></button>
      </div>
    </div>`;
}

function bindTreeEvents(container, router) {
  container.querySelector('#col-new-folder-btn')?.addEventListener('click', () => {
    const name = prompt('Nome nuova cartella:');
    if (!name?.trim()) return;
    try {
      createFolder({ name: name.trim(), parent_id: null });
      renderCollections(container, router);
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  container.querySelector('#col-new-collection-btn')?.addEventListener('click', () => {
    openNewCollectionModal(container, router, { initialMode: 'scratch' });
  });

  container.querySelector('#col-discover-emergent-btn')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const res = await discoverEmergentCollections({ fallbackToHeuristic: true, source: 'collections' });
      if (res.proposalsCreated > 0) {
        showToast(`Proposte create in Waiting (${res.proposalsCreated}). Apri Second Brain → Waiting per approvare.`, 'success', 6000);
      } else {
        showToast('Nessun nuovo pattern ricorrente trovato (servono almeno 10 appunti simili in Archivio).', 'info', 4500);
      }
    } catch (err) {
      showToast(`Errore analisi Archivio: ${err.message}`, 'error');
    } finally {
      btn.disabled = false;
    }
  });

  container.querySelectorAll('[data-folder-add-sub]').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const parentId = btn.dataset.folderAddSub;
      const name = prompt('Nome sottocartella:');
      if (!name?.trim()) return;
      try {
        createFolder({ name: name.trim(), parent_id: parentId });
        renderCollections(container, router);
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });

  container.querySelectorAll('[data-folder-move]').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      moveFolderOrder(btn.dataset.folderMove, Number(btn.dataset.dir));
      renderCollections(container, router);
    });
  });

  container.querySelectorAll('[data-folder-rename]').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = btn.dataset.folderRename;
      const cur = listFolders().find(f => f.id === id);
      const name = prompt('Nuovo nome cartella:', cur?.name || '');
      if (!name?.trim()) return;
      try {
        updateFolder(id, { name: name.trim() });
        renderCollections(container, router);
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });

  container.querySelectorAll('[data-folder-delete]').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!confirm('Eliminare questa cartella? Le raccolte contenute resteranno al sicuro spostate al livello superiore.')) return;
      deleteFolder(btn.dataset.folderDelete);
      renderCollections(container, router);
    });
  });

  container.querySelectorAll('[data-select-col]').forEach(btn => {
    btn.addEventListener('click', () => {
      selectedCollectionId = btn.dataset.selectCol;
      searchQuery = '';
      selectedTag = '';
      currentPage = 1;
      renderCollections(container, router);
    });
  });
}

async function loadAndRenderWorkspace(container, router, col) {
  const host = container.querySelector('#collections-workspace-root');
  if (!host) return;

  const activeEl = document.activeElement;
  const restoreSearch = activeEl?.id === 'col-search-input';
  const selPos = restoreSearch ? activeEl.selectionStart : null;

  try {
    const [summary, pageRes] = await Promise.all([
      getCollectionSummary(col.id, { topN: 8 }),
      listCollectionItems(col.id, {
        search: searchQuery,
        tag: selectedTag,
        sortBy,
        sortDir,
        page: currentPage,
        pageSize: PAGE_SIZE,
      }),
    ]);

    if (!host.isConnected) return;
    const folders = listFolders();
    const domMeta = CANONICAL_DOMAINS[col.domain] || CANONICAL_DOMAINS.personal;
    const totalPages = Math.max(1, Math.ceil((pageRes.total || 0) / PAGE_SIZE));
    const fields = Array.isArray(col.schema_fields) ? col.schema_fields : [];

    host.innerHTML = `
      <!-- Header Raccolta -->
      <div class="card mb-3">
        <div class="row-between-start gap-3">
          <div class="min-w-0 flex-1">
            <div class="cluster-sm mb-1">
              <span class="text-lg">${escapeHtml(col.icon || '🗂️')}</span>
              <h2 class="text-lg font-bold text-primary">${escapeHtml(col.name)}</h2>
              <span class="badge ${domMeta.badge} badge-sm">${domMeta.icon} ${escapeHtml(domMeta.label)}</span>
              ${bridgeBadgeHtml(col.bridge_config)}
            </div>
            ${col.description ? `<div class="text-sm text-secondary">${escapeHtml(col.description)}</div>` : ''}
          </div>
          <div class="cluster-xs flex-wrap justify-end">
            <select id="col-move-folder-select" class="form-select form-select-sm w-auto" aria-label="Cartella raccolta" title="Sposta in cartella">
              <option value="">Senza cartella</option>
              ${folders.map(f => `<option value="${escapeHtml(f.id)}" ${col.folder_id === f.id ? 'selected' : ''}>${escapeHtml(f.icon || '📁')} ${escapeHtml(f.name)}</option>`).join('')}
            </select>
            <button type="button" class="btn btn-sm btn-secondary" id="col-import-into-btn">${icon('upload', 13)} <span>Importa CSV/JSON</span></button>
            <button type="button" class="btn btn-sm btn-secondary" id="col-config-btn">${icon('sliders', 13)} <span>Schema & Ponte</span></button>
            <button type="button" class="btn btn-sm btn-primary" id="col-add-item-btn">${icon('plus', 13)} <span>Elemento</span></button>
          </div>
        </div>

        <!-- Barra Lookup-First Rapido -->
        ${col.lookup_enabled !== false ? `
          <form id="col-lookup-form" class="col-lookup-bar mt-3 pt-3 border-top-subtle">
            <div class="row-center gap-2">
              <input
                type="text"
                id="col-lookup-input"
                class="form-input flex-1"
                placeholder="${col.bridge_config?.type === 'scale_and_sum_to_body'
                  ? 'Lookup-First (0€): es. 250g riso basmati, 200ml latte intero…'
                  : 'Registra utilizzo rapido per nome (Lookup-First deterministico)…'}"
                autocomplete="off"
              />
              <input type="date" id="col-lookup-date" class="form-input w-auto mono" value="${localTodayIso()}" aria-label="Data registrazione" />
              <button type="submit" class="btn btn-sm btn-ai" id="col-lookup-submit">
                ${icon('sparkles', 13)} <span>Registra</span>
              </button>
            </div>
          </form>
        ` : ''}
      </div>

      <!-- Switch Vista + Ricerca -->
      <div class="row-between mb-3 flex-wrap gap-2">
        <div class="segmented-tabs" role="tablist" aria-label="Vista Raccolta">
          <button type="button" class="segmented-tab-btn col-view-btn ${activeViewMode === 'cards' ? 'active' : ''}" data-mode="cards">
            Panoramica / Schede
          </button>
          <button type="button" class="segmented-tab-btn col-view-btn ${activeViewMode === 'table' ? 'active' : ''}" data-mode="table">
            Tabella tecnica
          </button>
        </div>

        <div class="cluster-xs flex-1 justify-end">
          <input
            type="search"
            id="col-search-input"
            class="form-input max-w-input"
            placeholder="Cerca in ${escapeHtml(col.name)}…"
            value="${escapeHtml(searchQuery)}"
          />
          ${summary.topTags.length > 0 ? `
            <select id="col-tag-filter" class="form-select w-auto" aria-label="Filtra per tag">
              <option value="">Tutti i tag</option>
              ${summary.topTags.map(t => `<option value="${escapeHtml(t.tag)}" ${selectedTag === t.tag ? 'selected' : ''}>#${escapeHtml(t.tag)} (${t.count})</option>`).join('')}
            </select>
          ` : ''}
          <select id="col-sort-select" class="form-select w-auto" aria-label="Ordina elementi">
            <option value="usage_count:desc" ${sortBy === 'usage_count' ? 'selected' : ''}>Più usati</option>
            <option value="title:asc" ${sortBy === 'title' && sortDir === 'asc' ? 'selected' : ''}>Titolo A → Z</option>
            <option value="title:desc" ${sortBy === 'title' && sortDir === 'desc' ? 'selected' : ''}>Titolo Z → A</option>
            <option value="created_at:desc" ${sortBy === 'created_at' ? 'selected' : ''}>Più recenti</option>
          </select>
          <span class="badge badge-gray mono">${pageRes.total} voci</span>
        </div>
      </div>

      ${activeViewMode === 'cards'
        ? renderMiniBiCardsView(col, summary, pageRes.items, fields)
        : renderTechnicalTableView(col, pageRes.items, fields)}

      ${totalPages > 1 ? `
        <div class="row-between mt-3">
          <div class="text-xs text-tertiary mono">
            Pagina ${currentPage} di ${totalPages} · ${pageRes.total} righe totali
          </div>
          <div class="cluster-xs">
            <button type="button" class="btn btn-sm btn-secondary" id="col-prev-page" ${currentPage <= 1 ? 'disabled' : ''}>← Precedente</button>
            <button type="button" class="btn btn-sm btn-secondary" id="col-next-page" ${currentPage >= totalPages ? 'disabled' : ''}>Successiva →</button>
          </div>
        </div>
      ` : ''}
    `;

    if (restoreSearch) {
      const inp = host.querySelector('#col-search-input');
      if (inp) {
        inp.focus();
        if (selPos !== null) {
          try { inp.setSelectionRange(selPos, selPos); } catch { /* ignore */ }
        }
      }
    }

    bindWorkspaceEvents(container, host, router, col, pageRes.items);
  } catch (err) {
    host.innerHTML = `<div class="card empty-state text-danger">Errore nel caricamento: ${escapeHtml(err.message)}</div>`;
  }
}

function renderMiniBiCardsView(col, summary, items, fields) {
  const kpiMetrics = (summary.numericMetrics || []).slice(0, 2);
  const keyFields = fields.slice(0, 5);

  return `
    <!-- Fascia Superiore Mini-BI (3-4 KPI) -->
    <div class="kpi-grid mb-3">
      <div class="kpi-card">
        <div class="kpi-label">Elementi in archivio</div>
        <div class="kpi-value">${summary.totalCount.toLocaleString('it-IT')}</div>
        <div class="kpi-sub">${fields.length} campi tipizzati</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Utilizzi registrati</div>
        <div class="kpi-value accent">${summary.totalUsage.toLocaleString('it-IT')}</div>
        <div class="kpi-sub">${summary.topUsed[0] ? `Top: ${escapeHtml(summary.topUsed[0].title)}` : 'Nessun utilizzo ancora'}</div>
      </div>
      ${kpiMetrics.map(m => `
        <div class="kpi-card">
          <div class="kpi-label">Media ${escapeHtml(m.label)}</div>
          <div class="kpi-value positive">${m.avg !== null ? `${m.avg}${m.unit ? ` ${escapeHtml(m.unit)}` : ''}` : '—'}</div>
          <div class="kpi-sub mono">Somma: ${m.sum}${m.unit ? ` ${escapeHtml(m.unit)}` : ''} (${m.count} voci)</div>
        </div>
      `).join('')}
    </div>

    <!-- Chip cliccabili "Più usati" -->
    ${summary.topUsed.length > 0 ? `
      <div class="card card-compact mb-3">
        <div class="text-xs font-semibold text-secondary mb-2">Più usati (1 click per registrare)</div>
        <div class="cluster-xs flex-wrap">
          ${summary.topUsed.map(it => `
            <button type="button" class="btn btn-sm btn-secondary col-quick-log-btn" data-item-id="${escapeHtml(it.id)}">
              <span>${escapeHtml(it.title)}</span>
              <span class="badge badge-gray badge-sm mono">${it.usage_count}×</span>
            </button>
          `).join('')}
        </div>
      </div>
    ` : ''}

    <!-- Griglia Schede Leggibili -->
    ${items.length === 0 ? `
      <div class="card empty-state">
        Nessun elemento trovato. Aggiungine uno manualmente o importa un CSV/JSON.
      </div>
    ` : `
      <div class="collections-card-grid">
        ${items.map(it => `
          <div class="card card-mb-0 col-item-card" data-item-id="${escapeHtml(it.id)}">
            <div class="row-between-start mb-2">
              <div class="font-semibold text-md text-primary min-w-0 flex-1">${escapeHtml(it.title)}</div>
              ${it.usage_count > 0 ? `<span class="badge badge-blue badge-sm mono">${it.usage_count}×</span>` : ''}
            </div>

            ${keyFields.length > 0 ? `
              <div class="col-card-fields mb-2">
                ${keyFields.map(f => {
                  const v = it.data?.[f.key];
                  if (v === null || v === undefined || v === '') return '';
                  return `
                    <div class="col-card-field">
                      <span class="text-xs text-tertiary">${escapeHtml(f.label)}</span>
                      <span class="text-sm font-semibold mono text-primary">${escapeHtml(formatFieldVal(v, f))}</span>
                    </div>`;
                }).join('')}
              </div>
            ` : ''}

            ${Array.isArray(it.tags) && it.tags.length > 0 ? `
              <div class="cluster-xs mb-2 flex-wrap">
                ${it.tags.slice(0, 4).map(t => `<span class="badge badge-gray badge-sm">#${escapeHtml(t)}</span>`).join('')}
              </div>
            ` : ''}

            <div class="row-between pt-2 border-top-subtle mt-auto">
              <button type="button" class="btn btn-sm btn-primary col-quick-log-btn" data-item-id="${escapeHtml(it.id)}">
                ${col.bridge_config?.type === 'scale_and_sum_to_body' ? '+ Log Pasto' : (col.bridge_config ? '+ Registra Ponte' : '+ Usa')}
              </button>
              <div class="row-actions">
                <button type="button" class="btn btn-sm btn-secondary btn-icon col-edit-item-btn" data-item-id="${escapeHtml(it.id)}" title="Modifica">${icon('edit', 13)}</button>
                <button type="button" class="btn btn-sm btn-danger btn-icon col-del-item-btn" data-item-id="${escapeHtml(it.id)}" title="Elimina">${icon('trash', 13)}</button>
              </div>
            </div>
          </div>
        `).join('')}
      </div>
    `}
  `;
}

function renderTechnicalTableView(col, items, fields) {
  const visibleFields = fields.slice(0, 6);
  return `
    <div class="card card-flush">
      <div class="table-responsive">
        <table class="data-table">
          <thead>
            <tr>
              <th>Titolo</th>
              ${visibleFields.map(f => `<th>${escapeHtml(f.label)}${f.unit ? ` (${escapeHtml(f.unit)})` : ''}</th>`).join('')}
              <th>Tag</th>
              <th>Usi</th>
              <th class="text-right">Azioni</th>
            </tr>
          </thead>
          <tbody>
            ${items.length === 0 ? `
              <tr><td colspan="${visibleFields.length + 4}" class="text-center text-tertiary py-4">Nessuna riga trovata.</td></tr>
            ` : items.map(it => `
              <tr>
                <td class="font-semibold text-primary">${escapeHtml(it.title)}</td>
                ${visibleFields.map(f => `<td class="${f.type === 'number' || f.type === 'date' ? 'mono' : ''}">${escapeHtml(formatFieldVal(it.data?.[f.key], f))}</td>`).join('')}
                <td>${(it.tags || []).slice(0, 3).map(t => `<span class="badge badge-gray badge-sm">#${escapeHtml(t)}</span>`).join(' ')}</td>
                <td class="mono">${it.usage_count || 0}</td>
                <td class="text-right">
                  <div class="row-actions justify-end">
                    <button type="button" class="btn btn-sm btn-primary col-quick-log-btn" data-item-id="${escapeHtml(it.id)}" title="Registra">+</button>
                    <button type="button" class="btn btn-sm btn-secondary btn-icon col-edit-item-btn" data-item-id="${escapeHtml(it.id)}" title="Modifica">${icon('edit', 12)}</button>
                    <button type="button" class="btn btn-sm btn-danger btn-icon col-del-item-btn" data-item-id="${escapeHtml(it.id)}" title="Elimina">${icon('trash', 12)}</button>
                  </div>
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </div>`;
}

function bindWorkspaceEvents(container, host, router, col, pageItems) {
  const itemById = new Map(pageItems.map(it => [it.id, it]));

  host.querySelector('#col-move-folder-select')?.addEventListener('change', (e) => {
    moveCollectionToFolder(col.id, e.target.value || null);
    renderCollections(container, router);
  });

  host.querySelector('#col-config-btn')?.addEventListener('click', () => {
    openSchemaAndBridgeModal(container, router, col);
  });

  host.querySelector('#col-import-into-btn')?.addEventListener('click', () => {
    openNewCollectionModal(container, router, { initialMode: 'import', targetCollection: col });
  });

  host.querySelector('#col-add-item-btn')?.addEventListener('click', () => {
    openItemModal(container, router, col, null);
  });

  host.querySelectorAll('.col-view-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      activeViewMode = btn.dataset.mode;
      loadAndRenderWorkspace(container, router, col);
    });
  });

  let searchTimer = null;
  host.querySelector('#col-search-input')?.addEventListener('input', (e) => {
    searchQuery = e.target.value;
    currentPage = 1;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => loadAndRenderWorkspace(container, router, col), 160);
  });

  host.querySelector('#col-tag-filter')?.addEventListener('change', (e) => {
    selectedTag = e.target.value;
    currentPage = 1;
    loadAndRenderWorkspace(container, router, col);
  });

  host.querySelector('#col-sort-select')?.addEventListener('change', (e) => {
    const [sb, sd] = String(e.target.value || 'usage_count:desc').split(':');
    sortBy = sb;
    sortDir = sd || 'desc';
    currentPage = 1;
    loadAndRenderWorkspace(container, router, col);
  });

  host.querySelector('#col-prev-page')?.addEventListener('click', () => {
    if (currentPage > 1) {
      currentPage--;
      loadAndRenderWorkspace(container, router, col);
    }
  });
  host.querySelector('#col-next-page')?.addEventListener('click', () => {
    currentPage++;
    loadAndRenderWorkspace(container, router, col);
  });

  // Lookup-First Form
  host.querySelector('#col-lookup-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const inputEl = host.querySelector('#col-lookup-input');
    const dateEl = host.querySelector('#col-lookup-date');
    const submitBtn = host.querySelector('#col-lookup-submit');
    const rawText = inputEl?.value.trim() || '';
    if (!rawText) return;

    if (submitBtn) submitBtn.disabled = true;
    try {
      const res = await resolveCollectionInput({
        collectionId: col.id,
        rawText,
        logDate: dateEl?.value || localTodayIso(),
      });
      if (submitBtn) submitBtn.disabled = false;

      if (res.status === 'saved') {
        if (inputEl) inputEl.value = '';
        showToastWithAction(
          `Salvato (0€): ${res.summary}`,
          'Annulla',
          async () => {
            await undoCollectionLogActions(res.undoTokens);
            loadAndRenderWorkspace(container, router, col);
            showToast('Annullato.', 'info');
          },
          { durationMs: 6000 },
        );
        loadAndRenderWorkspace(container, router, col);
      } else {
        openLookupConfirmationModal(container, router, col, res, () => {
          if (inputEl) inputEl.value = '';
          loadAndRenderWorkspace(container, router, col);
        });
      }
    } catch (err) {
      if (submitBtn) submitBtn.disabled = false;
      showToast(err.message, 'error', 6000);
    }
  });

  // Quick log / Edit / Delete per item
  host.querySelectorAll('.col-quick-log-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const it = itemById.get(btn.dataset.itemId);
      if (it) openQuickLogModal(container, router, col, it);
    });
  });

  host.querySelectorAll('.col-edit-item-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const it = itemById.get(btn.dataset.itemId);
      if (it) openItemModal(container, router, col, it);
    });
  });

  host.querySelectorAll('.col-del-item-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      if (!confirm('Eliminare questo elemento dalla raccolta?')) return;
      await deleteCollectionItem(col.id, btn.dataset.itemId);
      showToast('Elemento eliminato.', 'info');
      loadAndRenderWorkspace(container, router, col);
    });
  });
}

// ---------------------------------------------------------------------------
// MODALE CONFERMA LOOKUP-FIRST (VOCI STIMATE DA IA → CONFERMA / MODIFICA / WAITING)
// ---------------------------------------------------------------------------

function openLookupConfirmationModal(container, router, col, draft, onDone) {
  const modalHost = container.querySelector('#collections-modal-host') || document.body;
  const wrap = document.createElement('div');
  wrap.innerHTML = `
    <div class="modal-overlay" id="col-lookup-confirm-overlay">
      <div class="modal-dialog modal-lg">
        <div class="modal-header">
          <div>
            <div class="modal-title">Conferma Registrazione — ${escapeHtml(col.name)}</div>
            <div class="modal-subtitle">Alcune voci non erano in archivio e sono state stimate dall'IA. Controlla prima di salvare.</div>
          </div>
          <button type="button" class="btn btn-sm btn-secondary btn-icon" data-close-modal aria-label="Chiudi">${icon('close', 14)}</button>
        </div>

        <div class="modal-body stack-md">
          ${(draft.matched || []).length > 0 ? `
            <div class="surface-box">
              <div class="font-semibold text-sm text-success mb-2">✓ Trovati in raccolta (0€)</div>
              <div class="stack-xs">
                ${draft.matched.map(m => `
                  <div class="surface-box-white row-between text-sm">
                    <span><strong>${escapeHtml(m.item.title)}</strong> (${escapeHtml(m.entry.quantity)}${escapeHtml(m.entry.unit ? ` ${m.entry.unit}` : '')})</span>
                    ${m.computedValues ? `<span class="mono text-xs">${m.computedValues.calories_kcal} kcal · P:${m.computedValues.protein_g}g C:${m.computedValues.carbs_g}g G:${m.computedValues.fat_g}g</span>` : ''}
                  </div>
                `).join('')}
              </div>
            </div>
          ` : ''}

          <div class="surface-box">
            <div class="font-semibold text-sm text-ai mb-2">✨ Stimati da IA (da confermare)</div>
            <div class="stack-sm">
              ${(draft.estimated || []).map((est, idx) => `
                <div class="surface-box-white stack-xs" data-est-idx="${idx}">
                  <div class="form-row">
                    <div class="form-group flex-2 form-group-last">
                      <label class="form-label">Nome elemento</label>
                      <input type="text" class="form-input est-title" data-idx="${idx}" value="${escapeHtml(est.proposedItem?.title || est.entry.name)}" />
                    </div>
                    <div class="form-group flex-1 form-group-last">
                      <label class="form-label">Quantità</label>
                      <input type="number" step="0.1" class="form-input mono est-qty" data-idx="${idx}" value="${est.entry.quantity}" />
                    </div>
                    <div class="form-group flex-1 form-group-last">
                      <label class="form-label">Unità</label>
                      <input type="text" class="form-input est-unit" data-idx="${idx}" value="${escapeHtml(est.entry.unit || '')}" />
                    </div>
                  </div>
                  ${est.computedValues ? `
                    <div class="text-xs mono text-secondary">
                      Stima scalata: ${est.computedValues.calories_kcal} kcal · P:${est.computedValues.protein_g}g · C:${est.computedValues.carbs_g}g · G:${est.computedValues.fat_g}g
                    </div>
                  ` : ''}
                  <label class="checkbox-label text-xs">
                    <input type="checkbox" class="est-save-cb" data-idx="${idx}" checked />
                    <span>Salva nella raccolta "${escapeHtml(col.name)}" così dalla prossima volta sarà deterministico (0€)</span>
                  </label>
                </div>
              `).join('')}
            </div>
          </div>
        </div>

        <div class="modal-footer modal-footer-split">
          <button type="button" class="btn btn-secondary" data-close-modal>Annulla</button>
          <div class="cluster-sm">
            <button type="button" class="btn btn-secondary" id="col-lookup-to-waiting-btn">${icon('clock', 13)} <span>Sposta in Waiting</span></button>
            <button type="button" class="btn btn-primary" id="col-lookup-commit-btn">${icon('check', 13)} <span>Conferma e Salva</span></button>
          </div>
        </div>
      </div>
    </div>
  `;
  modalHost.appendChild(wrap);

  const close = () => wrap.remove();
  wrap.querySelectorAll('[data-close-modal]').forEach(b => b.addEventListener('click', close));

  const collectEditedDraft = () => ({
    ...draft,
    estimated: (draft.estimated || []).map((est, idx) => ({
      ...est,
      entry: {
        ...est.entry,
        quantity: parseFloat(wrap.querySelector(`.est-qty[data-idx="${idx}"]`)?.value) || est.entry.quantity,
        unit: wrap.querySelector(`.est-unit[data-idx="${idx}"]`)?.value.trim() || '',
      },
      proposedItem: {
        ...est.proposedItem,
        title: wrap.querySelector(`.est-title[data-idx="${idx}"]`)?.value.trim() || est.proposedItem.title,
      },
      saveToCollection: wrap.querySelector(`.est-save-cb[data-idx="${idx}"]`)?.checked !== false,
    })),
  });

  wrap.querySelector('#col-lookup-to-waiting-btn')?.addEventListener('click', () => {
    const edited = collectEditedDraft();
    enqueueCollectionDraftToWaiting(edited, { source: 'app' });
    close();
    showToast('Spostato in Waiting (Second Brain → Waiting).', 'success');
    onDone?.();
  });

  wrap.querySelector('#col-lookup-commit-btn')?.addEventListener('click', async () => {
    const edited = collectEditedDraft();
    const res = await commitResolvedCollectionDraft(edited, { saveNewItems: true });
    close();
    showToastWithAction(
      `Salvato: ${res.summary}`,
      'Annulla',
      async () => {
        await undoCollectionLogActions(res.undoTokens);
        onDone?.();
      },
      { durationMs: 6000 },
    );
    onDone?.();
  });
}

// ---------------------------------------------------------------------------
// MODALE LOG RAPIDO SINGOLO ELEMENTO
// ---------------------------------------------------------------------------

function openQuickLogModal(container, router, col, item) {
  const modalHost = container.querySelector('#collections-modal-host') || document.body;
  const bridge = col.bridge_config;
  const itemServing = bridge?.type === 'scale_and_sum_to_body'
    ? resolveItemBaseServing(item, bridge)
    : { quantity: 1, unit: '' };
  const defaultQty = itemServing.quantity;
  const defaultUnit = itemServing.unit;

  const wrap = document.createElement('div');
  wrap.innerHTML = `
    <div class="modal-overlay">
      <div class="modal-dialog">
        <div class="modal-header">
          <div>
            <div class="modal-title">Registra: ${escapeHtml(item.title)}</div>
            <div class="modal-subtitle">${bridge ? escapeHtml(BRIDGE_TYPES[bridge.type]?.label || '') : 'Incrementa utilizzo e salva log'}</div>
          </div>
          <button type="button" class="btn btn-sm btn-secondary btn-icon" data-close-modal>${icon('close', 14)}</button>
        </div>
        <form id="col-quick-log-form">
          <div class="modal-body">
            <div class="form-row">
              <div class="form-group flex-1">
                <label class="form-label" for="ql-qty">Quantità</label>
                <input type="number" step="0.1" id="ql-qty" class="form-input mono" value="${defaultQty}" required />
              </div>
              <div class="form-group flex-1">
                <label class="form-label" for="ql-unit">Unità</label>
                <input type="text" id="ql-unit" class="form-input" value="${escapeHtml(defaultUnit)}" placeholder="es. g, ml, porzione" />
              </div>
              <div class="form-group flex-1">
                <label class="form-label" for="ql-date">Data</label>
                <input type="date" id="ql-date" class="form-input mono" value="${localTodayIso()}" required />
              </div>
            </div>
          </div>
          <div class="modal-footer">
            <button type="button" class="btn btn-secondary" data-close-modal>Annulla</button>
            <button type="submit" class="btn btn-primary">Registra</button>
          </div>
        </form>
      </div>
    </div>`;
  modalHost.appendChild(wrap);

  const close = () => wrap.remove();
  wrap.querySelectorAll('[data-close-modal]').forEach(b => b.addEventListener('click', close));

  wrap.querySelector('#col-quick-log-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const quantity = parseFloat(wrap.querySelector('#ql-qty').value) || 1;
    const unit = wrap.querySelector('#ql-unit').value.trim();
    const logDate = wrap.querySelector('#ql-date').value || localTodayIso();
    const res = await logCollectionUsage({ collectionId: col.id, item, quantity, unit, logDate });
    close();
    showToastWithAction(
      `Salvato: ${item.title} (${quantity}${unit ? ` ${unit}` : ''})`,
      'Annulla',
      async () => {
        await undoCollectionLogActions([res.undoToken]);
        loadAndRenderWorkspace(container, router, col);
      },
      { durationMs: 5000 },
    );
    loadAndRenderWorkspace(container, router, col);
  });
}

// ---------------------------------------------------------------------------
// MODALE CREAZIONE / MODIFICA ELEMENTO
// ---------------------------------------------------------------------------

function openItemModal(container, router, col, existingItem) {
  const modalHost = container.querySelector('#collections-modal-host') || document.body;
  const fields = col.schema_fields || [];
  const wrap = document.createElement('div');
  wrap.innerHTML = `
    <div class="modal-overlay">
      <div class="modal-dialog">
        <div class="modal-header">
          <div class="modal-title">${existingItem ? 'Modifica Elemento' : 'Nuovo Elemento'} — ${escapeHtml(col.name)}</div>
          <button type="button" class="btn btn-sm btn-secondary btn-icon" data-close-modal>${icon('close', 14)}</button>
        </div>
        <form id="col-item-form">
          <div class="modal-body stack-sm">
            <div class="form-group">
              <label class="form-label" for="ci-title">Titolo *</label>
              <input type="text" id="ci-title" class="form-input" required value="${escapeHtml(existingItem?.title || '')}" />
            </div>
            ${fields.map(f => {
              const val = existingItem?.data?.[f.key];
              const display = Array.isArray(val) ? val.join(', ') : (val ?? '');
              if (f.type === 'boolean') {
                return `
                  <label class="checkbox-label">
                    <input type="checkbox" class="ci-field" data-key="${escapeHtml(f.key)}" data-type="boolean" ${val ? 'checked' : ''} />
                    <span>${escapeHtml(f.label)}</span>
                  </label>`;
              }
              if (f.type === 'select' && Array.isArray(f.options) && f.options.length > 0) {
                return `
                  <div class="form-group">
                    <label class="form-label">${escapeHtml(f.label)}</label>
                    <select class="form-select ci-field" data-key="${escapeHtml(f.key)}" data-type="select">
                      <option value="">—</option>
                      ${f.options.map(o => `<option value="${escapeHtml(o)}" ${val === o ? 'selected' : ''}>${escapeHtml(o)}</option>`).join('')}
                    </select>
                  </div>`;
              }
              return `
                <div class="form-group">
                  <label class="form-label">${escapeHtml(f.label)}${f.unit ? ` (${escapeHtml(f.unit)})` : ''}</label>
                  <input
                    type="${f.type === 'number' ? 'number' : (f.type === 'date' ? 'date' : 'text')}"
                    step="any"
                    class="form-input ci-field ${f.type === 'number' || f.type === 'date' ? 'mono' : ''}"
                    data-key="${escapeHtml(f.key)}"
                    data-type="${escapeHtml(f.type)}"
                    value="${escapeHtml(display)}"
                    placeholder="${f.type === 'tags' || f.type === 'list' ? 'Valori separati da virgola' : ''}"
                  />
                </div>`;
            }).join('')}
            <div class="form-group form-group-last">
              <label class="form-label" for="ci-tags">Tag (separati da virgola)</label>
              <input type="text" id="ci-tags" class="form-input" value="${escapeHtml((existingItem?.tags || []).join(', '))}" />
            </div>
          </div>
          <div class="modal-footer">
            <button type="button" class="btn btn-secondary" data-close-modal>Annulla</button>
            <button type="submit" class="btn btn-primary">Salva</button>
          </div>
        </form>
      </div>
    </div>`;
  modalHost.appendChild(wrap);

  const close = () => wrap.remove();
  wrap.querySelectorAll('[data-close-modal]').forEach(b => b.addEventListener('click', close));

  wrap.querySelector('#col-item-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const title = wrap.querySelector('#ci-title').value.trim();
    const tags = wrap.querySelector('#ci-tags').value.split(',').map(s => s.trim()).filter(Boolean);
    const data = {};
    wrap.querySelectorAll('.ci-field').forEach(el => {
      const k = el.dataset.key;
      const t = el.dataset.type;
      data[k] = t === 'boolean' ? el.checked : el.value;
    });
    if (existingItem) {
      await updateCollectionItem(col.id, existingItem.id, { title, data, tags });
      showToast('Elemento aggiornato.', 'success');
    } else {
      await createCollectionItem(col.id, { title, data, tags });
      showToast('Elemento aggiunto.', 'success');
    }
    close();
    loadAndRenderWorkspace(container, router, col);
  });
}

// ---------------------------------------------------------------------------
// HELPER UI: CONFIGURATORE MANUALE SCHEMA (MAX 12 CAMPI) & 3 PONTI SICURI
// ---------------------------------------------------------------------------

function renderBridgeConfiguratorHtml(bridgeConfig, schemaFields) {
  const type = bridgeConfig?.type || '';
  const mapping = bridgeConfig?.mapping || {};
  const bridgeMeta = type ? BRIDGE_TYPES[type] : null;

  return `
    <div class="surface-box stack-sm" data-bridge-box>
      <div class="font-semibold text-sm text-primary">Ponte Sicuro verso i Moduli del Gestionale (Manuale)</div>
      <div class="form-group form-group-last">
        <label class="form-label">Modulo destinazione</label>
        <select class="form-select" data-bridge-type>
          <option value="">Nessun ponte (solo archivio consultabile)</option>
          ${Object.values(BRIDGE_TYPES).map(b => `
            <option value="${b.id}" ${type === b.id ? 'selected' : ''}>${escapeHtml(b.label)}</option>
          `).join('')}
        </select>
      </div>

      ${bridgeMeta ? `
        ${type === 'scale_and_sum_to_body' ? `
          <div class="form-row">
            <div class="form-group flex-1 form-group-last">
              <label class="form-label">Quantità base predefinita</label>
              <input type="number" class="form-input mono" data-bridge-base-qty value="${bridgeConfig?.base_quantity || 100}" />
            </div>
            <div class="form-group flex-1 form-group-last">
              <label class="form-label">Unità base predefinita</label>
              <input type="text" class="form-input" data-bridge-base-unit value="${escapeHtml(bridgeConfig?.base_unit || 'g')}" />
            </div>
          </div>
        ` : ''}
        ${type === 'create_finance_transaction' ? `
          <div class="form-row">
            <div class="form-group flex-1 form-group-last">
              <label class="form-label">Tipo predefinito</label>
              <select class="form-select" data-bridge-fin-type>
                <option value="expense" ${bridgeConfig?.default_type !== 'income' ? 'selected' : ''}>Uscita (Spesa)</option>
                <option value="income" ${bridgeConfig?.default_type === 'income' ? 'selected' : ''}>Entrata</option>
              </select>
            </div>
            <div class="form-group flex-1 form-group-last">
              <label class="form-label">Categoria predefinita</label>
              <input type="text" class="form-input" data-bridge-fin-cat value="${escapeHtml(bridgeConfig?.default_category || 'generale')}" />
            </div>
          </div>
        ` : ''}
        ${type === 'create_todo_or_appointment' ? `
          <div class="form-group form-group-last">
            <label class="form-label">Destinazione Agenda</label>
            <select class="form-select" data-bridge-agenda-mode>
              <option value="todo" ${bridgeConfig?.mode !== 'appointment' ? 'selected' : ''}>Cose da fare (To-do)</option>
              <option value="appointment" ${bridgeConfig?.mode === 'appointment' ? 'selected' : ''}>Calendario (Appuntamento / Scadenza)</option>
            </select>
          </div>
        ` : ''}

        <div class="text-xs font-semibold text-secondary mt-1">Abbina i campi della raccolta al ponte:</div>
        <div class="stack-xs">
          ${bridgeMeta.slots.map(slot => `
            <div class="form-row align-center">
              <div class="flex-1 text-xs font-medium text-primary">${escapeHtml(slot.label)}${slot.required ? ' *' : ''}</div>
              <div class="flex-1">
                <select class="form-select form-select-sm" data-bridge-slot="${escapeHtml(slot.key)}">
                  <option value="">— Non abbinato —</option>
                  ${schemaFields.map(f => `
                    <option value="${escapeHtml(f.key)}" ${mapping[slot.key] === f.key ? 'selected' : ''}>${escapeHtml(f.label)} (${escapeHtml(f.key)})</option>
                  `).join('')}
                </select>
              </div>
            </div>
          `).join('')}
        </div>
      ` : ''}
    </div>`;
}

function readBridgeConfigurator(rootEl) {
  const type = rootEl.querySelector('[data-bridge-type]')?.value || '';
  if (!type) return null;
  const mapping = {};
  rootEl.querySelectorAll('[data-bridge-slot]').forEach(sel => {
    if (sel.value) mapping[sel.dataset.bridgeSlot] = sel.value;
  });
  if (type === 'scale_and_sum_to_body') {
    return {
      type,
      base_quantity: parseFloat(rootEl.querySelector('[data-bridge-base-qty]')?.value) || 100,
      base_unit: rootEl.querySelector('[data-bridge-base-unit]')?.value.trim() || 'g',
      mapping,
    };
  }
  if (type === 'create_finance_transaction') {
    return {
      type,
      default_type: rootEl.querySelector('[data-bridge-fin-type]')?.value || 'expense',
      default_category: rootEl.querySelector('[data-bridge-fin-cat]')?.value.trim() || 'generale',
      mapping,
    };
  }
  if (type === 'create_todo_or_appointment') {
    return {
      type,
      mode: rootEl.querySelector('[data-bridge-agenda-mode]')?.value || 'todo',
      mapping,
    };
  }
  return null;
}

// ---------------------------------------------------------------------------
// MODALE CONFIGURA SCHEMA & PONTE (RACCOLTA ESISTENTE)
// ---------------------------------------------------------------------------

function openSchemaAndBridgeModal(container, router, col) {
  const modalHost = container.querySelector('#collections-modal-host') || document.body;
  let draftFields = (col.schema_fields || []).map(f => ({ ...f }));
  let draftBridge = col.bridge_config ? structuredClone(col.bridge_config) : null;
  const folders = listFolders();

  const wrap = document.createElement('div');
  modalHost.appendChild(wrap);

  const paint = () => {
    wrap.innerHTML = `
      <div class="modal-overlay">
        <div class="modal-dialog modal-lg">
          <div class="modal-header">
            <div class="modal-title">Configura Schema & Ponte — ${escapeHtml(col.name)}</div>
            <button type="button" class="btn btn-sm btn-secondary btn-icon" data-close-modal>${icon('close', 14)}</button>
          </div>
          <div class="modal-body stack-md">
            <div class="form-row">
              <div class="form-group flex-2 form-group-last">
                <label class="form-label">Nome Raccolta *</label>
                <input type="text" id="cfg-name" class="form-input" value="${escapeHtml(col.name)}" />
              </div>
              <div class="form-group flex-1 form-group-last">
                <label class="form-label">Icona</label>
                <input type="text" id="cfg-icon" class="form-input" value="${escapeHtml(col.icon || '🗂️')}" />
              </div>
              <div class="form-group flex-1 form-group-last">
                <label class="form-label">Dominio</label>
                <select id="cfg-domain" class="form-select">
                  ${Object.entries(CANONICAL_DOMAINS).map(([k, v]) => `<option value="${k}" ${col.domain === k ? 'selected' : ''}>${v.icon} ${escapeHtml(v.label)}</option>`).join('')}
                </select>
              </div>
            </div>

            <div class="form-row">
              <div class="form-group flex-2 form-group-last">
                <label class="form-label">Descrizione</label>
                <input type="text" id="cfg-desc" class="form-input" value="${escapeHtml(col.description || '')}" />
              </div>
              <div class="form-group flex-1 form-group-last">
                <label class="form-label">Cartella</label>
                <select id="cfg-folder" class="form-select">
                  <option value="">Senza cartella</option>
                  ${folders.map(f => `<option value="${escapeHtml(f.id)}" ${col.folder_id === f.id ? 'selected' : ''}>${escapeHtml(f.icon || '📁')} ${escapeHtml(f.name)}</option>`).join('')}
                </select>
              </div>
            </div>

            <label class="checkbox-label">
              <input type="checkbox" id="cfg-lookup" ${col.lookup_enabled !== false ? 'checked' : ''} />
              <span>Abilita Lookup-First e ricerca RAG su questa raccolta</span>
            </label>

            <!-- Editor Schema Tipizzato (max 12 campi) -->
            <div class="surface-box stack-sm">
              <div class="row-between">
                <div class="font-semibold text-sm text-primary">Campi Tipizzati (${draftFields.length}/${MAX_SCHEMA_FIELDS})</div>
                <button type="button" class="btn btn-sm btn-secondary" id="cfg-add-field-btn" ${draftFields.length >= MAX_SCHEMA_FIELDS ? 'disabled' : ''}>+ Aggiungi campo</button>
              </div>
              <div class="stack-xs">
                ${draftFields.map((f, i) => `
                  <div class="form-row align-center" data-field-row="${i}">
                    <input type="text" class="form-input form-input-sm flex-2 cfg-f-label" data-idx="${i}" placeholder="Etichetta" value="${escapeHtml(f.label)}" />
                    <select class="form-select form-select-sm flex-1 cfg-f-type" data-idx="${i}">
                      ${FIELD_TYPES.map(t => `<option value="${t}" ${f.type === t ? 'selected' : ''}>${FIELD_TYPE_META[t].label}</option>`).join('')}
                    </select>
                    <input type="text" class="form-input form-input-sm w-unit cfg-f-unit" data-idx="${i}" placeholder="Unità" value="${escapeHtml(f.unit || '')}" />
                    <label class="checkbox-label text-xs" title="Mostra nei KPI Mini-BI">
                      <input type="checkbox" class="cfg-f-kpi" data-idx="${i}" ${f.summaryMetric ? 'checked' : ''} /> KPI
                    </label>
                    <button type="button" class="btn btn-sm btn-danger btn-icon cfg-del-field" data-idx="${i}">×</button>
                  </div>
                `).join('')}
              </div>
            </div>

            <!-- Configuratore Ponte Sicuro -->
            <div id="cfg-bridge-host">
              ${renderBridgeConfiguratorHtml(draftBridge, draftFields)}
            </div>
          </div>

          <div class="modal-footer modal-footer-split">
            <button type="button" class="btn btn-danger" id="cfg-delete-col-btn">${icon('trash', 13)} <span>Elimina Raccolta</span></button>
            <div class="cluster-sm">
              <button type="button" class="btn btn-secondary" data-close-modal>Annulla</button>
              <button type="button" class="btn btn-primary" id="cfg-save-btn">Salva Configurazione</button>
            </div>
          </div>
        </div>
      </div>`;

    const syncDraftFromInputs = () => {
      draftFields = draftFields.map((f, i) => ({
        ...f,
        label: wrap.querySelector(`.cfg-f-label[data-idx="${i}"]`)?.value.trim() || f.label,
        key: f.key || `campo_${i + 1}`,
        type: wrap.querySelector(`.cfg-f-type[data-idx="${i}"]`)?.value || f.type,
        unit: wrap.querySelector(`.cfg-f-unit[data-idx="${i}"]`)?.value.trim() || '',
        summaryMetric: Boolean(wrap.querySelector(`.cfg-f-kpi[data-idx="${i}"]`)?.checked),
      }));
      draftBridge = readBridgeConfigurator(wrap);
    };

    wrap.querySelectorAll('[data-close-modal]').forEach(b => b.addEventListener('click', () => wrap.remove()));
    wrap.querySelector('#cfg-add-field-btn')?.addEventListener('click', () => {
      syncDraftFromInputs();
      if (draftFields.length >= MAX_SCHEMA_FIELDS) return;
      draftFields.push({ key: `campo_${draftFields.length + 1}`, label: `Campo ${draftFields.length + 1}`, type: 'text', unit: '', summaryMetric: false });
      paint();
    });
    wrap.querySelectorAll('.cfg-del-field').forEach(btn => {
      btn.addEventListener('click', () => {
        syncDraftFromInputs();
        draftFields.splice(Number(btn.dataset.idx), 1);
        paint();
      });
    });
    wrap.querySelector('[data-bridge-type]')?.addEventListener('change', (e) => {
      syncDraftFromInputs();
      const nextType = e.target.value;
      draftBridge = nextType ? { type: nextType, mapping: {} } : null;
      paint();
    });

    wrap.querySelector('#cfg-delete-col-btn')?.addEventListener('click', async () => {
      if (!confirm(`Eliminare definitivamente la raccolta "${col.name}" e tutti i suoi elementi?`)) return;
      await deleteCollection(col.id);
      selectedCollectionId = null;
      wrap.remove();
      showToast('Raccolta eliminata.', 'info');
      renderCollections(container, router);
    });

    wrap.querySelector('#cfg-save-btn')?.addEventListener('click', () => {
      syncDraftFromInputs();
      const name = wrap.querySelector('#cfg-name')?.value.trim();
      if (!name) { showToast('Inserisci un nome valido.', 'error'); return; }
      updateCollection(col.id, {
        name,
        icon: wrap.querySelector('#cfg-icon')?.value.trim() || '🗂️',
        domain: wrap.querySelector('#cfg-domain')?.value || 'personal',
        description: wrap.querySelector('#cfg-desc')?.value.trim() || '',
        folder_id: wrap.querySelector('#cfg-folder')?.value || null,
        lookup_enabled: Boolean(wrap.querySelector('#cfg-lookup')?.checked),
        schema_fields: draftFields,
        bridge_config: draftBridge,
      });
      wrap.remove();
      showToast('Schema e ponte salvati.', 'success');
      renderCollections(container, router);
    });
  };

  paint();
}

// ---------------------------------------------------------------------------
// MODALE NUOVA RACCOLTA (DA ZERO O IMPORTA CSV/JSON A COSTO ZERO PER RIGA)
// ---------------------------------------------------------------------------

function openNewCollectionModal(container, router, { initialMode = 'scratch', targetCollection = null } = {}) {
  const modalHost = container.querySelector('#collections-modal-host') || document.body;
  let mode = targetCollection ? 'import' : initialMode; // 'scratch' | 'import'
  let preview = null;
  let proposal = null;
  let fileName = '';
  let scratchFields = [
    { key: 'valore', label: 'Valore', type: 'number', unit: '', summaryMetric: true },
    { key: 'note', label: 'Note', type: 'text', unit: '', summaryMetric: false },
  ];
  let scratchBridge = null;
  const folders = listFolders();

  const wrap = document.createElement('div');
  modalHost.appendChild(wrap);

  const paint = () => {
    wrap.innerHTML = `
      <div class="modal-overlay">
        <div class="modal-dialog modal-lg">
          <div class="modal-header">
            <div class="modal-title">${targetCollection ? `Importa CSV/JSON in "${escapeHtml(targetCollection.name)}"` : 'Nuova Raccolta Tipizzata'}</div>
            <button type="button" class="btn btn-sm btn-secondary btn-icon" data-close-modal>${icon('close', 14)}</button>
          </div>

          <div class="modal-body stack-md">
            ${!targetCollection ? `
              <div class="segmented-tabs">
                <button type="button" class="segmented-tab-btn nw-mode-btn ${mode === 'scratch' ? 'active' : ''}" data-mode="scratch">Crea da zero</button>
                <button type="button" class="segmented-tab-btn nw-mode-btn ${mode === 'import' ? 'active' : ''}" data-mode="import">📥 Importa CSV / JSON</button>
              </div>
            ` : ''}

            ${mode === 'scratch' ? `
              <div class="form-row">
                <div class="form-group flex-2 form-group-last">
                  <label class="form-label">Nome Raccolta *</label>
                  <input type="text" id="nw-name" class="form-input" placeholder="es. Alimenti, Ricette, Manutenzione Auto…" />
                </div>
                <div class="form-group flex-1 form-group-last">
                  <label class="form-label">Icona</label>
                  <input type="text" id="nw-icon" class="form-input" value="🗂️" />
                </div>
                <div class="form-group flex-1 form-group-last">
                  <label class="form-label">Dominio</label>
                  <select id="nw-domain" class="form-select">
                    ${Object.entries(CANONICAL_DOMAINS).map(([k, v]) => `<option value="${k}">${v.icon} ${escapeHtml(v.label)}</option>`).join('')}
                  </select>
                </div>
              </div>
              <div class="form-row">
                <div class="form-group flex-2 form-group-last">
                  <label class="form-label">Descrizione</label>
                  <input type="text" id="nw-desc" class="form-input" placeholder="Breve descrizione della raccolta" />
                </div>
                <div class="form-group flex-1 form-group-last">
                  <label class="form-label">Cartella</label>
                  <select id="nw-folder" class="form-select">
                    <option value="">Senza cartella</option>
                    ${folders.map(f => `<option value="${escapeHtml(f.id)}">${escapeHtml(f.icon || '📁')} ${escapeHtml(f.name)}</option>`).join('')}
                  </select>
                </div>
              </div>

              <div class="surface-box stack-sm">
                <div class="row-between">
                  <div class="font-semibold text-sm">Campi Tipizzati (${scratchFields.length}/${MAX_SCHEMA_FIELDS})</div>
                  <button type="button" class="btn btn-sm btn-secondary" id="nw-add-field" ${scratchFields.length >= MAX_SCHEMA_FIELDS ? 'disabled' : ''}>+ Campo</button>
                </div>
                ${scratchFields.map((f, i) => `
                  <div class="form-row align-center">
                    <input type="text" class="form-input form-input-sm flex-2 nw-f-label" data-idx="${i}" value="${escapeHtml(f.label)}" placeholder="Nome campo" />
                    <select class="form-select form-select-sm flex-1 nw-f-type" data-idx="${i}">
                      ${FIELD_TYPES.map(t => `<option value="${t}" ${f.type === t ? 'selected' : ''}>${FIELD_TYPE_META[t].label}</option>`).join('')}
                    </select>
                    <input type="text" class="form-input form-input-sm w-unit nw-f-unit" data-idx="${i}" value="${escapeHtml(f.unit || '')}" placeholder="Unità" />
                    <button type="button" class="btn btn-sm btn-danger btn-icon nw-del-field" data-idx="${i}">×</button>
                  </div>
                `).join('')}
              </div>

              <div id="nw-bridge-host">${renderBridgeConfiguratorHtml(scratchBridge, scratchFields)}</div>
            ` : `
              <!-- IMPORT MAPPER CSV / TSV / JSON -->
              <div class="surface-box stack-sm">
                <div class="text-xs text-secondary">
                  Carica un file CSV/TSV/JSON (anche 13.000+ righe come export MyFitnessPal). L'IA legge <strong>solo le prime 20 righe campione</strong> (1 chiamata); tutte le righe vengono importate in batch deterministici a <strong>0€</strong>.
                </div>
                <div class="row-center gap-2">
                  <label class="btn btn-sm btn-secondary mb-0">
                    ${icon('upload', 13)} <span>Scegli File CSV/JSON</span>
                    <input type="file" id="imp-file-input" accept=".csv,.tsv,.json,.txt" hidden />
                  </label>
                  <span class="text-xs text-tertiary">${fileName ? escapeHtml(fileName) : 'oppure incolla il contenuto qui sotto'}</span>
                </div>
                <textarea id="imp-raw-text" class="form-textarea mono text-xs" rows="4" placeholder="Incolla CSV o JSON e clicca Anteprima…"></textarea>
                <div class="row-end">
                  <button type="button" class="btn btn-sm btn-secondary" id="imp-parse-btn">Analizza Intestazioni (0€)</button>
                </div>
              </div>

              ${preview ? `
                <div class="callout-box callout-info text-xs">
                  Rilevate <strong>${preview.totalRows.toLocaleString('it-IT')} righe</strong> e <strong>${preview.headers.length} colonne</strong> (${escapeHtml(preview.format.toUpperCase())}).
                  Anteprima prime ${preview.sampleRows.length} righe pronta.
                </div>

                <div class="row-between">
                  <div class="cluster-xs">
                    <button type="button" class="btn btn-sm btn-ai" id="imp-ai-propose-btn">${icon('sparkles', 13)} <span>Proponi Schema con IA (1 chiamata sulle 20 righe)</span></button>
                    <button type="button" class="btn btn-sm btn-secondary" id="imp-heuristic-btn">Mappatura Rapida Locale (0€)</button>
                  </div>
                </div>
              ` : ''}

              ${proposal ? `
                <div class="surface-box stack-sm">
                  <div class="font-semibold text-sm text-primary">Mappatura Confermata prima dell'Import</div>
                  ${!targetCollection ? `
                    <div class="form-row">
                      <div class="form-group flex-2 form-group-last">
                        <label class="form-label">Nome Raccolta</label>
                        <input type="text" id="imp-col-name" class="form-input" value="${escapeHtml(proposal.name)}" />
                      </div>
                      <div class="form-group flex-1 form-group-last">
                        <label class="form-label">Colonna Titolo *</label>
                        <select id="imp-title-col" class="form-select">
                          ${preview.headers.map(h => `<option value="${escapeHtml(h)}" ${proposal.title_column === h ? 'selected' : ''}>${escapeHtml(h)}</option>`).join('')}
                        </select>
                      </div>
                    </div>
                  ` : `
                    <div class="form-group form-group-last">
                      <label class="form-label">Colonna Titolo *</label>
                      <select id="imp-title-col" class="form-select">
                        ${preview.headers.map(h => `<option value="${escapeHtml(h)}" ${proposal.title_column === h ? 'selected' : ''}>${escapeHtml(h)}</option>`).join('')}
                      </select>
                    </div>
                  `}

                  <div class="text-xs font-semibold text-secondary">Abbinamento colonne → campi tipizzati (${proposal.schema_fields.length}):</div>
                  <div class="stack-xs">
                    ${proposal.schema_fields.map(f => `
                      <div class="form-row align-center text-xs">
                        <span class="flex-1 font-medium">${escapeHtml(f.label)} <span class="text-tertiary">(${escapeHtml(f.type)}${f.unit ? `, ${escapeHtml(f.unit)}` : ''})</span></span>
                        <select class="form-select form-select-sm flex-1 imp-col-map" data-field-key="${escapeHtml(f.key)}">
                          <option value="">— Ignora —</option>
                          ${preview.headers.map(h => `<option value="${escapeHtml(h)}" ${proposal.column_mapping?.[f.key] === h ? 'selected' : ''}>${escapeHtml(h)}</option>`).join('')}
                        </select>
                      </div>
                    `).join('')}
                  </div>

                  ${!targetCollection ? renderBridgeConfiguratorHtml(proposal.bridge_config, proposal.schema_fields) : ''}
                </div>

                <div id="imp-progress-box" class="callout-box callout-success text-xs" hidden></div>
              ` : ''}
            `}
          </div>

          <div class="modal-footer">
            <button type="button" class="btn btn-secondary" data-close-modal>Annulla</button>
            ${mode === 'scratch'
              ? '<button type="button" class="btn btn-primary" id="nw-create-btn">Crea Raccolta</button>'
              : `<button type="button" class="btn btn-primary" id="imp-run-btn" ${!preview || !proposal ? 'disabled' : ''}>Importa ${preview ? preview.totalRows.toLocaleString('it-IT') : ''} Righe (0€)</button>`}
          </div>
        </div>
      </div>`;

    wrap.querySelectorAll('[data-close-modal]').forEach(b => b.addEventListener('click', () => wrap.remove()));
    wrap.querySelectorAll('.nw-mode-btn').forEach(b => b.addEventListener('click', () => {
      mode = b.dataset.mode;
      paint();
    }));

    if (mode === 'scratch') {
      const syncScratch = () => {
        scratchFields = scratchFields.map((f, i) => ({
          ...f,
          label: wrap.querySelector(`.nw-f-label[data-idx="${i}"]`)?.value.trim() || f.label,
          key: f.key || `campo_${i + 1}`,
          type: wrap.querySelector(`.nw-f-type[data-idx="${i}"]`)?.value || f.type,
          unit: wrap.querySelector(`.nw-f-unit[data-idx="${i}"]`)?.value.trim() || '',
        }));
        scratchBridge = readBridgeConfigurator(wrap);
      };
      wrap.querySelector('#nw-add-field')?.addEventListener('click', () => {
        syncScratch();
        if (scratchFields.length >= MAX_SCHEMA_FIELDS) return;
        scratchFields.push({ key: `campo_${scratchFields.length + 1}`, label: `Campo ${scratchFields.length + 1}`, type: 'text', unit: '' });
        paint();
      });
      wrap.querySelectorAll('.nw-del-field').forEach(btn => btn.addEventListener('click', () => {
        syncScratch();
        scratchFields.splice(Number(btn.dataset.idx), 1);
        paint();
      }));
      wrap.querySelector('[data-bridge-type]')?.addEventListener('change', (e) => {
        syncScratch();
        scratchBridge = e.target.value ? { type: e.target.value, mapping: {} } : null;
        paint();
      });
      wrap.querySelector('#nw-create-btn')?.addEventListener('click', () => {
        syncScratch();
        const name = wrap.querySelector('#nw-name')?.value.trim();
        if (!name) { showToast('Inserisci un nome per la raccolta.', 'error'); return; }
        const created = createCollection({
          name,
          icon: wrap.querySelector('#nw-icon')?.value.trim() || '🗂️',
          domain: wrap.querySelector('#nw-domain')?.value || 'personal',
          description: wrap.querySelector('#nw-desc')?.value.trim() || '',
          folder_id: wrap.querySelector('#nw-folder')?.value || null,
          schema_fields: scratchFields,
          bridge_config: scratchBridge,
        });
        selectedCollectionId = created.id;
        wrap.remove();
        showToast(`Raccolta "${created.name}" creata.`, 'success');
        renderCollections(container, router);
      });
    } else {
      const syncImportFromInputs = () => {
        if (!proposal) return;
        const nameEl = wrap.querySelector('#imp-col-name');
        if (nameEl && nameEl.value.trim()) proposal.name = nameEl.value.trim();
        const titleEl = wrap.querySelector('#imp-title-col');
        if (titleEl && titleEl.value) proposal.title_column = titleEl.value;
        const nextMapping = { ...(proposal.column_mapping || {}) };
        wrap.querySelectorAll('.imp-col-map').forEach(sel => {
          if (sel.value) nextMapping[sel.dataset.fieldKey] = sel.value;
          else delete nextMapping[sel.dataset.fieldKey];
        });
        proposal.column_mapping = nextMapping;
        if (!targetCollection) {
          proposal.bridge_config = readBridgeConfigurator(wrap);
        }
      };

      const alignProposalToTarget = (prop) => {
        if (!targetCollection || !prop) return prop;
        const targetFields = Array.isArray(targetCollection.schema_fields) && targetCollection.schema_fields.length > 0
          ? targetCollection.schema_fields
          : prop.schema_fields;
        const mapped = {};
        const prevMap = prop.column_mapping || {};
        for (const f of targetFields) {
          if (prevMap[f.key]) {
            mapped[f.key] = prevMap[f.key];
          } else {
            const byHeader = (preview?.headers || []).find(h =>
              h.toLowerCase() === f.key.toLowerCase() || h.toLowerCase() === String(f.label || '').toLowerCase(),
            );
            if (byHeader) mapped[f.key] = byHeader;
          }
        }
        return {
          ...prop,
          name: targetCollection.name,
          schema_fields: targetFields,
          column_mapping: mapped,
          bridge_config: targetCollection.bridge_config || null,
        };
      };

      const loadRaw = (text, name = '') => {
        fileName = name || fileName;
        preview = parseTabularPreview(text, { maxSampleRows: 20 });
        if (preview.headers.length === 0) {
          showToast('Nessuna colonna trovata nel testo/file.', 'error');
          preview = null;
          return;
        }
        proposal = alignProposalToTarget(buildHeuristicSchemaProposal(preview, { fileName }));
        paint();
      };

      wrap.querySelector('#imp-file-input')?.addEventListener('change', async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        const text = await file.text();
        loadRaw(text, file.name);
      });

      wrap.querySelector('#imp-parse-btn')?.addEventListener('click', () => {
        const raw = wrap.querySelector('#imp-raw-text')?.value || '';
        if (!raw.trim()) return;
        loadRaw(raw, fileName || 'dati_incollati.csv');
      });

      wrap.querySelector('#imp-heuristic-btn')?.addEventListener('click', () => {
        if (!preview) return;
        proposal = alignProposalToTarget(buildHeuristicSchemaProposal(preview, { fileName }));
        paint();
      });

      wrap.querySelector('#imp-ai-propose-btn')?.addEventListener('click', async (e) => {
        if (!preview) return;
        const btn = e.currentTarget;
        btn.disabled = true;
        btn.textContent = 'Analizzo 20 righe campione…';
        try {
          proposal = alignProposalToTarget(await proposeCollectionSchemaFromSample(preview, { fileName }));
          showToast('Schema proposto dall\'IA (1 chiamata sulle 20 righe campione).', 'success');
          paint();
        } catch (err) {
          btn.disabled = false;
          showToast(err.message, 'error', 5000);
          paint();
        }
      });

      wrap.querySelector('[data-bridge-type]')?.addEventListener('change', (e) => {
        if (!proposal) return;
        syncImportFromInputs();
        proposal.bridge_config = e.target.value ? { type: e.target.value, mapping: {} } : null;
        paint();
      });

      wrap.querySelector('#imp-run-btn')?.addEventListener('click', async (e) => {
        if (!preview || !proposal) return;
        const btn = e.currentTarget;
        btn.disabled = true;
        const progressBox = wrap.querySelector('#imp-progress-box');
        if (progressBox) {
          progressBox.hidden = false;
          progressBox.textContent = 'Avvio importazione batch…';
        }

        const titleCol = wrap.querySelector('#imp-title-col')?.value || proposal.title_column;
        const colMapping = {};
        wrap.querySelectorAll('.imp-col-map').forEach(sel => {
          if (sel.value) colMapping[sel.dataset.fieldKey] = sel.value;
        });

        try {
          const targetCol = targetCollection || createCollection({
            name: wrap.querySelector('#imp-col-name')?.value.trim() || proposal.name,
            description: proposal.description,
            icon: proposal.icon,
            domain: proposal.domain,
            schema_fields: proposal.schema_fields,
            bridge_config: readBridgeConfigurator(wrap) || proposal.bridge_config,
          });

          const res = await importCollectionRowsBatch({
            collectionId: targetCol.id,
            rows: preview.rows,
            schemaFields: targetCol.schema_fields,
            columnMapping: colMapping,
            titleColumn: titleCol,
            secondaryTitleColumn: proposal.secondary_title_column,
            tagsColumn: proposal.tags_column,
            batchSize: 300,
            onProgress: (p) => {
              if (progressBox) {
                progressBox.textContent = `Importate ${p.imported.toLocaleString('it-IT')} / ${p.total.toLocaleString('it-IT')} righe (${p.percent}%) — 0 chiamate AI`;
              }
            },
          });

          selectedCollectionId = targetCol.id;
          wrap.remove();
          showToast(`Importate ${res.imported.toLocaleString('it-IT')} righe in "${targetCol.name}" (${res.batches} batch, 0€).`, 'success', 6000);
          renderCollections(container, router);
        } catch (err) {
          btn.disabled = false;
          showToast(`Errore importazione: ${err.message}`, 'error');
        }
      });
    }
  };

  paint();
}
