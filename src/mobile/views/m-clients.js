// src/mobile/views/m-clients.js
// Clienti & Preventivi Mobile: anagrafica ricercabile + scheda cliente mobile
// con KPI, stato preventivi/pagamenti in bottom-sheet nativo e nota per PDF completo su Desktop.

import { store } from '../../services/store.js';
import { showToastWithAction } from '../../utils/toast.js';
import { header, mi, esc, eur, dueLabel, isOverdue, clientName, prioBadge, checkButton } from '../ui.js';
import { openTodoSheet, toggleTodo, openClientQuickSheet, openQuotePaymentSheet } from '../forms.js';

const state = { query: '', selectMode: false, selected: new Set() };
const QUOTE_TONE = { accettato: 'green', inviato: 'blue', bozza: '', rifiutato: 'red', scaduto: 'amber' };

export function clientMoney(profile) {
  let agreed = 0;
  let paid = 0;
  for (const q of profile.quotes) {
    if (q.status !== 'rifiutato') agreed += Number(q.agreed_total) || 0;
  }
  for (const t of profile.todos) {
    if (t.compensation_mode === 'autonomous' || t.compensation_mode === 'extra') {
      agreed += Number(t.compensation_amount) || 0;
    }
  }
  for (const p of profile.payments) {
    if (p.status !== 'incassato') continue;
    paid += (p.type === 'rimborso' ? -1 : 1) * (Number(p.amount) || 0);
  }
  return { agreed, paid, residual: Math.max(0, agreed - paid) };
}

function paintClientRows(container) {
  const q = state.query.trim().toLowerCase();
  const clients = store.getAll('clients')
    .filter(c => !q || `${clientName(c)} ${c.contact_person || ''} ${c.email || ''} ${c.city || ''} ${(c.tags || []).join(' ')}`.toLowerCase().includes(q))
    .sort((a, b) => clientName(a).localeCompare(clientName(b)));

  const listEl = container.querySelector('#cl-list');
  listEl.innerHTML = clients.length ? clients.map(c => {
    const p = store.getClientFullProfile(c.id);
    const money = clientMoney(p);
    const picked = state.selected.has(c.id);
    if (state.selectMode) {
      return `
        <button type="button" class="m-row" data-cl-pick="${esc(c.id)}">
          <span class="m-icon-badge ${picked ? 'green' : 'subtle'}">${picked ? mi('check', 18) : ''}</span>
          <span class="m-row-main">
            <span class="m-row-title">${esc(clientName(c))}</span>
            <span class="m-row-sub">${esc(c.email || c.city || (c.type === 'company' ? 'Azienda' : 'Privato'))}</span>
          </span>
        </button>`;
    }
    return `
      <button type="button" class="m-row" data-m-nav="client" data-m-params='${esc(JSON.stringify({ id: c.id }))}'>
        <span class="m-avatar m-avatar-sm" aria-hidden="true">${esc(clientName(c).charAt(0).toUpperCase())}</span>
        <span class="m-row-main">
          <span class="m-row-title">${esc(clientName(c))}</span>
          <span class="m-row-sub">${esc([
            p.quotes.length ? `${p.quotes.length} preventivi` : '',
            money.residual > 0 ? `residuo ${eur(money.residual)}` : '',
            p.activeMRR > 0 ? `${eur(p.activeMRR)}/mese` : '',
          ].filter(Boolean).join(' · ') || c.email || c.city || 'Scheda cliente')}</span>
        </span>
        <span class="m-row-end">${mi('chevron', 18)}</span>
      </button>`;
  }).join('') : `<div class="m-empty">${q ? 'Nessun cliente trovato.' : 'Nessun cliente in archivio. Tocca "+" in alto per aggiungerne uno.'}</div>`;
}

function renderList(container, ctx) {
  container.innerHTML = `
    ${header({
      title: 'Clienti',
      subtitle: `${store.getAll('clients').length} in archivio`,
      back: ctx.canGoBack,
      initial: ctx.initial,
      right: `
        <button type="button" class="m-link" id="cl-sel-toggle">${state.selectMode ? 'Fine' : 'Seleziona'}</button>
        <button type="button" class="m-icon-btn" id="cl-new" aria-label="Nuovo cliente">${mi('plus', 20)}</button>`,
    })}
    <div class="m-page">
      ${state.selectMode ? `
        <div class="m-card m-card-compact m-mb-3" style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
          <span class="m-small"><strong>${state.selected.size}</strong> selezionati</span>
          <button type="button" class="m-btn m-btn-danger m-btn-auto" id="cl-bulk-del" ${state.selected.size === 0 ? 'disabled' : ''}>Elimina (${state.selected.size})</button>
        </div>` : ''}
      <label class="m-search">
        ${mi('search', 18)}
        <input type="search" id="cl-q" placeholder="Cerca per nome, email o città…" value="${esc(state.query)}" aria-label="Cerca clienti" />
      </label>
      <div class="m-list" id="cl-list"></div>
    </div>`;

  paintClientRows(container);

  container.querySelector('#cl-sel-toggle').addEventListener('click', () => {
    state.selectMode = !state.selectMode;
    if (!state.selectMode) state.selected.clear();
    ctx.refresh();
  });
  container.querySelector('#cl-bulk-del')?.addEventListener('click', () => {
    const ids = [...state.selected];
    if (!ids.length) return;
    store.runBatch(() => { for (const id of ids) store.moveToTrash('clients', id); });
    state.selected.clear();
    state.selectMode = false;
    showToastWithAction(`${ids.length} clienti spostati nel cestino.`, 'Annulla', () => {
      store.runBatch(() => { for (const id of ids) store.restoreFromTrash('clients', id); });
      ctx.refresh();
    }, { durationMs: 6000 });
    ctx.refresh();
  });
  container.querySelector('#cl-list').addEventListener('click', (e) => {
    const pk = e.target.closest('[data-cl-pick]');
    if (!pk) return;
    const id = pk.dataset.clPick;
    if (state.selected.has(id)) state.selected.delete(id);
    else state.selected.add(id);
    ctx.refresh();
  });

  container.querySelector('#cl-q').addEventListener('input', (e) => {
    state.query = e.target.value;
    paintClientRows(container);
  });

  container.querySelector('#cl-new').addEventListener('click', () => {
    openClientQuickSheet(null, { onChange: () => ctx.refresh() });
  });
}

function renderDetail(container, ctx, id) {
  const profile = store.getClientFullProfile(id);
  if (!profile) {
    container.innerHTML = `
      ${header({ title: 'Cliente', back: true, initial: ctx.initial })}
      <div class="m-page"><div class="m-card m-empty">Cliente non più presente.</div></div>`;
    return;
  }

  const { client: c, quotes, todos, appointments, activeMRR } = profile;
  const money = clientMoney(profile);
  const openTodos = todos.filter(t => !t.is_completed);

  container.innerHTML = `
    ${header({
      title: clientName(c),
      subtitle: [c.type === 'company' ? 'Azienda' : 'Privato', c.contact_person ? `Ref. ${c.contact_person}` : ''].filter(Boolean).join(' · '),
      back: true,
      initial: ctx.initial,
      right: `<button type="button" class="m-icon-btn" id="cl-edit" aria-label="Modifica cliente">${mi('edit', 19)}</button>`,
    })}
    <div class="m-page">
      ${c.phone || c.email ? `
        <div class="m-btn-row">
          ${c.phone ? `<a class="m-btn" href="tel:${esc(String(c.phone).replace(/\s+/g, ''))}">${mi('phone', 18)} Chiama</a>` : ''}
          ${c.email ? `<a class="m-btn" href="mailto:${esc(c.email)}">${mi('mail', 18)} Email</a>` : ''}
        </div>` : ''}

      <div class="m-stat-grid">
        <div class="m-stat">
          <span class="m-stat-label">Concordato</span>
          <span class="m-stat-value m-stat-value-sm">${eur(money.agreed)}</span>
        </div>
        <div class="m-stat">
          <span class="m-stat-label">Incassato</span>
          <span class="m-stat-value m-stat-value-sm m-tone-green">${eur(money.paid)}</span>
        </div>
        <div class="m-stat">
          <span class="m-stat-label">Da incassare</span>
          <span class="m-stat-value m-stat-value-sm ${money.residual > 0 ? 'm-tone-red' : 'm-tone-sec'}">${eur(money.residual)}</span>
        </div>
      </div>

      ${activeMRR > 0 ? `<div class="m-ok">Canone ricorrente attivo: <strong>${eur(activeMRR, { decimals: 2 })}/mese</strong></div>` : ''}

      <section class="m-section">
        <div class="m-section-head">
          <h2>Preventivi</h2>
          <span class="m-small">${quotes.length}</span>
        </div>
        <div class="m-list">
          ${quotes.length ? quotes.map(q => `
            <div class="m-row">
              <span class="m-row-main">
                <span class="m-row-title">${esc(q.title || 'Preventivo')}</span>
                <span class="m-row-sub">N. ${esc(q.quote_number || '—')} · ${eur(q.agreed_total || 0)}${q.work_status ? ` · ${esc(q.work_status)}` : ''}</span>
              </span>
              <span class="m-row-end m-row-end-stack">
                <span class="m-tag ${QUOTE_TONE[q.status] ?? ''}">${esc(q.status || 'bozza')}</span>
                <button type="button" class="m-btn m-btn-sm" data-quote="${esc(q.id)}">Pagamenti</button>
              </span>
            </div>`).join('') : '<div class="m-empty">Nessun preventivo associato.</div>'}
        </div>
        <p class="m-small">Generazione PDF completa e composizione righe preventivo sono disponibili su Vista Desktop.</p>
      </section>

      <section class="m-section">
        <div class="m-section-head">
          <h2>To-do cliente</h2>
          <button type="button" class="m-link" id="cl-add-todo">+ Aggiungi</button>
        </div>
        <div class="m-list">
          ${openTodos.length ? openTodos.map(t => `
            <div class="m-row">
              ${checkButton(false, `data-toggle="${esc(t.id)}" aria-label="Segna come completato: ${esc(t.title)}"`)}
              <button type="button" class="m-row-main-btn" data-edit="${esc(t.id)}">
                <span class="m-row-title">${esc(t.title)}</span>
                <span class="m-row-sub ${isOverdue(t) ? 'm-late' : ''}">${esc(dueLabel(t) || 'Senza scadenza')}</span>
              </button>
              <span class="m-row-end">${prioBadge(t.priority)}</span>
            </div>`).join('') : '<div class="m-empty">Nessun to-do aperto per questo cliente.</div>'}
        </div>
      </section>

      ${appointments.length ? `
        <section class="m-section">
          <div class="m-section-head"><h2>Agenda cliente</h2></div>
          <div class="m-list">
            ${appointments.slice(0, 6).map(a => `
              <div class="m-row">
                <span class="m-icon-badge amber">${mi('calendar', 18)}</span>
                <span class="m-row-main">
                  <span class="m-row-title">${esc(a.title)}</span>
                  <span class="m-row-sub">${esc(String(a.start_time || '').slice(0, 16).replace('T', ' '))}${a.location ? ` · ${esc(a.location)}` : ''}</span>
                </span>
              </div>`).join('')}
          </div>
        </section>` : ''}

      ${c.notes || c.address || c.vat_number ? `
        <section class="m-section">
          <div class="m-section-head"><h2>Anagrafica & Note</h2></div>
          <div class="m-card">
            ${c.address ? `<p class="m-small">${esc(c.address)}${c.city ? `, ${esc(c.city)}` : ''}</p>` : ''}
            ${c.vat_number ? `<p class="m-small">P.IVA ${esc(c.vat_number)}</p>` : ''}
            ${c.notes ? `<p class="m-sheet-text m-mt-2">${esc(c.notes)}</p>` : ''}
          </div>
        </section>` : ''}
    </div>`;

  const onChange = () => ctx.refresh();
  container.querySelector('#cl-edit').addEventListener('click', () => openClientQuickSheet(c, { onChange }));
  container.querySelectorAll('[data-quote]').forEach(b => b.addEventListener('click', () => openQuotePaymentSheet(b.dataset.quote, { onChange })));
  container.querySelectorAll('[data-toggle]').forEach(b => b.addEventListener('click', () => toggleTodo(b.dataset.toggle, onChange)));
  container.querySelectorAll('[data-edit]').forEach(b => b.addEventListener('click', () => openTodoSheet(store.getById('todos', b.dataset.edit), { onChange })));
  container.querySelector('#cl-add-todo').addEventListener('click', () => openTodoSheet(null, { onChange, defaults: { client_id: c.id } }));
}

export function render(container, ctx, route) {
  if (route === 'client' && ctx.params?.id) renderDetail(container, ctx, ctx.params.id);
  else renderList(container, ctx);
}
