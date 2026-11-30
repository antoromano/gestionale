// src/mobile/views/m-search.js
// Ricerca globale cross-entità Mobile: To-do, Agenda, Clienti, Preventivi, Note, Fatti e Movimenti.

import { store } from '../../services/store.js';
import { header, mi, esc, eur, dueLabel, clientName, relativeDay, dayOf, textSheet } from '../ui.js';
import { openTodoSheet, openAppointmentSheet, openTransactionSheet, openQuotePaymentSheet } from '../forms.js';

let query = '';
let scope = 'all';

function results(q) {
  const has = (...parts) => parts.join(' ').toLowerCase().includes(q);
  const out = [];

  if (scope === 'all' || scope === 'todos') {
    for (const t of store.getAll('todos')) {
      if (has(t.title, t.notes)) {
        out.push({ kind: 'todo', icon: 'tasks', tone: '', title: t.title, sub: `To-do${t.is_completed ? ' completato' : ''}${t.due_date ? ` · ${dueLabel(t)}` : ''}`, item: t });
      }
    }
    for (const a of store.getAll('appointments')) {
      if (has(a.title, a.location, a.description)) {
        out.push({ kind: 'appt', icon: 'calendar', tone: 'amber', title: a.title, sub: `Agenda · ${relativeDay(dayOf(a.start_time))}`, item: a });
      }
    }
  }

  if (scope === 'all' || scope === 'clients') {
    for (const c of store.getAll('clients')) {
      if (has(clientName(c), c.contact_person, c.email, c.city, c.notes)) {
        out.push({ kind: 'client', icon: 'briefcase', tone: 'amber', title: clientName(c), sub: `Cliente${c.city ? ` · ${c.city}` : ''}`, item: c });
      }
    }
    for (const qu of store.getAll('quotes')) {
      if (has(qu.title, qu.quote_number)) {
        out.push({ kind: 'quote', icon: 'doc', tone: '', title: qu.title || 'Preventivo', sub: `Preventivo N. ${qu.quote_number || '—'} · ${eur(qu.agreed_total || 0)}`, item: qu });
      }
    }
  }

  if (scope === 'all' || scope === 'brain') {
    for (const m of store.getAll('brain_memories').filter(x => !x.document_id)) {
      if (has(m.title, m.content)) {
        out.push({ kind: 'note', icon: 'note', tone: 'purple', title: m.title || String(m.content).slice(0, 60), sub: 'Nota Second Brain', item: m });
      }
    }
    for (const f of store.getActiveFacts()) {
      if (has(f.subject, f.fact_key, f.fact_value)) {
        out.push({ kind: 'fact', icon: 'pin', tone: 'purple', title: `${String(f.fact_key).replace(/_/g, ' ')}: ${f.fact_value}`, sub: `Fatto · ${f.subject}`, item: f });
      }
    }
  }

  if (scope === 'all' || scope === 'finances') {
    for (const tx of store.getAll('finance_transactions')) {
      if (has(tx.description, tx.category)) {
        out.push({ kind: 'tx', icon: 'wallet', tone: tx.type === 'income' ? 'green' : '', title: tx.description || tx.category, sub: `${tx.type === 'income' ? 'Entrata' : 'Spesa'} · ${eur(tx.amount, { decimals: 2 })} · ${String(tx.date).slice(0, 10)}`, item: tx });
      }
    }
  }

  return out;
}

function paint(container, ctx) {
  const q = query.trim().toLowerCase();
  const host = container.querySelector('#search-results');

  container.querySelectorAll('[data-scope]').forEach(b => {
    b.setAttribute('aria-pressed', String(scope === b.dataset.scope));
  });

  if (q.length < 2) {
    host.innerHTML = '<div class="m-card m-empty">Digita almeno 2 caratteri per cercare in to-do, agenda, clienti, preventivi, note, fatti e finanze.</div>';
    return;
  }

  const list = results(q);
  host.innerHTML = list.length
    ? `
      <p class="m-small m-mb-2">${list.length} ${list.length === 1 ? 'risultato' : 'risultati'}${list.length > 80 ? ' (primi 80)' : ''}</p>
      <div class="m-list">
        ${list.slice(0, 80).map((r, i) => `
          <button type="button" class="m-row" data-i="${i}">
            <span class="m-icon-badge ${r.tone}">${mi(r.icon, 18)}</span>
            <span class="m-row-main">
              <span class="m-row-title">${esc(r.title)}</span>
              <span class="m-row-sub">${esc(r.sub)}</span>
            </span>
            <span class="m-row-end">${mi('chevron', 18)}</span>
          </button>`).join('')}
      </div>`
    : '<div class="m-card m-empty">Nessun risultato trovato.</div>';

  host.querySelectorAll('[data-i]').forEach(b => b.addEventListener('click', () => {
    const r = list[Number(b.dataset.i)];
    const onChange = () => paint(container, ctx);
    if (r.kind === 'todo') openTodoSheet(store.getById('todos', r.item.id), { onChange });
    else if (r.kind === 'appt') openAppointmentSheet(store.getById('appointments', r.item.id), { onChange });
    else if (r.kind === 'tx') openTransactionSheet(store.getById('finance_transactions', r.item.id), { onChange });
    else if (r.kind === 'client') ctx.navigate('client', { id: r.item.id });
    else if (r.kind === 'quote') openQuotePaymentSheet(r.item.id, { onChange });
    else if (r.kind === 'note') textSheet(r.item.title || 'Nota', r.item.content);
    else if (r.kind === 'fact') textSheet(r.title, `${r.item.subject} — ${r.item.fact_key}: ${r.item.fact_value}`);
  }));
}

export function render(container, ctx) {
  container.innerHTML = `
    ${header({ title: 'Cerca', subtitle: 'Ricerca globale cross-entità', back: true, initial: ctx.initial })}
    <div class="m-page">
      <label class="m-search">
        ${mi('search', 18)}
        <input type="search" id="search-q" placeholder="Cerca ovunque…" value="${esc(query)}" aria-label="Cerca ovunque" enterkeyhint="search" />
      </label>

      <div class="m-pills" role="group" aria-label="Ambito ricerca">
        ${[
          ['all', 'Tutti'],
          ['todos', 'To-do & Agenda'],
          ['clients', 'Clienti & Prev.'],
          ['brain', 'Note & Fatti'],
          ['finances', 'Finanze'],
        ].map(([k, l]) => `<button type="button" class="m-pill" data-scope="${k}">${l}</button>`).join('')}
      </div>

      <div id="search-results"></div>
    </div>`;

  const input = container.querySelector('#search-q');
  input.addEventListener('input', () => {
    query = input.value;
    paint(container, ctx);
  });
  container.querySelectorAll('[data-scope]').forEach(b => b.addEventListener('click', () => {
    scope = b.dataset.scope;
    paint(container, ctx);
  }));

  paint(container, ctx);
  setTimeout(() => input.focus(), 40);
}
