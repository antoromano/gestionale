// src/modules/brain-chat.js
// Scheda "Chiedi" del Second Brain: porta d'ingresso unificata (domande, note, pasti lookup-first, file/drag&drop).
// Nessun selettore manuale "Argomento" (rilevato automaticamente dal Router a 3 livelli) e nessun wizard Cold Start separato.
// Mantiene i pulsanti rapidi fascia modello (`Auto` / `Economico` / `Potente`) e feedback 👍/👎.

import { store } from '../services/store.js';
import { escapeHtml, formatDate } from '../utils/formatters.js';
import { showToast } from '../utils/toast.js';
import { openFormModal } from '../utils/form-modal.js';
import { RAG_DOMAINS, LIVE_SOURCES } from '../services/rag-core.js';
import { AI_TIERS } from '../services/ai-router.js';
import { saveRuleFromChat, sendAiResponseFeedback } from '../services/personal-rag.js';
import { getAssistantProfile } from '../services/assistant-profile.js';
import { getMemoryById } from '../services/brain-docs.js';
import {
  processUnifiedEntry,
  undoUnifiedEntry,
  commitProposedRule,
  sendProposedRuleToWaiting,
  confirmPendingConfirmation,
  sendPendingConfirmationToWaiting,
  classifyAttachmentKind,
} from '../services/unified-entry.js';
import { openAssistantProfileModal } from './brain-profile.js';
import { openDocumentPreview, importArchiveFiles } from './brain-sources.js';
import { icon } from '../utils/icons.js';

const chat = { messages: [], tierOverride: 'auto', busy: false, draft: '' };

const EXAMPLES = [
  'Cosa posso cucinare stasera in 20 minuti?',
  'Cosa ho in agenda questa settimana?',
  'Dormito 7.5h, segna 12€ pranzo e dimmi il saldo del mese',
];

const FACT_CATEGORIES = [
  { value: 'rule', label: 'Regola (vale sempre nelle risposte)' },
  { value: 'preference', label: 'Preferenza (vale sempre nelle risposte)' },
  { value: 'status', label: 'Stato' },
  { value: 'metric', label: 'Numero / misura' },
];

function permissionsLine() {
  const perms = getAssistantProfile().live_data_permissions;
  const on = Object.entries(LIVE_SOURCES).filter(([k]) => perms[k]).map(([, m]) => `${m.icon} ${m.label}`);
  const off = Object.entries(LIVE_SOURCES).filter(([k]) => !perms[k]).map(([, m]) => `${m.icon} ${m.label}`);
  return `
    <span>Dal gestionale posso leggere: <strong class="text-primary">${on.length ? on.map(escapeHtml).join(' · ') : 'niente'}</strong></span>
    ${off.length ? `<span class="text-tertiary">Non leggo: ${off.map(escapeHtml).join(' · ')}</span>` : ''}`;
}

function formatModelMeta(m) {
  const parts = [];
  if (m.tier === 1 && m.aiCalls === 0) {
    parts.push('0 token (locale)');
  }
  if (m.routerTier) {
    const tierLabel = AI_TIERS[m.routerTier]?.shortLabel || m.routerTier;
    parts.push(`fascia ${tierLabel}`);
  }
  if (m.provider || m.model) {
    parts.push([m.provider, m.model].filter(Boolean).join('/'));
  }
  if (typeof m.latencyMs === 'number') {
    parts.push(`${(m.latencyMs / 1000).toFixed(1)}s`);
  }
  return parts.join(' · ');
}

function renderMessage(m, i) {
  if (m.role === 'user') {
    return `
      <div class="chat-row chat-user">
        <div class="chat-bubble chat-bubble-user">${escapeHtml(m.content)}</div>
        <div class="chat-actions"><button type="button" class="link-btn chat-save-rule" data-i="${i}">+ Salva come regola</button></div>
      </div>`;
  }
  if (m.error) {
    return `
      <div class="chat-row chat-assistant">
        <div class="notice err notice-mb-0">
          Non sono riuscito a completare la richiesta: ${escapeHtml(m.error)}<br />
          <span class="text-sm">Il testo è ancora nella casella: puoi riprovare. Se continua, apri Impostazioni → Verifica IA.</span>
        </div>
      </div>`;
  }

  const sources = m.sources || [];
  const metaText = formatModelMeta(m);
  const appliedSummaries = m.appliedSummaries || [];
  const proposedRules = m.proposedRules || [];
  const pendingConfirmations = m.pendingConfirmations || [];
  const emergentProposals = m.emergentProposals || [];
  const hasUndo = !m.undone && ((m.undoSteps?.length || 0) > 0 || (m.collectionUndoTokens?.length || 0) > 0 || (m.createdCollectionItems?.length || 0) > 0);

  return `
    <div class="chat-row chat-assistant">
      ${appliedSummaries.length > 0 ? `
        <div class="callout-box callout-success w-full max-w-search mb-1">
          <div class="row-between">
            <div class="text-sm">
              <strong>${m.undone ? '↩️ Annullato:' : '✓ Salvato:'}</strong> ${escapeHtml(appliedSummaries.join(' · '))}
            </div>
            ${hasUndo ? `<button type="button" class="btn btn-sm btn-secondary chat-undo-btn" data-undo-i="${i}">Annulla</button>` : ''}
          </div>
        </div>
      ` : ''}

      ${m.content ? `<div class="chat-bubble chat-bubble-assistant">${escapeHtml(m.content)}</div>` : ''}

      ${pendingConfirmations.length > 0 ? `
        <div class="callout-box callout-info w-full max-w-search stack-xs mt-1">
          <div class="font-semibold text-sm">Richiede la tua conferma:</div>
          ${pendingConfirmations.map((pc, idx) => `
            <div class="surface-box-white row-between text-xs">
              <span>${escapeHtml(pc.title || pc.draft?.summary || 'Proposta')}</span>
              ${pc.resolved ? `<span class="badge badge-green badge-sm">${escapeHtml(pc.resolved)}</span>` : `
                <div class="cluster-xs">
                  <button type="button" class="btn btn-sm btn-primary chat-confirm-pc" data-i="${i}" data-pc="${idx}">Conferma</button>
                  <button type="button" class="btn btn-sm btn-secondary chat-waiting-pc" data-i="${i}" data-pc="${idx}">Sposta in Waiting</button>
                </div>`}
            </div>`).join('')}
        </div>
      ` : ''}

      ${proposedRules.length > 0 ? `
        <div class="surface-box w-full max-w-search stack-xs mt-1">
          <div class="text-xs font-semibold text-secondary">Ho rilevato una regola o preferenza stabile (non salvata senza il tuo OK):</div>
          ${proposedRules.map((pr, idx) => `
            <div class="surface-box-white row-between text-xs">
              <span><strong>${escapeHtml(pr.fact_key || 'Regola')}:</strong> ${escapeHtml(pr.fact_value)}</span>
              ${pr.saved ? `<span class="badge badge-green badge-sm">${escapeHtml(pr.saved)}</span>` : `
                <div class="cluster-xs">
                  <button type="button" class="btn btn-sm btn-primary chat-commit-rule" data-i="${i}" data-pr="${idx}">Salva come regola permanente</button>
                  <button type="button" class="btn btn-sm btn-secondary chat-waiting-rule" data-i="${i}" data-pr="${idx}">Waiting</button>
                </div>`}
            </div>`).join('')}
        </div>
      ` : ''}

      ${emergentProposals.length > 0 ? `
        <div class="callout-box callout-ai w-full max-w-search text-xs mt-1">
          ✨ Ho notato un nuovo pattern ricorrente nell'Archivio (${escapeHtml(emergentProposals.map(e => e.title).join(', '))}).
          Controlla la scheda <strong>Waiting</strong> per decidere se trasformarlo in una Raccolta.
        </div>
      ` : ''}

      ${m.content ? `
        <div class="chat-sources">
          <span class="chat-sources-title">Fonti usate:</span>
          ${sources.length === 0
            ? '<span class="muted">nessuna — risposta senza fonti specifiche del tuo archivio</span>'
            : sources.map((s, k) => `<button type="button" class="chat-source" data-i="${i}" data-k="${k}" title="Clicca per leggere il testo d'origine">${escapeHtml(s.label)}</button>`).join('')}
        </div>
      ` : ''}

      <div class="chat-actions">
        ${m.content ? `<button type="button" class="link-btn chat-save-rule" data-i="${i}">+ Salva regola${m.suggestedRule ? ' (proposta pronta)' : ''}</button>` : ''}
        ${m.question && m.content ? `<button type="button" class="link-btn chat-regenerate" data-regen="${i}" ${chat.busy ? 'disabled' : ''} title="Ricalcola la risposta">↻ Rigenera</button>` : ''}
        ${m.cacheHit ? '<span class="badge badge-green badge-sm">⚡ Risposta istantanea (0 €)</span>' : ''}
        <span class="text-xs text-tertiary">ambito rilevato: ${escapeHtml(RAG_DOMAINS[m.domain]?.label || m.domain || '—')}</span>
        ${metaText ? `<span class="text-xs text-tertiary mono" title="${escapeHtml(m.routerReason || '')}">${escapeHtml(metaText)}</span>` : ''}
        ${m.traceId ? `
          <span class="chat-feedback-group" role="group" aria-label="Valuta questa risposta">
            <button type="button" class="chat-fb-btn ${m.feedback === 1 ? 'is-active' : ''}" data-fb-i="${i}" data-fb-val="1" aria-pressed="${m.feedback === 1}" title="Risposta utile">👍</button>
            <button type="button" class="chat-fb-btn ${m.feedback === -1 ? 'is-active is-neg' : ''}" data-fb-i="${i}" data-fb-val="-1" aria-pressed="${m.feedback === -1}" title="Risposta imprecisa">👎</button>
          </span>` : ''}
      </div>
    </div>`;
}

export function mountBrainChat(root, router, { onDataChanged = null } = {}) {
  if (!root) return;
  const rerender = () => mountBrainChat(root, router, { onDataChanged });
  const docs = store.getAll('brain_documents').length;
  const notes = store.getAll('brain_memories').filter(m => !m.document_id).length;
  const facts = store.getActiveFacts().length;
  const cols = store.getAll('brain_collections').length;
  const isArchiveEmpty = docs + notes + facts + cols === 0;

  const placeholderText = isArchiveEmpty
    ? 'Scrivi chi sei, trascina una vecchia chat/PDF o annota la giornata: capisco io dove mettere tutto…'
    : 'Fai una domanda, annota una spesa, un pasto (es. 250g riso) o una ricetta: capisco io dove mettere tutto…';

  root.innerHTML = `
    <div class="card chat-card" id="chat-drop-zone">
      <div class="chat-head">
        <div class="min-w-0 flex-1">
          <div class="card-title">${icon('brain', 16)} <span>Chiedi o registra qualsiasi cosa</span></div>
          <div class="muted mt-1">
            ${isArchiveEmpty
              ? 'Porta d\'ingresso unica: scrivi chi sei, carica una chat/PDF/CSV o annota la giornata senza configurazioni preliminari.'
              : `Conosco <span class="mono">${docs + notes}</span> elementi in Archivio, <span class="mono">${facts}</span> regole/informazioni e <span class="mono">${cols}</span> raccolte.`}
          </div>
        </div>
        <div class="cluster-sm">
          <label class="btn btn-sm btn-secondary mb-0" title="Allega PDF, chat, note o CSV/JSON">
            ${icon('upload', 13)} <span>Allega file</span>
            <input type="file" id="chat-file-input" accept=".csv,.tsv,.json,.md,.markdown,.txt,.pdf" multiple hidden />
          </label>
          <button type="button" class="btn btn-sm btn-secondary" id="chat-profile-btn">${icon('sliders', 13)} <span>Istruzioni e privacy</span></button>
          <button type="button" class="btn btn-sm btn-secondary" id="chat-new-btn" ${chat.messages.length ? '' : 'disabled'}>Nuova chat</button>
        </div>
      </div>

      <div class="chat-perms">${permissionsLine()}</div>

      <div class="chat-thread" id="chat-thread" aria-live="polite">
        ${chat.messages.length === 0 ? `
          <div class="chat-empty">
            <div class="font-semibold text-primary mb-2">${isArchiveEmpty ? 'Inizia semplicemente scrivendo qui sotto' : 'Scrivi una domanda, una nota o più cose insieme'}</div>
            <div class="row-center justify-center flex-wrap gap-2">
              ${EXAMPLES.map(q => `<button type="button" class="btn btn-sm btn-secondary chat-example">${escapeHtml(q)}</button>`).join('')}
            </div>
            ${isArchiveEmpty ? '<div class="muted mt-3">Puoi anche trascinare qui un file <strong>PDF, Markdown, export ChatGPT/Claude</strong> oppure un <strong>CSV/JSON</strong> (es. MyFitnessPal).</div>' : ''}
          </div>` : chat.messages.map(renderMessage).join('')}
        ${chat.busy ? `
          <div class="chat-row chat-assistant">
            <div class="chat-bubble chat-bubble-assistant w-full max-w-search">
              <div class="muted mb-2">Sto capendo e cercando nel tuo archivio…</div>
              <div class="skeleton skeleton-line medium"></div>
              <div class="skeleton skeleton-line short mb-0"></div>
            </div>
          </div>` : ''}
      </div>

      <form class="chat-form" id="chat-form">
        <textarea id="chat-input" class="form-textarea" rows="2" maxlength="4000" placeholder="${escapeHtml(placeholderText)}" ${chat.busy ? 'disabled' : ''}>${escapeHtml(chat.draft)}</textarea>
        <div class="chat-form-row">
          <div class="cluster-md">
            <div class="tier-pill-group" role="group" aria-label="Fascia modello IA">
              ${[
                { id: 'auto', label: 'Auto' },
                { id: 'fast', label: 'Economico' },
                { id: 'strong', label: 'Potente' },
              ].map(t => `<button type="button" class="tier-pill-btn ${chat.tierOverride === t.id ? 'is-active' : ''}" data-chat-tier="${t.id}" aria-pressed="${chat.tierOverride === t.id}">${t.label}</button>`).join('')}
            </div>
            <span class="text-xs text-tertiary">Ambito e destinazione rilevati automaticamente</span>
          </div>
          <button type="submit" class="btn btn-primary" ${chat.busy ? 'disabled' : ''}>${chat.busy ? 'Elaboro…' : 'Invia'}</button>
        </div>
      </form>
    </div>`;

  const thread = root.querySelector('#chat-thread');
  thread.scrollTop = thread.scrollHeight;
  const input = root.querySelector('#chat-input');

  async function handleFiles(fileList) {
    const files = [...(fileList || [])].filter(Boolean);
    if (files.length === 0) return;
    const tabular = [];
    const docsFiles = [];
    for (const f of files) {
      let previewText = '';
      if (/\.json$/i.test(f.name)) {
        try { previewText = (await f.slice(0, 4096).text()); } catch { /* ignore */ }
      }
      const kind = classifyAttachmentKind({ name: f.name, type: f.type, previewText });
      if (kind === 'tabular_import') tabular.push(f);
      else docsFiles.push(f);
    }
    if (tabular.length > 0) {
      showToast(`Rilevato file tabellare (${tabular[0].name}): apro Raccolte → Importa CSV/JSON.`, 'info', 5000);
      router?.navigate?.('collections');
      return;
    }
    if (docsFiles.length > 0) {
      await importArchiveFiles(docsFiles, {
        onDone: () => {
          onDataChanged?.();
          rerender();
        },
      });
    }
  }

  async function send(text, { bypassCache = false, replaceIndex = null } = {}) {
    const clean = String(text || '').trim();
    if (!clean || chat.busy) return;
    let history;
    if (typeof replaceIndex === 'number' && replaceIndex >= 0 && chat.messages[replaceIndex]) {
      const userTurnIdx = replaceIndex > 0 && chat.messages[replaceIndex - 1]?.role === 'user' ? replaceIndex - 1 : replaceIndex;
      history = chat.messages
        .slice(0, userTurnIdx)
        .filter(m => !m.error && m.content)
        .map(m => ({ role: m.role, content: m.content }));
    } else {
      history = chat.messages.filter(m => !m.error && m.content).map(m => ({ role: m.role, content: m.content }));
      chat.messages.push({ role: 'user', content: clean });
    }
    chat.busy = true;
    chat.draft = '';
    rerender();
    try {
      const res = await processUnifiedEntry({
        text: clean,
        history,
        source: 'brain_chat',
        activeModule: 'brain',
        tierOverride: chat.tierOverride === 'auto' ? null : chat.tierOverride,
        bypassCache,
      });

      const rag = res.ragResult;
      const assistantMsg = {
        role: 'assistant',
        question: clean,
        tier: res.tier,
        aiCalls: res.aiCalls,
        intent: res.intent,
        content: res.answer || (res.appliedSummaries?.length || res.pendingConfirmations?.length || res.proposedRules?.length ? '' : 'Fatto.'),
        sources: res.sources || [],
        domain: res.domain,
        suggestedRule: res.suggestedRule || null,
        appliedSummaries: res.appliedSummaries || [],
        undoSteps: res.undoSteps || [],
        collectionUndoTokens: res.collectionUndoTokens || [],
        createdCollectionItems: res.createdCollectionItems || [],
        pendingConfirmations: res.pendingConfirmations || [],
        proposedRules: res.proposedRules || [],
        emergentProposals: res.emergentProposals || [],
        undone: false,
        provider: rag?.provider || null,
        model: rag?.model || null,
        traceId: rag?.traceId || null,
        routerTier: rag?.routerTier || null,
        routerReason: rag?.routerReason || null,
        latencyMs: rag?.latencyMs ?? null,
        cacheHit: Boolean(rag?.cacheHit),
        cacheKind: rag?.cacheKind || null,
        feedback: null,
      };
      if (typeof replaceIndex === 'number' && replaceIndex >= 0 && chat.messages[replaceIndex]) {
        chat.messages[replaceIndex] = assistantMsg;
      } else {
        chat.messages.push(assistantMsg);
      }
      if ((res.appliedSummaries?.length || 0) > 0 || (res.emergentProposals?.length || 0) > 0) {
        onDataChanged?.();
      }
    } catch (err) {
      const errMsg = { role: 'assistant', question: clean, content: '', error: err.message || String(err) };
      if (typeof replaceIndex === 'number' && replaceIndex >= 0 && chat.messages[replaceIndex]) {
        chat.messages[replaceIndex] = errMsg;
      } else {
        chat.messages.push(errMsg);
        chat.draft = clean;
      }
    } finally {
      chat.busy = false;
      if (document.body.contains(root)) {
        rerender();
        root.querySelector('#chat-input')?.focus();
      }
    }
  }

  // Drag & Drop file upload
  const dropZone = root.querySelector('#chat-drop-zone');
  dropZone?.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropZone.classList.add('is-dragover');
  });
  dropZone?.addEventListener('dragleave', () => dropZone.classList.remove('is-dragover'));
  dropZone?.addEventListener('drop', async (e) => {
    e.preventDefault();
    dropZone.classList.remove('is-dragover');
    if (e.dataTransfer?.files?.length) {
      await handleFiles(e.dataTransfer.files);
    }
  });

  root.querySelector('#chat-file-input')?.addEventListener('change', async (e) => {
    const files = e.target.files;
    await handleFiles(files);
    e.target.value = '';
  });

  root.querySelector('#chat-form').addEventListener('submit', (e) => {
    e.preventDefault();
    send(input.value);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      send(input.value);
    }
  });
  input.addEventListener('input', () => { chat.draft = input.value; });

  root.querySelectorAll('[data-chat-tier]').forEach(btn => {
    btn.addEventListener('click', () => {
      chat.tierOverride = btn.dataset.chatTier || 'auto';
      rerender();
    });
  });
  root.querySelectorAll('.chat-example').forEach(b => b.addEventListener('click', () => send(b.textContent)));
  root.querySelector('#chat-profile-btn').addEventListener('click', () => openAssistantProfileModal(() => { onDataChanged?.(); rerender(); }));
  root.querySelector('#chat-new-btn').addEventListener('click', () => {
    chat.messages = [];
    chat.draft = '';
    rerender();
  });

  // Undo diretto
  root.querySelectorAll('.chat-undo-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      const m = chat.messages[Number(btn.dataset.undoI)];
      if (!m || m.undone) return;
      await undoUnifiedEntry(m);
      m.undone = true;
      showToast('Operazione annullata.', 'info', 2500);
      onDataChanged?.();
      rerender();
    });
  });

  // Conferme pendenti (es. stime raccolta o nuovi clienti)
  root.querySelectorAll('.chat-confirm-pc').forEach(btn => {
    btn.addEventListener('click', async () => {
      const m = chat.messages[Number(btn.dataset.i)];
      const pc = m?.pendingConfirmations?.[Number(btn.dataset.pc)];
      if (!pc || pc.resolved) return;
      btn.disabled = true;
      try {
        await confirmPendingConfirmation(pc, { saveNewItems: true });
        pc.resolved = 'Confermato';
        showToast('Confermato e salvato.', 'success');
        onDataChanged?.();
        rerender();
      } catch (err) {
        btn.disabled = false;
        showToast(`Errore durante il salvataggio: ${err.message}`, 'error');
      }
    });
  });

  root.querySelectorAll('.chat-waiting-pc').forEach(btn => {
    btn.addEventListener('click', () => {
      const m = chat.messages[Number(btn.dataset.i)];
      const pc = m?.pendingConfirmations?.[Number(btn.dataset.pc)];
      if (!pc || pc.resolved) return;
      try {
        sendPendingConfirmationToWaiting(pc, { source: 'brain_chat' });
        pc.resolved = 'In Waiting';
        showToast('Spostato in Waiting.', 'success');
        onDataChanged?.();
        rerender();
      } catch (err) {
        showToast(`Impossibile spostare in Waiting: ${err.message}`, 'error');
      }
    });
  });

  // Regole / profilo proposte (conferma esplicita 1-click o Waiting)
  root.querySelectorAll('.chat-commit-rule').forEach(btn => {
    btn.addEventListener('click', () => {
      const m = chat.messages[Number(btn.dataset.i)];
      const pr = m?.proposedRules?.[Number(btn.dataset.pr)];
      if (!pr) return;
      commitProposedRule(pr);
      pr.saved = 'Salvata';
      showToast('Regola salvata permanentemente.', 'success');
      onDataChanged?.();
      rerender();
    });
  });

  root.querySelectorAll('.chat-waiting-rule').forEach(btn => {
    btn.addEventListener('click', () => {
      const m = chat.messages[Number(btn.dataset.i)];
      const pr = m?.proposedRules?.[Number(btn.dataset.pr)];
      if (!pr) return;
      sendProposedRuleToWaiting(pr, { source: 'brain_chat' });
      pr.saved = 'In Waiting';
      showToast('Proposta spostata in Waiting.', 'success');
      onDataChanged?.();
      rerender();
    });
  });

  root.querySelectorAll('[data-fb-i]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const idx = Number(btn.dataset.fbI);
      const val = Number(btn.dataset.fbVal);
      const msg = chat.messages[idx];
      if (!msg?.traceId) return;
      const nextVal = msg.feedback === val ? null : val;
      msg.feedback = nextVal;
      rerender();
      await sendAiResponseFeedback(msg.traceId, nextVal);
      if (nextVal !== null) {
        showToast(nextVal === 1 ? 'Feedback salvato (👍)' : 'Feedback salvato (👎)', 'success', 2000);
      }
    });
  });

  root.querySelectorAll('.chat-source').forEach(btn => btn.addEventListener('click', () => {
    const src = chat.messages[Number(btn.dataset.i)]?.sources?.[Number(btn.dataset.k)];
    if (src) openSource(src);
  }));

  root.querySelectorAll('[data-regen]').forEach(btn => btn.addEventListener('click', () => {
    const idx = Number(btn.dataset.regen);
    const msg = chat.messages[idx];
    if (msg?.question) {
      send(msg.question, { bypassCache: true, replaceIndex: idx });
    }
  }));

  root.querySelectorAll('.chat-save-rule').forEach(btn => btn.addEventListener('click', () => {
    const m = chat.messages[Number(btn.dataset.i)];
    if (!m) return;
    const proposal = m.suggestedRule || { subject: 'Io', fact_key: '', fact_value: m.role === 'user' ? m.content.slice(0, 300) : '', category: 'rule' };
    openFormModal({
      title: 'Salva regola in memoria',
      intro: 'Da ora in poi ne terrò conto in tutte le risposte, senza che tu debba ripeterla.',
      fields: [
        { id: 'subject', label: 'Di chi o di cosa parla', value: proposal.subject || 'Io', required: true },
        { id: 'fact_key', label: 'Nome breve della regola', value: proposal.fact_key || '', required: true, placeholder: 'es. latticini_a_pranzo, tariffa_oraria' },
        { id: 'fact_value', label: 'Cosa devo ricordare', type: 'textarea', rows: 3, value: proposal.fact_value || '', required: true },
        { id: 'category', label: 'Tipo', type: 'select', value: FACT_CATEGORIES.some(c => c.value === proposal.category) ? proposal.category : 'rule', options: FACT_CATEGORIES },
      ],
      submitLabel: 'Salva regola',
      onSubmit: (v) => {
        const res = saveRuleFromChat(v);
        showToast(res.action === 'superseded' ? `Regola aggiornata (prima era: ${res.previousFact?.fact_value}).` : res.action === 'unchanged' ? 'Questa regola c\'era già.' : 'Regola salvata: la userò da ora in poi.', 'success', 5000);
        onDataChanged?.();
        rerender();
      },
    });
  }));
}

async function openSource(src) {
  if (src.type === 'chunk' && src.document_id) {
    if (store.getById('brain_documents', src.document_id)) {
      openDocumentPreview(src.document_id, { highlightChunk: src.chunk_index });
      return;
    }
  }
  let title = src.label;
  let text = src.text || '';
  let meta = '';
  if (src.type === 'chunk') {
    try {
      const mem = await getMemoryById(src.memory_id);
      if (mem?.content) text = mem.content;
    } catch {
      /* fallback al testo citato */
    }
    meta = src.date ? `Del ${formatDate(src.date)}` : '';
  } else if (src.type === 'fact') {
    const fact = src.fact_id ? store.getById('brain_facts', src.fact_id) : null;
    if (fact) {
      const history = store.getFactHistory(fact.subject, fact.fact_key);
      text = `${fact.subject} — ${fact.fact_key}: ${fact.fact_value}`;
      meta = `Vale dal ${formatDate(fact.valid_from || fact.created_at)}${history.length > 1 ? ` · ${history.length - 1} versioni precedenti` : ''}`;
    }
  } else if (src.type === 'collection_item') {
    meta = `Elemento dalla raccolta "${src.collection_name || 'Raccolta'}".`;
  } else if (src.type === 'graph') {
    meta = `Collegamento (${src.hop || 1}° livello).`;
  } else if (src.type === 'live') {
    meta = 'Dati letti dal gestionale nel momento della domanda.';
  }

  const wrap = document.createElement('div');
  wrap.innerHTML = `
    <div class="modal-overlay" id="chat-source-overlay">
      <div class="modal-dialog">
        <div class="modal-header">
          <div class="modal-title">${escapeHtml(title)}</div>
          <button type="button" class="btn btn-sm btn-secondary btn-icon" data-so="close" aria-label="Chiudi">${icon('close', 14)}</button>
        </div>
        <div class="modal-body">
          ${meta ? `<p class="muted mb-3">${escapeHtml(meta)}</p>` : ''}
          <div class="pre-wrap text-base text-primary">${escapeHtml(text || '(testo non disponibile)')}</div>
        </div>
        <div class="modal-footer"><button type="button" class="btn btn-secondary" data-so="close">Chiudi</button></div>
      </div>
    </div>`;
  document.body.appendChild(wrap);

  const overlay = wrap.querySelector('#chat-source-overlay');
  const close = () => wrap.remove();
  wrap.querySelectorAll('[data-so="close"]').forEach(b => b.addEventListener('click', close));

  let downOnBackdrop = false;
  overlay.addEventListener('mousedown', (e) => { downOnBackdrop = (e.target === overlay); });
  overlay.addEventListener('mouseup', (e) => {
    if (downOnBackdrop && e.target === overlay) close();
    downOnBackdrop = false;
  });
}

export function resetChatForTests() {
  chat.messages = [];
  chat.draft = '';
  chat.busy = false;
  chat.tierOverride = 'auto';
}
