// src/mobile/views/m-add.js
// Schermata "+" Cattura Rapida: 5 righe azione touch-friendly che aprono
// bottom-sheet dedicati + box Quick Capture (Metti in coda / Elabora con IA).

import { store } from '../../services/store.js';
import { header, mi, esc, openSheet } from '../ui.js';
import { showToast, showToastWithAction } from '../../utils/toast.js';
import {
  processUnifiedEntry,
  undoUnifiedEntry,
  commitProposedRule,
  sendProposedRuleToWaiting,
  confirmPendingConfirmation,
  sendPendingConfirmationToWaiting,
} from '../../services/unified-entry.js';
import {
  openTodoSheet,
  openTransactionSheet,
  openQuickBodyPickerSheet,
  openNoteSheet,
  openAppointmentSheet,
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
    try {
      const res = await processUnifiedEntry({ text: v, source: 'mobile' });
      draft = '';
      text.value = '';
      done();

      const hasSheet = Boolean(
        res.answer
        || (res.pendingConfirmations && res.pendingConfirmations.length > 0)
        || (res.proposedRules && res.proposedRules.length > 0),
      );
      if (hasSheet) {
        openSheet({
          title: 'Risultato ingresso unico',
          body: `
            ${res.appliedSummaries?.length ? `<p class="m-small m-mb-2"><strong>Salvato:</strong> ${esc(res.appliedSummaries.join(' · '))}</p>` : ''}
            ${res.answer ? `<div class="m-card m-card-compact m-mb-3"><div class="m-small" style="white-space:pre-wrap">${esc(res.answer)}</div></div>` : ''}
            ${(res.pendingConfirmations || []).map((p, k) => `
              <div class="m-card m-card-compact m-mb-2">
                <div class="m-small"><strong>Da confermare:</strong> ${esc(p.summary || p.title || '')}</div>
                <div class="m-btn-row m-mt-2">
                  <button type="button" class="m-btn m-btn-primary" data-qc-confirm="${k}">Conferma</button>
                  <button type="button" class="m-btn" data-qc-wait="${k}">Waiting</button>
                </div>
              </div>`).join('')}
            ${(res.proposedRules || []).map((r, k) => `
              <div class="m-card m-card-compact m-mb-2">
                <div class="m-small"><strong>Nuova regola:</strong> ${esc(r.subject || 'Io')} · ${esc(r.fact_value || '')}</div>
                <div class="m-btn-row m-mt-2">
                  <button type="button" class="m-btn m-btn-primary" data-qc-rule="${k}">Salva regola</button>
                  <button type="button" class="m-btn" data-qc-rule-wait="${k}">Waiting</button>
                </div>
              </div>`).join('')}`,
          footer: '<button type="button" class="m-btn m-btn-primary" data-sheet-close>Chiudi</button>',
          onMount(el) {
            el.querySelectorAll('[data-qc-confirm]').forEach(b => b.addEventListener('click', async () => {
              const p = res.pendingConfirmations[Number(b.dataset.qcConfirm)];
              if (!p) return;
              b.disabled = true;
              try {
                await confirmPendingConfirmation(p, { saveNewItems: true });
                b.closest('.m-card').innerHTML = '<div class="m-small">✓ Salvato.</div>';
                done();
              } catch (err) {
                b.disabled = false;
                showToast(`Errore salvataggio: ${err.message}`, 'error', 4000);
              }
            }));
            el.querySelectorAll('[data-qc-wait]').forEach(b => b.addEventListener('click', () => {
              const p = res.pendingConfirmations[Number(b.dataset.qcWait)];
              if (!p) return;
              try {
                sendPendingConfirmationToWaiting(p, { source: 'mobile' });
                b.closest('.m-card').innerHTML = '<div class="m-small">Spostato in Waiting.</div>';
                done();
              } catch (err) {
                showToast(`Impossibile spostare in Waiting: ${err.message}`, 'error', 4000);
              }
            }));
            el.querySelectorAll('[data-qc-rule]').forEach(b => b.addEventListener('click', () => {
              const r = res.proposedRules[Number(b.dataset.qcRule)];
              if (!r) return;
              commitProposedRule(r);
              b.closest('.m-card').innerHTML = '<div class="m-small">✓ Regola salvata.</div>';
              done();
            }));
            el.querySelectorAll('[data-qc-rule-wait]').forEach(b => b.addEventListener('click', () => {
              const r = res.proposedRules[Number(b.dataset.qcRuleWait)];
              if (!r) return;
              sendProposedRuleToWaiting(r, { source: 'mobile' });
              b.closest('.m-card').innerHTML = '<div class="m-small">Proposta inviata in Waiting.</div>';
              done();
            }));
          },
        });
      } else if (res.appliedSummaries?.length) {
        showToastWithAction(`Salvato: ${res.appliedSummaries.join(' · ')}`, 'Annulla', async () => {
          await undoUnifiedEntry(res);
          done();
        }, { durationMs: 5000 });
      } else {
        showToast('Richiesta elaborata.', 'info', 3000);
      }
    } catch (err) {
      showToast(`Errore IA: ${err.message}`, 'error', 5000);
    } finally {
      btn.disabled = false;
    }
  });
}
