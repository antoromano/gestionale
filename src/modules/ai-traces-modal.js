// src/modules/ai-traces-modal.js
// Pannello "Log & Trace IA" (FASE 1.3): ispettore completo di chiamate, costi stimati, latenze parziali,
// motivazioni del router modelli, system prompt esatto, contesto recuperato con punteggi e feedback 👍/👎.

import { cloud } from '../services/cloud.js';
import { getSupabase } from '../services/supabase.js';
import { fetchTraces, summarizeTraces, submitTraceFeedback } from '../services/ai-trace.js';
import { AI_TIERS } from '../services/ai-router.js';
import { escapeHtml, formatDateTime } from '../utils/formatters.js';
import { showToast } from '../utils/toast.js';
import { icon } from '../utils/icons.js';

const SOURCE_LABELS = {
  all: 'Tutte le sorgenti',
  rag_chat: 'Chat RAG (Chiedi)',
  inspector: 'Inspector / Coach',
  telegram: 'Bot Telegram',
  import_facts: 'Import Documenti (Fatti)',
  ocr_pdf: 'OCR Vision PDF',
  reindex: 'Re-indicizzazione',
  diagnose: 'Verifica IA',
};

/**
 * Converte un record `ai_traces` in un caso di test pronto per `tests/evals/rag-eval.dataset.json` (Blocco 3.2).
 */
export function buildEvalCaseFromTrace(t = {}) {
  const ctx = t?.retrieved_context && typeof t.retrieved_context === 'object' ? t.retrieved_context : {};
  const chunks = Array.isArray(ctx.chunks) ? ctx.chunks : [];
  const facts = Array.isArray(ctx.facts) ? ctx.facts : [];
  const edges = Array.isArray(ctx.graphEdges) ? ctx.graphEdges : [];
  const slug = String(t?.trace_id || 'case')
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 28);
  return {
    id: `trace_${slug}`,
    domain: t?.domain || 'personal',
    question: String(t?.user_input || '').trim(),
    expectedSourceIds: Array.from(new Set(chunks.map(c => c.document_id || c.id).filter(Boolean))),
    expectedFactKeys: Array.from(new Set(facts.map(f => f.fact_key).filter(Boolean))),
    expectedGraphRelations: Array.from(new Set(edges.map(g => `${g.source}->${g.relation}->${g.target}`).filter(Boolean))),
    forbiddenPatterns: [],
    notes: Number(t?.user_feedback) === -1
      ? 'Esportato da trace con feedback negativo (👎) — verificare fonti o risposta attesa'
      : 'Esportato da Log & Trace IA',
  };
}

function formatEurCost(val) {
  if (val === null || val === undefined || val === '') return '—';
  const n = Number(val);
  if (!Number.isFinite(n)) return '—';
  if (n === 0) return '0,0000 €';
  if (n < 0.01) return `${n.toLocaleString('it-IT', { minimumFractionDigits: 4, maximumFractionDigits: 6 })} €`;
  return `${n.toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 4 })} €`;
}

function formatTokens(n) {
  if (typeof n !== 'number' || !Number.isFinite(n)) return '—';
  return n.toLocaleString('it-IT');
}

function tierBadgeHtml(tier) {
  if (!tier) return '<span class="badge badge-gray badge-sm">—</span>';
  const meta = AI_TIERS[tier];
  const cls = tier === 'strong' ? 'badge-purple' : tier === 'balanced' ? 'badge-blue' : 'badge-green';
  return `<span class="badge ${cls} badge-sm">${escapeHtml(meta?.shortLabel || tier)}</span>`;
}

function renderRetrievedContext(ctx = {}) {
  if (!ctx || typeof ctx !== 'object' || Object.keys(ctx).length === 0) {
    return '<div class="muted">Nessun contesto strutturato registrato per questa chiamata.</div>';
  }
  const chunks = Array.isArray(ctx.chunks) ? ctx.chunks : [];
  const factIds = Array.isArray(ctx.factIds) ? ctx.factIds : [];
  const facts = Array.isArray(ctx.facts) ? ctx.facts : [];
  const edges = Array.isArray(ctx.graphEdges) ? ctx.graphEdges : [];
  const live = Array.isArray(ctx.liveSections) ? ctx.liveSections : [];

  const blocks = [];
  if (chunks.length > 0) {
    blocks.push(`
      <div class="mb-2">
        <div class="text-xs font-semibold text-secondary mb-1">Chunk recuperati (${chunks.length})</div>
        <div class="stack-xs">
          ${chunks.map(c => {
            const scoreStr = typeof c.score === 'number' ? `score ${(c.score * 100).toFixed(1)}%` : '';
            const simStr = typeof c.similarity === 'number' ? `vettore ${(c.similarity * 100).toFixed(0)}%` : '';
            const lexStr = typeof c.lexical_rank === 'number' ? `lessico ${(c.lexical_rank * 100).toFixed(0)}%` : '';
            const recStr = typeof c.recency_boost === 'number' && c.recency_boost > 0 ? `+recency ${(c.recency_boost * 100).toFixed(1)}%` : '';
            const nbrStr = c.neighbor_expanded && Array.isArray(c.expanded_neighbors) && c.expanded_neighbors.length
              ? `+vicini #${c.expanded_neighbors.map(n => n + 1).join(',')}`
              : '';
            const metrics = [scoreStr, simStr, lexStr, recStr, nbrStr].filter(Boolean).join(' · ');
            return `<div class="surface-box py-1 px-2 text-xs">
              <div class="row-between">
                <strong class="text-primary">${escapeHtml(c.title || c.id || 'Chunk')}</strong>
                <span class="mono text-tertiary">${escapeHtml(metrics || c.source_type || '')}</span>
              </div>
              <div class="mono text-tertiary">ID: ${escapeHtml(c.id || '—')} · tipo: ${escapeHtml(c.source_type || 'manual')}</div>
            </div>`;
          }).join('')}
        </div>
      </div>`);
  }

  if (facts.length > 0 || factIds.length > 0) {
    blocks.push(`
      <div class="mb-2">
        <div class="text-xs font-semibold text-secondary mb-1">Fatti attivi inclusi (${facts.length || factIds.length})</div>
        <div class="text-xs text-primary mono">
          ${facts.length > 0
            ? facts.map(f => `<div class="mb-1">• [${escapeHtml(f.id || '—')}] ${escapeHtml(f.subject)}: ${escapeHtml(f.fact_key)} = ${escapeHtml(f.fact_value)}</div>`).join('')
            : escapeHtml(factIds.join(', '))}
        </div>
      </div>`);
  }

  if (edges.length > 0) {
    blocks.push(`
      <div class="mb-2">
        <div class="text-xs font-semibold text-secondary mb-1">Knowledge Graph (${edges.length} archi)</div>
        <div class="text-xs text-primary mono">
          ${edges.map(g => `<div>• (Hop ${Number(g.hop) || 1}) ${escapeHtml(g.source)} —[${escapeHtml(g.relation)}]→ ${escapeHtml(g.target)}</div>`).join('')}
        </div>
      </div>`);
  }

  if (live.length > 0) {
    blocks.push(`<div class="text-xs text-secondary"><strong>Sezioni live incluse:</strong> <span class="mono">${escapeHtml(live.join(', '))}</span></div>`);
  }

  if (blocks.length === 0) {
    return `<pre class="pre-wrap mono text-xs surface-box p-2">${escapeHtml(JSON.stringify(ctx, null, 2))}</pre>`;
  }
  return blocks.join('');
}

function renderTraceDetail(t) {
  if (!t) {
    return '<div class="surface-box text-center muted py-4">Seleziona una chiamata dalla lista per ispezionare prompt, fonti, latenze e output.</div>';
  }
  const bd = t.breakdown_ms && typeof t.breakdown_ms === 'object' ? t.breakdown_ms : {};
  const breakdownParts = [
    bd.embed !== undefined ? `embed: ${bd.embed} ms` : null,
    bd.retrieval !== undefined ? `retrieval: ${bd.retrieval} ms` : null,
    bd.llm !== undefined ? `llm: ${bd.llm} ms` : null,
  ].filter(Boolean);

  return `
    <div class="surface-box trace-detail-panel" id="trace-detail-panel">
      <div class="row-between mb-3 pb-2 border-bottom-subtle">
        <div>
          <div class="cluster-sm">
            <span class="badge ${t.status === 'error' ? 'badge-red' : 'badge-green'}">${t.status === 'error' ? 'Errore' : 'OK'}</span>
            <span class="badge badge-gray">${escapeHtml(SOURCE_LABELS[t.source] || t.source)}</span>
            ${tierBadgeHtml(t.router_tier)}
            ${t.cache_hit ? '<span class="badge badge-blue badge-sm">Cache Hit</span>' : ''}
          </div>
          <div class="text-xs text-tertiary mono mt-1">
            trace_id: ${escapeHtml(t.trace_id)} · ${escapeHtml(formatDateTime(t.created_at))}
          </div>
        </div>
        <div class="cluster-sm">
          <button type="button" class="btn btn-sm btn-secondary" id="trace-export-eval-btn" title="Esporta questo trace come caso di test JSON per rag-eval.dataset.json">Esporta caso Eval (JSON)</button>
          <button type="button" class="btn btn-sm ${Number(t.user_feedback) === 1 ? 'btn-primary' : 'btn-secondary'}" data-detail-fb="1" title="Risposta utile">👍 Utile</button>
          <button type="button" class="btn btn-sm ${Number(t.user_feedback) === -1 ? 'btn-danger' : 'btn-secondary'}" data-detail-fb="-1" title="Risposta imprecisa">👎 Da migliorare</button>
        </div>
      </div>

      <div id="trace-eval-export-box" class="surface-box mb-3" hidden>
        <div class="row-between mb-1">
          <span class="text-xs font-semibold text-primary">Caso Eval JSON (pronto per <code class="code-inline">tests/evals/rag-eval.dataset.json</code>)</span>
          <span class="text-xs text-tertiary" id="trace-eval-copy-hint"></span>
        </div>
        <textarea id="trace-eval-json-textarea" class="form-textarea mono text-xs" rows="7" readonly></textarea>
      </div>

      <div class="form-row mb-3">
        <div class="surface-box flex-1">
          <div class="text-xs text-tertiary">Router & Modello</div>
          <div class="font-semibold text-sm text-primary mt-1 mono">${escapeHtml(t.provider || '—')} / ${escapeHtml(t.model || '—')}</div>
          <div class="text-xs text-secondary mt-1">${escapeHtml(t.router_reason || 'Nessuna motivazione router registrata')}</div>
          ${t.fallback_reason ? `<div class="notice warn mt-2 mb-0 text-xs">Fallback attivato: ${escapeHtml(t.fallback_reason)}</div>` : ''}
        </div>
        <div class="surface-box flex-1">
          <div class="text-xs text-tertiary">Latenza, Token & Costo</div>
          <div class="font-semibold text-sm text-primary mt-1 mono">
            ${t.latency_ms != null ? `${t.latency_ms} ms` : '—'} · ${formatEurCost(t.estimated_cost_eur)}
          </div>
          <div class="text-xs text-secondary mono mt-1">
            Token in: ${formatTokens(t.input_tokens)} · out: ${formatTokens(t.output_tokens)}
          </div>
          ${breakdownParts.length ? `<div class="text-xs text-tertiary mono mt-1">${escapeHtml(breakdownParts.join(' · '))}</div>` : ''}
        </div>
      </div>

      ${t.status === 'error' ? `
        <div class="notice err mb-3">
          <strong>Errore (${escapeHtml(t.error_code || 'error')}):</strong> ${escapeHtml(t.error_message || 'Errore sconosciuto')}
        </div>` : ''}

      <div class="mb-3">
        <div class="text-xs font-semibold text-secondary mb-1">Domanda / Input Utente</div>
        <div class="surface-box pre-wrap text-sm text-primary">${escapeHtml(t.user_input || '(nessun input testuale)')}</div>
      </div>

      <div class="mb-3">
        <div class="text-xs font-semibold text-secondary mb-1">Fonti & Contesto Recuperato</div>
        <div class="surface-box">${renderRetrievedContext(t.retrieved_context)}</div>
      </div>

      <details class="ai-options mb-2">
        <summary>System Prompt esatto inviato ${t.prompt_hash ? `(hash: ${escapeHtml(t.prompt_hash)})` : ''}</summary>
        <div class="pt-2">
          <pre class="pre-wrap mono text-xs text-primary trace-code-box">${escapeHtml(t.system_prompt || '(non registrato)')}</pre>
        </div>
      </details>

      <details class="ai-options mb-0" ${t.status === 'ok' ? 'open' : ''}>
        <summary>Output grezzo del modello</summary>
        <div class="pt-2">
          <pre class="pre-wrap mono text-xs text-primary trace-code-box">${escapeHtml(t.raw_output || '(nessun output)')}</pre>
        </div>
      </details>
    </div>`;
}

export function openAiTracesModal() {
  document.getElementById('ai-traces-modal-overlay')?.parentElement?.remove();

  const state = {
    status: 'all',
    source: 'all',
    days: 7,
    traces: [],
    selectedTraceId: null,
    loading: true,
  };

  const wrap = document.createElement('div');
  wrap.innerHTML = `
    <div class="modal-overlay" id="ai-traces-modal-overlay">
      <div class="modal-dialog modal-xl">
        <div class="modal-header">
          <div>
            <div class="modal-title">${icon('activity', 16)} <span>Log & Trace IA</span></div>
            <div class="text-xs text-tertiary mt-1">Osservabilità chiamate, token, spesa stimata, latenze e ispezione completa dei prompt (lettura on-demand).</div>
          </div>
          <div class="cluster-sm">
            <button type="button" class="btn btn-sm btn-secondary" id="ai-traces-refresh-btn">${icon('clock', 13)} <span>Aggiorna</span></button>
            <button type="button" class="btn btn-sm btn-secondary btn-icon" data-tr="close" aria-label="Chiudi">${icon('close', 14)}</button>
          </div>
        </div>
        <div class="modal-body" id="ai-traces-body">
          <div class="muted">Caricamento trace in corso…</div>
        </div>
        <div class="modal-footer">
          <button type="button" class="btn btn-secondary" data-tr="close">Chiudi</button>
        </div>
      </div>
    </div>`;
  document.body.appendChild(wrap);

  const overlay = wrap.querySelector('#ai-traces-modal-overlay');
  const bodyEl = wrap.querySelector('#ai-traces-body');
  const close = () => wrap.remove();
  wrap.querySelectorAll('[data-tr="close"]').forEach(b => b.addEventListener('click', close));

  let downOnBackdrop = false;
  overlay.addEventListener('mousedown', (e) => { downOnBackdrop = (e.target === overlay); });
  overlay.addEventListener('mouseup', (e) => {
    if (downOnBackdrop && e.target === overlay) close();
    downOnBackdrop = false;
  });

  async function load() {
    state.loading = true;
    render();
    state.traces = await fetchTraces(
      {
        status: state.status,
        source: state.source,
        days: state.days > 0 ? state.days : null,
        limit: 100,
      },
      { client: getSupabase(), userId: cloud?.userId || null },
    );
    if (!state.traces.some(t => t.trace_id === state.selectedTraceId)) {
      state.selectedTraceId = state.traces[0]?.trace_id || null;
    }
    state.loading = false;
    render();
  }

  function render() {
    const kpi = summarizeTraces(state.traces);
    const selected = state.traces.find(t => t.trace_id === state.selectedTraceId) || state.traces[0] || null;

    bodyEl.innerHTML = `
      <div class="form-row mb-3">
        <div class="surface-box flex-1">
          <div class="text-xs text-tertiary">Chiamate nel periodo</div>
          <div class="font-semibold text-lg text-primary mono mt-1">${kpi.totalCalls}</div>
          <div class="text-xs text-tertiary mt-1">👍 ${kpi.positiveFeedbackCalls} · 👎 ${kpi.negativeFeedbackCalls}</div>
        </div>
        <div class="surface-box flex-1">
          <div class="text-xs text-tertiary">Tasso Errori</div>
          <div class="font-semibold text-lg ${kpi.errorCalls > 0 ? 'text-danger' : 'text-primary'} mono mt-1">${kpi.errorRatePercent}%</div>
          <div class="text-xs text-tertiary mt-1">${kpi.errorCalls} ${kpi.errorCalls === 1 ? 'errore' : 'errori'} · media ${kpi.avgLatencyMs} ms</div>
        </div>
        <div class="surface-box flex-1">
          <div class="text-xs text-tertiary">Token Totali</div>
          <div class="font-semibold text-lg text-primary mono mt-1">${formatTokens(kpi.totalTokens)}</div>
          <div class="text-xs text-tertiary mono mt-1">in ${formatTokens(kpi.inputTokens)} · out ${formatTokens(kpi.outputTokens)}</div>
        </div>
        <div class="surface-box flex-1">
          <div class="text-xs text-tertiary">Spesa Stimata</div>
          <div class="font-semibold text-lg text-primary mono mt-1">${formatEurCost(kpi.estimatedCostEur)}</div>
          <div class="text-xs text-tertiary mt-1">${kpi.pricedCalls}/${kpi.totalCalls} modelli quotati</div>
        </div>
      </div>

      <div class="form-row mb-3">
        <div class="form-group flex-1 mb-0">
          <label class="form-label" for="tr-filter-status">Stato</label>
          <select id="tr-filter-status" class="form-select">
            <option value="all" ${state.status === 'all' ? 'selected' : ''}>Tutti</option>
            <option value="error" ${state.status === 'error' ? 'selected' : ''}>Solo errori</option>
            <option value="negative" ${state.status === 'negative' ? 'selected' : ''}>Feedback negativo (👎)</option>
          </select>
        </div>
        <div class="form-group flex-1 mb-0">
          <label class="form-label" for="tr-filter-source">Sorgente</label>
          <select id="tr-filter-source" class="form-select">
            ${Object.entries(SOURCE_LABELS).map(([k, label]) => `<option value="${k}" ${state.source === k ? 'selected' : ''}>${escapeHtml(label)}</option>`).join('')}
          </select>
        </div>
        <div class="form-group flex-1 mb-0">
          <label class="form-label" for="tr-filter-days">Periodo</label>
          <select id="tr-filter-days" class="form-select">
            <option value="1" ${state.days === 1 ? 'selected' : ''}>Ultime 24 ore</option>
            <option value="7" ${state.days === 7 ? 'selected' : ''}>Ultimi 7 giorni</option>
            <option value="30" ${state.days === 30 ? 'selected' : ''}>Ultimi 30 giorni</option>
            <option value="0" ${state.days === 0 ? 'selected' : ''}>Tutto lo storico</option>
          </select>
        </div>
      </div>

      ${state.loading ? '<div class="muted py-3">Lettura trace in corso…</div>' : state.traces.length === 0 ? `
        <div class="surface-box text-center muted py-4">
          Nessuna chiamata IA trovata per i filtri selezionati. Prova a inviare una domanda nella chat del Second Brain o premi «Verifica IA» in Impostazioni.
        </div>` : `
        <div class="trace-inspector-grid">
          <div class="trace-list-col" role="listbox" aria-label="Elenco chiamate IA">
            ${state.traces.map(t => {
              const active = selected && t.trace_id === selected.trace_id;
              const preview = String(t.user_input || t.error_message || t.source || '').slice(0, 78);
              const fbIcon = Number(t.user_feedback) === 1 ? ' 👍' : Number(t.user_feedback) === -1 ? ' 👎' : '';
              return `
                <button type="button" class="trace-list-item ${active ? 'is-active' : ''}" data-trace-select="${escapeHtml(t.trace_id)}">
                  <div class="row-between">
                    <span class="cluster-sm">
                      <span class="status-dot ${t.status === 'error' ? 'danger' : 'success'}"></span>
                      <strong class="text-xs text-primary">${escapeHtml(SOURCE_LABELS[t.source] || t.source)}${fbIcon}</strong>
                    </span>
                    <span class="text-xs text-tertiary mono">${t.latency_ms != null ? `${t.latency_ms}ms` : ''}</span>
                  </div>
                  <div class="text-xs text-secondary mt-1 truncate">${escapeHtml(preview || '—')}</div>
                  <div class="row-between mt-1">
                    <span>${tierBadgeHtml(t.router_tier)} <span class="text-xs text-tertiary mono">${escapeHtml(t.model || t.provider || '')}</span></span>
                    <span class="text-xs text-tertiary mono">${formatEurCost(t.estimated_cost_eur)}</span>
                  </div>
                </button>`;
            }).join('')}
          </div>
          <div class="trace-detail-col">
            ${renderTraceDetail(selected)}
          </div>
        </div>`}
    `;

    bodyEl.querySelector('#tr-filter-status')?.addEventListener('change', (e) => {
      state.status = e.target.value;
      load();
    });
    bodyEl.querySelector('#tr-filter-source')?.addEventListener('change', (e) => {
      state.source = e.target.value;
      load();
    });
    bodyEl.querySelector('#tr-filter-days')?.addEventListener('change', (e) => {
      state.days = Number(e.target.value);
      load();
    });
    bodyEl.querySelectorAll('[data-trace-select]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.selectedTraceId = btn.dataset.traceSelect;
        render();
      });
    });
    bodyEl.querySelector('#trace-export-eval-btn')?.addEventListener('click', async () => {
      if (!selected) return;
      const evalObj = buildEvalCaseFromTrace(selected);
      const jsonText = JSON.stringify(evalObj, null, 2);
      const box = bodyEl.querySelector('#trace-eval-export-box');
      const textarea = bodyEl.querySelector('#trace-eval-json-textarea');
      const hint = bodyEl.querySelector('#trace-eval-copy-hint');
      if (box && textarea) {
        textarea.value = jsonText;
        box.hidden = false;
        textarea.focus();
        textarea.select();
      }
      if (navigator?.clipboard?.writeText) {
        try {
          await navigator.clipboard.writeText(jsonText);
          if (hint) hint.textContent = '✓ Copiato negli appunti';
          showToast('Caso Eval JSON copiato negli appunti.', 'success', 2600);
          return;
        } catch {
          /* fallback alla casella copiabile già visibile */
        }
      }
      if (hint) hint.textContent = 'Seleziona e copia il JSON qui sotto';
      showToast('Caso Eval JSON generato nel riquadro.', 'info', 2600);
    });
    bodyEl.querySelectorAll('[data-detail-fb]').forEach(btn => {
      btn.addEventListener('click', async () => {
        if (!selected) return;
        const val = Number(btn.dataset.detailFb);
        const nextVal = Number(selected.user_feedback) === val ? null : val;
        await submitTraceFeedback(selected.trace_id, nextVal, {
          client: getSupabase(),
          userId: cloud?.userId || null,
        });
        selected.user_feedback = nextVal;
        showToast(nextVal === 1 ? 'Feedback positivo registrato.' : nextVal === -1 ? 'Feedback negativo registrato.' : 'Feedback rimosso.', 'success', 2200);
        render();
      });
    });
  }

  wrap.querySelector('#ai-traces-refresh-btn')?.addEventListener('click', load);
  load();
}
