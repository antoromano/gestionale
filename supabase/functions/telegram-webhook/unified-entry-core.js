// COPIA GENERATA da src/services/unified-entry-core.js con scripts/sync-edge-shared.mjs: NON modificare qui.
// src/services/unified-entry-core.js
// Regole pure del Router d'Intento a 3 Livelli (Livello 1: 0 token | Livello 2: prompt/normalizzazione multi-intento | Livello 3: ambito automatico).
// Modulo PURO: zero dipendenze da store, DOM, rete o Deno. Condivisibile tra app desktop, mobile, test e Telegram Edge Function.

const TABULAR_EXT_RE = /\.(csv|tsv)$/i;
const DOC_EXT_RE = /\.(pdf|md|markdown|txt)$/i;
const IMAGE_EXT_RE = /\.(png|jpe?g|webp|heic|gif)$/i;

// Segnali chiari di una domanda/analisi pura (senza azioni di salvataggio)
const PURE_QUESTION_START_RE = /^(?:cosa|che\s+cosa|come|quando|quanto|quanti|quante|chi|dove|perch[eé]|qual\s+[eè]|quale|quali|dimmi|spiegami|riassumi|elenca|elencami|mostrami|confronta|analizza|valuta|suggeriscimi|consigliami|preparami|che\s+regole|che\s+accordi|quali\s+sono|hai\s+notizie|ti\s+ricordi|ricordi\s+(?:cosa|quanto|quando|dove|come|chi|qual))\b/i;

// Segnali di scrittura/cattura operativa o memorizzazione esplicita
const CAPTURE_ACTION_RE = /\b(?:segna|segnami|registra|aggiungi|salva|memorizza|annota|inserisci|crea|ricordami\s+di|ricordati\s+che|da\s+(?:oggi|domani|questa\s+settimana)|ho\s+(?:speso|pagato|incassato|dormito|mangiato|fatto|comprato|venduto|pesato)|spes[oi]|pagat[oi]|incassat[oi]|dormit[oi]|peso\s+\d|sonno\s+\d|\d+\s*(?:€|euro)\b|pull[\s-]?up|dips|push[\s-]?up|affondi|squat|stacchi|ricetta\s*:|mi\s+chiamo|sono\s+un[oa]?\s+(?:sviluppat|freelanc|designer|consulente|imprenditor)|la\s+mia\s+tariffa|non\s+mangio|sono\s+intollerante|sono\s+allergico)\b/i;

// Notazione allenamento compatta (es. 20(10,10,10))
const WORKOUT_NOTATION_RE = /\d*\s*\(\s*\d+(?:\s*,\s*\d+)+\s*\)/;

// Input breve tipo quantità + alimento/voce (es. "250g riso basmati, 200ml latte intero")
const LOOKUP_QTY_RE = /(?:^|[,+;]\s*|\be\s+)\d+(?:[.,]\d+)?\s*(?:kg|gr|g|mg|hg|ml|cl|dl|lt|l|pz|porzion[ei]|scoop|fett[ae]|cucchiai[o]?|uov[ao])\b/i;

// Frasi composte che contengono SIA un segnale operativo SIA una domanda
const COMPOUND_QUESTION_RE = /(?:\?\s*$|\b(?:e\s+)?(?:dimmi|quanto\s+avevo|cosa\s+ho|quanti|quale|quando\s+ho|riassumi|confronta)\b)/i;

/**
 * Classifica un allegato (File o metadato `{ name, type, previewText }`) a 0 token.
 * @returns {'tabular_import'|'archive_document'|'image'|'unknown'}
 */
export function classifyAttachmentKind(file = {}) {
  const name = String(file?.name || '').trim();
  const mime = String(file?.type || '').toLowerCase();
  if (TABULAR_EXT_RE.test(name) || mime.includes('csv') || mime.includes('tab-separated')) {
    return 'tabular_import';
  }
  if (/\.json$/i.test(name) || mime.includes('json')) {
    const sample = String(file?.previewText || '').trim();
    // Export chat (ChatGPT/Claude/Gemini) → Archivio; array di record piatti → Import Mapper Raccolte
    if (/"mapping"\s*:|"chat_messages"\s*:|"safeHtmlItem"\s*:/.test(sample)) {
      return 'archive_document';
    }
    if (sample.startsWith('[') || /"(?:foods|items|rows|data)"\s*:\s*\[/.test(sample)) {
      return 'tabular_import';
    }
    return 'archive_document';
  }
  if (DOC_EXT_RE.test(name) || mime.includes('pdf') || mime.startsWith('text/')) {
    return 'archive_document';
  }
  if (IMAGE_EXT_RE.test(name) || mime.startsWith('image/')) {
    return 'image';
  }
  return 'unknown';
}

/**
 * Livello 1 — Regole Veloci a 0 Token (deterministiche, senza rete né AI):
 *  - Allegati → `collection_import` | `archive_import`
 *  - Domanda pura (senza verbi di salvataggio né cattura operativa) → `rag_question`
 *  - Input quantificato da raccolta (es. "250g riso, 200ml latte") senza domande/finanze → `collection_lookup_candidate`
 *  - Tutto il resto (ambiguo, composto, nota libera, regola/profilo) → `needs_tier2`
 */
export function classifyTier1Text(rawText = '', { attachments = [] } = {}) {
  const files = Array.isArray(attachments) ? attachments.filter(Boolean) : [];
  if (files.length > 0) {
    const kinds = files.map(classifyAttachmentKind);
    if (kinds.includes('tabular_import')) {
      return { tier: 1, intent: 'collection_import', reason: 'Allegato tabellare CSV/TSV/JSON', aiCalls: 0 };
    }
    if (kinds.includes('archive_document')) {
      return { tier: 1, intent: 'archive_import', reason: 'Documento/chat da importare in Archivio', aiCalls: 0 };
    }
    if (kinds.includes('image')) {
      return { tier: 1, intent: 'image_capture', reason: 'Immagine allegata', aiCalls: 0 };
    }
  }

  const text = String(rawText || '').trim();
  if (!text) return { tier: 1, intent: 'empty', reason: 'Input vuoto', aiCalls: 0 };

  const hasWorkout = WORKOUT_NOTATION_RE.test(text);
  const hasCapture = CAPTURE_ACTION_RE.test(text) || hasWorkout;
  const endsWithQuestion = /\?\s*$/.test(text);
  const startsAsQuestion = PURE_QUESTION_START_RE.test(text);
  const looksCompound = hasCapture && COMPOUND_QUESTION_RE.test(text);

  // Frase composta (es. "Dormito 6h, segna 14€ di pranzo e dimmi quanto avevo preventivato a TechCorp") → Livello 2!
  if (looksCompound) {
    return { tier: 2, intent: 'needs_tier2', reason: 'Input composto (azione + domanda)', aiCalls: 0 };
  }

  // Domanda pura evidente a 0 token
  if (!hasCapture && (endsWithQuestion || startsAsQuestion)) {
    return { tier: 1, intent: 'rag_question', reason: 'Domanda pura (0 token routing)', aiCalls: 0 };
  }

  // Candidato Lookup-First verso raccolte (es. "250g riso basmati, 200ml latte")
  if (!endsWithQuestion && !hasWorkout && !/\b(?:€|euro|spes[oi]|pagat[oi]|incassat[oi]|dormit[oi]|peso\s+\d)\b/i.test(text) && LOOKUP_QTY_RE.test(text)) {
    return { tier: 1, intent: 'collection_lookup_candidate', reason: 'Quantità e unità rilevate (Lookup-First)', aiCalls: 0 };
  }

  return { tier: 2, intent: 'needs_tier2', reason: 'Input operativo, libero o ambiguo', aiCalls: 0 };
}

/** Prompt compatto per il Classificatore Multi-Intento Livello 2 (tier `fast`). */
export function buildTier2ClassifierPrompt({ text, collections = [], today = '' } = {}) {
  const colsList = (Array.isArray(collections) ? collections : [])
    .filter(c => c && !c.is_deleted)
    .slice(0, 20)
    .map(c => ({
      id: c.id,
      name: c.name,
      domain: c.domain,
      bridge: c.bridge_config?.type || null,
      fields: (c.schema_fields || []).map(f => f.key),
    }));

  const system = [
    'Sei un classificatore MULTI-INTENTO compatto per un gestionale personale.',
    'Scomponi il messaggio dell\'utente in 1 o più azioni ordinate nel campo "actions".',
    'Tipi di azione ammessi:',
    '1. "rag_question": domanda sull\'archivio o sui dati del gestionale → { "type": "rag_question", "question": "...", "domain": "work|client|tech|body|cucina|finance|personal|idea|auto|hobby" }',
    '2. "collection_log": log o aggiunta verso UNA raccolta esistente nella lista fornita (es. Alimenti, Ricette, Manutenzione Auto) → { "type": "collection_log", "collection_id": "id", "mode": "log|add_item", "raw_text": "...", "item": { "title": "...", "data": {}, "tags": [] } | null }',
    '3. "structured_capture": spese/entrate, to-do, appuntamenti, allenamenti, sonno/peso/kcal, compravendita, nuovi clienti → { "type": "structured_capture", "text": "porzione operativa della frase", "body_log": {...}|null, "finance_transactions": [...], "todos": [...], "appointments": [...], "trading_items": [...], "clients_to_create": [...] }',
    '4. "knowledge_note": conoscenza libera da ricordare (singola ricetta prima che esista la raccolta Ricette, idea, appunto tecnico, decisione) → { "type": "knowledge_note", "title": "...", "content": "...", "domain": "...", "tags": ["..."] }',
    '5. "profile_or_rule_update": l\'utente si presenta (identità/lavoro/tariffa) oppure dichiara una regola/preferenza stabile su di sé (es. "da oggi niente latticini", "non scendere sotto 55€/h") → { "type": "profile_or_rule_update", "target": "rule|identity", "subject": "Io", "fact_key": "chiave_snake_case", "fact_value": "...", "category": "rule|preference" }',
    'REGOLE:',
    '- Una frase mista (es. "Dormito 6h, segna 14€ di pranzo e dimmi quanto avevo preventivato a TechCorp") DEVE generare più azioni separate nell\'array "actions".',
    '- Usa "collection_log" SOLO se esiste già una raccolta pertinente nella lista `collections`; se NON esiste ancora (es. una singola ricetta quando non esiste la raccolta Ricette), usa "knowledge_note".',
    '- Importi sempre positivi con type "income"|"expense". Non inventare dati assenti.',
    '- Restituisci SOLO JSON valido: { "detected_domain": "...", "actions": [...] }',
  ].join('\n');

  const userText = JSON.stringify({
    today: today || new Date().toISOString().slice(0, 10),
    collections: colsList,
    input: String(text || '').trim(),
  });

  return { system, userText };
}

/** Normalizza l'output JSON del classificatore Livello 2 in azioni sicure e tipizzate. */
export function normalizeTier2Plan(raw = {}, fallbackText = '') {
  const data = raw && typeof raw === 'object' ? raw : {};
  const validTypes = new Set([
    'rag_question',
    'collection_log',
    'structured_capture',
    'knowledge_note',
    'profile_or_rule_update',
  ]);
  const actions = (Array.isArray(data.actions) ? data.actions : [])
    .filter(a => a && typeof a === 'object' && validTypes.has(a.type))
    .map(a => {
      if (a.type === 'rag_question') {
        return {
          type: 'rag_question',
          question: String(a.question || fallbackText).trim(),
          domain: a.domain ? String(a.domain).trim() : null,
        };
      }
      if (a.type === 'collection_log') {
        const isAdd = a.mode === 'add_item' || a.mode === 'create_item';
        const itemObj = a.item && typeof a.item === 'object'
          ? a.item
          : (a.item_title
            ? { title: String(a.item_title).trim(), data: a.item_data || {}, tags: Array.isArray(a.item_tags) ? a.item_tags : [] }
            : null);
        return {
          type: 'collection_log',
          collection_id: a.collection_id ? String(a.collection_id).trim() : null,
          collection_name: a.collection_name ? String(a.collection_name).trim() : null,
          mode: isAdd ? 'add_item' : 'log',
          raw_text: String(a.raw_text || fallbackText).trim(),
          item: itemObj,
        };
      }
      if (a.type === 'structured_capture') {
        return {
          type: 'structured_capture',
          text: String(a.text || fallbackText).trim(),
          body_log: a.body_log || null,
          finance_transactions: Array.isArray(a.finance_transactions) ? a.finance_transactions : [],
          todos: Array.isArray(a.todos) ? a.todos : [],
          appointments: Array.isArray(a.appointments) ? a.appointments : [],
          trading_items: Array.isArray(a.trading_items) ? a.trading_items : [],
          clients_to_create: Array.isArray(a.clients_to_create) ? a.clients_to_create : [],
        };
      }
      if (a.type === 'knowledge_note') {
        return {
          type: 'knowledge_note',
          title: String(a.title || fallbackText.slice(0, 60)).trim(),
          content: String(a.content || fallbackText).trim(),
          domain: String(a.domain || data.detected_domain || 'personal').trim() || 'personal',
          tags: Array.isArray(a.tags) ? a.tags.map(t => String(t || '').trim()).filter(Boolean) : [],
        };
      }
      return {
        type: 'profile_or_rule_update',
        target: a.target === 'identity' ? 'identity' : 'rule',
        subject: String(a.subject || 'Io').trim() || 'Io',
        fact_key: String(a.fact_key || '').trim(),
        fact_value: String(a.fact_value || '').trim(),
        category: a.category === 'preference' ? 'preference' : 'rule',
      };
    });

  const rawDomain = data.detected_domain || data.domain || null;
  return {
    detected_domain: rawDomain ? String(rawDomain).trim() : null,
    actions,
  };
}
