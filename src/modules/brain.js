// src/modules/brain.js
// Interfaccia Utente "Second Brain" — Architettura Cognitiva Tri-Layer Ibrida (macOS Native Productivity Craft)

import { store } from '../services/store.js';
import {
  BRAIN_DOMAINS,
  NODE_TYPE_META,
  proposeKnowledge,
  commitKnowledge,
  upsertFact,
  updateFact,
  deleteFact,
  invalidateFact,
  updateMemory,
  updateNode,
  deleteNode,
  updateEdge,
  deleteEdge,
  syncClientToBrain,
} from '../services/brain.js';
import { formatDateTime, escapeHtml } from '../utils/formatters.js';
import { icon } from '../utils/icons.js';
import { mountForceGraph3D } from '../utils/three-scenes.js';
import { openFormModal } from '../utils/form-modal.js';
import { showToast } from '../utils/toast.js';
import { mountBrainChat } from './brain-chat.js';
import { mountBrainSources } from './brain-sources.js';
import { mountWaitingTab } from './waiting-ui.js';
import { getPendingWaitingCount } from '../services/waiting.js';
import { openAiTracesModal } from './ai-traces-modal.js';

const FACT_CATEGORIES = [
  { value: 'rule', label: 'Regola (vale sempre nelle risposte)' },
  { value: 'preference', label: 'Preferenza (vale sempre nelle risposte)' },
  { value: 'status', label: 'Stato' },
  { value: 'metric', label: 'Numero / misura' },
  { value: 'client_info', label: 'Informazione su un cliente' },
];
const DOMAIN_OPTIONS = Object.entries(BRAIN_DOMAINS).map(([value, meta]) => ({ value, label: `${meta.icon} ${meta.label}` }));
const NODE_TYPE_OPTIONS = Object.entries(NODE_TYPE_META).map(([value, meta]) => ({ value, label: `${meta.icon} ${meta.label}` }));

let activeTab = 'ask'; // 'ask' | 'sources' | 'memories' | 'facts' | 'graph'
let activeGraph3DInstance = null;
let selectedDomainCapture = 'work';
let memoryDomainFilter = 'all';
let memoryTagFilter = '';
let memorySearchText = '';
let graphTypeFilter = 'all';
let selectedGraphNodeId = null;
let lastIngestFeedback = null;
let expandedHistoryKey = null; // "subject::fact_key"

export function renderBrain(container, router) {
  const allClients = store.getAll('clients');
  const existingNodes = store.getAll('brain_nodes');
  if (allClients.length > 0 && existingNodes.length === 0) {
    allClients.forEach(c => syncClientToBrain(c));
  }

  // Preserve memory search focus across live keystrokes
  const activeEl = document.activeElement;
  const restoreMemSearch = activeEl?.id === 'brain-mem-search';
  const selStart = restoreMemSearch ? activeEl.selectionStart : null;
  const selEnd = restoreMemSearch ? activeEl.selectionEnd : null;

  const memories = store.getAll('brain_memories').filter(m => !m.document_id);
  const documents = store.getAll('brain_documents');
  const activeFacts = store.getActiveFacts();
  const allFacts = store.getAll('brain_facts');
  const { nodes, edges } = store.getBrainGraph();
  const pendingWaiting = getPendingWaitingCount();

  const tabs = [
    { id: 'ask', label: 'Chiedi', count: null },
    { id: 'waiting', label: 'Waiting', count: pendingWaiting, highlight: pendingWaiting > 0 },
    { id: 'sources', label: 'Fonti', count: documents.length },
    { id: 'memories', label: 'Note', count: memories.length },
    { id: 'facts', label: 'Fatti', count: activeFacts.length },
    { id: 'graph', label: 'Mappa', count: nodes.length },
  ];

  container.innerHTML = `
    <details class="ux-guide-callout">
      <summary>
        <span>${icon('info', 14)} <span>Come funziona il Second Brain</span></span>
      </summary>
      <div class="callout-body">
        <strong>Chiedi</strong>: fai una domanda e rispondo usando solo quello che so di te, mostrando le fonti.
        <strong>Fonti</strong>: i documenti e le vecchie chat che hai importato.
        <strong>Note</strong>: appunti scritti a mano.
        <strong>Fatti</strong>: informazioni e regole stabili su di te (con lo storico di come sono cambiate).
        <strong>Mappa</strong>: i collegamenti tra persone, clienti, strumenti e idee.
      </div>
    </details>

    <div class="row-between mb-4">
      <div class="segmented-tabs" role="tablist" aria-label="Sezioni Second Brain">
        ${tabs.map(t => `
          <button type="button" class="segmented-tab-btn brain-tab-btn ${activeTab === t.id ? 'active' : ''}" data-tab="${t.id}">
            <span>${t.label}</span>
            ${t.count !== null ? `<span class="badge ${t.highlight ? 'badge-yellow' : 'badge-gray'} badge-sm mono">${t.count}</span>` : ''}
          </button>`).join('')}
      </div>
      <button type="button" class="btn btn-sm btn-secondary" id="brain-open-traces-btn" title="Apri ispettore chiamate, costi, latenze e system prompt">
        ${icon('activity', 14)}
        <span>Log & Trace IA</span>
      </button>
    </div>

    <div id="brain-tab-content">
      ${activeTab === 'ask' ? '<div id="brain-chat-root"></div>' : ''}
      ${activeTab === 'waiting' ? '<div id="brain-waiting-root"></div>' : ''}
      ${activeTab === 'sources' ? '<div id="brain-sources-root"></div>' : ''}
      ${activeTab === 'memories' ? renderIngestCard() + renderMemoriesTab(memories) : ''}
      ${activeTab === 'facts' ? renderFactsTab(activeFacts, allFacts) : ''}
      ${activeTab === 'graph' ? renderGraphTab(nodes, edges) : ''}
    </div>
  `;

  if (restoreMemSearch) {
    const memSearch = container.querySelector('#brain-mem-search');
    if (memSearch) {
      memSearch.focus();
      if (selStart !== null && selEnd !== null) {
        try { memSearch.setSelectionRange(selStart, selEnd); } catch (_) { /* ignore */ }
      }
    }
  }

  if (activeTab === 'ask') mountBrainChat(container.querySelector('#brain-chat-root'), router);
  if (activeTab === 'waiting') mountWaitingTab(container.querySelector('#brain-waiting-root'), router, () => renderBrain(container, router));
  if (activeTab === 'sources') mountBrainSources(container.querySelector('#brain-sources-root'), router, () => renderBrain(container, router));

  container.querySelector('#brain-open-traces-btn')?.addEventListener('click', () => openAiTracesModal());
  bindBrainEvents(container, router);
}

function renderIngestCard() {
  return `
    <div class="card">
      <div class="card-header">
        <div class="cluster-md">
          <div class="ai-inspector-glyph" aria-hidden="true">${icon('brain', 16)}</div>
          <div>
            <div class="card-title">Aggiungi una nota</div>
            <div class="text-xs text-tertiary">Scrivi un appunto: ne ricavo i fatti da ricordare e te li mostro prima di salvare.</div>
          </div>
        </div>
      </div>

      <div class="cluster-sm mb-3">
        ${Object.entries(BRAIN_DOMAINS).map(([key, meta]) => `
          <button type="button" class="btn btn-sm brain-domain-pill ${selectedDomainCapture === key ? 'btn-primary' : 'btn-secondary'}" data-domain="${key}">
            <span>${meta.icon}</span>
            <span>${escapeHtml(meta.label)}</span>
          </button>
        `).join('')}
      </div>

      <form id="brain-ingest-form">
        <div class="form-row mb-2">
          <div class="flex-2">
            <input type="text" id="brain-ingest-title" class="form-input" placeholder="Titolo breve (facoltativo)" />
          </div>
          <div class="flex-1">
            <input type="text" id="brain-ingest-tags" class="form-input" placeholder="Etichette, separate da virgola" />
          </div>
        </div>
        <div class="form-group">
          <textarea id="brain-ingest-text" class="form-textarea" rows="3" required placeholder="Es: 'TechCorp usa Next.js e Supabase, canone 450€/mese.' oppure 'Da oggi obiettivo 2450 kcal al giorno.'"></textarea>
        </div>
        <div class="row-between">
          <button type="button" id="brain-voice-dictate-btn" class="btn btn-sm btn-secondary">
            ${icon('mic', 13)}
            <span>Dettatura Vocale</span>
          </button>
          <button type="submit" id="brain-ingest-submit-btn" class="btn btn-ai">
            ${icon('sparkles', 14)}
            <span>Memorizza</span>
          </button>
        </div>
      </form>

      ${lastIngestFeedback ? renderIngestFeedbackBanner(lastIngestFeedback) : ''}
    </div>
  `;
}

function openBrainPreview({ args, proposal, onSaved }) {
  const host = document.createElement('div');
  const facts = proposal.facts || [];
  const edges = proposal.edges || [];
  const engineBox = `<div class="notice ok">Letto dall'IA${proposal.model ? ` (${escapeHtml(proposal.model)})` : ''}. Controlla e conferma.</div>`;

  host.innerHTML = `
    <div class="modal-overlay" id="brain-preview-overlay">
      <div class="modal-dialog">
        <div class="modal-header">
          <div class="modal-title">Cosa ho capito</div>
          <button type="button" class="btn btn-sm btn-secondary btn-icon" data-bp-close aria-label="Chiudi">${icon('close', 14)}</button>
        </div>
        <div class="modal-body">
          ${engineBox}
          <p class="muted mb-2">Riassunto: <strong class="text-primary">${escapeHtml(proposal.summary || '—')}</strong></p>
          <h4 class="section-h">Fatti da ricordare (${facts.length})</h4>
          ${facts.length === 0 ? '<p class="muted">Nessun fatto trovato. Il testo verrà salvato comunque come nota.</p>' : `
            <ul class="check-list">
              ${facts.map((f, i) => `
                <li><label><input type="checkbox" data-bp-fact="${i}" checked />
                  <span><strong>${escapeHtml(f.subject)}</strong> · ${escapeHtml(f.fact_key)} = <strong>${escapeHtml(f.fact_value)}</strong></span></label></li>`).join('')}
            </ul>`}
          ${edges.length ? `
            <h4 class="section-h">Collegamenti (${edges.length})</h4>
            <ul class="check-list">
              ${edges.map((e, i) => `
                <li><label><input type="checkbox" data-bp-edge="${i}" checked />
                  <span>${escapeHtml(e.source_label || e.source)} → ${escapeHtml(e.relation_type || 'collegato a')} → ${escapeHtml(e.target_label || e.target)}</span></label></li>`).join('')}
            </ul>` : ''}
        </div>
        <div class="modal-footer">
          <button type="button" class="btn btn-secondary" data-bp-close>Annulla, non salvare</button>
          <button type="button" class="btn btn-primary" data-bp-save>Salva</button>
        </div>
      </div>
    </div>`;
  document.body.appendChild(host);

  const overlay = host.querySelector('#brain-preview-overlay');
  const close = () => host.remove();
  host.querySelectorAll('[data-bp-close]').forEach(b => b.addEventListener('click', close));

  let downOnBackdrop = false;
  overlay.addEventListener('mousedown', (e) => { downOnBackdrop = (e.target === overlay); });
  overlay.addEventListener('mouseup', (e) => {
    if (downOnBackdrop && e.target === overlay) close();
    downOnBackdrop = false;
  });

  host.querySelector('[data-bp-save]').addEventListener('click', async (ev) => {
    const btn = ev.currentTarget;
    btn.disabled = true;
    btn.textContent = 'Salvo…';
    try {
      const keepF = new Set([...host.querySelectorAll('[data-bp-fact]:checked')].map(el => Number(el.dataset.bpFact)));
      const keepE = new Set([...host.querySelectorAll('[data-bp-edge]:checked')].map(el => Number(el.dataset.bpEdge)));
      const filtered = {
        ...proposal,
        facts: facts.filter((_, i) => keepF.has(i)),
        edges: edges.filter((_, i) => keepE.has(i)),
      };
      const res = await commitKnowledge(args, filtered);
      close();
      onSaved(res);
    } catch (err) {
      btn.disabled = false;
      btn.textContent = 'Salva';
      alert('Salvataggio non riuscito: ' + err.message);
    }
  });
}

function renderIngestFeedbackBanner(fb) {
  return `
    <div class="callout-box callout-success mt-3">
      <div class="row-between mb-2">
        <strong>Salvato${fb.engine === 'local' ? ' (senza IA)' : ''}</strong>
        <button type="button" id="close-ingest-fb-btn" class="btn btn-sm btn-ghost btn-icon" aria-label="Chiudi">${icon('close', 13)}</button>
      </div>
      <div class="text-sm mb-2">
        <strong>Memoria:</strong> "${escapeHtml(fb.memory.title)}" (${escapeHtml(BRAIN_DOMAINS[fb.memory.domain]?.label || fb.memory.domain)})
      </div>
      ${fb.facts.length > 0 ? `
        <div class="mb-2">
          <div class="font-semibold text-xs mb-2">Fatti Atomici Estratti/Aggiornati (${fb.facts.length})</div>
          <div class="stack-xs">
            ${fb.facts.map(f => `
              <div class="surface-box-white text-sm text-primary">
                <strong>[${escapeHtml(f.subject)}]</strong> <code class="code-key-chip">${escapeHtml(f.fact_key)}</code> = <strong>${escapeHtml(f.fact_value)}</strong>
                ${f.action === 'superseded' && f.previousFact ? `
                  <span class="badge badge-yellow badge-sm">Era "${escapeHtml(f.previousFact.fact_value)}"</span>
                ` : `<span class="badge badge-green badge-sm">${f.action === 'unchanged' ? 'Confermato' : 'Nuovo'}</span>`}
              </div>
            `).join('')}
          </div>
        </div>
      ` : ''}
      ${fb.edges.length > 0 ? `
        <div>
          <div class="font-semibold text-xs mb-2">Relazioni Grafo Aggiunte (${fb.edges.length})</div>
          <div class="cluster-xs">
            ${fb.edges.map(e => {
              const src = store.getById('brain_nodes', e.source_node_id);
              const tgt = store.getById('brain_nodes', e.target_node_id);
              return `<span class="badge badge-blue badge-sm mono">[${escapeHtml(src?.label || '?')}] → (${escapeHtml(e.relation_type)}) → [${escapeHtml(tgt?.label || '?')}]</span>`;
            }).join('')}
          </div>
        </div>
      ` : ''}
    </div>
  `;
}

function renderFactsTab(activeFacts) {
  const groupedBySubject = {};
  activeFacts.forEach(f => {
    const subj = f.subject || 'Generale';
    if (!groupedBySubject[subj]) groupedBySubject[subj] = [];
    groupedBySubject[subj].push(f);
  });

  return `
    ${Object.keys(groupedBySubject).length === 0 ? `
      <div class="card empty-state">
        Nessun fatto salvato. Aggiungi una nota, importa una fonte o salva una regola dalla chat.
      </div>
    ` : `
      <div class="grid-2">
        ${Object.entries(groupedBySubject).map(([subject, factsList]) => `
          <div class="card card-mb-0">
            <div class="card-header card-header-bordered">
              <div class="card-title">
                ${subject.toLowerCase() === 'antonio' || subject.toLowerCase() === 'io' ? icon('user', 16) : (subject.toLowerCase() === 'allenamento' ? icon('body', 16) : icon('building', 16))}
                <span>${escapeHtml(subject)}</span>
              </div>
              <span class="badge badge-green mono">${factsList.length} fatti attivi</span>
            </div>

            <div class="stack-sm">
              ${factsList.map(f => {
                const history = store.getFactHistory(f.subject, f.fact_key);
                const histKey = `${f.subject.toLowerCase()}::${f.fact_key.toLowerCase()}`;
                const isHistoryOpen = expandedHistoryKey === histKey;

                return `
                  <div class="surface-box">
                    <div class="row-between-start">
                      <div class="min-w-0 flex-1">
                        <div class="cluster-sm">
                          <code class="code-key-chip">${escapeHtml(f.fact_key)}</code>
                          <span class="badge badge-gray badge-sm">${escapeHtml(f.category)}</span>
                        </div>
                        <div class="font-semibold text-base text-primary mt-2">
                          ${escapeHtml(f.fact_value)}
                        </div>
                        <div class="text-xs text-tertiary mt-1 mono">
                          Attivo dal: ${formatDateTime(f.valid_from || f.created_at)}
                        </div>
                      </div>

                      <div class="row-actions">
                        <button type="button" class="btn btn-sm btn-secondary btn-icon fact-edit-btn" data-id="${f.id}" title="Modifica" aria-label="Modifica">${icon('edit', 13)}</button>
                        <button
                          type="button"
                          class="btn btn-sm ${history.length > 1 ? 'btn-primary' : 'btn-secondary'} fact-history-btn"
                          data-histkey="${escapeHtml(histKey)}"
                          title="Vedi evoluzione storica nel tempo"
                        >
                          ${icon('clock', 12)}
                          <span class="mono">${history.length}</span>
                        </button>
                        <button type="button" class="btn btn-sm btn-secondary btn-icon fact-invalidate-btn" data-id="${f.id}" title="Non vale più: sposta nello storico" aria-label="Archivia nello storico">⏸</button>
                        <button type="button" class="btn btn-sm btn-danger btn-icon fact-delete-btn" data-id="${f.id}" title="Elimina del tutto" aria-label="Elimina">${icon('trash', 13)}</button>
                      </div>
                    </div>

                    ${isHistoryOpen ? `
                      <div class="mt-3 pt-3 border-top-subtle">
                        <div class="section-h section-h-first">Evoluzione temporale (${history.length} versioni)</div>
                        <div class="stack-xs">
                          ${history.map((h, idx) => `
                            <div class="list-row ${h.is_active ? '' : 'list-row-subtle'} text-xs">
                              <div class="cluster-sm min-w-0 flex-1">
                                <span class="badge ${h.is_active ? 'badge-green' : 'badge-gray'} badge-sm">
                                  ${h.is_active ? 'ATTIVO ORA' : `STORICO v${history.length - idx}`}
                                </span>
                                <strong class="text-primary">${escapeHtml(h.fact_value)}</strong>
                              </div>
                              <div class="text-tertiary mono">
                                ${formatDateTime(h.valid_from || h.created_at)}
                                ${h.valid_to ? ` → ${formatDateTime(h.valid_to)}` : ''}
                              </div>
                            </div>
                          `).join('')}
                        </div>
                      </div>
                    ` : ''}
                  </div>
                `;
              }).join('')}
            </div>
          </div>
        `).join('')}
      </div>
    `}
  `;
}

function renderMemoriesTab(memories) {
  const allTags = Array.from(
    new Set(memories.flatMap(m => Array.isArray(m.tags) ? m.tags : []))
  );

  const filtered = memories.filter(m => {
    if (memoryDomainFilter !== 'all' && m.domain !== memoryDomainFilter) return false;
    if (memoryTagFilter && (!Array.isArray(m.tags) || !m.tags.includes(memoryTagFilter))) return false;
    if (memorySearchText) {
      const q = memorySearchText.toLowerCase();
      const matchTitle = (m.title || '').toLowerCase().includes(q);
      const matchContent = (m.content || '').toLowerCase().includes(q);
      return matchTitle || matchContent;
    }
    return true;
  });

  return `
    <div class="card filter-bar-card">
      <div class="filter-toolbar">
        <div class="filter-toolbar-left">
          <input
            type="search"
            id="brain-mem-search"
            class="form-input max-w-input"
            placeholder="Cerca nelle note..."
            value="${escapeHtml(memorySearchText)}"
            aria-label="Cerca nelle note"
          />
          <select id="brain-mem-domain-filter" class="form-select max-w-input" aria-label="Filtra dominio">
            <option value="all" ${memoryDomainFilter === 'all' ? 'selected' : ''}>Tutti i domini</option>
            ${Object.entries(BRAIN_DOMAINS).map(([k, v]) => `
              <option value="${k}" ${memoryDomainFilter === k ? 'selected' : ''}>${v.icon} ${escapeHtml(v.label)}</option>
            `).join('')}
          </select>
          <select id="brain-mem-tag-filter" class="form-select max-w-narrow" aria-label="Filtra tag">
            <option value="">Tutti i tag</option>
            ${allTags.map(t => `<option value="${escapeHtml(t)}" ${memoryTagFilter === t ? 'selected' : ''}>#${escapeHtml(t)}</option>`).join('')}
          </select>
        </div>
        <div class="muted mono">${filtered.length} note</div>
      </div>
    </div>

    ${filtered.length === 0 ? `
      <div class="card empty-state">
        Nessuna nota trovata.
      </div>
    ` : `
      <div class="grid-3">
        ${filtered.map(m => {
          const domMeta = BRAIN_DOMAINS[m.domain] || BRAIN_DOMAINS.work;
          return `
            <div class="card kpi-card">
              <div>
                <div class="row-between mb-2">
                  <span class="badge ${domMeta.badge}">${domMeta.icon} ${escapeHtml(domMeta.label)}</span>
                  <div class="row-actions">
                    ${m.embedding_source === 'local' || !m.embedding ? '<span class="badge badge-yellow badge-sm" title="Ricerca per significato non attiva su questa nota: ricalcola da Impostazioni → Avanzate">solo parole</span>' : ''}
                    <button type="button" class="btn btn-sm btn-secondary btn-icon edit-memory-btn" data-id="${m.id}" title="Modifica" aria-label="Modifica">${icon('edit', 13)}</button>
                    <button type="button" class="btn btn-sm btn-danger btn-icon delete-memory-btn" data-id="${m.id}" title="Sposta nel cestino" aria-label="Sposta nel cestino">${icon('trash', 13)}</button>
                  </div>
                </div>

                <div class="font-semibold text-md text-primary mb-2">
                  ${escapeHtml(m.title || 'Nota')}
                </div>

                <div class="text-base text-secondary pre-wrap mb-3">${escapeHtml(m.content)}</div>
              </div>

              <div>
                ${Array.isArray(m.tags) && m.tags.length > 0 ? `
                  <div class="cluster-xs mb-2">
                    ${m.tags.map(t => `<span class="badge badge-gray badge-sm">#${escapeHtml(t)}</span>`).join('')}
                  </div>
                ` : ''}
                <div class="row-between pt-3 border-top-subtle text-xs text-tertiary">
                  <span>Fonte: ${escapeHtml(m.source_type || 'manual')}</span>
                  <span class="mono">${formatDateTime(m.created_at)}</span>
                </div>
              </div>
            </div>
          `;
        }).join('')}
      </div>
    `}
  `;
}

function renderGraphTab(nodes, edges) {
  const filteredNodes = nodes.filter(n => graphTypeFilter === 'all' || n.node_type === graphTypeFilter);
  const selectedNode = selectedGraphNodeId ? nodes.find(n => n.id === selectedGraphNodeId) : (filteredNodes[0] || null);

  let directEdges = [];
  let indirectEdges = [];
  if (selectedNode) {
    const hop1NeighborIds = new Set();
    directEdges = edges.filter(e => {
      if (e.source_node_id === selectedNode.id) {
        hop1NeighborIds.add(e.target_node_id);
        return true;
      }
      if (e.target_node_id === selectedNode.id) {
        hop1NeighborIds.add(e.source_node_id);
        return true;
      }
      return false;
    });

    const directEdgeIds = new Set(directEdges.map(e => e.id));
    indirectEdges = edges.filter(e => {
      if (directEdgeIds.has(e.id)) return false;
      return hop1NeighborIds.has(e.source_node_id) || hop1NeighborIds.has(e.target_node_id);
    });
  }

  return `
    <div class="card brain-graph-stage">
      <div class="brain-graph-header">
        <div class="cluster-sm">
          ${icon('network', 15)}
          <span class="font-semibold">Mappa Spaziale 3D • Knowledge Graph Relazionale</span>
        </div>
        <span class="brain-stage-pill mono">${filteredNodes.length} nodi • ${edges.length} relazioni</span>
      </div>
      <div id="brain-graph-3d-canvas" class="brain-graph-canvas"></div>
    </div>

    <div class="grid-2">
      <!-- Mappa Nodi -->
      <div class="card card-mb-0">
        <div class="card-header">
          <div class="card-title">
            <span>Nodi del Grafo</span>
            <span class="badge badge-gray mono">${filteredNodes.length}</span>
          </div>
          <select id="brain-graph-type-filter" class="form-select max-w-narrow" aria-label="Filtra tipo nodo">
            <option value="all" ${graphTypeFilter === 'all' ? 'selected' : ''}>Tutti i tipi</option>
            ${Object.entries(NODE_TYPE_META).map(([k, v]) => `
              <option value="${k}" ${graphTypeFilter === k ? 'selected' : ''}>${v.icon} ${escapeHtml(v.label)}</option>
            `).join('')}
          </select>
        </div>

        <div class="text-xs text-tertiary mb-3">
          Clicca su un nodo per esplorare le relazioni dirette (1° Hop) e indirette (2° Hop).
        </div>

        ${filteredNodes.length === 0 ? `
          <div class="empty-state empty-state-compact">
            Nessun nodo nella mappa. Per aggiungerne a mano: Impostazioni → Avanzate.
          </div>
        ` : `
          <div class="cluster-sm">
            ${filteredNodes.map(n => {
              const meta = NODE_TYPE_META[n.node_type] || NODE_TYPE_META.concept;
              const isSelected = selectedNode && selectedNode.id === n.id;
              const connCount = edges.filter(e => e.source_node_id === n.id || e.target_node_id === n.id).length;

              return `
                <button
                  type="button"
                  class="graph-node-chip ${isSelected ? 'is-selected' : ''}"
                  data-id="${n.id}"
                >
                  <span>${meta.icon}</span>
                  <span>${escapeHtml(n.label)}</span>
                  <span class="text-xs text-tertiary mono">(${connCount})</span>
                </button>
              `;
            }).join('')}
          </div>
        `}
      </div>

      <!-- Ispettore Relazioni del Nodo Selezionato -->
      <div class="card card-mb-0">
        ${!selectedNode ? `
          <div class="empty-state">
            Seleziona un nodo a sinistra per visualizzare la rete di relazioni.
          </div>
        ` : `
          <div class="card-header card-header-bordered">
            <div>
              <span class="badge badge-gray">
                ${(NODE_TYPE_META[selectedNode.node_type] || NODE_TYPE_META.concept).icon} ${escapeHtml((NODE_TYPE_META[selectedNode.node_type] || NODE_TYPE_META.concept).label)}
              </span>
              <div class="text-lg font-bold text-primary mt-1">${escapeHtml(selectedNode.label)}</div>
            </div>
            <div class="stack-xs">
              <div class="row-actions">
                <button type="button" class="btn btn-sm btn-secondary graph-node-edit-btn" data-id="${selectedNode.id}" title="Rinomina o cambia tipo">${icon('edit', 13)} <span>Modifica</span></button>
                <button type="button" class="btn btn-sm btn-danger graph-node-delete-btn" data-id="${selectedNode.id}" title="Elimina il nodo e i suoi collegamenti">${icon('trash', 13)} <span>Elimina</span></button>
              </div>
              <div class="text-xs text-tertiary text-right mono">${directEdges.length} dirette • ${indirectEdges.length} indirette</div>
            </div>
          </div>

          <div class="mb-4">
            <div class="section-h section-h-first">Connessioni Dirette (1° Hop)</div>
            ${directEdges.length === 0 ? `
              <div class="text-sm text-tertiary italic">Nessuna connessione diretta</div>
            ` : `
              <div class="stack-xs">
                ${directEdges.map(e => `
                  <div class="list-row list-row-subtle">
                    <div class="text-sm min-w-0 flex-1">
                      <strong>[${escapeHtml(e.source_label)}]</strong>
                      <span class="mono text-accent font-semibold"> → (${escapeHtml(e.relation_type)}) → </span>
                      <strong>[${escapeHtml(e.target_label)}]</strong>
                    </div>
                    <div class="row-actions">
                      <span class="badge badge-gray badge-sm mono">peso: ${e.weight}</span>
                      <button type="button" class="btn btn-sm btn-secondary btn-icon graph-edge-edit-btn" data-id="${e.id}" title="Modifica collegamento" aria-label="Modifica">${icon('edit', 13)}</button>
                      <button type="button" class="btn btn-sm btn-danger btn-icon graph-edge-delete-btn" data-id="${e.id}" title="Elimina collegamento" aria-label="Elimina">${icon('trash', 13)}</button>
                    </div>
                  </div>
                `).join('')}
              </div>
            `}
          </div>

          <div>
            <div class="section-h section-h-first text-ai">Correlazioni Indirette Scoperte (2° Hop)</div>
            ${indirectEdges.length === 0 ? `
              <div class="text-sm text-tertiary italic">Nessuna correlazione a 2 hop da questo nodo</div>
            ` : `
              <div class="stack-xs">
                ${indirectEdges.map(e => `
                  <div class="list-row">
                    <div class="text-sm min-w-0 flex-1">
                      <strong>[${escapeHtml(e.source_label)}]</strong>
                      <span class="mono text-ai font-semibold"> → (${escapeHtml(e.relation_type)}) → </span>
                      <strong>[${escapeHtml(e.target_label)}]</strong>
                    </div>
                    <div class="row-actions">
                      <span class="badge badge-purple badge-sm mono">2° Hop</span>
                      <button type="button" class="btn btn-sm btn-secondary btn-icon graph-edge-edit-btn" data-id="${e.id}" title="Modifica collegamento" aria-label="Modifica">${icon('edit', 13)}</button>
                      <button type="button" class="btn btn-sm btn-danger btn-icon graph-edge-delete-btn" data-id="${e.id}" title="Elimina collegamento" aria-label="Elimina">${icon('trash', 13)}</button>
                    </div>
                  </div>
                `).join('')}
              </div>
            `}
          </div>
        `}
      </div>
    </div>
  `;
}

function bindBrainEvents(container, router) {
  // Dispose previous WebGL instance properly (.dispose, not .destroy)
  activeGraph3DInstance?.dispose?.();
  activeGraph3DInstance = null;

  const graph3DCanvas = container.querySelector('#brain-graph-3d-canvas');
  const reducedMotion = Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);

  if (graph3DCanvas && activeTab === 'graph' && !reducedMotion) {
    const { nodes, edges } = store.getBrainGraph();
    const filteredNodes = nodes.filter(n => graphTypeFilter === 'all' || n.node_type === graphTypeFilter);
    const activeSel = selectedGraphNodeId || (filteredNodes[0]?.id ?? null);
    activeGraph3DInstance = mountForceGraph3D(graph3DCanvas, {
      nodes: filteredNodes,
      edges,
      selectedNodeId: activeSel,
      onSelectNode: (clickedId) => {
        selectedGraphNodeId = clickedId;
        renderBrain(container, router);
      },
    });
  } else if (graph3DCanvas && activeTab === 'graph') {
    graph3DCanvas.innerHTML = '<div class="empty-state text-tertiary">Animazione 3D disattivata per preferenza Movimento Ridotto. Usa la lista nodi sottostante.</div>';
  }

  container.querySelectorAll('.brain-domain-pill').forEach(btn => {
    btn.addEventListener('click', () => {
      selectedDomainCapture = btn.getAttribute('data-domain');
      renderBrain(container, router);
    });
  });

  const voiceBtn = container.querySelector('#brain-voice-dictate-btn');
  if (voiceBtn) {
    voiceBtn.addEventListener('click', () => {
      const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (!SpeechRecognition) {
        alert('Il tuo browser non supporta la dettatura vocale diretta. Puoi scrivere nella casella di testo.');
        return;
      }
      const recognition = new SpeechRecognition();
      recognition.lang = 'it-IT';
      recognition.interimResults = false;
      voiceBtn.innerHTML = `${icon('mic', 13)} <span>In ascolto...</span>`;
      recognition.onresult = (event) => {
        const transcript = event.results[0][0].transcript;
        const txtEl = container.querySelector('#brain-ingest-text');
        if (txtEl) {
          txtEl.value = (txtEl.value ? `${txtEl.value} ` : '') + transcript;
        }
      };
      recognition.onend = () => {
        voiceBtn.innerHTML = `${icon('mic', 13)} <span>Dettatura Vocale</span>`;
      };
      recognition.start();
    });
  }

  const ingestForm = container.querySelector('#brain-ingest-form');
  if (ingestForm) {
    ingestForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const title = container.querySelector('#brain-ingest-title')?.value.trim() || '';
      const text = container.querySelector('#brain-ingest-text')?.value.trim() || '';
      const tagsRaw = container.querySelector('#brain-ingest-tags')?.value || '';
      const tags = tagsRaw.split(',').map(s => s.trim()).filter(Boolean);

      if (!text) return;

      const submitBtn = container.querySelector('#brain-ingest-submit-btn');
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.innerHTML = `${icon('sparkles', 14)} <span>Leggo il testo…</span>`;
      }

      try {
        const args = { title, text, domain: selectedDomainCapture, sourceType: 'manual', tags };
        const proposal = await proposeKnowledge(args);
        if (submitBtn) {
          submitBtn.disabled = false;
          submitBtn.innerHTML = `${icon('sparkles', 14)} <span>Memorizza</span>`;
        }
        openBrainPreview({
          args,
          proposal,
          onSaved: (res) => {
            lastIngestFeedback = res;
            renderBrain(container, router);
          },
        });
      } catch (err) {
        alert('L\'IA non ha risposto, non ho salvato nulla.\n\n' + err.message + '\n\nIl testo è ancora nella casella. Controlla Impostazioni → Verifica IA.');
        if (submitBtn) {
          submitBtn.disabled = false;
          submitBtn.innerHTML = `${icon('sparkles', 14)} <span>Memorizza</span>`;
        }
      }
    });
  }

  container.querySelector('#close-ingest-fb-btn')?.addEventListener('click', () => {
    lastIngestFeedback = null;
    renderBrain(container, router);
  });

  container.querySelectorAll('.brain-tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      activeTab = btn.getAttribute('data-tab');
      renderBrain(container, router);
    });
  });

  // Fatti
  container.querySelectorAll('.fact-edit-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const f = store.getById('brain_facts', btn.getAttribute('data-id'));
      if (!f) return;
      openFormModal({
        title: 'Modifica fatto',
        fields: [
          { id: 'subject', label: 'Di chi o di cosa parla', value: f.subject, required: true },
          { id: 'fact_key', label: 'Che cosa (chiave)', value: f.fact_key, required: true, hint: 'Una parola o due, es. target_kcal, tariffa_oraria' },
          { id: 'fact_value', label: 'Valore', value: f.fact_value, required: true },
          { id: 'category', label: 'Tipo', type: 'select', value: f.category, options: FACT_CATEGORIES },
          { id: 'keep_history', label: 'È cambiato davvero: conserva il valore di prima nello storico', type: 'checkbox', value: true, hint: 'Togli la spunta se stai solo correggendo un errore di scrittura.' },
        ],
        submitLabel: 'Salva',
        onSubmit: (v) => {
          const valueChanged = v.fact_value.trim() !== String(f.fact_value).trim();
          const sameIdentity = v.subject.trim().toLowerCase() === String(f.subject).toLowerCase() && v.fact_key.trim().toLowerCase() === String(f.fact_key).toLowerCase();
          if (valueChanged && v.keep_history && sameIdentity) {
            upsertFact({ subject: v.subject, fact_key: v.fact_key, fact_value: v.fact_value, category: v.category });
            expandedHistoryKey = `${v.subject.trim().toLowerCase()}::${f.fact_key.toLowerCase()}`;
          } else {
            updateFact(f.id, v);
          }
          renderBrain(container, router);
        },
      });
    });
  });

  container.querySelectorAll('.fact-history-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const key = btn.getAttribute('data-histkey');
      expandedHistoryKey = expandedHistoryKey === key ? null : key;
      renderBrain(container, router);
    });
  });

  container.querySelectorAll('.fact-invalidate-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-id');
      if (confirm('Questo fatto non vale più? Resta consultabile nello storico, ma non viene più usato nelle risposte.')) {
        invalidateFact(id);
        renderBrain(container, router);
      }
    });
  });

  container.querySelectorAll('.fact-delete-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      if (!confirm('Eliminare del tutto questo fatto? Se ne aveva sostituito uno precedente, quello torna attivo.')) return;
      const res = deleteFact(btn.getAttribute('data-id'));
      if (res?.restored) showToast(`Eliminato. È tornato attivo il valore di prima: ${res.restored.fact_value}`, 'info', 5000);
      renderBrain(container, router);
    });
  });

  // Memorie
  container.querySelector('#brain-mem-search')?.addEventListener('input', (e) => {
    memorySearchText = e.target.value;
    renderBrain(container, router);
  });
  container.querySelector('#brain-mem-domain-filter')?.addEventListener('change', (e) => {
    memoryDomainFilter = e.target.value;
    renderBrain(container, router);
  });
  container.querySelector('#brain-mem-tag-filter')?.addEventListener('change', (e) => {
    memoryTagFilter = e.target.value;
    renderBrain(container, router);
  });
  container.querySelectorAll('.edit-memory-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const m = store.getById('brain_memories', btn.getAttribute('data-id'));
      if (!m) return;
      openFormModal({
        title: 'Modifica nota',
        large: true,
        fields: [
          { id: 'title', label: 'Titolo', value: m.title || '' },
          { id: 'content', label: 'Testo', type: 'textarea', rows: 8, value: m.content || '', required: true },
          { id: 'domain', label: 'Ambito', type: 'select', value: m.domain, options: DOMAIN_OPTIONS },
          { id: 'tags', label: 'Etichette (separate da virgola)', value: (m.tags || []).join(', ') },
        ],
        onSubmit: async (v) => {
          await updateMemory(m.id, v);
          renderBrain(container, router);
        },
      });
    });
  });
  container.querySelectorAll('.delete-memory-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-id');
      store.moveToTrash('brain_memories', id);
      renderBrain(container, router);
    });
  });

  // Knowledge Graph
  container.querySelector('#brain-graph-type-filter')?.addEventListener('change', (e) => {
    graphTypeFilter = e.target.value;
    selectedGraphNodeId = null;
    renderBrain(container, router);
  });

  container.querySelectorAll('.graph-node-chip').forEach(chip => {
    chip.addEventListener('click', () => {
      selectedGraphNodeId = chip.getAttribute('data-id');
      renderBrain(container, router);
    });
  });

  container.querySelector('.graph-node-edit-btn')?.addEventListener('click', (e) => {
    const n = store.getById('brain_nodes', e.currentTarget.getAttribute('data-id'));
    if (!n) return;
    openFormModal({
      title: 'Modifica nodo',
      fields: [
        { id: 'label', label: 'Nome', value: n.label, required: true },
        { id: 'node_type', label: 'Tipo', type: 'select', value: n.node_type, options: NODE_TYPE_OPTIONS },
      ],
      onSubmit: (v) => {
        updateNode(n.id, v);
        renderBrain(container, router);
      },
    });
  });
  container.querySelector('.graph-node-delete-btn')?.addEventListener('click', (e) => {
    const id = e.currentTarget.getAttribute('data-id');
    const n = store.getById('brain_nodes', id);
    if (!n || !confirm(`Eliminare "${n.label}" e tutti i suoi collegamenti?`)) return;
    deleteNode(id);
    selectedGraphNodeId = null;
    renderBrain(container, router);
  });
  container.querySelectorAll('.graph-edge-edit-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const edge = store.getById('brain_edges', btn.getAttribute('data-id'));
      if (!edge) return;
      openFormModal({
        title: 'Modifica collegamento',
        fields: [
          { id: 'relation_type', label: 'Tipo di collegamento', value: edge.relation_type, required: true, hint: 'Es. USA_TECNOLOGIA, LAVORA_CON, CAUSA, MIGLIORA' },
          { id: 'evidence', label: 'Da dove viene (nota)', type: 'textarea', rows: 2, value: edge.evidence || '' },
          { id: 'weight', label: 'Peso', type: 'number', value: edge.weight ?? 1 },
        ],
        onSubmit: (v) => {
          updateEdge(edge.id, v);
          renderBrain(container, router);
        },
      });
    });
  });
  container.querySelectorAll('.graph-edge-delete-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      if (!confirm('Eliminare questo collegamento?')) return;
      deleteEdge(btn.getAttribute('data-id'));
      renderBrain(container, router);
    });
  });
}
