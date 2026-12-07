// src/modules/ai-assistant.js
// macOS Inspector Panel Non-Bloccante (460px / espandibile a 720px):
// Input multimodale (Testo, Foto, Audio), Riconoscimento intelligente, Disambiguazione, Avvocato del Diavolo e Conferma.

import { store } from '../services/store.js';
import { processAiPrompt, processNoteQueueBatch, selectAiProfile, AI_PROFILES } from '../services/ai.js';
import { enqueueBatchResultToWaiting } from '../services/waiting.js';
import { ingestKnowledge, BRAIN_DOMAINS } from '../services/brain.js';
import { formatCurrency, escapeHtml } from '../utils/formatters.js';
import { parseWorkoutNotation } from '../utils/body-parser.js';
import { renderNoteQueueBox } from './note-queue-ui.js';
import { showToast } from '../utils/toast.js';
import { icon } from '../utils/icons.js';
import { EXPENSE_CATEGORIES, INCOME_CATEGORIES, TRADING_PLATFORMS } from '../services/finances.js';

const DEVIL_PREF_KEY = 'gestionale_ai_devils_advocate_v1';
const DRAWER_WIDE_KEY = 'gestionale_ai_drawer_wide_v1';

function readBoolPref(key, fallback = false) {
  try {
    const v = localStorage.getItem(key);
    return v === null ? fallback : v === '1';
  } catch {
    return fallback;
  }
}

function writeBoolPref(key, on) {
  try {
    localStorage.setItem(key, on ? '1' : '0');
  } catch {
    /* preferenza non persistita */
  }
}

const SOURCE_LABELS = {
  edge_function: 'Edge Function Supabase',
  gemini_direct: 'Gemini',
  local_heuristic: 'motore locale (0 token)',
};

let activeCleanup = null;

function syncToolbarInspectorBtn(isOpen) {
  const btn = document.getElementById('top-ai-inspector-btn');
  if (btn) {
    btn.classList.toggle('is-active', isOpen);
    btn.setAttribute('aria-pressed', String(isOpen));
  }
}

export function closeAiModal() {
  if (typeof activeCleanup === 'function') {
    activeCleanup();
    activeCleanup = null;
  } else {
    document.getElementById('ai-assistant-overlay')?.parentElement?.remove();
    syncToolbarInspectorBtn(false);
  }
}

export function toggleAiModal(options = {}) {
  if (document.getElementById('ai-assistant-overlay')) {
    closeAiModal();
    return false;
  }
  openAiModal(options);
  return true;
}

export function openAiModal(options = {}) {
  const { preselectedClientId = null, onSaved = null, autoProcessQueue = false, initialText = '', autoRun = false } = options;

  // Evita la sovrapposizione di più istanze dell'Inspector: se già aperto e senza opzioni speciali, porta focus
  const existingOverlay = document.getElementById('ai-assistant-overlay');
  if (existingOverlay && !autoProcessQueue && !preselectedClientId && !initialText) {
    existingOverlay.querySelector('#ai-text-input')?.focus();
    return;
  }
  if (existingOverlay) {
    closeAiModal();
  }

  const activeModule = options.activeModule || (typeof window !== 'undefined' ? window.appRouter?.currentRoute : null) || null;
  const clients = store.getAll('clients');
  let devilsMode = readBoolPref(DEVIL_PREF_KEY, false);
  let isWide = readBoolPref(DRAWER_WIDE_KEY, false);
  let batchContext = null;

  const preselectedClient = preselectedClientId ? store.getById('clients', preselectedClientId) : null;
  const preselectedName = preselectedClient
    ? (preselectedClient.company_name || `${preselectedClient.first_name} ${preselectedClient.last_name}`)
    : '';

  const modalHtml = `
    <div class="modal-overlay ai-drawer-mode ${isWide ? 'ai-drawer-wide' : ''}" id="ai-assistant-overlay" role="complementary" aria-label="Inspector Assistente AI">
      <div class="modal-dialog modal-lg">
        <div class="modal-header ai-modal-header">
          <div class="ai-header-title">
            <div class="ai-inspector-glyph" aria-hidden="true">${icon('sparkles', 15)}</div>
            <div class="min-w-0">
              <div class="cluster-sm">
                <div class="modal-title">Inspector AI</div>
                ${activeModule ? `<span class="ai-context-pill" title="Vista attiva">${escapeHtml(activeModule)}</span>` : ''}
              </div>
              <div id="ai-modal-subtitle">
                ${preselectedName ? `Cliente: <strong>${escapeHtml(preselectedName)}</strong>` : 'Smista impegni, spese, allenamenti o note'}
              </div>
            </div>
          </div>

          <div class="persona-toggle" role="group" aria-label="Modalità Assistente">
            <button type="button" class="persona-btn" data-persona="constructive" aria-pressed="${!devilsMode}">Costruttivo</button>
            <button type="button" class="persona-btn devil" data-persona="devil" aria-pressed="${devilsMode}" title="Stress-test su margini, preventivi e carichi">Avvocato</button>
          </div>

          <div class="ai-header-controls">
            <button type="button" class="toolbar-icon-btn" id="ai-toggle-width-btn" title="Espandi o riduci larghezza Inspector (460px / 720px)" aria-label="Espandi o riduci larghezza pannello">
              ${icon('sliders', 14)}
            </button>
            <button type="button" class="toolbar-icon-btn" id="close-ai-modal-btn" title="Chiudi Inspector (⌘J / Esc)" aria-label="Chiudi">
              ${icon('close', 15)}
            </button>
          </div>
        </div>

        <div class="modal-body">
          <!-- 1. AREA INPUT RICHIESTA -->
          <div id="ai-input-section">
            <div id="ai-persona-banner"></div>
            <div id="ai-queue-host"></div>

            <div class="form-group">
              <div class="row-between mb-2">
                <label class="form-label mb-0" for="ai-text-input">Cosa vuoi registrare o analizzare?</label>
                <span class="text-xs text-tertiary mono">⌘↵ elabora</span>
              </div>
              <textarea
                id="ai-text-input"
                class="form-textarea"
                rows="4"
                placeholder="Es: Lavoro con Marco di TechCorp, sito www.techcorp.it, repo antoromano/techcorp-web, stack Next.js e Supabase, canone 300€/mese. Deploy mercoledì alle 15…"
              ></textarea>
            </div>

            <!-- Controlli Multimodali (Audio Vocale & Foto) -->
            <div class="ai-multimodal-bar">
              <div class="cluster-sm">
                <button type="button" id="ai-mic-record-btn" class="btn btn-sm btn-secondary">
                  ${icon('mic', 13)} <span id="mic-btn-label">Nota vocale</span>
                </button>
                <span id="mic-timer" class="mono ai-mic-timer" hidden>00:00 ●</span>
                <audio id="audio-preview-player" class="ai-audio-preview" controls hidden></audio>
              </div>

              <div class="cluster-sm">
                <label class="btn btn-sm btn-secondary mb-0">
                  ${icon('upload', 13)} <span>Foto / Ricevuta</span>
                  <input type="file" id="ai-photo-input" accept="image/*" hidden />
                </label>
                <div id="photo-preview-name" class="ai-photo-name"></div>
              </div>
            </div>

            <details class="ai-options">
              <summary>Opzioni Second Brain</summary>
              <div class="ai-options-body">
                <label class="checkbox-label">
                  <input type="checkbox" id="ai-save-to-brain" checked />
                  <span>Memorizza anche i fatti nel Second Brain</span>
                </label>
                <select id="ai-brain-domain" class="form-select max-w-narrow" aria-label="Area del Second Brain">
                  ${Object.entries(BRAIN_DOMAINS).map(([k, v]) => `
                    <option value="${k}" ${(preselectedClientId && k === 'client') ? 'selected' : ''}>${v.icon} ${v.label}</option>
                  `).join('')}
                </select>
              </div>
            </details>

            <div class="row-end">
              <button type="button" id="ai-process-btn" class="btn btn-ai btn-lg">
                ${icon('sparkles', 14)} <span>Elabora</span>
              </button>
            </div>
          </div>

          <!-- 2. STATO CARICAMENTO (Skeleton Shimmer) -->
          <div id="ai-loading-section" class="stack-md" hidden>
            <div class="cluster-md">
              <div class="ai-inspector-glyph">${icon('sparkles', 15)}</div>
              <div>
                <div id="ai-loading-title" class="font-semibold text-base text-primary">Analisi in corso…</div>
                <div id="ai-loading-detail" class="text-sm text-tertiary">Estrazione to-do, appuntamenti e corrispondenze clienti</div>
              </div>
            </div>
            <div class="surface-box stack-sm">
              <div class="skeleton skeleton-line medium"></div>
              <div class="skeleton skeleton-line short"></div>
              <div class="skeleton skeleton-card"></div>
              <div class="skeleton skeleton-card"></div>
            </div>
          </div>

          <!-- 3. AREA ANTEPRIMA PROPOSTE & CONFERMA -->
          <div id="ai-results-section" hidden>
            <div class="callout-box callout-info mb-4">
              <div class="font-semibold text-base" id="ai-summary-text"></div>
              <div class="text-xs mt-1" id="ai-summary-hint">
                Controlla o modifica le proposte prima di salvare. Nessun record verrà creato senza la tua conferma.
              </div>
            </div>

            <div id="ai-engine-banner"></div>
            <div id="ai-batch-banner" hidden></div>
            <div id="ai-critique-section" hidden></div>
            <div id="ai-brain-context-box" class="callout-box callout-ai mb-4 text-xs" hidden></div>

            <!-- Proposte Nuovi Clienti -->
            <div id="ai-clients-section" class="ai-proposal-section" hidden>
              <div class="ai-proposal-heading">
                ${icon('clients', 14)} <span>Nuovi Clienti Rilevati</span>
                <span id="ai-clients-count" class="badge badge-green mono">0</span>
              </div>
              <div id="ai-clients-container" class="stack-sm"></div>
            </div>

            <!-- Proposta Diario Body -->
            <div id="ai-body-section" class="ai-proposal-section" hidden>
              <div class="ai-proposal-heading">
                ${icon('body', 14)} <span>Diario Corpo (Biometria, Macro & Serie)</span>
                <span class="badge badge-green">Body + Brain</span>
              </div>
              <div id="ai-body-container"></div>
            </div>

            <!-- Proposte Finanze -->
            <div id="ai-finance-section" class="ai-proposal-section" hidden>
              <div class="ai-proposal-heading">
                ${icon('expenses', 14)} <span>Movimenti Finanziari</span>
                <span id="ai-finance-count" class="badge badge-green mono">0</span>
              </div>
              <div id="ai-finance-container" class="stack-sm"></div>
            </div>

            <!-- Proposte Compravendita -->
            <div id="ai-trading-section" class="ai-proposal-section" hidden>
              <div class="ai-proposal-heading">
                ${icon('catalog', 14)} <span>Articoli Compravendita</span>
                <span id="ai-trading-count" class="badge badge-blue mono">0</span>
              </div>
              <div id="ai-trading-container" class="stack-sm"></div>
            </div>

            <!-- Proposte To-do -->
            <div class="ai-proposal-section">
              <div class="ai-proposal-heading">
                ${icon('todos', 14)} <span>To-do Proposti</span>
                <span id="ai-todos-count" class="badge badge-gray mono">0</span>
              </div>
              <div id="ai-todos-container" class="stack-sm"></div>
            </div>

            <!-- Proposte Appuntamenti -->
            <div class="ai-proposal-section mb-0">
              <div class="ai-proposal-heading">
                ${icon('calendar', 14)} <span>Eventi, Rilasci & Scadenze</span>
                <span id="ai-appts-count" class="badge badge-gray mono">0</span>
              </div>
              <div id="ai-appts-container" class="stack-sm"></div>
            </div>
          </div>
        </div>

        <div class="modal-footer" id="ai-footer-section">
          <button type="button" class="btn btn-secondary" id="ai-cancel-btn">Chiudi</button>
          <button type="button" class="btn btn-secondary" id="ai-retry-btn" hidden>Indietro</button>
          <button type="button" class="btn btn-secondary" id="ai-send-waiting-btn" hidden title="Salva nella coda persistente Waiting per confermare dopo">
            ${icon('clock', 14)} <span>Sposta in Waiting</span>
          </button>
          <button type="button" class="btn btn-primary" id="ai-confirm-save-btn" hidden>
            ${icon('check', 14)} <span>Conferma e Salva</span>
          </button>
        </div>
      </div>
    </div>
  `;

  const div = document.createElement('div');
  div.innerHTML = modalHtml;
  document.body.appendChild(div);
  syncToolbarInspectorBtn(true);

  const overlay = div.querySelector('#ai-assistant-overlay');
  const inputSection = div.querySelector('#ai-input-section');
  const loadingSection = div.querySelector('#ai-loading-section');
  const resultsSection = div.querySelector('#ai-results-section');
  const retryBtn = div.querySelector('#ai-retry-btn');
  const waitingBtn = div.querySelector('#ai-send-waiting-btn');
  const confirmBtn = div.querySelector('#ai-confirm-save-btn');
  const textInput = div.querySelector('#ai-text-input');
  const processBtn = div.querySelector('#ai-process-btn');

  const defaultPlaceholder = textInput?.placeholder || '';
  const defaultSubtitle = div.querySelector('#ai-modal-subtitle')?.innerHTML || '';

  function applyPersonaUi() {
    const profileId = selectAiProfile({ devilsAdvocate: devilsMode, activeModule });
    const profile = AI_PROFILES[profileId];
    div.querySelectorAll('.persona-btn').forEach(btn => {
      const active = (btn.dataset.persona === 'devil') === devilsMode;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });

    const banner = div.querySelector('#ai-persona-banner');
    if (banner) {
      banner.innerHTML = devilsMode
        ? `<div class="persona-banner devil"><span>😈</span><div><strong>Avvocato del Diavolo attivo.</strong> Stress-test su preventivi (scadenze, revisioni, buffer +25-35%), margini di compravendita (profitto orario reale vs tariffa dev) e carichi di allenamento. Non crea record.</div></div>`
        : `<div class="persona-banner"><span>${profile.icon}</span><div><strong>Profilo: ${profile.label}</strong>${activeModule ? ` · contesto “${escapeHtml(activeModule)}”` : ''}. ${profile.description}</div></div>`;
    }

    if (textInput) {
      textInput.placeholder = devilsMode
        ? 'Es: Preventivo e-commerce a 3000€ da consegnare in 10 giorni con revisioni illimitate. Conviene?'
        : defaultPlaceholder;
    }
    if (processBtn) {
      processBtn.innerHTML = devilsMode
        ? '<span>😈 Metti alla prova</span>'
        : `${icon('sparkles', 14)} <span>Elabora</span>`;
    }
    const subtitleEl = div.querySelector('#ai-modal-subtitle');
    if (subtitleEl) {
      subtitleEl.innerHTML = devilsMode ? 'Socio critico sui tuoi numeri reali' : defaultSubtitle;
    }
  }

  div.querySelectorAll('.persona-btn').forEach(btn => btn.addEventListener('click', () => {
    devilsMode = btn.dataset.persona === 'devil';
    writeBoolPref(DEVIL_PREF_KEY, devilsMode);
    applyPersonaUi();
  }));
  applyPersonaUi();

  const queueHandle = renderNoteQueueBox(div.querySelector('#ai-queue-host'), {
    startCollapsed: !autoProcessQueue && store.getQueuedNotes().length === 0,
    onProcess: () => runQueueBatch(),
  });

  // Scorciatoia ⌘Enter / Ctrl+Enter nel campo testo per elaborare subito
  textInput?.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      processBtn?.click();
    }
  });

  let currentParsedResult = null;
  let attachedImageBase64 = null;
  let attachedImageMime = null;
  let attachedAudioBase64 = null;
  let attachedAudioMime = null;

  let mediaRecorder = null;
  let activeMediaStream = null;
  let audioChunks = [];
  let isRecording = false;
  let timerInterval = null;
  let secondsRecorded = 0;

  const micBtn = div.querySelector('#ai-mic-record-btn');
  const micLabel = div.querySelector('#mic-btn-label');
  const micTimer = div.querySelector('#mic-timer');
  const audioPreview = div.querySelector('#audio-preview-player');

  const stopActiveRecording = () => {
    if (timerInterval) {
      clearInterval(timerInterval);
      timerInterval = null;
    }
    if (mediaRecorder && mediaRecorder.state !== 'inactive') {
      try { mediaRecorder.stop(); } catch { /* ignore */ }
    }
    if (activeMediaStream) {
      activeMediaStream.getTracks().forEach(t => t.stop());
      activeMediaStream = null;
    }
    isRecording = false;
  };

  micBtn.addEventListener('click', async () => {
    if (!isRecording) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        activeMediaStream = stream;
        mediaRecorder = new MediaRecorder(stream);
        audioChunks = [];

        mediaRecorder.ondataavailable = (e) => {
          if (e.data.size > 0) audioChunks.push(e.data);
        };

        mediaRecorder.onstop = () => {
          const audioBlob = new Blob(audioChunks, { type: 'audio/webm' });
          audioPreview.src = URL.createObjectURL(audioBlob);
          audioPreview.hidden = false;

          const reader = new FileReader();
          reader.onload = () => {
            attachedAudioBase64 = reader.result.split(',')[1];
            attachedAudioMime = 'audio/webm';
          };
          reader.readAsDataURL(audioBlob);

          stream.getTracks().forEach(t => t.stop());
          if (activeMediaStream === stream) activeMediaStream = null;
        };

        mediaRecorder.start();
        isRecording = true;
        micLabel.textContent = 'Interrompi';
        micBtn.classList.remove('btn-secondary');
        micBtn.classList.add('btn-danger');
        micTimer.hidden = false;

        secondsRecorded = 0;
        timerInterval = setInterval(() => {
          secondsRecorded++;
          const m = String(Math.floor(secondsRecorded / 60)).padStart(2, '0');
          const s = String(secondsRecorded % 60).padStart(2, '0');
          micTimer.textContent = `${m}:${s} ●`;
        }, 1000);
      } catch (err) {
        alert('Impossibile accedere al microfono: ' + err.message);
      }
    } else {
      stopActiveRecording();
      micLabel.textContent = 'Registra di nuovo';
      micBtn.classList.remove('btn-danger');
      micBtn.classList.add('btn-secondary');
      micTimer.hidden = true;
    }
  });

  const photoInput = div.querySelector('#ai-photo-input');
  const photoPreviewName = div.querySelector('#photo-preview-name');
  photoInput.addEventListener('change', (e) => {
    const file = e.target.files[0];
    if (!file) return;
    photoPreviewName.textContent = file.name;

    const reader = new FileReader();
    reader.onload = () => {
      attachedImageBase64 = reader.result.split(',')[1];
      attachedImageMime = file.type;
    };
    reader.readAsDataURL(file);
  });

  function showAiFailure(err) {
    loadingSection.hidden = true;
    inputSection.hidden = false;
    const host = div.querySelector('#ai-persona-banner');
    if (host) {
      const prev = host.parentElement.querySelector('.ai-failure');
      if (prev) prev.remove();
      const box = document.createElement('div');
      box.className = 'notice err ai-failure';
      box.innerHTML = `<strong>L'IA non ha risposto: nessun dato salvato.</strong><br>${escapeHtml(err.message || String(err))}<br><span class="muted">Il testo inserito è ancora disponibile. Controlla lo stato in Impostazioni → Verifica IA.</span>`;
      host.insertAdjacentElement('afterend', box);
    }
  }

  processBtn.addEventListener('click', async () => {
    const text = textInput.value.trim();
    if (!text && !attachedAudioBase64 && !attachedImageBase64) {
      textInput.focus();
      showToast('Inserisci un testo, carica una foto o registra una nota vocale.', 'info');
      return;
    }

    batchContext = null;
    inputSection.hidden = true;
    loadingSection.hidden = false;
    div.querySelector('#ai-loading-title').textContent = devilsMode
      ? 'L’Avvocato del Diavolo sta verificando i punti deboli…'
      : 'Analisi in corso…';
    div.querySelector('#ai-loading-detail').textContent = devilsMode
      ? 'Incrocio preventivi, margini di compravendita e parametri di recupero'
      : 'Estrazione to-do, appuntamenti, finanze e corrispondenze clienti';

    try {
      const result = await processAiPrompt({
        prompt: text,
        imageBase64: attachedImageBase64,
        imageMimeType: attachedImageMime,
        audioBase64: attachedAudioBase64,
        audioMimeType: attachedAudioMime,
        preselectedClientId,
        devilsAdvocate: devilsMode,
        activeModule,
      });

      currentParsedResult = result;
      displayResults(result);
    } catch (err) {
      showAiFailure(err);
    }
  });

  async function runQueueBatch() {
    const notes = store.getQueuedNotes();
    if (notes.length === 0) {
      showToast('La coda è vuota.', 'info');
      return;
    }
    inputSection.hidden = true;
    loadingSection.hidden = false;
    div.querySelector('#ai-loading-title').textContent = `Elaboro ${notes.length} ${notes.length === 1 ? 'nota' : 'note'} in un’unica chiamata…`;
    div.querySelector('#ai-loading-detail').textContent = 'Profilo Ingestion Batch: estrazione multi-intent compatta';

    try {
      const result = await processNoteQueueBatch(notes, { preselectedClientId, activeModule });
      batchContext = {
        noteIds: result.noteIds,
        rawText: notes.map(n => n.content).join('\n'),
        count: notes.length,
        source: result.source,
      };
      currentParsedResult = result;
      displayResults(result);
    } catch (err) {
      showAiFailure(err);
    }
  }

  function displayResults(data) {
    loadingSection.hidden = true;
    resultsSection.hidden = false;
    retryBtn.hidden = false;
    confirmBtn.hidden = false;

    div.querySelector('#ai-summary-text').textContent = data.summary || 'Proposte estratte con successo';
    div.querySelector('#ai-todos-count').textContent = (data.todos || []).length;
    div.querySelector('#ai-appts-count').textContent = (data.appointments || []).length;

    renderEngineBanner();
    renderBatchBanner();
    renderCritique(data.critique);
    renderFinanceProposals(data.finance_transactions || []);
    renderTradingProposals(data.trading_items || []);

    const proposalCount = (data.todos || []).length + (data.appointments || []).length + (data.clients_to_create || []).length
      + (data.finance_transactions || []).length + (data.trading_items || []).length + (data.body_log ? 1 : 0);
    const critiqueOnly = proposalCount === 0 && Boolean(data.critique);
    confirmBtn.hidden = critiqueOnly;
    if (waitingBtn) waitingBtn.hidden = critiqueOnly || proposalCount === 0;

    const hintEl = div.querySelector('#ai-summary-hint');
    if (hintEl) {
      hintEl.textContent = critiqueOnly
        ? 'Analisi basata sui tuoi dati reali (preventivi, compravendita, Corpo). Nessun record viene creato.'
        : 'Controlla o modifica le proposte prima di salvare. Nessun record verrà creato senza la tua conferma.';
    }

    const brainBox = div.querySelector('#ai-brain-context-box');
    if (brainBox && data.brainContext) {
      const bc = data.brainContext;
      if ((bc.activeFacts && bc.activeFacts.length > 0) || (bc.graphConnections && bc.graphConnections.length > 0)) {
        brainBox.hidden = false;
        brainBox.innerHTML = `
          <div class="font-semibold mb-2">Contesto Second Brain attivo:</div>
          <div class="cluster-xs">
            ${bc.activeFacts.slice(0, 4).map(f => `<span class="badge badge-green badge-sm">[${escapeHtml(f.subject)}] ${escapeHtml(f.fact_key)}: ${escapeHtml(f.fact_value)}</span>`).join('')}
            ${bc.graphConnections.slice(0, 3).map(c => `<span class="badge badge-blue badge-sm">${escapeHtml(c.source_label)} → ${escapeHtml(c.target_label)}</span>`).join('')}
          </div>
        `;
      } else {
        brainBox.hidden = true;
      }
    }

    const clientsSection = div.querySelector('#ai-clients-section');
    const clientsContainer = div.querySelector('#ai-clients-container');
    const clientsToCreate = data.clients_to_create || [];
    div.querySelector('#ai-clients-count').textContent = clientsToCreate.length;

    if (clientsToCreate.length > 0) {
      clientsSection.hidden = false;
      clientsContainer.innerHTML = clientsToCreate.map((c, idx) => `
        <div class="ai-proposal-card is-success ai-client-card" data-idx="${idx}">
          <div class="row-between mb-2">
            <label class="checkbox-label font-semibold text-success">
              <input type="checkbox" class="ai-include-client" data-idx="${idx}" checked />
              <span>Acquisisci Cliente: ${escapeHtml(c.company_name || '')}</span>
            </label>
            <span class="badge badge-green">Onboarding</span>
          </div>

          <div class="form-row">
            <div class="form-group flex-2">
              <label class="form-label">Azienda / Nome *</label>
              <input type="text" class="form-input ai-client-name" data-idx="${idx}" value="${escapeHtml(c.company_name || '')}" />
            </div>
            <div class="form-group flex-1">
              <label class="form-label">Referente</label>
              <input type="text" class="form-input ai-client-contact" data-idx="${idx}" value="${escapeHtml(c.first_name ? `${c.first_name} ${c.last_name || ''}`.trim() : '')}" />
            </div>
            <div class="form-group flex-1">
              <label class="form-label">Email</label>
              <input type="email" class="form-input ai-client-email" data-idx="${idx}" value="${escapeHtml(c.email || '')}" />
            </div>
          </div>

          <div class="form-row">
            <div class="form-group flex-1">
              <label class="form-label">Staging URL</label>
              <input type="url" class="form-input ai-client-staging" data-idx="${idx}" value="${escapeHtml(c.staging_url || '')}" placeholder="https://staging..." />
            </div>
            <div class="form-group flex-1">
              <label class="form-label">Produzione URL</label>
              <input type="url" class="form-input ai-client-prod" data-idx="${idx}" value="${escapeHtml(c.production_url || '')}" placeholder="https://www..." />
            </div>
            <div class="form-group flex-1">
              <label class="form-label">Repo GitHub</label>
              <input type="text" class="form-input ai-client-repo" data-idx="${idx}" value="${escapeHtml(c.github_repo || '')}" placeholder="owner/repo" />
            </div>
          </div>

          <div class="form-row">
            <div class="form-group flex-2 form-group-last">
              <label class="form-label">Stack Tecnologico</label>
              <input type="text" class="form-input ai-client-stack" data-idx="${idx}" value="${escapeHtml(c.stack || '')}" placeholder="es. Next.js, Supabase" />
            </div>
            <div class="form-group flex-1 form-group-last">
              <label class="form-label">Canone (€)</label>
              <input type="number" class="form-input ai-client-maintenance" data-idx="${idx}" step="0.01" value="${c.maintenance_amount || 0}" />
            </div>
            <div class="form-group flex-1 form-group-last">
              <label class="form-label">Frequenza</label>
              <select class="form-select ai-client-freq" data-idx="${idx}">
                <option value="monthly" ${c.maintenance_frequency === 'monthly' ? 'selected' : ''}>Mensile</option>
                <option value="annual" ${c.maintenance_frequency === 'annual' ? 'selected' : ''}>Annuale</option>
              </select>
            </div>
          </div>
        </div>
      `).join('');
    } else {
      clientsSection.hidden = true;
    }

    const bodySection = div.querySelector('#ai-body-section');
    const bodyContainer = div.querySelector('#ai-body-container');
    if (data.body_log && bodySection && bodyContainer) {
      const bl = data.body_log;
      bodySection.hidden = false;
      const domainSelect = div.querySelector('#ai-brain-domain');
      if (domainSelect) domainSelect.value = 'body';

      bodyContainer.innerHTML = `
        <div class="ai-proposal-card is-success">
          <div class="row-between mb-3">
            <label class="checkbox-label font-semibold text-success">
              <input type="checkbox" id="ai-include-body" checked />
              <span>Salva nella Matrice Corpo (${escapeHtml(bl.date || '')})</span>
            </label>
            <input type="date" id="ai-body-date" class="form-input max-w-narrow" value="${escapeHtml(bl.date || '')}" />
          </div>

          <div class="form-row mb-2">
            <div class="form-group">
              <label class="form-label">Peso (kg)</label>
              <input type="number" step="0.1" id="ai-body-weight" class="form-input" value="${bl.body_weight_kg ?? ''}" placeholder="-" />
            </div>
            <div class="form-group">
              <label class="form-label">Sonno (h)</label>
              <input type="number" step="0.5" id="ai-body-sleep" class="form-input" value="${bl.sleep_hours ?? ''}" placeholder="-" />
            </div>
            <div class="form-group">
              <label class="form-label">Kcal</label>
              <input type="number" step="10" id="ai-body-kcal" class="form-input" value="${bl.calories_kcal ?? ''}" placeholder="-" />
            </div>
            <div class="form-group">
              <label class="form-label">Prot (g)</label>
              <input type="number" step="1" id="ai-body-protein" class="form-input" value="${bl.protein_g ?? ''}" placeholder="-" />
            </div>
            <div class="form-group">
              <label class="form-label">Carbo (g)</label>
              <input type="number" step="1" id="ai-body-carbs" class="form-input" value="${bl.carbs_g ?? ''}" placeholder="-" />
            </div>
            <div class="form-group">
              <label class="form-label">Grassi (g)</label>
              <input type="number" step="1" id="ai-body-fat" class="form-input" value="${bl.fat_g ?? ''}" placeholder="-" />
            </div>
          </div>

          ${(bl.workout_entries || []).length > 0 ? `
            <div class="text-xs font-semibold text-secondary mb-2">Celle Esercizi Rilevate</div>
            <div class="stack-xs">
              ${bl.workout_entries.map((we, idx) => `
                <div class="ai-workout-row">
                  <span class="badge badge-blue">${escapeHtml(we.column_name)}</span>
                  <input type="text" class="form-input mono text-xs ai-body-workout-notation" data-idx="${idx}" data-col-id="${escapeHtml(we.column_id)}" data-cat="${escapeHtml(we.category || 'pull')}" value="${escapeHtml(we.raw_notation)}" />
                </div>
              `).join('')}
            </div>
          ` : ''}
        </div>
      `;
    } else if (bodySection) {
      bodySection.hidden = true;
    }

    const todosContainer = div.querySelector('#ai-todos-container');
    const apptsContainer = div.querySelector('#ai-appts-container');

    if (!data.todos || data.todos.length === 0) {
      todosContainer.innerHTML = `<div class="text-xs text-tertiary italic">Nessun to-do identificato</div>`;
    } else {
      todosContainer.innerHTML = data.todos.map((t, idx) => `
        <div class="ai-proposal-card ai-todo-card" data-idx="${idx}">
          <div class="row-between mb-2">
            <label class="checkbox-label font-semibold">
              <input type="checkbox" class="ai-include-todo" data-idx="${idx}" checked />
              <span>To-do #${idx + 1}</span>
            </label>
            <span class="badge ${t.priority === 'urgente' ? 'badge-red' : 'badge-gray'}">${escapeHtml(t.priority || 'media')}</span>
          </div>

          <div class="form-row">
            <div class="form-group flex-3">
              <label class="form-label">Titolo</label>
              <input type="text" class="form-input ai-todo-title" data-idx="${idx}" value="${escapeHtml(t.title || '')}" />
            </div>

            <div class="form-group flex-2">
              <label class="form-label">Cliente</label>
              <select class="form-select ai-todo-client" data-idx="${idx}">
                <option value="">Nessun cliente</option>
                ${clients.map(c => `
                  <option value="${c.id}" ${t.client_id === c.id ? 'selected' : ''}>
                    ${escapeHtml(c.company_name || `${c.first_name} ${c.last_name}`)}
                  </option>
                `).join('')}
              </select>
              ${t.client_name_proposed && !t.client_id ? `
                <div class="form-hint text-warning">Rilevato: "${escapeHtml(t.client_name_proposed)}"</div>
              ` : ''}
            </div>

            <div class="form-group flex-2 form-group-last">
              <label class="form-label">Scadenza</label>
              <input type="datetime-local" class="form-input ai-todo-due" data-idx="${idx}" value="${t.due_date ? t.due_date.slice(0, 16) : ''}" />
            </div>

            <div class="form-group flex-1 form-group-last">
              <label class="form-label">Compenso (€)</label>
              <input type="number" class="form-input ai-todo-comp" data-idx="${idx}" step="0.01" value="${t.compensation_amount || 0}" />
            </div>
          </div>
        </div>
      `).join('');
    }

    if (!data.appointments || data.appointments.length === 0) {
      apptsContainer.innerHTML = `<div class="text-xs text-tertiary italic">Nessun appuntamento identificato</div>`;
    } else {
      apptsContainer.innerHTML = data.appointments.map((a, idx) => `
        <div class="ai-proposal-card ai-appt-card" data-idx="${idx}">
          <div class="row-between mb-2">
            <label class="checkbox-label font-semibold">
              <input type="checkbox" class="ai-include-appt" data-idx="${idx}" checked />
              <span>Evento #${idx + 1}</span>
            </label>
            <span class="badge ${a.is_shooting ? 'badge-blue' : 'badge-gray'}">${escapeHtml(a.is_shooting ? (a.shooting_type || 'Shooting') : 'Incontro')}</span>
          </div>

          <div class="form-row">
            <div class="form-group flex-3">
              <label class="form-label">Titolo</label>
              <input type="text" class="form-input ai-appt-title" data-idx="${idx}" value="${escapeHtml(a.title || '')}" />
            </div>

            <div class="form-group flex-2">
              <label class="form-label">Cliente</label>
              <select class="form-select ai-appt-client" data-idx="${idx}">
                <option value="">Nessun cliente</option>
                ${clients.map(c => `
                  <option value="${c.id}" ${a.client_id === c.id ? 'selected' : ''}>
                    ${escapeHtml(c.company_name || `${c.first_name} ${c.last_name}`)}
                  </option>
                `).join('')}
              </select>
            </div>

            <div class="form-group flex-2 form-group-last">
              <label class="form-label">Inizio</label>
              <input type="datetime-local" class="form-input ai-appt-start" data-idx="${idx}" value="${a.start_time ? a.start_time.slice(0, 16) : ''}" />
            </div>

            <div class="form-group flex-2 form-group-last">
              <label class="form-label">Luogo</label>
              <input type="text" class="form-input ai-appt-loc" data-idx="${idx}" value="${escapeHtml(a.location || '')}" placeholder="Luogo o Link" />
            </div>
          </div>
        </div>
      `).join('');
    }
  }

  function renderEngineBanner() {
    const el = div.querySelector('#ai-engine-banner');
    if (el) el.innerHTML = '';
  }

  function renderBatchBanner() {
    const el = div.querySelector('#ai-batch-banner');
    if (!el) return;
    if (!batchContext) {
      el.hidden = true;
      return;
    }
    el.hidden = false;
    el.innerHTML = `<div class="persona-banner mb-3"><span>⚡</span><div><strong>${batchContext.count} ${batchContext.count === 1 ? 'nota elaborata' : 'note elaborate'} in 1 chiamata</strong> · ${escapeHtml(SOURCE_LABELS[batchContext.source] || batchContext.source || '')}. Le note restano in coda finché non confermi.</div></div>`;
  }

  function renderCritique(critique) {
    const el = div.querySelector('#ai-critique-section');
    if (!el) return;
    if (!critique) {
      el.hidden = true;
      el.innerHTML = '';
      return;
    }
    const buffer = critique.buffer_percent && critique.buffer_percent.min != null
      ? `<span class="badge badge-yellow mono">Buffer +${critique.buffer_percent.min}-${critique.buffer_percent.max}%</span>` : '';
    const hourly = critique.hourly_profit != null
      ? `<span class="badge badge-red mono">${formatCurrency(critique.hourly_profit)}/h</span>` : '';
    el.hidden = false;
    el.innerHTML = `
      <div class="critique-card">
        <div class="row-between-start">
          <div class="font-bold text-base">😈 ${escapeHtml(critique.verdict || 'Analisi critica')}</div>
          <div class="cluster-xs">${buffer}${hourly}</div>
        </div>
        ${(critique.risks || []).length > 0 ? `<h4>Rischi individuati</h4><ul>${critique.risks.map(r => `<li>${escapeHtml(r)}</li>`).join('')}</ul>` : ''}
        ${(critique.recommendations || []).length > 0 ? `<h4>Azioni consigliate</h4><ul>${critique.recommendations.map(r => `<li>${escapeHtml(r)}</li>`).join('')}</ul>` : ''}
      </div>`;
  }

  function renderFinanceProposals(items) {
    const section = div.querySelector('#ai-finance-section');
    const container = div.querySelector('#ai-finance-container');
    div.querySelector('#ai-finance-count').textContent = items.length;
    if (!section || !container) return;
    if (items.length === 0) {
      section.hidden = true;
      container.innerHTML = '';
      return;
    }
    section.hidden = false;
    container.innerHTML = `
      <datalist id="ai-fin-cat-list">${[...new Set([...EXPENSE_CATEGORIES, ...INCOME_CATEGORIES])].map(c => `<option value="${escapeHtml(c)}"></option>`).join('')}</datalist>
      ${items.map((t, idx) => `
        <div class="ai-proposal-card ${t.type === 'income' ? 'is-success' : 'is-danger'} ai-fin-card">
          <div class="row-between mb-2">
            <label class="checkbox-label font-semibold">
              <input type="checkbox" class="ai-include-fin" data-idx="${idx}" checked />
              <span>Movimento #${idx + 1}</span>
            </label>
            <span class="badge ${t.type === 'income' ? 'badge-green' : 'badge-red'}">${t.type === 'income' ? 'Entrata' : 'Uscita'}</span>
          </div>
          <div class="form-row">
            <div class="form-group flex-3">
              <label class="form-label">Descrizione</label>
              <input type="text" class="form-input ai-fin-desc" data-idx="${idx}" value="${escapeHtml(t.description)}" />
            </div>
            <div class="form-group flex-1">
              <label class="form-label">Tipo</label>
              <select class="form-select ai-fin-type" data-idx="${idx}">
                <option value="expense" ${t.type === 'expense' ? 'selected' : ''}>Uscita</option>
                <option value="income" ${t.type === 'income' ? 'selected' : ''}>Entrata</option>
              </select>
            </div>
            <div class="form-group flex-1">
              <label class="form-label">Importo (€)</label>
              <input type="number" step="0.01" min="0" class="form-input ai-fin-amt" data-idx="${idx}" value="${t.amount}" />
            </div>
          </div>
          <div class="form-row">
            <div class="form-group flex-2 form-group-last">
              <label class="form-label">Categoria</label>
              <input type="text" list="ai-fin-cat-list" class="form-input ai-fin-cat" data-idx="${idx}" value="${escapeHtml(t.category)}" />
            </div>
            <div class="form-group flex-1 form-group-last">
              <label class="form-label">Data</label>
              <input type="date" class="form-input ai-fin-date" data-idx="${idx}" value="${escapeHtml(t.date)}" />
            </div>
          </div>
        </div>`).join('')}`;
  }

  function renderTradingProposals(items) {
    const section = div.querySelector('#ai-trading-section');
    const container = div.querySelector('#ai-trading-container');
    div.querySelector('#ai-trading-count').textContent = items.length;
    if (!section || !container) return;
    if (items.length === 0) {
      section.hidden = true;
      container.innerHTML = '';
      return;
    }
    section.hidden = false;
    container.innerHTML = items.map((t, idx) => `
      <div class="ai-proposal-card is-accent ai-trade-card">
        <div class="row-between mb-2">
          <label class="checkbox-label font-semibold">
            <input type="checkbox" class="ai-include-trade" data-idx="${idx}" checked />
            <span>Articolo #${idx + 1}</span>
          </label>
          <span class="badge badge-blue">${t.status === 'sold' ? 'Venduto' : 'In vendita'}</span>
        </div>
        <div class="form-row">
          <div class="form-group flex-3">
            <label class="form-label">Oggetto</label>
            <input type="text" class="form-input ai-trade-title" data-idx="${idx}" value="${escapeHtml(t.title)}" />
          </div>
          <div class="form-group flex-1">
            <label class="form-label">Piattaforma</label>
            <select class="form-select ai-trade-platform" data-idx="${idx}">
              ${TRADING_PLATFORMS.map(p => `<option value="${p}" ${t.platform === p ? 'selected' : ''}>${p}</option>`).join('')}
            </select>
          </div>
        </div>
        <div class="form-row">
          <div class="form-group form-group-last"><label class="form-label">Acquisto (€)</label><input type="number" step="0.01" min="0" class="form-input ai-trade-purchase" data-idx="${idx}" value="${t.purchase_price}" /></div>
          <div class="form-group form-group-last"><label class="form-label">Extra (€)</label><input type="number" step="0.01" min="0" class="form-input ai-trade-extra" data-idx="${idx}" value="${t.extra_costs || 0}" /></div>
          <div class="form-group form-group-last"><label class="form-label">Comm. (€)</label><input type="number" step="0.01" min="0" class="form-input ai-trade-fees" data-idx="${idx}" value="${t.platform_fees || 0}" /></div>
          <div class="form-group form-group-last"><label class="form-label">Vendita (€)</label><input type="number" step="0.01" min="0" class="form-input ai-trade-sale" data-idx="${idx}" value="${t.sale_price ?? ''}" placeholder="in stock" /></div>
        </div>
      </div>`).join('');
  }

  retryBtn.addEventListener('click', () => {
    batchContext = null;
    resultsSection.hidden = true;
    retryBtn.hidden = true;
    confirmBtn.hidden = true;
    inputSection.hidden = false;
  });

  confirmBtn.addEventListener('click', async () => {
    if (!currentParsedResult) return;

    let createdClientsCount = 0;
    let createdTodosCount = 0;
    let createdApptsCount = 0;
    let createdFinanceCount = 0;
    let createdTradingCount = 0;
    let savedBodyLog = false;
    let savedToBrain = false;
    const clientNameToIdMap = {};

    if (currentParsedResult.body_log && div.querySelector('#ai-include-body')?.checked) {
      const logDate = div.querySelector('#ai-body-date')?.value || currentParsedResult.body_log.date;
      const weightVal = div.querySelector('#ai-body-weight')?.value;
      const sleepVal = div.querySelector('#ai-body-sleep')?.value;
      const kcalVal = div.querySelector('#ai-body-kcal')?.value;
      const protVal = div.querySelector('#ai-body-protein')?.value;
      const carbsVal = div.querySelector('#ai-body-carbs')?.value;
      const fatVal = div.querySelector('#ai-body-fat')?.value;

      const dailyPayload = { date: logDate };
      if (weightVal !== '' && weightVal != null) dailyPayload.body_weight_kg = Number(weightVal);
      if (sleepVal !== '' && sleepVal != null) dailyPayload.sleep_hours = Number(sleepVal);
      if (kcalVal !== '' && kcalVal != null) dailyPayload.calories_kcal = Number(kcalVal);
      if (protVal !== '' && protVal != null) dailyPayload.protein_g = Number(protVal);
      if (carbsVal !== '' && carbsVal != null) dailyPayload.carbs_g = Number(carbsVal);
      if (fatVal !== '' && fatVal != null) dailyPayload.fat_g = Number(fatVal);

      store.upsertBodyDailyLog(dailyPayload);

      div.querySelectorAll('.ai-body-workout-notation').forEach(inp => {
        const raw_notation = inp.value.trim();
        const column_id = inp.dataset.colId;
        const category = inp.dataset.cat || 'pull';
        if (raw_notation && column_id) {
          const parsed = parseWorkoutNotation(raw_notation, category);
          store.upsertBodyWorkoutEntry({
            date: logDate,
            column_id,
            raw_notation,
            parsed_blocks: parsed.blocks,
          });
        }
      });

      savedBodyLog = true;
    }

    const shouldSaveToBrain = div.querySelector('#ai-save-to-brain')?.checked;
    const brainDomain = div.querySelector('#ai-brain-domain')?.value || 'work';
    const rawPromptText = batchContext ? batchContext.rawText : textInput.value.trim();

    if (shouldSaveToBrain && rawPromptText) {
      try {
        await ingestKnowledge({
          text: rawPromptText,
          domain: brainDomain,
          sourceType: 'ai_chat',
        });
        savedToBrain = true;
      } catch (err) {
        console.warn('Errore salvataggio automatico Second Brain:', err);
      }
    }

    const financeToCreate = [];
    div.querySelectorAll('.ai-include-fin:checked').forEach(cb => {
      const idx = cb.dataset.idx;
      const description = div.querySelector(`.ai-fin-desc[data-idx="${idx}"]`).value.trim();
      const amount = parseFloat(div.querySelector(`.ai-fin-amt[data-idx="${idx}"]`).value);
      if (!description || !(amount > 0)) return;
      const raw = (currentParsedResult.finance_transactions || [])[idx] || {};
      financeToCreate.push({
        type: div.querySelector(`.ai-fin-type[data-idx="${idx}"]`).value,
        description,
        amount,
        category: div.querySelector(`.ai-fin-cat[data-idx="${idx}"]`).value.trim() || 'generale',
        date: div.querySelector(`.ai-fin-date[data-idx="${idx}"]`).value,
        payment_method: raw.payment_method || 'bonifico',
        client_id: raw.client_id || null,
      });
    });
    if (financeToCreate.length > 0) {
      createdFinanceCount = store.createBatch('finance_transactions', financeToCreate).length;
    }

    const tradingToCreate = [];
    div.querySelectorAll('.ai-include-trade:checked').forEach(cb => {
      const idx = cb.dataset.idx;
      const title = div.querySelector(`.ai-trade-title[data-idx="${idx}"]`).value.trim();
      const purchase = parseFloat(div.querySelector(`.ai-trade-purchase[data-idx="${idx}"]`).value);
      if (!title || !(purchase >= 0)) return;
      const saleRaw = div.querySelector(`.ai-trade-sale[data-idx="${idx}"]`).value;
      const raw = (currentParsedResult.trading_items || [])[idx] || {};
      tradingToCreate.push({
        title,
        platform: div.querySelector(`.ai-trade-platform[data-idx="${idx}"]`).value,
        purchase_price: purchase,
        extra_costs: parseFloat(div.querySelector(`.ai-trade-extra[data-idx="${idx}"]`).value) || 0,
        platform_fees: parseFloat(div.querySelector(`.ai-trade-fees[data-idx="${idx}"]`).value) || 0,
        sale_price: saleRaw === '' ? null : parseFloat(saleRaw),
        purchase_date: raw.purchase_date,
        notes: raw.notes || '',
      });
    });
    if (tradingToCreate.length > 0) {
      createdTradingCount = store.createBatch('trading_items', tradingToCreate).length;
    }

    div.querySelectorAll('.ai-include-client:checked').forEach(cb => {
      const idx = cb.dataset.idx;
      const rawC = currentParsedResult.clients_to_create[idx];
      const company_name = div.querySelector(`.ai-client-name[data-idx="${idx}"]`).value.trim();
      const contact_person = div.querySelector(`.ai-client-contact[data-idx="${idx}"]`).value.trim();
      const email = div.querySelector(`.ai-client-email[data-idx="${idx}"]`).value.trim();
      const staging_url = div.querySelector(`.ai-client-staging[data-idx="${idx}"]`).value.trim();
      const production_url = div.querySelector(`.ai-client-prod[data-idx="${idx}"]`).value.trim();
      const github_repo = div.querySelector(`.ai-client-repo[data-idx="${idx}"]`).value.trim();
      const stack = div.querySelector(`.ai-client-stack[data-idx="${idx}"]`).value.trim();
      const maintenance_amount = parseFloat(div.querySelector(`.ai-client-maintenance[data-idx="${idx}"]`).value) || 0;
      const maintenance_frequency = div.querySelector(`.ai-client-freq[data-idx="${idx}"]`).value || 'monthly';

      const contracts = [];
      if (maintenance_amount > 0) {
        contracts.push({
          title: 'Canone Manutenzione & Assistenza (SLA)',
          amount: maintenance_amount,
          frequency: maintenance_frequency,
          status: 'active',
          created_at: new Date().toISOString(),
        });
      }

      const newClient = store.create('clients', {
        type: 'company',
        company_name: company_name || 'Nuovo Cliente',
        contact_person,
        email,
        phone: rawC?.phone || '',
        staging_url,
        production_url,
        github_repo,
        stack,
        notes: rawC?.notes || '',
        maintenance_contracts: contracts,
      });

      createdClientsCount++;
      if (company_name) clientNameToIdMap[company_name.toLowerCase()] = newClient.id;
      if (contact_person) clientNameToIdMap[contact_person.toLowerCase()] = newClient.id;
    });

    div.querySelectorAll('.ai-include-todo:checked').forEach(cb => {
      const idx = cb.dataset.idx;
      const title = div.querySelector(`.ai-todo-title[data-idx="${idx}"]`).value.trim();
      let clientId = div.querySelector(`.ai-todo-client[data-idx="${idx}"]`).value || null;
      const due = div.querySelector(`.ai-todo-due[data-idx="${idx}"]`).value || null;
      const comp = parseFloat(div.querySelector(`.ai-todo-comp[data-idx="${idx}"]`).value) || 0;

      if (!clientId && currentParsedResult.todos[idx]?.client_name_proposed) {
        const propName = currentParsedResult.todos[idx].client_name_proposed.toLowerCase();
        for (const [nameKey, newId] of Object.entries(clientNameToIdMap)) {
          if (nameKey.includes(propName) || propName.includes(nameKey)) {
            clientId = newId;
            break;
          }
        }
      }

      if (title) {
        store.create('todos', {
          title,
          client_id: clientId,
          due_date: due,
          priority: currentParsedResult.todos[idx]?.priority || 'media',
          compensation_mode: comp > 0 ? 'autonomous' : 'none',
          compensation_amount: comp,
          is_completed: false,
          source: 'ai',
        });
        createdTodosCount++;
      }
    });

    div.querySelectorAll('.ai-include-appt:checked').forEach(cb => {
      const idx = cb.dataset.idx;
      const title = div.querySelector(`.ai-appt-title[data-idx="${idx}"]`).value.trim();
      let clientId = div.querySelector(`.ai-appt-client[data-idx="${idx}"]`).value || null;
      const start = div.querySelector(`.ai-appt-start[data-idx="${idx}"]`).value;
      const loc = div.querySelector(`.ai-appt-loc[data-idx="${idx}"]`).value.trim();
      const rawAppt = currentParsedResult.appointments[idx];

      if (!clientId && rawAppt?.client_name_proposed) {
        const propName = rawAppt.client_name_proposed.toLowerCase();
        for (const [nameKey, newId] of Object.entries(clientNameToIdMap)) {
          if (nameKey.includes(propName) || propName.includes(nameKey)) {
            clientId = newId;
            break;
          }
        }
      }

      if (title && start) {
        store.create('appointments', {
          title,
          client_id: clientId,
          start_time: start,
          end_time: rawAppt?.end_time || null,
          location: loc,
          is_all_day: Boolean(rawAppt?.is_all_day),
          activity_type: rawAppt?.activity_type || (rawAppt?.is_shooting ? 'deploy' : 'general'),
          compensation_amount: rawAppt?.compensation_amount || 0,
        });
        createdApptsCount++;
      }
    });

    const parts = [];
    if (savedBodyLog) parts.push('Diario Corpo registrato');
    if (createdFinanceCount > 0) parts.push(`${createdFinanceCount} movimenti`);
    if (createdTradingCount > 0) parts.push(`${createdTradingCount} articoli`);
    if (createdClientsCount > 0) parts.push(`${createdClientsCount} clienti`);
    if (createdTodosCount > 0) parts.push(`${createdTodosCount} to-do`);
    if (createdApptsCount > 0) parts.push(`${createdApptsCount} eventi`);
    if (savedToBrain) parts.push('Second Brain aggiornato');

    if (batchContext) {
      store.markNotesProcessed(batchContext.noteIds);
      parts.push(`${batchContext.count} note coda elaborate`);
      batchContext = null;
    }

    showToast(`Salvato: ${parts.join(', ') || 'nessun elemento selezionato'}.`, 'success', 5000);
    destroyNow();
    if (onSaved) onSaved();
  });

  function destroyNow() {
    stopActiveRecording();
    queueHandle?.destroy?.();
    div.remove();
    activeCleanup = null;
    syncToolbarInspectorBtn(false);
  }

  activeCleanup = destroyNow;

  waitingBtn?.addEventListener('click', () => {
    if (!currentParsedResult) return;
    enqueueBatchResultToWaiting(
      {
        ...currentParsedResult,
        noteIds: batchContext?.noteIds || [],
        notesCount: batchContext?.count || 1,
      },
      { source: 'app', markNotes: Boolean(batchContext?.noteIds?.length) },
    );
    batchContext = null;
    showToast('Spostato nella coda Waiting (Second Brain → Waiting).', 'success', 4000);
    destroyNow();
    if (onSaved) onSaved();
  });

  div.querySelector('#close-ai-modal-btn').addEventListener('click', destroyNow);
  div.querySelector('#ai-cancel-btn').addEventListener('click', destroyNow);
  div.querySelector('#ai-toggle-width-btn')?.addEventListener('click', () => {
    isWide = overlay.classList.toggle('ai-drawer-wide');
    writeBoolPref(DRAWER_WIDE_KEY, isWide);
  });

  // Safe backdrop click su viewport mobile (< 1024px) dove l'overlay è modale
  let mouseDownOnBackdrop = false;
  overlay.addEventListener('mousedown', (e) => {
    mouseDownOnBackdrop = (e.target === overlay);
  });
  overlay.addEventListener('mouseup', (e) => {
    if (mouseDownOnBackdrop && e.target === overlay) {
      destroyNow();
    }
    mouseDownOnBackdrop = false;
  });

  if (initialText && textInput) textInput.value = initialText;
  if (autoProcessQueue) {
    setTimeout(() => runQueueBatch(), 0);
  } else if (autoRun && initialText) {
    setTimeout(() => processBtn?.click(), 0);
  } else {
    textInput?.focus();
  }
}
