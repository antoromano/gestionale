// src/modules/brain-sources.js
// Scheda "Fonti" del Second Brain: elenco documenti e chat importate, importazione controllata con pausa/ripresa.

import { store } from '../services/store.js';
import { escapeHtml, formatDate } from '../utils/formatters.js';
import { showToast } from '../utils/toast.js';
import { openFormModal } from '../utils/form-modal.js';
import { RAG_DOMAINS } from '../services/rag-core.js';
import { BRAIN_DOMAINS } from '../services/brain.js';
import { parseImportFile, estimateItemCost, suggestDomain } from '../utils/chat-importer.js';
import { inspectPdfFile, MAX_OCR_PAGES } from '../utils/pdf-ocr.js';
import {
  createImportRunner, deleteDocument, reindexDocument, getDocumentRawContent, getDocumentChunks,
} from '../services/brain-docs.js';
import { icon } from '../utils/icons.js';

const PROVIDER_META = {
  chatgpt: { label: 'ChatGPT', icon: '💬' },
  claude: { label: 'Claude', icon: '💬' },
  gemini: { label: 'Gemini', icon: '💬' },
  pdf: { label: 'PDF', icon: '📕' },
  markdown: { label: 'Markdown', icon: '📝' },
  text: { label: 'Testo', icon: '📄' },
  manual: { label: 'Incollato', icon: '📋' },
};

const domainLabel = (d) => {
  const m = RAG_DOMAINS[d] || BRAIN_DOMAINS[d];
  return m ? `${m.icon} ${m.label}` : d;
};
const eur = (v) => (v < 0.01 ? 'meno di 1 centesimo' : `circa ${v.toLocaleString('it-IT', { style: 'currency', currency: 'EUR' })}`);
const thousands = (n) => Math.round(n).toLocaleString('it-IT');

let searchText = '';

export function mountBrainSources(root, router, rerender) {
  if (!root) return;
  const refresh = () => (rerender ? rerender() : mountBrainSources(root, router, rerender));
  const docs = store.getAll('brain_documents')
    .filter(d => !searchText || `${d.title} ${d.summary || ''}`.toLowerCase().includes(searchText.toLowerCase()))
    .sort((a, b) => String(b.original_date || b.created_at || '').localeCompare(String(a.original_date || a.created_at || '')));
  const total = store.getAll('brain_documents').length;

  root.innerHTML = `
    <div class="card">
      <div class="row-between-start">
        <div class="min-w-0 flex-1">
          <div class="card-title">${icon('upload', 15)} <span>Le tue fonti</span></div>
          <div class="muted mt-1">
            Carica le vecchie chat con ChatGPT, Claude o Gemini, oppure PDF e file di testo. Li divido in pezzi che poi
            ritrovo quando fai una domanda, e ne ricavo i fatti su di te (solo da quello che hai scritto tu).
          </div>
        </div>
        <div class="cluster-sm">
          <button type="button" id="src-upload-btn" class="btn btn-primary">${icon('upload', 14)} <span>Carica file</span></button>
          <button type="button" id="src-paste-btn" class="btn btn-secondary">Incolla un testo</button>
          <input type="file" id="src-file-input" accept=".json,.md,.markdown,.txt,.pdf,application/json,application/pdf,text/plain,text/markdown" multiple hidden />
        </div>
      </div>
      <details class="ai-options mt-3 mb-0">
        <summary>Come scarico le mie chat?</summary>
        <div class="ai-options-body-stack text-base text-secondary">
          <strong>ChatGPT</strong>: Impostazioni → Controllo dei dati → Esporta dati. Arriva una email con un file .zip: dentro c'è <code class="code-inline">conversations.json</code>.<br />
          <strong>Claude</strong>: Impostazioni → Privacy → Esporta dati. Anche qui arriva un .zip con <code class="code-inline">conversations.json</code>.<br />
          <strong>Gemini</strong>: da Google Takeout scegli "Le mie attività" → Gemini, in formato JSON. Google non raggruppa le domande in chat: le raggruppo io per giorno.<br />
          Apri lo .zip sul computer e carica qui il file <code class="code-inline">.json</code>. Poi scegli tu quali chat importare: non parte nulla senza la tua conferma.
        </div>
      </details>
    </div>

    ${total > 0 ? `
      <div class="card filter-bar-card">
        <input type="search" id="src-search" class="form-input max-w-search" placeholder="Cerca tra le fonti per titolo…" value="${escapeHtml(searchText)}" aria-label="Cerca fonti" />
      </div>` : ''}

    ${docs.length === 0 ? `
      <div class="card empty-state">
        ${total === 0 ? 'Non hai ancora importato nulla. Inizia con una o due chat per vedere come funziona.' : 'Nessuna fonte con questo titolo.'}
      </div>
    ` : `
      <div class="stack-sm">
        ${docs.map(d => {
          const p = PROVIDER_META[d.source_provider] || PROVIDER_META.manual;
          return `
            <div class="card card-compact card-mb-0">
              <div class="row-between-start">
                <div class="min-w-0 flex-1">
                  <div class="font-semibold text-md text-primary">${p.icon} ${escapeHtml(d.title)}</div>
                  ${d.summary ? `<div class="muted mt-1">${escapeHtml(d.summary)}</div>` : ''}
                  <div class="cluster-xs mt-2">
                    <span class="badge badge-gray">${p.label}</span>
                    <span class="badge badge-blue">${escapeHtml(domainLabel(d.domain))}</span>
                    ${d.original_date ? `<span class="badge badge-gray mono" title="Data originale della chat o del documento">del ${formatDate(d.original_date)}</span>` : '<span class="badge badge-yellow" title="Senza data: i fatti ricavati valgono da oggi">senza data</span>'}
                    <span class="badge badge-gray mono">${d.chunk_count || 0} pezzi</span>
                    <span class="badge ${d.facts_extracted_count ? 'badge-green' : 'badge-gray'} mono">${d.facts_extracted_count || 0} fatti</span>
                    ${d.embedding_source === 'local' ? '<span class="badge badge-yellow" title="Trovabile solo per parole esatte: re-indicizza quando l\'IA è disponibile">solo parole</span>' : ''}
                  </div>
                </div>
                <div class="row-actions">
                  <button type="button" class="btn btn-sm btn-secondary src-preview-btn" data-id="${d.id}" title="Leggi il testo originale e i pezzi">Anteprima</button>
                  <button type="button" class="btn btn-sm btn-secondary btn-icon src-edit-btn" data-id="${d.id}" title="Cambia titolo o ambito" aria-label="Modifica">${icon('edit', 13)}</button>
                  <button type="button" class="btn btn-sm btn-secondary src-reindex-btn" data-id="${d.id}" title="Ricostruisce i pezzi dal testo originale">Re-indicizza</button>
                  <button type="button" class="btn btn-sm btn-danger btn-icon src-delete-btn" data-id="${d.id}" title="Elimina documento, pezzi e fatti ricavati" aria-label="Elimina">${icon('trash', 13)}</button>
                </div>
              </div>
            </div>`;
        }).join('')}
      </div>
    `}
  `;

  const fileInput = root.querySelector('#src-file-input');
  root.querySelector('#src-upload-btn').addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', async () => {
    const files = [...fileInput.files];
    fileInput.value = '';
    if (files.length === 0) return;
    const pending = showToast('Leggo i file…', 'info', 60000);
    try {
      const { items, warnings } = await readFiles(files);
      pending?.remove?.();
      if (items.length === 0) {
        showToast(warnings[0] || 'Nei file non ho trovato testo da importare.', 'error', 7000);
        return;
      }
      openImportModal({ items, warnings, onDone: refresh });
    } catch (err) {
      pending?.remove?.();
      showToast(`Non riesco a leggere il file: ${err.message}`, 'error', 7000);
    }
  });

  root.querySelector('#src-paste-btn').addEventListener('click', () => {
    openFormModal({
      title: 'Incolla un testo',
      intro: 'Incolla una conversazione, un appunto lungo o il testo di un documento. Nel passo successivo scegli l\'ambito e vedi il costo stimato.',
      large: true,
      fields: [
        { id: 'title', label: 'Titolo', required: true, placeholder: 'es. Chat sulla dieta di marzo' },
        { id: 'text', label: 'Testo', type: 'textarea', rows: 12, required: true },
        { id: 'date', label: 'Data a cui risale (facoltativa)', type: 'date', hint: 'Serve a non far scavalcare informazioni più recenti da un testo vecchio.' },
      ],
      submitLabel: 'Continua',
      onSubmit: (v) => {
        if (v.text.trim().length < 20) throw new Error('Il testo è troppo corto.');
        const item = { provider: 'manual', external_id: '', title: v.title.trim(), date: v.date ? new Date(`${v.date}T12:00:00`).toISOString() : null, text: v.text.trim() };
        setTimeout(() => openImportModal({ items: [item], warnings: [], onDone: refresh, preselect: true }), 0);
      },
    });
  });

  root.querySelector('#src-search')?.addEventListener('input', (e) => {
    searchText = e.target.value;
    const pos = e.target.selectionStart;
    refresh();
    const again = document.querySelector('#src-search');
    again?.focus();
    try { again?.setSelectionRange(pos, pos); } catch (_) { /* ignore */ }
  });

  root.querySelectorAll('.src-preview-btn').forEach(btn => btn.addEventListener('click', () => openDocumentPreview(btn.dataset.id)));

  root.querySelectorAll('.src-edit-btn').forEach(btn => btn.addEventListener('click', () => {
    const d = store.getById('brain_documents', btn.dataset.id);
    if (!d) return;
    openFormModal({
      title: 'Modifica fonte',
      fields: [
        { id: 'title', label: 'Titolo', value: d.title, required: true },
        { id: 'domain', label: 'Ambito', type: 'select', value: d.domain, options: Object.keys(RAG_DOMAINS).map(k => ({ value: k, label: domainLabel(k) })) },
      ],
      onSubmit: (v) => {
        store.update('brain_documents', d.id, { title: v.title.trim(), domain: v.domain });
        refresh();
      },
    });
  }));

  root.querySelectorAll('.src-reindex-btn').forEach(btn => btn.addEventListener('click', async () => {
    const d = store.getById('brain_documents', btn.dataset.id);
    if (!d || !confirm(`Re-indicizzare "${d.title}"? Ricostruisco i pezzi dal testo originale (costa pochi centesimi). I fatti non cambiano.`)) return;
    btn.disabled = true;
    const original = btn.textContent;
    try {
      const res = await reindexDocument(d.id, { onStage: (s) => { btn.textContent = `${s}…`; } });
      showToast(`Re-indicizzato: ${res.chunks} pezzi.`, 'success');
      refresh();
    } catch (err) {
      btn.disabled = false;
      btn.textContent = original;
      showToast(`Re-indicizzazione non riuscita: ${err.message}`, 'error', 8000);
    }
  }));

  root.querySelectorAll('.src-delete-btn').forEach(btn => btn.addEventListener('click', async () => {
    const d = store.getById('brain_documents', btn.dataset.id);
    if (!d) return;
    const facts = store.getAll('brain_facts', true).filter(f => f.source_document_id === d.id).length;
    if (!confirm(`Eliminare "${d.title}"?\n\nSpariscono il documento, i suoi ${d.chunk_count || 0} pezzi${facts ? ` e i ${facts} fatti ricavati da qui` : ''}. Non si può annullare.`)) return;
    btn.disabled = true;
    try {
      await deleteDocument(d.id);
      showToast('Fonte eliminata.', 'success');
      refresh();
    } catch (err) {
      btn.disabled = false;
      showToast(`Eliminazione non riuscita: ${err.message}`, 'error', 8000);
    }
  }));
}

export async function importArchiveFiles(files = [], { onDone = null } = {}) {
  const list = [...(files || [])].filter(Boolean);
  if (list.length === 0) return;
  const pending = showToast('Leggo i file…', 'info', 60000);
  try {
    const { items, warnings } = await readFiles(list);
    pending?.remove?.();
    if (items.length === 0) {
      showToast(warnings[0] || 'Nei file non ho trovato testo da importare.', 'error', 7000);
      return;
    }
    openImportModal({ items, warnings, onDone });
  } catch (err) {
    pending?.remove?.();
    showToast(`Non riesco a leggere il file: ${err.message}`, 'error', 7000);
  }
}

async function readFiles(files) {
  const items = [];
  const warnings = [];
  for (const file of files) {
    const lower = file.name.toLowerCase();
    if (lower.endsWith('.zip')) {
      warnings.push(`"${file.name}" è un archivio .zip: aprilo sul computer e carica il file conversations.json che c'è dentro.`);
      continue;
    }
    if (lower.endsWith('.pdf')) {
      const info = await inspectPdfFile(file);
      const title = file.name.replace(/\.pdf$/i, '');
      const date = new Date(file.lastModified).toISOString();
      if (info.isScanned) {
        if (info.ocrPages <= 0) {
          warnings.push(`"${file.name}" non contiene pagine leggibili.`);
          continue;
        }
        warnings.push(
          `PDF scansionato: estraggo il testo con IA Vision (~${info.ocrPages} ${info.ocrPages === 1 ? 'pagina' : 'pagine'}${info.truncated ? ` su ${info.numPages}, max ${MAX_OCR_PAGES}` : ''}) — "${file.name}".`,
        );
        items.push({
          provider: 'pdf',
          external_id: '',
          title,
          date,
          text: '',
          needsOcr: true,
          ocrPages: info.ocrPages,
          numPages: info.numPages,
          pdfFile: file,
        });
        continue;
      }
      items.push({ provider: 'pdf', external_id: '', title, date, text: info.text });
      continue;
    }
    const parsed = parseImportFile(file.name, await file.text(), { lastModified: file.lastModified });
    items.push(...parsed.items);
    warnings.push(...parsed.warnings);
  }
  return { items, warnings };
}

function estimateImportRowCost(item) {
  if (item?.needsOcr) {
    const pages = Math.max(1, Number(item.ocrPages) || 1);
    return { chunks: pages, tokens: pages * 1400, eur: pages * 0.002 };
  }
  return estimateItemCost(item);
}

function openImportModal({ items, warnings = [], onDone, preselect = false }) {
  const rows = items.map((item, i) => ({ i, item, selected: preselect || items.length === 1, domain: suggestDomain(item), cost: estimateImportRowCost(item) }));
  rows.sort((a, b) => String(b.item.date || '').localeCompare(String(a.item.date || '')));
  let filter = '';
  let runner = null;

  const wrap = document.createElement('div');
  wrap.innerHTML = `
    <div class="modal-overlay">
      <div class="modal-dialog modal-lg">
        <div class="modal-header">
          <div class="modal-title">Importa nel Second Brain</div>
          <button type="button" class="btn btn-sm btn-secondary btn-icon" data-im="close" aria-label="Chiudi">${icon('close', 14)}</button>
        </div>
        <div class="modal-body" data-im="body"></div>
        <div class="modal-footer modal-footer-split" data-im="footer"></div>
      </div>
    </div>`;
  document.body.appendChild(wrap);
  const body = wrap.querySelector('[data-im="body"]');
  const footer = wrap.querySelector('[data-im="footer"]');

  const close = () => {
    if (runner && runner.state.status === 'running' && !confirm('L\'importazione è in corso. Chiudendo si ferma dopo l\'elemento attuale: quello che è già stato importato resta. Chiudo?')) return;
    runner?.pause();
    wrap.remove();
    onDone?.();
  };
  wrap.querySelector('[data-im="close"]').addEventListener('click', close);

  const selected = () => rows.filter(r => r.selected);
  const visible = () => rows.filter(r => !filter || `${r.item.title}`.toLowerCase().includes(filter.toLowerCase()));

  function paintSummary() {
    const sel = selected();
    const tokens = sel.reduce((n, r) => n + r.cost.tokens, 0);
    const cost = sel.reduce((n, r) => n + r.cost.eur, 0);
    const chunks = sel.reduce((n, r) => n + r.cost.chunks, 0);
    footer.querySelector('[data-im="summary"]').innerHTML = sel.length === 0
      ? 'Nessun elemento selezionato.'
      : `<strong class="mono">${sel.length}</strong> ${sel.length === 1 ? 'selezionato' : 'selezionati'} · <span class="mono">${thousands(chunks)}</span> pezzi · ~<span class="mono">${thousands(tokens)}</span> token · costo stimato: <strong>${eur(cost)}</strong>`;
    footer.querySelector('[data-im="start"]').disabled = sel.length === 0;
  }

  function paintSelection() {
    const list = visible();
    body.innerHTML = `
      ${warnings.map(w => `<div class="notice warn">${escapeHtml(w)}</div>`).join('')}
      <p class="muted mb-3">
        Scegli cosa importare e controlla l'ambito. Per ogni elemento l'IA legge <strong>solo i tuoi messaggi</strong> per ricavare i fatti su di te;
        il testo (comprese le risposte utili dell'assistente) viene conservato e diviso in pezzi.
      </p>
      ${rows.length > 1 ? `
        <div class="row-center mb-3">
          <input type="search" class="form-input max-w-search" data-im="filter" placeholder="Filtra per titolo…" value="${escapeHtml(filter)}" />
          <button type="button" class="btn btn-sm btn-secondary" data-im="all">Seleziona quelle in elenco</button>
          <button type="button" class="btn btn-sm btn-secondary" data-im="none">Deseleziona tutto</button>
          <span class="muted mono">${list.length} di ${rows.length}</span>
        </div>` : ''}
      <div class="stack-xs">
        ${list.map(r => `
          <div class="list-row">
            <div class="cluster-md min-w-0 flex-1">
              <input type="checkbox" data-im-check="${r.i}" ${r.selected ? 'checked' : ''} aria-label="Seleziona ${escapeHtml(r.item.title)}" />
              <div class="min-w-0 flex-1">
                <div class="font-semibold text-base text-primary">${escapeHtml(r.item.title)}</div>
                <div class="text-xs text-tertiary mt-1">
                  ${(PROVIDER_META[r.item.provider] || PROVIDER_META.manual).label}
                  ${r.item.date ? ` · ${formatDate(r.item.date)}` : ' · senza data'}
                  ${Array.isArray(r.item.messages) ? ` · ${r.item.messages.length} messaggi` : ''}
                  · <span class="mono">${r.cost.chunks}</span> pezzi · ~<span class="mono">${thousands(r.cost.tokens)}</span> token
                </div>
                ${r.item.needsOcr ? `<div class="mt-1"><span class="badge badge-yellow">🔍 PDF scansionato: estraggo il testo con IA Vision (~${r.item.ocrPages} ${r.item.ocrPages === 1 ? 'pagina' : 'pagine'})</span></div>` : ''}
              </div>
            </div>
            <select class="form-select w-auto" data-im-domain="${r.i}" aria-label="Ambito">
              ${Object.keys(RAG_DOMAINS).map(k => `<option value="${k}" ${r.domain === k ? 'selected' : ''}>${escapeHtml(domainLabel(k))}</option>`).join('')}
            </select>
          </div>`).join('')}
      </div>`;

    footer.innerHTML = `
      <div data-im="summary" class="muted"></div>
      <div class="cluster-sm">
        <button type="button" class="btn btn-secondary" data-im="cancel">Annulla</button>
        <button type="button" class="btn btn-primary" data-im="start">Avvia importazione</button>
      </div>`;
    paintSummary();

    body.querySelector('[data-im="filter"]')?.addEventListener('input', (e) => {
      filter = e.target.value;
      const pos = e.target.selectionStart;
      paintSelection();
      const again = body.querySelector('[data-im="filter"]');
      again?.focus();
      try { again?.setSelectionRange(pos, pos); } catch (_) { /* ignore */ }
    });
    body.querySelector('[data-im="all"]')?.addEventListener('click', () => { for (const r of visible()) r.selected = true; paintSelection(); });
    body.querySelector('[data-im="none"]')?.addEventListener('click', () => { for (const r of rows) r.selected = false; paintSelection(); });
    body.querySelectorAll('[data-im-check]').forEach(cb => cb.addEventListener('change', () => {
      rows.find(r => r.i === Number(cb.dataset.imCheck)).selected = cb.checked;
      paintSummary();
    }));
    body.querySelectorAll('[data-im-domain]').forEach(sel => sel.addEventListener('change', () => {
      rows.find(r => r.i === Number(sel.dataset.imDomain)).domain = sel.value;
    }));
    footer.querySelector('[data-im="cancel"]').addEventListener('click', close);
    footer.querySelector('[data-im="start"]').addEventListener('click', startImport);
  }

  function startImport() {
    const jobs = selected().map(r => ({ item: r.item, domain: r.domain }));
    if (jobs.length === 0) return;
    runner = createImportRunner(jobs, { onUpdate: paintProgress });
    runner.start();
  }

  function paintProgress(s) {
    const finished = s.done + s.failed;
    const pct = Math.round((finished / s.total) * 100);
    const facts = s.jobs.reduce((n, j) => n + (j.result ? j.result.facts.created + j.result.facts.updated + j.result.facts.historical : 0), 0);
    const statusLabel = { pending: 'In coda', running: 'In corso', done: 'Completato', failed: 'Errore' };
    body.innerHTML = `
      <div class="mb-3">
        <div class="row-between text-base mb-2">
          <strong>${s.status === 'done' ? 'Importazione terminata' : s.status === 'paused' ? 'In pausa' : `Sto importando: ${escapeHtml(s.jobs[s.current]?.title || '')}`}</strong>
          <span class="mono">${finished} di ${s.total}</span>
        </div>
        <div role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100" class="progress-track">
          <div class="progress-fill" data-im-progress-fill></div>
        </div>
        <div class="muted mt-2">
          ${s.status === 'running' && s.stage ? `${escapeHtml(s.stage)}… ` : ''}Si elabora un elemento alla volta: puoi mettere in pausa e riprendere senza perdere quello già fatto.
        </div>
      </div>
      ${s.status === 'done' ? `<div class="notice ${s.failed ? 'warn' : 'ok'}">${s.done} importati${s.failed ? `, ${s.failed} non riusciti (puoi riprovare)` : ''}. Fatti salvati: ${facts}.</div>` : ''}
      <div class="stack-xs">
        ${s.jobs.map(j => `
          <div class="surface-box-white text-base">
            <div class="row-between">
              <div class="cluster-sm">
                <span class="badge ${j.status === 'done' ? 'badge-green' : j.status === 'failed' ? 'badge-red' : j.status === 'running' ? 'badge-blue' : 'badge-gray'} badge-sm">${statusLabel[j.status]}</span>
                <span>${escapeHtml(j.title)}</span>
              </div>
              ${j.result ? `<span class="muted mono">${j.result.chunks} pezzi · ${j.result.facts.created + j.result.facts.updated} fatti${j.result.facts.historical ? ` · ${j.result.facts.historical} nello storico` : ''}${j.result.facts.discarded ? ` · ${j.result.facts.discarded} scartati` : ''}</span>` : ''}
            </div>
            ${j.status === 'failed' ? `<div class="text-danger text-sm mt-1">${escapeHtml(j.error || 'errore')}</div>` : ''}
          </div>`).join('')}
      </div>`;

    const fill = body.querySelector('[data-im-progress-fill]');
    if (fill) fill.style.width = `${pct}%`;

    footer.innerHTML = `
      <div class="muted">${s.failed ? `${s.failed} non riusciti` : ''}</div>
      <div class="cluster-sm">
        ${s.status === 'running' ? '<button type="button" class="btn btn-secondary" data-im="pause">Pausa</button>' : ''}
        ${s.status === 'paused' ? '<button type="button" class="btn btn-primary" data-im="resume">Riprendi</button>' : ''}
        ${s.status === 'done' && s.failed ? '<button type="button" class="btn btn-secondary" data-im="resume">Riprova i non riusciti</button>' : ''}
        ${s.status !== 'running' ? '<button type="button" class="btn btn-primary" data-im="finish">Chiudi</button>' : ''}
      </div>`;
    footer.querySelector('[data-im="pause"]')?.addEventListener('click', (e) => {
      e.currentTarget.disabled = true;
      e.currentTarget.textContent = 'Mi fermo dopo questo…';
      runner.pause();
    });
    footer.querySelector('[data-im="resume"]')?.addEventListener('click', () => runner.resume());
    footer.querySelector('[data-im="finish"]')?.addEventListener('click', close);
  }

  paintSelection();
}

export async function openDocumentPreview(documentId, { highlightChunk = null } = {}) {
  const doc = store.getById('brain_documents', documentId);
  if (!doc) {
    showToast('Questa fonte non esiste più.', 'error');
    return;
  }
  const wrap = document.createElement('div');
  wrap.innerHTML = `
    <div class="modal-overlay" id="doc-preview-overlay">
      <div class="modal-dialog modal-lg">
        <div class="modal-header">
          <div>
            <div class="modal-title">${escapeHtml(doc.title)}</div>
            <div class="modal-subtitle">${(PROVIDER_META[doc.source_provider] || PROVIDER_META.manual).label}${doc.original_date ? ` · ${formatDate(doc.original_date)}` : ''} · <span class="mono">${doc.chunk_count || 0}</span> pezzi</div>
          </div>
          <button type="button" class="btn btn-sm btn-secondary btn-icon" data-pv="close" aria-label="Chiudi">${icon('close', 14)}</button>
        </div>
        <div class="modal-body" data-pv="body"><div class="muted">Carico il testo…</div></div>
        <div class="modal-footer"><button type="button" class="btn btn-secondary" data-pv="close">Chiudi</button></div>
      </div>
    </div>`;
  document.body.appendChild(wrap);

  const overlay = wrap.querySelector('#doc-preview-overlay');
  const close = () => wrap.remove();
  wrap.querySelectorAll('[data-pv="close"]').forEach(b => b.addEventListener('click', close));

  let downOnBackdrop = false;
  overlay.addEventListener('mousedown', (e) => { downOnBackdrop = (e.target === overlay); });
  overlay.addEventListener('mouseup', (e) => {
    if (downOnBackdrop && e.target === overlay) close();
    downOnBackdrop = false;
  });

  const body = wrap.querySelector('[data-pv="body"]');
  try {
    const [raw, chunks] = await Promise.all([getDocumentRawContent(documentId), getDocumentChunks(documentId)]);
    const showChunks = highlightChunk !== null;
    body.innerHTML = `
      <div class="segmented-tabs mb-3">
        <button type="button" class="segmented-tab-btn ${showChunks ? '' : 'active'}" data-pv-tab="raw">Testo originale</button>
        <button type="button" class="segmented-tab-btn ${showChunks ? 'active' : ''}" data-pv-tab="chunks">Pezzi (<span class="mono">${chunks.length}</span>)</button>
      </div>
      <div data-pv-pane="raw" class="pre-wrap text-base text-primary" ${showChunks ? 'hidden' : ''}>${escapeHtml(raw || '(testo non disponibile)')}</div>
      <div data-pv-pane="chunks" ${showChunks ? '' : 'hidden'}>
        ${chunks.map(c => `
          <div data-pv-chunk="${c.chunk_index}" class="chunk-card ${c.chunk_index === highlightChunk ? 'is-highlighted' : ''}">
            <div class="text-xs text-tertiary mono mb-2">Pezzo #${(c.chunk_index || 0) + 1}${c.chunk_index === highlightChunk ? ' — usato nella risposta' : ''}</div>
            <div class="pre-wrap text-base text-primary">${escapeHtml(c.content)}</div>
          </div>`).join('') || '<div class="muted">Nessun pezzo.</div>'}
      </div>`;
    body.querySelectorAll('[data-pv-tab]').forEach(tab => tab.addEventListener('click', () => {
      body.querySelectorAll('[data-pv-tab]').forEach(t => t.classList.toggle('active', t === tab));
      body.querySelectorAll('[data-pv-pane]').forEach(p => { p.hidden = p.dataset.pvPane !== tab.dataset.pvTab; });
    }));
    body.querySelector(`[data-pv-chunk="${highlightChunk}"]`)?.scrollIntoView({ block: 'center' });
  } catch (err) {
    body.innerHTML = `<div class="notice err">Non riesco a leggere il testo: ${escapeHtml(err.message)}</div>`;
  }
}
