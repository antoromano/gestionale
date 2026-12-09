// src/mobile/views/m-add.js
// Schermata "+" Cattura Rapida deterministica: 6 azioni touch-friendly + Appunto rapido Inbox (0 chiamate IA).

import { store } from '../../services/store.js';
import { header, mi, esc } from '../ui.js';
import { showToastWithAction } from '../../utils/toast.js';
import {
  openTodoSheet,
  openTransactionSheet,
  openQuickBodyPickerSheet,
  openNoteSheet,
  openAppointmentSheet,
  openClientQuickSheet,
  openProjectSheet,
} from '../forms.js';

let draft = '';

const ACTIONS = [
  { id: 'todo', label: 'Nuovo To-do', sub: 'Attività con scadenza, cliente o progetto', icon: 'tasks', tone: '' },
  { id: 'project', label: 'Nuovo Progetto', sub: 'Progetto personale o interno (Niolab, app, ecc.)', icon: 'folder', tone: '' },
  { id: 'client', label: 'Nuovo Cliente', sub: 'Privato o azienda sincronizzato sul cloud', icon: 'briefcase', tone: 'amber' },
  { id: 'money', label: 'Nuova Spesa / Entrata', sub: 'Registra subito un movimento finanziario', icon: 'wallet', tone: 'green' },
  { id: 'workout', label: 'Allenamento & Biometria', sub: 'Serie/carico di oggi o peso, sonno e macro', icon: 'flame', tone: 'amber' },
  { id: 'note', label: 'Nuova Nota', sub: 'Appunto con titolo, ambito e tag', icon: 'note', tone: 'purple' },
  { id: 'event', label: 'Nuovo Evento in Agenda', sub: 'Call, incontro, rilascio o scadenza', icon: 'calendar', tone: '' },
];

export function render(container, ctx) {
  const queued = store.getQueuedNotes().length;

  container.innerHTML = `
    ${header({ title: 'Cattura rapida', subtitle: 'Salvataggio immediato nel cloud', back: true, initial: ctx.initial })}
    <div class="m-page">
      <div class="m-list">
        ${ACTIONS.map(a => `
          <button type="button" class="m-row" data-action="${a.id}">
            <span class="m-icon-badge ${a.tone}">${mi(a.icon, 20)}</span>
            <span class="m-row-main">
              <span class="m-row-title">${esc(a.label)}</span>
              <span class="m-row-sub">${esc(a.sub)}</span>
            </span>
            <span class="m-row-end">${mi('chevron', 18)}</span>
          </button>`).join('')}
      </div>

      <section class="m-card" aria-labelledby="qc-title">
        <div class="m-insight-title" id="qc-title">Appunto rapido (Inbox)</div>
        <p class="m-small m-mb-2">Segna un pensiero o promemoria al volo: viene salvato subito in Note & Inbox, pronto anche per il tuo Second Brain locale.</p>
        <textarea id="qc-text" class="m-textarea" rows="3" placeholder="Scrivi un appunto veloce...">${esc(draft)}</textarea>
        <div class="m-btn-row m-mt-2">
          <button type="button" class="m-btn m-btn-primary m-btn-block" id="qc-save">${mi('inbox', 18)} Salva in Inbox</button>
        </div>
        ${queued ? `<button type="button" class="m-link m-link-block m-mt-2" data-m-nav="notes">${queued} ${queued === 1 ? 'appunto in Inbox' : 'appunti in Inbox'} · apri Note & Inbox ›</button>` : ''}
      </section>
    </div>`;

  const done = () => ctx.refresh();
  container.querySelectorAll('[data-action]').forEach(b => b.addEventListener('click', () => {
    const a = b.dataset.action;
    if (a === 'todo') openTodoSheet(null, { onChange: done });
    else if (a === 'project') openProjectSheet(null, { onChange: done });
    else if (a === 'client') openClientQuickSheet({ onChange: done });
    else if (a === 'money') openTransactionSheet(null, { onChange: done });
    else if (a === 'workout') openQuickBodyPickerSheet({ onChange: done });
    else if (a === 'note') openNoteSheet({ onChange: done });
    else if (a === 'event') openAppointmentSheet(null, { onChange: done });
  }));

  const text = container.querySelector('#qc-text');
  text.addEventListener('input', () => {
    draft = text.value;
  });

  container.querySelector('#qc-save').addEventListener('click', () => {
    const v = text.value.trim();
    if (!v) {
      text.focus();
      return;
    }
    const created = store.addQueuedNote(v, 'web');
    draft = '';
    text.value = '';
    showToastWithAction('Salvato in Note & Inbox.', 'Annulla', () => {
      if (created?.id) store.moveToTrash('ai_note_queue', created.id);
      ctx.refresh();
    }, { durationMs: 5000 });
    ctx.refresh();
  });
}
