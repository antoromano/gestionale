// src/services/food-vision-byok.js
// Stima Foto IA Vision BYOK (Bring Your Own Key):
// - La chiave API personale (`vision_provider`, `vision_api_key`) è salvata SOLO localmente sul dispositivo
//   tramite `LOCAL_ONLY_SETTINGS` / `localCache.saveDeviceSecrets()` (mai sincronizzata su Supabase).
// - Se la chiave non è configurata, la chiamata viene completamente bypassata (0 richieste di rete).
// - Supporta Gemini, OpenAI e Claude + acquisizione foto nativa via `@capacitor/camera` o input file su Web.

import { Capacitor } from '@capacitor/core';
import { store } from './store.js';

export const VISION_PROVIDERS = [
  { id: 'gemini', label: 'Google Gemini', placeholder: 'AIzaSy…', model: 'gemini-2.5-flash' },
  { id: 'openai', label: 'OpenAI (GPT-4o mini)', placeholder: 'sk-…', model: 'gpt-4o-mini' },
  { id: 'claude', label: 'Anthropic Claude', placeholder: 'sk-ant-…', model: 'claude-3-5-haiku-latest' },
];

const VISION_PROMPT = `Analizza questa foto di un piatto o alimento.
Stima gli ingredienti visibili con quantità approssimative in grammi (o ml/pz) e i relativi valori nutrizionali.
Rispondi ESCLUSIVAMENTE con un oggetto JSON valido (senza markdown né testo extra) con questa struttura:
{
  "items": [
    {
      "name": "Nome alimento in italiano",
      "quantity": 150,
      "unit": "g",
      "calories_kcal": 240,
      "protein_g": 32,
      "carbs_g": 0,
      "fat_g": 5
    }
  ],
  "notes": "Breve nota su eventuali condimenti o incertezze"
}`;

export class VisionByokNotConfiguredError extends Error {
  constructor() {
    super('Chiave API Foto IA (BYOK) non configurata. Inseriscila in ⚙ Impostazioni Nutrizione.');
    this.name = 'VisionByokNotConfiguredError';
    this.code = 'VISION_BYOK_NOT_CONFIGURED';
  }
}

export function getVisionByokConfig() {
  const s = store.getSettings();
  const provider = ['gemini', 'openai', 'claude'].includes(s.vision_provider) ? s.vision_provider : 'gemini';
  const apiKey = String(s.vision_api_key || '').trim();
  return {
    provider,
    apiKey,
    isConfigured: Boolean(apiKey),
  };
}

export function saveVisionByokConfig({ provider = 'gemini', apiKey = '' } = {}) {
  const cleanProvider = ['gemini', 'openai', 'claude'].includes(provider) ? provider : 'gemini';
  const cleanKey = String(apiKey || '').trim();
  // `vision_provider` e `vision_api_key` sono in LOCAL_ONLY_SETTINGS -> salvati SOLO localmente sul dispositivo
  store.updateSettings({
    vision_provider: cleanProvider,
    vision_api_key: cleanKey,
  });
  return getVisionByokConfig();
}

/** Acquisisce una foto da fotocamera nativa (@capacitor/camera) oppure file input su Web. */
export async function captureFoodPhoto() {
  try {
    if (Capacitor.isNativePlatform()) {
      const { Camera, CameraResultType, CameraSource } = await import('@capacitor/camera');
      const photo = await Camera.getPhoto({
        quality: 75,
        width: 1280,
        allowEditing: false,
        resultType: CameraResultType.Base64,
        source: CameraSource.Prompt,
        promptLabelHeader: 'Foto del piatto',
        promptLabelPhoto: 'Scegli dalla libreria',
        promptLabelPicture: 'Scatta foto',
        promptLabelCancel: 'Annulla',
      });
      if (!photo?.base64String) return null;
      return {
        base64: photo.base64String,
        mimeType: `image/${photo.format === 'png' ? 'png' : 'jpeg'}`,
      };
    }
  } catch (err) {
    if (/cancel/i.test(String(err?.message || ''))) return null;
    throw err;
  }

  // Fallback Web / PWA: file input con capture="environment"
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.capture = 'environment';
    input.onchange = () => {
      const file = input.files?.[0];
      if (!file) { resolve(null); return; }
      const reader = new FileReader();
      reader.onload = () => {
        const dataUrl = String(reader.result || '');
        const match = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
        if (!match) { resolve(null); return; }
        resolve({ mimeType: match[1], base64: match[2] });
      };
      reader.onerror = () => reject(new Error('Impossibile leggere la foto selezionata.'));
      reader.readAsDataURL(file);
    };
    input.click();
  });
}

/** Estrae e normalizza l'elenco alimenti stimati dalla risposta testuale del modello Vision. */
export function parseVisionEstimateResponse(rawText = '') {
  const cleaned = String(rawText || '')
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  let parsed;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    const m = cleaned.match(/\{[\s\S]*\}/);
    if (!m) throw new Error('Risposta Vision non valida (JSON mancante).');
    parsed = JSON.parse(m[0]);
  }

  const rawItems = Array.isArray(parsed?.items) ? parsed.items : [];
  const items = rawItems
    .filter(it => it && String(it.name || '').trim())
    .map(it => {
      const unit = ['g', 'ml', 'pz'].includes(it.unit) ? it.unit : 'g';
      const quantity = Math.max(1, Math.round(Number(it.quantity) || (unit === 'pz' ? 1 : 100)));
      return {
        name: String(it.name).trim(),
        quantity,
        unit,
        calories_kcal: Math.max(0, Math.round(Number(it.calories_kcal) || 0)),
        protein_g: Math.max(0, Math.round((Number(it.protein_g) || 0) * 10) / 10),
        carbs_g: Math.max(0, Math.round((Number(it.carbs_g) || 0) * 10) / 10),
        fat_g: Math.max(0, Math.round((Number(it.fat_g) || 0) * 10) / 10),
      };
    });

  return {
    items,
    notes: String(parsed?.notes || '').trim(),
  };
}

/** Analizza la foto del piatto usando la chiave API personale dell'utente (BYOK). */
export async function analyzeFoodPhotoByok({ base64, mimeType = 'image/jpeg' } = {}, opts = {}) {
  const cfg = opts.config || getVisionByokConfig();
  if (!cfg?.apiKey) {
    throw new VisionByokNotConfiguredError();
  }
  if (!base64) {
    throw new Error('Immagine mancante.');
  }

  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    throw new Error('Fetch non disponibile in questo ambiente.');
  }

  let rawText = '';

  if (cfg.provider === 'gemini') {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(cfg.apiKey)}`;
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{
          parts: [
            { text: VISION_PROMPT },
            { inline_data: { mime_type: mimeType, data: base64 } },
          ],
        }],
        generationConfig: { temperature: 0.2, responseMimeType: 'application/json' },
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data?.error?.message || `Errore Gemini (HTTP ${res.status})`);
    rawText = data?.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('') || '';
  } else if (cfg.provider === 'openai') {
    const res = await fetchImpl('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${cfg.apiKey}`,
      },
      body: JSON.stringify({
        model: 'gpt-4o-mini',
        temperature: 0.2,
        response_format: { type: 'json_object' },
        messages: [{
          role: 'user',
          content: [
            { type: 'text', text: VISION_PROMPT },
            { type: 'image_url', image_url: { url: `data:${mimeType};base64,${base64}` } },
          ],
        }],
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data?.error?.message || `Errore OpenAI (HTTP ${res.status})`);
    rawText = data?.choices?.[0]?.message?.content || '';
  } else if (cfg.provider === 'claude') {
    const res = await fetchImpl('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': cfg.apiKey,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true',
      },
      body: JSON.stringify({
        model: 'claude-3-5-haiku-latest',
        max_tokens: 800,
        messages: [{
          role: 'user',
          content: [
            { type: 'image', source: { type: 'base64', media_type: mimeType, data: base64 } },
            { type: 'text', text: VISION_PROMPT },
          ],
        }],
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data?.error?.message || `Errore Claude (HTTP ${res.status})`);
    rawText = data?.content?.map(c => c.text || '').join('') || '';
  } else {
    throw new Error(`Provider Vision non supportato: ${cfg.provider}`);
  }

  return parseVisionEstimateResponse(rawText);
}

/** Verifica la validità della chiave API Vision BYOK con una richiesta leggera. */
export async function testVisionByokKey({ provider, apiKey }, opts = {}) {
  const cleanKey = String(apiKey || '').trim();
  if (!cleanKey) throw new VisionByokNotConfiguredError();
  const fetchImpl = opts.fetchImpl || globalThis.fetch;

  if (provider === 'gemini') {
    const res = await fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash?key=${encodeURIComponent(cleanKey)}`);
    if (!res.ok) throw new Error(`Chiave Gemini non valida (HTTP ${res.status}).`);
    return { ok: true, provider };
  }
  if (provider === 'openai') {
    const res = await fetchImpl('https://api.openai.com/v1/models', {
      headers: { Authorization: `Bearer ${cleanKey}` },
    });
    if (!res.ok) throw new Error(`Chiave OpenAI non valida (HTTP ${res.status}).`);
    return { ok: true, provider };
  }
  if (provider === 'claude') {
    const res = await fetchImpl('https://api.anthropic.com/v1/models', {
      headers: {
        'x-api-key': cleanKey,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true',
      },
    });
    if (!res.ok) throw new Error(`Chiave Claude non valida (HTTP ${res.status}).`);
    return { ok: true, provider };
  }
  throw new Error('Provider non supportato.');
}
