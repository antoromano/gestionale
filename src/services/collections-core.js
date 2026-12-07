// src/services/collections-core.js
// Motore PURO "Raccolte Tipizzate ad Albero":
// - Albero cartelle gerarchiche (max 3 livelli)
// - Schema tipizzato fisso (max 12 campi)
// - Parser CSV/TSV/JSON (preview + mapping batch deterministico a costo 0)
// - Router Lookup-First (parsing input naturale + matching normalizzato/FTS/usage_count)
// - 3 Ponti Sicuri (Corpo, Finanze, Agenda)
// - Calcolatore Mini-BI deterministico
// Zero dipendenze da store, DOM, rete o Deno.

export const MAX_FOLDER_DEPTH = 3;
export const MAX_SCHEMA_FIELDS = 12;

export const FIELD_TYPES = ['text', 'number', 'date', 'boolean', 'select', 'tags', 'list'];

export const FIELD_TYPE_META = {
  text: { label: 'Testo', icon: 'Aa' },
  number: { label: 'Numero', icon: '#' },
  date: { label: 'Data', icon: '📅' },
  boolean: { label: 'Sì / No', icon: '☑' },
  select: { label: 'Scelta singola', icon: '▾' },
  tags: { label: 'Tag multipli', icon: '🏷️' },
  list: { label: 'Elenco', icon: '☰' },
};

export const BRIDGE_TYPES = {
  scale_and_sum_to_body: {
    id: 'scale_and_sum_to_body',
    label: 'Corpo — Scala e somma Kcal & Macro',
    shortBadge: '→ Corpo',
    badgeClass: 'badge-green',
    targetTable: 'body_daily_logs',
    slots: [
      { key: 'calories_kcal', label: 'Calorie (kcal)', fieldType: 'number', required: true },
      { key: 'protein_g', label: 'Proteine (g)', fieldType: 'number' },
      { key: 'carbs_g', label: 'Carboidrati (g)', fieldType: 'number' },
      { key: 'fat_g', label: 'Grassi (g)', fieldType: 'number' },
      { key: 'base_quantity_field', label: 'Campo quantità base (opz.)', fieldType: 'number' },
      { key: 'base_unit_field', label: 'Campo unità base (opz.)', fieldType: 'text' },
    ],
  },
  create_finance_transaction: {
    id: 'create_finance_transaction',
    label: 'Finanze — Crea movimento (spesa/entrata)',
    shortBadge: '→ Finanze',
    badgeClass: 'badge-yellow',
    targetTable: 'finance_transactions',
    slots: [
      { key: 'amount', label: 'Importo (€)', fieldType: 'number', required: true },
      { key: 'description', label: 'Descrizione (default: titolo)', fieldType: 'text' },
      { key: 'category', label: 'Categoria', fieldType: 'text' },
      { key: 'date', label: 'Data (default: data log)', fieldType: 'date' },
      { key: 'type', label: 'Tipo (income/expense)', fieldType: 'text' },
      { key: 'payment_method', label: 'Metodo pagamento', fieldType: 'text' },
    ],
  },
  create_todo_or_appointment: {
    id: 'create_todo_or_appointment',
    label: 'Agenda — Crea promemoria o scadenza',
    shortBadge: '→ Agenda',
    badgeClass: 'badge-blue',
    targetTable: 'todos',
    slots: [
      { key: 'title', label: 'Titolo (default: titolo elemento)', fieldType: 'text' },
      { key: 'date', label: 'Data scadenza / evento', fieldType: 'date' },
      { key: 'notes', label: 'Note / dettagli', fieldType: 'text' },
      { key: 'priority', label: 'Priorità (to-do)', fieldType: 'text' },
      { key: 'location', label: 'Luogo (appuntamento)', fieldType: 'text' },
    ],
  },
};

export const VALID_BRIDGE_TYPES = Object.keys(BRIDGE_TYPES);

// ---------------------------------------------------------------------------
// Utility testo & normalizzazione
// ---------------------------------------------------------------------------

export function stripAccents(text = '') {
  return String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

export function normalizeText(text = '') {
  return stripAccents(String(text || '').toLowerCase())
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function slugify(text = '', fallback = 'raccolta') {
  const s = stripAccents(String(text || '').toLowerCase())
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
  return s || fallback;
}

function stemItalian(w) {
  return w.length > 3 ? w.replace(/[aeiou]+$/, '') : w;
}

const STOPWORDS_IT = new Set([
  'di', 'del', 'della', 'dello', 'dei', 'degli', 'delle', 'da', 'con', 'su', 'per',
  'il', 'lo', 'la', 'i', 'gli', 'le', 'un', 'uno', 'una', 'al', 'alla', 'alle', 'ai',
  'in', 'ed', 'e', 'o', 'a',
]);

export function tokenizeNormalized(text = '') {
  return normalizeText(text)
    .split(' ')
    .filter(w => w.length >= 2 && !STOPWORDS_IT.has(w))
    .map(stemItalian);
}

export function parseNumericValue(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  const cleaned = String(raw).trim();
  if (!cleaned) return null;
  // Gestisce formati tipo "1.234,56" (IT) o "1,234.56" (EN) o "24,5 g" o "350 kcal"
  const m = cleaned.match(/-?\d[\d.,]*/);
  if (!m) return null;
  let token = m[0];
  const lastComma = token.lastIndexOf(',');
  const lastDot = token.lastIndexOf('.');
  if (lastComma > -1 && lastDot > -1) {
    if (lastComma > lastDot) {
      token = token.replace(/\./g, '').replace(',', '.');
    } else {
      token = token.replace(/,/g, '');
    }
  } else if (lastComma > -1) {
    const decimals = token.length - lastComma - 1;
    token = decimals === 3 && token.indexOf(',') === lastComma && token.length > 4
      ? token.replace(/,/g, '')
      : token.replace(',', '.');
  }
  const n = Number(token);
  return Number.isFinite(n) ? n : null;
}

// ---------------------------------------------------------------------------
// 1. ALBERO CARTELLE GERARCHICHE (MAX 3 LIVELLI)
// ---------------------------------------------------------------------------

/** Profondità di una cartella (1 = radice, 2 = figlia, 3 = nipote). Ritorna 0 se parentId è null. */
export function getFolderDepth(folderId, folders = []) {
  if (!folderId) return 0;
  const map = new Map(folders.filter(f => f && !f.is_deleted).map(f => [f.id, f]));
  let depth = 0;
  let cur = folderId;
  const visited = new Set();
  while (cur) {
    if (visited.has(cur)) break;
    visited.add(cur);
    const node = map.get(cur);
    if (!node) break;
    depth++;
    cur = node.parent_id || null;
  }
  return depth;
}

/** Altezza del sottoalbero radicato in `folderId` (1 = foglia senza figli, 2 = ha figli, ecc.). */
export function getFolderSubtreeHeight(folderId, folders = []) {
  const active = folders.filter(f => f && !f.is_deleted);
  const childrenOf = new Map();
  for (const f of active) {
    if (!f.parent_id) continue;
    const list = childrenOf.get(f.parent_id) || [];
    list.push(f.id);
    childrenOf.set(f.parent_id, list);
  }
  const walk = (id, seen) => {
    if (seen.has(id)) return 1;
    seen.add(id);
    const kids = childrenOf.get(id) || [];
    if (kids.length === 0) return 1;
    let maxChild = 0;
    for (const k of kids) {
      maxChild = Math.max(maxChild, walk(k, new Set(seen)));
    }
    return 1 + maxChild;
  };
  return walk(folderId, new Set());
}

/**
 * Verifica se è valido creare una cartella (`folderId = null`) o spostare `folderId` sotto `targetParentId`
 * rispettando il limite rigido di `MAX_FOLDER_DEPTH` (3 livelli) e impedendo cicli.
 */
export function canPlaceFolderUnder(folderId, targetParentId, folders = []) {
  const active = folders.filter(f => f && !f.is_deleted);
  if (!targetParentId) {
    return { ok: true, depth: 1 };
  }
  const map = new Map(active.map(f => [f.id, f]));
  if (!map.has(targetParentId)) {
    return { ok: false, reason: 'Cartella padre non trovata.' };
  }
  if (folderId && folderId === targetParentId) {
    return { ok: false, reason: 'Una cartella non può essere spostata dentro sé stessa.' };
  }
  // Controllo cicli: targetParentId non deve avere folderId tra i propri antenati
  if (folderId) {
    let cur = targetParentId;
    const visited = new Set();
    while (cur) {
      if (cur === folderId) {
        return { ok: false, reason: 'Non puoi spostare una cartella dentro una sua sottocartella.' };
      }
      if (visited.has(cur)) break;
      visited.add(cur);
      cur = map.get(cur)?.parent_id || null;
    }
  }

  const parentDepth = getFolderDepth(targetParentId, active);
  const subtreeHeight = folderId ? getFolderSubtreeHeight(folderId, active) : 1;
  const resultingDepth = parentDepth + subtreeHeight;

  if (resultingDepth > MAX_FOLDER_DEPTH) {
    return {
      ok: false,
      depth: resultingDepth,
      reason: `Profondità massima raggiunta (${MAX_FOLDER_DEPTH} livelli). Scegli un livello superiore.`,
    };
  }
  return { ok: true, depth: parentDepth + 1 };
}

/** Costruisce l'albero gerarchico ordinato di cartelle e raccolte. */
export function buildCollectionTree(folders = [], collections = []) {
  const activeFolders = (Array.isArray(folders) ? folders : [])
    .filter(f => f && !f.is_deleted)
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0) || String(a.name || '').localeCompare(String(b.name || '')));
  const activeCollections = (Array.isArray(collections) ? collections : [])
    .filter(c => c && !c.is_deleted)
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0) || String(a.name || '').localeCompare(String(b.name || '')));

  const nodeMap = new Map();
  for (const f of activeFolders) {
    nodeMap.set(f.id, {
      ...f,
      depth: getFolderDepth(f.id, activeFolders),
      children: [],
      collections: [],
    });
  }

  const roots = [];
  for (const node of nodeMap.values()) {
    if (node.parent_id && nodeMap.has(node.parent_id)) {
      nodeMap.get(node.parent_id).children.push(node);
    } else {
      roots.push(node);
    }
  }

  const unassigned = [];
  for (const col of activeCollections) {
    if (col.folder_id && nodeMap.has(col.folder_id)) {
      nodeMap.get(col.folder_id).collections.push(col);
    } else {
      unassigned.push(col);
    }
  }

  return { roots, unassigned, folderMap: nodeMap };
}

// ---------------------------------------------------------------------------
// 2. SCHEMA TIPIZZATO FISSO (MAX 12 CAMPI) & VALIDAZIONE PONTI
// ---------------------------------------------------------------------------

export function normalizeSchemaFields(fields = []) {
  if (!Array.isArray(fields)) return [];
  const usedKeys = new Set();
  const normalized = [];

  for (const raw of fields) {
    if (!raw || typeof raw !== 'object') continue;
    if (normalized.length >= MAX_SCHEMA_FIELDS) break;

    const label = String(raw.label || raw.key || '').trim();
    if (!label) continue;
    let key = slugify(raw.key || label, `campo_${normalized.length + 1}`);
    while (usedKeys.has(key)) {
      key = `${key}_${normalized.length + 1}`;
    }
    usedKeys.add(key);

    const type = FIELD_TYPES.includes(raw.type) ? raw.type : 'text';
    const field = {
      key,
      label: label.slice(0, 60),
      type,
      unit: raw.unit ? String(raw.unit).trim().slice(0, 20) : '',
      required: Boolean(raw.required),
      searchable: raw.searchable !== false,
      primaryKey: Boolean(raw.primaryKey),
      summaryMetric: Boolean(raw.summaryMetric),
    };
    if (type === 'select' && Array.isArray(raw.options)) {
      field.options = [...new Set(raw.options.map(o => String(o || '').trim()).filter(Boolean))].slice(0, 40);
    }
    normalized.push(field);
  }

  return normalized;
}

export function validateBridgeConfig(bridgeConfig, schemaFields = []) {
  if (!bridgeConfig || typeof bridgeConfig !== 'object' || !bridgeConfig.type) return null;
  const type = String(bridgeConfig.type).trim();
  if (!VALID_BRIDGE_TYPES.includes(type)) return null;

  const validKeys = new Set((schemaFields || []).map(f => f.key));
  const rawMapping = bridgeConfig.mapping && typeof bridgeConfig.mapping === 'object' ? bridgeConfig.mapping : {};
  const mapping = {};
  for (const [slot, fieldKey] of Object.entries(rawMapping)) {
    const cleanKey = String(fieldKey || '').trim();
    if (cleanKey && (validKeys.size === 0 || validKeys.has(cleanKey))) {
      mapping[slot] = cleanKey;
    }
  }

  if (type === 'scale_and_sum_to_body') {
    return {
      type,
      target_table: 'body_daily_logs',
      base_quantity: Number(bridgeConfig.base_quantity) > 0 ? Number(bridgeConfig.base_quantity) : 100,
      base_unit: String(bridgeConfig.base_unit || 'g').trim() || 'g',
      mapping,
    };
  }

  if (type === 'create_finance_transaction') {
    return {
      type,
      target_table: 'finance_transactions',
      default_type: bridgeConfig.default_type === 'income' ? 'income' : 'expense',
      default_category: String(bridgeConfig.default_category || 'generale').trim() || 'generale',
      default_payment_method: String(bridgeConfig.default_payment_method || 'carta').trim() || 'carta',
      mapping,
    };
  }

  if (type === 'create_todo_or_appointment') {
    const mode = bridgeConfig.mode === 'appointment' ? 'appointment' : 'todo';
    return {
      type,
      mode,
      target_table: mode === 'appointment' ? 'appointments' : 'todos',
      default_priority: ['bassa', 'media', 'alta', 'urgente'].includes(bridgeConfig.default_priority)
        ? bridgeConfig.default_priority
        : 'media',
      mapping,
    };
  }

  return null;
}

export function coerceFieldValue(raw, field) {
  if (raw === null || raw === undefined || raw === '') return null;
  const type = field?.type || 'text';

  if (type === 'number') {
    return parseNumericValue(raw);
  }
  if (type === 'boolean') {
    if (typeof raw === 'boolean') return raw;
    const low = String(raw).trim().toLowerCase();
    if (['true', '1', 'si', 'sì', 'yes', 'y', 'x', 'vero'].includes(low)) return true;
    if (['false', '0', 'no', 'n', 'falso'].includes(low)) return false;
    return null;
  }
  if (type === 'date') {
    const s = String(raw).trim();
    if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
    const itMatch = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
    if (itMatch) {
      return `${itMatch[3]}-${itMatch[2].padStart(2, '0')}-${itMatch[1].padStart(2, '0')}`;
    }
    const d = new Date(s);
    return Number.isNaN(d.getTime()) ? s : d.toISOString().slice(0, 10);
  }
  if (type === 'tags' || type === 'list') {
    if (Array.isArray(raw)) {
      return raw.map(v => String(v || '').trim()).filter(Boolean);
    }
    return String(raw)
      .split(/[,;|]/)
      .map(s => s.trim())
      .filter(Boolean);
  }
  return String(raw).trim();
}

export function buildItemSearchText(title, data = {}, schemaFields = [], tags = []) {
  const parts = [];
  if (title) parts.push(String(title).trim());
  const searchableKeys = schemaFields.length > 0
    ? schemaFields.filter(f => f.searchable !== false).map(f => f.key)
    : Object.keys(data || {});
  for (const key of searchableKeys) {
    const val = data?.[key];
    if (val === null || val === undefined || val === '') continue;
    if (Array.isArray(val)) parts.push(val.join(' '));
    else if (typeof val === 'object') parts.push(JSON.stringify(val));
    else parts.push(String(val));
  }
  if (Array.isArray(tags) && tags.length > 0) {
    parts.push(tags.join(' '));
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

// ---------------------------------------------------------------------------
// 3. IMPORT MAPPER CSV / TSV / JSON (ZERO AI PER RIGA)
// ---------------------------------------------------------------------------

function detectDelimiter(text) {
  const firstLines = text.split(/\r?\n/).filter(l => l.trim()).slice(0, 5);
  const candidates = [',', ';', '\t'];
  let best = ',';
  let bestScore = -1;
  for (const delim of candidates) {
    const counts = firstLines.map(line => {
      let inQuotes = false;
      let n = 0;
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === '"') inQuotes = !inQuotes;
        else if (!inQuotes && ch === delim) n++;
      }
      return n;
    });
    const min = Math.min(...counts);
    const max = Math.max(...counts);
    const consistency = min > 0 && min === max ? 10 : 0;
    const score = (counts[0] || 0) + consistency;
    if (score > bestScore && (counts[0] || 0) > 0) {
      bestScore = score;
      best = delim;
    }
  }
  return best;
}

/** Parser RFC-4180 puro per CSV/TSV (gestisce campi quotati, "" e newline interni). */
export function parseDelimitedRecords(rawText, delimiter = null) {
  const text = String(rawText || '').replace(/^\uFEFF/, '');
  if (!text.trim()) return { delimiter: ',', headers: [], rows: [] };
  const delim = delimiter || detectDelimiter(text);

  const matrix = [];
  let row = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];
    if (inQuotes) {
      if (ch === '"' && next === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delim) {
      row.push(cell);
      cell = '';
    } else if (ch === '\r' && next === '\n') {
      row.push(cell);
      matrix.push(row);
      row = [];
      cell = '';
      i++;
    } else if (ch === '\n' || ch === '\r') {
      row.push(cell);
      matrix.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    matrix.push(row);
  }

  const nonEmpty = matrix.filter(r => r.some(c => String(c || '').trim() !== ''));
  if (nonEmpty.length === 0) return { delimiter: delim, headers: [], rows: [] };

  const headers = nonEmpty[0].map((h, idx) => String(h || '').trim() || `col_${idx + 1}`);
  const rows = [];
  for (let i = 1; i < nonEmpty.length; i++) {
    const r = nonEmpty[i];
    const obj = {};
    for (let c = 0; c < headers.length; c++) {
      obj[headers[c]] = r[c] !== undefined ? String(r[c]).trim() : '';
    }
    rows.push(obj);
  }
  return { delimiter: delim, headers, rows };
}

/**
 * Estrae intestazioni e prime 20 righe campione da CSV, TSV o JSON in codice puro (0 chiamate AI).
 */
export function parseTabularPreview(rawInput, { maxSampleRows = 20 } = {}) {
  let rows = [];
  let headers = [];
  let format = 'csv';
  let delimiter = ',';

  if (Array.isArray(rawInput)) {
    format = 'json';
    rows = rawInput.filter(r => r && typeof r === 'object');
  } else if (rawInput && typeof rawInput === 'object') {
    format = 'json';
    const candidate = Array.isArray(rawInput.items)
      ? rawInput.items
      : Array.isArray(rawInput.rows)
        ? rawInput.rows
        : Array.isArray(rawInput.foods)
          ? rawInput.foods
          : Array.isArray(rawInput.data)
            ? rawInput.data
            : [rawInput];
    rows = candidate.filter(r => r && typeof r === 'object');
  } else {
    const text = String(rawInput || '').replace(/^\uFEFF/, '').trim();
    if (!text) {
      return { format: 'csv', delimiter: ',', headers: [], sampleRows: [], totalRows: 0, rows: [] };
    }
    if (text.startsWith('[') || text.startsWith('{')) {
      try {
        const parsed = JSON.parse(text);
        return parseTabularPreview(parsed, { maxSampleRows });
      } catch {
        // fallback CSV
      }
    }
    const parsedCsv = parseDelimitedRecords(text);
    delimiter = parsedCsv.delimiter;
    format = delimiter === '\t' ? 'tsv' : 'csv';
    headers = parsedCsv.headers;
    rows = parsedCsv.rows;
  }

  if (format === 'json') {
    const headerSet = new Set();
    for (const r of rows.slice(0, 100)) {
      for (const k of Object.keys(r)) headerSet.add(k);
    }
    headers = [...headerSet];
  }

  return {
    format,
    delimiter,
    headers,
    sampleRows: rows.slice(0, maxSampleRows),
    totalRows: rows.length,
    rows,
  };
}

/** Estrae quantità e unità da una stringa porzione tipo "100 g", "1 cup (240ml)", "1 serving". */
export function parseServingString(raw = '') {
  const s = String(raw || '').trim();
  if (!s) return { quantity: null, unit: '' };
  // Cerca prima tra parentesi es. "(100g)" o "(240 ml)"
  const paren = s.match(/\((\d+(?:[.,]\d+)?)\s*(g|gr|kg|ml|cl|dl|l|oz|lb)\b/i);
  if (paren) {
    return { quantity: parseNumericValue(paren[1]), unit: paren[2].toLowerCase() };
  }
  const m = s.match(/(\d+(?:[.,]\d+)?)\s*(g|gr|gramm[io]?|kg|ml|cl|dl|l|lt|oz|lb|pz|porzion[ei]|serving|cup|tbsp|tsp|cucchiai[o]?|fett[ae]|uov[ao]|[a-zà-ù]{2,16})?/i);
  if (m) {
    return {
      quantity: parseNumericValue(m[1]),
      unit: (m[2] || '').toLowerCase(),
    };
  }
  return { quantity: null, unit: '' };
}

/**
 * Propone una bozza euristica deterministica dallo schema delle colonne (usata come base/normalizzazione
 * e per riconoscere subito export nutrizionali come MyFitnessPal).
 */
export function buildHeuristicSchemaProposal(preview, { fileName = '' } = {}) {
  const headers = preview?.headers || [];
  const sample = preview?.sampleRows || [];
  const normHeaders = headers.map(h => ({ raw: h, norm: normalizeText(h) }));

  const findHeader = (patterns) => {
    for (const pat of patterns) {
      const hit = normHeaders.find(h => pat.test(h.norm));
      if (hit) return hit.raw;
    }
    return null;
  };

  // Riconoscimento stile MyFitnessPal / database alimentare
  const kcalCol = findHeader([/\bcalor/, /\bkcal\b/, /\benerg/]);
  const protCol = findHeader([/\bprotein/]);
  const carbCol = findHeader([/\bcarb/]);
  const fatCol = findHeader([/\bfat\b/, /\bgrass/, /\blipidi/]);
  const servingCol = findHeader([/\bserving/, /\bporzion/, /\bquantit/, /\bunit\b/, /\bpeso/]);
  const brandCol = findHeader([/\bbrand\b/, /\bmarca\b/, /\bproduttor/]);
  const titleCol = findHeader([/\bname\b/, /\bnome\b/, /\bfood\b/, /\baliment/, /\btitle\b/, /\btitol/, /\bdescri/]) || headers[0] || '';
  const typeCol = findHeader([/\btype\b/, /\btipo\b/, /\bcategor/, /\bgroup\b/]);

  const isNutrition = Boolean(kcalCol && (protCol || carbCol || fatCol));
  const amountCol = !isNutrition ? findHeader([/\bimport/, /\bamount\b/, /\bprezz/, /\bprice\b/, /\bcost/, /\bspes/]) : null;
  const dateCol = findHeader([/\bdate\b/, /\bdata\b/, /\bscadenz/, /\bdue\b/]);

  const schemaFields = [];
  const columnMapping = {};

  if (isNutrition) {
    const addField = (key, label, type, unit, col, opts = {}) => {
      if (!col) return;
      schemaFields.push({ key, label, type, unit, searchable: type === 'text', ...opts });
      columnMapping[key] = col;
    };
    addField('brand', 'Marca', 'text', '', brandCol, { searchable: true });
    addField('food_type', 'Tipo', 'select', '', typeCol, { searchable: true });
    addField('serving_label', 'Porzione', 'text', '', servingCol, { searchable: true });
    addField('calories_kcal', 'Calorie', 'number', 'kcal', kcalCol, { summaryMetric: true });
    addField('protein_g', 'Proteine', 'number', 'g', protCol, { summaryMetric: true });
    addField('carbs_g', 'Carboidrati', 'number', 'g', carbCol, { summaryMetric: true });
    addField('fat_g', 'Grassi', 'number', 'g', fatCol, { summaryMetric: true });

    // Campi extra fino a max 12
    const mappedCols = new Set([titleCol, ...Object.values(columnMapping)]);
    for (const h of headers) {
      if (schemaFields.length >= MAX_SCHEMA_FIELDS) break;
      if (mappedCols.has(h)) continue;
      const sampleVals = sample.map(r => r[h]).filter(v => v !== '' && v !== null && v !== undefined);
      const numericRatio = sampleVals.length
        ? sampleVals.filter(v => parseNumericValue(v) !== null).length / sampleVals.length
        : 0;
      const key = slugify(h, `col_${schemaFields.length + 1}`);
      schemaFields.push({
        key,
        label: h,
        type: numericRatio >= 0.7 ? 'number' : 'text',
        unit: '',
        searchable: numericRatio < 0.7,
        summaryMetric: false,
      });
      columnMapping[key] = h;
    }

    const baseName = fileName
      ? fileName.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim()
      : 'Alimenti & Valori Nutrizionali';

    return {
      name: baseName || 'Alimenti & Valori Nutrizionali',
      description: 'Database alimentare con macro e calorie collegato al diario Corpo.',
      icon: '🥗',
      domain: 'body',
      title_column: titleCol,
      secondary_title_column: brandCol || null,
      tags_column: typeCol || null,
      schema_fields: normalizeSchemaFields(schemaFields),
      column_mapping: columnMapping,
      bridge_config: validateBridgeConfig({
        type: 'scale_and_sum_to_body',
        base_quantity: 100,
        base_unit: 'g',
        mapping: {
          calories_kcal: 'calories_kcal',
          protein_g: protCol ? 'protein_g' : '',
          carbs_g: carbCol ? 'carbs_g' : '',
          fat_g: fatCol ? 'fat_g' : '',
          base_unit_field: servingCol ? 'serving_label' : '',
        },
      }, schemaFields),
    };
  }

  // Raccolta generica: inferenza tipizzata sulle prime 20 righe
  for (const h of headers) {
    if (h === titleCol) continue;
    if (schemaFields.length >= MAX_SCHEMA_FIELDS) break;
    const sampleVals = sample.map(r => r[h]).filter(v => v !== '' && v !== null && v !== undefined);
    let type = 'text';
    if (sampleVals.length > 0) {
      const numHits = sampleVals.filter(v => parseNumericValue(v) !== null).length;
      const dateHits = sampleVals.filter(v => /^\d{4}-\d{2}-\d{2}|^\d{1,2}[/-]\d{1,2}[/-]\d{4}$/.test(String(v).trim())).length;
      const boolHits = sampleVals.filter(v => /^(true|false|si|sì|no|0|1)$/i.test(String(v).trim())).length;
      if (dateHits / sampleVals.length >= 0.7) type = 'date';
      else if (boolHits / sampleVals.length >= 0.85) type = 'boolean';
      else if (numHits / sampleVals.length >= 0.7) type = 'number';
    }
    const key = slugify(h, `col_${schemaFields.length + 1}`);
    schemaFields.push({
      key,
      label: h,
      type,
      unit: '',
      searchable: type === 'text',
      summaryMetric: type === 'number' && schemaFields.filter(f => f.summaryMetric).length < 3,
    });
    columnMapping[key] = h;
  }

  const normalizedFields = normalizeSchemaFields(schemaFields);
  let bridge = null;
  if (amountCol) {
    const amountKey = Object.entries(columnMapping).find(([, col]) => col === amountCol)?.[0];
    const dateKey = dateCol ? Object.entries(columnMapping).find(([, col]) => col === dateCol)?.[0] : '';
    if (amountKey) {
      bridge = validateBridgeConfig({
        type: 'create_finance_transaction',
        default_type: 'expense',
        mapping: { amount: amountKey, date: dateKey || '' },
      }, normalizedFields);
    }
  }

  const cleanName = fileName
    ? fileName.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim()
    : 'Nuova Raccolta';

  return {
    name: cleanName || 'Nuova Raccolta',
    description: `Raccolta importata (${preview?.totalRows || 0} righe).`,
    icon: amountCol ? '💶' : '🗂️',
    domain: amountCol ? 'finance' : 'personal',
    title_column: titleCol,
    secondary_title_column: null,
    tags_column: null,
    schema_fields: normalizedFields,
    column_mapping: columnMapping,
    bridge_config: bridge,
  };
}

/** Costruisce il prompt compatto per chiamare l'AI UNA SOLA VOLTA sulle prime 15-20 righe campione. */
export function buildSchemaProposalPrompt(preview, { fileName = '' } = {}) {
  const sample = (preview?.sampleRows || []).slice(0, 20);
  const system = [
    'Sei un data architect per un gestionale personale tipizzato.',
    'Ricevi le intestazioni e un campione di massimo 20 righe di un file CSV/TSV/JSON (es. export MyFitnessPal, ricette, manutenzione auto, spese, libri).',
    'Devi proporre UNO schema tipizzato pulito con al massimo 12 campi (tipi ammessi: text, number, date, boolean, select, tags, list) e il mapping esatto delle colonne sorgente.',
    'Se riconosci un database nutrizionale (calorie/macro), proponi bridge_config.type = "scale_and_sum_to_body" mappando calories_kcal, protein_g, carbs_g, fat_g.',
    'Se riconosci spese/acquisti con importi, proponi bridge_config.type = "create_finance_transaction".',
    'Se riconosci scadenze/manutenzioni/appuntamenti con date future, proponi bridge_config.type = "create_todo_or_appointment".',
    'Altrimenti imposta bridge_config = null.',
    'Restituisci SOLO JSON valido con schema:',
    '{ "name": "string", "description": "string", "icon": "emoji", "domain": "body|cucina|finance|work|client|tech|personal|auto|hobby|idea", "title_column": "nome colonna sorgente per il titolo", "secondary_title_column": "colonna marca/sottotitolo o null", "tags_column": "colonna categoria/tag o null", "schema_fields": [{ "key": "snake_case", "label": "Etichetta", "type": "text|number|date|boolean|select|tags|list", "unit": "kcal|g|€|...", "searchable": true, "summaryMetric": false }], "column_mapping": { "campo_key": "Nome Colonna Sorgente" }, "bridge_config": null | { "type": "scale_and_sum_to_body|create_finance_transaction|create_todo_or_appointment", "base_quantity": 100, "base_unit": "g", "mapping": {} } }',
  ].join('\n');

  const userText = JSON.stringify({
    fileName: fileName || null,
    totalRows: preview?.totalRows || sample.length,
    headers: preview?.headers || [],
    sampleRows: sample,
  });

  return { system, userText };
}

/** Mappa deterministicamente una singola riga grezza in un item di `brain_collection_items` (0 chiamate AI). */
export function mapRawRowToCollectionItem(
  rawRow,
  { schemaFields = [], columnMapping = {}, titleColumn = '', secondaryTitleColumn = null, tagsColumn = null } = {},
) {
  if (!rawRow || typeof rawRow !== 'object') return null;
  const primaryTitle = String(rawRow[titleColumn] ?? '').trim();
  const secondary = secondaryTitleColumn ? String(rawRow[secondaryTitleColumn] ?? '').trim() : '';

  let title = primaryTitle;
  if (secondary && title && !title.toLowerCase().includes(secondary.toLowerCase())) {
    title = `${title} (${secondary})`;
  } else if (!title) {
    const firstNonEmpty = Object.values(rawRow).find(v => String(v ?? '').trim() !== '');
    title = String(firstNonEmpty || '').trim();
  }
  if (!title) return null;

  const data = {};
  for (const field of schemaFields) {
    const sourceCol = columnMapping[field.key] || field.key;
    const rawVal = rawRow[sourceCol];
    const coerced = coerceFieldValue(rawVal, field);
    if (coerced !== null && coerced !== '') {
      data[field.key] = coerced;
    }
  }

  let tags = [];
  if (tagsColumn && rawRow[tagsColumn]) {
    tags = String(rawRow[tagsColumn])
      .split(/[,;|]/)
      .map(s => s.trim())
      .filter(Boolean);
  }
  for (const f of schemaFields) {
    if (f.type === 'tags' && Array.isArray(data[f.key])) {
      tags.push(...data[f.key]);
    }
  }
  tags = [...new Set(tags)].slice(0, 15);

  const search_text = buildItemSearchText(title, data, schemaFields, tags);
  return {
    title: title.slice(0, 240),
    data,
    search_text,
    tags,
  };
}

// ---------------------------------------------------------------------------
// 4. ROUTER LOOKUP-FIRST: PARSING INPUT NATURALE & MATCHING
// ---------------------------------------------------------------------------

const UNIT_WEIGHT_TO_G = {
  mg: 0.001,
  g: 1,
  gr: 1,
  grammo: 1,
  grammi: 1,
  hg: 100,
  etto: 100,
  etti: 100,
  kg: 1000,
  chilo: 1000,
  chili: 1000,
  oz: 28.3495,
  lb: 453.592,
};

const UNIT_VOLUME_TO_ML = {
  ml: 1,
  cl: 10,
  dl: 100,
  l: 1000,
  lt: 1000,
  litro: 1000,
  litri: 1000,
};

const UNIT_ALIAS_RE = '(?:kg|gr|g|mg|hg|etti|etto|grammi|grammo|chili|chilo|ml|cl|dl|lt|l|litri|litro|oz|lb|pz|pezzi|pezzo|porzioni|porzione|scoop|fette|fetta|cucchiai|cucchiaio|cucchiaini|cucchiaino|tazze|tazza|bicchieri|bicchiere|barattoli|barattolo|vasetti|vasetto)';

export function normalizeUnit(unit = '') {
  const u = stripAccents(String(unit || '').trim().toLowerCase());
  if (!u) return '';
  if (u === 'gr' || u === 'grammo' || u === 'grammi') return 'g';
  if (u === 'chilo' || u === 'chili') return 'kg';
  if (u === 'etto' || u === 'etti') return 'hg';
  if (u === 'lt' || u === 'litro' || u === 'litri') return 'l';
  if (u === 'pezzo' || u === 'pezzi') return 'pz';
  if (u === 'porzione' || u === 'porzioni' || u === 'serving' || u === 'servings') return 'porzione';
  return u;
}

/** Calcola il fattore di scala `(qty / baseQty)` gestendo conversioni di peso/volume e porzioni. */
export function convertUnitRatio(inputQty, inputUnit = '', baseQty = 100, baseUnit = 'g') {
  const qty = Number(inputQty);
  const bQty = Number(baseQty) > 0 ? Number(baseQty) : 1;
  if (!Number.isFinite(qty) || qty <= 0) return 1;

  const uIn = normalizeUnit(inputUnit);
  const uBase = normalizeUnit(baseUnit);

  if (uIn && uBase) {
    if (uIn in UNIT_WEIGHT_TO_G && uBase in UNIT_WEIGHT_TO_G) {
      return (qty * UNIT_WEIGHT_TO_G[uIn]) / (bQty * UNIT_WEIGHT_TO_G[uBase]);
    }
    if (uIn in UNIT_VOLUME_TO_ML && uBase in UNIT_VOLUME_TO_ML) {
      return (qty * UNIT_VOLUME_TO_ML[uIn]) / (bQty * UNIT_VOLUME_TO_ML[uBase]);
    }
    // Acqua/latte/liquidi comuni: 1 ml ≈ 1 g se una delle due è peso e l'altra volume
    if (uIn in UNIT_VOLUME_TO_ML && uBase in UNIT_WEIGHT_TO_G) {
      return (qty * UNIT_VOLUME_TO_ML[uIn]) / (bQty * UNIT_WEIGHT_TO_G[uBase]);
    }
    if (uIn in UNIT_WEIGHT_TO_G && uBase in UNIT_VOLUME_TO_ML) {
      return (qty * UNIT_WEIGHT_TO_G[uIn]) / (bQty * UNIT_VOLUME_TO_ML[uBase]);
    }
    if (uIn === uBase) {
      return qty / bQty;
    }
  }

  // Nessuna unità esplicita in input:
  // se la base è per porzione/unità (bQty <= 5 e unità non g/ml), tratta qty come numero di porzioni
  if (!uIn) {
    if (uBase && !(uBase in UNIT_WEIGHT_TO_G) && !(uBase in UNIT_VOLUME_TO_ML)) {
      return qty / bQty;
    }
    // se la base è 100g e l'utente scrive "2 uova" senza unità (base porzione=1), usa qty
    if (bQty === 1) return qty;
    return qty / bQty;
  }

  // Unità porzione esplicita in input (es. "2 porzioni", "1 cucchiaio")
  // Attenzione: se in input arriva un peso/volume (es. 100g) ma la base dell'alimento è una porzione discreta
  // (es. "1 barattolo", "1 banana"), NON moltiplicare per 100× alla cieca: fallback sicuro a 1 porzione.
  if (uIn && (uIn in UNIT_WEIGHT_TO_G || uIn in UNIT_VOLUME_TO_ML) && uBase && !(uBase in UNIT_WEIGHT_TO_G) && !(uBase in UNIT_VOLUME_TO_ML)) {
    return 1;
  }

  return qty;
}

/**
 * Estrae deterministicamente voci, quantità e unità da un testo naturale.
 * Esempi:
 *   "250g riso basmati, 200ml latte intero"
 *   "150 g petto di pollo + 1 cucchiaio olio evo e 2 uova"
 *   "riso basmati 120g"
 */
export function parseCollectionInputEntries(rawText = '') {
  const cleaned = String(rawText || '')
    .replace(/\r?\n/g, ', ')
    .replace(/\s+\+\s+/g, ', ')
    .replace(/\s*;\s*/g, ', ')
    .trim();
  if (!cleaned) return [];

  // Divide su virgole (tranne virgole decimali tra due cifre tipo "1,5") o " e " seguita da un numero
  const chunks = cleaned
    .split(/(?<!\d),|,(?!\d)|\s+e\s+(?=\d)/i)
    .map(s => s.trim())
    .filter(Boolean);

  const leadingQtyRe = new RegExp(`^(\\d+(?:[.,]\\d+)?)\\s*(${UNIT_ALIAS_RE})?\\b\\s*(?:di\\s+)?(.+)$`, 'i');
  const trailingQtyRe = new RegExp(`^(.+?)\\s+(\\d+(?:[.,]\\d+)?)\\s*(${UNIT_ALIAS_RE})?$`, 'i');

  const entries = [];
  for (const chunk of chunks) {
    let m = chunk.match(leadingQtyRe);
    if (m) {
      const quantity = parseNumericValue(m[1]) ?? 1;
      const unit = normalizeUnit(m[2] || '');
      const name = String(m[3] || '').replace(/^di\s+/i, '').trim();
      if (name) {
        entries.push({ raw: chunk, name, quantity, unit });
        continue;
      }
    }
    m = chunk.match(trailingQtyRe);
    if (m) {
      const name = String(m[1] || '').trim();
      const quantity = parseNumericValue(m[2]) ?? 1;
      const unit = normalizeUnit(m[3] || '');
      if (name) {
        entries.push({ raw: chunk, name, quantity, unit });
        continue;
      }
    }
    entries.push({ raw: chunk, name: chunk, quantity: 1, unit: '' });
  }
  return entries;
}

function diceBigrams(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
  const counts = new Map();
  for (let i = 0; i < a.length - 1; i++) {
    const bg = a.slice(i, i + 2);
    counts.set(bg, (counts.get(bg) || 0) + 1);
  }
  let overlap = 0;
  for (let i = 0; i < b.length - 1; i++) {
    const bg = b.slice(i, i + 2);
    const n = counts.get(bg) || 0;
    if (n > 0) {
      overlap++;
      counts.set(bg, n - 1);
    }
  }
  return (2 * overlap) / (a.length - 1 + b.length - 1);
}

/**
 * Ricerca locale deterministica per Lookup-First:
 * 1) match esatto normalizzato → 2) FTS / token + fuzzy → 3) priorità su `usage_count DESC`.
 */
export function matchCollectionItemLocal(queryName, items = [], { limit = 5 } = {}) {
  const qNorm = normalizeText(queryName);
  if (!qNorm) return { best: null, confidence: 'none', candidates: [] };
  const qTokens = [...new Set(tokenizeNormalized(queryName))];

  const scored = [];
  for (const item of items) {
    if (!item || item.is_deleted) continue;
    const titleNorm = normalizeText(item.title || '');
    const searchNorm = normalizeText(item.search_text || '');
    const titleTokens = new Set(tokenizeNormalized(item.title || ''));
    const allTokens = new Set(tokenizeNormalized(`${item.title || ''} ${item.search_text || ''}`));

    const exact = titleNorm === qNorm;
    const prefix = !exact && titleNorm.startsWith(qNorm);
    const containsTitle = !exact && titleNorm.includes(qNorm);
    const containsSearch = !exact && !containsTitle && searchNorm.includes(qNorm);

    let tokenOverlapTitle = 0;
    let tokenOverlapAll = 0;
    if (qTokens.length > 0) {
      let hitT = 0;
      let hitA = 0;
      for (const t of qTokens) {
        if (titleTokens.has(t)) hitT++;
        if (allTokens.has(t)) hitA++;
      }
      tokenOverlapTitle = hitT / qTokens.length;
      tokenOverlapAll = hitA / qTokens.length;
    }

    const fuzzy = diceBigrams(qNorm, titleNorm);

    let matchScore = 0;
    if (exact) matchScore = 1.0;
    else if (prefix) matchScore = Math.max(0.86, 0.72 + fuzzy * 0.25);
    else if (containsTitle && tokenOverlapTitle >= 0.8) matchScore = Math.max(0.82, 0.7 + fuzzy * 0.2);
    else if (tokenOverlapTitle >= 1) matchScore = Math.max(0.82, 0.7 + fuzzy * 0.2);
    else if (tokenOverlapAll >= 0.6 || containsTitle || containsSearch || fuzzy >= 0.55) {
      matchScore = Math.max(
        tokenOverlapTitle * 0.6 + fuzzy * 0.35,
        tokenOverlapAll * 0.5 + fuzzy * 0.3,
        containsTitle ? 0.62 : 0,
        containsSearch ? 0.48 : 0,
      );
    }

    if (matchScore <= 0.25) continue;

    const usage = Number(item.usage_count) || 0;
    const usageBoost = Math.log(1 + Math.max(0, usage)) * 0.04;
    const finalScore = Number((matchScore + usageBoost).toFixed(4));

    scored.push({
      item,
      exact,
      matchScore: Number(matchScore.toFixed(4)),
      usageBoost: Number(usageBoost.toFixed(4)),
      score: finalScore,
    });
  }

  scored.sort((a, b) =>
    (Number(b.exact) - Number(a.exact))
    || (b.score - a.score)
    || ((Number(b.item.usage_count) || 0) - (Number(a.item.usage_count) || 0)),
  );

  const candidates = scored.slice(0, limit);
  const top = candidates[0] || null;
  if (!top) return { best: null, confidence: 'none', candidates: [] };

  const runnerUp = candidates[1] || null;
  const highByExact = top.exact;
  const highByStrongScore = top.matchScore >= 0.8
    && (!runnerUp || (top.score - runnerUp.score >= 0.04) || (Number(top.item.usage_count) || 0) > (Number(runnerUp.item.usage_count) || 0));

  const confidence = (highByExact || highByStrongScore) ? 'high' : (top.matchScore >= 0.45 ? 'low' : 'none');

  return {
    best: confidence !== 'none' ? top : null,
    confidence,
    candidates,
  };
}

// ---------------------------------------------------------------------------
// 5. CALCOLATORI PURI PER I 3 PONTI SICURI
// ---------------------------------------------------------------------------

/**
 * Ricava quantità e unità base effettive di un singolo elemento (es. "1 barattolo" o "100 g"),
 * usando prima i campi mappati sull'elemento e poi i default del ponte.
 */
export function resolveItemBaseServing(item, bridgeConfig = {}) {
  const mapping = bridgeConfig?.mapping || {};
  const data = item?.data || {};

  let baseQty = Number(bridgeConfig?.base_quantity) > 0 ? Number(bridgeConfig.base_quantity) : 100;
  let baseUnit = String(bridgeConfig?.base_unit || 'g').trim() || 'g';

  if (mapping.base_quantity_field && data[mapping.base_quantity_field] != null) {
    const parsedQ = parseNumericValue(data[mapping.base_quantity_field]);
    if (parsedQ > 0) baseQty = parsedQ;
  }
  if (mapping.base_unit_field && data[mapping.base_unit_field]) {
    const rawUnitVal = String(data[mapping.base_unit_field]);
    const parsedServ = parseServingString(rawUnitVal);
    if (parsedServ.quantity > 0 && !mapping.base_quantity_field) baseQty = parsedServ.quantity;
    if (parsedServ.unit) baseUnit = parsedServ.unit;
    else if (rawUnitVal.length <= 12) baseUnit = rawUnitVal.trim();
  }

  return { quantity: baseQty, unit: baseUnit };
}

/**
 * Ponte 1: `scale_and_sum_to_body` → calcola kcal e macro scalati per `(qty / base_qty)`.
 */
export function computeScaleAndSumValues(item, quantity = 100, unit = '', bridgeConfig = {}) {
  const mapping = bridgeConfig?.mapping || {};
  const data = item?.data || {};

  const { quantity: baseQty, unit: baseUnit } = resolveItemBaseServing(item, bridgeConfig);

  const ratio = convertUnitRatio(quantity, unit, baseQty, baseUnit);
  const readScaled = (slotKey) => {
    const fieldKey = mapping[slotKey] || slotKey;
    const raw = data[fieldKey];
    const n = parseNumericValue(raw);
    if (n === null) return 0;
    return Math.round(n * ratio);
  };

  return {
    ratio: Number(ratio.toFixed(4)),
    base_quantity: baseQty,
    base_unit: baseUnit,
    calories_kcal: readScaled('calories_kcal'),
    protein_g: readScaled('protein_g'),
    carbs_g: readScaled('carbs_g'),
    fat_g: readScaled('fat_g'),
  };
}

/** Somma deterministica dei valori nutrizionali dai log di una data. */
export function sumBodyComputedValues(logs = []) {
  const totals = { calories_kcal: 0, protein_g: 0, carbs_g: 0, fat_g: 0 };
  for (const log of logs) {
    if (!log || log.is_deleted) continue;
    const cv = log.computed_values || {};
    totals.calories_kcal += Math.round(Number(cv.calories_kcal) || 0);
    totals.protein_g += Math.round(Number(cv.protein_g) || 0);
    totals.carbs_g += Math.round(Number(cv.carbs_g) || 0);
    totals.fat_g += Math.round(Number(cv.fat_g) || 0);
  }
  return totals;
}

/**
 * Ponte 2: `create_finance_transaction` → prepara la riga per `finance_transactions`.
 */
export function computeFinanceBridgeRecord(item, overrideData = {}, bridgeConfig = {}, logDate = null) {
  const mapping = bridgeConfig?.mapping || {};
  const data = { ...(item?.data || {}), ...(overrideData || {}) };
  const read = (slot) => (mapping[slot] ? data[mapping[slot]] : data[slot]);

  const rawAmount = parseNumericValue(overrideData?.amount ?? read('amount'));
  const amount = rawAmount !== null ? Math.abs(rawAmount) : 0;
  const rawType = String(overrideData?.type ?? read('type') ?? bridgeConfig?.default_type ?? 'expense').trim().toLowerCase();
  const type = (rawType === 'income' || rawType === 'entrata' || rawType === 'incasso') ? 'income' : 'expense';
  const description = String(overrideData?.description ?? read('description') ?? item?.title ?? 'Movimento da raccolta').trim();
  const category = String(overrideData?.category ?? read('category') ?? bridgeConfig?.default_category ?? 'generale').trim() || 'generale';
  const payment_method = String(overrideData?.payment_method ?? read('payment_method') ?? bridgeConfig?.default_payment_method ?? 'carta').trim() || 'carta';
  const dateRaw = overrideData?.date ?? read('date') ?? logDate ?? new Date().toISOString().slice(0, 10);
  const date = String(dateRaw).slice(0, 10);

  return {
    type,
    amount,
    description,
    category,
    payment_method,
    date,
  };
}

/**
 * Ponte 3: `create_todo_or_appointment` → prepara la riga per `todos` o `appointments`.
 */
export function computeAgendaBridgeRecord(item, overrideData = {}, bridgeConfig = {}, logDate = null) {
  const mapping = bridgeConfig?.mapping || {};
  const data = { ...(item?.data || {}), ...(overrideData || {}) };
  const read = (slot) => (mapping[slot] ? data[mapping[slot]] : data[slot]);

  const mode = bridgeConfig?.mode === 'appointment' ? 'appointment' : 'todo';
  const title = String(overrideData?.title ?? read('title') ?? item?.title ?? 'Promemoria da raccolta').trim();
  const dateRaw = overrideData?.date ?? read('date') ?? logDate ?? null;
  const notes = String(overrideData?.notes ?? read('notes') ?? '').trim();

  if (mode === 'appointment') {
    const startDate = dateRaw ? String(dateRaw).trim() : new Date().toISOString().slice(0, 10);
    const start_time = startDate.includes('T') ? startDate : `${startDate.slice(0, 10)}T09:00:00`;
    const location = String(overrideData?.location ?? read('location') ?? '').trim();
    return {
      target_table: 'appointments',
      record: {
        title,
        description: notes,
        location,
        start_time,
        end_time: null,
        is_all_day: !startDate.includes('T'),
        activity_type: 'general',
        compensation_amount: 0,
      },
    };
  }

  const rawPrio = String(overrideData?.priority ?? read('priority') ?? bridgeConfig?.default_priority ?? 'media').trim().toLowerCase();
  const priority = ['bassa', 'media', 'alta', 'urgente'].includes(rawPrio) ? rawPrio : 'media';
  const due_date = dateRaw
    ? (String(dateRaw).includes('T') ? String(dateRaw) : `${String(dateRaw).slice(0, 10)}T09:00:00`)
    : null;

  return {
    target_table: 'todos',
    record: {
      title,
      notes,
      due_date,
      priority,
      compensation_mode: 'none',
      compensation_amount: 0,
      is_completed: false,
      source: 'manual',
    },
  };
}

// ---------------------------------------------------------------------------
// 6. CALCOLATORE MINI-BI DETERMINISTICO
// ---------------------------------------------------------------------------

/**
 * Calcola i KPI principali e le viste sintetiche Mini-BI di una raccolta senza IA:
 * conteggio totale, Top N più usati, medie/somme dei campi numerici chiave, distribuzione tag e recenti.
 */
export function computeCollectionSummary(collection, items = [], { topN = 8, totalCountOverride = null } = {}) {
  const active = (Array.isArray(items) ? items : []).filter(i => i && !i.is_deleted);
  const schemaFields = Array.isArray(collection?.schema_fields) ? collection.schema_fields : [];
  const totalCount = typeof totalCountOverride === 'number' ? totalCountOverride : active.length;

  const totalUsage = active.reduce((sum, it) => sum + (Number(it.usage_count) || 0), 0);

  const topUsed = [...active]
    .filter(it => (Number(it.usage_count) || 0) > 0)
    .sort((a, b) => (Number(b.usage_count) || 0) - (Number(a.usage_count) || 0) || String(b.last_used_at || '').localeCompare(String(a.last_used_at || '')))
    .slice(0, topN);

  const recentItems = [...active]
    .sort((a, b) => String(b.last_used_at || b.updated_at || b.created_at || '').localeCompare(String(a.last_used_at || a.updated_at || a.created_at || '')))
    .slice(0, topN);

  // Campi numerici chiave: prima quelli con summaryMetric=true, poi gli altri numerici (max 4 KPI)
  const numericFields = schemaFields.filter(f => f.type === 'number');
  const prioritized = [
    ...numericFields.filter(f => f.summaryMetric),
    ...numericFields.filter(f => !f.summaryMetric),
  ].slice(0, 4);

  const numericMetrics = prioritized.map(f => {
    const vals = [];
    for (const it of active) {
      const n = parseNumericValue(it.data?.[f.key]);
      if (n !== null) vals.push(n);
    }
    if (vals.length === 0) {
      return { key: f.key, label: f.label, unit: f.unit || '', count: 0, sum: 0, avg: null, min: null, max: null };
    }
    const sum = vals.reduce((s, v) => s + v, 0);
    const avg = sum / vals.length;
    return {
      key: f.key,
      label: f.label,
      unit: f.unit || '',
      count: vals.length,
      sum: Math.round(sum * 100) / 100,
      avg: Math.round(avg * 10) / 10,
      min: Math.min(...vals),
      max: Math.max(...vals),
    };
  });

  const tagCounts = new Map();
  for (const it of active) {
    for (const tag of Array.isArray(it.tags) ? it.tags : []) {
      const clean = String(tag || '').trim();
      if (!clean) continue;
      tagCounts.set(clean, (tagCounts.get(clean) || 0) + 1);
    }
  }
  const topTags = [...tagCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 10)
    .map(([tag, count]) => ({ tag, count }));

  return {
    totalCount,
    sampleCount: active.length,
    totalUsage,
    topUsed,
    numericMetrics,
    topTags,
    recentItems,
  };
}
