// tests/helpers/fake-supabase.js
// Supabase "finto ma severo": rispetta lo schema reale (colonne inesistenti, NOT NULL, colonne generate, tipi),
// CHECK, policy RLS multi-utente (auth.uid() = user_id), vincoli univoci per utente e delete_my_account().
// Serve a provare il percorso COMPLETO multi-utente + Telegram → cloud → app.

import { CLOUD_SCHEMA } from '../../src/services/cloud-schema.js';
import { hybridScore, cosine } from '../../src/services/rag-core.js';
import { hashPrompt } from '../../src/services/ai-trace.js';

const CHECKS = {
  clients: { type: ['person', 'company'] },
  projects: { status: ['idea', 'active', 'paused', 'completed', 'archived'] },
  todos: { priority: ['bassa', 'media', 'alta', 'urgente'], source: ['manual', 'ai', 'integration'], compensation_mode: ['autonomous', 'included_in_quote', 'extra', 'none'] },
  quotes: { status: ['bozza', 'inviato', 'accettato', 'rifiutato', 'scaduto'] },
  payments: { status: ['previsto', 'incassato', 'annullato'], type: ['acconto', 'saldo', 'extra', 'rimborso', 'altro'] },
  finance_transactions: { type: ['income', 'expense'], recurrence_frequency: ['monthly', 'yearly', 'weekly', 'annual'] },
  trading_items: { status: ['in_stock', 'sold', 'reserved', 'returned'] },
  ai_note_queue: { source: ['web', 'telegram'], status: ['queued', 'processed'] },
  ai_traces: { status: ['ok', 'error'], router_tier: ['fast', 'balanced', 'strong'], user_feedback: [-1, 1] },
  brain_waiting_items: {
    kind: ['batch_extraction', 'collection_import', 'collection_log', 'emergent_collection', 'rule_suggestion', 'mcp_action'],
    status: ['pending', 'approved', 'rejected', 'expired'],
  },
};

// Tabelle (oltre a quelle in CLOUD_SCHEMA) non incluse in SYNCED_TABLES (bot Telegram, log trace on-demand, versioni profilo, item/log raccolte paginati)
const EXTRA_TABLES = [
  'telegram_pending_actions',
  'telegram_bot_subscribers',
  'telegram_processed_updates',
  'ai_traces',
  'brain_assistant_profile_versions',
  'ai_response_cache',
  'brain_collection_items',
  'brain_collection_logs',
];

let uuidCounter = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++uuidCounter).padStart(12, '0')}`;

let clock = Date.parse('2026-11-11T10:00:00.000Z');
const tick = () => new Date((clock += 1000)).toISOString();

const TYPE_CHECKS = {
  uuid: v => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(v)),
  date: v => /^\d{4}-\d{2}-\d{2}/.test(String(v)),
  numeric: v => typeof v === 'number' && Number.isFinite(v),
  bool: v => typeof v === 'boolean',
};

export function createFakeCloud() {
  const tables = {};
  for (const name of [...Object.keys(CLOUD_SCHEMA), ...EXTRA_TABLES]) tables[name] = [];
  const users = [];
  const channels = [];
  const state = { failNext: null, calls: [] };

  const generatedFor = (table, row) => {
    if (table === 'trading_items') {
      const sale = row.sale_price;
      if (sale === null || sale === undefined) return { net_profit: null, roi_percent: null };
      const cost = Number(row.purchase_price) + Number(row.extra_costs || 0);
      const net = Number(sale) - cost - Number(row.platform_fees || 0);
      return { net_profit: Math.round(net * 100) / 100, roi_percent: cost > 0 ? Math.round((net / cost) * 10000) / 100 : null };
    }
    return {};
  };

  function validate(table, row, isInsert) {
    const cols = CLOUD_SCHEMA[table];
    if (!cols) return null; // tabelle del bot: nessuna validazione di schema
    for (const [key, value] of Object.entries(row)) {
      const spec = cols[key];
      if (!spec) return { code: 'PGRST204', message: `Could not find the '${key}' column of '${table}' in the schema cache` };
      if (spec.g && value !== undefined) return { code: '428C9', message: `cannot insert a non-DEFAULT value into column "${key}"` };
      if (value === null || value === undefined) continue;
      const base = spec.t;
      if (TYPE_CHECKS[base] && !TYPE_CHECKS[base](value)) return { code: '22P02', message: `invalid input syntax for type ${base}: "${value}" (column ${key})` };
      if (base.startsWith('int') && !Number.isInteger(value)) return { code: '22P02', message: `invalid input syntax for type integer: "${value}" (column ${key})` };
      const allowed = CHECKS[table]?.[key];
      if (allowed && !allowed.includes(value)) return { code: '23514', message: `new row for relation "${table}" violates check constraint on "${key}"` };
    }
    if (isInsert) {
      for (const [key, spec] of Object.entries(cols)) {
        if (!spec.n && !spec.d && !spec.g && (row[key] === undefined || row[key] === null)) {
          return { code: '23502', message: `null value in column "${key}" of relation "${table}" violates not-null constraint` };
        }
      }
    }
    return null;
  }

  function emit(table, eventType, row, old) {
    for (const ch of channels) {
      for (const h of ch.handlers) {
        if (h.table === table && ch.uid && (row?.user_id === ch.uid || old?.user_id === ch.uid)) {
          h.cb({ eventType, new: row, old: old || {}, table });
        }
      }
    }
  }

  function makeClient(uid, { service = false } = {}) {
    const visible = (table, row) => {
      if (service) return true;
      if (!uid) return false;
      if (table === 'telegram_processed_updates') return false;
      if (table === 'quote_items' || table === 'quote_extra_services') {
        const q = tables.quotes.find(x => x.id === row.quote_id);
        return Boolean(q && q.user_id === uid);
      }
      if (table === 'quote_item_images') {
        const qi = tables.quote_items.find(x => x.id === row.quote_item_id);
        const q = qi ? tables.quotes.find(x => x.id === qi.quote_id) : null;
        return Boolean(q && q.user_id === uid);
      }
      return row.user_id === uid;
    };

    function from(table) {
      if (!tables[table]) {
        return { select: () => ({ then: res => res({ data: null, error: { code: '42P01', message: `relation "${table}" does not exist` } }) }) };
      }
      const q = { op: 'select', filters: [], order: null, range: null, limit: null, single: false, head: false, count: false, returning: false, values: null, opts: {} };

      const exec = () => {
        state.calls.push({ table, op: q.op, as: service ? 'service' : uid ? 'user' : 'anon', rows: Array.isArray(q.values) ? q.values.length : undefined });
        if (state.failNext && state.failNext.table === table) {
          const err = state.failNext.error;
          if (!state.failNext.sticky) state.failNext = null;
          return { data: null, error: err };
        }
        if (!service && !uid) return { data: null, error: { code: '42501', message: 'permission denied (not authenticated)' } };

        const match = row => q.filters.every(f => f(row));
        const rows = tables[table];

        if (q.op === 'select') {
          let out = rows.filter(r => visible(table, r) && match(r));
          if (q.order) out = [...out].sort((a, b) => String(a[q.order.col]).localeCompare(String(b[q.order.col])) * (q.order.asc ? 1 : -1));
          const total = out.length;
          if (q.range) out = out.slice(q.range[0], q.range[1] + 1);
          if (q.limit !== null) out = out.slice(0, q.limit);
          if (q.head) return { data: null, error: null, count: total };
          let data = out.map(r => structuredClone(r));
          if (q.columns) data = data.map(r => Object.fromEntries(q.columns.filter(c => c in r).map(c => [c, r[c]])));
          if (q.single) return data.length === 1 ? { data: data[0], error: null } : { data: null, error: { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' } };
          return { data, error: null, count: q.count ? total : undefined };
        }

        if (q.op === 'insert' || q.op === 'upsert') {
          const incoming = Array.isArray(q.values) ? q.values : [q.values];
          const written = [];
          // controllo atomico: se una riga è sbagliata, nessuna viene scritta (come un'unica istruzione SQL)
          const prepared = [];
          for (const input of incoming) {
            const row = { ...input };
            if (!service && row.user_id !== undefined && row.user_id !== uid) {
              return { data: null, error: { code: '42501', message: `new row violates row-level security policy for table "${table}"` } };
            }
            if (!service && row.user_id === undefined && 'user_id' in (CLOUD_SCHEMA[table] || { user_id: 1 })) row.user_id = uid;
            const conflictCols = String(q.opts.onConflict || 'id').split(',').map(c => c.trim()).filter(Boolean);
            const existing = q.op === 'upsert' && conflictCols.every(k => row[k] !== undefined)
              ? rows.find(r => conflictCols.every(k => r[k] === row[k]) && (service || r.user_id === uid))
              : null;
            const err = validate(table, row, !existing);
            if (err) return { data: null, error: err };
            // chiave primaria vera: due volte lo stesso update_id = errore, come in Postgres (serve per i doppioni Telegram)
            if (q.op === 'insert' && table === 'telegram_processed_updates'
                && rows.some(r => r.update_id === row.update_id)) {
              return { data: null, error: { code: '23505', message: `duplicate key value violates unique constraint "telegram_processed_updates_pkey"` } };
            }
            // PK globale su body_exercise_columns.id + unicità per (user_id, slug)
            if (table === 'body_exercise_columns') {
              const otherSameId = rows.find(r => r !== existing && row.id !== undefined && r.id === row.id);
              if (otherSameId) {
                return { data: null, error: { code: '23505', message: `duplicate key value violates unique constraint "body_exercise_columns_pkey"` } };
              }
              if (row.slug) {
                const otherSameSlug = rows.find(r => r !== existing && r.user_id === row.user_id && r.slug === row.slug);
                if (otherSameSlug) {
                  return { data: null, error: { code: '23505', message: `duplicate key value violates unique constraint "idx_body_exercise_columns_user_slug"` } };
                }
              }
            }
            // Unicità multi-utente su brain_nodes: (user_id, lower(label), node_type)
            if (table === 'brain_nodes' && row.label && row.node_type) {
              const dupNode = rows.find(
                r => r !== existing
                  && r.user_id === row.user_id
                  && String(r.label || '').toLowerCase() === String(row.label).toLowerCase()
                  && r.node_type === row.node_type,
              );
              if (dupNode) {
                return { data: null, error: { code: '23505', message: `duplicate key value violates unique constraint "idx_brain_nodes_unique_user_label_type"` } };
              }
            }
            // Unicità su user_profiles.user_id (PK)
            if (table === 'user_profiles' && !existing) {
              const dupProf = rows.find(r => r.user_id === row.user_id);
              if (dupProf) {
                return { data: null, error: { code: '23505', message: `duplicate key value violates unique constraint "user_profiles_pkey"` } };
              }
            }
            prepared.push({ row, existing });
          }
          for (const { row, existing } of prepared) {
            if (existing) {
              const old = structuredClone(existing);
              Object.assign(existing, row, { updated_at: tick() }, generatedFor(table, { ...existing, ...row }));
              written.push(existing);
              emit(table, 'UPDATE', structuredClone(existing), old);
            } else {
              const hasId = CLOUD_SCHEMA[table] ? Boolean(CLOUD_SCHEMA[table].id) : !['telegram_bot_subscribers', 'telegram_processed_updates'].includes(table);
              const full = { id: hasId ? uuid() : undefined, created_at: tick(), updated_at: tick(), extra: CLOUD_SCHEMA[table]?.extra ? {} : undefined, ...row };
              if (!hasId) delete full.id;
              if (full.extra === undefined) delete full.extra;
              if (CLOUD_SCHEMA[table] && 'is_deleted' in CLOUD_SCHEMA[table] && full.is_deleted === undefined) full.is_deleted = false;
              Object.assign(full, generatedFor(table, full));
              rows.push(full);
              written.push(full);
              emit(table, 'INSERT', structuredClone(full));
            }
          }
          if (q.returning) {
            const data = written.map(r => structuredClone(r));
            return q.single ? { data: data[0] || null, error: null } : { data, error: null };
          }
          return { data: null, error: null };
        }

        if (q.op === 'update') {
          const targets = rows.filter(r => visible(table, r) && match(r));
          const err = validate(table, q.values, false);
          if (err) return { data: null, error: err };
          for (const r of targets) {
            const old = structuredClone(r);
            Object.assign(r, q.values, { updated_at: tick() });
            emit(table, 'UPDATE', structuredClone(r), old);
          }
          return { data: q.returning ? targets.map(r => structuredClone(r)) : null, error: null };
        }

        if (q.op === 'delete') {
          const targets = rows.filter(r => visible(table, r) && match(r));
          for (const r of targets) {
            rows.splice(rows.indexOf(r), 1);
            emit(table, 'DELETE', null, structuredClone(r));
            // ON DELETE CASCADE: eliminando un documento spariscono i suoi pezzi
            if (table === 'brain_documents') {
              tables.brain_memories = tables.brain_memories.filter(m => m.document_id !== r.id);
            }
            if (table === 'brain_collections') {
              tables.brain_collection_items = tables.brain_collection_items.filter(i => i.collection_id !== r.id);
            }
          }
          return { data: null, error: null };
        }
        return { data: null, error: { message: 'operazione non supportata' } };
      };

      const builder = {
        select(cols, opts = {}) {
          if (q.op === 'select') {
            q.head = Boolean(opts.head);
            q.count = Boolean(opts.count);
            if (typeof cols === 'string' && cols.trim() && cols.trim() !== '*') q.columns = cols.split(',').map(c => c.trim());
          } else q.returning = true;
          return builder;
        },
        insert(values) { q.op = 'insert'; q.values = values; return builder; },
        upsert(values, opts = {}) { q.op = 'upsert'; q.values = values; q.opts = opts; return builder; },
        update(values) { q.op = 'update'; q.values = values; return builder; },
        delete() { q.op = 'delete'; return builder; },
        eq(col, v) { q.filters.push(r => r[col] === v); return builder; },
        neq(col, v) { q.filters.push(r => r[col] !== v); return builder; },
        gt(col, v) { q.filters.push(r => String(r[col]) > String(v)); return builder; },
        gte(col, v) { q.filters.push(r => r[col] !== null && r[col] !== undefined && String(r[col]) >= String(v)); return builder; },
        lt(col, v) { q.filters.push(r => r[col] !== null && r[col] !== undefined && String(r[col]) < String(v)); return builder; },
        lte(col, v) { q.filters.push(r => r[col] !== null && r[col] !== undefined && String(r[col]) <= String(v)); return builder; },
        not(col, op, val) {
          if (op === 'is' && val === null) {
            q.filters.push(r => r[col] !== null && r[col] !== undefined);
          } else if (op === 'eq') {
            q.filters.push(r => r[col] !== val);
          }
          return builder;
        },
        is(col, v) { q.filters.push(r => (v === null ? r[col] === null || r[col] === undefined : r[col] === v)); return builder; },
        in(col, list) { q.filters.push(r => list.includes(r[col])); return builder; },
        contains(col, vals) {
          const list = Array.isArray(vals) ? vals : [vals];
          q.filters.push(r => Array.isArray(r[col]) && list.every(v => r[col].includes(v)));
          return builder;
        },
        ilike(col, pattern) {
          const re = new RegExp(`^${pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*')}$`, 'i');
          q.filters.push(r => re.test(String(r[col] ?? '')));
          return builder;
        },
        order(col, { ascending = true } = {}) { q.order = { col, asc: ascending }; return builder; },
        range(a, b) { q.range = [a, b]; return builder; },
        limit(n) { q.limit = n; return builder; },
        single() { q.single = true; return builder; },
        maybeSingle() { q.single = true; return builder; },
        then(resolve, reject) { return Promise.resolve().then(exec).then(resolve, reject); },
      };
      return builder;
    }

    function cascadeDeleteUser(targetUid) {
      const ownedQuoteIds = new Set(tables.quotes.filter(q => q.user_id === targetUid).map(q => q.id));
      const ownedQuoteItemIds = new Set(tables.quote_items.filter(qi => ownedQuoteIds.has(qi.quote_id)).map(qi => qi.id));
      tables.quote_item_images = tables.quote_item_images.filter(img => !ownedQuoteItemIds.has(img.quote_item_id));
      tables.quote_items = tables.quote_items.filter(qi => !ownedQuoteIds.has(qi.quote_id));
      tables.quote_extra_services = tables.quote_extra_services.filter(es => !ownedQuoteIds.has(es.quote_id));

      for (const [tName, list] of Object.entries(tables)) {
        if (['quote_items', 'quote_item_images', 'quote_extra_services', 'telegram_processed_updates'].includes(tName)) continue;
        tables[tName] = list.filter(r => r.user_id !== targetUid);
      }
      const uIdx = users.findIndex(u => u.id === targetUid);
      if (uIdx >= 0) users.splice(uIdx, 1);
      if (currentUid === targetUid) currentUid = null;
    }

    // Funzioni SQL richiamabili: replica fedele delle RPC di migration 010, 013 e 017
    async function rpc(name, params = {}) {
      state.calls.push({ table: name, op: 'rpc', as: service ? 'service' : uid ? 'user' : 'anon' });
      if (!service && !uid) return { data: null, error: { code: '42501', message: 'permission denied (not authenticated)' } };

      if (name === 'delete_my_account') {
        if (!uid) return { data: null, error: { code: '42501', message: 'Autenticazione richiesta per eliminare l\'account.' } };
        cascadeDeleteUser(uid);
        return { data: null, error: null };
      }

      if (name === 'get_brain_kb_version') {
        const filterUser = params.filter_user || null;
        const ownRow = r => (service || r.user_id === uid) && (!filterUser || r.user_id === filterUser);
        const docs = tables.brain_documents.filter(d => !d.is_deleted && ownRow(d));
        const mems = tables.brain_memories.filter(m => !m.is_deleted && ownRow(m));
        const facts = tables.brain_facts.filter(f => f.is_active !== false && !f.extra?.is_deleted && ownRow(f));
        const profs = tables.brain_assistant_profiles.filter(p => ownRow(p));
        const stamp = arr => `${arr.length}:${arr.reduce((best, r) => (String(r.updated_at || '') > best ? String(r.updated_at || '') : best), '')}`;
        const raw = `${stamp(docs)}|${stamp(mems)}|${stamp(facts)}|${stamp(profs)}`;
        return { data: `kb_${hashPrompt(raw) || 'empty'}`, error: null };
      }

      if (name === 'match_ai_response_cache') {
        const emb = typeof params.query_embedding === 'string' ? JSON.parse(params.query_embedding) : params.query_embedding;
        if (!Array.isArray(emb)) return { data: [], error: null };
        const nowIso = new Date().toISOString();
        const threshold = params.similarity_threshold ?? 0.94;
        const out = [];
        for (const c of tables.ai_response_cache) {
          if (!service && c.user_id !== uid) continue;
          if (params.filter_user && c.user_id !== params.filter_user) continue;
          if (String(c.expires_at || '') <= nowIso) continue;
          if (c.embedding_source !== params.filter_source) continue;
          if (c.domain !== params.filter_domain) continue;
          if (c.profile_hash !== params.filter_profile_hash) continue;
          if (c.kb_version !== params.filter_kb_version) continue;
          const qEmb = typeof c.question_embedding === 'string' ? JSON.parse(c.question_embedding) : c.question_embedding;
          if (!Array.isArray(qEmb)) continue;
          const sim = cosine(emb, qEmb);
          if (sim >= threshold) out.push({ ...structuredClone(c), similarity: sim });
        }
        out.sort((a, b) => b.similarity - a.similarity);
        return { data: out.slice(0, 1), error: null };
      }

      if (name === 'match_brain_facts_hybrid') {
        const emb = typeof params.query_embedding === 'string' ? JSON.parse(params.query_embedding) : params.query_embedding;
        const source = params.filter_source || 'openai';
        const threshold = params.match_threshold ?? 0.35;
        const out = [];
        for (const f of tables.brain_facts) {
          if (f.is_active === false || f.extra?.is_deleted) continue;
          if (!service && f.user_id !== uid) continue;
          if (params.filter_user && f.user_id !== params.filter_user) continue;
          const factEmb = typeof f.embedding === 'string' ? JSON.parse(f.embedding) : f.embedding;
          const text = `${f.subject || ''} ${String(f.fact_key || '').replace(/_/g, ' ')} ${f.fact_value || ''}`;
          const s = hybridScore({
            queryEmbedding: emb,
            queryText: params.query_text || '',
            embedding: f.embedding_source === source ? factEmb : null,
            text,
          });
          if (!(s.similarity > threshold || s.lexical > 0)) continue;
          out.push({
            id: f.id,
            subject: f.subject,
            fact_key: f.fact_key,
            fact_value: f.fact_value,
            category: f.category,
            confidence: f.confidence,
            is_active: f.is_active,
            valid_from: f.valid_from,
            created_at: f.created_at,
            source_memory_id: f.source_memory_id || null,
            extra: f.extra || {},
            similarity: s.similarity,
            lexical_rank: s.lexical,
            score: s.score,
          });
        }
        out.sort((a, b) => b.score - a.score);
        return { data: out.slice(0, params.match_count || 20), error: null };
      }

      if (name === 'search_collection_items_hybrid') {
        const emb = typeof params.query_embedding === 'string' ? JSON.parse(params.query_embedding) : params.query_embedding;
        const source = params.filter_source || 'openai';
        const qClean = String(params.query_text || '').trim().toLowerCase();
        const out = [];
        for (const item of tables.brain_collection_items) {
          if (item.is_deleted) continue;
          if (!service && item.user_id !== uid) continue;
          if (params.filter_user && item.user_id !== params.filter_user) continue;
          if (params.filter_collection_id && item.collection_id !== params.filter_collection_id) continue;
          const titleLow = String(item.title || '').trim().toLowerCase();
          const hayLow = `${titleLow} ${String(item.search_text || '').toLowerCase()}`;
          const exact = Boolean(qClean) && titleLow === qClean;
          const strRank = !qClean ? 0 : exact ? 1.0 : titleLow.startsWith(qClean) ? 0.85 : titleLow.includes(qClean) ? 0.65 : hayLow.includes(qClean) ? 0.45 : 0;
          const itemEmb = typeof item.embedding === 'string' ? JSON.parse(item.embedding) : item.embedding;
          const s = hybridScore({
            queryEmbedding: emb,
            queryText: params.query_text || '',
            embedding: item.embedding_source === source ? itemEmb : null,
            text: `${item.title || ''} ${item.search_text || ''}`,
          });
          if (!(strRank > 0 || s.lexical > 0 || s.similarity > 0.35)) continue;
          const usage = Number(item.usage_count) || 0;
          const score = (exact ? 1 : 0) + strRank * 0.55 + s.lexical * 0.35 + s.similarity * 0.45 + Math.log(1 + Math.max(usage, 0)) * 0.06;
          out.push({
            id: item.id,
            collection_id: item.collection_id,
            title: item.title,
            data: item.data || {},
            search_text: item.search_text || '',
            tags: item.tags || [],
            usage_count: usage,
            last_used_at: item.last_used_at || null,
            similarity: s.similarity,
            lexical_rank: Math.max(strRank, s.lexical),
            exact_match: exact,
            score,
          });
        }
        out.sort((a, b) => (Number(b.exact_match) - Number(a.exact_match)) || (b.score - a.score) || (b.usage_count - a.usage_count));
        return { data: out.slice(0, params.match_count || 10), error: null };
      }

      if (name !== 'match_brain_memories_hybrid') return { data: null, error: { code: 'PGRST202', message: `function ${name} not found` } };
      const emb = typeof params.query_embedding === 'string' ? JSON.parse(params.query_embedding) : params.query_embedding;
      const source = params.filter_source || 'openai';
      const out = [];
      for (const m of tables.brain_memories) {
        if (m.is_deleted) continue;
        if (!service && m.user_id !== uid) continue;
        if (params.filter_user && m.user_id !== params.filter_user) continue;
        if (params.filter_domain && m.domain !== params.filter_domain) continue;
        const doc = m.document_id ? tables.brain_documents.find(d => d.id === m.document_id) : null;
        if (doc?.is_deleted) continue;
        const memEmb = typeof m.embedding === 'string' ? JSON.parse(m.embedding) : m.embedding;
        const s = hybridScore({ queryEmbedding: emb, queryText: params.query_text, embedding: m.embedding_source === source ? memEmb : null, text: `${m.title || ''} ${m.content || ''}` });
        if (!(s.similarity > params.match_threshold || s.lexical > 0)) continue;
        out.push({
          id: m.id, document_id: m.document_id || null, chunk_index: m.chunk_index || 0, title: m.title, content: m.content,
          domain: m.domain, source_type: m.source_type, source_date: m.source_date || doc?.original_date || null, created_at: m.created_at,
          document_title: doc?.title || null, document_provider: doc?.source_provider || null,
          similarity: s.similarity, lexical_rank: s.lexical, score: s.score,
        });
      }
      out.sort((a, b) => b.score - a.score);
      return { data: out.slice(0, params.match_count || 8), error: null };
    }

    return {
      from,
      rpc,
      channel(name) {
        const ch = { name, uid, handlers: [] };
        const api = {
          on(_type, filter, cb) { ch.handlers.push({ table: filter.table, cb }); return api; },
          subscribe() { channels.push(ch); return api; },
          _ch: ch,
        };
        return api;
      },
      removeChannel(api) { const i = channels.indexOf(api?._ch); if (i >= 0) channels.splice(i, 1); },
      auth: authApi(uid),
      functions: {
        invoke: async (name, opts) => {
          if (cloud.functionHandlers[name]) return cloud.functionHandlers[name](opts, { uid, cascadeDeleteUser });
          if (name === 'delete-account') {
            if (!uid) return { data: null, error: { message: 'Token di autenticazione mancante.' } };
            cascadeDeleteUser(uid);
            return { data: { ok: true, deleted_user_id: uid, removed_files: 0 }, error: null };
          }
          return { data: null, error: { message: `Function ${name} not found` } };
        },
      },
    };
  }

  let currentUid = null;
  function authApi() {
    return {
      async getSession() {
        return { data: { session: currentUid ? { user: users.find(u => u.id === currentUid), access_token: 't' } : null }, error: null };
      },
      async signUp({ email, password, options } = {}) {
        const normEmail = String(email || '').trim().toLowerCase();
        if (users.some(u => u.email.toLowerCase() === normEmail)) {
          return { data: { user: null, session: null }, error: { message: 'User already registered' } };
        }
        const user = { id: uuid(), email: normEmail, password, email_confirmed: !state.requireEmailConfirmation };
        users.push(user);
        // Trigger `trg_create_user_profile` su auth.users
        tables.user_profiles.push({
          user_id: user.id,
          display_name: options?.data?.display_name || '',
          nutrition_targets: { calories: 2200, protein: 150, carbs: 220, fat: 70 },
          extra: {},
          created_at: tick(),
          updated_at: tick(),
        });
        if (state.requireEmailConfirmation) {
          return { data: { user, session: null }, error: null };
        }
        currentUid = user.id;
        return { data: { user, session: { user, access_token: 't' } }, error: null };
      },
      async signInWithPassword({ email, password }) {
        const normEmail = String(email || '').trim().toLowerCase();
        const user = users.find(u => u.email.toLowerCase() === normEmail && u.password === password);
        if (!user) return { data: { user: null, session: null }, error: { message: 'Invalid login credentials' } };
        if (user.email_confirmed === false) return { data: { user: null, session: null }, error: { message: 'Email not confirmed' } };
        currentUid = user.id;
        return { data: { user, session: { user, access_token: 't' } }, error: null };
      },
      async resend({ email }) {
        state.calls.push({ table: 'auth.resend', op: 'resend', email });
        return { data: {}, error: null };
      },
      async resetPasswordForEmail(email, opts) {
        state.calls.push({ table: 'auth.resetPasswordForEmail', op: 'reset', email, opts });
        return { data: {}, error: null };
      },
      async updateUser({ password }) {
        const user = users.find(u => u.id === currentUid);
        if (!user) return { data: { user: null }, error: { message: 'Not authenticated' } };
        if (password) user.password = password;
        return { data: { user }, error: null };
      },
      async signOut() { currentUid = null; return { error: null }; },
      onAuthStateChange() { return { data: { subscription: { unsubscribe() {} } } }; },
      admin: {
        listUsers: async () => ({ data: { users: users.map(u => ({ id: u.id, email: u.email })) }, error: null }),
        deleteUser: async (targetUid) => {
          const uIdx = users.findIndex(u => u.id === targetUid);
          if (uIdx >= 0) users.splice(uIdx, 1);
          return { data: {}, error: null };
        },
      },
    };
  }

  const cloud = {
    tables,
    users,
    state,
    functionHandlers: {},
    /** Client del browser (anon key + login): soggetto a RLS */
    browser: () => makeClient(currentUid),
    /** Client autenticato esplicito per un dato userId (test multi-utente paralleli) */
    browserFor: (targetUid) => makeClient(targetUid),
    /** Client dell'Edge Function (service role): bypassa RLS */
    service: () => makeClient(null, { service: true }),
    get currentUid() { return currentUid; },
    /** Simula un errore del database alla prossima operazione sulla tabella */
    failNext(table, error, sticky = false) { state.failNext = { table, error, sticky }; },
  };
  return cloud;
}
