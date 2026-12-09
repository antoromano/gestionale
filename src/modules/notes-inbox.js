// src/modules/notes-inbox.js
// Vista deterministica "Note & Inbox": cattura veloce, note archiviate, ricerca,
// modifica diretta e selezione multipla (0 chiamate IA, 100% sincronizzata su Supabase).

import { store } from '../services/store.js';
import { escapeHtml } from '../utils/formatters.js';
import { icon } from '../utils/icons.js';
import { showToast, showToastWithAction } from '../utils/toast.js';

const DOMAIN_LABELS = {
  general: 'Generale',
  work: 'Lavoro',
  client: 'Cliente',
  health: 'Corpo & Salute',
  finance: 'Finanze',
  personal: 'Personale',
  idea: 'Idea',
};

let filterTab = 'all'; // 'all' | 'inbox' | 'notes'
let searchQuery = '';
const selectedKeys = new Set(); // format: "ai_note_queue:<id>" | "brain_memories:<id>"

function formatDateShort(iso) {
  if (!iso) return '—';
  const s = String(iso);
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return s.slice(0, 10);
  return d.toLocaleString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function getAllItems() {
  const queued = store.getQueuedNotes().map(q => ({
    entity: 'ai_note_queue',
    id: q.id,
    key: `ai_note_queue:${q.id}`,
    kind: 'inbox',
    title: '',
    content: q.content || '',
    domain: 'general',
    tags: [],
    source: q.source || 'web',
    created_at: q.created_at || '',
  }));

  const notes = store.getAll('brain_memories')
    .filter(m => !m.document_id)
    .map(m => ({
      entity: 'brain_memories',
      id: m.id,
      key: `brain_memories:${m.id}`,
      kind: 'notes',
      title: m.title || '',
      content: m.content || '',
      domain: m.domain || 'general',
      tags: Array.isArray(m.tags) ? m.tags : [],
      source: m.source || 'manual',
      created_at: m.created_at || '',
    }));

  return [...queued, ...notes]
    .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
}

export function renderNotesInbox(container, router) {
  const allItems = getAllItems();
  const inboxCount = allItems.filter(i => i.kind === 'inbox').length;
  const notesCount = allItems.filter(i => i.kind === 'notes').length;

  const q = searchQuery.trim().toLowerCase();
  const filtered = allItems.filter(item => {
    if (filterTab !== 'all' && item.kind !== filterTab) return false;
    if (!q) return true;
    const hay = `${item.title} ${item.content} ${item.tags.join(' ')} ${DOMAIN_LABELS[item.domain] || item.domain}`.toLowerCase();
    return hay.includes(q);
  });

  // Rimuove eventuali selezioni non più visibili
  const visibleKeySet = new Set(filtered.map(i => i.key));
  for (const k of [...selectedKeys]) {
    if (!visibleKeySet.has(k)) selectedKeys.delete(k);
  }

  const allSelected = filtered.length > 0 && filtered.every(i => selectedKeys.has(i.key));

  container.innerHTML = `
    <div class="stack-md">
      <!-- Form aggiunta rapida -->
      <div class="card">
        <div class="card-header">
          <div>
            <div class="card-title">${icon('note', 15)} <span>Nuovo appunto o nota</span></div>
            <div class="text-xs text-tertiary mt-1">
              Salvataggio immediato nel cloud senza elaborazione IA. Pronto anche per l'esportazione verso il tuo Second Brain locale.
            </div>
          </div>
          <div class="cluster-xs">
            <span class="badge badge-blue">${inboxCount} in Inbox</span>
            <span class="badge badge-gray">${notesCount} Note</span>
          </div>
        </div>

        <form id="ni-create-form" class="stack-sm">
          <div class="form-row">
            <div class="form-group flex-2 mb-0">
              <label class="form-label" for="ni-title">Titolo (opzionale)</label>
              <input type="text" id="ni-title" class="form-input" placeholder="Es. Idea per cliente, appunti call, promemoria..." />
            </div>
            <div class="form-group flex-1 mb-0">
              <label class="form-label" for="ni-domain">Ambito</label>
              <select id="ni-domain" class="form-select">
                ${Object.entries(DOMAIN_LABELS).map(([k, l]) => `<option value="${k}">${escapeHtml(l)}</option>`).join('')}
              </select>
            </div>
            <div class="form-group flex-1 mb-0">
              <label class="form-label" for="ni-tags">Tag (separati da virgola)</label>
              <input type="text" id="ni-tags" class="form-input" placeholder="es. lavoro, idea" />
            </div>
          </div>
          <div class="form-group mb-0">
            <textarea id="ni-content" class="form-textarea" rows="3" required placeholder="Scrivi qui il tuo appunto..."></textarea>
          </div>
          <div class="row-between">
            <span class="text-xs text-tertiary">Suggerimento: usa <strong>⌘K</strong> dalla barra in alto per catturare al volo un appunto in Inbox da qualsiasi pagina.</span>
            <div class="cluster-sm">
              <button type="button" id="ni-save-inbox-btn" class="btn btn-secondary">Salva in Inbox veloce</button>
              <button type="submit" class="btn btn-primary">${icon('plus', 14)} <span>Salva nota</span></button>
            </div>
          </div>
        </form>
      </div>

      <!-- Barra filtri, ricerca e azioni massive -->
      <div class="card">
        <div class="row-between flex-wrap gap-3 mb-3">
          <div class="segmented-control" role="tablist">
            <button type="button" class="tab-btn ${filterTab === 'all' ? 'active' : ''}" data-ni-tab="all">Tutte (${allItems.length})</button>
            <button type="button" class="tab-btn ${filterTab === 'inbox' ? 'active' : ''}" data-ni-tab="inbox">Inbox veloce (${inboxCount})</button>
            <button type="button" class="tab-btn ${filterTab === 'notes' ? 'active' : ''}" data-ni-tab="notes">Note (${notesCount})</button>
          </div>

          <div class="cluster-sm">
            <input type="search" id="ni-search" class="form-input" style="min-width:220px;" placeholder="Cerca per testo o tag..." value="${escapeHtml(searchQuery)}" />
          </div>
        </div>

        ${filtered.length > 0 ? `
          <div class="row-between surface-box py-2 px-3 mb-3">
            <label class="checkbox-label text-sm">
              <input type="checkbox" id="ni-select-all" ${allSelected ? 'checked' : ''} />
              <span>${selectedKeys.size > 0 ? `${selectedKeys.size} selezionate` : `Seleziona tutte (${filtered.length})`}</span>
            </label>
            ${selectedKeys.size > 0 ? `
              <div class="cluster-sm">
                <button type="button" id="ni-bulk-promote" class="btn btn-sm btn-secondary">Sposta in Note</button>
                <button type="button" id="ni-bulk-delete" class="btn btn-sm btn-danger">${icon('trash', 13)} <span>Elimina (${selectedKeys.size})</span></button>
              </div>
            ` : `<span class="text-xs text-tertiary">${filtered.length} ${filtered.length === 1 ? 'elemento' : 'elementi'}</span>`}
          </div>
        ` : ''}

        ${filtered.length === 0 ? `
          <div class="empty-state">
            <div class="empty-state-title">Nessun appunto trovato</div>
            <div class="empty-state-subtitle">${q ? 'Prova a cambiare i termini di ricerca.' : 'Scrivi il tuo primo appunto qui sopra o usa ⌘K.'}</div>
          </div>
        ` : `
          <div class="stack-xs">
            ${filtered.map(item => `
              <div class="surface-box-white row-between gap-3" style="align-items:flex-start;">
                <label class="checkbox-label" style="margin-top:2px;">
                  <input type="checkbox" class="ni-item-check" data-key="${escapeHtml(item.key)}" ${selectedKeys.has(item.key) ? 'checked' : ''} />
                </label>
                <div class="flex-1 min-w-0">
                  <div class="cluster-xs flex-wrap mb-1">
                    <span class="badge badge-sm ${item.kind === 'inbox' ? 'badge-amber' : 'badge-blue'}">
                      ${item.kind === 'inbox' ? 'Inbox veloce' : (DOMAIN_LABELS[item.domain] || item.domain)}
                    </span>
                    ${item.source && item.source !== 'manual' && item.source !== 'web' ? `<span class="badge badge-sm badge-gray">${escapeHtml(item.source)}</span>` : ''}
                    ${item.title ? `<strong class="text-sm text-primary">${escapeHtml(item.title)}</strong>` : ''}
                    <span class="text-xs text-tertiary">${escapeHtml(formatDateShort(item.created_at))}</span>
                  </div>
                  <div class="text-sm text-primary pre-wrap">${escapeHtml(item.content)}</div>
                  ${item.tags.length > 0 ? `
                    <div class="cluster-xs flex-wrap mt-1">
                      ${item.tags.map(t => `<span class="badge badge-sm badge-gray">#${escapeHtml(t)}</span>`).join('')}
                    </div>
                  ` : ''}
                </div>
                <div class="cluster-xs">
                  ${item.kind === 'inbox' ? `
                    <button type="button" class="btn btn-sm btn-secondary ni-promote-btn" data-id="${escapeHtml(item.id)}" title="Archivia come nota strutturata">Archivia</button>
                  ` : `
                    <button type="button" class="btn btn-sm btn-secondary ni-edit-btn" data-id="${escapeHtml(item.id)}" title="Modifica nota">${icon('edit', 13)}</button>
                  `}
                  <button type="button" class="btn btn-sm btn-secondary ni-delete-btn" data-entity="${escapeHtml(item.entity)}" data-id="${escapeHtml(item.id)}" title="Sposta nel cestino">${icon('trash', 13)}</button>
                </div>
              </div>
            `).join('')}
          </div>
        `}
      </div>
    </div>

    <div id="ni-modal-host"></div>
  `;

  // Form salvataggio Nota
  container.querySelector('#ni-create-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const content = container.querySelector('#ni-content').value.trim();
    if (!content) return;
    const title = container.querySelector('#ni-title').value.trim();
    const domain = container.querySelector('#ni-domain').value || 'general';
    const tags = container.querySelector('#ni-tags').value
      .split(',')
      .map(t => t.trim())
      .filter(Boolean);

    const created = store.create('brain_memories', {
      title: title || null,
      content,
      domain,
      tags,
      source: 'manual',
    });
    showToastWithAction('Nota salvata.', 'Annulla', () => {
      store.moveToTrash('brain_memories', created.id);
      renderNotesInbox(container, router);
    }, { durationMs: 5000 });
    renderNotesInbox(container, router);
  });

  // Salvataggio in Inbox veloce
  container.querySelector('#ni-save-inbox-btn')?.addEventListener('click', () => {
    const content = container.querySelector('#ni-content').value.trim();
    if (!content) {
      container.querySelector('#ni-content').focus();
      return;
    }
    const created = store.addQueuedNote(content, 'web');
    showToastWithAction('Salvato in Inbox veloce.', 'Annulla', () => {
      if (created?.id) store.moveToTrash('ai_note_queue', created.id);
      renderNotesInbox(container, router);
    }, { durationMs: 5000 });
    renderNotesInbox(container, router);
  });

  // Filtri tab
  container.querySelectorAll('[data-ni-tab]').forEach(btn => {
    btn.addEventListener('click', () => {
      filterTab = btn.dataset.niTab;
      selectedKeys.clear();
      renderNotesInbox(container, router);
    });
  });

  // Ricerca
  container.querySelector('#ni-search')?.addEventListener('input', (e) => {
    searchQuery = e.target.value;
    renderNotesInbox(container, router);
    const inp = container.querySelector('#ni-search');
    if (inp) {
      inp.focus();
      inp.setSelectionRange(inp.value.length, inp.value.length);
    }
  });

  // Seleziona tutto
  container.querySelector('#ni-select-all')?.addEventListener('change', (e) => {
    if (e.target.checked) filtered.forEach(i => selectedKeys.add(i.key));
    else selectedKeys.clear();
    renderNotesInbox(container, router);
  });

  // Checkbox singole
  container.querySelectorAll('.ni-item-check').forEach(chk => {
    chk.addEventListener('change', () => {
      if (chk.checked) selectedKeys.add(chk.dataset.key);
      else selectedKeys.delete(chk.dataset.key);
      renderNotesInbox(container, router);
    });
  });

  // Promozione singola Inbox → Nota
  container.querySelectorAll('.ni-promote-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const qItem = store.getById('ai_note_queue', btn.dataset.id);
      if (!qItem) return;
      store.create('brain_memories', {
        title: null,
        content: qItem.content,
        domain: 'general',
        tags: [],
        source: qItem.source || 'web',
      });
      store.update('ai_note_queue', qItem.id, { status: 'processed', processed_at: new Date().toISOString() });
      showToast('Appunto archiviato tra le Note.', 'success', 2500);
      renderNotesInbox(container, router);
    });
  });

  // Modifica nota
  container.querySelectorAll('.ni-edit-btn').forEach(btn => {
    btn.addEventListener('click', () => openEditNoteModal(container, router, btn.dataset.id));
  });

  // Elimina singola (cestino + Annulla)
  container.querySelectorAll('.ni-delete-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const { entity, id } = btn.dataset;
      store.moveToTrash(entity, id);
      selectedKeys.delete(`${entity}:${id}`);
      showToastWithAction('Spostato nel cestino.', 'Annulla', () => {
        store.restoreFromTrash(entity, id);
        renderNotesInbox(container, router);
      }, { durationMs: 5000 });
      renderNotesInbox(container, router);
    });
  });

  // Azione massiva: Sposta in Note (solo voci Inbox selezionate)
  container.querySelector('#ni-bulk-promote')?.addEventListener('click', () => {
    let promoted = 0;
    for (const k of [...selectedKeys]) {
      const [entity, id] = k.split(':');
      if (entity !== 'ai_note_queue') continue;
      const qItem = store.getById('ai_note_queue', id);
      if (!qItem) continue;
      store.create('brain_memories', {
        title: null,
        content: qItem.content,
        domain: 'general',
        tags: [],
        source: qItem.source || 'web',
      });
      store.update('ai_note_queue', qItem.id, { status: 'processed', processed_at: new Date().toISOString() });
      promoted++;
    }
    selectedKeys.clear();
    showToast(promoted > 0 ? `${promoted} appunti spostati in Note.` : 'Nessuna voce di Inbox selezionata.', promoted > 0 ? 'success' : 'info');
    renderNotesInbox(container, router);
  });

  // Azione massiva: Elimina selezionate
  container.querySelector('#ni-bulk-delete')?.addEventListener('click', () => {
    const pairs = [...selectedKeys].map(k => {
      const idx = k.indexOf(':');
      return { entity: k.slice(0, idx), id: k.slice(idx + 1) };
    });
    if (pairs.length === 0) return;
    for (const { entity, id } of pairs) {
      store.moveToTrash(entity, id);
    }
    selectedKeys.clear();
    showToastWithAction(`${pairs.length} elementi spostati nel cestino.`, 'Annulla', () => {
      for (const { entity, id } of pairs) store.restoreFromTrash(entity, id);
      renderNotesInbox(container, router);
    }, { durationMs: 6000 });
    renderNotesInbox(container, router);
  });
}

function openEditNoteModal(container, router, id) {
  const note = store.getById('brain_memories', id);
  if (!note) return;
  const host = container.querySelector('#ni-modal-host');
  if (!host) return;
  host.innerHTML = `
    <div class="modal-overlay">
      <div class="modal-dialog">
        <div class="modal-header">
          <div class="modal-title">Modifica nota</div>
          <button type="button" class="btn btn-sm btn-secondary btn-icon" data-close-modal aria-label="Chiudi">${icon('close', 14)}</button>
        </div>
        <form id="ni-edit-form">
          <div class="modal-body stack-sm">
            <div class="form-group mb-0">
              <label class="form-label" for="ni-edit-title">Titolo</label>
              <input type="text" id="ni-edit-title" class="form-input" value="${escapeHtml(note.title || '')}" />
            </div>
            <div class="form-row">
              <div class="form-group flex-1 mb-0">
                <label class="form-label" for="ni-edit-domain">Ambito</label>
                <select id="ni-edit-domain" class="form-select">
                  ${Object.entries(DOMAIN_LABELS).map(([k, l]) => `<option value="${k}" ${(note.domain || 'general') === k ? 'selected' : ''}>${escapeHtml(l)}</option>`).join('')}
                </select>
              </div>
              <div class="form-group flex-1 mb-0">
                <label class="form-label" for="ni-edit-tags">Tag (separati da virgola)</label>
                <input type="text" id="ni-edit-tags" class="form-input" value="${escapeHtml((note.tags || []).join(', '))}" />
              </div>
            </div>
            <div class="form-group mb-0">
              <label class="form-label" for="ni-edit-content">Contenuto *</label>
              <textarea id="ni-edit-content" class="form-textarea" rows="6" required>${escapeHtml(note.content || '')}</textarea>
            </div>
          </div>
          <div class="modal-footer">
            <button type="button" class="btn btn-secondary" data-close-modal>Annulla</button>
            <button type="submit" class="btn btn-primary">Salva modifiche</button>
          </div>
        </form>
      </div>
    </div>`;

  const close = () => { host.innerHTML = ''; };
  host.querySelectorAll('[data-close-modal]').forEach(b => b.addEventListener('click', close));
  host.querySelector('#ni-edit-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const content = host.querySelector('#ni-edit-content').value.trim();
    if (!content) return;
    const title = host.querySelector('#ni-edit-title').value.trim();
    const domain = host.querySelector('#ni-edit-domain').value || 'general';
    const tags = host.querySelector('#ni-edit-tags').value.split(',').map(t => t.trim()).filter(Boolean);
    store.update('brain_memories', id, { title: title || null, content, domain, tags });
    close();
    showToast('Nota aggiornata.', 'success', 2500);
    renderNotesInbox(container, router);
  });
}
