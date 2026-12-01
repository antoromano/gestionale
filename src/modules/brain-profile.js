// src/modules/brain-profile.js
// Finestra "Istruzioni e privacy" (FASE 2):
// - Identità e contesto aziendale (`identity_context`) separato dalle regole di risposta (`global_instructions`)
// - Regole per ciascun dominio canonico + interruttori privacy sui dati vivi
// - Anteprima "Vedi System Prompt completo" in tempo reale
// - Pannello collassabile "Storico versioni" con pulsante "Ripristina"

import { escapeHtml, formatDateTime } from '../utils/formatters.js';
import { RAG_DOMAINS, LIVE_SOURCES } from '../services/rag-core.js';
import {
  getAssistantProfile,
  saveAssistantProfile,
  fetchAssistantProfileVersions,
  restoreAssistantProfileVersion,
  buildSystemPromptPreview,
} from '../services/assistant-profile.js';
import { showToast } from '../utils/toast.js';
import { icon } from '../utils/icons.js';

const LIVE_HINTS = {
  body: 'Calorie, peso, sonno di oggi e allenamenti dell\'ultima settimana.',
  todos_calendar: 'Cose da fare aperte e impegni dei prossimi 14 giorni.',
  clients: 'Nomi dei clienti, canoni, preventivi e note sui clienti.',
  finances: 'Entrate, uscite e compravendita. Sono dati sensibili: accendilo solo se vuoi risposte sui tuoi soldi.',
};

export function openAssistantProfileModal(onSaved = null) {
  document.getElementById('assistant-profile-overlay')?.parentElement?.remove();
  const profile = getAssistantProfile();
  const wrap = document.createElement('div');
  wrap.innerHTML = `
    <div class="modal-overlay" id="assistant-profile-overlay">
      <div class="modal-dialog modal-lg">
        <div class="modal-header">
          <div>
            <div class="modal-title">Istruzioni, identità e privacy dell'assistente</div>
            <div class="text-xs text-tertiary mt-1">Ogni salvataggio conserva automaticamente uno snapshot della versione precedente.</div>
          </div>
          <button type="button" class="btn btn-sm btn-secondary btn-icon" data-ap="close" aria-label="Chiudi">${icon('close', 14)}</button>
        </div>
        <form id="assistant-profile-form">
          <div class="modal-body">
            <h4 class="section-h section-h-first">1. Chi sono / Contesto aziendale</h4>
            <textarea id="ap-identity" class="form-textarea" rows="3" placeholder="Es. Sviluppatore software freelance specializzato in web app Next.js/Supabase per PMI italiane. Tariffa target 60€/h, max 3 progetti attivi in parallelo.">${escapeHtml(profile.identity_context || '')}</textarea>
            <div class="form-hint">Attività, servizi offerti, clienti tipo, vincoli operativi e obiettivi. Viene inserito come sezione «Identità e Contesto Aziendale» prima delle regole di risposta.</div>

            <h4 class="section-h">2. Come rispondere (tono, formato e anti-allucinazione)</h4>
            <textarea id="ap-global" class="form-textarea" rows="3" placeholder="Es. Rispondi in italiano in modo diretto, senza convenevoli, citando cifre concrete dalle fonti.">${escapeHtml(profile.global_instructions)}</textarea>
            <div class="form-hint">Stile, lingua, sinteticità e comportamento quando mancano dati.</div>

            <h4 class="section-h">3. Regole per argomento</h4>
            <div class="muted mb-2">Si attivano automaticamente quando la domanda riguarda quell'ambito.</div>
            ${Object.entries(RAG_DOMAINS).map(([key, meta]) => `
              <div class="form-group">
                <label class="form-label" for="ap-rule-${key}">${meta.icon} ${escapeHtml(meta.label)}</label>
                <textarea id="ap-rule-${key}" class="form-textarea" rows="2">${escapeHtml(profile.domain_rules[key] || '')}</textarea>
              </div>`).join('')}

            <h4 class="section-h">4. Quali dati del gestionale posso leggere</h4>
            <div class="muted mb-2">I dati accesi vengono inviati all'IA insieme alla domanda. Quelli spenti non escono mai dal gestionale.</div>
            ${Object.entries(LIVE_SOURCES).map(([key, meta]) => `
              <label class="privacy-perm-row">
                <input type="checkbox" id="ap-live-${key}" ${profile.live_data_permissions[key] ? 'checked' : ''} />
                <span class="stack-xs">
                  <span class="font-semibold text-base text-primary">${meta.icon} ${escapeHtml(meta.label)}</span>
                  <span class="text-xs text-tertiary">${escapeHtml(LIVE_HINTS[key])}</span>
                </span>
              </label>`).join('')}

            <div class="form-group mt-3">
              <label class="form-label" for="ap-version-note">Nota versione (opzionale)</label>
              <input type="text" id="ap-version-note" class="form-input" maxlength="200" placeholder="Es. Aggiornate tariffe 2026 e regole finanza" />
            </div>

            <details class="ai-options mt-3" id="ap-prompt-preview-details">
              <summary>Vedi System Prompt completo</summary>
              <div class="pt-2">
                <div class="row-between mb-2">
                  <span class="text-xs text-secondary">Anteprima esatta delle istruzioni inviate al modello:</span>
                  <label class="cluster-sm text-xs text-secondary">
                    <span>Ambito simulato:</span>
                    <select id="ap-preview-domain" class="form-select w-auto">
                      ${Object.entries(RAG_DOMAINS).map(([k, m]) => `<option value="${k}">${m.icon} ${escapeHtml(m.label)}</option>`).join('')}
                    </select>
                  </label>
                </div>
                <pre id="ap-prompt-preview-box" class="pre-wrap mono text-xs text-primary trace-code-box"></pre>
              </div>
            </details>

            <details class="ai-options mt-2 mb-0" id="ap-versions-details">
              <summary>Storico versioni (<span id="ap-versions-count">…</span>)</summary>
              <div class="pt-2" id="ap-versions-list">
                <div class="muted text-xs">Caricamento versioni…</div>
              </div>
            </details>
          </div>
          <div class="modal-footer">
            <button type="button" class="btn btn-secondary" data-ap="close">Annulla</button>
            <button type="submit" class="btn btn-primary">Salva</button>
          </div>
        </form>
      </div>
    </div>`;
  document.body.appendChild(wrap);

  const overlay = wrap.querySelector('#assistant-profile-overlay');
  const close = () => wrap.remove();
  wrap.querySelectorAll('[data-ap="close"]').forEach(b => b.addEventListener('click', close));

  let downOnBackdrop = false;
  overlay.addEventListener('mousedown', (e) => { downOnBackdrop = (e.target === overlay); });
  overlay.addEventListener('mouseup', (e) => {
    if (downOnBackdrop && e.target === overlay) close();
    downOnBackdrop = false;
  });

  function readDraftProfile() {
    return {
      identity_context: wrap.querySelector('#ap-identity').value,
      global_instructions: wrap.querySelector('#ap-global').value,
      domain_rules: Object.fromEntries(Object.keys(RAG_DOMAINS).map(k => [k, wrap.querySelector(`#ap-rule-${k}`).value.trim()])),
      live_data_permissions: Object.fromEntries(Object.keys(LIVE_SOURCES).map(k => [k, wrap.querySelector(`#ap-live-${k}`).checked])),
    };
  }

  function updatePromptPreview() {
    const box = wrap.querySelector('#ap-prompt-preview-box');
    const dom = wrap.querySelector('#ap-preview-domain')?.value || 'work';
    if (box) box.textContent = buildSystemPromptPreview(readDraftProfile(), { domain: dom });
  }

  wrap.querySelector('form').addEventListener('input', updatePromptPreview);
  wrap.querySelector('#ap-preview-domain')?.addEventListener('change', updatePromptPreview);
  updatePromptPreview();

  async function refreshVersions() {
    const versions = await fetchAssistantProfileVersions();
    const countEl = wrap.querySelector('#ap-versions-count');
    const listEl = wrap.querySelector('#ap-versions-list');
    if (countEl) countEl.textContent = String(versions.length);
    if (!listEl) return;
    if (versions.length === 0) {
      listEl.innerHTML = '<div class="muted text-xs">Nessuno snapshot salvato finora. Al prossimo salvataggio la versione attuale verrà archiviata qui.</div>';
      return;
    }
    listEl.innerHTML = `<div class="stack-xs">${versions.map(v => `
      <div class="surface-box row-between py-2 px-3">
        <div class="min-w-0 flex-1">
          <div class="text-xs font-semibold text-primary">
            Versione #${Number(v.version_number) || 1} · <span class="mono text-tertiary">${escapeHtml(formatDateTime(v.created_at))}</span>
          </div>
          ${v.note ? `<div class="text-xs text-secondary mt-1">${escapeHtml(v.note)}</div>` : ''}
          <div class="text-xs text-tertiary mt-1 truncate">
            ${escapeHtml((v.snapshot?.identity_context || v.snapshot?.global_instructions || '').slice(0, 100))}
          </div>
        </div>
        <button type="button" class="btn btn-sm btn-secondary" data-restore-version="${escapeHtml(String(v.id || v.version_number))}">Ripristina</button>
      </div>`).join('')}</div>`;

    listEl.querySelectorAll('[data-restore-version]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const targetId = btn.dataset.restoreVersion;
        btn.disabled = true;
        try {
          await restoreAssistantProfileVersion(targetId);
          close();
          showToast('Versione ripristinata (lo stato precedente è stato salvato nello storico).', 'success');
          onSaved?.();
          openAssistantProfileModal(onSaved);
        } catch (err) {
          btn.disabled = false;
          showToast(`Ripristino non riuscito: ${err.message}`, 'error');
        }
      });
    });
  }
  refreshVersions();

  wrap.querySelector('form').addEventListener('submit', (e) => {
    e.preventDefault();
    const note = wrap.querySelector('#ap-version-note')?.value.trim() || '';
    saveAssistantProfile(readDraftProfile(), { note });
    close();
    showToast('Istruzioni salvate. Valgono dalla prossima domanda.', 'success');
    onSaved?.();
  });
}
