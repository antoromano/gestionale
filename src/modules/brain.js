// src/modules/brain.js
// Second Brain — Ristrutturazione Opzione 1 (5 tab puliti in linguaggio umano + "Controllo manuale" sotto il cofano):
//  1. Chiedi             — Porta d'ingresso unificata (domande, note, pasti, file/drag&drop)
//  2. Waiting            — Coda persistente con badge live (batch, stime, regole, raccolte emergenti)
//  3. Cosa so di te      — Vista umana di identità, regole attive, preferenze e privacy
//  4. Archivio           — Documenti, chat importate e appunti unificati (Tutti | Documenti & Chat | Appunti)
//  5. Controllo manuale  — Sotto-tab tecniche: Fonti | Note | Fatti | Collegamenti / Mappa | Log & Trace IA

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
import { LIVE_SOURCES } from '../services/rag-core.js';
import { getAssistantProfile } from '../services/assistant-profile.js';
import { deleteDocument } from '../services/brain-docs.js';
import { getPendingWaitingCount } from '../services/waiting.js';
import { formatDate, formatDateTime, escapeHtml } from '../utils/formatters.js';
import { icon } from '../utils/icons.js';
import { mountForceGraph3D } from '../utils/three-scenes.js';
import { openFormModal } from '../utils/form-modal.js';
import { showToast } from '../utils/toast.js';
import { mountBrainChat } from './brain-chat.js';
import { mountBrainSources, openDocumentPreview, importArchiveFiles } from './brain-sources.js';
import { openAssistantProfileModal } from './brain-profile.js';
import { mountWaitingTab } from './waiting-ui.js';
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

let activeTab = 'ask'; // 'ask' | 'waiting' | 'about' | 'archive' | 'manual'
let manualSubTab = 'sources'; // 'sources' | 'notes' | 'facts' | 'graph' | 'traces'
let archiveFilter = 'all'; // 'all' | 'docs' | 'notes'
let archiveSearch = '';

let activeGraph3DInstance = null;
let selectedDomainCapture = 'work';
let memoryDomainFilter = 'all';
let memoryTagFilter = '';
let memorySearchText = '';
let graphTypeFilter = 'all';
let selectedGraphNodeId = null;
let lastIngestFeedback = null;
let expandedHistoryKey = null;

export function renderBrain(container, router, params = {}) {
  if (params?.tab && ['ask', 'waiting', 'about', 'archive', 'manual'].includes(params.tab)) {
    activeTab = params.tab;
    params.tab = null;
  }

  const allClients = store.getAll('clients');
  const existingNodes = store.getAll('brain_nodes');
  if (allClients.length > 0 && existingNodes.length === 0) {
    allClients.forEach(c => syncClientToBrain(c));
  }

  const activeEl = document.activeElement;
  const restoreSearchId = activeEl?.id === 'brain-mem-search' || activeEl?.id === 'brain-archive-search' ? activeEl.id : null;
  const selStart = restoreSearchId ? activeEl.selectionStart : null;
  const selEnd = restoreSearchId ? activeEl.selectionEnd : null;

  const memories = store.getAll('brain_memories').filter(m => !m.document_id);
  const documents = store.getAll('brain_documents');
  const activeFacts = store.getActiveFacts();
  const { nodes, edges } = store.getBrainGraph();
  const pendingWaiting = getPendingWaitingCount();

  const primaryTabs = [
    { id: 'ask', label: 'Chiedi', count: null },
    { id: 'waiting', label: 'Waiting', count: pendingWaiting > 0 ? pendingWaiting : null, highlight: pendingWaiting > 0 },
    { id: 'about', label: 'Cosa so di te', count: activeFacts.length > 0 ? activeFacts.length : null },
    { id: 'archive', label: 'Archivio', count: documents.length + memories.length },
    { id: 'manual', label: 'Controllo manuale', count: null },
  ];

  container.innerHTML = `
    <div class="row-between mb-4 flex-wrap gap-2">
      <div class="segmented-tabs" role="tablist" aria-label="Sezioni Second Brain">
        ${primaryTabs.map(t => `
          <button type="button" class="segmented-tab-btn brain-tab-btn ${activeTab === t.id ? 'active' : ''}" data-tab="${t.id}">
            <span>${t.label}</span>
            ${t.count !== null ? `<span class="badge ${t.highlight ? 'badge-yellow' : 'badge-gray'} badge-sm mono">${t.count}</span>` : ''}
          </button>`).join('')}
      </div>
    </div>

    <div id="brain-tab-content">
      ${activeTab === 'ask' ? '<div id="brain-chat-root"></div>' : ''}
      ${activeTab === 'waiting' ? '<div id="brain-waiting-root"></div>' : ''}
      ${activeTab === 'about' ? renderAboutYouTab(activeFacts) : ''}
      ${activeTab === 'archive' ? renderArchiveTab(documents, memories) : ''}
      ${activeTab === 'manual' ? renderManualControlTab(documents, memories, activeFacts, nodes, edges) : ''}
    </div>
  `;

  if (restoreSearchId) {
    const el = container.querySelector(`#${restoreSearchId}`);
    if (el) {
      el.focus();
      if (selStart !== null && selEnd !== null) {
        try { el.setSelectionRange(selStart, selEnd); } catch { /* ignore */ }
      }
    }
  }

  if (activeTab === 'ask') {
    mountBrainChat(container.querySelector('#brain-chat-root'), router, {
      onDataChanged: () => renderBrain(container, router),
    });
  }
  if (activeTab === 'waiting') {
    mountWaitingTab(container.querySelector('#brain-waiting-root'), router, () => renderBrain(container, router));
  }
  if (activeTab === 'manual' && manualSubTab === 'sources') {
    mountBrainSources(container.querySelector('#brain-sources-root'), router, () => renderBrain(container, router));
  }

  bindBrainEvents(container, router);
}

// ---------------------------------------------------------------------------
// TAB 3: "COSA SO DI TE" (linguaggio umano, zero gergo interno)
// ---------------------------------------------------------------------------

function renderAboutYouTab(activeFacts) {
  const profile = getAssistantProfile();
  const perms = profile.live_data_permissions || {};
  const rulesAndPrefs = activeFacts.filter(f => f.category === 'rule' || f.category === 'preference');
  const otherInfo = activeFacts.filter(f => f.category !== 'rule' && f.category !== 'preference');

  return `
    <div class="stack-md">
      <div class="card card-mb-0">
        <div class="row-between-start mb-3">
          <div>
            <div class="card-title">${icon('user', 16)} <span>Chi sei e come rispondo</span></div>
            <div class="muted mt-1">Il profilo che guida il tono, il contesto lavorativo e cosa posso leggere del tuo gestionale.</div>
          </div>
          <button type="button" class="btn btn-sm btn-primary" id="about-open-profile-btn">
            ${icon('sliders', 13)} <span>Istruzioni e privacy</span>
          </button>
        </div>

        <div class="grid-2">
          <div class="surface-box">
            <div class="text-xs font-semibold text-secondary mb-1">La tua identità / attività</div>
            <div class="text-sm text-primary pre-wrap">${profile.identity_context ? escapeHtml(profile.identity_context) : '<span class="text-tertiary">Non ancora descritta. Puoi raccontarmelo in Chiedi o da Istruzioni e privacy.</span>'}</div>
          </div>
          <div class="surface-box">
            <div class="text-xs font-semibold text-secondary mb-1">Stile delle risposte</div>
            <div class="text-sm text-primary pre-wrap">${escapeHtml(profile.global_instructions)}</div>
          </div>
        </div>

        <div class="mt-3 pt-3 border-top-subtle">
          <div class="text-xs font-semibold text-secondary mb-2">Accesso ai dati vivi del gestionale</div>
          <div class="cluster-xs flex-wrap">
            ${Object.entries(LIVE_SOURCES).map(([key, meta]) => `
              <span class="badge ${perms[key] ? 'badge-green' : 'badge-gray'} badge-sm">
                ${meta.icon} ${escapeHtml(meta.label)}: ${perms[key] ? 'Attivo' : 'Spento'}
              </span>`).join('')}
          </div>
        </div>
      </div>

      <div class="card card-mb-0">
        <div class="row-between mb-3">
          <div>
            <div class="card-title">Regole e preferenze attive (${rulesAndPrefs.length})</div>
            <div class="muted mt-1">Decisioni stabili che rispetto automaticamente ogni volta che mi scrivi.</div>
          </div>
          <button type="button" class="btn btn-sm btn-secondary" id="about-add-rule-btn">+ Aggiungi regola</button>
        </div>

        ${rulesAndPrefs.length === 0 ? `
          <div class="empty-state empty-state-compact">
            Nessuna regola salvata ancora. Quando prendi una decisione stabile in chat puoi confermarla con 1 clic.
          </div>
        ` : `
          <div class="stack-xs">
            ${rulesAndPrefs.map(f => `
              <div class="surface-box row-between">
                <div class="min-w-0 flex-1">
                  <div class="cluster-xs mb-1">
                    <span class="badge ${f.category === 'rule' ? 'badge-blue' : 'badge-purple'} badge-sm">${f.category === 'rule' ? 'Regola' : 'Preferenza'}</span>
                    <span class="text-xs font-semibold text-secondary">${escapeHtml(f.subject || 'Io')} · ${escapeHtml(String(f.fact_key || '').replace(/_/g, ' '))}</span>
                  </div>
                  <div class="text-base font-medium text-primary">${escapeHtml(f.fact_value)}</div>
                </div>
                <div class="row-actions">
                  <button type="button" class="btn btn-sm btn-secondary btn-icon fact-edit-btn" data-id="${escapeHtml(f.id)}" title="Modifica">${icon('edit', 13)}</button>
                  <button type="button" class="btn btn-sm btn-danger btn-icon fact-delete-btn" data-id="${escapeHtml(f.id)}" title="Rimuovi">${icon('trash', 13)}</button>
                </div>
              </div>`).join('')}
          </div>
        `}
      </div>

      ${otherInfo.length > 0 ? `
        <div class="card card-mb-0">
          <div class="card-title mb-2">Altre informazioni che ricordo su di te (${otherInfo.length})</div>
          <div class="grid-2">
            ${otherInfo.slice(0, 20).map(f => `
              <div class="surface-box row-between">
                <div class="min-w-0 flex-1">
                  <div class="text-xs text-tertiary">${escapeHtml(f.subject)} · ${escapeHtml(String(f.fact_key || '').replace(/_/g, ' '))}</div>
                  <div class="text-sm font-semibold text-primary mt-1">${escapeHtml(f.fact_value)}</div>
                </div>
                <div class="row-actions">
                  <button type="button" class="btn btn-sm btn-secondary btn-icon fact-edit-btn" data-id="${escapeHtml(f.id)}" title="Modifica">${icon('edit', 12)}</button>
                  <button type="button" class="btn btn-sm btn-danger btn-icon fact-delete-btn" data-id="${escapeHtml(f.id)}" title="Rimuovi">${icon('trash', 12)}</button>
                </div>
              </div>`).join('')}
          </div>
        </div>
      ` : ''}
    </div>`;
}

// ---------------------------------------------------------------------------
// TAB 4: "ARCHIVIO" (Documenti, Chat importate e Appunti unificati)
// ---------------------------------------------------------------------------

function renderArchiveTab(documents, memories) {
  const q = archiveSearch.trim().toLowerCase();
  const colsById = new Map(store.getAll('brain_collections').map(c => [c.id, c]));

  const unified = [
    ...documents.map(d => ({
      kind: 'doc',
      id: d.id,
      title: d.title || 'Documento',
      preview: d.summary || '',
      domain: d.domain || 'personal',
      date: d.original_date || d.created_at || '',
      badge: ['chatgpt', 'claude', 'gemini'].includes(d.source_provider) ? 'Chat importata' : (d.source_provider === 'pdf' ? 'PDF' : 'Documento'),
      tags: [],
      raw: d,
    })),
    ...memories.map(m => ({
      kind: 'note',
      id: m.id,
      title: m.title || 'Appunto',
      preview: m.content || '',
      domain: m.domain || 'personal',
      date: m.created_at || '',
      badge: 'Appunto',
      tags: Array.isArray(m.tags) ? m.tags : [],
      migratedCol: m.collection_migrated_id ? colsById.get(m.collection_migrated_id) : null,
      raw: m,
    })),
  ].filter(item => {
    if (archiveFilter === 'docs' && item.kind !== 'doc') return false;
    if (archiveFilter === 'notes' && item.kind !== 'note') return false;
    if (q) {
      return `${item.title} ${item.preview} ${item.tags.join(' ')}`.toLowerCase().includes(q);
    }
    return true;
  }).sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));

  return `
    <div class="card filter-bar-card">
      <div class="row-between flex-wrap gap-2">
        <div class="cluster-sm">
          <button type="button" class="btn btn-sm ${archiveFilter === 'all' ? 'btn-primary' : 'btn-secondary'} archive-filter-btn" data-af="all">Tutti (${documents.length + memories.length})</button>
          <button type="button" class="btn btn-sm ${archiveFilter === 'docs' ? 'btn-primary' : 'btn-secondary'} archive-filter-btn" data-af="docs">Documenti & Chat (${documents.length})</button>
          <button type="button" class="btn btn-sm ${archiveFilter === 'notes' ? 'btn-primary' : 'btn-secondary'} archive-filter-btn" data-af="notes">Appunti (${memories.length})</button>
        </div>
        <div class="cluster-sm">
          <input type="search" id="brain-archive-search" class="form-input max-w-input" placeholder="Cerca nell'Archivio…" value="${escapeHtml(archiveSearch)}" />
          <label class="btn btn-sm btn-primary mb-0">
            ${icon('upload', 13)} <span>Carica file</span>
            <input type="file" id="archive-upload-input" accept=".json,.md,.markdown,.txt,.pdf" multiple hidden />
          </label>
          <button type="button" class="btn btn-sm btn-secondary" id="archive-add-note-btn">+ Appunto</button>
        </div>
      </div>
    </div>

    ${unified.length === 0 ? `
      <div class="card empty-state">
        ${documents.length + memories.length === 0
          ? 'L\'Archivio è vuoto. Carica una chat/PDF oppure scrivi una nota libera in <strong>Chiedi</strong>.'
          : 'Nessun elemento corrisponde alla ricerca.'}
      </div>
    ` : `
      <div class="grid-3">
        ${unified.map(item => {
          const domMeta = BRAIN_DOMAINS[item.domain] || BRAIN_DOMAINS.personal;
          return `
            <div class="card kpi-card card-mb-0">
              <div>
                <div class="row-between mb-2">
                  <div class="cluster-xs">
                    <span class="badge ${item.kind === 'doc' ? 'badge-blue' : 'badge-gray'} badge-sm">${escapeHtml(item.badge)}</span>
                    <span class="badge ${domMeta.badge} badge-sm">${domMeta.icon} ${escapeHtml(domMeta.label)}</span>
                  </div>
                  <div class="row-actions">
                    ${item.kind === 'doc'
                      ? `<button type="button" class="btn btn-sm btn-secondary archive-open-doc" data-id="${escapeHtml(item.id)}">Apri</button>
                         <button type="button" class="btn btn-sm btn-danger btn-icon archive-del-doc" data-id="${escapeHtml(item.id)}" title="Elimina">${icon('trash', 12)}</button>`
                      : `<button type="button" class="btn btn-sm btn-secondary btn-icon edit-memory-btn" data-id="${escapeHtml(item.id)}" title="Modifica">${icon('edit', 12)}</button>
                         <button type="button" class="btn btn-sm btn-danger btn-icon delete-memory-btn" data-id="${escapeHtml(item.id)}" title="Sposta nel cestino">${icon('trash', 12)}</button>`}
                  </div>
                </div>
                <div class="font-semibold text-md text-primary mb-1">${escapeHtml(item.title)}</div>
                ${item.preview ? `<div class="text-sm text-secondary mb-2">${escapeHtml(item.preview.slice(0, 180))}${item.preview.length > 180 ? '…' : ''}</div>` : ''}
              </div>
              <div class="mt-auto pt-2 border-top-subtle row-between text-xs text-tertiary">
                <div class="cluster-xs flex-wrap">
                  ${item.migratedCol ? `<span class="badge badge-green badge-sm">→ ${escapeHtml(item.migratedCol.name)}</span>` : ''}
                  ${item.tags.slice(0, 3).map(t => `<span class="badge badge-gray badge-sm">#${escapeHtml(t)}</span>`).join('')}
                </div>
                <span class="mono">${item.date ? formatDate(item.date) : ''}</span>
              </div>
            </div>`;
        }).join('')}
      </div>
    `}
  `;
}

// ---------------------------------------------------------------------------
// TAB 5: "CONTROLLO MANUALE" (Sotto il cofano per power-user)
// ---------------------------------------------------------------------------

function renderManualControlTab(documents, memories, activeFacts, nodes, edges) {
  const subTabs = [
    { id: 'sources', label: 'Fonti', count: documents.length },
    { id: 'notes', label: 'Note', count: memories.length },
    { id: 'facts', label: 'Fatti', count: activeFacts.length },
    { id: 'graph', label: 'Collegamenti / Mappa', count: nodes.length },
    { id: 'traces', label: 'Log & Trace IA', count: null },
  ];

  return `
    <div class="card card-compact mb-3">
      <div class="row-between flex-wrap gap-2">
        <div class="cluster-xs flex-wrap" role="tablist" aria-label="Sotto-sezioni Controllo manuale">
          ${subTabs.map(s => `
            <button type="button" class="btn btn-sm ${manualSubTab === s.id ? 'btn-primary' : 'btn-secondary'} manual-subtab-btn" data-sub="${s.id}">
              <span>${s.label}</span>
              ${s.count !== null ? `<span class="badge badge-sm mono">${s.count}</span>` : ''}
            </button>`).join('')}
        </div>
        <span class="text-xs text-tertiary">Strumenti avanzati per ispezione e gestione diretta</span>
      </div>
    </div>

    ${manualSubTab === 'sources' ? '<div id="brain-sources-root"></div>' : ''}
    ${manualSubTab === 'notes' ? renderIngestCard() + renderMemoriesTab(memories) : ''}
    ${manualSubTab === 'facts' ? renderFactsTab(activeFacts) : ''}
    ${manualSubTab === 'graph' ? renderGraphTab(nodes, edges) : ''}
    ${manualSubTab === 'traces' ? `
      <div class="card empty-state">
        <div class="font-semibold text-md text-primary mb-2">Ispettore Log & Trace IA</div>
        <p class="text-sm text-secondary mb-3">Consulta chiamate LLM, latenze, token, costi stimati, system prompt completi ed esportazione dataset eval.</p>
        <button type="button" class="btn btn-primary" id="brain-open-traces-btn">${icon('activity', 14)} <span>Apri Log & Trace IA</span></button>
      </div>` : ''}
  `;
}

// ---------------------------------------------------------------------------
// Componenti tecnici di "Controllo manuale" (Note grezze, Fatti Mem0, Grafo 3D)
// ---------------------------------------------------------------------------

function renderIngestCard() {
  return `
    <div class="card">
      <div class="card-header">
        <div class="cluster-md">
          <div class="ai-inspector-glyph" aria-hidden="true">${icon('brain', 16)}</div>
          <div>
            <div class="card-title">Aggiungi una nota tecnica</div>
            <div class="text-xs text-tertiary">Estrai fatti e collegamenti con anteprima prima di salvare.</div>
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
          <textarea id="brain-ingest-text" class="form-textarea" rows="3" required placeholder="Scrivi una nota da memorizzare…"></textarea>
        </div>
        <div class="row-between">
          <button type="button" id="brain-voice-dictate-btn" class="btn btn-sm btn-secondary">
            ${icon('mic', 13)} <span>Dettatura Vocale</span>
          </button>
          <button type="submit" id="brain-ingest-submit-btn" class="btn btn-ai">
            ${icon('sparkles', 14)} <span>Memorizza</span>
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
      <div class="text-sm"><strong>Nota:</strong> "${escapeHtml(fb.memory.title)}"</div>
    </div>`;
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
      <div class="card empty-state">Nessun fatto salvato.</div>
    ` : `
      <div class="grid-2">
        ${Object.entries(groupedBySubject).map(([subject, factsList]) => `
          <div class="card card-mb-0">
            <div class="card-header card-header-bordered">
              <div class="card-title">
                ${subject.toLowerCase() === 'antonio' || subject.toLowerCase() === 'io' ? icon('user', 16) : icon('building', 16)}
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
                        <div class="font-semibold text-base text-primary mt-2">${escapeHtml(f.fact_value)}</div>
                        <div class="text-xs text-tertiary mt-1 mono">Attivo dal: ${formatDateTime(f.valid_from || f.created_at)}</div>
                      </div>
                      <div class="row-actions">
                        <button type="button" class="btn btn-sm btn-secondary btn-icon fact-edit-btn" data-id="${f.id}" title="Modifica">${icon('edit', 13)}</button>
                        <button type="button" class="btn btn-sm ${history.length > 1 ? 'btn-primary' : 'btn-secondary'} fact-history-btn" data-histkey="${escapeHtml(histKey)}" title="Storico">${icon('clock', 12)} <span class="mono">${history.length}</span></button>
                        <button type="button" class="btn btn-sm btn-secondary btn-icon fact-invalidate-btn" data-id="${f.id}" title="Sposta nello storico">⏸</button>
                        <button type="button" class="btn btn-sm btn-danger btn-icon fact-delete-btn" data-id="${f.id}" title="Elimina">${icon('trash', 13)}</button>
                      </div>
                    </div>
                    ${isHistoryOpen ? `
                      <div class="mt-3 pt-3 border-top-subtle">
                        <div class="section-h section-h-first">Evoluzione temporale (${history.length} versioni)</div>
                        <div class="stack-xs">
                          ${history.map((h, idx) => `
                            <div class="list-row ${h.is_active ? '' : 'list-row-subtle'} text-xs">
                              <div class="cluster-sm min-w-0 flex-1">
                                <span class="badge ${h.is_active ? 'badge-green' : 'badge-gray'} badge-sm">${h.is_active ? 'ATTIVO ORA' : `STORICO v${history.length - idx}`}</span>
                                <strong class="text-primary">${escapeHtml(h.fact_value)}</strong>
                              </div>
                              <div class="text-tertiary mono">${formatDateTime(h.valid_from || h.created_at)}</div>
                            </div>`).join('')}
                        </div>
                      </div>` : ''}
                  </div>`;
              }).join('')}
            </div>
          </div>`).join('')}
      </div>`}
  `;
}

function renderMemoriesTab(memories) {
  const allTags = Array.from(new Set(memories.flatMap(m => Array.isArray(m.tags) ? m.tags : [])));
  const filtered = memories.filter(m => {
    if (memoryDomainFilter !== 'all' && m.domain !== memoryDomainFilter) return false;
    if (memoryTagFilter && (!Array.isArray(m.tags) || !m.tags.includes(memoryTagFilter))) return false;
    if (memorySearchText) {
      const q = memorySearchText.toLowerCase();
      return (m.title || '').toLowerCase().includes(q) || (m.content || '').toLowerCase().includes(q);
    }
    return true;
  });

  return `
    <div class="card filter-bar-card">
      <div class="filter-toolbar">
        <div class="filter-toolbar-left">
          <input type="search" id="brain-mem-search" class="form-input max-w-input" placeholder="Cerca nelle note..." value="${escapeHtml(memorySearchText)}" />
          <select id="brain-mem-domain-filter" class="form-select max-w-input">
            <option value="all" ${memoryDomainFilter === 'all' ? 'selected' : ''}>Tutti gli ambiti</option>
            ${Object.entries(BRAIN_DOMAINS).map(([k, v]) => `<option value="${k}" ${memoryDomainFilter === k ? 'selected' : ''}>${v.icon} ${escapeHtml(v.label)}</option>`).join('')}
          </select>
          <select id="brain-mem-tag-filter" class="form-select max-w-narrow">
            <option value="">Tutti i tag</option>
            ${allTags.map(t => `<option value="${escapeHtml(t)}" ${memoryTagFilter === t ? 'selected' : ''}>#${escapeHtml(t)}</option>`).join('')}
          </select>
        </div>
        <div class="muted mono">${filtered.length} note</div>
      </div>
    </div>

    ${filtered.length === 0 ? '<div class="card empty-state">Nessuna nota trovata.</div>' : `
      <div class="grid-3">
        ${filtered.map(m => {
          const domMeta = BRAIN_DOMAINS[m.domain] || BRAIN_DOMAINS.work;
          return `
            <div class="card kpi-card">
              <div>
                <div class="row-between mb-2">
                  <span class="badge ${domMeta.badge}">${domMeta.icon} ${escapeHtml(domMeta.label)}</span>
                  <div class="row-actions">
                    <button type="button" class="btn btn-sm btn-secondary btn-icon edit-memory-btn" data-id="${m.id}" title="Modifica">${icon('edit', 13)}</button>
                    <button type="button" class="btn btn-sm btn-danger btn-icon delete-memory-btn" data-id="${m.id}" title="Elimina">${icon('trash', 13)}</button>
                  </div>
                </div>
                <div class="font-semibold text-md text-primary mb-2">${escapeHtml(m.title || 'Nota')}</div>
                <div class="text-base text-secondary pre-wrap mb-3">${escapeHtml(m.content)}</div>
              </div>
              <div class="row-between pt-3 border-top-subtle text-xs text-tertiary">
                <span>Fonte: ${escapeHtml(m.source_type || 'manual')}</span>
                <span class="mono">${formatDateTime(m.created_at)}</span>
              </div>
            </div>`;
        }).join('')}
      </div>`}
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
      if (e.source_node_id === selectedNode.id) { hop1NeighborIds.add(e.target_node_id); return true; }
      if (e.target_node_id === selectedNode.id) { hop1NeighborIds.add(e.source_node_id); return true; }
      return false;
    });
    const directIds = new Set(directEdges.map(e => e.id));
    indirectEdges = edges.filter(e => !directIds.has(e.id) && (hop1NeighborIds.has(e.source_node_id) || hop1NeighborIds.has(e.target_node_id)));
  }

  return `
    <div class="card brain-graph-stage">
      <div class="brain-graph-header">
        <div class="cluster-sm">${icon('network', 15)} <span class="font-semibold">Mappa Spaziale 3D • Knowledge Graph</span></div>
        <span class="brain-stage-pill mono">${filteredNodes.length} nodi • ${edges.length} relazioni</span>
      </div>
      <div id="brain-graph-3d-canvas" class="brain-graph-canvas"></div>
    </div>

    <div class="grid-2">
      <div class="card card-mb-0">
        <div class="card-header">
          <div class="card-title"><span>Nodi del Grafo</span> <span class="badge badge-gray mono">${filteredNodes.length}</span></div>
          <select id="brain-graph-type-filter" class="form-select max-w-narrow">
            <option value="all" ${graphTypeFilter === 'all' ? 'selected' : ''}>Tutti i tipi</option>
            ${Object.entries(NODE_TYPE_META).map(([k, v]) => `<option value="${k}" ${graphTypeFilter === k ? 'selected' : ''}>${v.icon} ${escapeHtml(v.label)}</option>`).join('')}
          </select>
        </div>
        ${filteredNodes.length === 0 ? '<div class="empty-state empty-state-compact">Nessun nodo nella mappa.</div>' : `
          <div class="cluster-sm">
            ${filteredNodes.map(n => {
              const meta = NODE_TYPE_META[n.node_type] || NODE_TYPE_META.concept;
              const isSelected = selectedNode && selectedNode.id === n.id;
              return `<button type="button" class="graph-node-chip ${isSelected ? 'is-selected' : ''}" data-id="${n.id}"><span>${meta.icon}</span><span>${escapeHtml(n.label)}</span></button>`;
            }).join('')}
          </div>`}
      </div>

      <div class="card card-mb-0">
        ${!selectedNode ? '<div class="empty-state">Seleziona un nodo a sinistra.</div>' : `
          <div class="card-header card-header-bordered">
            <div class="text-lg font-bold text-primary">${escapeHtml(selectedNode.label)}</div>
            <div class="row-actions">
              <button type="button" class="btn btn-sm btn-secondary graph-node-edit-btn" data-id="${selectedNode.id}">${icon('edit', 13)} <span>Modifica</span></button>
              <button type="button" class="btn btn-sm btn-danger graph-node-delete-btn" data-id="${selectedNode.id}">${icon('trash', 13)} <span>Elimina</span></button>
            </div>
          </div>
          <div class="section-h section-h-first">Connessioni Dirette (${directEdges.length})</div>
          <div class="stack-xs mb-3">
            ${directEdges.map(e => `
              <div class="list-row list-row-subtle">
                <div class="text-sm flex-1"><strong>${escapeHtml(e.source_label)}</strong> → (${escapeHtml(e.relation_type)}) → <strong>${escapeHtml(e.target_label)}</strong></div>
                <div class="row-actions">
                  <button type="button" class="btn btn-sm btn-secondary btn-icon graph-edge-edit-btn" data-id="${e.id}">${icon('edit', 12)}</button>
                  <button type="button" class="btn btn-sm btn-danger btn-icon graph-edge-delete-btn" data-id="${e.id}">${icon('trash', 12)}</button>
                </div>
              </div>`).join('') || '<div class="text-sm text-tertiary">Nessuna connessione diretta.</div>'}
          </div>
          <div class="section-h section-h-first text-ai">Correlazioni Indirette (${indirectEdges.length})</div>
          <div class="stack-xs">
            ${indirectEdges.map(e => `
              <div class="list-row">
                <div class="text-sm flex-1"><strong>${escapeHtml(e.source_label)}</strong> → (${escapeHtml(e.relation_type)}) → <strong>${escapeHtml(e.target_label)}</strong></div>
              </div>`).join('') || '<div class="text-sm text-tertiary">Nessuna correlazione a 2 hop.</div>'}
          </div>`}
      </div>
    </div>
  `;
}

// ---------------------------------------------------------------------------
// EVENT BINDING
// ---------------------------------------------------------------------------

function bindBrainEvents(container, router) {
  activeGraph3DInstance?.dispose?.();
  activeGraph3DInstance = null;

  const graph3DCanvas = container.querySelector('#brain-graph-3d-canvas');
  const reducedMotion = Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
  if (graph3DCanvas && activeTab === 'manual' && manualSubTab === 'graph' && !reducedMotion) {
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
  } else if (graph3DCanvas) {
    graph3DCanvas.innerHTML = '<div class="empty-state text-tertiary">Animazione 3D disattivata. Usa la lista nodi sottostante.</div>';
  }

  // Primary & manual sub-tabs
  container.querySelectorAll('.brain-tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      activeTab = btn.dataset.tab;
      renderBrain(container, router);
    });
  });

  container.querySelectorAll('.manual-subtab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      manualSubTab = btn.dataset.sub;
      renderBrain(container, router);
    });
  });

  container.querySelector('#brain-open-traces-btn')?.addEventListener('click', () => openAiTracesModal());

  // Tab "Cosa so di te"
  container.querySelector('#about-open-profile-btn')?.addEventListener('click', () => {
    openAssistantProfileModal(() => renderBrain(container, router));
  });
  container.querySelector('#about-add-rule-btn')?.addEventListener('click', () => {
    openFormModal({
      title: 'Nuova regola o preferenza',
      fields: [
        { id: 'subject', label: 'Di chi o di cosa parla', value: 'Io', required: true },
        { id: 'fact_key', label: 'Nome breve', required: true, placeholder: 'es. orario_lavoro, alimentazione' },
        { id: 'fact_value', label: 'Cosa devo ricordare', type: 'textarea', rows: 3, required: true },
        { id: 'category', label: 'Tipo', type: 'select', value: 'rule', options: FACT_CATEGORIES },
      ],
      submitLabel: 'Salva',
      onSubmit: (v) => {
        upsertFact(v);
        showToast('Regola salvata.', 'success');
        renderBrain(container, router);
      },
    });
  });

  // Tab "Archivio"
  container.querySelectorAll('.archive-filter-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      archiveFilter = btn.dataset.af;
      renderBrain(container, router);
    });
  });
  container.querySelector('#brain-archive-search')?.addEventListener('input', (e) => {
    archiveSearch = e.target.value;
    renderBrain(container, router);
  });
  container.querySelector('#archive-upload-input')?.addEventListener('change', async (e) => {
    const files = e.target.files;
    await importArchiveFiles(files, { onDone: () => renderBrain(container, router) });
    e.target.value = '';
  });
  container.querySelector('#archive-add-note-btn')?.addEventListener('click', () => {
    openFormModal({
      title: 'Nuovo appunto in Archivio',
      fields: [
        { id: 'title', label: 'Titolo', required: true, placeholder: 'es. Ricetta risotto ai funghi' },
        { id: 'content', label: 'Testo', type: 'textarea', rows: 5, required: true },
        { id: 'tags', label: 'Tag (separati da virgola)', placeholder: 'es. ricetta, cucina' },
      ],
      submitLabel: 'Salva in Archivio',
      onSubmit: async (v) => {
        await commitKnowledge(
          {
            title: v.title.trim(),
            text: v.content.trim(),
            domain: 'personal',
            sourceType: 'manual',
            tags: String(v.tags || '').split(',').map(s => s.trim()).filter(Boolean),
          },
          { summary: v.title.trim(), facts: [], edges: [], engine: 'local' },
        );
        showToast('Appunto salvato in Archivio.', 'success');
        renderBrain(container, router);
      },
    });
  });
  container.querySelectorAll('.archive-open-doc').forEach(btn => {
    btn.addEventListener('click', () => openDocumentPreview(btn.dataset.id));
  });
  container.querySelectorAll('.archive-del-doc').forEach(btn => {
    btn.addEventListener('click', async () => {
      if (!confirm('Eliminare questo documento dall\'Archivio?')) return;
      await deleteDocument(btn.dataset.id);
      showToast('Documento eliminato.', 'info');
      renderBrain(container, router);
    });
  });

  // Azioni comuni su Fatti / Note / Grafo
  container.querySelectorAll('.fact-edit-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const f = store.getById('brain_facts', btn.dataset.id);
      if (!f) return;
      openFormModal({
        title: 'Modifica informazione',
        fields: [
          { id: 'subject', label: 'Di chi o di cosa parla', value: f.subject, required: true },
          { id: 'fact_key', label: 'Voce', value: f.fact_key, required: true },
          { id: 'fact_value', label: 'Valore', value: f.fact_value, required: true },
          { id: 'category', label: 'Tipo', type: 'select', value: f.category, options: FACT_CATEGORIES },
          { id: 'keep_history', label: 'Conserva il valore precedente nello storico', type: 'checkbox', value: true },
        ],
        submitLabel: 'Salva',
        onSubmit: (v) => {
          const changed = v.fact_value.trim() !== String(f.fact_value).trim();
          const sameId = v.subject.trim().toLowerCase() === String(f.subject).toLowerCase() && v.fact_key.trim().toLowerCase() === String(f.fact_key).toLowerCase();
          if (changed && v.keep_history && sameId) {
            upsertFact({ subject: v.subject, fact_key: v.fact_key, fact_value: v.fact_value, category: v.category });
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
      const key = btn.dataset.histkey;
      expandedHistoryKey = expandedHistoryKey === key ? null : key;
      renderBrain(container, router);
    });
  });

  container.querySelectorAll('.fact-invalidate-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      if (confirm('Spostare questo fatto nello storico?')) {
        invalidateFact(btn.dataset.id);
        renderBrain(container, router);
      }
    });
  });

  container.querySelectorAll('.fact-delete-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      if (confirm('Eliminare definitivamente questa voce?')) {
        deleteFact(btn.dataset.id);
        renderBrain(container, router);
      }
    });
  });

  container.querySelectorAll('.edit-memory-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const m = store.getById('brain_memories', btn.dataset.id);
      if (!m) return;
      openFormModal({
        title: 'Modifica appunto',
        fields: [
          { id: 'title', label: 'Titolo', value: m.title || '', required: true },
          { id: 'content', label: 'Testo', type: 'textarea', rows: 5, value: m.content || '', required: true },
          { id: 'domain', label: 'Ambito', type: 'select', value: m.domain || 'personal', options: DOMAIN_OPTIONS },
          { id: 'tags', label: 'Tag (virgola)', value: (m.tags || []).join(', ') },
        ],
        submitLabel: 'Salva',
        onSubmit: async (v) => {
          await updateMemory(m.id, v);
          renderBrain(container, router);
        },
      });
    });
  });

  container.querySelectorAll('.delete-memory-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      if (confirm('Spostare questo appunto nel cestino?')) {
        store.moveToTrash('brain_memories', btn.dataset.id);
        renderBrain(container, router);
      }
    });
  });

  // Ingest tecnico dentro Controllo manuale -> Note
  const voiceBtn = container.querySelector('#brain-voice-dictate-btn');
  if (voiceBtn) {
    voiceBtn.addEventListener('click', () => {
      const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (!SpeechRecognition) {
        showToast('Il tuo browser non supporta la dettatura vocale diretta.', 'info', 4000);
        return;
      }
      const recognition = new SpeechRecognition();
      recognition.lang = 'it-IT';
      recognition.interimResults = false;
      voiceBtn.innerHTML = `${icon('mic', 13)} <span>In ascolto…</span>`;
      recognition.onresult = (event) => {
        const transcript = event.results?.[0]?.[0]?.transcript || '';
        const txtEl = container.querySelector('#brain-ingest-text');
        if (txtEl && transcript) {
          txtEl.value = (txtEl.value ? `${txtEl.value} ` : '') + transcript;
        }
      };
      recognition.onerror = () => {
        voiceBtn.innerHTML = `${icon('mic', 13)} <span>Dettatura Vocale</span>`;
      };
      recognition.onend = () => {
        voiceBtn.innerHTML = `${icon('mic', 13)} <span>Dettatura Vocale</span>`;
      };
      recognition.start();
    });
  }

  container.querySelectorAll('.brain-domain-pill').forEach(btn => {
    btn.addEventListener('click', () => {
      selectedDomainCapture = btn.dataset.domain;
      renderBrain(container, router);
    });
  });
  container.querySelector('#brain-ingest-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const title = container.querySelector('#brain-ingest-title')?.value.trim() || '';
    const text = container.querySelector('#brain-ingest-text')?.value.trim() || '';
    const tags = (container.querySelector('#brain-ingest-tags')?.value || '').split(',').map(s => s.trim()).filter(Boolean);
    if (!text) return;
    try {
      const args = { title, text, domain: selectedDomainCapture, sourceType: 'manual', tags };
      const proposal = await proposeKnowledge(args);
      openBrainPreview({
        args,
        proposal,
        onSaved: (res) => {
          lastIngestFeedback = res;
          renderBrain(container, router);
        },
      });
    } catch (err) {
      alert('IA non disponibile: ' + err.message);
    }
  });
  container.querySelector('#close-ingest-fb-btn')?.addEventListener('click', () => {
    lastIngestFeedback = null;
    renderBrain(container, router);
  });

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

  container.querySelector('#brain-graph-type-filter')?.addEventListener('change', (e) => {
    graphTypeFilter = e.target.value;
    renderBrain(container, router);
  });
  container.querySelectorAll('.graph-node-chip').forEach(btn => {
    btn.addEventListener('click', () => {
      selectedGraphNodeId = btn.dataset.id;
      renderBrain(container, router);
    });
  });
  container.querySelectorAll('.graph-node-edit-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const n = store.getById('brain_nodes', btn.dataset.id);
      if (!n) return;
      openFormModal({
        title: 'Modifica nodo',
        fields: [
          { id: 'label', label: 'Nome', value: n.label, required: true },
          { id: 'node_type', label: 'Tipo', type: 'select', value: n.node_type, options: NODE_TYPE_OPTIONS },
        ],
        submitLabel: 'Salva',
        onSubmit: (v) => { updateNode(n.id, v); renderBrain(container, router); },
      });
    });
  });
  container.querySelectorAll('.graph-node-delete-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      if (confirm('Eliminare il nodo e i suoi collegamenti?')) {
        deleteNode(btn.dataset.id);
        selectedGraphNodeId = null;
        renderBrain(container, router);
      }
    });
  });
  container.querySelectorAll('.graph-edge-edit-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const edge = store.getById('brain_edges', btn.dataset.id);
      if (!edge) return;
      openFormModal({
        title: 'Modifica collegamento',
        fields: [{ id: 'relation_type', label: 'Relazione', value: edge.relation_type, required: true }],
        submitLabel: 'Salva',
        onSubmit: (v) => { updateEdge(edge.id, v); renderBrain(container, router); },
      });
    });
  });
  container.querySelectorAll('.graph-edge-delete-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      if (confirm('Eliminare questo collegamento?')) {
        deleteEdge(btn.dataset.id);
        renderBrain(container, router);
      }
    });
  });
}
