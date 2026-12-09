// src/mobile/views/m-notes.js
// Vista Mobile deterministica "Note & Inbox": appunti rapidi in Inbox + Note strutturate (0 chiamate IA).

import { store } from '../../services/store.js';
import { BRAIN_DOMAINS } from '../../services/brain.js';
import { showToast } from '../../utils/toast.js';
import { header, mi, esc, openSheet, formSheet } from '../ui.js';
import { openNoteSheet, trashWithUndo } from '../forms.js';

const state = { filter: 'all', query: '' };
const DOMAIN_OPTIONS = Object.entries(BRAIN_DOMAINS).map(([value, m]) => ({ value, label: m.label }));
const colorOf = (id) => `c${[...String(id)].reduce((n, ch) => n + ch.charCodeAt(0), 0) % 5}`;

function matches(text, q) {
  return !q || String(text || '').toLowerCase().includes(q);
}

function paint(container) {
  const q = state.query.trim().toLowerCase();
  const inbox = store.getQueuedNotes()
    .filter(n => matches(n.content, q))
    .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));

  const notes = store.getAll('brain_memories')
    .filter(m => !m.document_id)
    .filter(m => matches(`${m.title} ${m.content} ${(m.tags || []).join(' ')}`, q))
    .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));

  const show = (k) => state.filter === 'all' || state.filter === k;

  container.querySelector('#notes-body').innerHTML = `
    ${show('inbox') ? `
      <section class="m-section">
        <div class="m-section-head">
          <h2>Inbox veloce</h2>
          <span class="m-small">${inbox.length}</span>
        </div>
        <div class="m-list">
          ${inbox.length ? inbox.slice(0, 100).map(item => `
            <button type="button" class="m-row" data-inbox="${esc(item.id)}">
              <span class="m-icon-badge amber">${mi('inbox', 18)}</span>
              <span class="m-row-main">
                <span class="m-row-title">${esc(item.content)}</span>
                <span class="m-row-sub">${esc(String(item.created_at || '').slice(0, 10))}${item.source && item.source !== 'web' ? ` · ${esc(item.source)}` : ''}</span>
              </span>
              <span class="m-row-end">${mi('chevron', 18)}</span>
            </button>`).join('') : '<div class="m-empty">Inbox vuota. Usa il tasto "+" per segnare un appunto al volo.</div>'}
        </div>
      </section>` : ''}

    ${show('notes') ? `
      <section class="m-section m-mt-2">
        <div class="m-section-head">
          <h2>Note salvate</h2>
          <span class="m-small">${notes.length}</span>
        </div>
        ${notes.length ? `
          <div class="m-note-grid">
            ${notes.slice(0, 200).map(n => `
              <button type="button" class="m-note ${colorOf(n.id)}" data-note="${esc(n.id)}">
                ${n.title ? `<span class="m-note-title">${esc(n.title)}</span>` : ''}
                <span class="m-note-body">${esc(n.content)}</span>
                <span class="m-note-foot">${esc(BRAIN_DOMAINS[n.domain]?.label || 'Nota')} · ${esc(String(n.created_at || '').slice(0, 10))}</span>
              </button>`).join('')}
          </div>` : '<div class="m-card m-empty">Nessuna nota salvata.</div>'}
      </section>` : ''}`;

  container.querySelectorAll('[data-filter]').forEach(b => {
    b.setAttribute('aria-pressed', String(state.filter === b.dataset.filter));
  });
}

function openInboxDetail(id, onChange) {
  const item = store.getById('ai_note_queue', id);
  if (!item) return;
  openSheet({
    title: 'Appunto in Inbox',
    body: `
      <p class="m-small m-mb-3">${esc(String(item.created_at || '').slice(0, 10))}${item.source ? ` · ${esc(item.source)}` : ''}</p>
      <div class="m-sheet-text">${esc(item.content)}</div>`,
    footer: `
      <button type="button" class="m-btn m-btn-danger m-btn-auto" data-del>Elimina</button>
      <button type="button" class="m-btn m-btn-primary" data-promote>Archivia in Note</button>`,
    onMount(el, close) {
      el.querySelector('[data-del]').addEventListener('click', () => {
        close();
        trashWithUndo('ai_note_queue', id, 'Appunto', onChange);
      });
      el.querySelector('[data-promote]').addEventListener('click', () => {
        store.create('brain_memories', {
          title: null,
          content: item.content,
          domain: 'general',
          tags: [],
          source: item.source || 'web',
        });
        store.update('ai_note_queue', id, { status: 'processed', processed_at: new Date().toISOString() });
        close();
        showToast('Spostato in Note.', 'success', 2500);
        onChange();
      });
    },
  });
}

function openNoteDetail(id, onChange) {
  const n = store.getById('brain_memories', id);
  if (!n) return;
  openSheet({
    title: n.title || 'Nota',
    body: `
      <p class="m-small m-mb-3">${esc(BRAIN_DOMAINS[n.domain]?.label || n.domain || 'Generale')} · ${esc(String(n.created_at || '').slice(0, 10))}${(n.tags || []).length ? ` · #${esc(n.tags.join(' #'))}` : ''}</p>
      <div class="m-sheet-text">${esc(n.content)}</div>`,
    footer: `
      <button type="button" class="m-btn m-btn-danger m-btn-auto" data-del>Elimina</button>
      <button type="button" class="m-btn m-btn-primary" data-edit>Modifica</button>`,
    onMount(el, close) {
      el.querySelector('[data-del]').addEventListener('click', () => {
        close();
        trashWithUndo('brain_memories', id, 'Nota', onChange);
      });
      el.querySelector('[data-edit]').addEventListener('click', () => {
        close();
        setTimeout(() => formSheet({
          title: 'Modifica nota',
          fields: [
            { id: 'title', label: 'Titolo', value: n.title || '' },
            { id: 'content', label: 'Testo', type: 'textarea', rows: 6, value: n.content || '', required: true },
            { id: 'domain', label: 'Ambito', type: 'select', value: n.domain, options: DOMAIN_OPTIONS },
            { id: 'tags', label: 'Etichette (separate da virgola)', value: (n.tags || []).join(', ') },
          ],
          onSubmit: (v) => {
            const tags = String(v.tags || '').split(',').map(t => t.trim()).filter(Boolean);
            store.update('brain_memories', id, {
              title: v.title?.trim() || null,
              content: v.content.trim(),
              domain: v.domain || 'general',
              tags,
            });
            showToast('Nota aggiornata.', 'success', 2500);
            onChange();
          },
        }), 0);
      });
    },
  });
}

export function render(container, ctx) {
  container.innerHTML = `
    ${header({
      title: 'Note & Inbox',
      subtitle: 'Appunti sincronizzati nel cloud',
      back: true,
      initial: ctx.initial,
      right: `<button type="button" class="m-icon-btn" id="notes-add" aria-label="Nuova nota">${mi('plus', 20)}</button>`,
    })}
    <div class="m-page">
      <label class="m-search">
        ${mi('search', 18)}
        <input type="search" id="notes-q" placeholder="Cerca in appunti e note…" value="${esc(state.query)}" aria-label="Cerca nelle note" />
      </label>

      <div class="m-pills" role="group" aria-label="Filtra Note e Inbox">
        ${[['all', 'Tutte'], ['inbox', 'Inbox veloce'], ['notes', 'Note']].map(([k, l]) => `<button type="button" class="m-pill" data-filter="${k}">${l}</button>`).join('')}
      </div>

      <div id="notes-body"></div>
    </div>`;

  const onChange = () => paint(container);
  paint(container);

  container.querySelector('#notes-q').addEventListener('input', (e) => {
    state.query = e.target.value;
    paint(container);
  });
  container.querySelectorAll('[data-filter]').forEach(b => b.addEventListener('click', () => {
    state.filter = b.dataset.filter;
    paint(container);
  }));
  container.querySelector('#notes-add').addEventListener('click', () => openNoteSheet({ onChange }));
  container.querySelector('#notes-body').addEventListener('click', (e) => {
    const t = e.target.closest('[data-note],[data-inbox]');
    if (!t) return;
    if (t.dataset.note) openNoteDetail(t.dataset.note, onChange);
    else if (t.dataset.inbox) openInboxDetail(t.dataset.inbox, onChange);
  });
}
