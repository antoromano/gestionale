// src/modules/brain-chat.js
// Scheda "Chiedi" del Second Brain: conversazione con il proprio archivio personale, fonti verificabili,
// selettore rapido di fascia modello (`Auto` / `Economico` / `Potente`) e feedback 👍/👎 su ogni risposta.

import { store } from '../services/store.js';
import { escapeHtml, formatDate } from '../utils/formatters.js';
import { showToast } from '../utils/toast.js';
import { openFormModal } from '../utils/form-modal.js';
import { RAG_DOMAINS, LIVE_SOURCES } from '../services/rag-core.js';
import { AI_TIERS } from '../services/ai-router.js';
import { askPersonalRag, saveRuleFromChat, sendAiResponseFeedback } from '../services/personal-rag.js';
import { getAssistantProfile } from '../services/assistant-profile.js';
import { getMemoryById } from '../services/brain-docs.js';
import { openAssistantProfileModal } from './brain-profile.js';
import { openDocumentPreview } from './brain-sources.js';
import { icon } from '../utils/icons.js';

const chat = { messages: [], domain: '', tierOverride: 'auto', busy: false, draft: '' };

const EXAMPLES = [
  'Cosa posso cucinare stasera in 20 minuti?',
  'Cosa ho in agenda questa settimana?',
  'Che regole mi sono dato sull\'allenamento?',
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
        <div class="chat-actions"><button type="button" class="link-btn chat-save-rule" data-i="${i}">+ Salva regola in memoria</button></div>
      </div>`;
  }
  if (m.error) {
    return `
      <div class="chat-row chat-assistant">
        <div class="notice err notice-mb-0">
          Non sono riuscito a rispondere: ${escapeHtml(m.error)}<br />
          <span class="text-sm">La domanda è ancora nella casella: puoi riprovare. Se continua, apri Impostazioni → Verifica IA.</span>
        </div>
      </div>`;
  }
  const sources = m.sources || [];
  const metaText = formatModelMeta(m);
  return `
    <div class="chat-row chat-assistant">
      <div class="chat-bubble chat-bubble-assistant">${escapeHtml(m.content)}</div>
      <div class="chat-sources">
        <span class="chat-sources-title">Fonti usate:</span>
        ${sources.length === 0
          ? '<span class="muted">nessuna — questa risposta non viene dal tuo archivio</span>'
          : sources.map((s, k) => `<button type="button" class="chat-source" data-i="${i}" data-k="${k}" title="Clicca per leggere il testo d'origine">${escapeHtml(s.label)}</button>`).join('')}
      </div>
      <div class="chat-actions">
        <button type="button" class="link-btn chat-save-rule" data-i="${i}">+ Salva regola in memoria${m.suggestedRule ? ' (proposta pronta)' : ''}</button>
        ${m.question ? `<button type="button" class="link-btn chat-regenerate" data-regen="${i}" ${chat.busy ? 'disabled' : ''} title="Ricalcola la risposta ignorando la cache">↻ Rigenera</button>` : ''}
        ${m.cacheHit ? `<span class="badge badge-green badge-sm" title="${m.cacheKind === 'semantic' ? 'Servita da cache semantica L2' : 'Servita da cache esatta L1'}">⚡ Da cache (0 €)</span>` : ''}
        <span class="text-xs text-tertiary">ambito: ${escapeHtml(RAG_DOMAINS[m.domain]?.label || m.domain || '—')}</span>
        ${metaText ? `<span class="text-xs text-tertiary mono" title="${escapeHtml(m.routerReason || '')}">${escapeHtml(metaText)}</span>` : ''}
        ${m.traceId ? `
          <span class="chat-feedback-group" role="group" aria-label="Valuta questa risposta">
            <button type="button" class="chat-fb-btn ${m.feedback === 1 ? 'is-active' : ''}" data-fb-i="${i}" data-fb-val="1" aria-pressed="${m.feedback === 1}" title="Risposta utile">👍</button>
            <button type="button" class="chat-fb-btn ${m.feedback === -1 ? 'is-active is-neg' : ''}" data-fb-i="${i}" data-fb-val="-1" aria-pressed="${m.feedback === -1}" title="Risposta imprecisa">👎</button>
          </span>` : ''}
      </div>
    </div>`;
}

export function mountBrainChat(root, router) {
  if (!root) return;
  const rerender = () => mountBrainChat(root, router);
  const docs = store.getAll('brain_documents').length;
  const notes = store.getAll('brain_memories').filter(m => !m.document_id).length;
  const facts = store.getActiveFacts().length;

  root.innerHTML = `
    <div class="card chat-card">
      <div class="chat-head">
        <div class="min-w-0 flex-1">
          <div class="card-title">${icon('brain', 16)} <span>Chiedi a te stesso</span></div>
          <div class="muted mt-1">
            Rispondo usando <span class="mono">${docs}</span> ${docs === 1 ? 'fonte' : 'fonti'}, <span class="mono">${notes}</span> ${notes === 1 ? 'nota' : 'note'} e <span class="mono">${facts}</span> ${facts === 1 ? 'fatto' : 'fatti'}. Sotto ogni risposta trovi da dove l'ho presa.
          </div>
        </div>
        <div class="cluster-sm">
          <button type="button" class="btn btn-sm btn-secondary" id="chat-profile-btn">${icon('sliders', 13)} <span>Istruzioni e privacy</span></button>
          <button type="button" class="btn btn-sm btn-secondary" id="chat-new-btn" ${chat.messages.length ? '' : 'disabled'}>Nuova conversazione</button>
        </div>
      </div>

      <div class="chat-perms">${permissionsLine()}</div>

      <div class="chat-thread" id="chat-thread" aria-live="polite">
        ${chat.messages.length === 0 ? `
          <div class="chat-empty">
            <div class="font-semibold text-primary mb-2">Prova con una domanda</div>
            <div class="row-center justify-center">
              ${EXAMPLES.map(q => `<button type="button" class="btn btn-sm btn-secondary chat-example">${escapeHtml(q)}</button>`).join('')}
            </div>
            ${docs + notes + facts === 0 ? '<div class="muted mt-3">L\'archivio è ancora vuoto: importa qualcosa dalla scheda <strong>Fonti</strong> per avere risposte su di te.</div>' : ''}
          </div>` : chat.messages.map(renderMessage).join('')}
        ${chat.busy ? `
          <div class="chat-row chat-assistant">
            <div class="chat-bubble chat-bubble-assistant w-full max-w-search">
              <div class="muted mb-2">Cerco nel tuo archivio…</div>
              <div class="skeleton skeleton-line medium"></div>
              <div class="skeleton skeleton-line short mb-0"></div>
            </div>
          </div>` : ''}
      </div>

      <form class="chat-form" id="chat-form">
        <textarea id="chat-input" class="form-textarea" rows="2" maxlength="4000" placeholder="Scrivi una domanda… (Invio per inviare, Maiusc+Invio per andare a capo)" ${chat.busy ? 'disabled' : ''}>${escapeHtml(chat.draft)}</textarea>
        <div class="chat-form-row">
          <div class="cluster-md">
            <label class="cluster-sm text-sm text-secondary" for="chat-domain">
              <span>Argomento</span>
              <select id="chat-domain" class="form-select w-auto">
                <option value="" ${chat.domain === '' ? 'selected' : ''}>Lo capisco da solo</option>
                ${Object.entries(RAG_DOMAINS).map(([k, m]) => `<option value="${k}" ${chat.domain === k ? 'selected' : ''}>${m.icon} ${escapeHtml(m.label)}</option>`).join('')}
              </select>
            </label>
            <div class="tier-pill-group" role="group" aria-label="Fascia modello IA">
              ${[
                { id: 'auto', label: 'Auto' },
                { id: 'fast', label: 'Economico' },
                { id: 'strong', label: 'Potente' },
              ].map(t => `<button type="button" class="tier-pill-btn ${chat.tierOverride === t.id ? 'is-active' : ''}" data-chat-tier="${t.id}" aria-pressed="${chat.tierOverride === t.id}">${t.label}</button>`).join('')}
            </div>
          </div>
          <button type="submit" class="btn btn-primary" ${chat.busy ? 'disabled' : ''}>${chat.busy ? 'Sto rispondendo…' : 'Chiedi'}</button>
        </div>
      </form>
    </div>`;

  const thread = root.querySelector('#chat-thread');
  thread.scrollTop = thread.scrollHeight;
  const input = root.querySelector('#chat-input');

  async function send(text, { bypassCache = false, replaceIndex = null } = {}) {
    const question = String(text || '').trim();
    if (!question || chat.busy) return;
    let history;
    if (typeof replaceIndex === 'number' && replaceIndex >= 0 && chat.messages[replaceIndex]) {
      // Storicizza i messaggi precedenti alla coppia user->assistant che stiamo rigenerando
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
      const res = await askPersonalRag({
        question,
        history,
        domain: chat.domain || null,
        tierOverride: chat.tierOverride === 'auto' ? null : chat.tierOverride,
        bypassCache,
      });
      const assistantMsg = {
        role: 'assistant',
        question,
        content: res.answer,
        sources: res.sources,
        domain: res.domain,
        suggestedRule: res.suggestedRule,
        provider: res.provider,
        model: res.model,
        traceId: res.traceId || null,
        routerTier: res.routerTier || null,
        routerReason: res.routerReason || null,
        latencyMs: res.latencyMs ?? null,
        estimatedCostEur: res.estimatedCostEur ?? null,
        cacheHit: Boolean(res.cacheHit),
        cacheKind: res.cacheKind || null,
        feedback: null,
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
      if (document.body.contains(root)) {
        rerender();
        root.querySelector('#chat-input')?.focus();
      }
    }
  }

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
  root.querySelector('#chat-domain').addEventListener('change', (e) => { chat.domain = e.target.value; });
  root.querySelectorAll('[data-chat-tier]').forEach(btn => {
    btn.addEventListener('click', () => {
      chat.tierOverride = btn.dataset.chatTier || 'auto';
      rerender();
    });
  });
  root.querySelectorAll('.chat-example').forEach(b => b.addEventListener('click', () => send(b.textContent)));
  root.querySelector('#chat-profile-btn').addEventListener('click', () => openAssistantProfileModal(rerender));
  root.querySelector('#chat-new-btn').addEventListener('click', () => {
    chat.messages = [];
    chat.draft = '';
    rerender();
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
      intro: 'Da ora in poi ne terrò conto in tutte le risposte, senza che tu debba ripeterla. Se esisteva già un valore per la stessa voce, quello vecchio passa nello storico.',
      fields: [
        { id: 'subject', label: 'Di chi o di cosa parla', value: proposal.subject || 'Io', required: true },
        { id: 'fact_key', label: 'Nome breve della regola', value: proposal.fact_key || '', required: true, placeholder: 'es. latticini_a_pranzo, tariffa_oraria', hint: 'Una o due parole: serve a ritrovarla e ad aggiornarla in futuro.' },
        { id: 'fact_value', label: 'Cosa devo ricordare', type: 'textarea', rows: 3, value: proposal.fact_value || '', required: true, placeholder: 'es. Niente latticini a pranzo' },
        { id: 'category', label: 'Tipo', type: 'select', value: FACT_CATEGORIES.some(c => c.value === proposal.category) ? proposal.category : 'rule', options: FACT_CATEGORIES },
      ],
      submitLabel: 'Salva regola',
      onSubmit: (v) => {
        const res = saveRuleFromChat(v);
        showToast(res.action === 'superseded' ? `Regola aggiornata (prima era: ${res.previousFact?.fact_value}).` : res.action === 'unchanged' ? 'Questa regola c\'era già.' : 'Regola salvata: la userò da ora in poi.', 'success', 5000);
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
      meta = `Vale dal ${formatDate(fact.valid_from || fact.created_at)}${history.length > 1 ? ` · ${history.length - 1} ${history.length === 2 ? 'valore precedente' : 'valori precedenti'} nello storico (scheda Fatti)` : ''}`;
    }
  } else if (src.type === 'graph') {
    title = src.label;
    meta = `Relazione dal Knowledge Graph (${src.hop || 1}° hop).`;
  } else if (src.type === 'live') {
    title = src.label;
    meta = 'Dati letti dal gestionale nel momento della domanda. Questo è esattamente ciò che è stato inviato all\'IA.';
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
  chat.domain = '';
  chat.tierOverride = 'auto';
}
