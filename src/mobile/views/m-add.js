// src/mobile/views/m-add.js
// Schermata "+" Cattura Rapida: 5 righe azione touch-friendly che aprono
// bottom-sheet dedicati + box Quick Capture (Metti in coda / Elabora con IA).

import { store } from '../../services/store.js';
import { header, mi, esc } from '../ui.js';
import { showToast } from '../../utils/toast.js';
import {
  openTodoSheet,
  openTransactionSheet,
  openQuickBodyPickerSheet,
  openNoteSheet,
  openAppointmentSheet,
  runAiCapture,
} from '../forms.js';

let draft = '';

const ACTIONS = [
  { id: 'todo', label: 'Nuovo To-do', sub: 'Attività con scadenza, cliente e priorità', icon: 'tasks', tone: '' },
  { id: 'money', label: 'Nuova Spesa / Entrata', sub: 'Registra subito un movimento finanziario', icon: 'wallet', tone: 'green' },
  { id: 'workout', label: 'Allenamento & Biometria', sub: 'Serie/carico di oggi o peso, sonno e macro', icon: 'flame', tone: 'amber' },
  { id: 'note', label: 'Nuova Nota Second Brain', sub: 'Appunto semantico o fatto stabile', icon: 'note', tone: 'purple' },
  { id: 'event', label: 'Nuovo Evento in Agenda', sub: 'Call, incontro, rilascio o scadenza', icon: 'calendar', tone: '' },
];

export function render(container, ctx) {
  const queued = store.getQueuedNotes().length;

  container.innerHTML = `
    ${header({ title: 'Cattura rapida', subtitle: 'Registra al volo o scrivi in libertà', back: true, initial: ctx.initial })}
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
        <div class="m-insight-title" id="qc-title">Quick Capture</div>
        <p class="m-small m-mb-2">Scrivi come parli: «spesi 45 € di benzina, 7,5h sonno e domani call con Marco alle 10». L'IA smista tutto con Annulla per 5 secondi.</p>
        <textarea id="qc-text" class="m-textarea" rows="3" placeholder="Cosa hai in mente?">${esc(draft)}</textarea>
        <div class="m-btn-row m-mt-2">
          <button type="button" class="m-btn" id="qc-queue">${mi('inbox', 18)} Metti in coda</button>
          <button type="button" class="m-btn m-btn-primary" id="qc-send">${mi('ai', 18)} Elabora con IA</button>
        </div>
        ${queued ? `<button type="button" class="m-link m-link-block m-mt-2" data-m-nav="ai" data-m-params='{"tab":"coach"}'>${queued} ${queued === 1 ? 'nota già in coda' : 'note già in coda'} · elabora ora ›</button>` : ''}
      </section>
    </div>`;

  const done = () => ctx.refresh();
  container.querySelectorAll('[data-action]').forEach(b => b.addEventListener('click', () => {
    const a = b.dataset.action;
    if (a === 'todo') openTodoSheet(null, { onChange: done });
    else if (a === 'money') openTransactionSheet(null, { onChange: done });
    else if (a === 'workout') openQuickBodyPickerSheet({ onChange: done });
    else if (a === 'note') openNoteSheet({ onChange: done });
    else if (a === 'event') openAppointmentSheet(null, { onChange: done });
  }));

  const text = container.querySelector('#qc-text');
  text.addEventListener('input', () => {
    draft = text.value;
  });

  container.querySelector('#qc-queue').addEventListener('click', () => {
    const v = text.value.trim();
    if (!v) {
      text.focus();
      return;
    }
    store.addQueuedNote(v, 'web');
    draft = '';
    showToast('Nota aggiunta in coda.', 'success', 2800);
    ctx.refresh();
  });

  container.querySelector('#qc-send').addEventListener('click', async (e) => {
    const v = text.value.trim();
    if (!v) {
      text.focus();
      return;
    }
    const btn = e.currentTarget;
    btn.disabled = true;
    const ok = await runAiCapture(v, { onChange: done });
    btn.disabled = false;
    if (ok) {
      draft = '';
      text.value = '';
    }
  });
}
