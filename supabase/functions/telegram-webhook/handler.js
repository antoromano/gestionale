// supabase/functions/telegram-webhook/handler.js
// Logica del bot Telegram, separata da Deno per poterla PROVARE con test veri (tests/telegram-e2e.test.js).
//
// REGOLE
//  1. Ogni scrittura nel database è verificata: il bot scrive "salvato" SOLO se il database ha confermato.
//  2. Ogni riga ha il user_id dell'utente associato alla chat (lookup su telegram_bot_subscribers): l'app la vede subito (RLS) e in tempo reale.
//  3. Senza TELEGRAM_ALLOWED_USER_ID (o modalità multi-utente esplicita con subscriber autorizzato) il bot non accetta nessuno (fallisce in modo chiuso).
//  4. Se l'IA non è disponibile lo dice, con il motivo; non inventa dati in silenzio.
//  5. Le scritture dirette hanno un pulsante "Annulla".
//
// Dipendenze iniettate: { env, supabase, fetch } (in produzione arrivano da index.ts).

import { parseWorkoutNotation, DEFAULT_BODY_COLUMNS } from './body-parser.js';
import { generateStructured } from './ai-providers.js';
import { askPersonalRagServer, loadUserRoutingConfig } from './rag-server.js';
import { formatAnswerText, normalizeProfile, detectDomain, CANONICAL_DOMAINS } from './rag-core.js';
import { routeAiRequest } from './ai-router.js';
import { recordTrace, estimateCostEur, hashPrompt } from './ai-trace.js';
import { classifyTier1Text } from './unified-entry-core.js';

const ok = (body = { ok: true }) => ({ status: 200, body });
const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// ---------------------------------------------------------------------------
// Telegram API
// ---------------------------------------------------------------------------

function telegram(deps) {
  const token = deps.env.TELEGRAM_BOT_TOKEN;
  const call = async (method, payload) => {
    if (!token) return { ok: false, description: 'TELEGRAM_BOT_TOKEN mancante' };
    const res = await deps.fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return res.json().catch(() => ({ ok: false }));
  };
  return {
    send: (chat_id, text, reply_markup) => call('sendMessage', { chat_id, text, parse_mode: 'HTML', ...(reply_markup ? { reply_markup } : {}) }),
    edit: (chat_id, message_id, text) => call('editMessageText', { chat_id, message_id, text, parse_mode: 'HTML' }),
    answer: (callback_query_id, text) => call('answerCallbackQuery', { callback_query_id, text }),
    typing: (chat_id) => call('sendChatAction', { chat_id, action: 'typing' }),
    async download(file_id) {
      if (!token) throw new Error('TELEGRAM_BOT_TOKEN mancante');
      const info = await (await deps.fetch(`https://api.telegram.org/bot${token}/getFile?file_id=${file_id}`)).json();
      const path = info?.result?.file_path;
      if (!path) throw new Error('Telegram non ha restituito il file');
      const buf = await (await deps.fetch(`https://api.telegram.org/file/bot${token}/${path}`)).arrayBuffer();
      let binary = '';
      const bytes = new Uint8Array(buf);
      for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return btoa(binary);
    },
  };
}

// ---------------------------------------------------------------------------
// Sicurezza e proprietario
// ---------------------------------------------------------------------------

export function isAuthorized(env, fromId, chatId) {
  const allowed = String(env.TELEGRAM_ALLOWED_USER_ID || '').split(',').map(s => s.trim()).filter(Boolean);
  if (allowed.length === 0) return false; // fail closed
  return allowed.includes(String(fromId)) || allowed.includes(String(chatId));
}

/**
 * Risolve il `user_id` proprietario per la chat Telegram in modo sicuro per il multi-utente:
 *  1. Lookup esplicito in `telegram_bot_subscribers` per `chat_id` (con `is_authorized = true` e `user_id` valorizzato).
 *  2. Fallback opzionale alla configurazione esplicita `env.TELEGRAM_OWNER_USER_ID` (solo per chat già autorizzate).
 * Non usa MAI `listUsers({ page: 1, perPage: 1 })` per evitare di associare dati al primo utente arbitrario.
 */
async function resolveOwnerForChat(supabase, env, chatId, { allowUnlinkedFallback = true } = {}) {
  if (chatId !== undefined && chatId !== null) {
    const { data, error } = await supabase
      .from('telegram_bot_subscribers')
      .select('user_id, is_authorized')
      .eq('chat_id', chatId)
      .limit(1);
    if (error) throw new Error(`Impossibile leggere il collegamento Telegram: ${error.message}`);
    const row = data?.[0];
    if (row?.user_id && row.is_authorized !== false) {
      return { userId: row.user_id, fromSubscriber: true };
    }
  }
  const configuredOwner = String(env?.TELEGRAM_OWNER_USER_ID || '').trim();
  if (allowUnlinkedFallback && configuredOwner) {
    return { userId: configuredOwner, fromSubscriber: false };
  }
  return { userId: null, fromSubscriber: false };
}

function must(res, what) {
  if (res.error) throw new Error(`${what}: ${res.error.message}`);
  return res.data;
}

// ---------------------------------------------------------------------------
// Date
// ---------------------------------------------------------------------------

function localDate(deps, unixSeconds, text = '') {
  const tz = deps.env.TIMEZONE || 'Europe/Rome';
  const base = unixSeconds ? new Date(unixSeconds * 1000) : (deps.now ? deps.now() : new Date());
  if (/\bieri\b/i.test(text)) base.setUTCDate(base.getUTCDate() - 1);
  return base.toLocaleDateString('sv-SE', { timeZone: tz });
}

// ---------------------------------------------------------------------------
// Estrazione Body a zero token (notazione 20(10,10,10), peso, kcal, sonno)
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Scrittura nel database (verificata)
// ---------------------------------------------------------------------------

function findDefaultColumn(name = '') {
  const n = name.toLowerCase().trim();
  return DEFAULT_BODY_COLUMNS.find(c => c.name.toLowerCase() === n || c.slug === n.replace(/[^a-z0-9]+/g, '_')) || null;
}

async function ensureColumn(deps, owner, exerciseName) {
  const { supabase } = deps;
  const def = findDefaultColumn(exerciseName);
  const slug = def ? def.slug : exerciseName.toLowerCase().replace(/[^a-z0-9]+/g, '_');

  const existing = must(
    await supabase
      .from('body_exercise_columns')
      .select('id')
      .eq('user_id', owner)
      .eq('slug', slug)
      .limit(1),
    'Lettura colonne Body',
  );
  if (existing && existing.length > 0) return existing[0].id;

  const inserted = must(
    await supabase
      .from('body_exercise_columns')
      .insert({
        user_id: owner,
        name: def ? def.name : exerciseName,
        slug,
        category: def ? def.category : 'pull',
        target_frequency_days: def ? def.target_frequency_days : 3,
        available_variants: def ? def.available_variants : [],
        position: def ? def.position : 99,
        is_active: true,
      })
      .select('id')
      .single(),
    'Creazione colonna Body',
  );
  return inserted.id;
}

/** Scrive il log Body del giorno. @returns {{lines:string[], created:Array}} */
async function saveBody(deps, owner, bd, date) {
  const { supabase } = deps;
  const created = [];
  const lines = [];

  const daily = {};
  for (const k of ['body_weight_kg', 'sleep_hours', 'calories_kcal', 'protein_g', 'carbs_g', 'fat_g']) {
    if (bd[k] !== null && bd[k] !== undefined) daily[k] = bd[k];
  }
  const existing = must(await supabase.from('body_daily_logs').select('id').eq('date', date).eq('user_id', owner).limit(1), 'Lettura log Body');
  let logId;
  if (existing && existing.length > 0) {
    logId = existing[0].id;
    if (Object.keys(daily).length) must(await supabase.from('body_daily_logs').update(daily).eq('id', logId).eq('user_id', owner), 'Aggiornamento log Body');
  } else {
    const row = must(await supabase.from('body_daily_logs').insert({ ...daily, date, user_id: owner }).select('id').single(), 'Creazione log Body');
    logId = row.id;
    created.push({ table: 'body_daily_logs', id: logId });
  }

  for (const w of bd.workouts || []) {
    if (!w?.exercise_name || !w?.raw_notation) continue;
    const parsed = parseWorkoutNotation(w.raw_notation, 'pull');
    if (!parsed.blocks.length) continue;
    const columnId = await ensureColumn(deps, owner, w.exercise_name);
    const prev = must(await supabase.from('body_workout_entries').select('id').eq('date', date).eq('column_id', columnId).eq('user_id', owner).limit(1), 'Lettura allenamenti');
    const entry = { daily_log_id: logId, date, column_id: columnId, raw_notation: parsed.normalized_notation || w.raw_notation, parsed_blocks: parsed.blocks, feeling: 'buono', user_id: owner };
    if (prev && prev.length > 0) {
      must(await supabase.from('body_workout_entries').update(entry).eq('id', prev[0].id).eq('user_id', owner), 'Aggiornamento allenamento');
    } else {
      const row = must(await supabase.from('body_workout_entries').insert(entry).select('id').single(), 'Creazione allenamento');
      created.push({ table: 'body_workout_entries', id: row.id });
    }
    lines.push(`• ${esc(w.exercise_name)}: <b>${esc(parsed.blocks.map(b => b.display_label).join(' + ') || w.raw_notation)}</b>`);
  }
  if (daily.body_weight_kg !== undefined) lines.push(`• Peso: <b>${daily.body_weight_kg} kg</b>`);
  if (daily.sleep_hours !== undefined) lines.push(`• Sonno: <b>${daily.sleep_hours} h</b>`);
  if (daily.calories_kcal !== undefined) lines.push(`• Calorie: <b>${daily.calories_kcal} kcal</b>${daily.protein_g ? ` (P ${daily.protein_g} g)` : ''}`);
  return { lines, created, section: 'Body' };
}

async function insertRows(supabase, table, rows, what) {
  if (!rows.length) return [];
  const data = must(await supabase.from(table).insert(rows).select('id'), what);
  return (data || []).map(r => ({ table, id: r.id }));
}

/**
 * Applica un'estrazione (messaggio singolo o digest). Ogni sezione è indipendente: un errore in una non cancella le altre
 * e viene riportato con onestà.
 * @returns {{saved:string[], failed:string[], created:Array}}
 */
export async function applyExtraction(deps, owner, ex, date) {
  const { supabase } = deps;
  const saved = [];
  const failed = [];
  const created = [];

  const section = async (label, fn) => {
    try {
      const r = await fn();
      if (r) { created.push(...(r.created || [])); saved.push(...(r.lines || [])); }
    } catch (err) {
      failed.push(`${label}: ${err.message}`);
    }
  };

  if (ex.body_log) {
    const bd = { ...ex.body_log, workouts: ex.body_log.workouts || (ex.body_log.workout_entries || []).map(w => ({ exercise_name: w.column_name, raw_notation: w.raw_notation })) };
    const hasData = ['body_weight_kg', 'sleep_hours', 'calories_kcal', 'protein_g', 'carbs_g', 'fat_g'].some(k => bd[k] != null) || bd.workouts.length;
    if (hasData) await section('Body', async () => saveBody(deps, owner, bd, String(ex.body_log.date || date).slice(0, 10)));
  }

  const finance = (ex.finance_transactions || []).filter(t => (t?.type === 'income' || t?.type === 'expense') && Number(t?.amount) > 0 && t?.description);
  if (finance.length) {
    await section('Finanze', async () => {
      const rows = finance.map(t => ({ user_id: owner, type: t.type, amount: Math.abs(Number(t.amount)), description: String(t.description), category: t.category || 'generale', date: String(t.date || date).slice(0, 10), payment_method: t.payment_method || 'bonifico' }));
      const refs = await insertRows(supabase, 'finance_transactions', rows, 'Salvataggio movimenti');
      return { created: refs, lines: rows.map(r => `• ${r.type === 'income' ? '💚 Entrata' : '🔻 Uscita'} <b>${r.amount.toFixed(2)} €</b> — ${esc(r.description)}`) };
    });
  }

  const trading = (ex.trading_items || []).filter(t => t?.title && Number(t?.purchase_price) >= 0);
  if (trading.length) {
    await section('Compravendita', async () => {
      const rows = trading.map(t => ({
        user_id: owner, title: String(t.title), platform: ['Vinted', 'Subito', 'eBay'].includes(t.platform) ? t.platform : 'Altro',
        purchase_price: Number(t.purchase_price) || 0, extra_costs: Number(t.extra_costs) || 0, platform_fees: Number(t.platform_fees) || 0,
        sale_price: t.sale_price != null ? Number(t.sale_price) : null,
        status: ['in_stock', 'reserved', 'sold'].includes(t.status) ? t.status : (t.sale_price != null ? 'sold' : 'in_stock'),
        purchase_date: date,
      }));
      const refs = await insertRows(supabase, 'trading_items', rows, 'Salvataggio articoli');
      return { created: refs, lines: rows.map(r => `• 🏷️ ${esc(r.title)} (${r.platform}) acquisto <b>${r.purchase_price.toFixed(2)} €</b>`) };
    });
  }

  const todos = (ex.todos || []).filter(t => t?.title);
  if (todos.length) {
    await section('To-do', async () => {
      const rows = todos.map(t => ({
        user_id: owner, title: String(t.title), notes: t.notes || '', due_date: t.due_date || null,
        priority: ['bassa', 'media', 'alta', 'urgente'].includes(t.priority) ? t.priority : 'media',
        compensation_mode: 'none', is_completed: false, source: 'ai',
      }));
      const refs = await insertRows(supabase, 'todos', rows, 'Salvataggio to-do');
      return { created: refs, lines: rows.map(r => `• 📋 ${esc(r.title)}`) };
    });
  }

  const appts = (ex.appointments || []).filter(a => a?.title && a?.start_time);
  if (appts.length) {
    await section('Agenda', async () => {
      const rows = appts.map(a => ({ user_id: owner, title: String(a.title), description: a.description || '', start_time: a.start_time, end_time: a.end_time || null, location: a.location || '', is_all_day: Boolean(a.is_all_day) }));
      const refs = await insertRows(supabase, 'appointments', rows, 'Salvataggio eventi');
      return { created: refs, lines: rows.map(r => `• 📅 ${esc(r.title)}`) };
    });
  }
  return { saved, failed, created };
}

// ---------------------------------------------------------------------------
// Estrazione con IA (un messaggio o l'intera coda)
// ---------------------------------------------------------------------------

const EXTRACTION_PROMPT = `
Sei il motore di estrazione di "Gestionale". Ricevi uno o più appunti (numerati). Elaborali TUTTI in un'unica risposta,
output compatto, ZERO convenevoli, SOLO JSON valido con questa forma (ometti o usa null/[] ciò che non c'è):
{
  "summary": "una riga per appunto: 'n → destinazione'",
  "body_log": { "date": "YYYY-MM-DD", "sleep_hours": null, "body_weight_kg": null, "calories_kcal": null, "protein_g": null, "carbs_g": null, "fat_g": null,
                "workouts": [{ "exercise_name": "Pull Up|Dips|Push Up|Affondi|Squat / Sissy|Femo|Stacchi|Cardio & Sport", "raw_notation": "es. 20(10,10,10,10)" }] } | null,
  "finance_transactions": [{ "type": "income|expense", "amount": 0, "description": "", "category": "", "date": "YYYY-MM-DD" }],
  "trading_items": [{ "title": "", "platform": "Vinted|Subito|eBay|Altro", "purchase_price": 0, "extra_costs": 0, "platform_fees": 0, "sale_price": null, "status": "in_stock|reserved|sold" }],
  "todos": [{ "title": "", "notes": "", "due_date": "YYYY-MM-DDTHH:mm:ss|null", "priority": "bassa|media|alta|urgente" }],
  "appointments": [{ "title": "", "start_time": "YYYY-MM-DDTHH:mm:ss", "end_time": null, "location": "", "description": "" }],
  "brain_note": { "title": "", "domain": "work|client|tech|cucina|finance|auto|hobby|general", "domain_display": "", "domain_emoji": "🧠", "node_label": "", "node_type": "recipe|asset|vehicle|client|concept", "properties_summary": "", "fact_subject": "", "fact_key": "", "fact_value": "" } | null
}
Regole: importi SEMPRE positivi (il segno lo dà "type"); più pasti nello stesso giorno si SOMMANO in un solo body_log; non inventare dati mancanti;
usa "brain_note" solo per conoscenza da ricordare (ricette, fatti su clienti, regole), non per azioni operative.`;

async function loadOwnerProfileContext(deps, owner, notes = []) {
  if (!owner || !deps?.supabase) return { text: '', domain: 'personal' };
  const dom = detectDomain(notes.join('\n'));
  try {
    const res = await deps.supabase
      .from('brain_assistant_profiles')
      .select('*')
      .eq('user_id', owner)
      .order('updated_at', { ascending: false })
      .limit(1);
    const raw = res?.data?.[0];
    if (!raw) return { text: '', domain: dom };
    const flat = { ...(raw.extra && typeof raw.extra === 'object' ? raw.extra : {}), ...raw };
    const profile = normalizeProfile(flat);
    const blocks = [];
    if (profile.identity_context) {
      blocks.push(`## Identità e Contesto Aziendale\n${profile.identity_context}`);
    }
    if (profile.global_instructions) {
      blocks.push(`## Come rispondere (regole generali)\n${profile.global_instructions}`);
    }
    const domRule = profile.domain_rules?.[dom];
    if (domRule) {
      blocks.push(`## Regole per l'ambito «${CANONICAL_DOMAINS[dom]?.label || dom}»\n${domRule}`);
    }
    if (profile.live_data_permissions?.clients === true) {
      const cRes = await deps.supabase.from('clients').select('company_name, first_name, last_name').eq('user_id', owner).limit(50);
      const names = (cRes?.data || [])
        .map(c => c.company_name || `${c.first_name || ''} ${c.last_name || ''}`.trim())
        .filter(Boolean);
      if (names.length > 0) {
        blocks.push(`Clienti registrati (consentiti dal profilo privacy): ${names.join(', ')}`);
      }
    }
    return { text: blocks.length > 0 ? `\n\n${blocks.join('\n\n')}` : '', domain: dom };
  } catch {
    return { text: '', domain: dom };
  }
}

async function extractWithAi(deps, notes, date, media = [], owner = null) {
  const startedAt = Date.now();
  const [profileCtx, routingConfig] = await Promise.all([
    loadOwnerProfileContext(deps, owner, notes),
    loadUserRoutingConfig(deps?.supabase, owner),
  ]);
  const joinedNotes = notes.join('\n');
  const route = routeAiRequest({
    task: 'telegram_extract',
    question: joinedNotes,
    domain: profileCtx.domain,
    routingConfig,
  });
  const systemPrompt = `${EXTRACTION_PROMPT}${profileCtx.text}`;
  const promptHash = hashPrompt(systemPrompt);
  const parts = [{ text: `Data odierna: ${date}\n\nAPPUNTI:\n${notes.map((n, i) => `[${i + 1}] ${n}`).join('\n')}` }, ...media];

  try {
    const res = await generateStructured({
      openaiKey: deps.env.OPENAI_API_KEY || '',
      geminiKey: deps.env.GEMINI_API_KEY || '',
      anthropicKey: deps.env.ANTHROPIC_API_KEY || '',
      fetchFn: deps.fetch,
      env: deps.env,
      system: systemPrompt,
      parts,
      temperature: 0.05,
      tier: route.tier,
      providerOrder: route.providerOrder,
      modelOverrides: route.modelOverrides,
    });

    await recordTrace({
      source: 'telegram',
      domain: profileCtx.domain,
      router_tier: route.tier,
      router_reason: route.reason,
      provider: res.provider,
      model: res.model,
      fallback_reason: res.fallbackReason,
      user_input: joinedNotes,
      system_prompt: systemPrompt,
      prompt_hash: promptHash,
      retrieved_context: { notesCount: notes.length, mediaCount: media.length },
      raw_output: res.data,
      usage: res.usage ?? null,
      estimated_cost_eur: estimateCostEur({
        provider: res.provider,
        model: res.model,
        inputTokens: res.usage?.inputTokens ?? null,
        outputTokens: res.usage?.outputTokens ?? null,
      }),
      latency_ms: res.ms,
      breakdown_ms: { llm: res.ms },
      status: 'ok',
    }, { client: deps?.supabase || null, userId: owner });

    return {
      extraction: res.data,
      model: res.model,
      provider: res.provider,
      ms: res.ms,
      usage: res.usage ?? null,
      routerTier: route.tier,
    };
  } catch (err) {
    await recordTrace({
      source: 'telegram',
      domain: profileCtx.domain,
      router_tier: route.tier,
      router_reason: route.reason,
      user_input: joinedNotes,
      system_prompt: systemPrompt,
      prompt_hash: promptHash,
      retrieved_context: { notesCount: notes.length, mediaCount: media.length },
      latency_ms: Date.now() - startedAt,
      status: 'error',
      error_code: err?.code || 'unavailable',
      error_message: err?.message || String(err),
    }, { client: deps?.supabase || null, userId: owner });
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Risposte con pulsante Annulla
// ---------------------------------------------------------------------------

async function replyWithUndo(deps, tg, owner, chatId, header, result) {
  // Il titolo di successo si usa SOLO se il database ha confermato: altrimenti il bot lo dice chiaramente
  let title = header;
  if (result.failed.length && !result.created.length && !result.saved.length) title = '❌ <b>Non sono riuscito a salvare</b>';
  else if (result.failed.length) title = '⚠️ <b>Salvato solo in parte</b>';
  const lines = [title, ...result.saved];
  if (result.failed.length) lines.push('', '❌ <b>Non salvato:</b>', ...result.failed.map(f => `• ${esc(f)}`));

  let markup;
  if (result.created.length) {
    const { data } = await deps.supabase.from('telegram_pending_actions').insert({
      user_id: owner, telegram_chat_id: chatId, action_type: 'undo_log', domain: 'undo',
      proposed_payload: { refs: result.created }, status: 'pending',
    }).select('id').single();
    if (data?.id) markup = { inline_keyboard: [[{ text: '↩️ Annulla', callback_data: `undo:${data.id}` }]] };
  }
  await tg.send(chatId, lines.join('\n'), markup);
}

async function createPendingBrain(deps, tg, owner, chatId, note, rawText, notice) {
  const prop = {
    title: note.title || `Nota Telegram (${note.domain})`, node_label: note.node_label, node_type: note.node_type || 'concept',
    properties_summary: note.properties_summary || rawText, properties: { descrizione: note.properties_summary || rawText, source: 'telegram' },
    fact_subject: note.fact_subject || note.node_label, fact_key: note.fact_key || 'dettagli', fact_value: note.fact_value || note.properties_summary || rawText, raw_text: rawText,
  };
  const row = must(await deps.supabase.from('telegram_pending_actions').insert({
    user_id: owner, telegram_chat_id: chatId, action_type: 'ingest_new_domain', domain: note.domain || 'general', proposed_payload: prop, status: 'pending',
  }).select('id').single(), 'Salvataggio proposta');

  const text = [
    ...(notice ? [notice, ''] : []),
    `${note.domain_emoji || '🧠'} <b>Nuovo argomento: ${esc(note.domain_display || note.domain || 'Generale')}</b>`,
    `• Nodo: <b>${esc(prop.node_label)}</b> (${esc(prop.node_type)})`,
    `• Fatto: <code>${esc(prop.fact_key)}</code> = ${esc(prop.fact_value)}`,
    '', 'Vuoi salvarlo nel Second Brain?',
  ].join('\n');
  await tg.send(chatId, text, { inline_keyboard: [[{ text: '✅ Conferma e Salva', callback_data: `confirm:${row.id}` }, { text: '❌ Ignora', callback_data: `reject:${row.id}` }]] });
}

// ---------------------------------------------------------------------------
// Comandi
// ---------------------------------------------------------------------------

export function parseCommand(text = '') {
  const m = String(text).trim().match(/^\/(start|help|queue|digest|ask)(?:@\w+)?(?:\s+([\s\S]*))?$/i);
  return m ? { name: m[1].toLowerCase(), args: (m[2] || '').trim() } : null;
}

const HELP = [
  '👋 <b>Gestionale</b>',
  '• Scrivi o manda un vocale: <i>"Pull Up 20(10,10,10), peso 75 kg"</i>, <i>"ho speso 45€ di benzina"</i>, <i>"richiamare Marco domani"</i>.',
  '• <code>/queue testo</code> accoda una nota senza consumare IA.',
  '• <code>/digest</code> elabora tutte le note in coda con UNA sola chiamata.',
  '• <code>/ask domanda</code> rispondo usando il tuo archivio (documenti, fatti, dati di oggi) e ti dico le fonti.',
  'Ogni salvataggio ha un pulsante ↩️ Annulla.',
].join('\n');

/** Telegram accetta al massimo 4096 caratteri per messaggio: una risposta lunga si divide a fine riga. */
export function splitForTelegram(text, max = 3900) {
  const out = [];
  let rest = String(text);
  while (rest.length > max) {
    let cut = rest.lastIndexOf('\n', max);
    if (cut < max * 0.5) cut = rest.lastIndexOf(' ', max);
    if (cut < max * 0.5) cut = max;
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^\s+/, '');
  }
  if (rest) out.push(rest);
  return out;
}

async function handleCommand(deps, tg, owner, chatId, cmd, date) {
  const { supabase } = deps;
  if (cmd.name === 'start' || cmd.name === 'help') return tg.send(chatId, HELP);

  // /ask: stessa chat personale dell'app (stesso motore, stesse istruzioni, stessi interruttori privacy)
  if (cmd.name === 'ask') {
    if (!cmd.args) {
      return tg.send(chatId, '❓ Usa <code>/ask domanda</code>.\nEsempi: <i>/ask Cosa posso cucinare stasera per chiudere i macro di oggi?</i> · <i>/ask Cosa avevamo deciso per TechCorp?</i>');
    }
    await tg.typing(chatId);
    try {
      const result = await askPersonalRagServer({ client: supabase, userId: owner, env: deps.env, fetchFn: deps.fetch, question: cmd.args, today: date, traceSource: 'telegram' });
      for (const piece of splitForTelegram(esc(formatAnswerText(result)))) await tg.send(chatId, piece);
    } catch (err) {
      const why = err.code === 'not_configured' || err.code === 'no_api_key' ? 'Nessuna chiave IA è configurata sul server.' : err.message;
      await tg.send(chatId, `❌ Non sono riuscito a rispondere: ${esc(why)}\nRiprova tra poco.`);
    }
    return undefined;
  }

  if (cmd.name === 'queue') {
    if (!cmd.args) return tg.send(chatId, '📝 Usa <code>/queue testo</code> per accodare una nota. Poi <code>/digest</code> le elabora tutte insieme.');
    const ins = await supabase.from('ai_note_queue').insert({ user_id: owner, content: cmd.args, source: 'telegram', status: 'queued' }).select('id').single();
    if (ins.error) return tg.send(chatId, `❌ Nota NON accodata: ${esc(ins.error.message)}`);
    const { count } = await supabase.from('ai_note_queue').select('id', { count: 'exact', head: true }).eq('status', 'queued').eq('user_id', owner);
    return tg.send(chatId, `📝 Nota accodata (${count ?? '?'} in coda). Usa /digest per elaborarle tutte insieme.`);
  }

  // /digest
  const notesRes = await supabase.from('ai_note_queue').select('id, content, created_at').eq('status', 'queued').eq('user_id', owner).order('created_at', { ascending: true }).limit(100);
  if (notesRes.error) return tg.send(chatId, `❌ Impossibile leggere la coda: ${esc(notesRes.error.message)}`);
  const notes = notesRes.data || [];
  if (!notes.length) return tg.send(chatId, '📭 La coda appunti è vuota. Aggiungi note con /queue testo.');

  let extraction;
  try {
    ({ extraction } = await extractWithAi(deps, notes.map(n => n.content), date, [], owner));
  } catch (err) {
    // Le note restano in coda: nessuna perdita
    const why = err.code === 'no_api_key' ? 'Nessuna chiave IA è configurata sul server.' : err.message;
    return tg.send(chatId, `❌ Digest non eseguito: ${esc(why)}\nLe ${notes.length} note restano in coda.`);
  }
  const result = await applyExtraction(deps, owner, extraction, date);
  const mark = await supabase.from('ai_note_queue').update({ status: 'processed', processed_at: new Date().toISOString() }).in('id', notes.map(n => n.id)).eq('user_id', owner);
  if (mark.error) result.failed.push(`Coda: note salvate ma non segnate come elaborate (${mark.error.message})`);

  const header = `✅ <b>Digest completato</b>: ${notes.length} ${notes.length === 1 ? 'nota' : 'note'} in 1 chiamata.`;
  const extra = extraction.summary ? [`<i>${esc(String(extraction.summary).slice(0, 600))}</i>`] : [];
  await replyWithUndo(deps, tg, owner, chatId, header, { ...result, saved: [...result.saved, ...(result.saved.length || result.failed.length ? [] : ['• Nessuna azione operativa individuata']), ...extra] });
}

// ---------------------------------------------------------------------------
// Messaggi
// ---------------------------------------------------------------------------

async function handleMessage(deps, tg, msg) {
  const { supabase } = deps;
  const chatId = msg.chat?.id;
  const fromId = msg.from?.id;

  const envAllowed = isAuthorized(deps.env, fromId, chatId);
  const multiUserMode = String(deps.env.TELEGRAM_MULTIUSER_MODE || '').toLowerCase() === 'true';

  if (!envAllowed && !multiUserMode) {
    const hint = String(deps.env.TELEGRAM_ALLOWED_USER_ID || '').trim() ? '' : ' (TELEGRAM_ALLOWED_USER_ID non è configurato sul server)';
    await tg.send(chatId, `⛔ Non sei autorizzato ad accedere a questo Gestionale.${hint}`);
    return ok({ ok: false, unauthorized: true });
  }

  const resolved = await resolveOwnerForChat(supabase, deps.env, chatId, { allowUnlinkedFallback: envAllowed });
  const owner = resolved.userId;
  if (!owner) {
    if (!envAllowed) {
      await tg.send(chatId, '⛔ Non sei autorizzato ad accedere a questo Gestionale.');
      return ok({ ok: false, unauthorized: true });
    }
    await tg.send(chatId, '⚠️ Chat Telegram non ancora collegata a un account: apri l\'app, collega il tuo ID Telegram in Impostazioni → Telegram e riprova. <b>Non ho salvato nulla.</b>');
    return ok({ ok: false, error: 'no_owner' });
  }

  const sub = await supabase.from('telegram_bot_subscribers').upsert({ chat_id: chatId, user_id: owner, username: msg.from?.username || null, first_name: msg.from?.first_name || null, is_authorized: true }, { onConflict: 'chat_id' });
  if (sub.error) console.warn('subscriber non aggiornato:', sub.error.message);

  const text = (msg.text || msg.caption || '').trim();
  const date = localDate(deps, msg.date, text);
  const cmd = parseCommand(text);
  if (cmd) {
    // per una domanda "oggi" è sempre oggi (la parola "ieri" dentro la domanda non deve spostare la data)
    await handleCommand(deps, tg, owner, chatId, cmd, cmd.name === 'ask' ? localDate(deps, msg.date, '') : date);
    return ok({ ok: true, intent: cmd.name });
  }

  // Media: vocale / foto (solo con IA)
  const media = [];
  try {
    const fileId = msg.voice?.file_id || msg.audio?.file_id;
    if (fileId) media.push({ inline_data: { mime_type: 'audio/ogg', data: await tg.download(fileId) } });
    if (Array.isArray(msg.photo) && msg.photo.length) media.push({ inline_data: { mime_type: 'image/jpeg', data: await tg.download(msg.photo[msg.photo.length - 1].file_id) } });
  } catch (err) {
    await tg.send(chatId, `❌ Non sono riuscito a scaricare il file: ${esc(err.message)}. Non ho salvato nulla.`);
    return ok({ ok: false, error: err.message });
  }
  if (!text && media.length === 0) return ok({ ok: true, ignored: true });

  // Ingresso Unico Livello 1 (0 token routing): una domanda pura senza /ask va direttamente al RAG personale
  if (media.length === 0 && text && classifyTier1Text(text).intent === 'rag_question') {
    await tg.typing(chatId);
    try {
      const result = await askPersonalRagServer({
        client: supabase,
        userId: owner,
        env: deps.env,
        fetchFn: deps.fetch,
        question: text,
        today: localDate(deps, msg.date, ''),
        traceSource: 'telegram',
      });
      for (const piece of splitForTelegram(esc(formatAnswerText(result)))) await tg.send(chatId, piece);
      return ok({ ok: true, intent: 'rag_question' });
    } catch (err) {
      const why = err.code === 'not_configured' || err.code === 'no_api_key' ? 'Nessuna chiave IA è configurata sul server.' : err.message;
      await tg.send(chatId, `❌ Non sono riuscito a rispondere: ${esc(why)}\nRiprova tra poco.`);
      return ok({ ok: false, error: err.code || 'rag_error' });
    }
  }

  // Solo IA: se non risponde, lo dico con il motivo e metto il messaggio da parte (mai perso, mai indovinato)
  try {
    const { extraction } = await extractWithAi(deps, [text || '(vedi allegato)'], date, media, owner);
    const result = await applyExtraction(deps, owner, extraction, date);
    const worked = result.saved.length > 0 || result.failed.length > 0;
    if (worked) {
      await replyWithUndo(deps, tg, owner, chatId, '✅ <b>Salvato</b>', result);
    }
    if (extraction.brain_note?.node_label) {
      await createPendingBrain(deps, tg, owner, chatId, extraction.brain_note, text, null);
    } else if (!worked) {
      await tg.send(chatId, `🤔 Non ho individuato nulla da salvare. Hai scritto: <i>${esc(text.slice(0, 200))}</i>`);
    }
    return ok({ ok: true, intent: 'ai_extraction', saved: result.saved.length, failed: result.failed.length });
  } catch (err) {
    if (!(err instanceof Error && err.name === 'GeminiError')) throw err;
    if (media.length) {
      await tg.send(chatId, `❌ L'IA non ha risposto: ${esc(err.message)}\n<b>Non ho salvato nulla.</b> Riprova tra poco.`);
      return ok({ ok: false, error: err.code });
    }
    const queued = await supabase.from('ai_note_queue').insert({ user_id: owner, content: text, source: 'telegram', status: 'queued' }).select('id').single();
    const kept = queued.error ? '<b>Non sono riuscito nemmeno a metterlo da parte: riscrivilo più tardi.</b>' : 'L\'ho messo da parte nella coda: appena l\'IA torna, /digest lo elabora.';
    await tg.send(chatId, `❌ L'IA non ha risposto: ${esc(err.message)}\nNon ho salvato nulla di strutturato. ${kept}`);
    return ok({ ok: false, error: err.code, queued: !queued.error });
  }
}

// ---------------------------------------------------------------------------
// Pulsanti (conferma / ignora / annulla)
// ---------------------------------------------------------------------------

async function confirmBrain(deps, owner, pending) {
  const { supabase } = deps;
  const prop = pending.proposed_payload || {};
  const domain = pending.domain || 'general';

  const mem = must(await supabase.from('brain_memories').insert({
    user_id: owner, title: prop.title || `Nota Telegram (${domain})`, content: prop.raw_text || prop.properties_summary || '', summary: prop.properties_summary || '',
    domain, source_type: 'telegram', tags: [domain, 'telegram'],
  }).select('id').single(), 'Salvataggio memoria');

  if (prop.node_label) {
    const nodes = must(await supabase.from('brain_nodes').select('id, properties').eq('user_id', owner).ilike('label', prop.node_label).eq('node_type', prop.node_type || 'concept').limit(1), 'Lettura nodi');
    if (nodes && nodes.length) {
      must(await supabase.from('brain_nodes').update({ properties: { ...(nodes[0].properties || {}), ...(prop.properties || {}) } }).eq('id', nodes[0].id), 'Aggiornamento nodo');
    } else {
      must(await supabase.from('brain_nodes').insert({ user_id: owner, label: prop.node_label, node_type: prop.node_type || 'concept', properties: prop.properties || {} }).select('id').single(), 'Creazione nodo');
    }
  }

  if (prop.fact_subject && prop.fact_key && prop.fact_value) {
    const prev = must(await supabase.from('brain_facts').select('id').eq('user_id', owner).ilike('subject', prop.fact_subject).ilike('fact_key', prop.fact_key).eq('is_active', true), 'Lettura fatti');
    const fact = must(await supabase.from('brain_facts').insert({
      user_id: owner, subject: prop.fact_subject, fact_key: prop.fact_key, fact_value: prop.fact_value, category: domain, is_active: true, source_memory_id: mem.id,
    }).select('id').single(), 'Salvataggio fatto');
    for (const p of prev || []) {
      if (p.id !== fact.id) must(await supabase.from('brain_facts').update({ is_active: false, superseded_by: fact.id, valid_to: new Date().toISOString() }).eq('id', p.id), 'Storicizzazione fatto');
    }
  }
}

async function handleCallback(deps, tg, cb) {
  const { supabase } = deps;
  const chatId = cb.message?.chat?.id;
  const messageId = cb.message?.message_id;
  const envAllowed = isAuthorized(deps.env, cb.from?.id, chatId);
  const multiUserMode = String(deps.env.TELEGRAM_MULTIUSER_MODE || '').toLowerCase() === 'true';
  if (!envAllowed && !multiUserMode) {
    await tg.answer(cb.id, 'Non autorizzato.');
    return ok({ ok: false, unauthorized: true });
  }
  const { userId: owner } = await resolveOwnerForChat(supabase, deps.env, chatId, { allowUnlinkedFallback: envAllowed });
  const [verb, id] = String(cb.data || '').split(':');
  if (!owner || !id) { await tg.answer(cb.id, 'Richiesta non valida.'); return ok({ ok: false }); }

  const found = await supabase.from('telegram_pending_actions').select('*').eq('id', id).eq('user_id', owner).limit(1);
  const pending = found.data?.[0];
  if (!pending || pending.status !== 'pending') {
    await tg.answer(cb.id, 'Richiesta già elaborata o scaduta.');
    return ok({ ok: false, error: 'not_pending' });
  }

  try {
    if (verb === 'reject') {
      must(await supabase.from('telegram_pending_actions').update({ status: 'rejected' }).eq('id', id).eq('user_id', owner), 'Aggiornamento richiesta');
      await tg.answer(cb.id, 'Ignorato');
      if (messageId) await tg.edit(chatId, messageId, '❌ <b>Ignorato.</b> Nulla è stato salvato.');
      return ok({ ok: true, status: 'rejected' });
    }
    if (verb === 'confirm') {
      await confirmBrain(deps, owner, pending);
      must(await supabase.from('telegram_pending_actions').update({ status: 'confirmed' }).eq('id', id).eq('user_id', owner), 'Aggiornamento richiesta');
      await tg.answer(cb.id, 'Salvato nel Second Brain!');
      if (messageId) await tg.edit(chatId, messageId, `✅ <b>Salvato nel Second Brain!</b>\n• ${esc(pending.proposed_payload?.node_label || '')}`);
      return ok({ ok: true, status: 'confirmed' });
    }
    if (verb === 'undo') {
      const refs = pending.proposed_payload?.refs || [];
      for (const r of refs) must(await supabase.from(r.table).delete().eq('id', r.id).eq('user_id', owner), `Annullamento ${r.table}`);
      must(await supabase.from('telegram_pending_actions').update({ status: 'rejected' }).eq('id', id).eq('user_id', owner), 'Aggiornamento richiesta');
      await tg.answer(cb.id, 'Annullato');
      if (messageId) await tg.edit(chatId, messageId, `↩️ <b>Annullato</b>: ${refs.length} inserimenti rimossi. (Le modifiche a dati già esistenti non vengono ripristinate.)`);
      return ok({ ok: true, status: 'undone', removed: refs.length });
    }
  } catch (err) {
    await tg.answer(cb.id, 'Errore');
    if (chatId) await tg.send(chatId, `❌ Operazione non riuscita: ${esc(err.message)}`);
    return ok({ ok: false, error: err.message });
  }
  return ok({ ok: false });
}

// ---------------------------------------------------------------------------
// Ingresso
// ---------------------------------------------------------------------------

export async function handleUpdate(update, deps) {
  const tg = telegram(deps);

  if (update?.action === 'check_status') {
    return ok({ ok: true, configured: Boolean(deps.env.TELEGRAM_BOT_TOKEN && deps.env.TELEGRAM_ALLOWED_USER_ID), has_bot_token: Boolean(deps.env.TELEGRAM_BOT_TOKEN), has_allowed_user: Boolean(deps.env.TELEGRAM_ALLOWED_USER_ID), has_gemini_key: Boolean(deps.env.GEMINI_API_KEY), has_openai_key: Boolean(deps.env.OPENAI_API_KEY) });
  }
  if (update?.action === 'send_test_message') {
    const chat = deps.env.TELEGRAM_ALLOWED_USER_ID?.split(',')[0]?.trim();
    if (!deps.env.TELEGRAM_BOT_TOKEN || !chat) return { status: 400, body: { ok: false, error: 'Configura TELEGRAM_BOT_TOKEN e TELEGRAM_ALLOWED_USER_ID nei Secrets di Supabase.' } };
    const res = await tg.send(chat, '🟢 <b>Gestionale connesso!</b>\n' + HELP);
    return ok({ ok: Boolean(res?.ok), telegram_response: res });
  }

  // Telegram rimanda lo stesso messaggio se non riceve subito una conferma: senza questo controllo
  // una spesa poteva finire salvata due volte. Ogni aggiornamento si elabora una volta sola.
  if (update?.update_id !== undefined && update?.update_id !== null) {
    const seen = await deps.supabase
      .from('telegram_processed_updates')
      .insert({ update_id: update.update_id })
      .select('update_id')
      .single();
    if (seen.error) {
      const duplicate = /duplicate key|already exists|23505/i.test(seen.error.message || '');
      if (duplicate) return ok({ ok: true, duplicate: true });
      console.warn('telegram: controllo doppioni non riuscito:', seen.error.message);
    }
  }

  const msg = update?.message || update?.edited_message;
  const chatId = msg?.chat?.id || update?.callback_query?.message?.chat?.id;
  try {
    if (update?.callback_query) return await handleCallback(deps, tg, update.callback_query);
    if (msg) return await handleMessage(deps, tg, msg);
    return ok({ ok: true, ignored: true });
  } catch (err) {
    // Paracadute finale: mai lasciare l'utente senza una risposta onesta
    console.error('telegram-webhook:', err);
    if (chatId) await tg.send(chatId, `❌ Errore: ${esc(err.message)}\n<b>Non ho salvato nulla.</b>`).catch(() => {});
    return ok({ ok: false, error: err.message });
  }
}
