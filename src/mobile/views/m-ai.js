// src/mobile/views/m-ai.js
// Hub AI Mobile ("Briefing | Chat | Coach"):
// - Briefing: card scura #0F172A con stato reale giornaliero
// - Chat: "Chiedi a te stesso" (askPersonalRag) con fonti in sheet e "+ Salva regola"
// - Coach: Avvocato del Diavolo, Elabora Coda Appunti e Input Multimodale (voce/foto)

import { store } from '../../services/store.js';
import { saveRuleFromChat, sendAiResponseFeedback } from '../../services/personal-rag.js';
import { getAssistantProfile } from '../../services/assistant-profile.js';
import { processAiPrompt, processNoteQueueBatch, applyAiResultToStore, undoAiResult } from '../../services/ai.js';
import {
  enqueueBatchResultToWaiting,
  getPendingWaitingCount,
} from '../../services/waiting.js';
import {
  processUnifiedEntry,
  undoUnifiedEntry,
  commitProposedRule,
  sendProposedRuleToWaiting,
  confirmPendingConfirmation,
  sendPendingConfirmationToWaiting,
} from '../../services/unified-entry.js';
import { getMemoryById } from '../../services/brain-docs.js';
import { LIVE_SOURCES } from '../../services/rag-core.js';
import { AI_TIERS } from '../../services/ai-router.js';
import { showToast, showToastWithAction } from '../../utils/toast.js';
import {
  header, mi, esc, todayIso, dayOf, timeOf, greeting, longDate, relativeDay, eur, num,
  openSheet, formSheet, textSheet,
} from '../ui.js';
import { todayTodos, trainingStatus, upcomingAppointments } from './m-home.js';
import { describeApplied, runAiCapture, openMobileAssistantProfileSheet } from '../forms.js';

const chat = { messages: [], tierOverride: 'auto', busy: false, draft: '' };
let activeTab = 'briefing';

// ---------------------------------------------------------------------------
// 1. Briefing Giornaliero (Card scura #0F172A + Dati reali)
// ---------------------------------------------------------------------------

function briefingRows(today = todayIso()) {
  const log = store.getAll('body_daily_logs').find(l => l.date === today) || {};
  const sleep = Number(log.sleep_hours) || null;
  const ready = trainingStatus(today).filter(x => x.rec.status === 'optimal').map(x => x.col.name);
  const { open } = todayTodos(today);
  const overdue = open.filter(t => dayOf(t.due_date) < today).length;
  const appts = store.getAll('appointments')
    .filter(a => a.start_time && dayOf(a.start_time) === today)
    .sort((a, b) => String(timeOf(a.start_time)).localeCompare(String(timeOf(b.start_time))));
  const [y, m] = today.split('-').map(Number);
  const fin = store.getFinancialSummary(m, y);
  const queued = store.getQueuedNotes().length;
  const next = upcomingAppointments(1, today)[0];

  return [
    {
      icon: 'moon',
      tone: 'purple',
      label: 'Sonno e recupero',
      value: sleep ? `${num(sleep)} h registrate` : 'Non ancora registrato',
      dot: sleep === null ? '' : sleep >= 7 ? 'green' : sleep >= 6 ? 'amber' : 'red',
    },
    {
      icon: 'flame',
      tone: 'green',
      label: 'Pronti da allenare',
      value: ready.length ? ready.slice(0, 3).join(', ') : 'Nessun gruppo in finestra ideale',
      dot: ready.length ? 'green' : 'amber',
    },
    {
      icon: 'tasks',
      tone: '',
      label: 'To-do di oggi',
      value: open.length ? `${open.length} ${open.length === 1 ? 'attività' : 'attività'}${overdue ? ` (${overdue} scaduti)` : ''}` : 'Tutto completato',
      dot: overdue ? 'red' : open.length ? 'amber' : 'green',
    },
    {
      icon: 'calendar',
      tone: 'amber',
      label: 'Agenda di oggi',
      value: appts.length
        ? `${appts.length} · primo alle ${timeOf(appts[0].start_time)}`
        : (next ? `Libero · prossimo ${relativeDay(dayOf(next.start_time)).toLowerCase()} ${timeOf(next.start_time)}` : 'Nessun impegno'),
      dot: appts.length ? 'blue' : '',
    },
    {
      icon: 'wallet',
      tone: fin.netCashflow < 0 ? 'red' : 'green',
      label: 'Cash flow mese',
      value: eur(fin.netCashflow, { sign: true }),
      dot: fin.netCashflow < 0 ? 'red' : 'green',
    },
    {
      icon: 'inbox',
      tone: 'subtle',
      label: 'Coda appunti',
      value: queued ? `${queued} ${queued === 1 ? 'nota pronta' : 'note pronte'}` : 'Coda vuota',
      dot: queued ? 'amber' : '',
    },
  ];
}

function renderBriefing() {
  const today = todayIso();
  const waitingCount = getPendingWaitingCount();
  return `
    <div class="m-dark-card">
      <h3>${esc(greeting())}</h3>
      <p>${esc(longDate(today).replace(/^./, c => c.toUpperCase()))} · quadro sintetico dai tuoi dati reali</p>
    </div>
    ${waitingCount > 0 ? `
      <button type="button" class="m-card m-card-compact m-row" data-m-nav="collections" data-m-params='{"tab":"waiting"}'>
        <span class="m-icon-badge amber">${mi('inbox', 18)}</span>
        <span class="m-row-main">
          <span class="m-row-title">Waiting · ${waitingCount} in attesa</span>
          <span class="m-row-sub">Proposte di raccolte, regole o importazioni da approvare</span>
        </span>
        <span class="m-row-end">${mi('chevron', 18)}</span>
      </button>` : ''}
    <div class="m-list">
      ${briefingRows(today).map(r => `
        <div class="m-row">
          <span class="m-icon-badge ${r.tone}">${mi(r.icon, 19)}</span>
          <span class="m-row-main">
            <span class="m-row-title">${esc(r.label)}</span>
            <span class="m-row-sub">${esc(r.value)}</span>
          </span>
          <span class="m-dot ${r.dot}" aria-hidden="true"></span>
        </div>`).join('')}
    </div>
    <button type="button" class="m-btn m-btn-dark m-btn-block" id="brief-ask">
      ${mi('ai', 18)} Chiedi all'IA il piano operativo per oggi
    </button>`;
}

// ---------------------------------------------------------------------------
// 2. Chat "Chiedi" unificata (Domande, Note, Lookup-First 0-token, Multi-Intento)
// ---------------------------------------------------------------------------

function renderChat() {
  const perms = getAssistantProfile().live_data_permissions;
  const on = Object.entries(LIVE_SOURCES).filter(([k]) => perms[k]).map(([, m]) => m.label);
  const waitingCount = getPendingWaitingCount();
  const isEmptyArchive = store.getAll('brain_documents').length === 0 && store.getAll('brain_memories').length === 0;

  return `
    <div class="m-card m-card-compact">
      <div class="m-small">Fonti attive: archivio personale${on.length ? `, ${esc(on.join(', ').toLowerCase())}` : ''}. Finanze ${perms.finances ? '<strong>incluse</strong>' : 'escluse'}.</div>
      <div class="m-btn-row m-mt-2">
        <button type="button" class="m-link" id="chat-privacy">Istruzioni e privacy ›</button>
        ${waitingCount > 0 ? `<button type="button" class="m-link" data-m-nav="collections" data-m-params='{"tab":"waiting"}'>Waiting (${waitingCount}) ›</button>` : ''}
      </div>
    </div>

    <div class="m-chat" id="chat-thread" aria-live="polite">
      ${chat.messages.length === 0 ? `
        <div class="m-card m-empty">
          <div class="m-card-title">Ingresso unico</div>
          <p class="m-small m-mt-2">${isEmptyArchive
            ? 'Scrivi chi sei, annota la giornata, registra un pasto o fai una domanda: capisco io dove mettere tutto.'
            : 'Fai domande, registra spese/pasti/allenamenti o salva appunti in un unico posto.'}</p>
          <div class="m-chat-suggestions">
            ${[
              'Quali sono le mie priorità di questa settimana?',
              'Dormito 7h e spesi 14 € di pranzo',
              'Riassumi gli accordi attivi con i clienti.',
            ].map(q => `<button type="button" class="m-pill" data-example>${esc(q)}</button>`).join('')}
          </div>
        </div>` : chat.messages.map((m, i) => renderBubble(m, i)).join('')}
      ${chat.busy ? '<div class="m-bubble-row assistant"><div class="m-bubble assistant pending">Elaboro la richiesta…</div></div>' : ''}
    </div>

    <div class="m-tier-bar" role="group" aria-label="Fascia modello IA">
      ${[
        { id: 'auto', label: 'Auto' },
        { id: 'fast', label: 'Economico' },
        { id: 'strong', label: 'Potente' },
      ].map(t => `<button type="button" class="m-tier-chip" data-chat-tier="${t.id}" aria-pressed="${chat.tierOverride === t.id}">${t.label}</button>`).join('')}
    </div>

    <div class="m-chat-input">
      <textarea id="chat-input" class="m-textarea" rows="1" maxlength="4000" placeholder="${isEmptyArchive ? 'Scrivi chi sei o annota la giornata…' : 'Chiedi, registra o annota…'}" aria-label="Ingresso unico" ${chat.busy ? 'disabled' : ''}>${esc(chat.draft)}</textarea>
      <button type="button" class="m-send" id="chat-send" aria-label="Invia" ${chat.busy ? 'disabled' : ''}>${mi('send', 19)}</button>
    </div>
    ${chat.messages.length ? '<button type="button" class="m-link m-link-center" id="chat-new">Nuova conversazione</button>' : ''}`;
}

function renderBubble(m, i) {
  if (m.role === 'user') {
    return `
      <div class="m-bubble-row user">
        <div class="m-bubble user">${esc(m.content)}</div>
        <button type="button" class="m-link" data-rule="${i}">+ Salva regola</button>
      </div>`;
  }
  if (m.error) {
    return `
      <div class="m-bubble-row assistant">
        <div class="m-error m-bubble-error">Risposta non riuscita: ${esc(m.error)}</div>
      </div>`;
  }
  const sources = m.sources || [];
  const tierLabel = m.routerTier ? (AI_TIERS[m.routerTier]?.shortLabel || m.routerTier) : '';
  const modelMeta = [tierLabel, [m.provider, m.model].filter(Boolean).join('/')].filter(Boolean).join(' · ');
  const applied = m.appliedSummaries || [];
  const pending = m.pendingConfirmations || [];
  const rules = m.proposedRules || [];
  const emergent = m.emergentProposals || [];
  return `
    <div class="m-bubble-row assistant">
      ${applied.length ? `
        <div class="m-card m-card-compact m-mb-2">
          <div class="m-small"><strong>${m.undone ? 'Annullato' : 'Salvato'}</strong>${m.aiCalls === 0 ? ' (0 €)' : ''}: ${esc(applied.join(' · '))}</div>
          ${!m.undone && m.unifiedRes ? `<button type="button" class="m-link m-mt-2" data-m-undo="${i}">Annulla</button>` : ''}
        </div>` : ''}
      ${m.content ? `<div class="m-bubble assistant">${esc(m.content)}</div>` : ''}
      ${pending.map((p, k) => `
        <div class="m-card m-card-compact m-mt-2">
          <div class="m-small"><strong>Da confermare:</strong> ${esc(p.summary || p.title || '')}</div>
          ${p.handled ? `<div class="m-small m-mt-2">${esc(p.handledLabel || 'Gestito.')}</div>` : `
            <div class="m-btn-row m-mt-2">
              <button type="button" class="m-btn m-btn-primary" data-m-confirm="${i}:${k}">Conferma</button>
              <button type="button" class="m-btn" data-m-wait="${i}:${k}">Waiting</button>
            </div>`}
        </div>`).join('')}
      ${rules.map((r, k) => `
        <div class="m-card m-card-compact m-mt-2">
          <div class="m-small"><strong>Nuova regola proposta:</strong> ${esc(r.subject || 'Io')} · ${esc(r.fact_value || '')}</div>
          ${r.handled ? `<div class="m-small m-mt-2">${esc(r.handledLabel || 'Gestita.')}</div>` : `
            <div class="m-btn-row m-mt-2">
              <button type="button" class="m-btn m-btn-primary" data-m-rule-save="${i}:${k}">Salva regola</button>
              <button type="button" class="m-btn" data-m-rule-wait="${i}:${k}">Waiting</button>
            </div>`}
        </div>`).join('')}
      ${emergent.length ? `
        <div class="m-card m-card-compact m-mt-2">
          <div class="m-small">✨ Ho trovato un pattern ricorrente in Archivio (${esc(emergent.map(x => x.title).join(', '))}). Approvalo in <strong>Waiting</strong>.</div>
        </div>` : ''}
      ${sources.length ? `
        <div class="m-sources">
          ${sources.map((s, k) => `<button type="button" class="m-source" data-src="${i}:${k}">${mi('doc', 14)}<span>${esc(s.label)}</span></button>`).join('')}
        </div>` : ''}
      <div class="m-bubble-meta">
        ${m.content ? `<button type="button" class="m-link" data-rule="${i}">+ Salva regola${m.suggestedRule ? ' (proposta pronta)' : ''}</button>` : ''}
        ${m.question && m.content ? `<button type="button" class="m-link" data-regen="${i}" ${chat.busy ? 'disabled' : ''}>↻ Rigenera</button>` : ''}
        ${m.cacheHit ? '<span class="m-tag green">⚡ Da cache (0 €)</span>' : ''}
        ${m.aiCalls === 0 && applied.length && !m.content ? '<span class="m-tag green">⚡ 0 token</span>' : ''}
        ${modelMeta ? `<span class="m-trace-meta">${esc(modelMeta)}</span>` : ''}
        ${m.traceId ? `
          <span class="m-fb-group" role="group" aria-label="Valuta risposta">
            <button type="button" class="m-fb-btn" data-mfb="${i}:1" aria-pressed="${m.feedback === 1}" aria-label="Risposta utile">👍</button>
            <button type="button" class="m-fb-btn" data-mfb="${i}:-1" aria-pressed="${m.feedback === -1}" aria-label="Risposta da migliorare">👎</button>
          </span>` : ''}
      </div>
    </div>`;
}

async function openSource(src) {
  if (src.type === 'chunk') {
    let text = src.text || '';
    try {
      const mem = src.memory_id ? await getMemoryById(src.memory_id) : null;
      if (mem?.content) text = mem.content;
    } catch {
      /* fallback al frammento già disponibile */
    }
    textSheet(src.label, text, src.date ? `Data fonte: ${String(src.date).slice(0, 10)}` : '');
    return;
  }
  if (src.type === 'fact') {
    const f = src.fact_id ? store.getById('brain_facts', src.fact_id) : null;
    const history = f ? store.getFactHistory(f.subject, f.fact_key) : [];
    textSheet(
      src.label,
      f ? `${f.subject} — ${f.fact_key}: ${f.fact_value}` : src.text,
      f ? `Valido dal ${String(f.valid_from || f.created_at).slice(0, 10)}${history.length > 1 ? ` · ${history.length - 1} versioni precedenti` : ''}` : '',
    );
    return;
  }
  if (src.type === 'graph') {
    textSheet(src.label, src.text, `Relazione dal Knowledge Graph (${src.hop || 1}° hop).`);
    return;
  }
  textSheet(src.label, src.text, 'Dati vivi letti dallo store al momento della domanda.');
}

function openRuleSheet(m, rerender) {
  const p = m.suggestedRule || {
    subject: 'Io',
    fact_key: '',
    fact_value: m.role === 'user' ? m.content.slice(0, 300) : '',
    category: 'rule',
  };
  formSheet({
    title: 'Salva regola in memoria',
    intro: 'Verrà applicata nelle prossime risposte; eventuali valori precedenti restano nello storico.',
    fields: [
      { id: 'subject', label: 'Soggetto', value: p.subject || 'Io', required: true },
      { id: 'fact_key', label: 'Chiave breve', value: p.fact_key || '', required: true, placeholder: 'es. regola_preventivi' },
      { id: 'fact_value', label: 'Regola da ricordare', type: 'textarea', rows: 3, value: p.fact_value || '', required: true },
      {
        id: 'category',
        label: 'Tipo',
        type: 'select',
        value: ['rule', 'preference', 'status', 'metric'].includes(p.category) ? p.category : 'rule',
        options: [
          { value: 'rule', label: 'Regola' },
          { value: 'preference', label: 'Preferenza' },
          { value: 'status', label: 'Stato' },
          { value: 'metric', label: 'Target numerico' },
        ],
      },
    ],
    submitLabel: 'Salva regola',
    onSubmit: (v) => {
      const res = saveRuleFromChat(v);
      showToast(
        res.action === 'superseded'
          ? `Regola aggiornata (prima: ${res.previousFact?.fact_value}).`
          : res.action === 'unchanged'
            ? 'Regola già presente.'
            : 'Regola salvata nel Second Brain.',
        'success',
        3500,
      );
      rerender();
    },
  });
}

async function sendQuestion(text, rerender, { bypassCache = false, replaceIndex = null } = {}) {
  const question = String(text || '').trim();
  if (!question || chat.busy) return;
  let history;
  if (typeof replaceIndex === 'number' && replaceIndex >= 0 && chat.messages[replaceIndex]) {
    const userTurnIdx = replaceIndex > 0 && chat.messages[replaceIndex - 1]?.role === 'user' ? replaceIndex - 1 : replaceIndex;
    history = chat.messages
      .slice(0, userTurnIdx)
      .filter(m => !m.error)
      .map(m => ({ role: m.role, content: m.content }));
  } else {
    history = chat.messages.filter(m => !m.error).map(m => ({ role: m.role, content: m.content }));
    chat.messages.push({ role: 'user', content: question });
  }
  chat.busy = true;
  chat.draft = '';
  rerender();
  try {
    const res = await processUnifiedEntry({
      text: question,
      history,
      tierOverride: chat.tierOverride === 'auto' ? null : chat.tierOverride,
      bypassCache,
      source: 'mobile',
    });
    const rag = res.ragResult || {};
    const assistantMsg = {
      role: 'assistant',
      question,
      content: res.answer || '',
      sources: rag.sources || [],
      domain: res.domain || rag.domain || null,
      suggestedRule: rag.suggestedRule || null,
      provider: rag.provider || null,
      model: rag.model || null,
      traceId: rag.traceId || null,
      routerTier: rag.routerTier || null,
      cacheHit: Boolean(rag.cacheHit),
      cacheKind: rag.cacheKind || null,
      feedback: null,
      aiCalls: res.aiCalls,
      appliedSummaries: res.appliedSummaries || [],
      pendingConfirmations: (res.pendingConfirmations || []).map(p => ({ ...p, handled: false })),
      proposedRules: (res.proposedRules || []).map(r => ({ ...r, handled: false })),
      emergentProposals: res.emergentProposals || [],
      unifiedRes: res,
      undone: false,
    };
    if (typeof replaceIndex === 'number' && replaceIndex >= 0 && chat.messages[replaceIndex]) {
      chat.messages[replaceIndex] = assistantMsg;
    } else {
      chat.messages.push(assistantMsg);
    }
  } catch (err) {
    const errMsg = { role: 'assistant', question, content: '', error: err.message || String(err) };
    if (typeof replaceIndex === 'number' && replaceIndex >= 0 && chat.messages[replaceIndex]) {
      chat.messages[replaceIndex] = errMsg;
    } else {
      chat.messages.push(errMsg);
      chat.draft = question;
    }
  } finally {
    chat.busy = false;
    rerender();
  }
}

// ---------------------------------------------------------------------------
// 3. Coach (Avvocato del Diavolo, Coda Appunti, Input Multimodale Voce/Foto)
// ---------------------------------------------------------------------------

function renderCoach() {
  const queued = store.getQueuedNotes();
  return `
    <div class="m-list">
      <button type="button" class="m-row" data-coach="devil">
        <span class="m-icon-badge dark">${mi('devil', 20)}</span>
        <span class="m-row-main">
          <span class="m-row-title">Avvocato del Diavolo</span>
          <span class="m-row-sub">Stress-test critico su preventivi, acquisti o carichi di allenamento</span>
        </span>
        <span class="m-row-end">${mi('chevron', 18)}</span>
      </button>

      <button type="button" class="m-row" data-coach="queue" ${queued.length ? '' : 'aria-disabled="true"'}>
        <span class="m-icon-badge amber">${mi('inbox', 20)}</span>
        <span class="m-row-main">
          <span class="m-row-title">Elabora Coda Appunti</span>
          <span class="m-row-sub">${queued.length ? `${queued.length} ${queued.length === 1 ? 'appunto pronto' : 'appunti pronti'} in un'unica chiamata batch` : 'Nessun appunto in coda'}</span>
        </span>
        <span class="m-row-end">${queued.length ? `<span class="m-tag amber">${queued.length}</span>` : ''}${mi('chevron', 18)}</span>
      </button>

      <label class="m-row" data-tap>
        <span class="m-icon-badge green">${mi('camera', 20)}</span>
        <span class="m-row-main">
          <span class="m-row-title">Foto scontrino o appunto</span>
          <span class="m-row-sub">Scatta o scegli un'immagine: estraggo importi e attività</span>
        </span>
        <span class="m-row-end">${mi('chevron', 18)}</span>
        <input type="file" id="coach-photo" accept="image/*" capture="environment" class="m-sr" />
      </label>

      <button type="button" class="m-row" data-coach="voice">
        <span class="m-icon-badge purple">${mi('mic', 20)}</span>
        <span class="m-row-main">
          <span class="m-row-title">Nota vocale o dettatura</span>
          <span class="m-row-sub">Registra audio o detta a voce per smistare spese, task e workout</span>
        </span>
        <span class="m-row-end">${mi('chevron', 18)}</span>
      </button>

      <button type="button" class="m-row" data-coach="multimodal">
        <span class="m-icon-badge">${mi('ai', 20)}</span>
        <span class="m-row-main">
          <span class="m-row-title">Prompt multimodale avanzato</span>
          <span class="m-row-sub">Combina testo, foto e scelta del profilo specializzato</span>
        </span>
        <span class="m-row-end">${mi('chevron', 18)}</span>
      </button>
    </div>

    ${queued.length ? `
      <section class="m-section">
        <div class="m-section-head">
          <h2>Appunti in coda</h2>
          <span class="m-small">${queued.length}</span>
        </div>
        <div class="m-list">
          ${queued.slice(0, 20).map(n => `
            <div class="m-row">
              <span class="m-row-main">
                <span class="m-row-title m-row-title-regular">${esc(n.content)}</span>
                <span class="m-row-sub">${esc(n.source === 'telegram' ? 'Telegram' : 'Web')} · ${esc(String(n.created_at || '').slice(0, 16).replace('T', ' '))}</span>
              </span>
              <button type="button" class="m-icon-btn" data-unqueue="${esc(n.id)}" aria-label="Rimuovi dalla coda">${mi('trash', 18)}</button>
            </div>`).join('')}
        </div>
      </section>` : ''}`;
}

function openDevilSheet() {
  formSheet({
    title: 'Avvocato del Diavolo',
    intro: 'Descrivi un preventivo, un acquisto o un piano: analizzo rischi, margini e ore implicite senza salvare dati.',
    fields: [
      {
        id: 'prompt',
        label: 'Decisione da mettere alla prova',
        type: 'textarea',
        rows: 5,
        required: true,
        placeholder: 'es. Preventivo e-commerce per TechCorp a 2.500 €, consegna in 3 settimane.',
      },
    ],
    submitLabel: 'Analizza rischi',
    onSubmit: async (v, close) => {
      const res = await processAiPrompt({ prompt: v.prompt, devilsAdvocate: true, activeModule: 'quotes' });
      const c = res.critique;
      close();
      setTimeout(() => openSheet({
        title: 'Analisi Avvocato del Diavolo',
        body: c ? `
          ${c.verdict ? `<p class="m-card-title m-mb-3">${esc(c.verdict)}</p>` : ''}
          ${c.risks?.length ? `
            <div class="m-label m-mb-2">Rischi individuati</div>
            <div class="m-list m-mb-3">
              ${c.risks.map(r => `
                <div class="m-row">
                  <span class="m-icon-badge red">${mi('alert', 18)}</span>
                  <span class="m-row-main"><span class="m-row-title m-row-title-regular">${esc(r)}</span></span>
                </div>`).join('')}
            </div>` : ''}
          ${c.recommendations?.length ? `
            <div class="m-label m-mb-2">Contromisure consigliate</div>
            <div class="m-list m-mb-3">
              ${c.recommendations.map(r => `
                <div class="m-row">
                  <span class="m-icon-badge green">${mi('check', 18)}</span>
                  <span class="m-row-main"><span class="m-row-title m-row-title-regular">${esc(r)}</span></span>
                </div>`).join('')}
            </div>` : ''}
          ${c.buffer_percent && (c.buffer_percent.min || c.buffer_percent.max) ? `<p class="m-small m-mb-2">Buffer di sicurezza suggerito: <strong>${esc(c.buffer_percent.min)}–${esc(c.buffer_percent.max)}%</strong>.</p>` : ''}
          ${c.hourly_profit ? `<p class="m-small">Rendimento orario stimato: <strong>${esc(eur(c.hourly_profit))}/h</strong>.</p>` : ''}`
          : `<p class="m-muted">${esc(res.summary || 'Nessuna osservazione critica restituita.')}</p>`,
        footer: '<button type="button" class="m-btn m-btn-primary" data-sheet-close>Chiudi</button>',
      }), 0);
      return 'keep';
    },
  });
}

async function processQueue(rerender) {
  const notes = store.getQueuedNotes();
  if (!notes.length) {
    showToast('La coda appunti è vuota.', 'info', 2500);
    return;
  }
  const pending = showToast(`Elaborazione batch di ${notes.length} ${notes.length === 1 ? 'nota' : 'note'}…`, 'info', 90000);
  let res;
  try {
    res = await processNoteQueueBatch(notes);
  } catch (err) {
    pending?.remove?.();
    showToast(`IA non disponibile: ${err.message}. Le note restano in coda.`, 'error', 7000);
    return;
  } finally {
    pending?.remove?.();
  }

  const items = [
    ...(res.finance_transactions || []).map(t => `${t.type === 'income' ? 'Entrata' : 'Spesa'}: ${t.description} · ${eur(t.amount, { decimals: 2 })}`),
    ...(res.todos || []).map(t => `To-do: ${t.title}`),
    ...(res.appointments || []).map(a => `Evento: ${a.title} · ${String(a.start_time || '').slice(0, 16).replace('T', ' ')}`),
    ...(res.trading_items || []).map(t => `Compravendita: ${t.title}`),
    ...(res.body_log ? [`Corpo ${res.body_log.date}${(res.body_log.workout_entries || []).length ? ` · ${(res.body_log.workout_entries || []).length} esercizi` : ''}`] : []),
  ];

  openSheet({
    title: 'Anteprima estrazione batch',
    body: `
      ${res.summary ? `<p class="m-muted m-mb-3">${esc(res.summary)}</p>` : ''}
      ${items.length
        ? `<div class="m-list">${items.map(x => `<div class="m-row"><span class="m-row-main"><span class="m-row-title m-row-title-regular">${esc(x)}</span></span></div>`).join('')}</div>`
        : '<p class="m-muted">Nessuna entità operativa estratta: confermando, le note verranno segnate come elaborate.</p>'}`,
    footer: `
      <button type="button" class="m-btn m-btn-auto" data-sheet-close>Annulla</button>
      <button type="button" class="m-btn m-btn-auto" data-to-waiting>Waiting</button>
      <button type="button" class="m-btn m-btn-primary" data-apply>Applica tutto</button>`,
    onMount(el, close) {
      el.querySelector('[data-to-waiting]')?.addEventListener('click', () => {
        enqueueBatchResultToWaiting(res, { notes, source: 'mobile', markNotes: true });
        close();
        rerender();
        showToast('Batch spostato in Waiting.', 'success', 4000);
      });
      el.querySelector('[data-apply]').addEventListener('click', () => {
        const applied = applyAiResultToStore(res);
        store.markNotesProcessed(res.noteIds);
        close();
        rerender();
        showToastWithAction(`Applicato: ${describeApplied(applied) || 'coda elaborata'}`, 'Annulla', () => {
          undoAiResult(applied.undo);
          store.runBatch(() => {
            for (const id of res.noteIds) {
              store.update('ai_note_queue', id, { status: 'queued', processed_at: null });
            }
          });
          rerender();
        }, { durationMs: 6000 });
      });
    },
  });
}

function downscaleImage(file, maxSide = 1600) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
      resolve(canvas.toDataURL('image/jpeg', 0.85).split(',')[1]);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Immagine non leggibile.'));
    };
    img.src = url;
  });
}

async function processPhoto(file, rerender) {
  try {
    const imageBase64 = await downscaleImage(file);
    await runAiCapture(
      'Analizza questa immagine (scontrino, ricevuta o appunto) ed estrai movimenti, attività o note.',
      { onChange: rerender, imageBase64, imageMimeType: 'image/jpeg', activeModule: 'finances' },
    );
  } catch (err) {
    showToast(`Impossibile leggere la foto: ${err.message}`, 'error', 5000);
  }
}

function openVoiceSheet(rerender) {
  const Rec = window.SpeechRecognition || window.webkitSpeechRecognition;
  let rec = null;
  let mediaRecorder = null;
  let mediaStream = null;
  let audioChunks = [];
  let audioPayload = null;

  const stopTracks = () => {
    try { rec?.stop(); } catch { /* già fermo */ }
    try { if (mediaRecorder && mediaRecorder.state !== 'inactive') mediaRecorder.stop(); } catch { /* già fermo */ }
    if (mediaStream) {
      mediaStream.getTracks().forEach(t => t.stop());
      mediaStream = null;
    }
  };

  openSheet({
    title: 'Nota vocale e dettatura',
    body: `
      <div class="m-btn-row m-mb-3">
        ${navigator.mediaDevices?.getUserMedia ? `<button type="button" class="m-btn" data-rec-audio>${mi('mic', 18)} <span data-rec-label>Registra audio</span></button>` : ''}
        ${Rec ? `<button type="button" class="m-btn" data-dictate>${mi('bolt', 18)} Dettatura</button>` : ''}
      </div>
      <textarea id="voice-text" class="m-textarea" rows="4" placeholder="Parla con i pulsanti sopra oppure usa il microfono della tastiera iOS…"></textarea>
      <p class="m-small m-mt-2" id="voice-state"></p>`,
    footer: `
      <button type="button" class="m-btn m-btn-auto" data-sheet-close>Annulla</button>
      <button type="button" class="m-btn m-btn-primary" data-send>Elabora con IA</button>`,
    onClose: stopTracks,
    onMount(el, close) {
      const text = el.querySelector('#voice-text');
      const stateEl = el.querySelector('#voice-state');
      const recBtn = el.querySelector('[data-rec-audio]');
      const recLabel = el.querySelector('[data-rec-label]');

      recBtn?.addEventListener('click', async () => {
        if (mediaRecorder && mediaRecorder.state === 'recording') {
          mediaRecorder.stop();
          return;
        }
        try {
          mediaStream = await navigator.mediaDevices.getUserMedia({ audio: true });
          audioChunks = [];
          const mime = MediaRecorder.isTypeSupported('audio/mp4') ? 'audio/mp4' : 'audio/webm';
          mediaRecorder = new MediaRecorder(mediaStream, { mimeType: mime });
          mediaRecorder.ondataavailable = (ev) => {
            if (ev.data.size > 0) audioChunks.push(ev.data);
          };
          mediaRecorder.onstop = () => {
            const blob = new Blob(audioChunks, { type: mime });
            const reader = new FileReader();
            reader.onloadend = () => {
              audioPayload = {
                base64: String(reader.result || '').split(',')[1] || '',
                mimeType: mime,
              };
              stateEl.textContent = 'Registrazione pronta per l\'invio all\'IA.';
            };
            reader.readAsDataURL(blob);
            if (recLabel) recLabel.textContent = 'Registra audio';
            if (mediaStream) {
              mediaStream.getTracks().forEach(t => t.stop());
              mediaStream = null;
            }
          };
          mediaRecorder.start();
          if (recLabel) recLabel.textContent = 'Ferma';
          stateEl.textContent = 'Registrazione vocale in corso…';
        } catch (err) {
          stateEl.textContent = `Microfono non autorizzato (${err.message}).`;
        }
      });

      el.querySelector('[data-dictate]')?.addEventListener('click', () => {
        rec = new Rec();
        rec.lang = 'it-IT';
        rec.interimResults = false;
        rec.onresult = (e) => {
          text.value = `${text.value ? `${text.value} ` : ''}${e.results[0][0].transcript}`;
        };
        rec.onerror = (e) => {
          stateEl.textContent = `Dettatura non disponibile (${e.error}).`;
        };
        rec.onend = () => {
          stateEl.textContent = text.value ? 'Trascrizione completata.' : '';
        };
        stateEl.textContent = 'In ascolto…';
        rec.start();
      });

      el.querySelector('[data-send]').addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        const v = text.value.trim();
        if (!v && !audioPayload?.base64) {
          text.focus();
          return;
        }
        btn.disabled = true;
        const ok = await runAiCapture(v || 'Trascrivi ed elabora questa nota vocale.', {
          onChange: rerender,
          audioBase64: audioPayload?.base64 || null,
          audioMimeType: audioPayload?.mimeType || null,
        });
        if (ok) close();
        else btn.disabled = false;
      });
    },
  });
}

function openMultimodalSheet(rerender) {
  let imagePayload = null;
  openSheet({
    title: 'Prompt multimodale IA',
    body: `
      <div class="m-field">
        <label for="mm-profile">Profilo specializzato</label>
        <select id="mm-profile" class="m-select">
          <option value="">Automatico (Second Brain)</option>
          <option value="finance_coach">Finance Coach</option>
          <option value="nutrition_fitness">Nutrizione & Fitness</option>
        </select>
      </div>
      <div class="m-field">
        <label for="mm-text">Istruzione o appunto</label>
        <textarea id="mm-text" class="m-textarea" rows="4" placeholder="Scrivi qui e allega eventualmente una foto…"></textarea>
      </div>
      <label class="m-btn m-btn-block">
        ${mi('camera', 18)} <span id="mm-photo-label">Allega foto / ricevuta</span>
        <input type="file" id="mm-photo" accept="image/*" class="m-sr" />
      </label>`,
    footer: `
      <button type="button" class="m-btn m-btn-auto" data-sheet-close>Annulla</button>
      <button type="button" class="m-btn m-btn-primary" data-mm-send>Invia all'IA</button>`,
    onMount(el, close) {
      el.querySelector('#mm-photo').addEventListener('change', async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        try {
          const base64 = await downscaleImage(file);
          imagePayload = { base64, mimeType: 'image/jpeg' };
          el.querySelector('#mm-photo-label').textContent = `Allegata: ${file.name.slice(0, 24)}`;
        } catch (err) {
          showToast(err.message, 'error', 4000);
        }
      });

      el.querySelector('[data-mm-send]').addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        const prompt = el.querySelector('#mm-text').value.trim();
        const profile = el.querySelector('#mm-profile').value || null;
        if (!prompt && !imagePayload) {
          el.querySelector('#mm-text').focus();
          return;
        }
        btn.disabled = true;
        try {
          const res = await processAiPrompt({
            prompt: prompt || 'Analizza l\'immagine allegata.',
            imageBase64: imagePayload?.base64,
            imageMimeType: imagePayload?.mimeType,
            profile,
            activeModule: 'dashboard',
          });
          const applied = applyAiResultToStore(res);
          const summary = describeApplied(applied);
          close();
          rerender();
          if (summary) {
            showToastWithAction(`Salvato: ${summary}`, 'Annulla', () => {
              undoAiResult(applied.undo);
              rerender();
            }, { durationMs: 5000 });
          } else {
            showToast(res.summary || 'Richiesta completata.', 'info', 4000);
          }
        } catch (err) {
          btn.disabled = false;
          showToast(`Errore IA: ${err.message}`, 'error', 5000);
        }
      });
    },
  });
}

// ---------------------------------------------------------------------------
// Render Principale
// ---------------------------------------------------------------------------

export function render(container, ctx) {
  if (ctx.params?.tab && ['briefing', 'chat', 'coach'].includes(ctx.params.tab)) {
    activeTab = ctx.params.tab;
    ctx.params.tab = null;
  }
  const rerender = () => ctx.refresh();

  container.innerHTML = `
    ${header({
      title: 'AI',
      subtitle: activeTab === 'chat' ? 'Chiedi a te stesso' : activeTab === 'coach' ? 'Coach & Azioni multimodali' : 'Briefing giornaliero',
      initial: ctx.initial,
    })}
    <div class="m-page">
      <div class="m-seg" role="group" aria-label="Modalità AI">
        <button type="button" data-tab="briefing" aria-pressed="${activeTab === 'briefing'}">Briefing</button>
        <button type="button" data-tab="chat" aria-pressed="${activeTab === 'chat'}">Chat</button>
        <button type="button" data-tab="coach" aria-pressed="${activeTab === 'coach'}">Coach</button>
      </div>
      ${activeTab === 'briefing' ? renderBriefing() : activeTab === 'chat' ? renderChat() : renderCoach()}
    </div>`;

  container.querySelectorAll('[data-tab]').forEach(b => b.addEventListener('click', () => {
    activeTab = b.dataset.tab;
    rerender();
  }));

  if (activeTab === 'briefing') {
    container.querySelector('#brief-ask').addEventListener('click', () => {
      activeTab = 'chat';
      sendQuestion('Preparami un piano concreto per oggi: priorità operative, allenamento consigliato e promemoria.', rerender);
    });
  }

  if (activeTab === 'chat') {
    const input = container.querySelector('#chat-input');
    const autosize = () => {
      input.style.height = 'auto';
      input.style.height = `${Math.min(136, input.scrollHeight + 2)}px`;
    };
    autosize();
    input.addEventListener('input', () => {
      chat.draft = input.value;
      autosize();
    });
    container.querySelector('#chat-send').addEventListener('click', () => sendQuestion(input.value, rerender));
    container.querySelectorAll('[data-example]').forEach(b => b.addEventListener('click', () => sendQuestion(b.textContent, rerender)));
    container.querySelector('#chat-new')?.addEventListener('click', () => {
      chat.messages = [];
      chat.draft = '';
      rerender();
    });
    container.querySelectorAll('[data-chat-tier]').forEach(b => b.addEventListener('click', () => {
      chat.tierOverride = b.dataset.chatTier || 'auto';
      rerender();
    }));
    container.querySelectorAll('[data-mfb]').forEach(b => b.addEventListener('click', async () => {
      const [idxStr, valStr] = b.dataset.mfb.split(':');
      const m = chat.messages[Number(idxStr)];
      const val = Number(valStr);
      if (!m?.traceId) return;
      const nextVal = m.feedback === val ? null : val;
      m.feedback = nextVal;
      rerender();
      await sendAiResponseFeedback(m.traceId, nextVal);
    }));
    container.querySelector('#chat-privacy').addEventListener('click', () => openMobileAssistantProfileSheet(rerender));
    container.querySelectorAll('[data-src]').forEach(b => b.addEventListener('click', () => {
      const [i, k] = b.dataset.src.split(':').map(Number);
      const src = chat.messages[i]?.sources?.[k];
      if (src) openSource(src);
    }));
    container.querySelectorAll('[data-rule]').forEach(b => b.addEventListener('click', () => {
      const m = chat.messages[Number(b.dataset.rule)];
      if (m) openRuleSheet(m, rerender);
    }));
    container.querySelectorAll('[data-regen]').forEach(b => b.addEventListener('click', () => {
      const idx = Number(b.dataset.regen);
      const m = chat.messages[idx];
      if (m?.question) sendQuestion(m.question, rerender, { bypassCache: true, replaceIndex: idx });
    }));
    container.querySelectorAll('[data-m-undo]').forEach(b => b.addEventListener('click', async () => {
      const m = chat.messages[Number(b.dataset.mUndo)];
      if (!m?.unifiedRes || m.undone) return;
      await undoUnifiedEntry(m.unifiedRes);
      m.undone = true;
      showToast('Operazione annullata.', 'info', 2500);
      rerender();
    }));
    container.querySelectorAll('[data-m-confirm]').forEach(b => b.addEventListener('click', async () => {
      const [i, k] = b.dataset.mConfirm.split(':').map(Number);
      const p = chat.messages[i]?.pendingConfirmations?.[k];
      if (!p || p.handled) return;
      b.disabled = true;
      try {
        await confirmPendingConfirmation(p, { saveNewItems: true });
        p.handled = true;
        p.handledLabel = p.kind === 'collection_log' ? 'Salvato nella raccolta.' : 'Salvato nel gestionale.';
        showToast('Confermato e salvato.', 'success', 3000);
        rerender();
      } catch (err) {
        b.disabled = false;
        showToast(`Errore durante il salvataggio: ${err.message}`, 'error', 4000);
      }
    }));
    container.querySelectorAll('[data-m-wait]').forEach(b => b.addEventListener('click', () => {
      const [i, k] = b.dataset.mWait.split(':').map(Number);
      const p = chat.messages[i]?.pendingConfirmations?.[k];
      if (!p || p.handled) return;
      try {
        sendPendingConfirmationToWaiting(p, { source: 'mobile' });
        p.handled = true;
        p.handledLabel = 'Spostato in Waiting.';
        showToast('Spostato in Waiting.', 'success', 3000);
        rerender();
      } catch (err) {
        showToast(`Impossibile spostare in Waiting: ${err.message}`, 'error', 4000);
      }
    }));
    container.querySelectorAll('[data-m-rule-save]').forEach(b => b.addEventListener('click', () => {
      const [i, k] = b.dataset.mRuleSave.split(':').map(Number);
      const r = chat.messages[i]?.proposedRules?.[k];
      if (!r || r.handled) return;
      commitProposedRule(r);
      r.handled = true;
      r.handledLabel = 'Regola salvata.';
      showToast('Regola salvata nel Second Brain.', 'success', 3000);
      rerender();
    }));
    container.querySelectorAll('[data-m-rule-wait]').forEach(b => b.addEventListener('click', () => {
      const [i, k] = b.dataset.mRuleWait.split(':').map(Number);
      const r = chat.messages[i]?.proposedRules?.[k];
      if (!r || r.handled) return;
      sendProposedRuleToWaiting(r, { source: 'mobile' });
      r.handled = true;
      r.handledLabel = 'Proposta inviata a Waiting.';
      showToast('Proposta inviata in Waiting.', 'success', 3000);
      rerender();
    }));
    if (chat.messages.length) {
      const thread = container.querySelector('#chat-thread');
      thread.lastElementChild?.scrollIntoView({ block: 'end' });
    }
  }

  if (activeTab === 'coach') {
    container.querySelector('[data-coach="devil"]').addEventListener('click', openDevilSheet);
    container.querySelector('[data-coach="queue"]').addEventListener('click', () => processQueue(rerender));
    container.querySelector('[data-coach="voice"]').addEventListener('click', () => openVoiceSheet(rerender));
    container.querySelector('[data-coach="multimodal"]').addEventListener('click', () => openMultimodalSheet(rerender));
    container.querySelector('#coach-photo').addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (file) processPhoto(file, rerender);
    });
    container.querySelectorAll('[data-unqueue]').forEach(b => b.addEventListener('click', () => {
      const id = b.dataset.unqueue;
      const note = store.getById('ai_note_queue', id);
      store.permanentDelete('ai_note_queue', id);
      rerender();
      showToastWithAction('Nota rimossa dalla coda.', 'Annulla', () => {
        if (note) store.create('ai_note_queue', { ...note });
        rerender();
      }, { durationMs: 5000 });
    }));
  }
}
