// src/modules/settings.js
// Gestione Impostazioni stile macOS System Settings: Identità Brand, Dati Fiscali, Integrazioni Cloud/IA, Telegram e Manutenzione.

import { store } from '../services/store.js';
import { getSupabase } from '../services/supabase.js';
import { deleteAccount, performCleanSignOut } from '../services/auth.js';
import { aiDiagnose } from '../services/ai-client.js';
import {
  NODE_TYPE_META,
  upsertFact,
  upsertNode,
  upsertGraphRelationship,
  syncClientToBrain,
  recalculateAllEmbeddings,
} from '../services/brain.js';
import { reindexAllGestionaleEntities } from '../services/brain-entity-indexer.js';
import { recalculateDocumentEmbeddings } from '../services/brain-docs.js';
import { clearPersonalRagCache } from '../services/personal-rag.js';
import { AI_TIERS, VALID_PROVIDERS, normalizeRoutingConfig, normalizeProviderOrder } from '../services/ai-router.js';
import { openAssistantProfileModal } from './brain-profile.js';
import { openAiTracesModal } from './ai-traces-modal.js';
import { escapeHtml } from '../utils/formatters.js';
import { getUiMode, setUiMode } from '../utils/device.js';
import { showToast } from '../utils/toast.js';
import { icon } from '../utils/icons.js';
import {
  getTelegramIntegrationStatus,
  sendTelegramTestMessage,
  registerTelegramWebhook,
} from '../services/telegram.js';

const PROVIDER_LABELS = {
  openai: 'OpenAI (ChatGPT)',
  gemini: 'Google Gemini',
  anthropic: 'Claude (Anthropic)',
};

let lastDiagnoseSnapshot = {
  openai: [],
  gemini: [],
  anthropic: [],
  embeddingActive: null,
};

function detectCurrentEmbeddingInfo() {
  if (lastDiagnoseSnapshot.embeddingActive?.provider) {
    return `${PROVIDER_LABELS[lastDiagnoseSnapshot.embeddingActive.provider] || lastDiagnoseSnapshot.embeddingActive.provider} — ${lastDiagnoseSnapshot.embeddingActive.model}`;
  }
  const docs = store.getAll('brain_documents');
  const mems = store.getAll('brain_memories');
  const sources = new Set([
    ...docs.map(d => d.embedding_source).filter(Boolean),
    ...mems.map(m => m.embedding_source).filter(Boolean),
  ]);
  if (sources.has('openai')) return 'OpenAI — text-embedding-3-small (768 dim)';
  if (sources.has('gemini')) return 'Google Gemini — gemini-embedding-001 (768 dim)';
  if (sources.has('local')) return 'Locale deterministico (senza chiave cloud)';
  return 'Premi «Verifica IA» per rilevare il modello di embedding attivo sul server';
}

function buildTierModelOptionsHtml(tier, prefProvider, savedModel) {
  const autoDesc = tier === 'fast'
    ? 'Automatico per fascia (-mini / flash-lite / haiku)'
    : tier === 'strong'
      ? 'Automatico per fascia (gpt flagship / gemini-pro / sonnet-opus)'
      : 'Automatico per fascia (modello bilanciato standard)';

  const groups = [];
  const providersToInclude = VALID_PROVIDERS.includes(prefProvider) ? [prefProvider] : VALID_PROVIDERS;
  let foundSaved = false;

  for (const p of providersToInclude) {
    const models = lastDiagnoseSnapshot[p] || [];
    if (models.length > 0) {
      groups.push(`<optgroup label="${escapeHtml(PROVIDER_LABELS[p])}">
        ${models.map(m => {
          const sel = m === savedModel ? 'selected' : '';
          if (sel) foundSaved = true;
          return `<option value="${escapeHtml(m)}" ${sel}>${escapeHtml(m)}</option>`;
        }).join('')}
      </optgroup>`);
    }
  }

  const customSavedOpt = savedModel && !foundSaved
    ? `<option value="${escapeHtml(savedModel)}" selected>${escapeHtml(savedModel)} (override salvato)</option>`
    : '';

  return `<option value="" ${!savedModel ? 'selected' : ''}>${escapeHtml(autoDesc)}</option>${customSavedOpt}${groups.join('')}`;
}

export function renderSettings(container, router) {
  const settings = store.getSettings();
  const profile = store.getUserProfile();
  const targets = profile.nutrition_targets;
  const routing = normalizeRoutingConfig(settings.ai_routing);
  const tgStatus = getTelegramIntegrationStatus();

  const primaryVal = settings.primary_color || '#1D1D1F';
  const rawAccent = (settings.accent_color || '').trim();
  const accentVal = (!rawAccent || rawAccent.toLowerCase() === '#2563eb') ? '#0066CC' : rawAccent;

  container.innerHTML = `
    <div class="max-w-prose">
      <div id="settings-alert" class="notice ok font-semibold" hidden>
        Impostazioni salvate con successo.
      </div>

      <form id="settings-form">
        <!-- 0. Profilo Utente & Obiettivi Nutrizionali -->
        <div class="card">
          <div class="card-header">
            <div class="card-title">${icon('body', 15)} <span>Profilo Utente & Obiettivi Nutrizionali</span></div>
          </div>

          <div class="form-row">
            <div class="form-group flex-2">
              <label class="form-label" for="set-profile-display-name">Nome visualizzato</label>
              <input type="text" id="set-profile-display-name" class="form-input" value="${escapeHtml(profile.display_name || '')}" placeholder="es. Mario" />
            </div>
            <div class="form-group flex-1">
              <label class="form-label" for="set-target-calories">Target Calorie (kcal)</label>
              <input type="number" id="set-target-calories" class="form-input mono" min="800" max="8000" step="10" value="${targets.calories}" />
            </div>
          </div>

          <div class="form-row">
            <div class="form-group flex-1 form-group-last">
              <label class="form-label" for="set-target-protein">Proteine (g)</label>
              <input type="number" id="set-target-protein" class="form-input mono" min="20" max="500" step="1" value="${targets.protein}" />
            </div>
            <div class="form-group flex-1 form-group-last">
              <label class="form-label" for="set-target-carbs">Carboidrati (g)</label>
              <input type="number" id="set-target-carbs" class="form-input mono" min="0" max="1000" step="1" value="${targets.carbs}" />
            </div>
            <div class="form-group flex-1 form-group-last">
              <label class="form-label" for="set-target-fat">Grassi (g)</label>
              <input type="number" id="set-target-fat" class="form-input mono" min="10" max="300" step="1" value="${targets.fat}" />
            </div>
          </div>
        </div>

        <!-- 1. Identità App & Branding -->
        <div class="card">
          <div class="card-header">
            <div class="card-title">${icon('sliders', 15)} <span>Identità & Personalizzazione Grafica</span></div>
          </div>

          <div class="form-row">
            <div class="form-group flex-2">
              <label class="form-label" for="set-app-name">Nome dell'Applicazione *</label>
              <input type="text" id="set-app-name" class="form-input" value="${escapeHtml(settings.app_name || 'Gestionale')}" required />
            </div>

            <div class="form-group flex-1">
              <label class="form-label" for="set-primary-color-text">Colore Primario</label>
              <div class="color-swatch-field">
                <input type="color" id="set-primary-color" class="color-swatch-input" value="${escapeHtml(primaryVal)}" aria-label="Selettore colore primario" />
                <input type="text" id="set-primary-color-text" class="form-input mono" value="${escapeHtml(primaryVal)}" />
              </div>
            </div>

            <div class="form-group flex-1">
              <label class="form-label" for="set-accent-color-text">Colore Accento</label>
              <div class="color-swatch-field">
                <input type="color" id="set-accent-color" class="color-swatch-input" value="${escapeHtml(accentVal)}" aria-label="Selettore colore accento" />
                <input type="text" id="set-accent-color-text" class="form-input mono" value="${escapeHtml(accentVal)}" />
              </div>
            </div>
          </div>

          <div class="row-center mt-2">
            <div class="logo-preview-box" id="logo-preview-box">
              ${settings.logo_url ? `<img src="${escapeHtml(settings.logo_url)}" alt="Logo studio" />` : `<span class="text-tertiary">${icon('building', 24)}</span>`}
            </div>
            <div class="flex-1">
              <label class="form-label" for="set-logo-file">Logo Attività (usato su desktop, mobile e PDF)</label>
              <input type="file" id="set-logo-file" accept="image/png,image/jpeg,image/webp,image/svg+xml" class="form-input" />
              <div class="form-hint">Formati consigliati: PNG trasparente o SVG. Max 5 MB.</div>
            </div>
            ${settings.logo_url ? `
              <button type="button" id="remove-logo-btn" class="btn btn-sm btn-danger">Rimuovi Logo</button>
            ` : ''}
          </div>
        </div>

        <!-- 2. Dati Attività & Fiscali per i Preventivi -->
        <div class="card">
          <div class="card-header">
            <div class="card-title">${icon('building', 15)} <span>Intestazione & Dati Fiscali Emittente</span></div>
          </div>

          <div class="form-row">
            <div class="form-group flex-2">
              <label class="form-label" for="set-business-name">Nome Attività / Studio Professionale</label>
              <input type="text" id="set-business-name" class="form-input" value="${escapeHtml(settings.business_name || '')}" placeholder="es. Studio Sviluppo Software" />
            </div>
            <div class="form-group flex-2">
              <label class="form-label" for="set-owner-name">Titolare / Professionista</label>
              <input type="text" id="set-owner-name" class="form-input" value="${escapeHtml(settings.owner_name || '')}" placeholder="es. Mario Rossi" />
            </div>
          </div>

          <div class="form-row">
            <div class="form-group flex-2">
              <label class="form-label" for="set-address">Indirizzo</label>
              <input type="text" id="set-address" class="form-input" value="${escapeHtml(settings.address || '')}" placeholder="Via Dante 15" />
            </div>
            <div class="form-group flex-1">
              <label class="form-label" for="set-postal-code">CAP</label>
              <input type="text" id="set-postal-code" class="form-input mono" value="${escapeHtml(settings.postal_code || '')}" placeholder="20121" />
            </div>
            <div class="form-group flex-1">
              <label class="form-label" for="set-city">Città</label>
              <input type="text" id="set-city" class="form-input" value="${escapeHtml(settings.city || '')}" placeholder="Milano" />
            </div>
          </div>

          <div class="form-row">
            <div class="form-group flex-1">
              <label class="form-label" for="set-vat-number">Partita IVA</label>
              <input type="text" id="set-vat-number" class="form-input mono" value="${escapeHtml(settings.vat_number || '')}" placeholder="IT12345678901" />
            </div>
            <div class="form-group flex-1">
              <label class="form-label" for="set-fiscal-code">Codice Fiscale</label>
              <input type="text" id="set-fiscal-code" class="form-input mono" value="${escapeHtml(settings.fiscal_code || '')}" placeholder="RSSMRA80A01H501U" />
            </div>
            <div class="form-group flex-1">
              <label class="form-label" for="set-pec">PEC</label>
              <input type="email" id="set-pec" class="form-input" value="${escapeHtml(settings.pec || '')}" placeholder="studio@pec.it" />
            </div>
            <div class="form-group flex-1">
              <label class="form-label" for="set-sdi">Codice SDI</label>
              <input type="text" id="set-sdi" class="form-input mono" value="${escapeHtml(settings.sdi_code || '')}" placeholder="0000000" />
            </div>
          </div>

          <div class="form-row">
            <div class="form-group flex-1 form-group-last">
              <label class="form-label" for="set-email">Email di Contatto</label>
              <input type="email" id="set-email" class="form-input" value="${escapeHtml(settings.email || '')}" placeholder="contatto@studio.it" />
            </div>
            <div class="form-group flex-1 form-group-last">
              <label class="form-label" for="set-phone">Telefono</label>
              <input type="tel" id="set-phone" class="form-input mono" value="${escapeHtml(settings.phone || '')}" placeholder="+39 02 1234567" />
            </div>
          </div>
        </div>

        <!-- 3. Localizzazione & Parametri Economici -->
        <div class="card">
          <div class="card-header">
            <div class="card-title">${icon('quotes', 15)} <span>Parametri Economici & Fiscali Predefiniti</span></div>
          </div>

          <div class="form-row">
            <div class="form-group flex-1">
              <label class="form-label" for="set-currency">Valuta</label>
              <select id="set-currency" class="form-select">
                <option value="EUR" ${settings.currency === 'EUR' ? 'selected' : ''}>Euro (€)</option>
                <option value="USD" ${settings.currency === 'USD' ? 'selected' : ''}>Dollaro ($)</option>
                <option value="CHF" ${settings.currency === 'CHF' ? 'selected' : ''}>Franco Svizzero (CHF)</option>
                <option value="GBP" ${settings.currency === 'GBP' ? 'selected' : ''}>Sterlina (£)</option>
              </select>
            </div>
            <div class="form-group flex-1">
              <label class="form-label" for="set-timezone">Fuso Orario</label>
              <input type="text" id="set-timezone" class="form-input mono" value="${escapeHtml(settings.timezone || 'Europe/Rome')}" />
            </div>
            <div class="form-group flex-1">
              <label class="form-label" for="set-validity-days">Validità Predefinita Preventivi (Giorni)</label>
              <input type="number" id="set-validity-days" class="form-input mono" value="${settings.quote_default_validity_days || 30}" />
            </div>
          </div>

          <div class="form-row row-center mb-3">
            <div class="flex-1">
              <label class="checkbox-label">
                <input type="checkbox" id="set-levy-enabled" ${settings.fiscal_levy_enabled ? 'checked' : ''} />
                <span>Abilita Oneri / Cassa Previdenziale di default</span>
              </label>
            </div>
            <div class="form-group flex-2 form-group-last">
              <label class="form-label" for="set-levy-name">Dicitura Oneri</label>
              <input type="text" id="set-levy-name" class="form-input" value="${escapeHtml(settings.fiscal_levy_name || 'Cassa Previdenziale')}" />
            </div>
            <div class="form-group flex-1 form-group-last">
              <label class="form-label" for="set-levy-percent">Aliquota Oneri (%)</label>
              <input type="number" id="set-levy-percent" class="form-input mono" step="0.1" value="${settings.fiscal_levy_percent || 4.0}" />
            </div>
          </div>

          <div class="form-row row-center mb-3">
            <div class="flex-1">
              <label class="checkbox-label">
                <input type="checkbox" id="set-vat-enabled" ${settings.vat_enabled ? 'checked' : ''} />
                <span>Abilita IVA di default</span>
              </label>
            </div>
            <div class="form-group flex-1 form-group-last">
              <label class="form-label" for="set-vat-percent">Aliquota IVA Standard (%)</label>
              <input type="number" id="set-vat-percent" class="form-input mono" step="0.1" value="${settings.vat_percent || 22.0}" />
            </div>
          </div>

          <div class="form-group form-group-last">
            <label class="form-label" for="set-default-conditions">Condizioni Contrattuali Predefinite (PDF)</label>
            <textarea id="set-default-conditions" class="form-textarea" rows="2">${escapeHtml(settings.quote_default_conditions || '')}</textarea>
          </div>
        </div>

        <!-- 4. Integrazioni Esterne -->
        <div class="card">
          <div class="card-header">
            <div class="card-title">${icon('sliders', 15)} <span>Parametri Operativi & Integrazioni</span></div>
          </div>

          <div class="form-group max-w-search">
            <label class="form-label" for="set-dev-hourly-rate">Tariffa oraria sviluppo (€/h)</label>
            <input type="number" id="set-dev-hourly-rate" class="form-input mono" min="1" step="1" value="${settings.dev_hourly_rate || 50}" />
            <div class="form-hint">
              Confronta il profitto orario reale delle rivendite e le ore implicite dei preventivi con la tua tariffa.
            </div>
          </div>

          <div class="form-row">
            <div class="form-group flex-2">
              <label class="form-label" for="set-supabase-url">Supabase URL Progetto (Opzionale)</label>
              <input type="text" id="set-supabase-url" class="form-input mono" value="${escapeHtml(settings.supabase_url || '')}" placeholder="https://xyzcompany.supabase.co" />
            </div>
            <div class="form-group flex-2">
              <label class="form-label" for="set-supabase-key">Supabase Anon Key (Opzionale)</label>
              <input type="password" id="set-supabase-key" class="form-input mono" value="${escapeHtml(settings.supabase_anon_key || '')}" placeholder="eyJhbG..." />
            </div>
          </div>

          <div class="connector-grid">
            <div class="surface-box">
              <div class="row-between mb-2">
                <span class="font-semibold text-base text-primary">Google Calendar (2-Way)</span>
                <span class="badge ${settings.google_calendar_connected ? 'badge-green' : 'badge-gray'}">
                  ${settings.google_calendar_connected ? 'Collegato' : 'Da collegare'}
                </span>
              </div>
              <div class="text-xs text-tertiary mb-2">
                Gestito tramite Edge Function sicura e OAuth. Risolve conflitti con timestamp prioritario.
              </div>
              <label class="checkbox-label text-sm">
                <input type="checkbox" id="set-gcal-connected" ${settings.google_calendar_connected ? 'checked' : ''} />
                <span>Abilita sincronizzazione Google Calendar</span>
              </label>
            </div>

            <div class="surface-box">
              <div class="row-between mb-2">
                <span class="font-semibold text-base text-primary">Notion To-do Connector</span>
                <span class="badge ${settings.notion_connected ? 'badge-green' : 'badge-gray'}">
                  ${settings.notion_connected ? 'Collegato' : 'Da collegare'}
                </span>
              </div>
              <div class="text-xs text-tertiary mb-2">
                Sincronizza to-do con database Notion (creazione, scadenze e completamento).
              </div>
              <label class="checkbox-label text-sm">
                <input type="checkbox" id="set-notion-connected" ${settings.notion_connected ? 'checked' : ''} />
                <span>Abilita sincronizzazione Notion</span>
              </label>
            </div>

            <div class="surface-box">
              <div class="row-between mb-2">
                <span class="font-semibold text-base text-primary">GitHub (Commits & PRs)</span>
                <span class="badge ${settings.github_token ? 'badge-green' : 'badge-blue'}">
                  ${settings.github_token ? 'Token Configurato' : 'Accesso Pubblico'}
                </span>
              </div>
              <div class="text-xs text-tertiary mb-2">
                I repo pubblici funzionano senza credenziali. Inserisci un token <code class="code-inline">repo</code> solo per repo privati.
              </div>
              <input type="password" id="set-github-token" class="form-input mono" value="${escapeHtml(settings.github_token || '')}" placeholder="ghp_xxxxxxxxxxxxxxxxxxxx" />
            </div>
          </div>
        </div>

        <!-- 4B. Integrazione Telegram Bot -->
        <div class="card" id="telegram-integration-card">
          <div class="card-header">
            <div>
              <div class="card-title">Integrazione Telegram Bot (Second Brain & Body Proattivo)</div>
              <div class="text-xs text-tertiary mt-1">
                Note vocali (.ogg), foto, log rapido Body (<code class="code-inline">20(10,10,10,10)</code>) e 4° Livello di Protezione con Inline Keyboard.
              </div>
            </div>
            <span id="telegram-status-badge" class="badge ${tgStatus.isConfigured ? 'badge-green' : 'badge-gray'}">
              ${tgStatus.isConfigured ? 'Attivo e Connesso' : 'Da configurare'}
            </span>
          </div>

          <div class="form-group">
            <label class="form-label" for="telegram-webhook-url-display">Webhook URL Supabase Edge Function</label>
            <div class="row-center">
              <input
                type="text"
                id="telegram-webhook-url-display"
                class="form-input mono flex-1"
                readonly
                value="${escapeHtml(tgStatus.webhookUrl)}"
              />
              <button type="button" id="copy-tg-webhook-btn" class="btn btn-sm btn-secondary">Copia URL</button>
              <button type="button" id="register-tg-webhook-btn" class="btn btn-sm btn-secondary" title="Chiama setWebhook sulle API di Telegram">
                Collega Webhook
              </button>
            </div>
          </div>

          <div class="form-row">
            <div class="form-group flex-2">
              <label class="form-label" for="set-telegram-bot-token">TELEGRAM_BOT_TOKEN (da @BotFather o Supabase Secrets)</label>
              <input
                type="password"
                id="set-telegram-bot-token"
                class="form-input mono"
                value="${escapeHtml(settings.telegram_bot_token || '')}"
                placeholder="123456789:ABCdefGHIjklMNOpqrSTUvwxYZ"
              />
            </div>
            <div class="form-group flex-1">
              <label class="form-label" for="set-telegram-user-id">TELEGRAM_ALLOWED_USER_ID (Tuo ID Telegram)</label>
              <input
                type="text"
                id="set-telegram-user-id"
                class="form-input mono"
                value="${escapeHtml(settings.telegram_allowed_user_id || '')}"
                placeholder="es. 123456789"
              />
            </div>
          </div>

          <div class="row-between pt-3 border-top-subtle">
            <div class="text-xs text-tertiary">
              Cron Proattività: <code class="code-inline">?action=morning_brief</code> (08:30) • <code class="code-inline">?action=evening_check</code> (21:30)
            </div>
            <div class="cluster-sm">
              <span id="telegram-test-feedback" class="text-sm font-semibold"></span>
              <button type="button" id="telegram-test-msg-btn" class="btn btn-sm btn-primary">
                Invia messaggio di test
              </button>
            </div>
          </div>
        </div>

        <div class="row-end mb-4">
          <button type="submit" class="btn btn-primary btn-lg">
            ${icon('check', 15)}
            <span>Salva Impostazioni</span>
          </button>
        </div>
      </form>

      <!-- Interfaccia: Computer / Telefono -->
      <div class="card" id="ui-mode-card">
        <div class="card-header">
          <div class="card-title">${icon('sliders', 15)} <span>Interfaccia</span></div>
        </div>
        <p class="muted mb-3">
          Su schermi stretti l'app usa automaticamente l'interfaccia per telefono. Qui puoi provarla anche dal computer, o forzare una delle due su questo dispositivo.
          Adesso: <strong class="text-primary">${getUiMode() === 'auto' ? 'automatica' : getUiMode() === 'mobile' ? 'sempre telefono' : 'sempre computer'}</strong>.
        </p>
        <div class="cluster-sm">
          <button type="button" class="btn btn-secondary" data-ui-mode="mobile">Passa a UI Mobile</button>
          <button type="button" class="btn btn-secondary" data-ui-mode="auto" ${getUiMode() === 'auto' ? 'disabled' : ''}>Torna alla scelta automatica</button>
        </div>
      </div>

      <!-- 5. Gestione Dati, Reset ed Eliminazione Account -->
      <div class="card danger-zone-card card-mb-0">
        <div class="card-header">
          <div class="card-title text-danger">${icon('trash', 15)} <span>Gestione Dati & Account</span></div>
        </div>
        <p class="muted mb-3">
          I dati sono sincronizzati nel tuo cloud (Supabase) su tutti i dispositivi. L'azzeramento cancella i dati operativi; l'eliminazione dell'account rimuove definitivamente il tuo profilo, tutti i dati e gli allegati archiviati.
        </p>
        <div class="cluster-sm">
          <button type="button" id="reset-all-data-btn" class="btn btn-secondary">
            Azzera Tutti i Dati
          </button>
          <button type="button" id="delete-account-btn" class="btn btn-danger">
            Elimina Account Definitivamente
          </button>
        </div>
      </div>
    </div>
  `;

  // Color picker sync
  const pColor = container.querySelector('#set-primary-color');
  const pColorText = container.querySelector('#set-primary-color-text');
  pColor.addEventListener('input', () => { pColorText.value = pColor.value; });
  pColorText.addEventListener('input', () => { pColor.value = pColorText.value; });

  const aColor = container.querySelector('#set-accent-color');
  const aColorText = container.querySelector('#set-accent-color-text');
  aColor.addEventListener('input', () => { aColorText.value = aColor.value; });
  aColorText.addEventListener('input', () => { aColor.value = aColorText.value; });

  // Upload Logo
  let newLogoDataUrl = settings.logo_url || '';
  const logoInput = container.querySelector('#set-logo-file');
  const logoBox = container.querySelector('#logo-preview-box');

  logoInput.addEventListener('change', (e) => {
    const file = e.target.files[0];
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      alert('Il file del logo supera i 5 MB consentiti.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      newLogoDataUrl = reader.result;
      logoBox.innerHTML = `<img src="${escapeHtml(newLogoDataUrl)}" alt="Logo studio" />`;
    };
    reader.readAsDataURL(file);
  });

  container.querySelector('#remove-logo-btn')?.addEventListener('click', () => {
    newLogoDataUrl = '';
    logoBox.innerHTML = `<span class="text-tertiary">${icon('building', 24)}</span>`;
  });

  container.querySelector('#settings-form').addEventListener('submit', (e) => {
    e.preventDefault();

    const updated = {
      app_name: container.querySelector('#set-app-name').value.trim() || 'Gestionale',
      primary_color: pColor.value,
      accent_color: aColor.value,
      logo_url: newLogoDataUrl,
      business_name: container.querySelector('#set-business-name').value.trim(),
      owner_name: container.querySelector('#set-owner-name').value.trim(),
      address: container.querySelector('#set-address').value.trim(),
      postal_code: container.querySelector('#set-postal-code').value.trim(),
      city: container.querySelector('#set-city').value.trim(),
      vat_number: container.querySelector('#set-vat-number').value.trim(),
      fiscal_code: container.querySelector('#set-fiscal-code').value.trim(),
      pec: container.querySelector('#set-pec').value.trim(),
      sdi_code: container.querySelector('#set-sdi').value.trim(),
      email: container.querySelector('#set-email').value.trim(),
      phone: container.querySelector('#set-phone').value.trim(),
      currency: container.querySelector('#set-currency').value,
      timezone: container.querySelector('#set-timezone').value.trim(),
      quote_default_validity_days: parseInt(container.querySelector('#set-validity-days').value, 10) || 30,
      fiscal_levy_enabled: container.querySelector('#set-levy-enabled').checked,
      fiscal_levy_name: container.querySelector('#set-levy-name').value.trim() || 'Cassa Previdenziale',
      fiscal_levy_percent: parseFloat(container.querySelector('#set-levy-percent').value) || 0,
      vat_enabled: container.querySelector('#set-vat-enabled').checked,
      vat_percent: parseFloat(container.querySelector('#set-vat-percent').value) || 0,
      quote_default_conditions: container.querySelector('#set-default-conditions').value.trim(),
      dev_hourly_rate: parseFloat(container.querySelector('#set-dev-hourly-rate').value) || 50,
      supabase_url: container.querySelector('#set-supabase-url').value.trim(),
      supabase_anon_key: container.querySelector('#set-supabase-key').value.trim(),
      google_calendar_connected: container.querySelector('#set-gcal-connected').checked,
      notion_connected: container.querySelector('#set-notion-connected').checked,
      github_token: container.querySelector('#set-github-token').value.trim(),
      telegram_bot_token: container.querySelector('#set-telegram-bot-token')?.value.trim() || '',
      telegram_allowed_user_id: container.querySelector('#set-telegram-user-id')?.value.trim() || '',
      telegram_connected: Boolean(
        container.querySelector('#set-telegram-bot-token')?.value.trim() &&
        container.querySelector('#set-telegram-user-id')?.value.trim()
      ),
    };

    store.updateUserProfile({
      display_name: container.querySelector('#set-profile-display-name')?.value.trim() || '',
      nutrition_targets: {
        calories: parseInt(container.querySelector('#set-target-calories')?.value, 10) || 2200,
        protein: parseInt(container.querySelector('#set-target-protein')?.value, 10) || 150,
        carbs: parseInt(container.querySelector('#set-target-carbs')?.value, 10) || 220,
        fat: parseInt(container.querySelector('#set-target-fat')?.value, 10) || 70,
      },
    });
    store.updateSettings(updated);

    // Associa il chat_id Telegram dell'utente in `telegram_bot_subscribers` per il routing multi-utente
    const tgChatIdNum = parseInt(updated.telegram_allowed_user_id, 10);
    if (Number.isFinite(tgChatIdNum) && tgChatIdNum > 0 && store.currentUserId) {
      const sb = getSupabase();
      sb?.from('telegram_bot_subscribers')
        .upsert(
          { chat_id: tgChatIdNum, user_id: store.currentUserId, is_authorized: true },
          { onConflict: 'chat_id' },
        )
        .then(({ error }) => {
          if (error) console.warn('Collegamento subscriber Telegram non riuscito:', error.message);
        });
    }

    router?.applyTheme?.();
    renderSettings(container, router);
    showToast('Impostazioni salvate con successo.', 'success');

    const alertEl = container.querySelector('#settings-alert');
    if (alertEl) {
      alertEl.hidden = false;
      setTimeout(() => { alertEl.hidden = true; }, 3200);
    }
  });

  // Avanzate • Second Brain
  const advFeedback = (msg, kind = 'ok') => {
    const box = container.querySelector('#brain-advanced-feedback');
    if (box) box.innerHTML = `<div class="notice ${kind}">${escapeHtml(msg)}</div>`;
  };
  container.querySelector('#adv-profile-btn')?.addEventListener('click', () => openAssistantProfileModal());
  container.querySelector('#adv-traces-btn')?.addEventListener('click', () => openAiTracesModal());
  container.querySelector('#settings-open-traces-btn')?.addEventListener('click', () => openAiTracesModal());
  container.querySelector('#set-ai-cache-enabled')?.addEventListener('change', (e) => {
    store.updateSettings({ ai_cache_enabled: Boolean(e.currentTarget.checked) });
  });
  container.querySelector('#clear-ai-cache-btn')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const res = await clearPersonalRagCache();
      showToast(
        res.clearedCloud
          ? 'Cache risposte svuotata (locale e cloud).'
          : 'Cache risposte locale svuotata.',
        'success',
        3000,
      );
    } catch (err) {
      showToast(err?.message || 'Impossibile svuotare la cache risposte.', 'error', 5000);
    } finally {
      btn.disabled = false;
    }
  });

  // Sincronizzazione controlli Router Modelli per fascia
  function refreshTierSelects() {
    for (const tier of Object.keys(AI_TIERS)) {
      const provSel = container.querySelector(`#ai-tier-${tier}-provider`);
      const modSel = container.querySelector(`#ai-tier-${tier}-select`);
      const modCustom = container.querySelector(`#ai-tier-${tier}-custom`);
      if (!provSel || !modSel || !modCustom) continue;
      modSel.innerHTML = buildTierModelOptionsHtml(tier, provSel.value, modCustom.value.trim());
    }
    const embLabel = container.querySelector('#ai-embedding-active-label');
    if (embLabel) embLabel.textContent = detectCurrentEmbeddingInfo();
  }

  for (const tier of Object.keys(AI_TIERS)) {
    const provSel = container.querySelector(`#ai-tier-${tier}-provider`);
    const modSel = container.querySelector(`#ai-tier-${tier}-select`);
    const modCustom = container.querySelector(`#ai-tier-${tier}-custom`);
    provSel?.addEventListener('change', () => {
      if (modSel && modCustom) {
        modSel.innerHTML = buildTierModelOptionsHtml(tier, provSel.value, modCustom.value.trim());
      }
    });
    modSel?.addEventListener('change', () => {
      if (modCustom) modCustom.value = modSel.value;
    });
    modCustom?.addEventListener('input', () => {
      if (modSel) {
        const val = modCustom.value.trim();
        if ([...modSel.options].some(o => o.value === val)) modSel.value = val;
      }
    });
  }
  container.querySelector('#adv-index-entities-btn')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const status = container.querySelector('#adv-index-entities-status');
    btn.disabled = true;
    try {
      const stats = await reindexAllGestionaleEntities({
        onProgress: ({ done, total, label }) => {
          if (status) status.textContent = total > 0 ? `${done}/${total}${label ? ` · ${label}` : ''}…` : '';
        },
      });
      if (status) status.textContent = '';
      const summary = `Indicizzati ${stats.total} record (${stats.counts.clients} clienti, ${stats.counts.quotes} preventivi, ${stats.counts.appointments} appuntamenti, ${stats.counts.bodyDays} giornate Body): ${stats.created} creati, ${stats.updated} aggiornati, ${stats.unchanged} invariati${stats.removedOrphans ? `, ${stats.removedOrphans} obsoleti rimossi` : ''}${stats.source ? ` [vettori: ${stats.source}]` : ''}.`;
      if (stats.errors.length > 0) {
        advFeedback(`${summary} Errori (${stats.errors.length}): ${stats.errors.slice(0, 3).join(' · ')}`, 'warn');
      } else {
        advFeedback(summary, 'ok');
      }
    } catch (err) {
      if (status) status.textContent = '';
      advFeedback(`Indicizzazione non riuscita: ${err?.message || String(err)}`, 'err');
    } finally {
      btn.disabled = false;
    }
  });
  container.querySelector('#adv-sync-clients-btn')?.addEventListener('click', () => {
    const clients = store.getAll('clients');
    clients.forEach(c => syncClientToBrain(c));
    advFeedback(`Aggiornati nel Second Brain ${clients.length} clienti.`);
  });
  container.querySelector('#manual-fact-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const res = upsertFact({
      subject: container.querySelector('#mf-subject').value.trim(),
      fact_key: container.querySelector('#mf-key').value.trim(),
      fact_value: container.querySelector('#mf-value').value.trim(),
      category: container.querySelector('#mf-category').value,
    });
    if (!res) { advFeedback('Compila tutti i campi del fatto.', 'err'); return; }
    e.target.reset();
    advFeedback(res.action === 'superseded'
      ? `Fatto aggiornato: ${res.fact_key} = ${res.fact_value} (il valore di prima è nello storico).`
      : `Fatto salvato: ${res.fact_key} = ${res.fact_value}.`);
  });
  container.querySelector('#manual-node-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const node = upsertNode({ label: container.querySelector('#mn-label').value.trim(), node_type: container.querySelector('#mn-type').value });
    if (!node) { advFeedback('Scrivi il nome del nodo.', 'err'); return; }
    e.target.reset();
    advFeedback(`Nodo aggiunto alla mappa: ${node.label}.`);
  });
  container.querySelector('#manual-edge-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const res = upsertGraphRelationship({
      source: container.querySelector('#me-source').value.trim(),
      source_type: container.querySelector('#me-source-type').value,
      target: container.querySelector('#me-target').value.trim(),
      target_type: container.querySelector('#me-target-type').value,
      relation_type: container.querySelector('#me-relation').value,
      evidence: 'Aggiunto a mano dalle Impostazioni',
    });
    if (!res) { advFeedback('I due nodi devono avere nomi diversi.', 'err'); return; }
    e.target.reset();
    advFeedback(`Collegamento salvato: ${res.sourceNode.label} → ${res.targetNode.label}.`);
  });
  container.querySelector('#adv-recalc-embeddings-btn')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const status = container.querySelector('#adv-recalc-status');
    btn.disabled = true;
    try {
      const notes = await recalculateAllEmbeddings({ onProgress: ({ done, total }) => { status.textContent = `Note: ${done} di ${total}…`; } });
      const docs = await recalculateDocumentEmbeddings({ onProgress: ({ done, total }) => { status.textContent = `Documenti: ${done} di ${total} pezzi…`; } });
      status.textContent = '';
      advFeedback(`Fatto: ricalcolate ${notes.updated} note${notes.factsUpdated ? `, ${notes.factsUpdated} fatti` : ''} e ${docs.updated} pezzi di documenti${notes.source || docs.source ? ` (fornitore: ${notes.source || docs.source})` : ''}.`);
    } catch (err) {
      status.textContent = '';
      advFeedback(`Non riuscito: ${err.message}`, 'err');
    } finally {
      btn.disabled = false;
    }
  });

  container.querySelectorAll('[data-ui-mode]').forEach(btn => {
    btn.addEventListener('click', () => setUiMode(btn.getAttribute('data-ui-mode')));
  });

  container.querySelector('#reset-all-data-btn').addEventListener('click', () => {
    if (confirm('ATTENZIONE: Questa azione cancellerà permanentemente TUTTI i dati inseriti (clienti, preventivi, to-do, spese, impostazioni). Procedere?')) {
      store.clearAll();
      setTimeout(() => location.reload(), 2500);
      alert('Installazione azzerata. La pagina si ricaricherà tra pochi secondi.');
    }
  });

  container.querySelector('#delete-account-btn')?.addEventListener('click', async (ev) => {
    const first = confirm(
      'ATTENZIONE: Vuoi eliminare definitivamente il tuo account?\n\n' +
      'Tutti i tuoi dati, documenti, preventivi, allegati e credenziali verranno rimossi in modo irreversibile.',
    );
    if (!first) return;
    const typed = prompt('Seconda conferma obbligatoria: scrivi ELIMINA in maiuscolo per procedere.');
    if (String(typed || '').trim() !== 'ELIMINA') {
      showToast('Eliminazione account annullata.', 'info', 3000);
      return;
    }

    const btn = ev.currentTarget;
    btn.disabled = true;
    btn.textContent = 'Eliminazione in corso…';
    try {
      await deleteAccount();
      await performCleanSignOut({ clearUserCache: true });
      showToast('Account eliminato definitivamente.', 'success', 2500);
      location.reload();
    } catch (err) {
      btn.disabled = false;
      btn.textContent = 'Elimina Account Definitivamente';
      showToast(err?.message || 'Impossibile eliminare l\'account.', 'error', 6000);
    }
  });

  // Telegram Bot
  const setTgFeedback = (text, toneClass) => {
    const fb = container.querySelector('#telegram-test-feedback');
    if (!fb) return;
    fb.className = `text-sm font-semibold ${toneClass}`;
    fb.textContent = text;
  };

  container.querySelector('#copy-tg-webhook-btn')?.addEventListener('click', () => {
    const urlInput = container.querySelector('#telegram-webhook-url-display');
    if (urlInput && navigator.clipboard) {
      navigator.clipboard.writeText(urlInput.value);
      setTgFeedback('✓ Webhook URL copiato', 'text-success');
    }
  });

  container.querySelector('#register-tg-webhook-btn')?.addEventListener('click', async () => {
    const tokenVal = container.querySelector('#set-telegram-bot-token')?.value.trim() || '';
    try {
      setTgFeedback('Registrazione webhook in corso...', 'text-tertiary');
      await registerTelegramWebhook(tokenVal);
      setTgFeedback('✓ Webhook collegato a Telegram', 'text-success');
      const badge = container.querySelector('#telegram-status-badge');
      if (badge) {
        badge.className = 'badge badge-green';
        badge.textContent = 'Attivo e Connesso';
      }
    } catch (err) {
      setTgFeedback(err.message, 'text-danger');
    }
  });

  container.querySelector('#ai-diagnose-btn')?.addEventListener('click', async (ev) => {
    const btn = ev.currentTarget;
    const out = container.querySelector('#ai-diagnose-result');
    btn.disabled = true;
    out.innerHTML = '<div class="muted">Controllo connettività e scoperta modelli in corso…</div>';
    try {
      const localUpdates = {};
      const typedGem = container.querySelector('#set-gemini-key')?.value.trim();
      const typedOa = container.querySelector('#set-openai-key')?.value.trim();
      const typedAnt = container.querySelector('#set-anthropic-key')?.value.trim();
      const cur = store.getSettings();
      if (typedGem !== undefined && typedGem !== cur.gemini_api_key) localUpdates.gemini_api_key = typedGem;
      if (typedOa !== undefined && typedOa !== cur.openai_api_key) localUpdates.openai_api_key = typedOa;
      if (typedAnt !== undefined && typedAnt !== cur.anthropic_api_key) localUpdates.anthropic_api_key = typedAnt;
      if (Object.keys(localUpdates).length > 0) store.updateSettings(localUpdates);

      const r = await aiDiagnose();
      lastDiagnoseSnapshot = {
        openai: r.openai?.availableModels?.chat || [],
        gemini: r.gemini?.availableModels?.chat || r.availableModels?.chat || [],
        anthropic: r.anthropic?.availableModels?.chat || [],
        embeddingActive: r.embeddingActive || null,
      };
      refreshTierSelects();

      const esc = (t) => String(t ?? '').replace(/</g, '&lt;');
      if (!r.ok && !r.gemini && !r.openai && !r.anthropic) {
        out.innerHTML = `<div class="notice err">L'IA non funziona: ${esc(r.message || 'risposta non valida')}</div>`;
      } else {
        const prefix = r.via === 'direct' ? 'Chiavi personali locali' : 'Server Cloud';
        const attivi = [['OpenAI', r.openai], ['Gemini', r.gemini], ['Claude', r.anthropic]].filter(([, d]) => d && d.code !== 'no_api_key');
        const righe = attivi.map(([nome, d], i) => {
          const ruolo = i === 0 ? 'principale' : 'riserva';
          if (d.ok && d.probeOk !== false) {
            const countChat = d.availableModels?.chat?.length || 0;
            return `<div class="notice ok"><strong>${nome}</strong> (${ruolo} · ${prefix}) attivo. Modello rapido: <strong class="mono">${esc(d.generateModel || d.model || '?')}</strong>${d.strongModel || d.generateStrongModel ? ` · potente: <strong class="mono">${esc(d.strongModel || d.generateStrongModel)}</strong>` : ''}${countChat ? ` · <span class="mono">${countChat} modelli scoperti</span>` : ''}${d.ms ? ` — <span class="mono">${(d.ms / 1000).toFixed(1)}s</span>` : ''}.</div>`;
          }
          return `<div class="notice ${i === 0 ? 'err' : 'warn'}"><strong>${nome}</strong> (${ruolo}) non disponibile: ${esc(d.message || 'errore sconosciuto')}</div>`;
        });
        const funzionanti = attivi.filter(([, d]) => d.ok && d.probeOk !== false).map(([nome]) => nome);
        let verdetto;
        if (!attivi.length) verdetto = '<div class="notice err"><strong>In sintesi:</strong> nessuna chiave IA è configurata.</div>';
        else if (!funzionanti.length) verdetto = '<div class="notice err"><strong>In sintesi:</strong> nessun fornitore risponde, l\'assistente non può funzionare.</div>';
        else if (funzionanti[0] === attivi[0][0]) verdetto = `<div class="notice ok"><strong>In sintesi:</strong> l'assistente funziona con <strong>${funzionanti[0]}</strong>${funzionanti.length > 1 ? ', con fallback automatico attivo. Le tendine del Router Modelli qui sotto sono state popolate.' : '. Le tendine del Router Modelli qui sotto sono state popolate.'}</div>`;
        else verdetto = `<div class="notice warn"><strong>In sintesi:</strong> il principale non risponde; sta lavorando la riserva (<strong>${funzionanti[0]}</strong>).</div>`;
        out.innerHTML = righe.join('') + verdetto;
      }
    } catch (err) {
      out.innerHTML = `<div class="notice err">${String(err.message || err).replace(/</g, '&lt;')}</div>`;
    } finally {
      btn.disabled = false;
    }
  });

  container.querySelector('#telegram-test-msg-btn')?.addEventListener('click', async () => {
    const tokenVal = container.querySelector('#set-telegram-bot-token')?.value.trim() || '';
    const chatIdVal = container.querySelector('#set-telegram-user-id')?.value.trim() || '';
    try {
      setTgFeedback('Invio messaggio di test...', 'text-tertiary');
      await sendTelegramTestMessage({ botToken: tokenVal, chatId: chatIdVal });
      setTgFeedback('✓ Messaggio di test inviato su Telegram', 'text-success');
      const badge = container.querySelector('#telegram-status-badge');
      if (badge) {
        badge.className = 'badge badge-green';
        badge.textContent = 'Attivo e Connesso';
      }
    } catch (err) {
      setTgFeedback(err.message, 'text-danger');
    }
  });
}
